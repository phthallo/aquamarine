import { describe, it, expect, vi, afterEach } from "vitest";
import { mockIPC } from "@tauri-apps/api/mocks";
import { screen, fireEvent, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { askSignOut } from "../src/screens/confirm";
import { confirmSignOut } from "../src/screens/settings_tabs";
import { newPiece } from "../src/capture_kinds";
import { newTrayDraft } from "../src/tray_draft";
import { fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";

// Tabs of one browser: localStorage shared, sessionStorage each their own.
type Shared = ReturnType<typeof memoryStorage>;
const open = (storage: Shared, fetch: typeof globalThis.fetch) => Store.open(storage as never, { fetch, session: memoryStorage() as never });

// What the browser tells every other tab after one of them writes `key`.
const heard = (storage: Shared, key: string) => window.dispatchEvent(Object.assign(new Event("storage"), { key, storageArea: storage }));

// The Web Locks API as a browser gives it to tabs of one origin. jsdom has
// none. `close` lets go of the locks a tab held, as closing it does.
function webLocks() {
  const held = new Map<string, () => void>();
  const waiting: (() => void)[] = [];
  const grant = async (name: string, run: (lock: unknown) => Promise<unknown>) => {
    let release!: () => void;
    const gone = new Promise<void>((r) => { release = r; });
    held.set(name, release);
    try {
      return await Promise.race([run({ name }), gone]);
    } finally {
      held.delete(name);
      waiting.splice(0).forEach((w) => w());
    }
  };
  const locks = {
    async request(name: string, options: { ifAvailable?: boolean }, run: (lock: unknown) => Promise<unknown>) {
      if (options.ifAvailable && held.has(name)) return run(null);
      while (held.has(name)) await new Promise<void>((r) => waiting.push(r));
      return grant(name, run);
    },
    async query() { return { held: [...held.keys()].map((name) => ({ name })) }; }
  };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  return {
    tabs: () => [...held.keys()].filter((n) => n.startsWith("aquamarine:tab:")),
    close: (name: string) => held.get(name)?.()
  };
}

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.stop();
  delete (navigator as { locks?: unknown }).locks;
});

async function twoTabs() {
  const server = fakeServer();
  server.me.accounts.push({ id: "a2", name: "Work" });
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  const a = await open(storage, server.fetch);
  const b = await open(storage, server.fetch);
  stores.push(a, b);
  await vi.waitFor(() => expect([a.syncedAt, b.syncedAt]).not.toContain(null));
  return { server, storage, a, b };
}

const made = (server: ReturnType<typeof fakeServer>, title: string) => server.state.tasks.filter((t: { title: string }) => t.title === title);

