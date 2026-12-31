import { describe, it, expect, vi, afterEach } from "vitest";
import { mockIPC, mockWindows, clearMocks } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { Store } from "../src/store";
import { keysFor } from "../src/collection_keys";
import type { KeyBackend } from "../src/account_keys";
import { newPiece } from "../src/capture_kinds";
import { saveOnClose } from "../src/save_on_close";
import { newTrayDraft } from "../src/tray_draft";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { memoryIdb } from "./memory_idb";

// A workspace whose note text is sealed on this device, with the server out
// of reach so an edit stays queued.
async function sealedWorkspace() {
  const server = fakeServer();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const { id } = await encryptPages(server, store, "Lunch with Anna");
  await store.loadPage(id);
  await store.saveNow();
  server.state.down = true;
  return { store, id };
}

// Where a store without IndexedDB keeps the outbox of "https://s", workspace a1, person u1.
const keptOutbox = (text: string | null | undefined) => JSON.parse(text ?? "null")?.outbox;
const SNAPSHOT = "snapshot:https://s|a1";
// This tab's: each tab keeps its own, under a key that ends with its id.
const OUTBOX = (store: Store) => {
  const key = Array.from({ length: store.storage.length! }, (_, i) => store.storage.key!(i)!).find((k) => k.startsWith("outbox:https://s|a1|u1|tab-"));
  return key ? store.read(key) : null;
};

const leave = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

