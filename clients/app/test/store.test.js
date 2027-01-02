import { describe, it, expect, onTestFinished, vi } from "vitest";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { Store } from "../src/store";
import { notesLinking, renameNote } from "../src/note_rename";
// Loaded first: Vitest can hand a second import() of it a module that is
// still loading, which a browser never does.
import "../src/needs";
import { fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import searchDates from "../../../crates/aquamarine-core/src/dates/search_cases.json";

const tick = () => new Promise((r) => setTimeout(r, 0));

// Asks for an emailed code and signs in with it and its request's token.
async function signIn(store, email) {
  const { pending } = await store.requestCode(email);
  await store.redeemCode(email, SIGN_IN_CODE, pending);
}

function make(options = {}, initial = {}) {
  const server = fakeServer(options);
  // Kept across a restart that models a reload: jsdom has no Web Locks, so
  // a store takes over only its own tab's outbox.
  const session = memoryStorage();
  const store = new Store(memoryStorage(initial), { fetch: server.fetch, session });
  return { server, store, session };
}

describe("connection", () => {
  it("records the server and its sign-in methods", async () => {
    const { store } = make({ signIn: { github: true, email: false } });
    await store.setServer("https://notes.example/");
    expect(store.server).toBe("https://notes.example");
    expect(store.githubSignIn).toBe(true);
    expect(store.emailSignIn).toBe(false);
    expect(store.signInKnown).toBe(true);
  });

  it("rejects a server that is not Aquamarine", async () => {
    const store = new Store(memoryStorage(), { fetch: async () => new Response(JSON.stringify({ name: "Other" }), { status: 200 }) });
    await expect(store.setServer("https://x.example")).rejects.toThrow("not an Aquamarine server");
    expect(store.connected).toBe(false);
  });

  it("connects over http or https to any host and refuses other addresses", async () => {
    const { store } = make({ signIn: { email: true } });
    for (const address of ["notes.example", "ftp://notes.example", "file:///srv/notes"]) {
      await expect(store.setServer(address), address).rejects.toThrow("https://");
    }
    expect(store.server).toBeFalsy();
    for (const address of ["http://notes.example", "http://8.8.8.8", "http://[2001:db8::1]", "http://localhost:3000", "http://192.168.1.20:3000", "http://nas.local", "https://notes.example"]) {
      await store.setServer(address);
      expect(store.server).toBe(address);
    }
  });
});

describe("sign-in", () => {
  it("signs in with an email code and picks the only workspace", async () => {
    const { store } = make({}, { server: "https://s" });
    await signIn(store, "ada@example.com");
    expect(store.signedIn).toBe(true);
    expect(store.needsProfile).toBe(false);
    expect(store.accountId).toBe("a1");
    await tick();
    expect(store.me.user.name).toBe("Ada");
    expect(store.inbox.map((t) => t.title)).toEqual(["Buy milk"]);
    store.stop();
  });

  it("reports the GitHub device flow's pending and slow_down states", async () => {
    const { store, server } = make({ githubSlowDown: true, githubReady: 2 }, { server: "https://s" });
    const device = await store.githubDeviceCode();
    expect(device.user_code).toBe("ABCD-1234");
    expect(await store.githubPoll(device.device_code)).toBe("slow_down");
    expect(await store.githubPoll(device.device_code)).toBe("pending");
    expect(await store.githubPoll(device.device_code)).toBe("done");
    expect(server.state.githubPolls).toBe(3);
    expect(store.signedIn).toBe(true);
    store.stop();
  });

  it("asks for a profile when GitHub sign-in made a new identity", async () => {
    const { store } = make({ newUser: true }, { server: "https://s" });
    const device = await store.githubDeviceCode();
    await store.githubPoll(device.device_code);
    await store.githubPoll(device.device_code);
    expect(store.signedIn).toBe(true);
    expect(store.needsProfile).toBe(true);
    expect(store.hasWorkspace).toBe(false);
    await store.createProfile("Ada");
    expect(store.needsProfile).toBe(false);
    expect(store.accountId).toBe("a1");
    store.stop();
  });

  it("opens the workspace an invited newcomer joined, which the server lists first", async () => {
    const { store, server } = make({ newUser: true }, { server: "https://s" });
    server.me.accounts.unshift({ id: "a2", name: "Ann's workspace" });
    const device = await store.githubDeviceCode();
    await store.githubPoll(device.device_code);
    await store.githubPoll(device.device_code);
    await store.createProfile("Ben");
    expect(store.accounts.map((a) => a.id)).toEqual(["a2", "a1"]);
    expect(store.accountId).toBe("a2");
    store.stop();
  });

  it("drops the token on 401", async () => {
    const { store, server } = make({}, { server: "https://s", token: "old", account: "a1" });
    server.state.unauthorized = true;
    await store.refresh();
    expect(store.signedIn).toBe(false);
    expect(store.hasWorkspace).toBe(false);
    expect(store.error).toBe("Sign in again");
  });

  it("a 401 on a write signs out, keeps the unsent write and sends it once the same person signs in again", async () => {
    const { store, server } = make({}, { server: "https://s", token: "old", account: "a1" });
    try {
      await store.refresh();
      expect(store.tasks.size).toBe(1);
      server.state.unauthorized = true;
      await store.capture("x");
      await store.updatePage("p1", { title: "Home, renamed" });
      await store.flush();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      expect(store.tasks.size).toBe(0);
      expect(store.read("snapshot:https://s|a1")).toBeNull();
      expect(store.heldWrites).toBe(2);

      server.state.unauthorized = false;
      await signIn(store, "ada@example.com");
      const captures = () => server.state.requests.filter((r) => r.method === "POST" && r.body?.text === "x");
      await vi.waitFor(() => expect(captures()).toHaveLength(2));
      await vi.waitFor(() => expect(store.pending).toBe(0));
      expect(server.state.pages.find((p) => p.id === "p1").title).toBe("Home, renamed");
      expect(store.heldWrites).toBe(0);
    } finally {
      store.stop();
      sessionStorage.clear();
    }
  });

  it("keeps unsent writes through sign-out for the same person only", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    try {
      await store.refresh();
      server.state.down = true;
      await store.capture("Call mum");
      await store.signOut();
      expect(store.pending).toBe(0);
      expect(store.heldWrites).toBe(1);
      server.state.down = false;

      server.me.user = { id: "u2", name: "Bo", ai_enabled: false };
      await signIn(store, "bo@example.com");
      await vi.waitFor(() => expect(store.syncing).toBe(false));
      expect(server.state.tasks.map((t) => t.title)).not.toContain("Call mum");
      expect(store.heldWrites).toBe(1);
      expect(store.heldWorkspace).toBe("Personal");
      await store.signOut();

      server.me.user = { id: "u1", name: "Ada", ai_enabled: false };
      await signIn(store, "ada@example.com");
      await vi.waitFor(() => expect(server.state.tasks.map((t) => t.title)).toContain("Call mum"));
      expect(store.heldWrites).toBe(0);
    } finally {
      store.stop();
    }
  });

  it("keeps a workspace's unsent writes through a switch and sends them on the way back", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    try {
      await store.refresh();
      server.state.down = true;
      await store.capture("Call mum");
      await store.switchWorkspace("a2");
      expect(store.pending).toBe(0);
      server.state.down = false;
      await vi.waitFor(() => expect(store.syncing).toBe(false));
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(server.state.tasks.map((t) => t.title)).toContain("Call mum"));
      const posted = server.state.requests.filter((r) => r.method === "POST" && r.body?.text === "Call mum");
      expect([...new Set(posted.map((r) => r.headers["X-Aquamarine-Account"]))]).toEqual(["a1"]);
    } finally {
      store.stop();
    }
  });

  it("keeps a workspace's copy on this device through an offline switch away and back", async () => {
    const { store, server, session } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(store.syncing).toBe(false));
    await store.switchWorkspace("a1");
    await vi.waitFor(() => expect(store.syncing).toBe(false));
    server.state.down = true;
    await store.capture("Call mum");
    await store.switchWorkspace("a2");
    await store.switchWorkspace("a1");
    await store.saveNow();
    store.stop();

    const reloaded = new Store(store.storage, { fetch: server.fetch, session });
    reloaded.restore();
    expect(reloaded.me?.account.id).toBe("a1");
    expect([...reloaded.tasks.values()].map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum"]);
  });

  it("on a switch, shows no copy another person saved on this device, and keeps its writes under this person", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    // Saved by someone else who used Work in this browser.
    const theirs = { id: "u9", name: "Bo" };
    store.storage.setItem("snapshot:https://s|a2", JSON.stringify({ me: { user: theirs, account: { id: "a2", name: "Work" }, accounts: [{ id: "a2", name: "Work" }] }, tasks: [{ id: "x1", title: "Bo's task", status: "inbox", position: 1, tags: [] }] }));
    const accounts = store.accounts;
    server.state.down = true;
    await store.switchWorkspace("a2");
    expect(store.me?.user.id).toBe("u1");
    expect(store.accounts).toEqual(accounts);
    expect([...store.tasks.values()].map((t) => t.title)).not.toContain("Bo's task");
    await store.capture("Call mum");
    await store.saveNow();
    const outboxes = Array.from({ length: store.storage.length }, (_, i) => store.storage.key(i)).filter((k) => k.startsWith("outbox:https://s|a2|"));
    expect(outboxes).toEqual([expect.stringMatching(/^outbox:https:\/\/s\|a2\|u1\|/)]);
    store.stop();
  });

  it("at a sign-in, shows no copy saved on this device before the server says who signed in", async () => {
    const { store, server } = make({}, { server: "https://s" });
    store.storage.setItem("snapshot:https://s|a1", JSON.stringify({ me: { user: { id: "u9", name: "Bo" }, account: { id: "a1", name: "Home" }, accounts: [{ id: "a1", name: "Home" }] }, tasks: [{ id: "x1", title: "Bo's task", status: "inbox", position: 1, tags: [] }] }));
    server.state.down = true;
    store.takeAccounts({ accounts: [{ id: "a1", name: "Home" }] });
    expect(store.me).toBeNull();
    expect([...store.tasks.values()].map((t) => t.title)).not.toContain("Bo's task");
    store.stop();
  });

  it("a refresh started before a workspace switch does not land in the new one", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    let release;
    server.state.hold = new Promise((r) => { release = r; });
    const pending = store.refresh();
    await store.switchWorkspace("a2");
    expect(store.accountId).toBe("a2");
    server.state.hold = null;
    release();
    await pending;
    await tick();
    const accounts = server.state.requests.filter((r) => r.path === "/me").map((r) => r.headers["X-Aquamarine-Account"]);
    expect(accounts).toEqual(["a1", "a2"]);
    expect(store.read("cursor:https://s|a2")).toBe("3");
    expect(store.syncing).toBe(false);
    expect(store.tasks.size).toBe(1);
    store.stop();
  });

  it("still switches, and sends the next workspace's writes, when keeping the last one's fails", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    await store.capture("Pack bags");
    await store.flush();
    server.state.down = false;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.spyOn(store, "snapshot").mockImplementation(() => { throw new Error("storage gone"); });
    try {
      await store.switchWorkspace("a2");
    } finally {
      failing.mockRestore();
      error.mockRestore();
    }
    expect(store.accountId).toBe("a2");
    await store.capture("Call mum");
    await store.flush();
    const posted = server.state.requests.filter((r) => r.method === "POST" && r.path === "/captures" && r.headers["X-Aquamarine-Account"] === "a2");
    expect(posted.map((r) => r.body.text)).toEqual(["Call mum"]);
    store.stop();
  });

  it("sends a workflow delete still in its Undo window to the workspace left, before the switch", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const hold = store.holdWorkflowDelete("w9", new Promise(() => {}));
    await store.switchWorkspace("a2");
    const deletes = server.state.requests.filter((r) => r.method === "DELETE" && r.path === "/workflows/w9");
    expect(deletes.map((r) => r.headers["X-Aquamarine-Account"])).toEqual(["a1"]);
    await expect(hold.sent).resolves.toBe(true);
    store.stop();
  });

  it("sends no held tag or workflow delete to a workspace that is gone or with a token that no longer works, and says nothing", async () => {
    for (const leave of ["gone", "401"]) {
      const server = fakeServer();
      server.me.accounts.push({ id: "a2", name: "Work" });
      let gone = false;
      const deletes = [];
      const fetch = async (url, init = {}) => {
        const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
        if (init.method === "DELETE" && /^\/(workflows|settings\/tags)\//.test(path)) deletes.push(path);
        if (gone && init.headers?.["X-Aquamarine-Account"] === "a1") return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
        return server.fetch(url, init);
      };
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
      await store.refresh();
      const hold = store.holdWorkflowDelete("w9", new Promise(() => {}));
      store.holdTagDelete({ id: "tg1", name: "home" }, new Promise(() => {}));
      if (leave === "gone") {
        gone = true;
        server.me.accounts = [{ id: "a2", name: "Work" }];
        await store.refresh();
        await vi.waitFor(() => expect(store.accountId).toBe("a2"));
      } else {
        server.state.unauthorized = true;
        await store.refresh();
        await vi.waitFor(() => expect(store.signedIn).toBe(false));
      }
      await store.flush();
      expect(deletes, leave).toEqual([]);
      await expect(hold.sent, leave).resolves.toBe(false);
      expect(document.getElementById("note")?.textContent ?? "", leave).not.toContain("wasn't deleted");
      store.stop();
    }
  });

  // A create repeats harmlessly by its client id; a stretch or a completion
  // still unanswered after 10 s is sent again the same way, and repeats.
  it("a write still unanswered 10 s into a workspace switch is sent again on the way back and its late answer stays out of the new one", async () => {
    const server = fakeServer();
    let release;
    const held = new Promise((r) => { release = r; });
    const fetch = async (url, init = {}) => {
      if (init.method === "POST" && new URL(url).pathname.endsWith("/tasks")) await held;
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.createTask({ title: "Pack" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const switching = store.switchWorkspace("a2");
      await vi.advanceTimersByTimeAsync(10000);
      await switching;
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    release();
    await vi.waitFor(() => expect(server.state.tasks.map((t) => t.title)).toContain("Pack"));
    await tick();
    expect([...store.tasks.values()].map((t) => t.title)).not.toContain("Pack");
    expect(store.read("snapshot:https://s|a2")).not.toContain("Pack");

    await store.switchWorkspace("a1");
    const creates = () => server.state.requests.filter((r) => r.method === "POST" && r.path === "/tasks");
    await vi.waitFor(() => expect(creates()).toHaveLength(2));
    expect(new Set(creates().map((r) => r.body.id)).size).toBe(1);
    store.stop();
  });

  it("sign out clears local state even when the server call fails", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1", snapshot: "{}" });
    server.state.unauthorized = true;
    await store.signOut();
    expect(store.signedIn).toBe(false);
    expect([store.read("snapshot"), store.read("snapshot:https://s|a1")]).toEqual([null, null]);
    expect(store.server).toBe("https://s");
  });

  it("in the web build, sign out also ends the browser session the app was opened from", async () => {
    const meta = Object.assign(document.createElement("meta"), { name: "csrf-token", content: "fake-csrf" });
    document.head.append(meta);
    try {
      const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
      await store.signOut();
      const ends = server.state.requests.filter((r) => r.method === "DELETE" && r.path === "/session");
      expect(ends.map((r) => [r.headers.Authorization, r.headers["X-CSRF-Token"]])).toEqual([["Bearer tok", undefined], [undefined, "fake-csrf"]]);
    } finally {
      meta.remove();
    }
  });

  it("in the desktop app, moves the session token into the system keychain and clears it there on sign out", async () => {
    // Stands in for src-tauri/src/session_token.rs; other commands answer nothing.
    let kept = null;
    mockIPC((cmd, args) => {
      if (cmd === "session_token_get") return kept;
      if (cmd === "session_token_set") kept = args.token || null;
      return null;
    });
    try {
      const server = fakeServer();
      const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
      const store = await Store.open(storage, { fetch: server.fetch });
      expect(kept).toBe("tok");
      expect(storage.getItem("token")).toBeNull();
      await store.sync();
      expect(server.state.requests.at(-1).headers.Authorization).toBe("Bearer tok");

      const again = await Store.open(storage, { fetch: server.fetch });
      expect(again.signedIn).toBe(true);
      again.stop();
      store.stop();
      await again.signOut();
      expect(kept).toBeNull();
      expect((await Store.open(storage, { fetch: server.fetch })).signedIn).toBe(false);
    } finally {
      clearMocks();
    }
  });

  it("in the desktop app, a locked keychain keeps the device signed in and syncs once it opens", async () => {
    let locked = true;
    mockIPC((cmd) => {
      if (cmd !== "session_token_get") return null;
      if (locked) throw { kind: "locked", message: "The keychain is locked." };
      return "tok";
    });
    try {
      const server = fakeServer();
      const storage = memoryStorage({ server: "https://s", account: "a1" });
      const store = await Store.open(storage, { fetch: server.fetch });
      await tick();
      expect(store.signedIn).toBe(true);
      expect(store.error).toBe("Unlock your keychain to sync.");
      expect(server.state.requests).toEqual([]);

      locked = false;
      await store.sync();
      await vi.waitFor(() => expect(store.syncing).toBe(false));
      expect(store.error).toBeNull();
      expect(store.tasks.size).toBe(1);
      expect(server.state.requests[0].headers.Authorization).toBe("Bearer tok");
      store.stop();
    } finally {
      clearMocks();
    }
  });
});

describe("sync", () => {
  it("keeps the feed's place no further than the offline copy saved, and refreshes in full after a copy that did not fit", async () => {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const server = fakeServer();
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    const cursor = storage.getItem("cursor:https://s|a1");
    const setItem = storage.setItem;
    storage.setItem = (k, v) => {
      if (k.startsWith("snapshot:")) throw new DOMException("full", "QuotaExceededError");
      setItem(k, v);
    };
    server.change("Task", { id: "t9", title: "New", status: "inbox", position: 0, tags: [] });
    await store.sync();
    await store.saveNow();
    expect(store.cursor).toBe(server.state.cursor);
    expect(storage.getItem("cursor:https://s|a1")).toBe(cursor);
    expect(storage.getItem("refreshed_at:https://s|a1")).toBeNull();
  });

  it("keeps the text of each opened note on this device, written once for a run of them, and the last opened when not all fit", async () => {
    const note = (id) => ({ id, title: id, body: `${id} ${"x".repeat(200_000)}`, updated_at: "2026-11-01T10:00:00Z", tags: [], links: [] });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const server = fakeServer({ pages: ["p1", "p2", "p3"].map(note) });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    await store.saveNow();
    let writes = 0;
    const setItem = storage.setItem;
    let room = Infinity;
    storage.setItem = (k, v) => {
      if (k.startsWith("snapshot:")) {
        if (v.length > room) throw new DOMException("full", "QuotaExceededError");
        writes++;
      }
      setItem(k, v);
    };
    const kept = () => JSON.parse(storage.getItem("snapshot:https://s|a1")).pages.filter((p) => p.body).map((p) => p.id).sort();
    for (const id of ["p3", "p1"]) await store.loadPage(id);
    await vi.waitFor(() => expect(kept()).toEqual(["p1", "p3"]), { timeout: 5000 });
    expect(writes).toBe(1);
    room = 450_000;
    await store.loadPage("p2");
    await vi.waitFor(() => expect(kept()).toEqual(["p2"]), { timeout: 5000 });
    expect(storage.getItem("refreshed_at:https://s|a1")).not.toBeNull();
    store.stop();
  });

  it("stars a note and stretches a session once when the server's answers are lost", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Plan", favorite: false, updated_at: "2026-11-01T10:00:00Z", tags: [], links: [] }] });
    let lose = false;
    const fetch = async (url, init) => {
      const answer = await server.fetch(url, init);
      if (lose && init?.method !== "GET") throw new TypeError("fetch failed");
      return answer;
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const session = await store.startFocus(null, 25);
    await store.flush();
    const id = store.serverId(session.id);
    const planned = () => server.state.focusSessions.find((s) => s.id === id).planned_minutes;
    for (const [write, held] of [[() => store.favoritePage("p1"), () => server.state.pages[0].favorite], [() => store.stretchFocus(id, 15), planned]]) {
      lose = true;
      await write();
      await store.flush();
      // Another device stretches the session before this one sends again.
      if (held === planned) server.state.focusSessions.find((s) => s.id === id).planned_minutes += 15;
      const once = held();
      lose = false;
      await store.sync();
      expect(store.pending).toBe(0);
      expect(held()).toBe(once);
    }
    expect([server.state.pages[0].favorite, planned()]).toEqual([true, 55]);
    store.stop();
  });

  it("starts from what an earlier version kept: one offline copy, one outbox and its count", async () => {
    for (const full of [false, true]) {
      const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Plan", updated_at: "2026-11-01T10:00:00Z" }] });
      const before = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await before.refresh();
      await before.saveNow();
      before.stop();
      const copy = before.storage.getItem("snapshot:https://s|a1");
      expect(copy).toContain("Trip");
      const outbox = JSON.stringify({ outbox: [{ kind: "task.update", id: "t1", attrs: { title: "Buy oat milk" } }, { kind: "page.favorite", id: "p1" }] });
      const storage = memoryStorage({
        server: "https://s", token: "tok", account: "a1", snapshot: copy, cursor: "1", refreshed_at: String(Date.now()),
        "outbox:https://s|a1|u1": outbox, held_writes: JSON.stringify({ count: 2, key: "https://s|a1|u1", workspace: "Personal" })
      });
      if (full) {
        const setItem = storage.setItem;
        storage.setItem = (k, v) => {
          if (k.startsWith("snapshot:")) throw new DOMException("full", "QuotaExceededError");
          setItem(k, v);
        };
      }
      server.state.down = true;
      const store = Store.load(storage, { fetch: server.fetch });
      expect(store.pages.get("p1")?.title, `full: ${full}`).toBe("Trip");
      server.state.down = false;
      await store.refresh();
      await store.flush();
      const sent = server.state.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
      expect(sent, `full: ${full}`).toEqual(["PATCH /tasks/t1", "POST /pages/p1/favorite"]);
      expect(store.heldWrites, `full: ${full}`).toBe(0);
      store.stop();
    }
  });

  it("applies the change feed and refetches today when records change", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const todayCalls = () => server.state.requests.filter((r) => r.path === "/today").length;
    expect(todayCalls()).toBe(1);
    server.change("Task", { id: "t9", title: "New", status: "inbox", position: 0, tags: [] });
    server.change("Task", { id: "t1" }, "deleted");
    await store.sync();
    expect(store.inbox.map((t) => t.id)).toEqual(["t9"]);
    expect(store.cursor).toBe(server.state.cursor);
    expect(todayCalls()).toBe(2);
    await store.sync();
    expect(todayCalls()).toBe(2);
    // Today shows nothing of a note, but its tasks lose a deleted one.
    server.change("Page", { id: "p1", title: "Trip", body: "Pack", kind: "page" });
    await store.sync();
    expect(store.pages.get("p1")?.body).toBe("Pack");
    expect(todayCalls()).toBe(2);
    server.change("Page", { id: "p1" }, "deleted");
    await store.sync();
    expect(todayCalls()).toBe(3);
  });

  it("leaves a workspace deleted elsewhere only once the workspace list confirms it", async () => {
    const server = fakeServer();
    server.me.accounts.push({ id: "a2", name: "Work" }, { id: "a3", name: "Club" });
    let gone = null;
    const fetch = (url, init = {}) => {
      const account = init.headers?.["X-Aquamarine-Account"];
      if (account && account === gone) return Promise.resolve(new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();

    // A 404 from something in front of the server: the workspace is still listed.
    gone = "a1";
    await store.sync();
    expect(store.accountId).toBe("a1");
    expect(store.error).toBe("not found");

    const told = [];
    store.addEventListener("refused", (e) => told.push(e.detail));
    server.me.accounts.shift();
    await store.sync();
    expect(store.accountId).toBe(null);
    expect(store.accounts.map((a) => a.id)).toEqual(["a2", "a3"]);
    expect(store.error).toBe(null);
    expect(told).toEqual(["Personal was deleted, or you no longer have access to it."]);
  });

  it("picks up a theme and onboarding finished on another device", async () => {
    const { store, server } = make({ onboarded: false }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    expect(store.needsOnboarding).toBe(true);
    server.me.account.preferences.theme = "dark";
    server.me.account.onboarded = true;
    server.change("Account", { id: "a1" });
    await store.sync();
    expect(store.pref("theme")).toBe("dark");
    expect(store.needsOnboarding).toBe(false);
  });

  it("folds a burst of preference changes into one write without flickering back", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const writes = () => server.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH");
    store.updatePreferences({ accent: "teal" });
    // Once the first is on the wire, the other two wait as one entry.
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    store.updatePreferences({ accent: "rose" });
    store.updatePreferences({ accent: "green", font: "serif" });
    const seen = [];
    const off = store.subscribe(() => seen.push(store.pref("accent")));
    await store.flush();
    off();
    expect(writes().map((r) => r.body.preferences)).toEqual([{ accent: "teal" }, { accent: "green", font: "serif" }]);
    expect(new Set(seen)).toEqual(new Set(["green"]));
    expect(server.me.account.preferences.font).toBe("serif");
  });

  it("saves the pane layout without drawing screens again, and still tells background listeners", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    let screens = 0;
    let background = 0;
    store.addEventListener("change", () => screens++);
    const off = store.subscribe(() => background++);
    store.updatePreferences({ layout: { type: "leaf", widgets: ["today"] } });
    expect(store.pending).toBe(1);
    await store.flush();
    off();
    expect(server.me.account.preferences.layout).toEqual({ type: "leaf", widgets: ["today"] });
    expect(screens).toBe(0);
    expect(background).toBeGreaterThan(0);
    store.updatePreferences({ layout: {}, accent: "teal" });
    expect(screens).toBe(1);
  });

  it("keeps a member's own preference folded into a write the server refuses for a workspace key", async () => {
    const { store, server } = make({ managedPrefs: ["timezone"], preferences: { timezone: "UTC" } }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    store.updatePreferences({ accent: "teal" });
    store.updatePreferences({ timezone: "Europe/Paris" });
    store.updatePreferences({ font: "serif" });
    await store.flush();
    expect(server.me.account.preferences.font).toBe("serif");
    expect(server.me.account.preferences.timezone).toBe("UTC");
    expect(store.pref("font")).toBe("serif");
    expect(store.pref("timezone")).toBe("UTC");
    expect(refusals).toEqual(["Only workspace admins can do that."]);
  });

  it("keeps a page body across list refreshes and feed updates", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    expect(store.pages.get("p1").body).toContain("[[Other]]");
    await store.refresh();
    expect(store.pages.get("p1").body).toContain("[[Other]]");
    server.change("Page", { id: "p1", title: "Renamed", updated_at: "2026-11-03T11:00:00Z" });
    await store.sync();
    expect(store.pages.get("p1").title).toBe("Renamed");
    expect(store.pages.get("p1").body).toContain("[[Other]]");
  });

  it("while text is edited, draws screens again after a sync that brought a change, and not after one that brought nothing", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.sync();
    const field = document.body.appendChild(document.createElement("textarea"));
    field.focus();
    let screens = 0;
    let background = 0;
    store.addEventListener("change", () => screens++);
    const off = store.subscribe(() => background++);
    await store.sync();
    expect(screens).toBe(0);
    expect(background).toBeGreaterThan(0);
    server.change("Page", { id: "p1", title: "Renamed", updated_at: "2026-11-03T11:00:00Z" });
    await store.sync();
    off();
    field.remove();
    expect(screens).toBeGreaterThan(0);
  });

  it("draws screens again after a sync that brought nothing while no text is edited", async () => {
    const { store } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.sync();
    let screens = 0;
    store.addEventListener("change", () => screens++);
    await store.sync();
    expect(screens).toBeGreaterThan(0);
  });

  it("gets a change committed while a refresh loads the lists from the next sync", async () => {
    const server = fakeServer();
    let listed = null;
    const fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/me")) {
        await tick();
        await listed;
      }
      const response = server.fetch(url, init);
      if (path.endsWith("/tasks") && init.method === "GET") {
        listed = response.then(() => {
          const task = { id: "t9", title: "New", status: "inbox", position: 0, tags: [] };
          server.state.tasks.push(task);
          server.change("Task", task, "created");
        });
      }
      return response;
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.sync();
    expect(store.inbox.map((t) => t.id)).toContain("t9");
  });

  it("refetches everything when the server no longer keeps the changes after the cursor", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    // Deleted while this device was away, and the change row since pruned.
    server.state.tasks = [];
    server.state.cursor = 40;
    server.state.prunedBelow = 30;
    await store.sync();
    await vi.waitFor(() => expect(store.tasks.size).toBe(0));
    expect(store.cursor).toBe(40);
  });

  it.each([["PATCH", ["house"]], ["DELETE", []]])("brings what a tag was on after a %s of the tag elsewhere, also when the first fetch fails", async (method, tags) => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Buy milk", status: "todo", tags: ["home"] }] });
    let failing = false;
    const fetch = (url, init) => (failing && String(url).includes("/routines") ? Promise.reject(new TypeError("fetch failed")) : server.fetch(url, init));
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await server.fetch("https://s/api/v1/settings/tags/home", { method, body: JSON.stringify({ name: "house" }) });
    server.change("Tag", { id: "home" }, method === "DELETE" ? "deleted" : "updated");
    failing = true;
    await store.sync();
    await store.idle();
    expect(store.tasks.get("t1").tags).toEqual(["home"]);
    const version = store.extensionRecordsVersion;
    failing = false;
    await store.sync();
    await store.idle();
    expect(store.tasks.get("t1").tags).toEqual(tags);
    // The feed doesn't name an extension record that had the tag.
    expect(store.extensionRecordsVersion).toBeGreaterThan(version);
  });

  it("brings the other changes in while a list that a tag's change asks for fails, and what carries the tag after a restart", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: ["home"] }, { id: "t2", title: "Call mum", status: "inbox", position: 2, tags: [] }] });
    let failing = false;
    let writing = true;
    const fetch = (url, init) => {
      if (failing && String(url).includes("/routines")) return Promise.resolve(new Response(JSON.stringify({ error: "Internal server error" }), { status: 500 }));
      if (!writing && init?.method === "PATCH") return Promise.reject(new TypeError("fetch failed"));
      return server.fetch(url, init);
    };
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    // Kept across the restart, as a reload does.
    const session = memoryStorage();
    const store = new Store(storage, { fetch, session });
    await store.refresh();
    const before = store.cursor;
    await server.fetch("https://s/api/v1/settings/tags/home", { method: "PATCH", body: JSON.stringify({ name: "house" }) });
    server.change("Tag", { id: "home" });
    const added = { id: "t9", title: "New", status: "inbox", position: 3, tags: [] };
    server.state.tasks.push(added);
    server.change("Task", added, "created");
    failing = true;
    writing = false;
    await store.updateTask("t2", { title: "Call dad" });
    await store.sync();
    await store.idle();
    expect(store.tasks.get("t9")?.title).toBe("New");
    const later = { ...added, title: "Newer" };
    server.state.tasks.splice(-1, 1, later);
    server.change("Task", later);
    await store.sync();
    await store.idle();
    expect([store.tasks.get("t9").title, store.tasks.get("t2").title, store.tagsBehind]).toEqual(["Newer", "Call dad", true]);
    await store.saveNow();
    expect(Number(storage.getItem("cursor:https://s|a1"))).toBe(before);
    store.stop();

    failing = false;
    writing = true;
    const again = Store.load(storage, { fetch, session });
    await vi.waitFor(() => expect(again.tasks.get("t1").tags).toEqual(["house"]));
    await vi.waitFor(() => expect(server.state.tasks.find((t) => t.id === "t2").title).toBe("Call dad"));
    expect([again.tasks.get("t2").title, again.tagsBehind]).toEqual(["Call dad", false]);
    again.stop();
  });

  it("drops a kept page body on refresh when the page changed elsewhere", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    Object.assign(server.state.pages.find((p) => p.id === "p1"), { body: "theirs", updated_at: "2026-11-03T12:00:00Z" });
    await store.refresh();
    expect(store.pages.get("p1").body).toBeUndefined();
    expect((await store.loadPage("p1")).body).toBe("theirs");
  });

  it("loads every note when the server answers them a page at a time", async () => {
    const notes = Array.from({ length: 450 }, (_, i) => ({ id: `n${i}`, kind: "page", title: `Note ${i}`, updated_at: "2026-11-01T10:00:00Z" }));
    const folder = { id: "f1", kind: "folder", title: "Folder", updated_at: "2026-11-01T10:00:00Z" };
    const { store } = make({ pages: [folder, ...notes] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    expect(store.pages.size).toBe(451);
  });

  it("restores the snapshot before the first sync", async () => {
    const { store } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    // The first save waits for the sync to learn that nothing is encrypted.
    await store.saveNow();
    const again = new Store(store.storage, { fetch: async () => { throw new TypeError("offline"); } });
    again.restore();
    expect(again.inbox.map((t) => t.title)).toEqual(["Buy milk"]);
    expect(again.workspaceName).toBe("Personal");
  });

  it("starts from the change feed after a recent refresh and refetches everything after an old one", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.saveNow();
    server.change("Task", { id: "t9", title: "New", status: "inbox", position: 0, tags: [] });
    const paths = () => server.state.requests.map((r) => r.path);
    const relaunch = async () => {
      server.state.requests.length = 0;
      const again = Store.load(store.storage, { fetch: server.fetch });
      while (again.syncing || !again.syncedAt) await tick();
      again.stop();
      return again;
    };

    // A file added before the feed's cursor, which the feed no longer brings.
    server.state.attachments.push({ id: "f1", name: "map.png", content_type: "image/png", size: 1, sha256: "x", sealed: false, created_at: "", bytes: new Uint8Array([1]) });
    const recent = await relaunch();
    expect(paths()).not.toContain("/tasks");
    expect(paths()).toEqual(expect.arrayContaining(["/me", "/today"]));
    expect(recent.inbox.map((t) => t.id)).toContain("t9");
    await vi.waitFor(() => expect(recent.attachments.find("map.png")?.id).toBe("f1"));

    store.storage.setItem("refreshed_at:https://s|a1", String(Date.now() - 2 * 24 * 60 * 60 * 1000));
    await relaunch();
    expect(paths()).toContain("/tasks");
  });

  it("capture adds the task and updates preferences", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.capture("Call mum");
    expect(store.inbox.map((t) => t.title)).toEqual(["Buy milk", "Call mum"]);
    await store.updatePreferences({ theme: "dark" });
    expect(store.pref("theme")).toBe("dark");
    expect(server.state.requests.at(-1).headers["X-Aquamarine-Account"]).toBe("a1");
  });

  it("creates, edits and deletes tasks, keeping subtasks out of the list", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const made = await store.createTask({ title: "Pack", due_on: "2026-11-04" });
    await store.createTask({ title: "Socks", parent_id: made.id });
    expect(store.openTasks.map((t) => t.title)).toEqual(["Buy milk", "Pack"]);
    await store.flush();
    const pack = store.openTasks.find((t) => t.title === "Pack");
    expect(pack.id).not.toBe(made.id);
    expect(store.serverId(made.id)).toBe(pack.id);
    expect(server.state.requests.find((r) => r.body.title === "Socks").body.parent_id).toBe(pack.id);
    await store.updateTask(pack.id, { title: "Pack bags" });
    expect(store.tasks.get(pack.id).title).toBe("Pack bags");
    await store.deleteTask(pack.id);
    expect(store.tasks.has(pack.id)).toBe(false);
    await store.flush();
    expect(server.state.requests.at(-1)).toMatchObject({ method: "DELETE", path: `/tasks/${pack.id}` });
  });

  it("shows a reopened task with a time as planned before the server answers", async () => {
    const tasks = [
      { id: "t1", title: "Call", status: "done", position: 1, tags: [], scheduled_at: "2026-11-20T10:00:00.000Z" },
      { id: "t2", title: "Read", status: "done", position: 2, tags: [] }
    ];
    const { store, server } = make({ tasks }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    await store.reopenTask("t1");
    await store.reopenTask("t2");
    expect([store.tasks.get("t1").status, store.tasks.get("t2").status]).toEqual(["planned", "inbox"]);
  });
});