describe("two tabs", () => {
  it("sends once, at the open tab's next sync and in the order they were made, the writes a tab closed offline queued", async () => {
    const locks = webLocks();
    const { server, a, b } = await twoTabs();
    const [, lockB] = locks.tabs();
    server.state.down = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Unlike a create, an update sent twice reaches the server twice.
      for (const [tab, step, at] of [[a, () => a.capture("Call mum"), 1], [b, () => b.capture("Pack bags"), 2], [a, () => a.updateTask("t1", { title: "From a" }), 3], [b, () => b.updateTask("t1", { title: "From b" }), 4]] as const) {
        vi.setSystemTime(Date.UTC(2026, 11, 9, 10, at));
        await step();
        await tab.saveNow();
      }
    } finally {
      vi.useRealTimers();
    }

    b.stop();
    locks.close(lockB);
    server.state.down = false;
    const online = server.state.requests.length;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(a.pending).toBe(0));
    expect(made(server, "Call mum")).toHaveLength(1);
    expect(made(server, "Pack bags")).toHaveLength(1);
    const updates = server.state.requests.slice(online).filter((r) => r.method === "PATCH" && r.path === "/tasks/t1").map((r) => r.body?.title);
    expect(updates).toEqual(["From a", "From b"]);
  });

  it("reads no kept outbox at a sync with no closed tab's writes to take", async () => {
    webLocks();
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const a = await open(storage, server.fetch);
    stores.push(a);
    await vi.waitFor(() => expect(a.syncedAt).not.toBeNull());
    server.state.down = true;
    await a.updateTask("t1", { title: "Buy oat milk" });
    await a.saveNow();
    server.state.down = false;
    const read = vi.spyOn(storage, "getItem");
    await a.sync();
    // The list of pages still to read is no tab's outbox. It is looked at after each sync.
    const toRead = `outbox:${a.keptKey("saved_to_read")}`;
    expect(read.mock.calls.map(([k]) => k).filter((k) => k.startsWith("outbox:") && k !== toRead)).toEqual([]);
  });

  it("sends a closed tab's edit of a task this tab made offline and has since sent to the task's server id", async () => {
    const locks = webLocks();
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const a = await open(storage, server.fetch);
    stores.push(a);
    await vi.waitFor(() => expect(a.syncedAt).not.toBeNull());
    server.state.down = true;
    await a.capture("Plan the trip");
    await a.saveNow();
    const local = [...a.tasks.values()].find((t) => t.title === "Plan the trip")!.id;
    // Opened since, from this tab's copy, so it knows the task by its local id.
    const [lockA] = locks.tabs();
    // A closed tab sends nothing more, though a request was on its way.
    let closed = false;
    const b = await open(storage, ((u: string, i: RequestInit) => (closed ? Promise.reject(new TypeError("closed")) : server.fetch(u, i))) as never);
    stores.push(b);
    await vi.waitFor(() => expect(b.tasks.has(local)).toBe(true));
    await vi.waitFor(() => expect(locks.tabs()).toHaveLength(2));
    const lockB = locks.tabs().find((n) => n !== lockA)!;
    await b.updateTask(local, { title: "Plan the trip to Lisbon" });
    await b.saveNow();
    b.stop();
    closed = true;
    server.state.down = false;
    const online = server.state.requests.length;
    await a.flush();
    const id = server.state.tasks.find((t: { title: string }) => t.title === "Plan the trip")!.id;
    locks.close(lockB);
    await a.sync();
    await vi.waitFor(() => expect(a.pending).toBe(0));
    expect(server.state.requests.slice(online).filter((r) => r.method === "PATCH" && r.body?.title === "Plan the trip to Lisbon").map((r) => r.path)).toEqual([`/tasks/${id}`]);
  });

  it("sends the offline writes of closed tabs in the order they were made", async () => {
    const locks = webLocks();
    const { server, storage, a, b } = await twoTabs();
    const [lockA, lockB] = locks.tabs();
    server.state.down = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const [tab, title, at] of [[a, "one", 1], [b, "two", 2], [a, "three", 3]] as const) {
        vi.setSystemTime(Date.UTC(2026, 11, 9, 10, at));
        await tab.updateTask("t1", { title });
      }
    } finally {
      vi.useRealTimers();
    }
    await a.saveNow();
    await b.saveNow();
    for (const [tab, lock] of [[a, lockA], [b, lockB]] as const) { tab.stop(); locks.close(lock); }
    server.state.down = false;
    const online = server.state.requests.length;
    const c = await open(storage, server.fetch);
    stores.push(c);
    await vi.waitFor(() => expect(c.syncedAt).not.toBeNull());
    await c.flush();
    const titles = server.state.requests.slice(online).filter((r) => r.method === "PATCH" && r.path === "/tasks/t1").map((r) => r.body?.title);
    expect(titles).toEqual(["one", "two", "three"]);
  });

  it("takes over no other tab's writes without the Web Locks API, so each is sent once", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const a = await open(storage, server.fetch);
    stores.push(a);
    await vi.waitFor(() => expect(a.syncedAt).not.toBeNull());
    server.state.down = true;
    await a.updateTask("t1", { title: "Buy oat milk" });
    await a.saveNow();
    const b = await open(storage, server.fetch);
    stores.push(b);
    server.state.down = false;
    const online = server.state.requests.length;
    await b.refresh();
    await a.flush();
    await b.flush();
    expect(server.state.requests.slice(online).filter((r) => r.method === "PATCH" && r.path === "/tasks/t1")).toHaveLength(1);
  });

  it("keeps a duplicated tab's offline writes apart from the tab it was copied from", async () => {
    webLocks();
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const session = memoryStorage();
    const a = await Store.open(storage as never, { fetch: server.fetch, session: session as never });
    stores.push(a);
    await vi.waitFor(() => expect(a.syncedAt).not.toBeNull());
    // Duplicating a tab copies its sessionStorage, tab id included.
    const copy = memoryStorage(Object.fromEntries(Array.from({ length: session.length }, (_, i) => [session.key(i)!, session.getItem(session.key(i)!)!])));
    const b = await Store.open(storage as never, { fetch: server.fetch, session: copy as never });
    stores.push(b);
    await vi.waitFor(() => expect(b.syncedAt).not.toBeNull());

    server.state.down = true;
    await a.capture("Call mum");
    await b.capture("Pack bags");
    await a.saveNow();
    await b.saveNow();

    const outboxes = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:https://s|a1|u1|tab-"));
    const texts = outboxes.map((k) => storage.getItem(k)!);
    expect(texts.filter((t) => t.includes("Call mum") && t.includes("Pack bags"))).toEqual([]);
    expect(texts.join()).toContain("Call mum");
    expect(texts.join()).toContain("Pack bags");
  });

  it("leaves another open tab's unsent writes alone when its own workspace list no longer has their workspace", async () => {
    webLocks();
    const { server, storage, a, b } = await twoTabs();
    await a.switchWorkspace("a2");
    await vi.waitFor(() => expect(a.syncedAt).not.toBeNull());
    server.state.down = true;
    await a.capture("Pack bags");
    await a.saveNow();
    a.stop();
    // Tab b hears a list from before tab a's workspace was joined.
    server.state.down = false;
    server.me.accounts = server.me.accounts.filter((x: { id: string }) => x.id !== "a2");
    await b.refresh();
    await b.saveNow();
    const kept = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:https://s|a2|u1|tab-"));
    expect(kept.map((k) => storage.getItem(k)).join()).toContain("Pack bags");
  });

  it("stays on its workspace, with its own records and change feed, when another tab switches", async () => {
    const { server, storage, a, b } = await twoTabs();
    const cursor = storage.getItem("cursor:https://s|a1");
    const tasks = a.tasks.size;

    await b.switchWorkspace("a2");
    heard(storage, "account");
    await vi.waitFor(() => expect(b.syncedAt).not.toBeNull());
    await a.refresh();

    expect(a.accountId).toBe("a1");
    expect(a.tasks.size).toBe(tasks);
    expect(storage.getItem("cursor:https://s|a1")).toBe(cursor);
    const fromA = server.state.requests.filter((r) => r.path === "/me").at(-1)!;
    expect(fromA.headers["X-Aquamarine-Account"]).toBe("a1");
  });

  it("signs out and holds its unsent write for its own person when another tab signs in as someone else", async () => {
    const { server, storage, a } = await twoTabs();
    server.state.down = true;
    await a.capture("Call mum");
    await a.saveNow();

    // The other tab signed out, then in as another person.
    storage.setItem("token", "tok2");
    server.me.user = { id: "u2", name: "Bo", ai_enabled: false };
    server.state.down = false;
    heard(storage, "token");
    await vi.waitFor(() => expect(a.signedIn).toBe(false));
    await a.flush();

    expect(server.state.requests.filter((r) => r.headers?.Authorization === "Bearer tok2")).toEqual([]);
    expect(made(server, "Call mum")).toEqual([]);
    expect(storage.getItem("token")).toBe("tok2");
    const kept = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:https://s|a1|u1|"));
    expect(kept.map((k) => storage.getItem(k)).join()).toContain("Call mum");
  });
});