describe("saving on close", () => {
  it("resolves saveNow once the queued edit is stored sealed", async () => {
    const { store, id } = await sealedWorkspace();
    const before = store.read(SNAPSHOT);
    await store.updatePage(id, { body: "Dinner with Bob" });
    expect(store.unsaved).toBe(true);
    expect(store.read(SNAPSHOT)).toBe(before);

    await store.saveNow();
    expect(store.unsaved).toBe(false);
    expect(store.read(SNAPSHOT)).not.toMatch(/Dinner|Lunch|Diary/);
    const kept = OUTBOX(store)!;
    expect(kept).not.toMatch(/Dinner|Lunch|Diary/);
    expect(keptOutbox(kept)).toEqual([expect.objectContaining({ kind: "page.update", id, sealed: expect.any(Object) })]);
  });

  it("resolves saveNow while edits keep starting new sealed saves", async () => {
    const { store } = await sealedWorkspace();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // Each save ends by starting the next, as edits typed without a pause do.
      const internals = store as unknown as { _saving: Promise<void> };
      const nextSave = (): Promise<void> => new Promise((done) => setTimeout(() => { internals._saving = nextSave(); done(); }, 10));
      internals._saving = nextSave();
      let resolved = false;
      void store.saveNow().then(() => { resolved = true; });
      for (let i = 0; i < 100 && !resolved; i++) await vi.advanceTimersByTimeAsync(10);
      expect(resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks the browser to hold the page only while a sealed save is running", async () => {
    const { store, id } = await sealedWorkspace();
    stop = await saveOnClose(store);
    expect(leave()).toBe(false);

    await store.updatePage(id, { body: "Dinner with Bob" });
    expect(leave()).toBe(true);
    await store.saveNow();
    expect(leave()).toBe(false);
  });

  it("asks before the page goes while a file waits in a write box or isn't uploaded", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    await store.saveNow();
    stop = await saveOnClose(store);
    const photo = new File(["x"], "ridge.png", { type: "image/png" });
    const draft = newTrayDraft();
    store.trayDrafts.set("today", draft);
    expect(leave()).toBe(false);
    draft.pieces[1]([newPiece(photo)]);
    expect(leave()).toBe(true);
    draft.pieces[1]([]);
    expect(leave()).toBe(false);

    server.state.uploadsUnreachable = true;
    const upload = store.attachments.add(photo, { insert: () => {}, replace: () => {} }, "");
    expect(leave()).toBe(true);
    await upload.sent;
    expect(leave()).toBe(true);
    server.state.uploadsUnreachable = false;
    store.attachments.retry(upload.id);
    await vi.waitFor(() => expect(leave()).toBe(false));
    store.stop();
  });

  it("keeps a delete undoable while the page is only hidden, and sends it once the page goes", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    stop = await saveOnClose(store);
    const deletes = () => server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path);
    const held = store.holdDelete("task", "t1", new Promise(() => {}));

    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
    } finally {
      delete (document as { hidden?: boolean }).hidden;
    }
    await store.saveNow();
    await store.flush();
    expect(deletes()).toEqual([]);
    held.undo();
    expect(store.tasks.has("t1")).toBe(true);

    store.holdDelete("task", "t1", new Promise(() => {}));
    window.dispatchEvent(new Event("pagehide"));
    await store.flush();
    expect(deletes()).toEqual(["/tasks/t1"]);
  });

  // One for both cases, as the app keeps its connection for the session.
  const kept = memoryIdb();
  it.each([["plain", false], ["encrypted", true]])("sends a delete made just before the page goes once the app opens again, with %s notes", async (_, encrypted) => {
    kept.empty();
    vi.stubGlobal("indexedDB", kept.indexedDB);
    try {
      const server = fakeServer();
      const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
      // A reload keeps the tab's session storage.
      const session = memoryStorage({});
      let ended = false;
      const store = new Store(storage, { fetch: async (url, init) => { if (ended) throw new TypeError("offline"); return server.fetch(url, init); }, session });
      await store.refresh();
      if (encrypted) await encryptPages(server, store, "Lunch with Anna");
      await store.saveNow();
      stop = await saveOnClose(store);
      ended = true;

      // The page ends before IndexedDB or the server answers.
      kept.state.silent = "aquamarine_outbox";
      store.holdDelete("task", "t1", new Promise(() => {}));
      window.dispatchEvent(new Event("pagehide"));
      stop();
      kept.close(false);
      const left = memoryStorage(Object.fromEntries(Array.from({ length: storage.length! }, (_, i) => storage.key!(i)!).map((k) => [k, storage.getItem(k)])));

      store.stop();
      await new Promise((r) => setTimeout(r, 300));
      kept.state.silent = "";
      const next = new Store(left, { fetch: server.fetch, session });
      await next.refresh();
      await next.flush();
      expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual(["/tasks/t1"]);
      expect(next.tasks.has("t1")).toBe(false);
      next.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends a held delete when the page is hidden after its Undo window ran out with its timer stopped, and not before", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    stop = await saveOnClose(store);
    const deletes = () => server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path);
    // A background tab's timers stop; only the clock moves on.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const start = Date.now();
    store.holdDelete("task", "t1");
    const hide = () => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      try {
        document.dispatchEvent(new Event("visibilitychange"));
      } finally {
        delete (document as { hidden?: boolean }).hidden;
      }
    };

    vi.setSystemTime(start + 5000);
    hide();
    vi.useRealTimers();
    await store.flush();
    expect(deletes()).toEqual([]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start + 11000);
    hide();
    vi.useRealTimers();
    await store.flush();
    expect(deletes()).toEqual(["/tasks/t1"]);
  });

  it("never holds the page for a workspace that saves without sealing", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    // The first save waits for the sync to learn that nothing is encrypted.
    await store.saveNow();
    server.state.down = true;
    stop = await saveOnClose(store);
    await store.createPage("Plain", "Typed offline", null);
    expect(leave()).toBe(false);
    await store.saveNow();
    expect(keptOutbox(OUTBOX(store))).toEqual([expect.objectContaining({ kind: "page.create" })]);
  });

  it("writes the records a plain save left waiting when the page goes, for the next start to restore", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    await store.saveNow();
    server.state.down = true;
    stop = await saveOnClose(store);
    await store.createPage("Plain", "Typed offline", null);
    expect(store.read(SNAPSHOT)).not.toContain("Typed offline");
    window.dispatchEvent(new Event("pagehide"));
    expect(store.read(SNAPSHOT)).toContain("Typed offline");
    const next = new Store(storage, { fetch: server.fetch });
    next.restore();
    expect([...next.pages.values()].map((p) => p.body)).toContain("Typed offline");
    next.stop();
    store.stop();
  });

  it("writes the queued records copy shortly after the last change without a close event, for a start after a crash to restore", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    server.state.down = true;
    await store.saveNow();
    vi.useFakeTimers();
    store.createPage("Crash", "Typed before the crash", null);
    vi.advanceTimersByTime(501);
    // No pagehide and no stop: the first store is left as a crash leaves it.
    const next = new Store(storage, { fetch: server.fetch });
    next.restore();
    expect([...next.pages.values()].map((p) => p.body)).toContain("Typed before the crash");
    next.stop();
    store.stop();
  });

  it("shows an edit kept unsent from before a crash after an offline start, so typing on goes on from it", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    // The same tab after the crash: jsdom has no Web Locks, so a store takes
    // over only its own tab's outbox.
    const session = memoryStorage();
    const store = new Store(storage, { fetch: server.fetch, session });
    await store.refresh();
    store.createPage("Trip", "Pack", null);
    await store.flush();
    const id = [...store.pages.values()].find((p) => p.title === "Trip")!.id;
    server.state.down = true;
    await store.saveNow();
    await store.updatePage(id, { body: "Pack socks" });
    // Crashes inside the records copy's wait: no pagehide, no stop.
    const next = await Store.open(storage, { fetch: server.fetch, session });
    await vi.waitFor(() => expect(next.pages.get(id)?.body).toBe("Pack socks"));

    await next.updatePage(id, { body: "Pack socks and boots" });
    server.state.down = false;
    await vi.waitFor(async () => {
      await next.flush();
      expect(server.state.pages.find((p: { id: string }) => p.id === id).body).toBe("Pack socks and boots");
    });
    next.stop();
    store.stop();
  });

  it("writes the records copy once for a run of changes, after the last one, so it never lands between two of them", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    const page = store.createPage("Draft", "v0", null);
    await store.flush();
    server.state.down = true;
    await store.saveNow();
    const writes = vi.spyOn(storage, "setItem");
    vi.useFakeTimers();
    const copies = () => writes.mock.calls.filter(([k]) => k === SNAPSHOT);
    // Ticks in a list, 400 ms apart.
    for (let i = 1; i <= 5; i++) {
      await store.updatePage(page.id, { body: `v${i}` });
      vi.advanceTimersByTime(400);
    }
    expect(copies()).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(copies()).toHaveLength(1);
    expect(JSON.parse(copies()[0][1]).pages.find((p: { title: string }) => p.title === "Draft").body).toBe("v5");
    store.stop();
  });

  it("saves on closing the desktop window and keeps the app running, then ends it on Quit after the edit is stored sealed", async () => {
    const { store, id } = await sealedWorkspace();
    let closedWith: string | null | undefined;
    mockWindows("main");
    mockIPC((cmd) => { if (cmd === "plugin:window|destroy") closedWith = OUTBOX(store); }, { shouldMockEvents: true });
    stop = await saveOnClose(store);

    await store.updatePage(id, { body: "Dinner with Bob" });
    await emit("tauri://close-requested");
    await vi.waitFor(() => expect(store.unsaved).toBe(false));
    expect(closedWith).toBeUndefined();

    await emit("quit-requested");
    await vi.waitFor(() => expect(closedWith).toBeDefined());
    expect(store.unsaved).toBe(false);
    expect(keptOutbox(closedWith)).toEqual([expect.objectContaining({ kind: "page.update", id, sealed: expect.any(Object) })]);
  });

  it("warns and keeps the desktop app running on Quit, unless told to quit anyway, while a note it could not encrypt is held only in memory", async () => {
    for (const closeAnyway of [false, true]) {
      const server = fakeServer();
      const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
      const first = new Store(storage, { fetch: server.fetch });
      await first.refresh();
      await encryptPages(server, first, "Lunch with Anna");
      await first.saveNow();
      first.stop();
      // Restarted with no network, so the keys cannot load.
      server.state.down = true;
      const store = Store.load(storage, { fetch: server.fetch });
      let warned = 0;
      store.addEventListener("outbox-at-risk", () => warned++);
      let closed = false;
      let asked = 0;
      mockWindows("main");
      mockIPC((cmd) => { if (cmd === "plugin:window|destroy") closed = true; }, { shouldMockEvents: true });
      stop = await saveOnClose(store, async () => { asked++; return closeAnyway; });

      store.createPage("Plans", "Dinner with Bob");
      await store.saveNow();
      expect(JSON.stringify([store.read(SNAPSHOT), OUTBOX(store)])).not.toContain("Dinner");
      expect(warned).toBe(1);
      // Closing only hides the window: nothing is lost, so nothing is asked.
      await emit("tauri://close-requested");
      await new Promise((r) => setTimeout(r, 20));
      expect([asked, closed]).toEqual([0, false]);
      await emit("quit-requested");
      await vi.waitFor(() => expect(asked).toBe(1));
      await new Promise((r) => setTimeout(r, 20));
      expect(closed).toBe(closeAnyway);
      stop();
      stop = undefined;
      clearMocks();
      delete window.__TAURI_INTERNALS__;
      store.stop();
    }
  });

  it("asks once, in front, before quitting the desktop app while a capture message could not be kept on this device", async () => {
    const server = fakeServer({});
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key.endsWith("capture_unwritten")) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return setItem(key, value);
    };
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    await store.captureChat.send("the oldest");
    await store.captureChat.keeping;
    expect(store.withheld).toBe(false);

    let closed = false;
    let focused = false;
    // The tray's fallback exit stops only while the quit is held.
    const holds: boolean[] = [];
    mockWindows("main");
    mockIPC((cmd, args) => {
      if (cmd === "plugin:window|destroy") closed = true;
      if (cmd === "plugin:window|set_focus") focused = true;
      if (cmd === "quit_hold") holds.push((args as { hold: boolean }).hold);
    }, { shouldMockEvents: true });
    let answer!: (close: boolean) => void;
    let asked = 0;
    let heldWhenAsked: boolean[] = [];
    stop = await saveOnClose(store, () => { asked++; heldWhenAsked = [...holds]; return new Promise((r) => { answer = r; }); });

    await emit("quit-requested");
    await vi.waitFor(() => expect(asked).toBe(1));
    expect(focused).toBe(true);
    expect(heldWhenAsked).toEqual([true]);
    await emit("quit-requested");
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toBe(1);
    // A live webview answers the second Quit's fallback with another hold.
    expect(holds).toEqual([true, true]);
    answer(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(false);
    expect(holds).toEqual([true, true, false]);
    store.stop();
  });

  it("on Quit asks after three seconds when sealing hangs, and ends the desktop app only if told to quit anyway", async () => {
    for (const closeAnyway of [false, true]) {
      const { store, id } = await sealedWorkspace();
      let closed = false;
      let asked = 0;
      mockWindows("main");
      mockIPC((cmd) => { if (cmd === "plugin:window|destroy") closed = true; }, { shouldMockEvents: true });
      stop = await saveOnClose(store, async () => { asked++; return closeAnyway; });
      const { backend } = keysFor(store) as unknown as { backend: KeyBackend };
      const seal = vi.spyOn(backend, "seal").mockReturnValue(new Promise(() => {}));
      vi.useFakeTimers({ toFake: ["setTimeout"] });

      await store.updatePage(id, { body: "Dinner with Bob" });
      await emit("quit-requested");
      await vi.advanceTimersByTimeAsync(2900);
      expect(seal).toHaveBeenCalled();
      expect([asked, closed]).toEqual([0, false]);
      await vi.advanceTimersByTimeAsync(200);
      expect(store.unsaved).toBe(true);
      expect([asked, closed]).toEqual([1, closeAnyway]);
      stop();
      stop = undefined;
      clearMocks();
      delete window.__TAURI_INTERNALS__;
      vi.useRealTimers();
      store.stop();
    }
  });
});