describe("held deletes", () => {
  it("keeps a deleted task hidden through a refresh and sends nothing while Undo is offered, and Undo brings back the same task", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    let end;
    const held = store.holdDelete("task", "t1", new Promise((r) => { end = r; }));
    expect(store.tasks.has("t1")).toBe(false);
    await store.refresh();
    expect(store.tasks.has("t1")).toBe(false);

    held.undo();
    expect(store.tasks.get("t1")).toMatchObject({ id: "t1", title: "Buy milk" });
    end();
    await tick();
    await store.flush();
    expect(server.state.requests.filter((r) => r.method === "DELETE")).toEqual([]);
    expect(server.state.tasks.map((t) => t.id)).toEqual(["t1"]);
  });

  it("puts a held subtask back in its place under its parent, even after the parent's subtasks are read again", async () => {
    const { store } = make({
      tasks: [
        { id: "p", title: "Trip", status: "inbox", position: 1, tags: [] },
        { id: "s1", title: "Pack", status: "inbox", position: 1, parent_id: "p", tags: [] },
        { id: "s2", title: "Book", status: "inbox", position: 2, parent_id: "p", tags: [] }
      ]
    }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadSubtasks("p");
    const held = store.holdDelete("task", "s1", new Promise(() => {}));
    await store.loadSubtasks("p");
    expect(store.subtasks.get("p").map((t) => t.id)).toEqual(["s2"]);
    held.undo();
    expect(store.subtasks.get("p").map((t) => t.id)).toEqual(["s1", "s2"]);
  });

  it("queues held deletes when the page is closing", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    store.holdDelete("task", "t1", new Promise(() => {}));
    await store.saveNow(true);
    await store.flush();
    expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual(["/tasks/t1"]);
  });

  it("deletes a project once the window ends, after which Undo refuses, and Undo before then gives its tasks the project back", async () => {
    const { store, server } = make({
      projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }, { id: "pr2", name: "Home", color: "blue", position: 1, archived_at: null }],
      tasks: [{ id: "a", title: "Report", status: "inbox", position: 1, project_id: "pr1", tags: [] }]
    }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const first = store.holdDelete("project", "pr1", new Promise(() => {}));
    expect(store.tasks.get("a").project_id).toBeNull();
    first.undo();
    expect(store.projects.has("pr1")).toBe(true);
    expect(store.tasks.get("a").project_id).toBe("pr1");

    let end;
    const second = store.holdDelete("project", "pr2", new Promise((r) => { end = r; }));
    end();
    await tick();
    await store.flush();
    expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual(["/projects/pr2"]);
    expect(() => second.undo()).toThrow("already deleted");
  });

  it("brings back a project whose delete was still held when the app stopped, with its tasks as they are now", async () => {
    const { store, server, session } = make({
      projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }],
      tasks: [{ id: "a", title: "Report", status: "inbox", position: 1, project_id: "pr1", tags: [] }]
    }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    store.holdDelete("project", "pr1", new Promise(() => {}));
    await store.completeTask("a");
    await store.saveNow();
    store.stop();

    const reopened = await Store.open(store.storage, { fetch: server.fetch, session });
    expect(reopened.projects.get("pr1")).toMatchObject({ name: "Work" });
    expect(reopened.tasks.get("a")).toMatchObject({ project_id: "pr1", status: "done" });
    reopened.stop();
  });

  it("deleting a held task again keeps the first hold, so its Undo still brings the task back", async () => {
    const { store } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const first = store.holdDelete("task", "t1", new Promise(() => {}));
    store.holdDelete("task", "t1", new Promise(() => {}));
    first.undo();
    expect(store.tasks.get("t1")).toMatchObject({ id: "t1", title: "Buy milk" });
  });

  it("keeps held tasks hidden when the answers to their create and edits arrive during the hold", async () => {
    const server = fakeServer({
      tasks: [
        { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] },
        { id: "p", title: "Trip", status: "inbox", position: 2, tags: [] },
        { id: "s1", title: "Pack", status: "inbox", position: 1, parent_id: "p", tags: [] }
      ]
    });
    let release;
    const held = new Promise((r) => { release = r; });
    const fetch = async (url, init = {}) => {
      if (init.method === "POST" || init.method === "PATCH") await held;
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.loadSubtasks("p");
    const made = await store.createTask({ title: "Book" });
    await store.updateTask("t1", { title: "Buy oat milk" });
    await store.updateTask("s1", { title: "Pack bags" });
    for (const id of [made.id, "t1", "s1"]) store.holdDelete("task", id, new Promise(() => {}));
    release();
    await store.flush();
    expect(store.pending).toBe(0);
    expect([...store.tasks.values()].map((t) => t.title)).toEqual(["Trip"]);
    expect(store.subtasks.get("p")).toEqual([]);
  });

  it("keeps a held task hidden when its edit is refused during the hold", async () => {
    const server = fakeServer();
    let release;
    const held = new Promise((r) => { release = r; });
    const fetch = async (url, init = {}) => {
      if (init.method !== "PATCH") return server.fetch(url, init);
      await held;
      return new Response(JSON.stringify({ error: "Title is too long" }), { status: 422 });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.updateTask("t1", { title: "Nope" });
    store.holdDelete("task", "t1", new Promise(() => {}));
    release();
    await store.flush();
    expect(store.pending).toBe(0);
    expect(store.tasks.has("t1")).toBe(false);
  });

  it("sends a held delete when the workspace changes inside the Undo window", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    try {
      await store.refresh();
      store.holdDelete("task", "t1", new Promise(() => {}));
      await store.switchWorkspace("a2");
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(server.state.requests.filter((r) => r.method === "DELETE" && r.path === "/tasks/t1").map((r) => r.headers["X-Aquamarine-Account"])).toEqual(["a1"]));
    } finally {
      store.stop();
    }
  });

  it("sends a held delete after a sign-out inside the Undo window, once the same person signs in again", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    try {
      await store.refresh();
      store.holdDelete("task", "t1", new Promise(() => {}));
      await store.signOut();
      await signIn(store, "ada@example.com");
      await vi.waitFor(() => expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toContain("/tasks/t1"));
    } finally {
      store.stop();
    }
  });

  it("sends a held delete after a 401 inside the Undo window, once the same person signs in again", async () => {
    const { store, server } = make({}, { server: "https://s", token: "old", account: "a1" });
    try {
      await store.refresh();
      store.holdDelete("task", "t1", new Promise(() => {}));
      server.state.unauthorized = true;
      await store.refresh();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      server.state.unauthorized = false;
      await signIn(store, "ada@example.com");
      await vi.waitFor(() => expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toContain("/tasks/t1"));
    } finally {
      store.stop();
    }
  });
});