describe("a file that only another window holds", () => {
  async function addTo(b: Store) {
    void b.attachments.add(new File(["ridge"], "ridge.png", { type: "image/png" }), { insert: () => {}, replace: () => {} }, "p1");
    await vi.waitFor(() => expect(b.heldFiles(false)).toBe(1));
  }
  // A window that never answers.
  const silent = "aquamarine:tab:silent";
  const openSilent = () => void (navigator as unknown as { locks: { request(name: string, options: object, run: () => Promise<never>): Promise<unknown> } }).locks.request(silent, {}, () => new Promise(() => {}));
  async function answer(asked: Promise<void>, title: string, body: string, button: string) {
    const dialog = await screen.findByRole("dialog", { name: title }, { timeout: 4000 });
    expect(dialog.textContent).toContain(body);
    fireEvent.click(within(dialog).getByRole("button", { name: button }));
    await asked;
  }
  // Window b holds one for Personal, as jsdom has no IndexedDB to keep it in.
  async function heldByB() {
    const { server, a, b } = await twoTabs();
    server.state.members.find((m: { you: boolean }) => m.you).role = "member";
    server.state.uploadsUnreachable = true;
    await addTo(b);
    const { pending } = await a.requestCode("ada@example.com");
    return { server, a, b, remove: () => a.deleteAccount(SIGN_IN_CODE, pending) };
  }
  const refusal = "Another window has 1 file that hasn't uploaded yet. Upload or discard it there, then try again.";

  it("stops an account deletion from any workspace, also once that window stopped syncing, until it is discarded", async () => {
    webLocks();
    const { server, a, b, remove } = await heldByB();
    await a.switchWorkspace("a2");
    await expect(remove()).rejects.toThrow(refusal);
    b.stop();
    await expect(remove()).rejects.toThrow(refusal);
    expect(server.state.accountDeleted).toBe(false);
    b.attachments.discard(b.attachments.uploads[0].id);
    // Someone else's, who used that window before.
    const draft = newTrayDraft();
    draft.pieces[1]([newPiece(new File(["summit"], "summit.png", { type: "image/png" }))]);
    b.trayDrafts.set("https://s|a1|u2|draft", draft);
    await remove();
    expect(server.state.accountDeleted).toBe(true);
  });

  it("stops leaving only the workspace it is for", async () => {
    webLocks();
    const { a } = await heldByB();
    await expect(a.leaveMembership()).rejects.toThrow(refusal);
    await a.switchWorkspace("a2");
    await a.leaveMembership();
    expect(a.accountId).not.toBe("a2");
  });

  it("stops leaving when it is added while the other checks run", async () => {
    webLocks();
    const { server, a, b } = await twoTabs();
    server.state.members.find((m: { you: boolean }) => m.you).role = "member";
    server.state.uploadsUnreachable = true;
    const checks = a as unknown as { changesWaiting(all: boolean): Promise<unknown> };
    const check = checks.changesWaiting.bind(a);
    vi.spyOn(checks, "changesWaiting").mockImplementationOnce(async (all) => {
      await addTo(b);
      return check(all);
    });
    await expect(a.leaveMembership()).rejects.toThrow(refusal);
    expect(server.state.requests.filter((r: { method: string }) => r.method === "DELETE")).toEqual([]);
    expect(a.accountId).toBe("a1");
  });

  it.each([
    ["Settings and the palette", confirmSignOut],
    ["the gate and onboarding", askSignOut]
  ])("is asked about at sign-out from %s, which can go ahead", async (_, signOut) => {
    webLocks();
    const { a } = await heldByB();
    await a.switchWorkspace("a2");
    const ask = (button: string) => answer(signOut(a), "1 file hasn't uploaded yet", "If you sign out now, you lose it.", button);
    await ask("Cancel");
    expect(a.signedIn).toBe(true);
    await ask("Sign out");
    expect(a.signedIn).toBe(false);
  });

  it("is asked about once at sign-out when it is added while the question is open", async () => {
    webLocks();
    const { server, a, b } = await twoTabs();
    server.state.uploadsUnreachable = true;
    const asked = confirmSignOut(a);
    const dialog = await screen.findByRole("dialog", { name: "Sign out of this device?" });
    await addTo(b);
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    await answer(asked, "1 file hasn't uploaded yet", "If you sign out now, you lose it.", "Sign out");
    expect(a.signedIn).toBe(false);
  });

  it("may be in a window that doesn't answer, which sign-out asks about", async () => {
    webLocks();
    const { a } = await heldByB();
    openSilent();
    await answer(askSignOut(a), "Waiting files couldn't be checked", "If you sign out now, you lose any files that haven't uploaded yet.", "Sign out");
    expect(a.signedIn).toBe(false);
  });

  it("isn't looked for where windows can't ask each other", async () => {
    webLocks();
    vi.stubGlobal("BroadcastChannel", undefined);
    try {
      const { server, remove } = await heldByB();
      await remove();
      expect(server.state.accountDeleted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("may be in a window that doesn't answer, so that one has to close first", async () => {
    const locks = webLocks();
    const { server, a } = await twoTabs();
    openSilent();
    const { pending } = await a.requestCode("ada@example.com");
    await expect(a.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("Another window didn't answer. Close it, then try again.");
    expect(server.state.accountDeleted).toBe(false);
    locks.close(silent);
    await vi.waitFor(() => expect(locks.tabs()).not.toContain(silent));
    await a.deleteAccount(SIGN_IN_CODE, pending);
    expect(server.state.accountDeleted).toBe(true);
  });
});

describe("writes kept before the person was known", () => {
  const unknown = (title: string) => JSON.stringify({ outbox: [{ kind: "task.update", id: "t1", attrs: { title }, at: 1 }] });
  const patched = (server: ReturnType<typeof fakeServer>, title: string) => server.state.requests.filter((r) => r.method === "PATCH" && r.body?.title === title);
  const keys = (storage: Shared) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!);

  // `last`: who this device says last used the workspace; "?:m" is the
  // session marked m, whose person was never known.
  it.each([
    ["the person who last used the workspace here", { last: "u1" }, true],
    ["the session that kept them, once its person is known", { last: "?:m", mark: "m" }, true],
    ["a person other than the one who last used the workspace here", { last: "u2" }, false],
    ["anyone after the session that kept them signed out", { last: "?:m" }, false],
    ["anyone when no record says whose they are", {}, false]
  ] as const)("signed in as %s, are sent once only when theirs", async (_, { last, mark }: { last?: string; mark?: string }, sent) => {
    webLocks();
    const server = fakeServer();
    const storage = memoryStorage({
      server: "https://s", token: "tok", account: "a1", "outbox:https://s|a1|?|tab-x-1": unknown("Typed offline"),
      held_writes: JSON.stringify({ count: 1, key: "https://s|a1|?", workspace: "Personal" }),
      ...(last ? { "last_person:https://s|a1": last } : {}), ...(mark ? { session_mark: mark } : {})
    });
    const store = await open(storage, server.fetch);
    stores.push(store);
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    await store.flush();
    expect(patched(server, "Typed offline")).toHaveLength(sent ? 1 : 0);
    // Not theirs: dropped, as no one's.
    expect(keys(storage)).not.toContain("outbox:https://s|a1|?|tab-x-1");
    expect(store.heldWrites).toBe(0);
  });

  it.each([["web", false], ["desktop", true]] as const)("left by another person, are not sent at a later sync or start (%s)", async (_, desktop) => {
    webLocks();
    if (desktop) mockIPC((cmd) => (cmd === "session_token_get" ? "tok" : cmd === "first_instance" ? true : null));
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", "outbox:https://s|a1|?|tab-x-1": unknown("Typed offline"), "last_person:https://s|a1": "u2" });
    const store = await open(storage, server.fetch);
    stores.push(store);
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    await store.flush();
    await store.sync();
    await store.flush();
    store.stop();
    const again = await open(storage, server.fetch);
    stores.push(again);
    await vi.waitFor(() => expect(again.syncedAt).not.toBeNull());
    await again.flush();
    expect(patched(server, "Typed offline")).toEqual([]);
    expect(keys(storage)).not.toContain("outbox:https://s|a1|?|tab-x-1");
  });
  it.each([
    ["a person is on record for the workspace", { last: "u1" }, 1],
    ["the session that kept them is still the one on this device", { last: "?:m", mark: "m" }, 1],
    ["the session that kept them signed out", { last: "?:m" }, 0],
    ["no record says whose they are", {}, 0]
  ] as const)("are counted on the sign-in screen only while a sign-in can take them: %s", (_, { last, mark }: { last?: string; mark?: string }, count) => {
    const storage = memoryStorage({
      server: "https://s", "outbox:https://s|a1|?|tab-x-1": unknown("Typed offline"),
      held_writes: JSON.stringify({ count: 1, key: "https://s|a1|?", workspace: "Personal" }),
      ...(last ? { "last_person:https://s|a1": last } : {}), ...(mark ? { session_mark: mark } : {})
    });
    expect(new Store(storage, { fetch: fakeServer().fetch }).heldWrites).toBe(count);
  });

  it("are dropped with the person's own when the workspace is no longer theirs", async () => {
    webLocks();
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", "outbox:https://s|a3|?|tab-x-1": unknown("Typed offline"), "last_person:https://s|a3": "u1" });
    const store = await open(storage, server.fetch);
    stores.push(store);
    const refused: string[] = [];
    store.addEventListener("refused", (e) => refused.push((e as CustomEvent<string>).detail));
    await vi.waitFor(() => expect(keys(storage)).not.toContain("outbox:https://s|a3|?|tab-x-1"));
    expect(refused.join()).toContain("1 unsent change for a workspace was dropped");
  });
});

describe("a second copy of the desktop app", () => {
  it("keeps its writes apart from the first copy's, and leaves the first copy's id for its next start", async () => {
    mockIPC((cmd) => (cmd === "session_token_get" ? "tok" : cmd === "first_instance" ? false : null));
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", tab: "first" });
    const store = await open(storage, server.fetch);
    stores.push(store);
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    server.state.down = true;
    await store.updateTask("t1", { title: "Typed in the second copy" });
    await store.saveNow();
    const outboxes = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:"));
    expect(outboxes).toEqual([expect.not.stringContaining("|tab-first")]);
    expect(storage.getItem("tab")).toBe("first");
  });

  it("leaves the first copy's kept writes to it, though no Web Lock of the first copy shows", async () => {
    webLocks();
    mockIPC((cmd) => (cmd === "session_token_get" ? "tok" : cmd === "first_instance" ? false : null));
    const server = fakeServer();
    const first = JSON.stringify({ outbox: [{ kind: "task.update", id: "t1", attrs: { title: "Typed in the first copy" }, at: 1 }] });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", tab: "first", "outbox:https://s|a1|u1|tab-first": first });
    const store = await open(storage, server.fetch);
    stores.push(store);
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    await store.flush();
    expect(server.state.requests.filter((r) => r.method === "PATCH" && r.body?.title === "Typed in the first copy")).toEqual([]);
    expect(storage.getItem("outbox:https://s|a1|u1|tab-first")).toBe(first);
  });

  it("as the first copy, leaves to a second copy the writes it keeps while both run", async () => {
    webLocks();
    mockIPC((cmd) => (cmd === "session_token_get" ? "tok" : cmd === "first_instance" ? true : null));
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = await open(storage, server.fetch);
    stores.push(store);
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    // Saved by a second copy started since, whose Web Lock this copy cannot see.
    const second = JSON.stringify({ outbox: [{ kind: "task.update", id: "t1", attrs: { title: "Typed in the second copy" }, at: 1 }] });
    storage.setItem("outbox:https://s|a1|u1|tab-second", second);
    await store.sync();
    await store.flush();
    expect(server.state.requests.filter((r) => r.method === "PATCH" && r.body?.title === "Typed in the second copy")).toEqual([]);
    expect(storage.getItem("outbox:https://s|a1|u1|tab-second")).toBe(second);
  });
});

describe("a workspace the person lost", () => {
  it("drops this tab's own unsent writes for it, though this tab is open", async () => {
    webLocks();
    const server = fakeServer();
    server.me.accounts.push({ id: "a2", name: "Work" });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a2" });
    const store = await open(storage, server.fetch);
    stores.push(store);
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    server.state.down = true;
    await store.updateTask("t1", { title: "Typed in Work" });
    await store.switchWorkspace("a1");
    server.state.down = false;
    server.me.accounts = server.me.accounts.filter((a: { id: string }) => a.id !== "a2");
    await store.refresh();
    await vi.waitFor(() => expect(Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:https://s|a2|"))).toEqual([]));
  });
});

describe("a start with a new sessionStorage", () => {
  // Without the Web Locks API a browser cannot tell the old tab closed, so
  // its writes stay on the device rather than risk being sent twice. The
  // desktop app's one window keeps its id, and so its writes. (With Web
  // Locks, the closed tab's outbox is taken over whatever its id.)
  it.each(["browser", "desktop"] as const)("in the %s app without Web Locks, sends the writes the last start left unsent once, or keeps them", async (app) => {
    if (app === "desktop") mockIPC((cmd) => (cmd === "session_token_get" ? "tok" : null));
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const first = await open(storage, server.fetch);
    await vi.waitFor(() => expect(first.syncedAt).not.toBeNull());
    server.state.down = true;
    await first.updateTask("t1", { title: "Buy oat milk" });
    await first.saveNow();
    first.stop();
    server.state.down = false;
    const online = server.state.requests.length;
    const again = await open(storage, server.fetch);
    stores.push(again);
    await vi.waitFor(() => expect(again.syncedAt).not.toBeNull());
    await again.flush();
    const sent = server.state.requests.slice(online).filter((r) => r.method === "PATCH" && r.path === "/tasks/t1");
    const stranded = app === "browser";
    expect(sent).toHaveLength(stranded ? 0 : 1);
    const kept = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:")).map((k) => storage.getItem(k)).join();
    expect(kept.includes("Buy oat milk")).toBe(stranded);
  });
});
