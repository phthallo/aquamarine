import { describe, it, expect, vi, afterEach } from "vitest";
import { mockIPC } from "@tauri-apps/api/mocks";
import { Store } from "../src/store";
import { keysFor } from "../src/collection_keys";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

const tick = () => new Promise((r) => setTimeout(r, 0));
const DAY = 24 * 60 * 60 * 1000;
const signedIn = { server: "https://s", token: "tok", account: "a1" };
// The outbox this tab keeps for workspace a1 and person u1, under a key that ends with the tab's id.
const ownOutbox = (store) => {
  const key = Array.from({ length: store.storage.length }, (_, i) => store.storage.key(i)).find((k) => k.startsWith("outbox:https://s|a1|u1|tab-"));
  return key ? store.read(key) : null;
};

afterEach(() => {
  delete globalThis.indexedDB;
});

describe("kept outbox", () => {
  it("sends and keeps writes in localStorage when IndexedDB cannot be opened", async () => {
    // jsdom has no IndexedDB; this one fails every open, as a broken profile does.
    globalThis.indexedDB = {
      open() {
        const req = {};
        setTimeout(() => { req.error = new DOMException("broken", "UnknownError"); req.onerror?.(); });
        return req;
      }
    };
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    expect(store.outboxAtRisk).toBe(true);

    server.state.down = true;
    await store.capture("Call mum");
    await store.saveNow();
    expect(JSON.parse(ownOutbox(store)).outbox.map((e) => e.text)).toEqual(["Call mum"]);

    server.state.down = false;
    await store.flush();
    expect(server.state.tasks.map((t) => t.title)).toContain("Call mum");
    expect(store.outboxAtRisk).toBe(true);
  });

  it("keeps writes made while the keychain is locked through a restart and sends them once it opens", async () => {
    const server = fakeServer();
    const storage = memoryStorage(signedIn);
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    await first.saveNow();
    first.stop();
    storage.removeItem("token");

    let locked = true;
    mockIPC((cmd) => {
      if (cmd !== "session_token_get") return null;
      if (locked) throw { kind: "locked", message: "The keychain is locked." };
      return "tok";
    });
    // This session ends before it reaches the server; only what it kept can.
    const store = await Store.open(storage, { fetch: async () => { throw new TypeError("quit"); } });
    expect(store.keychainLocked).toBe(true);
    await store.capture("Call mum");
    await store.saveNow();
    expect(store.unsaved).toBe(false);
    store.stop();
    // Its own keychain retries end while the keychain is still locked.
    for (let i = 0; i < 5; i++) await tick();
    expect(store.keychainLocked).toBe(true);

    locked = false;
    const again = await Store.open(storage, { fetch: server.fetch });
    await vi.waitFor(() => expect(server.state.tasks.map((t) => t.title)).toContain("Call mum"));
    again.stop();
  });

  it("waits for the write being sent before a switch, so it is not sent again on the way back", async () => {
    const server = fakeServer();
    let release;
    const held = new Promise((r) => { release = r; });
    const fetch = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith("/tasks/t1/complete")) await held;
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage(signedIn), { fetch });
    try {
      await store.refresh();
      await store.completeTask("t1");
      const switching = store.switchWorkspace("a2");
      await tick();
      release();
      await switching;
      await vi.waitFor(() => expect(store.syncing).toBe(false));
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
      await store.sync();
      expect(server.state.requests.filter((r) => r.path === "/tasks/t1/complete")).toHaveLength(1);
    } finally {
      store.stop();
    }
  });

  it("drops a create, and the writes queued for it, when the server answers that the record was deleted", async () => {
    const server = fakeServer();
    const gone = new Set();
    let lose = true;
    const fetch = async (url, init = {}) => {
      const create = init.method === "POST" && new URL(url).pathname.endsWith("/tasks");
      const body = create ? JSON.parse(init.body) : null;
      if (create && gone.has(body.id)) return new Response(JSON.stringify({ error: "the record with that id was deleted" }), { status: 410 });
      if (create && lose) {
        // The server saves it, the answer is lost, then another device deletes it.
        lose = false;
        gone.add(body.id);
        throw new TypeError("timed out");
      }
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage(signedIn), { fetch });
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    await store.refresh();
    const task = await store.createTask({ title: "Pack" });
    await store.flush();
    await store.updateTask(task.id, { title: "Pack bags" });
    store.error = null;
    await store.flush();
    expect(store.pending).toBe(0);
    expect(refusals).toEqual([]);
    expect(store.error).toBeNull();
    expect(store.tasks.has(task.id)).toBe(false);
    expect(server.state.requests.filter((r) => r.method === "PATCH")).toEqual([]);
  });

  it("says once that a task another member deleted kept none of the changes queued for it, and does not bring it back", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] }, { id: "t2", title: "Call mum", status: "inbox", position: 2, tags: [] }] });
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    await store.refresh();

    server.state.down = true;
    await store.updateTask("t1", { title: "Buy oat milk" });
    await store.completeTask("t1");
    await store.updateTask("t2", { title: "Call mum back" });
    await store.flush();
    server.state.tasks = server.state.tasks.filter((t) => t.id !== "t1");
    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));

    expect(refusals).toEqual(["This task was deleted, so your change wasn't saved."]);
    expect(store.pending).toBe(0);
    expect(store.tasks.has("t1")).toBe(false);
    expect(server.state.tasks.map((t) => [t.id, t.title])).toEqual([["t2", "Call mum back"]]);
  });

  it.each([
    ["task", (store) => store.deleteTask("t1"), (server) => { server.state.tasks = []; }],
    ["project", (store) => store.deleteProject("pr1"), (server) => { server.state.projects = []; }]
  ])("deletes a %s another member deleted first without a word", async (_, remove, deleteOnServer) => {
    const server = fakeServer({ projects: [{ id: "pr1", name: "Garden", color: "gray", keyword: null, archived_at: null, position: 0 }] });
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    await store.refresh();

    server.state.down = true;
    await remove(store);
    await store.flush();
    deleteOnServer(server);
    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));

    expect(refusals).toEqual([]);
    expect(store.error).toBeNull();
  });

  it("leaves a workspace that is gone when a queued task edit finds it so, without waiting out its own sync", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    await store.refresh();
    server.me.accounts = [{ id: "a2", name: "Work" }];

    server.state.down = true;
    await store.updateTask("t1", { title: "Buy oat milk" });
    await store.flush();
    server.state.tasks = [];
    server.state.down = false;
    const started = Date.now();
    await store.refresh().catch(() => {});
    await vi.waitFor(() => expect(store.accountId).toBe("a2"));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(refusals).toEqual(["1 unsent change for Personal was dropped because you no longer have access."]);
  });

  it("drops the delete queued behind a refused create instead of sending it", async () => {
    const server = fakeServer();
    let release;
    const held = new Promise((r) => { release = r; });
    const fetch = async (url, init = {}) => {
      if (init.method === "POST" && new URL(url).pathname.endsWith("/tasks")) {
        await held;
        return new Response(JSON.stringify({ error: "Title is too long" }), { status: 422 });
      }
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage(signedIn), { fetch });
    const refusals = [];
    store.addEventListener("refused", (e) => refusals.push(e.detail));
    await store.refresh();
    const task = await store.createTask({ title: "Pack" });
    await store.deleteTask(task.id);
    release();
    await store.flush();
    expect(store.pending).toBe(0);
    expect(refusals).toEqual(["Title is too long"]);
    expect(server.state.requests.filter((r) => r.method === "DELETE")).toEqual([]);
  });

  it("keeps unsent changes however old while the workspace is still the person's, and drops them once it is not", async () => {
    const kept = (...texts) => JSON.stringify({ saved_at: Date.now() - 400 * DAY, outbox: texts.map((text, i) => ({ kind: "capture", id: `local-${i}`, uid: "u", text })) });
    const storage = memoryStorage({
      ...signedIn,
      "outbox:https://s|a2|u1": kept("Call mum"),
      "outbox:https://s|a3|u1": kept("Buy milk", "Pay rent"),
      "outbox:https://s|a3|u1|capture": JSON.stringify({ saved_at: Date.now() - 400 * DAY, count: 3, sealed: { ciphertext: "x", key_version: 1 } }),
      "outbox:https://s|a3|u2": kept("Someone else's"),
      held_writes: JSON.stringify({ count: 2, key: "https://s|a3|u1", workspace: "Old club" })
    });
    const server = fakeServer();
    server.me.accounts.push({ id: "a2", name: "Work" });
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    const said = [];
    store.addEventListener("refused", (e) => said.push(e.detail));
    try {
      await store.refresh().catch(() => {});
      // Offline, the membership is not known: everything stays.
      expect(storage.getItem("outbox:https://s|a3|u1")).not.toBeNull();
      expect(storage.getItem("outbox:https://s|a3|u1|capture")).not.toBeNull();
      server.state.down = false;
      await store.refresh();
      await store.refresh();
      await vi.waitFor(() => expect(storage.getItem("outbox:https://s|a3|u1")).toBeNull());
      expect(storage.getItem("outbox:https://s|a3|u1|capture")).toBeNull();
      expect(storage.getItem("outbox:https://s|a2|u1")).not.toBeNull();
      expect(storage.getItem("outbox:https://s|a3|u2")).not.toBeNull();
      expect(store.heldWrites).toBe(0);
      expect(said).toEqual(["5 unsent changes for Old club were dropped because you no longer have access."]);
    } finally {
      store.stop();
    }
  });

  it("names the first record in each create after deletes and Undos made offline", async () => {
    const server = fakeServer();
    const storage = memoryStorage(signedIn);
    // The same tab: without Web Locks a store takes over only its own tab's outbox.
    const session = memoryStorage();
    const first = new Store(storage, { fetch: server.fetch, session });
    await first.refresh();
    server.state.down = true;
    const task = first.tasks.get("t1");
    await first.deleteTask("t1");
    const once = await first.remakeTask(task);
    await first.deleteTask(once.id);
    await first.remakeTask(once);
    const event = first.createEvent({ title: "Fair", starts_at: "2030-01-08T12:00:00Z" }, undefined, ["t1"]);
    first.createEvent({ title: "Fair", starts_at: "2030-01-08T12:00:00Z" }, undefined, [event]);
    await first.saveNow();
    first.stop();

    // The app is opened again before it reaches the server.
    server.state.down = false;
    const store = await Store.open(storage, { fetch: server.fetch, session });
    try {
      await vi.waitFor(() => expect(server.state.events.filter((e) => e.title === "Fair")).toHaveLength(2));
      expect(server.state.tasks.filter((t) => t.title === task.title).at(-1).made_from).toContain("t1");
      const [one, two] = server.state.events.filter((e) => e.title === "Fair");
      expect(one.made_from).toEqual(["t1"]);
      expect(two.made_from).toEqual([one.id, "t1"]);
    } finally {
      store.stop();
    }
  });

  // An encrypted workspace's edit whose sealed save is still running when
  // the session or workspace changes, as on a slow key fetch.
  async function editDuringSealedSave(leave) {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const { id } = await encryptPages(server, store, "Lunch with Anna");
    await store.loadPage(id);
    await store.saveNow();
    server.state.down = true;
    const keys = keysFor(store);
    const sealer = keys.sealer.bind(keys);
    let release;
    const stalled = new Promise((r) => { release = r; });
    vi.spyOn(keys, "sealer").mockImplementation(() => {
      const s = sealer();
      return { ...s, seal: async (...args) => { await stalled; return s.seal(...args); } };
    });
    await store.updatePage(id, { body: "Dinner with Carl" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const leaving = leave(store);
      await vi.advanceTimersByTimeAsync(13000);
      await leaving;
    } finally {
      vi.useRealTimers();
    }
    release();
    await store.saveNow();
    vi.restoreAllMocks();
    return { server, store, id, kept: ownOutbox(store) };
  }

  it("seals an encrypted edit with its own workspace's keys when the save outlasts a switch, and sends it on the way back", async () => {
    const { server, store, id, kept } = await editDuringSealedSave((s) => s.switchWorkspace("a2"));
    try {
      expect(kept).not.toContain("Dinner");
      expect(JSON.parse(kept).outbox).toEqual([expect.objectContaining({ kind: "page.update", id, sealed: expect.any(Object) })]);

      server.state.down = false;
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(server.state.requests.some((r) => r.method === "PATCH" && r.path === `/pages/${id}`)).toBe(true));
      await vi.waitFor(() => expect(store.pending).toBe(0));
    } finally {
      store.stop();
    }
  });

  it("never writes an encrypted edit unsealed once sign-out took the keys, and warns on quit instead of counting it as held", async () => {
    const { store, kept } = await editDuringSealedSave((s) => s.signOut());
    expect(kept ?? "").not.toContain("Dinner");
    expect(store.unsaved).toBe(true);
    expect(store.heldWrites).toBe(0);
  });

  it("keeps a refused note in an encrypted workspace as a draft on this device, never stored unsealed", async () => {
    const server = fakeServer();
    const refuse = (url, init = {}) => init.method === "POST" && new URL(url).pathname.endsWith("/pages")
      ? Promise.resolve(new Response(JSON.stringify({ error: "Title is too long" }), { status: 422 }))
      : server.fetch(url, init);
    const storage = memoryStorage(signedIn);
    // A reload of the same tab; jsdom has no Web Locks to tell a closed tab.
    const session = memoryStorage();
    const store = new Store(storage, { fetch: refuse, session });
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");
    const page = store.createPage("Launch plan", "Secret launch codes");
    await store.flush();
    await store.saveNow();
    expect(store.draftError(page.id)).toBe("Title is too long");
    expect(store.pages.get(page.id).body).toBe("Secret launch codes");
    const stored = [...Array(storage.length).keys()].map((i) => storage.getItem(storage.key(i))).join("\n");
    expect(stored).toContain("Title is too long");
    expect(stored).not.toContain("Secret launch codes");
    expect(stored).not.toContain("Launch plan");
    store.stop();

    // Still a draft after a restart, and not sent again by itself.
    let posts = 0;
    const again = new Store(storage, { session, fetch: (url, init = {}) => { if (init.method === "POST" && new URL(url).pathname.endsWith("/pages")) posts++; return refuse(url, init); } });
    again.restore();
    await again.loadOutbox();
    await again.refresh();
    await again.flush();
    expect(again.draftError(page.id)).toBe("Title is too long");
    expect(posts).toBe(0);
    // This new session has no keys: a retry cannot open the draft, so it
    // sends nothing rather than a blank note.
    await again.retryDraft(page.id);
    expect(posts).toBe(0);
    expect(again.draftError(page.id)).toBe("Title is too long");
    again.stop();
  });

  it("drops this person's kept writes for a workspace they can no longer open", async () => {
    const kept = JSON.stringify({ outbox: [{ kind: "capture", id: "local-1", uid: "u", text: "Call mum" }] });
    const run = async (meAnswer) => {
      const server = fakeServer();
      const fetch = async (url, init = {}) => {
        if (new URL(url).pathname.endsWith("/me")) {
          const answer = meAnswer(init.headers?.["X-Aquamarine-Account"]);
          if (answer) return new Response(JSON.stringify({ error: "Not found" }), { status: answer });
        }
        return server.fetch(url, init);
      };
      const storage = memoryStorage({ ...signedIn, account: "a9", "outbox:https://s|a9|u1": kept, "outbox:https://s|a9|u2": kept, "outbox:https://s|a1|u1": kept });
      const store = new Store(storage, { fetch });
      await store.refresh();
      await store.saveNow();
      return ["a9|u1", "a9|u2", "a1|u1"].filter((k) => storage.getItem(`outbox:https://s|${k}`) != null);
    };
    // Removed from a9: its /me is 404, and the list of their workspaces leaves
    // it out. u2 may still be a member.
    expect(await run((account) => (account === "a9" ? 404 : null))).toEqual(["a9|u2", "a1|u1"]);
    // A proxy answering 404 for everything proves nothing.
    expect(await run(() => 404)).toEqual(["a9|u1", "a9|u2", "a1|u1"]);
  });

  it("a refresh asked for during a sync resolves once the refresh it waits for has run", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    let release;
    server.state.hold = new Promise((r) => { release = r; });
    const first = store.refresh();
    const second = store.refresh();
    server.state.hold = null;
    release();
    await first;
    await second;
    expect(server.state.requests.filter((r) => r.path === "/tasks")).toHaveLength(2);
    expect(store.syncing).toBe(false);
  });

  it("sends a write made with a record's local id after its create was answered to the server's id", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    // A rename field keeps the id the section had when it opened.
    const { id: local } = store.createPage("New section", "", null, "section");
    await store.flush();
    await store.updatePage(local, { title: "Trips" });
    await store.flush();
    expect(server.state.requests.filter((r) => r.path.includes("local-"))).toEqual([]);
    expect(server.state.pages.find((p) => p.kind === "section")?.title).toBe("Trips");
    expect([...store.pages.values()].filter((p) => p.kind === "section").map((p) => p.title)).toEqual(["Trips"]);
  });

  // serverId never returns for an id that leads to itself, and no test
  // timeout stops that, so the map is checked before serverId is called.
  const leadsToItself = (store) => [...store.adopted].filter(([from, to]) => from === to);

  it("finds a note queued with its final id, as an extension makes one offline, once the server has it", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const id = crypto.randomUUID();
    server.state.down = true;
    store.createPage("Memory", "Likes tea", null, "page", id);
    await store.flush();
    server.state.down = false;
    await store.refresh();
    expect(server.state.pages.find((p) => p.id === id)).toMatchObject({ title: "Memory", body: "Likes tea" });
    expect(leadsToItself(store)).toEqual([]);
    expect(store.serverId(id)).toBe(id);
    store.stop();
  });

  it("opens a saved copy in which an id leads to itself, and keeps the ids that lead to another", async () => {
    const adopted = [["n1", "n1"], ["local-1", "n2"]];
    const store = Store.load(memoryStorage({ ...signedIn, "snapshot:https://s|a1": JSON.stringify({ adopted }) }), { fetch: fakeServer().fetch });
    expect(leadsToItself(store)).toEqual([]);
    expect(["n1", "local-1"].map((id) => store.serverId(id))).toEqual(["n1", "n2"]);
    store.stop();
  });
});