describe("outbox", () => {
  it("keeps writes made while the server is down and sends them in order when it is back", async () => {
    const { store, server, session } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const made = await store.createTask({ title: "Pack" });
    await store.updateTask(made.id, { title: "Pack bags" });
    await store.completeTask("t1");
    await store.flush();
    expect(store.offline).toBe(true);
    expect(store.pending).toBe(3);
    expect(store.tasks.get(made.id).title).toBe("Pack bags");
    expect(store.tasks.get("t1").status).toBe("done");
    expect(server.state.requests.filter((r) => r.method !== "GET").map((r) => r.path)).toEqual(["/tasks"]);

    // The outbox survives a restart.
    await store.saveNow();
    const again = new Store(store.storage, { fetch: server.fetch, session });
    again.restore();
    await again.loadOutbox();
    expect(again.pending).toBe(3);
    expect(again.tasks.get(made.id).title).toBe("Pack bags");

    server.state.down = false;
    await again.sync();
    expect(again.pending).toBe(0);
    expect(again.offline).toBe(false);
    const sent = server.state.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
    const id = again.serverId(made.id);
    expect(sent.slice(1)).toEqual(["POST /tasks", `PATCH /tasks/${id}`, "POST /tasks/t1/complete"]);
    expect(server.state.requests.filter((r) => r.method === "POST" && r.path === "/tasks").map((r) => r.body.id)).toEqual([id, id]);
    expect(again.openTasks.map((t) => t.title)).toEqual(["Pack bags"]);
  });

  it("deletes a task and an event on the server when they are deleted while their create is out", async () => {
    const server = fakeServer();
    let release;
    const held = new Promise((r) => { release = r; });
    const fetch = async (url, init = {}) => {
      if (init.method === "POST" && /\/(tasks|calendar_events)$/.test(new URL(url).pathname)) await held;
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const task = await store.createTask({ title: "Pack" });
    const event = store.createEvent({ title: "Lunch", starts_at: "2026-11-03T12:00:00", ends_at: "2026-11-03T13:00:00" });
    await store.deleteTask(task.id);
    store.deleteEvent(event);
    release();
    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.tasks.map((t) => t.title)).toEqual(["Buy milk"]);
    expect(server.state.events).toEqual([]);
    expect([...store.tasks.values()].map((t) => t.title)).toEqual(["Buy milk"]);
    expect(store.today.events).toEqual([]);
  });

  it("sends a create that timed out after the server saved it with the same id, making no duplicate", async () => {
    const server = fakeServer();
    let dropAnswer = true;
    const fetch = async (url, init = {}) => {
      const response = await server.fetch(url, init);
      if (dropAnswer && init.method === "POST") {
        dropAnswer = false;
        throw new TypeError("timed out");
      }
      return response;
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.capture("Call mum");
    await store.createTask({ title: "Pack" });
    await store.flush();
    expect(store.pending).toBe(2);
    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.tasks.map((t) => t.title)).toEqual(["Buy milk", "Call mum", "Pack"]);
    expect(store.openTasks.map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum", "Pack"]);
  });

  it("keeps the outbox apart from the snapshot, so it outlives a dropped snapshot", async () => {
    const { store, server, session } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    await store.capture("Call mum");
    await store.saveNow();
    store.storage.removeItem("snapshot:https://s|a1");
    server.state.down = false;
    const again = new Store(store.storage, { fetch: server.fetch, session });
    await again.refresh();
    expect(again.pending).toBe(0);
    expect(server.state.tasks.map((t) => t.title)).toEqual(["Buy milk", "Call mum"]);
  });

  it("drops a note whose create was never kept, also when the list of phone entries names it", async () => {
    const { store, server, session } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const page = store.createPage("2026-11-03", "");
    await store.saveNow();
    const place = { id: "c-1", sent: "2026-11-03T08:00:00Z", pageId: page.id, anchor: "08:00", length: 4 };
    await store.writeKept(store.keptKey("capture_to_run"), JSON.stringify({ waiting: [place], running: [], asked: [] }));
    const outboxes = [...Array(store.storage.length).keys()].map((i) => store.storage.key(i)).filter((k) => store.storage.getItem(k).includes('"outbox"'));
    expect(outboxes).toHaveLength(1);
    store.storage.removeItem(outboxes[0]);
    const again = new Store(store.storage, { fetch: server.fetch, session });
    again.restore();
    expect(again.pages.has(page.id)).toBe(true);
    await again.loadOutbox();
    expect(again.pages.has(page.id)).toBe(false);
  });

  it("shows an unsent list capture as one task per line, and a line deleted before sending is deleted once it is", async () => {
    const { store, server, session } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const made = await store.capture("Shopping\n- milk\n- eggs\n- bread");
    expect(store.openTasks.map((t) => t.title)).toEqual(["Buy milk", "milk", "eggs", "bread"]);
    await store.deleteTask(made[1].id);
    await store.completeTask(made[2].id);
    await store.saveNow();
    const again = new Store(store.storage, { fetch: server.fetch, session });
    again.restore();
    await again.loadOutbox();
    server.state.down = false;
    await again.sync();
    expect(again.pending).toBe(0);
    expect(server.state.tasks.map((t) => [t.title, t.status])).toEqual([["Buy milk", "inbox"], ["milk", "inbox"], ["bread", "done"]]);
    expect([...again.tasks.keys()].some((id) => id.startsWith("local-"))).toBe(false);
    expect(again.serverId(made[2].id)).toBe(server.state.tasks[2].id);
  });

  it.each([
    ["## Groceries\n- milk\n- eggs", [["milk", null, ["groceries"]], ["eggs", null, ["groceries"]]]],
    ["Groceries:\n- milk", [["milk", null, ["groceries"]]]],
    ["# work stuff\n- email Bob", [["email Bob", null, ["work-stuff"]]]],
    ["WORK:\n1. email Bob", [["email Bob", "pr1", []]]],
    ["#work\n- email Bob", [["email Bob", "pr1", []]]],
    ["🏠 Home\n- vacuum", [["vacuum", "pr2", []]]],
    ["The Loft\n- vacuum", [["vacuum", "pr2", []]]],
    ["## Кухня!\n- vacuum", [["vacuum", "pr2", []]]],
    ["Shed\n- vacuum", [["vacuum", null, ["shed"]]]],
    ["Plot\n- vacuum", [["vacuum", "pr3", []]]],
    ["🛒 Groceries 🥛\n- milk", [["milk", null, ["groceries"]]]],
    ["## 🛒\n- milk", [["milk", null, []]]],
    ["## Home\n- vacuum\n\n## Work\n- email Bob", [["vacuum", "pr2", []], ["email Bob", "pr1", []]]],
    ["## Groceries\nmilk", [["## Groceries", null, []], ["milk", null, []]]],
    ["- milk\n## Later", [["milk", null, []]]],
    ["- [ ] milk\n* [x] eggs\n1. [ ] call Bob\n[ ] bread", [["milk", null, []], ["eggs", null, []], ["call Bob", null, []], ["bread", null, []]]]
  ])("shows an unsent capture's heading as the project or tag of the tasks under it: %j", async (text, want) => {
    const projects = [{ id: "pr1", name: "Work", keyword: "work", position: 0, archived_at: null }, { id: "pr2", name: "Home", keyword: null, other_names: ["The loft", "Кухня", "Shed", "Plot"], position: 1, archived_at: null }, { id: "pr3", name: "Garden", keyword: "plot", other_names: ["shed"], position: 2, archived_at: null }];
    const { store, server } = make({ projects }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const made = await store.capture(text);
    expect(made.map((t) => [t.title, t.project_id ?? null, t.tags])).toEqual(want);
  });

  // dates.rs `heading_context` has the same rows.
  it.each([
    [["garden", "allotment"], "garden"],
    [["allotment", "garden"], "allotment"],
    [["plain", "garden"], "garden"]
  ])("files a heading under the first project whose own it is: %j", async (order, want) => {
    const rows = { garden: { name: "Garden", keyword: null }, allotment: { name: "Allotment", keyword: "garden", other_names: ["Garden"] }, plain: { name: "Allotment", keyword: null, other_names: ["Garden"] } };
    // Listed last first, as only the position says the order.
    const projects = order.map((id, position) => ({ id, position, archived_at: null, ...rows[id] })).reverse();
    const { store, server } = make({ projects }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const [task] = await store.capture("Garden\n- rake");
    expect(task.project_id).toBe(want);
  });

  it("keeps every line of a refused list capture as a draft, and sends the lines as they read once retried", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.refuse = true;
    const made = await store.capture("milk\neggs\nbread");
    await store.flush();
    expect(store.openTasks.map((t) => t.title)).toEqual(["Buy milk", "milk", "eggs", "bread"]);
    expect(made.map((t) => store.draftError(t.id))).toEqual(["Title is too long", "Title is too long", "Title is too long"]);
    // Still unsynced, so signing out warns about it.
    expect(store.pending).toBe(1);

    server.state.refuse = false;
    await store.updateTask(made[1].id, { title: "free-range eggs" });
    await store.deleteTask(made[2].id);
    await store.retryDraft(made[0].id);
    expect(server.state.requests.filter((r) => r.path === "/captures").map((r) => r.body.text)).toEqual(["milk\neggs\nbread", "milk\nfree-range eggs"]);
    expect(server.state.tasks.map((t) => t.title)).toEqual(["Buy milk", "milk", "free-range eggs"]);
    expect(store.pending).toBe(0);
    expect(made.map((t) => store.draftError(t.id))).toEqual([null, null, null]);
  });

  it.each([[false, []], [true, ["Pack", "Mine", "Charger"]]])("deletes a made task offline with its subtask not yet sent, whole or not at all: another device's subtask %s", async (given, left) => {
    const server = fakeServer({ tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { id } = await store.createTask({ title: "Pack" });
    await store.flush();
    server.state.down = true;
    const sub = await store.createTask({ title: "Charger", parent_id: id });
    const refused = [];
    const task = { id, subtasks: [sub.id] };
    expect(await store.deleteMadeTasks([task], (t) => refused.push(t))).toEqual({ deleted: [task], refused: null });
    if (given) server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: store.serverId(id) });
    // The try made offline may still be ending.
    await store.flush();
    server.state.down = false;
    await store.flush();
    expect(server.state.tasks.map((t) => t.title)).toEqual(left);
    expect(refused).toEqual(given ? [task] : []);
    if (given) expect((await store.loadSubtasks(store.serverId(id))).map((t) => t.title)).toEqual(["Mine", "Charger"]);
    store.stop();
  });

  it.each([["during the Undo", false], ["after an Undo offline", true]])("deletes a made task when an older edit of the original is refused %s, and the Undo's own write is not", async (_, offline) => {
    const event = { id: "e1", title: "Standup", starts_at: "2026-11-02T10:00:00Z", ends_at: "2026-11-02T11:00:00Z", source: "aquamarine" };
    const server = fakeServer({ tasks: [], events: [event] });
    const refusing = (url, init = {}) => (init.method === "PATCH" && !server.state.down && String(init.body).includes("Too long") ? Promise.resolve(Response.json({ error: "Title is too long" }, { status: 422 })) : server.fetch(url, init));
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: refusing });
    await store.refresh();
    const { id } = await store.createTask({ title: "Standup" });
    await store.flush();
    server.state.down = true;
    store.updateEvent("e1", { title: "Too long" });
    store.updateEvent("e1", { excluded_dates: [] });
    await store.flush();
    server.state.down = offline;
    expect(await store.deleteMadeTasks([{ id }], undefined, ["e1"])).toEqual({ deleted: [{ id }], refused: null });
    server.state.down = false;
    await store.flush();
    await store.flush();
    expect([server.state.tasks, store.pending]).toEqual([[], 0]);
    store.stop();
  });

  it("keeps the subtasks of a refused task until it is sent again, and drops them with it when it is discarded", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const pack = async () => {
      server.state.refuse = true;
      const box = await store.createTask({ title: "pack the craft box" });
      await store.flush();
      const glue = await store.createTask({ title: "glue sticks", parent_id: box.id });
      await store.flush();
      server.state.refuse = false;
      await store.flush();
      expect(store.draftError(box.id)).toBe("Title is too long");
      expect(store.subtasks.get(box.id)).toMatchObject([{ id: glue.id, title: "glue sticks" }]);
      return box.id;
    };
    await store.retryDraft(await pack());
    const [, box, glue] = server.state.tasks;
    expect([box, glue]).toMatchObject([{ title: "pack the craft box" }, { title: "glue sticks", parent_id: box.id }]);
    expect(store.subtasks.get(box.id)).toMatchObject([{ id: glue.id }]);

    const told = [];
    store.addEventListener("refused", (e) => told.push(e.detail));
    await store.deleteTask(await pack());
    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.tasks).toHaveLength(3);
    expect(told).toEqual([]);
  });

  it.each([
    ["with its list on this device", true, false],
    ["whose list was never loaded here", false, false],
    ["after a restart", true, true]
  ])("keeps a subtask written offline as a draft of a task of its own when its task was deleted meanwhile, %s", async (_, loaded, restart) => {
    const made = make({ tasks: [{ id: "p", title: "Pack", status: "inbox", position: 1, tags: [] }] }, { server: "https://s", token: "tok", account: "a1" });
    const { server, session } = made;
    let { store } = made;
    const relaunch = async () => {
      await store.saveNow(true);
      store.stop();
      store = new Store(store.storage, { fetch: server.fetch, session });
      store.restore();
    };
    await store.refresh();
    if (loaded) await store.loadSubtasks("p");
    server.state.down = true;
    const sub = await store.createTask({ title: "Glue", parent_id: "p" });
    await store.updateTask(sub.id, { title: "Glue sticks" });
    await store.completeTask(sub.id);
    await store.flush();
    if (restart) await relaunch();
    server.state.tasks = [];
    server.state.down = false;
    const shown = () => [[...store.tasks.values()].map((t) => [t.title, t.parent_id, t.status]), store.notSaved, store.draftError(sub.id)];
    const draft = [[["Glue sticks", null, "done"]], [{ id: sub.id, kind: "task" }], "The task it was under was deleted"];
    await store.refresh();
    expect(shown()).toEqual(draft);
    await relaunch();
    await store.refresh();
    expect(shown()).toEqual(draft);

    await store.retryDraft(sub.id);
    expect(server.state.tasks.map((t) => [t.title, t.parent_id ?? null])).toEqual([["Glue sticks", null]]);
    expect(server.state.tasks[0].status).toBe("done");
    expect([store.pending, store.notSaved]).toEqual([0, []]);
    store.stop();
  });

  it("keeps a refused subtask when its task is deleted on another device, and drops it when the task is deleted here", async () => {
    const task = (id) => ({ id, title: "Pack", status: "inbox", position: 1, tags: [] });
    const { store, server } = make({ tasks: [task("p"), task("q")] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    for (const id of ["p", "q"]) {
      await store.loadSubtasks(id);
      server.state.refuse = true;
      await store.createTask({ title: `Glue ${id}`, parent_id: id });
      await store.flush();
      server.state.refuse = false;
    }
    store.apply({ type: "Task", record_id: "p", action: "deleted", record: null });
    await store.deleteTask("q");
    await store.flush();
    expect([...store.tasks.values()].map((t) => t.title)).toEqual(["Glue p"]);
    expect([store.notSaved.length, store.pending]).toEqual([1, 1]);
    store.stop();
  });

  describe("a subtask not saved yet whose task was deleted elsewhere", () => {
    const top = (id) => ({ id, title: `Task ${id}`, status: "inbox", position: 1, tags: [] });
    const GONE = "The task it was under was deleted";

    // `answer(method, path, body)` plays the server for one request; undefined
    // passes it on. `lose` saves the next create and loses its answer.
    async function open(ids = ["p"], { encrypted = false } = {}) {
      const server = fakeServer({ tasks: ids.map(top) });
      if (encrypted) server.state.encrypted.core = { pages: 1 };
      const session = memoryStorage();
      const at = { server, store: /** @type {any} */ (null), told: /** @type {string[]} */ ([]), answer: /** @type {any} */ (null), lose: false };
      const fetch = async (url, init = {}) => {
        const method = init.method || "GET", path = new URL(url).pathname.replace(/^\/api\/v1/, "");
        const given = await at.answer?.(method, path);
        if (given) return given;
        const answer = await server.fetch(url, init);
        if (!at.lose || method !== "POST" || path !== "/tasks") return answer;
        at.lose = false;
        throw new TypeError("fetch failed");
      };
      const start = (storage) => {
        at.store = new Store(storage, { fetch, session });
        at.store.addEventListener("refused", (e) => at.told.push(e.detail));
      };
      start(memoryStorage({ server: "https://s", token: "tok", account: "a1" }));
      onTestFinished(() => at.store.stop());
      await at.store.refresh();
      for (const id of ids) await at.store.loadSubtasks(id);
      return Object.assign(at, {
        relaunch: async () => {
          await at.store.saveNow(true);
          at.store.stop();
          start(at.store.storage);
          at.store.restore();
          await at.store.loadOutbox();
        },
        // Another device's delete, in the feed unless a refresh is to find it.
        gone: (id, feed = true) => {
          for (const t of server.state.tasks.filter((t) => t.id === id || t.parent_id === id)) {
            if (feed) server.state.changes.push({ id: ++server.state.cursor, type: "Task", record_id: t.id, action: "deleted", record: null });
          }
          server.state.tasks = server.state.tasks.filter((t) => t.id !== id && t.parent_id !== id);
        },
        refusedUnder: async (title, id) => {
          server.state.refuse = true;
          const sub = await at.store.createTask({ title, parent_id: id });
          await at.store.flush();
          server.state.refuse = false;
          return sub.id;
        },
        saved: () => server.state.tasks.map((t) => [t.title, t.parent_id ?? null, t.status]),
        drafts: () => [...at.store.tasks.values()].filter((t) => at.store.draftError(t.id)).map((t) => [t.title, t.parent_id, at.store.draftError(t.id)]),
        everywhere: (title) => [...at.store.tasks.values(), ...[...at.store.subtasks.values()].flat()].filter((t) => t.title === title).length
      });
    }
    const status = (code) => Response.json({ error: "No" }, { status: code });

    it.each([
      ["and the feed tells while the create is put off", true, false],
      ["and the create is answered 410", false, false],
      ["with a restart between each step", true, true],
      ["and was given a time once done, with no list of its task here", false, false, true]
    ])("is saved by Try again when the server had a first copy, %s", async (_, putOff, restart, timed = false) => {
      const at = await open();
      if (timed) at.store.subtasks.clear();
      const step = async () => { if (restart) await at.relaunch(); };
      at.lose = true;
      const { id } = await at.store.createTask({ title: "Glue", parent_id: "p" });
      await at.store.flush();
      expect(at.saved()).toEqual([["Task p", null, "inbox"], ["Glue", "p", "inbox"]]);
      at.server.state.down = true;
      await at.store.updateTask(id, { title: "Glue sticks" });
      await at.store.completeTask(id);
      if (timed) await at.store.updateTask(id, { scheduled_at: "2026-11-05T09:00:00Z" });
      await at.store.flush();
      await step();
      at.server.state.down = false;
      at.gone("p");
      if (putOff) at.answer = (method, path) => (method === "POST" && path === "/tasks" ? status(429) : undefined);
      await at.store.sync();
      at.answer = null;
      await step();
      expect(at.drafts()).toEqual([["Glue sticks", null, GONE]]);
      expect(at.store.tasks.get(id).status).toBe("done");
      expect(at.store.notSaved).toEqual([{ id, kind: "task" }]);

      at.lose = true;
      await at.store.retryDraft(id);
      await step();
      await at.store.sync();
      expect(at.saved()).toEqual([["Glue sticks", null, "done"]]);
      expect([at.store.pending, at.store.notSaved, at.everywhere("Glue sticks"), at.told]).toEqual([0, [], 1, []]);
    });

    it.each([["in two syncs", true], ["in one sync", false]])("is saved under its task when Undo of a merge brought that back, %s", async (_, between) => {
      const at = await open(["p", "q"]);
      const task = at.server.state.tasks.find((t) => t.id === "p");
      if (!between) await at.refusedUnder("Glue", "p");
      at.told.length = 0;
      at.gone("p");
      if (between) await at.store.sync();
      at.server.state.tasks.push(task);
      at.server.state.changes.push({ id: ++at.server.state.cursor, type: "Task", record_id: "p", action: "created", record: task });
      await at.store.sync();
      if (between) await at.store.createTask({ title: "Glue", parent_id: "p" });
      else await at.store.retryDraft(at.store.notSaved[0].id);
      await at.store.sync();
      expect(at.saved()).toEqual([["Task q", null, "inbox"], ["Task p", null, "inbox"], ["Glue", "p", "inbox"]]);
      expect([[...at.store.tasks.keys()].sort(), at.store.pending, at.store.notSaved, at.told]).toEqual([["p", "q"], 0, [], []]);
    });

    it("is saved once when the first copy was moved before the delete", async () => {
      const at = await open(["p", "q"]);
      at.lose = true;
      await at.store.createTask({ title: "Glue", parent_id: "p" });
      await at.store.flush();
      at.server.state.tasks.find((t) => t.title === "Glue").parent_id = "q";
      at.gone("p");
      let posts = 0;
      at.answer = (method, path) => (method === "POST" && path === "/tasks" && !posts++ ? status(429) : undefined);
      await at.store.sync();
      expect(at.saved()).toEqual([["Task q", null, "inbox"], ["Glue", "q", "inbox"]]);
      expect([at.store.pending, at.drafts()]).toEqual([0, []]);
      expect((await at.store.loadSubtasks("q")).map((t) => t.title)).toEqual(["Glue"]);
    });

    it("shows once while the feed has the first copy and its create still waits", async () => {
      const at = await open();
      at.lose = true;
      await at.store.createTask({ title: "Glue", parent_id: "p" });
      await at.store.flush();
      const copy = at.server.state.tasks.find((t) => t.title === "Glue");
      at.server.state.changes.push({ id: ++at.server.state.cursor, type: "Task", record_id: copy.id, action: "created", record: copy });
      at.answer = (method, path) => (method === "POST" && path === "/tasks" ? status(429) : undefined);
      await at.store.sync();
      expect(at.everywhere("Glue")).toBe(1);
      expect(await at.store.loadSubtasks("p")).toHaveLength(1);
      at.answer = null;
      await at.store.sync();
      expect([at.everywhere("Glue"), at.store.pending]).toEqual([1, 0]);
    });

    it.each([
      ["the subtask", "sub", "queued"], ["its task", "p", "queued"],
      ["the subtask", "sub", "held"], ["its task", "p", "held"],
      ["the subtask", "sub", "undone"], ["its task", "p", "undone"]
    ])("stays deleted when %s (%s) is deleted here during the lookup, %s", async (_, which, how) => {
      const at = await open();
      at.server.state.down = true;
      const { id } = await at.store.createTask({ title: "Glue", parent_id: "p" });
      await at.store.flush();
      at.server.state.down = false;
      at.gone("p", false);
      let end, held;
      const wait = new Promise((done) => { end = done; });
      at.answer = async (method, path) => {
        if (method !== "GET" || path !== "/tasks/p" || held) return;
        const target = which === "p" ? "p" : id;
        if (how === "queued") { held = true; void at.store.deleteTask(target); }
        else held = at.store.holdDelete("task", target, wait);
      };
      await at.store.flush();
      expect(at.everywhere("Glue")).toBe(0);
      if (how === "undone") held.undo();
      else end();
      await tick();
      await at.store.flush();
      await at.store.flush();
      const back = how === "undone";
      expect(at.drafts()).toEqual(back ? [["Glue", null, GONE]] : []);
      expect([at.everywhere("Glue"), at.store.pending, at.store.tasks.has("p")]).toEqual([back ? 1 : 0, back ? 1 : 0, false]);
      expect(at.told).toEqual([]);
    });

    it.each([[false, false], [true, false], [false, true], [true, true]])("follows a delete of its task still held when the connection is back: undone %s, refused before %s", async (undone, refused) => {
      const at = await open();
      if (refused) await at.refusedUnder("Glue", "p");
      at.server.state.down = true;
      if (!refused) await at.store.createTask({ title: "Glue", parent_id: "p" });
      await at.store.flush();
      let end;
      const held = at.store.holdDelete("task", "p", new Promise((done) => { end = done; }));
      at.server.state.down = false;
      at.gone("p");
      await at.store.sync();
      await at.store.sync();
      expect([at.everywhere("Glue"), at.store.pending]).toEqual([0, 1]);
      if (undone) held.undo();
      else end();
      await tick();
      await at.store.sync();
      expect(at.drafts()).toEqual(undone ? [["Glue", null, refused ? "Title is too long" : GONE]] : []);
      expect([at.everywhere("Glue"), at.store.pending, at.store.tasks.has("p"), at.told]).toEqual([undone ? 1 : 0, undone ? 1 : 0, false, []]);
    });

    it.each([["a day later", 503], ["after a reset", 503], ["after signing in again", 503], ["after a reset", 403], ["after a reset", 503, false]])("becomes a draft with its reason once a full refresh runs %s, for each subtask of each deleted task, each asked for once while that answers %s, its list loaded here: %s", async (when, code, listed = true) => {
      const at = await open(["p", "q", "kept"], { encrypted: when === "a day later" });
      if (!listed) at.store.subtasks.clear();
      for (const [title, id] of [["One", "p"], ["Two", "p"], ["Three", "p"], ["Four", "q"], ["Five", "kept"]]) await at.refusedUnder(title, id);
      at.gone("p", false);
      at.gone("q", false);
      const lookups = /** @type {string[]} */ ([]);
      // The list stops at 5000 tasks, so a task it lacks can still be there.
      at.answer = (method, path) => {
        if (method === "GET" && path === "/tasks") return Response.json([]);
        if (/^\/tasks\/(p|q|kept)$/.test(path)) { lookups.push(path); return status(code); }
      };
      const next = async () => { await at.store.idle(); await at.store.sync(); await at.store.idle(); };
      if (when === "a day later") {
        await at.relaunch();
        at.store.writeCopy("refreshed_at", Date.now() - 25 * 3600_000);
        at.store.start();
      } else if (when === "after a reset") {
        at.server.state.cursor += 10;
        at.server.state.prunedBelow = at.server.state.cursor;
        await at.store.sync();
      } else {
        at.server.state.unauthorized = true;
        await at.store.sync();
        expect(at.store.signedIn).toBe(false);
        at.server.state.unauthorized = false;
        await signIn(at.store, "ada@example.com");
        await tick();
      }
      await next();
      expect([at.drafts(), at.store.pending]).toEqual([[], 5]);
      lookups.length = 0;
      await next();
      // A sync sends twice, and each time stops asking at the first 503.
      expect(lookups).toEqual(["/tasks/p", "/tasks/q", "/tasks/kept"].slice(0, code === 503 ? 2 : 3));

      const lookup = at.answer;
      at.answer = (method, path) => (path === "/tasks" ? lookup(method, path) : undefined);
      await next();
      const reason = "Title is too long";
      const drafts = [["One", null, reason], ["Two", null, reason], ["Three", null, reason], ["Four", null, reason]];
      expect(at.drafts()).toEqual(drafts);
      await at.relaunch();
      at.answer = null;
      await at.store.refresh();
      expect(at.drafts()).toEqual(drafts);
      const asked = at.server.state.requests.length;
      await at.store.sync();
      expect(at.server.state.requests.slice(asked).filter((r) => r.path.startsWith("/tasks"))).toEqual([]);

      const [one, two] = [...at.store.tasks.values()].filter((t) => t.title === "One" || t.title === "Two");
      await at.store.retryDraft(one.id);
      await at.store.deleteTask(two.id);
      expect(at.saved()).toEqual([["Task kept", null, "inbox"], ["One", null, "inbox"]]);
      expect(at.store.pending).toBe(3);
    });

    it("stays as a draft when the task was made here, its answer was lost and it was deleted", async () => {
      const at = await open();
      at.lose = true;
      const box = await at.store.createTask({ title: "Box" });
      await at.store.flush();
      at.server.state.down = true;
      const glue = await at.store.createTask({ title: "Glue", parent_id: box.id });
      await at.store.completeTask(glue.id);
      await at.store.flush();
      at.server.state.tasks = [top("p")];
      at.server.state.down = false;
      await at.store.flush();
      expect(at.drafts()).toEqual([["Glue", null, GONE]]);
      expect([at.store.tasks.has(box.id), at.store.tasks.get(glue.id).status]).toEqual([false, "done"]);
    });

    it("stays queued for its workspace when the workspace is left during the lookup", async () => {
      const at = await open();
      at.server.me.accounts.push({ id: "a2", name: "Other" });
      const id = await at.refusedUnder("Glue", "p");
      at.gone("p");
      let left;
      at.answer = async (method, path) => {
        if (path !== "/tasks/p" || left) return;
        left = at.store.leave("token");
        await left;
      };
      await at.store.refresh();
      expect(left).toBeTruthy();
      expect([at.store.tasks.size, at.store.outbox]).toEqual([0, []]);
      const kept = [...Array(at.store.storage.length).keys()].map((i) => at.store.storage.getItem(at.store.storage.key(i))).find((text) => text?.includes('"outbox":['));
      expect(JSON.parse(kept).outbox).toMatchObject([{ id, attrs: { parent_id: "p" }, refused: "Title is too long" }]);
    });
  });

  it("keeps a refused task as a draft until a fixed title is sent, and sends nothing for a discarded one", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const posts = () => server.state.requests.filter((r) => r.method === "POST" && r.path === "/tasks").map((r) => r.body.title);
    server.state.refuse = true;
    const task = await store.createTask({ title: "A very long title" });
    await store.flush();
    expect(store.tasks.get(task.id).title).toBe("A very long title");
    expect(store.draftError(task.id)).toBe("Title is too long");

    // Tried again unchanged, it is refused again and the text stays.
    await store.retryDraft(task.id);
    expect(store.draftError(task.id)).toBe("Title is too long");
    expect(store.tasks.get(task.id).title).toBe("A very long title");

    await store.updateTask(task.id, { title: "Short" });
    expect(store.pending).toBe(2);
    server.state.refuse = false;
    await store.retryDraft(task.id);
    expect(posts()).toEqual(["A very long title", "A very long title", "Short"]);
    const sent = server.state.tasks.find((t) => t.title === "Short");
    expect(server.state.requests.at(-1)).toMatchObject({ method: "PATCH", path: `/tasks/${sent.id}`, body: { title: "Short" } });
    expect(store.draftError(task.id)).toBeNull();
    expect(store.pending).toBe(0);

    server.state.refuse = true;
    const other = await store.createTask({ title: "Nope" });
    await store.flush();
    server.state.refuse = false;
    const before = server.state.requests.length;
    await store.deleteTask(other.id);
    await store.flush();
    expect(store.tasks.has(other.id)).toBe(false);
    expect(store.draftError(other.id)).toBeNull();
    expect(server.state.requests.slice(before).filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("says unsent changes are at risk when the outbox cannot be saved", async () => {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const setItem = storage.setItem;
    storage.setItem = (k, v) => {
      if (k.startsWith("outbox:")) throw new DOMException("full", "QuotaExceededError");
      setItem(k, v);
    };
    const server = fakeServer();
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    const warnings = [];
    store.addEventListener("outbox-at-risk", () => warnings.push(store.outboxAtRisk));
    server.state.down = true;
    await store.capture("Call mum");
    await store.saveNow();
    expect(warnings).toEqual([true]);
    expect(store.unsaved).toBe(false);
  });

  it("shows the calendar while the server is down, from the last fetch and the tasks on this device", async () => {
    const standup = { id: "e1", title: "Standup", starts_at: "2026-11-05T10:00:00", ends_at: "2026-11-05T10:30:00", all_day: false };
    const { store, server, session } = make({ events: [standup] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.calendar("2026-11-02", "2026-11-08");

    server.state.down = true;
    await store.updateTask("t1", { scheduled_at: "2026-11-05T09:00:00" });
    const offline = await store.calendar("2026-11-02", "2026-11-08");
    expect(store.offline).toBe(true);
    const thursday = offline.days.find((d) => d.date === "2026-11-05");
    expect(thursday.events.map((e) => e.title)).toEqual(["Standup"]);
    expect(thursday.scheduled.map((t) => t.title)).toEqual(["Buy milk"]);
    expect(offline.hours[0]).toBe(8);

    // Survives a restart with the server still down.
    await store.saveNow(true);
    const again = new Store(store.storage, { fetch: server.fetch, session });
    again.restore();
    const restored = await again.calendar("2026-11-02", "2026-11-08");
    expect(restored.days.find((d) => d.date === "2026-11-05").events.map((e) => e.title)).toEqual(["Standup"]);
  });

  it("shares one calendar request per range and zone, and asks again after a write is sent", async () => {
    const { store, server } = make({ events: [] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const gets = () => server.state.requests.filter((r) => r.method === "GET" && r.path === "/calendar");
    const before = gets().length;
    let release;
    server.state.hold = new Promise((r) => { release = r; });
    const asked = [store.calendar("2026-11-02", "2026-11-08"), store.calendar("2026-11-02", "2026-11-08"), store.calendar("2026-11-02", "2026-11-08", "Europe/Paris")];
    await vi.waitFor(() => expect(gets().length - before).toBe(2));
    // A write sent while that request is out: the next ask waits for it and reads the range again.
    store.createEvent({ title: "Lunch", starts_at: "2026-11-04T12:00:00", ends_at: "2026-11-04T13:00:00" });
    const after = store.calendar("2026-11-02", "2026-11-08");
    server.state.hold = null;
    release();
    const [first, second] = await Promise.all(asked);
    expect(first).toEqual(second);
    const lunch = (await after).days.find((d) => d.date === "2026-11-04").events.map((e) => e.title);
    expect(lunch).toEqual(["Lunch"]);
    const sent = server.state.requests.slice(before).map((r) => `${r.method} ${r.path}`).filter((r) => r.endsWith("/calendar") || r.endsWith("/calendar_events"));
    expect(sent).toEqual(["GET /calendar", "GET /calendar", "POST /calendar_events", "GET /calendar"]);

    // A write sent outside the outbox, as calendar feed settings send theirs.
    const now = gets().length;
    server.state.hold = new Promise((r) => { release = r; });
    const held = store.calendar("2026-11-02", "2026-11-08");
    await vi.waitFor(() => expect(gets().length - now).toBe(1));
    const feed = store.api.addCalendarFeed("https://example.com/feed.ics").catch(() => {});
    const later = store.calendar("2026-11-02", "2026-11-08");
    await vi.waitFor(() => expect(gets().length - now).toBe(2));
    server.state.hold = null;
    release();
    await Promise.all([held, later, feed]);
  });

  it("keeps calendar event writes made while the server is down and sends them once it is back", async () => {
    const standup = { id: "e1", title: "Standup", starts_at: "2026-11-05T10:00:00", ends_at: "2026-11-05T10:30:00", all_day: false };
    const review = { id: "e2", title: "Review", starts_at: "2026-11-06T15:00:00", ends_at: "2026-11-06T16:00:00", all_day: false };
    const { store, server, session } = make({ events: [standup, review] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.calendar("2026-11-02", "2026-11-08");

    server.state.down = true;
    store.createEvent({ title: "Lunch", starts_at: "2026-11-04T12:00:00", ends_at: "2026-11-04T13:00:00" });
    store.updateEvent("e1", { starts_at: "2026-11-06T09:00:00", ends_at: "2026-11-06T09:30:00" });
    store.deleteEvent("e2");
    await store.flush();
    const titles = (cal, date) => cal.days.find((d) => d.date === date).events.map((e) => e.title);
    const offline = await store.calendar("2026-11-02", "2026-11-08");
    expect(titles(offline, "2026-11-04")).toEqual(["Lunch"]);
    expect(titles(offline, "2026-11-05")).toEqual([]);
    expect(titles(offline, "2026-11-06")).toEqual(["Standup"]);

    await store.saveNow();
    const again = new Store(store.storage, { fetch: server.fetch, session });
    again.restore();
    expect(titles(await again.calendar("2026-11-02", "2026-11-08"), "2026-11-04")).toEqual(["Lunch"]);

    server.state.down = false;
    await again.sync();
    expect(again.pending).toBe(0);
    expect(server.state.events.map((e) => [e.title, e.starts_at])).toEqual([["Standup", "2026-11-06T09:00:00"], ["Lunch", "2026-11-04T12:00:00"]]);
    const online = await again.calendar("2026-11-02", "2026-11-08");
    expect(titles(online, "2026-11-04")).toEqual(["Lunch"]);
    expect(titles(online, "2026-11-06")).toEqual(["Standup"]);
  });

  it("reorders and archives projects locally and sends the writes, with the new project's server id, once back online", async () => {
    const projects = [{ id: "pr1", name: "Work", position: 0, archived_at: null }, { id: "pr2", name: "Home", position: 1, archived_at: null }];
    const { store, server } = make({ projects }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const made = await store.createProject({ name: "Side", color: "rose" });
    await store.reorderProjects([made.id, "pr2", "pr1"]);
    await store.archiveProject("pr1");
    await store.flush();
    expect(store.pending).toBe(3);
    expect(store.projectList.map((p) => p.name)).toEqual(["Side", "Home"]);
    expect(store.archivedProjects.map((p) => p.name)).toEqual(["Work"]);

    server.state.down = false;
    await store.sync();
    expect(store.pending).toBe(0);
    const sent = server.state.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
    expect(sent.slice(1)).toEqual(["POST /projects", "POST /projects/reorder", "POST /projects/pr1/archive"]);
    const id = store.serverId(made.id);
    expect(server.state.requests.find((r) => r.path === "/projects/reorder").body.ids).toEqual([id, "pr2", "pr1"]);
    expect(store.projectList.map((p) => p.id)).toEqual([id, "pr2"]);
  });

  it("queues routine, page and task actions offline and sends them in order, with a new task's server id in the reorder", async () => {
    const routines = [{ id: "r1", name: "Morning", position: 0, archived_at: null, steps: [{ id: "r1s1", name: "Stretch", estimated_seconds: 60, predicted_seconds: 45 }], predicted_seconds: 45 }];
    const { store, server } = make({ routines }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;

    const made = await store.createRoutine({ name: "Evening", steps_attributes: [{ name: "Read", estimated_seconds: 600 }] });
    await store.updateRoutine("r1", { name: "Dawn", steps_attributes: [{ id: "r1s1", name: "Stretch", estimated_seconds: 60 }, { name: "Coffee", estimated_seconds: 120 }] });
    await store.archiveRoutine(made.id);
    await store.favoritePage("p1");
    await store.archivePage("p1");
    const task = await store.createTask({ title: "Pack bags" });
    await store.pauseTask("t1");
    await store.reorderTasks([task.id, "t1"]);
    await store.flush();
    expect(store.pending).toBe(8);
    // The local records already show the writes.
    expect(store.routineList.map((r) => r.name)).toEqual(["Dawn"]);
    expect(store.routines.get("r1").steps.map((s) => [s.name, s.predicted_seconds])).toEqual([["Stretch", 45], ["Coffee", 120]]);
    expect(store.archivedRoutines.map((r) => r.name)).toEqual(["Evening"]);
    expect(store.pageList).toEqual([]);
    expect(store.archivedPages.map((p) => [p.title, p.favorite])).toEqual([["Home", true]]);
    expect(store.tasks.get("t1").paused_at).toBeTruthy();
    expect(store.inbox.map((t) => t.title)).toEqual(["Pack bags", "Buy milk"]);

    server.state.down = false;
    const attemptsWhileDown = server.state.requests.length;
    await store.sync();
    expect(store.pending).toBe(0);
    const sent = server.state.requests.slice(attemptsWhileDown).filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
    const routineId = store.serverId(made.id);
    expect(sent).toEqual([
      "POST /routines", "PATCH /routines/r1", `POST /routines/${routineId}/archive`, "POST /pages/p1/favorite", "POST /pages/p1/archive",
      "POST /tasks", "POST /tasks/t1/pause", "POST /tasks/reorder"
    ]);
    expect(server.state.requests.find((r) => r.path === "/tasks/reorder").body.ids).toEqual([store.serverId(task.id), "t1"]);
    expect(store.routines.get("r1").steps.map((s) => s.name)).toEqual(["Stretch", "Coffee"]);
    expect(store.archivedRoutines.map((r) => r.id)).toEqual([routineId]);
  });

  it("plans a focus session with no task length for the Focus length preference", async () => {
    const { store } = make({ preferences: { focus_minutes: 40 } }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    expect((await store.startFocus(null)).planned_minutes).toBe(40);
  });

  it("extends a session with auto-extend each time its time runs out, with no screen open", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    vi.useFakeTimers({ now: Date.now(), toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const session = await store.startFocus(null, 20);
      await store.autoExtendFocus(session.id, true);
      vi.advanceTimersByTime(19 * 60000);
      expect(store.runningFocus.planned_minutes).toBe(20);
      vi.advanceTimersByTime(60000);
      expect(store.runningFocus.planned_minutes).toBe(35);
      vi.advanceTimersByTime(15 * 60000);
      expect(store.runningFocus.planned_minutes).toBe(50);
      await store.autoExtendFocus(session.id, false);
      vi.advanceTimersByTime(30 * 60000);
      expect(store.runningFocus.planned_minutes).toBe(50);
      vi.useRealTimers();
      await store.flush();
      const stretches = server.state.requests.filter((r) => r.method === "PATCH" && r.body?.delta === 15).map((r) => r.body.if_planned_minutes);
      expect(stretches).toEqual([20, 35]);
    } finally {
      vi.useRealTimers();
      store.stop();
    }
  });

  it("runs a focus session and marks notifications offline, sending the session with its own times once back", async () => {
    const { store, server, session: tab } = make({ notifications: [{ id: "n1", kind: "due", title: "Milk", body: null, path: null, read_at: null, created_at: "2026-11-03T09:00:00Z" }] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    const session = await store.startFocus("t1", 10);
    expect(store.runningFocus.id).toBe(session.id);
    expect(await store.startFocus(null)).toBe(store.runningFocus);
    await store.stretchFocus(session.id, 5);
    await store.finishFocus(session.id, "finished", "done");
    await store.markNotification("n1");
    await store.flush();
    expect(store.runningFocus).toBeNull();
    expect(store.focusHistory[0]).toMatchObject({ id: session.id, planned_minutes: 15, outcome: "finished", task_title: "Buy milk" });
    expect(store.tasks.get("t1").status).toBe("done");
    expect(store.unreadCount).toBe(0);
    expect(store.pending).toBe(4);

    await store.saveNow();
    const again = new Store(store.storage, { fetch: server.fetch, session: tab });
    again.restore();
    server.state.down = false;
    const before = server.state.requests.length;
    await again.sync();
    expect(again.pending).toBe(0);
    const sent = server.state.requests.slice(before).filter((r) => r.method !== "GET");
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /focus_sessions", "PATCH /focus_sessions/f1", "POST /focus_sessions/f1/finish", "PATCH /notifications/n1"]);
    expect(sent[0].body).toMatchObject({ task_id: "t1", planned_minutes: 10, started_at: session.started_at });
    expect(sent[2].body).toMatchObject({ outcome: "finished", then: "done", ended_at: again.focusHistory[0].ended_at });
    expect(again.focusHistory[0]).toMatchObject({ id: "f1", started_at: session.started_at });
    expect(again.notifications.get("n1").read_at).toBeTruthy();
  });

  it("opens the daily note, a cached page and search from this device while the server is down", async () => {
    const { store, server } = make({ pages: [
      { id: "p1", title: "Plan", body: "Buy [[Other]] things", updated_at: "2026-11-03T10:00:00Z" },
      { id: "p2", title: "Daily note", body: "# {{date}}\n\n- [ ] plan {{title}}", template: true, updated_at: "2026-11-03T10:00:00Z" }
    ] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    await store.loadPage("p2");
    server.state.down = true;
    expect((await store.loadPage("p1")).body).toBe("Buy [[Other]] things");
    expect(store.offline).toBe(true);
    const daily = await store.dailyPage();
    expect(daily.title).toBe("2026-11-03");
    expect(daily.body).toBe("# 2026-11-03\n\n- [ ] plan 2026-11-03");
    expect(store.pages.get(daily.parent_id).title).toBe("Daily notes");
    expect(await store.dailyPage()).toBe(store.pages.get(daily.id));
    expect(store.localSearch("other").pages.map((p) => p.title)).toEqual(["Plan"]);
    expect(store.localSearch("milk").tasks.map((t) => t.title)).toEqual(["Buy milk"]);
    await store.flush();

    server.state.down = false;
    await store.sync();
    expect(store.pending).toBe(0);
    expect(store.pageByTitle("2026-11-03").id).toBe(store.serverId(daily.id));
    const sent = server.state.pages.filter((p) => p.title === "2026-11-03");
    expect(sent).toHaveLength(1);
    expect(sent[0].parent_id).toBe(server.state.pages.find((p) => p.title === "Daily notes").id);
  });

  // The table the server's parser is tested with (dates/search_cases.json),
  // through this device's search, with the date format each row names.
  it.each(searchDates.cases.map((c) => [c.query, c.order ?? null, c.titles]))("finds the daily notes the search %j names, as the server does (date format %s)", async (query, order, titles) => {
    const preferences = order ? { date_format: order } : {};
    const pages = searchDates.titles.map((title, i) => ({ id: `n${i}`, kind: "page", title, body: "", updated_at: "2026-11-01T10:00:00Z" }));
    const { store } = make({ pages, preferences }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    // Titles that hold the text match as text as well.
    const daily = searchDates.titles.filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t));
    const asText = daily.filter((t) => t.includes(query.trim().toLowerCase()));
    const found = store.localSearch(query).pages.map((p) => p.title).filter((t) => daily.includes(t));
    expect(found.sort()).toEqual([...new Set([...titles, ...asText])].sort());
    store.stop();
  });

  it("files a daily note made on this device under a folder, never a note titled like the folder", async () => {
    const { store } = make({ pages: [
      { id: "n1", kind: "page", title: "Daily notes", body: "How I keep my days", updated_at: "2026-11-03T10:00:00Z" }
    ] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const daily = await store.dailyPageFor("2026-11-04");
    const parent = store.pages.get(daily.parent_id);
    expect(parent.kind).toBe("folder");
    expect(parent.id).not.toBe("n1");
    expect((await store.dailyPageFor("2026-11-05")).parent_id).toBe(parent.id);
    store.stop();
  });

  it("makes no note for another day while it may exist but isn't here, or is archived", async () => {
    const { store } = make({ pages: [
      { id: "n1", kind: "page", title: "2026-11-01", body: "", archived_at: "2026-11-02T10:00:00Z", updated_at: "2026-11-02T10:00:00Z" }
    ] }, { server: "https://s", token: "tok", account: "a1" });
    await expect(store.dailyPageFor("2026-11-02", { sure: true })).rejects.toThrow("The note for 2026-11-02 isn't on this device yet.");
    await store.refresh();
    await expect(store.dailyPageFor("2026-11-01")).rejects.toThrow("The note for 2026-11-01 is archived.");
    expect(store.pageList.filter((p) => p.title.startsWith("2026-11-0"))).toEqual([]);
    store.stop();
  });

  it("asks to unlock the notes before making another day's note while a locked one may be it", async () => {
    const { store } = make({ pages: [
      { id: "l", kind: "page", title: "", locked: true, updated_at: "2026-11-02T10:00:00Z" }
    ] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await expect(store.dailyPageFor("2026-11-02", { sure: true })).rejects.toThrow("Unlock your notes to try again.");
    expect(store.pageList.filter((p) => p.title === "2026-11-02")).toEqual([]);
    store.stop();
  });

  it("keeps a newer local edit when the answer to an older write arrives", async () => {
    const server = fakeServer({ pages: [
      { id: "p1", title: "Plan", updated_at: "2026-11-01T10:00:00Z" },
      { id: "f1", kind: "folder", title: "Work", updated_at: "2026-11-01T10:00:00Z" },
      { id: "f2", kind: "folder", title: "Home", updated_at: "2026-11-01T10:00:00Z" }
    ] });
    // The connection drops right after the first move is answered.
    const fetch = async (url, init) => {
      const response = await server.fetch(url, init);
      if (init?.method === "PATCH") server.state.down = true;
      return response;
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    store.movePage("p1", "f1");
    store.movePage("p1", "f2");
    await store.flush();
    expect(store.pending).toBe(1);
    expect(store.pages.get("p1").parent_id).toBe("f2");
  });

  it("puts a record back to the server's version when the write is refused", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.refuse = true;
    await store.updateTask("t1", { title: "Nope" });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(store.tasks.get("t1").title).toBe("Buy milk");
    expect(store.error).toBe("Title is too long");
  });

  it("keeps the text of a refused note edit as a conflict copy before putting the note back", async () => {
    const server = fakeServer();
    const fetch = (url, init = {}) => init.method === "PATCH" && new URL(url).pathname.endsWith("/pages/p1")
      ? Promise.resolve(new Response(JSON.stringify({ error: "Body is too long" }), { status: 422 }))
      : server.fetch(url, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.loadPage("p1");
    await store.updatePage("p1", { body: "mine" });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(store.pages.get("p1").body).toBe("# Hello\n\nSee [[Other]]");
    expect(server.state.pages.map((p) => [p.title, p.body])).toEqual([["Home", undefined], ["Home (conflict copy)", "mine"]]);
  });

  it("keeps the text of a refused canvas edit as a canvas", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Board", kind: "canvas", body: "", updated_at: "2026-11-01T10:00:00Z" }] });
    const fetch = (url, init = {}) => init.method === "PATCH" && new URL(url).pathname.endsWith("/pages/p1")
      ? Promise.resolve(new Response(JSON.stringify({ error: "Body is too long" }), { status: 422 }))
      : server.fetch(url, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.loadPage("p1");
    await store.updatePage("p1", { body: '{"nodes":[]}' });
    await store.flush();
    expect(server.state.pages.map((p) => [p.title, p.kind])).toEqual([["Board", "canvas"], ["Board (conflict copy)", "canvas"]]);
  });

  it("keeps a write queued when the server answers with a rate limit", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.refuse = 429;
    await store.updateTask("t1", { title: "Buy oat milk" });
    await store.flush();
    expect(store.pending).toBe(1);
    expect(store.tasks.get("t1").title).toBe("Buy oat milk");

    server.state.refuse = false;
    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.tasks.find((t) => t.id === "t1").title).toBe("Buy oat milk");
  });

  it("keeps a note edit queued, with no conflict copy, when the server met another change twice", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    server.state.deadlocks = 1;
    await store.updatePage("p1", { body: "mine" });
    await store.flush();
    expect(store.pending).toBe(1);
    expect(store.error).toBe("The note or one of its tags changed meanwhile. Try again.");
    expect(store.pages.get("p1").body).toBe("mine");

    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.pages.map((p) => [p.title, p.body])).toEqual([["Home", "mine"]]);
  });

  it("keeps a page out of the trash when it was published from another device before the trash flushed", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    server.state.down = true;
    await store.archivePage("p1");
    await store.flush();
    server.state.pages.find((p) => p.id === "p1").publication = { path: "/p/home-abc123", live: true, stale: false, published_at: "2026-11-03T11:00:00Z" };
    server.state.down = false;
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    await store.sync();
    expect(store.pending).toBe(0);
    expect(store.pages.get("p1").archived_at).toBeFalsy();
    expect(refusals).toEqual(["Not archived: this note was published from another device."]);

    await store.archivePage("p1", { confirmTakedown: true });
    await store.flush();
    expect(store.pages.get("p1").archived_at).toBeTruthy();
    expect(store.pages.get("p1").publication.live).toBe(false);
  });

  it("publishes a page with the edits still queued on this device", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    server.state.down = true;
    await store.updatePage("p1", { body: "latest" });
    await store.flush();
    await expect(store.publish("p1", {}, false)).rejects.toThrow("Not published: this note has edits that haven't synced yet.");
    expect(server.state.pages.find((p) => p.id === "p1").published_body).toBeUndefined();

    server.state.down = false;
    await store.updatePage("p1", { body: "newest" });
    await store.publish("p1", {}, false);
    expect(server.state.pages.find((p) => p.id === "p1").published_body).toBe("newest");
    expect(store.pages.get("p1").publication.live).toBe(true);
  });

  it("keeps a note edited elsewhere as a conflict copy when this device's edit flushes", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    server.state.down = true;
    await store.updatePage("p1", { body: "mine" });
    await store.flush();
    const page = server.state.pages.find((p) => p.id === "p1");
    Object.assign(page, { body: "theirs", updated_at: "2026-11-03T12:00:00Z" });
    server.state.down = false;
    await store.flush();
    expect(server.state.pages.map((p) => [p.title, p.body])).toEqual([["Home", "mine"], ["Home (conflict copy)", "theirs"]]);
    expect(store.pageList.map((p) => p.title).sort()).toEqual(["Home", "Home (conflict copy)"]);
  });

  it("merges a canvas edited elsewhere card by card when this device's edit flushes, with no conflict copy", async () => {
    const card = (id, x) => ({ id, type: "text", text: id, x, y: 0, width: 100, height: 50 });
    const canvas = (a, b) => JSON.stringify({ nodes: [card("a", a), card("b", b)], edges: [] });
    const { store, server } = make({ pages: [{ id: "p1", title: "Board", kind: "canvas", body: canvas(0, 0), updated_at: "2026-11-01T10:00:00Z" }] }, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    server.state.down = true;
    await store.updatePage("p1", { body: canvas(10, 0) });
    await store.flush();
    Object.assign(server.state.pages[0], { body: canvas(0, 20), updated_at: "2026-11-03T12:00:00Z" });
    server.state.down = false;
    await store.flush();
    expect(server.state.pages.map((p) => p.title)).toEqual(["Board"]);
    expect(JSON.parse(server.state.pages[0].body).nodes.map((n) => [n.id, n.x])).toEqual([["a", 10], ["b", 20]]);
    expect(store.pages.get("p1").body).toBe(server.state.pages[0].body);
  });

  it("keeps a note saved on another device just before this device's edit reaches the server", async () => {
    const server = fakeServer();
    let theirs = true;
    const fetch = (url, init = {}) => {
      if (theirs && init.method === "PATCH" && new URL(url).pathname.endsWith("/pages/p1")) {
        theirs = false;
        Object.assign(server.state.pages.find((p) => p.id === "p1"), { body: "theirs", updated_at: "2026-11-03T12:00:00Z" });
      }
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.loadPage("p1");
    await store.updatePage("p1", { body: "mine" });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.pages.map((p) => [p.title, p.body])).toEqual([["Home", "mine"], ["Home (conflict copy)", "theirs"]]);
  });

  it("makes no conflict copy for edits that only this device made while offline", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    server.state.down = true;
    const draft = store.createPage("Draft", "");
    await store.updatePage(draft.id, { body: "new" });
    await store.updatePage("p1", { body: "one" });
    await store.updatePage("p1", { body: "two" });
    await store.flush();
    server.state.down = false;
    await store.flush();
    expect(server.state.pages.map((p) => [p.title, p.body]).sort()).toEqual([["Draft", "new"], ["Home", "two"]]);
  });

  it("makes no conflict copy when only the note's title or tags changed elsewhere", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    server.state.down = true;
    await store.updatePage("p1", { body: "mine" });
    await store.flush();
    Object.assign(server.state.pages.find((p) => p.id === "p1"), { title: "Renamed", updated_at: "2026-11-03T12:00:00Z" });
    server.state.down = false;
    await store.flush();
    expect(server.state.pages.map((p) => [p.title, p.body])).toEqual([["Renamed", "mine"]]);
  });

  it("makes one conflict copy when the edit's send fails after the copy was made", async () => {
    const server = fakeServer();
    let failSave = true;
    const fetch = (url, init = {}) => {
      if (failSave && init.method === "PATCH" && new URL(url).pathname.endsWith("/pages/p1")) {
        failSave = false;
        return Promise.reject(new TypeError("fetch failed"));
      }
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.loadPage("p1");
    Object.assign(server.state.pages.find((p) => p.id === "p1"), { body: "theirs", updated_at: "2026-11-03T12:00:00Z" });
    await store.updatePage("p1", { body: "mine" });
    await store.flush();
    expect(store.pending).toBe(1);
    await store.flush();
    expect(server.state.pages.map((p) => [p.title, p.body])).toEqual([["Home", "mine"], ["Home (conflict copy)", "theirs"]]);
  });

  // A store on a server whose note "Home" has `body`, read on this device.
  // `onSave` runs before each of this device's saves of the note reaches
  // the server, with the count of those so far.
  async function withNote(body, onSave = () => {}) {
    const server = fakeServer();
    const home = () => server.state.pages.find((p) => p.id === "p1");
    home().body = body;
    let saves = 0;
    const fetch = async (url, init = {}) => {
      if (init.method !== "PATCH" || !new URL(url).pathname.endsWith("/pages/p1")) return server.fetch(url, init);
      const refusal = await onSave(++saves, () => server.fetch(url, init));
      return refusal ?? server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.loadPage("p1");
    const elsewhere = (theirs) => Object.assign(home(), { body: theirs, updated_at: new Date(Date.parse(home().updated_at) + 60000).toISOString() });
    const notes = () => server.state.pages.map((p) => [p.title, p.body]);
    return { server, store, elsewhere, notes };
  }

  it.each([
    ["after the last line", "Lunch\n", "Lunch\n\nNews: rain\n", "Lunch with Carl\n", "Lunch with Carl\n\nNews: rain\n"],
    ["to a note that ended without a line break", "Lunch", "Lunch\n\nNews: rain\n", "Lunch with Carl", "Lunch with Carl\n\nNews: rain\n"],
    ["past blank lines the server trimmed", "Lunch\n\n\n", "Lunch\n\nNews: rain\n", "Lunch with Carl\n\n\n", "Lunch with Carl\n\nNews: rain\n"],
    ["while this device emptied the note", "Lunch\n", "Lunch\n\nNews: rain\n", "", "News: rain\n"],
    ["to a note with Windows line breaks", "Lunch\r\n", "Lunch\r\n\r\nNews: rain\r\n", "Lunch with Carl\r\n", "Lunch with Carl\r\n\r\nNews: rain\r\n"],
    ["while this device changed the frontmatter", "---\ntags: [a]\n---\nLunch\n", "---\ntags: [a]\n---\nLunch\n\nNews: rain\n", "---\ntags: [a, b]\n---\nLunch\n", "---\ntags: [a, b]\n---\nLunch\n\nNews: rain\n"]
  ])("adds lines that were added elsewhere %s to this device's edit, with no conflict copy", async (_where, base, theirs, mine, merged) => {
    const { server, store, elsewhere, notes } = await withNote(base);
    server.state.down = true;
    await store.updatePage("p1", { body: mine });
    await store.flush();
    elsewhere(theirs);
    server.state.down = false;
    await store.flush();
    expect(notes()).toEqual([["Home", merged]]);
    expect(store.pages.get("p1").body).toBe(merged);
  });

  it.each([
    ["changed a line and added lines", "One\nTwo\n", "One\n2\n\nNews\n", "1\nTwo\n"],
    ["added to the last line", "Lunch", "Lunch at noon", "Lunch with Carl"],
    ["added only blank lines", "Lunch", "Lunch\n\n\n", "Lunch with Carl"],
    ["wrote indented text in a note that was blank", "", "    code\n", "Lunch with Carl"],
    ["wrote under a blank line in a note that was blank", "", "\nNews: rain\n", "Lunch with Carl"],
    ["wrote frontmatter in a note that was blank", "", "---\ntags: [a]\n---\nNews: rain\n", "Lunch with Carl"]
  ])("still keeps a note as a conflict copy when the other side %s", async (_change, base, theirs, mine) => {
    const { server, store, elsewhere, notes } = await withNote(base);
    server.state.down = true;
    await store.updatePage("p1", { body: mine });
    await store.flush();
    elsewhere(theirs);
    server.state.down = false;
    await store.flush();
    expect(notes()).toEqual([["Home", mine], ["Home (conflict copy)", theirs]]);
  });

  it("adds lines added elsewhere to each edit queued behind the first, across a rename", async () => {
    const { server, store, elsewhere, notes } = await withNote("Lunch\n");
    server.state.down = true;
    await store.updatePage("p1", { body: "Lunch with Carl\n" });
    await store.updatePage("p1", { title: "Diary" });
    await store.updatePage("p1", { body: "Lunch with Carl and Bo\n" });
    await store.flush();
    elsewhere("Lunch\n\nNews: rain\n");
    server.state.down = false;
    await store.flush();
    expect(store.pending).toBe(0);
    expect(notes()).toEqual([["Diary", "Lunch with Carl and Bo\n\nNews: rain\n"]]);
  });

  it("keeps the note as a conflict copy when it changes again before the edit with the added lines is saved", async () => {
    const { store, elsewhere, notes } = await withNote("Lunch\n", (save) => {
      if (save === 1) elsewhere("Lunch\n\nNews: rain\n");
      if (save === 2) elsewhere("Dinner\n");
    });
    await store.updatePage("p1", { body: "Lunch with Carl\n" });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(notes()).toEqual([["Home", "Lunch with Carl\n\nNews: rain\n"], ["Home (conflict copy)", "Dinner\n"]]);
  });

  it("adds the lines once when the answer to the save that carried them was lost", async () => {
    const { store, elsewhere, notes } = await withNote("Lunch\n", async (save, send) => {
      if (save === 1) elsewhere("Lunch\n\nNews: rain\n");
      if (save !== 2) return null;
      await send();
      throw new TypeError("fetch failed");
    });
    await store.updatePage("p1", { body: "Lunch with Carl\n" });
    await store.flush();
    expect(store.pending).toBe(1);
    await store.flush();
    expect(store.pending).toBe(0);
    expect(notes()).toEqual([["Home", "Lunch with Carl\n\nNews: rain\n"]]);
  });

  it("writes this device's lines once when the answer to their save was lost and lines were added after them", async () => {
    const mine = "Lunch\n- call Carl\n";
    const { store, elsewhere, notes } = await withNote("Lunch\n", async (save, send) => {
      if (save !== 1) return null;
      await send();
      elsewhere(`${mine}\nNews: rain\n`);
      throw new TypeError("fetch failed");
    });
    await store.updatePage("p1", { body: mine });
    await store.flush();
    expect(store.pending).toBe(1);
    await store.flush();
    expect(store.pending).toBe(0);
    expect(notes()).toEqual([["Home", `${mine}\nNews: rain\n`]]);
  });

  it("keeps lines added to a new note before its create was answered, under the edit that waited behind it", async () => {
    const server = fakeServer();
    let lost = true;
    const fetch = async (url, init = {}) => {
      if (!lost || init.method !== "POST" || !new URL(url).pathname.endsWith("/pages")) return server.fetch(url, init);
      lost = false;
      await server.fetch(url, init);
      Object.assign(server.state.pages.at(-1), { body: "Lunch\n\nNews: rain\n", updated_at: "2026-11-04T10:00:00Z" });
      throw new TypeError("fetch failed");
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const draft = store.createPage("Diary", "Lunch\n");
    await store.flush();
    await store.updatePage(draft.id, { body: "Lunch with Carl\n" });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(server.state.pages.map((p) => [p.title, p.body]).slice(1)).toEqual([["Diary", "Lunch with Carl\n\nNews: rain\n"]]);
  });
});

describe("Markdown links to notes' files", () => {
  const offline = () => new Store(memoryStorage(), { fetch: async () => { throw new TypeError("offline"); } });
  const page = (id, title, body, extra = {}) => ({ id, title, body, kind: "page", parent_id: null, ...extra });

  it("go to the note by title, by file name, then without a copy number", () => {
    const store = offline();
    for (const p of [
      page("q4", "Q4: plan", ""),
      page("report", "Report", ""),
      page("report2", "Report (2)", ""),
      page("folder", "Projects", "", { kind: "folder" }),
      page("trip", "Trip plan", "", { parent_id: "folder" }),
      page("links", "Links", "[a](Q4-%20plan.md) [b](Projects/Trip%20plan.md) [c](Report%20(2).md) [d](Report%20(3).md) [e](Gone.md)")
    ]) store.pages.set(p.id, p);
    // [name a link holds, the note it goes to]
    for (const [name, id] of [["Q4- plan", "q4"], ["q4: plan", "q4"], ["Report (2)", "report2"], ["Report (3)", "report"], ["Gone", undefined]]) {
      expect(store.linkTarget(name)?.id, name).toBe(id);
    }
    for (const id of ["q4", "trip", "report", "report2"]) expect(store.backlinksOf(store.pages.get(id)).map((p) => p.id), id).toEqual(["links"]);
    expect(store.noteFolders("Trip plan")).toEqual(["Projects"]);
    // Renaming a note rewrites the notes that name it by its file too.
    expect(notesLinking(store, store.pages.get("q4"), "Q4: plan")).toEqual(["links"]);
  });

  it("come from a canvas's note cards and the links in its text cards, read on this device", () => {
    const store = offline();
    const canvas = JSON.stringify({
      nodes: [
        { id: "n", type: "file", file: "Projects/Trip plan.md", x: 0, y: 0, width: 10, height: 10 },
        { id: "t", type: "text", text: "See [[Report]] and [@Anna](aquamarine:people/p1)", x: 0, y: 0, width: 10, height: 10 },
        { id: "l", type: "file", file: "photo.png", x: 0, y: 0, width: 10, height: 10 },
        { id: "s", type: "file", file: "Stale/Old name.md", x_aquamarine_page: "plan", x: 0, y: 0, width: 10, height: 10 }
      ],
      edges: []
    });
    for (const p of [
      page("report", "Report", ""),
      page("photo", "photo", ""),
      page("plan", "Plan", ""),
      page("folder", "Projects", "", { kind: "folder" }),
      page("trip", "Trip plan", "", { parent_id: "folder" }),
      page("board", "Board", canvas, { kind: "canvas", links: [] })
    ]) store.pages.set(p.id, p);
    for (const id of ["trip", "report", "plan"]) expect(store.backlinksOf(store.pages.get(id)).map((p) => p.id), id).toEqual(["board"]);
    expect(store.backlinksOf(store.pages.get("photo"))).toEqual([]);
    expect(store.localReferrers("people/p1")).toEqual(["board"]);
    for (const [id, title] of [["trip", "Trip plan"], ["plan", "Plan"]]) expect(notesLinking(store, store.pages.get(id), title), id).toEqual(["board"]);
  });

  it("go to a note before a canvas of the same name, and to a canvas only when the name ends .canvas", () => {
    const store = offline();
    const cards = (file) => JSON.stringify({ nodes: [{ id: "f", type: "file", file, x: 0, y: 0, width: 10, height: 10 }], edges: [] });
    for (const p of [
      page("note", "Board", ""),
      page("canvas", "Board", "", { kind: "canvas", links: [] }),
      page("map", "Map", "", { kind: "canvas", links: [] }),
      page("ideas", "Ideas", ""),
      page("wiki", "Wiki", "[[Board.canvas]]"),
      page("md", "Md", "[x](Plans/Board.CANVAS#cards)"),
      page("plain", "Plain", "[[Board]] [[Map]]"),
      page("card", "Card", cards("Plans/Board.canvas"), { kind: "canvas", links: [] })
    ]) store.pages.set(p.id, p);
    // [name a link holds, the page it goes to]
    for (const [name, id] of [["board", "note"], ["board.canvas", "canvas"], ["Board.Canvas", "canvas"], ["map", "map"], ["map.canvas", "map"], ["ideas.canvas", undefined], [".canvas", undefined]]) {
      expect(store.linkTarget(name)?.id, name).toBe(id);
    }
    expect(store.backlinksOf(store.pages.get("canvas")).map((p) => p.id)).toEqual(["card", "md", "wiki"]);
    expect(store.backlinksOf(store.pages.get("note")).map((p) => p.id)).toEqual(["plain"]);
    expect(store.backlinksOf(store.pages.get("map")).map((p) => p.id)).toEqual(["plain"]);
  });

  it("rewrite the links to a renamed canvas, its bare name only when no note has it", async () => {
    const store = offline();
    const cards = (file) => JSON.stringify({ nodes: [{ id: "f", type: "file", file, x: 0, y: 0, width: 10, height: 10 }], edges: [] });
    for (const p of [
      page("note", "Board", ""),
      page("canvas", "Board", "", { kind: "canvas", links: [] }),
      page("map", "Map", "", { kind: "canvas", links: [] }),
      page("wiki", "Wiki", "[[Board.canvas]] [[Board]] [[Map]] [m](Map.md)"),
      page("card", "Card", cards("Plans/Board.canvas"), { kind: "canvas", links: [] })
    ]) store.pages.set(p.id, p);
    expect(notesLinking(store, store.pages.get("canvas"), "Board")).toEqual(["wiki", "card"]);
    expect(await renameNote(store, store.pages.get("canvas"), "Plan")).toBe(0);
    expect(store.pages.get("wiki").body).toBe("[[Plan.canvas]] [[Board]] [[Map]] [m](Map.md)");
    expect(JSON.parse(store.pages.get("card").body).nodes[0].file).toBe("Plans/Plan.canvas");
    expect(await renameNote(store, store.pages.get("map"), "Atlas")).toBe(0);
    expect(store.pages.get("wiki").body).toBe("[[Plan.canvas]] [[Board]] [[Atlas]] [m](Atlas.md)");
    expect(store.backlinksOf(store.pages.get("note")).map((p) => p.id)).toEqual(["wiki"]);
  });
});
