// @vitest-environment jsdom
// What waits in a write box, kept on the device over a reload.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { File as NodeFile } from "node:buffer";
import { createRoot } from "solid-js";
import { Store } from "../src/store";
import { alsoDeleted } from "../src/screens/confirm";
import { newPiece } from "../src/capture_kinds";
import { keysFor } from "../src/collection_keys";
import { keptDraft, todayDraft, type TrayDraft } from "../src/tray_draft";
import { draftOf, restoreReplies } from "../src/unsent_replies";
import { encryptPages } from "./account_key_fixture";
import { fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import { memoryIdb } from "./memory_idb";

const device = memoryIdb();
const DRAFTS = "aquamarine_drafts";
const EMPTY = "[[]]";
beforeAll(() => {
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal("indexedDB", device.indexedDB);
});

// Web Locks, which tell a closed tab from an open one.
let held: Map<string, () => void>;
beforeEach(() => {
  held = new Map();
  const waiting: (() => void)[] = [];
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    async request(name: string, options: { ifAvailable?: boolean } | ((lock: unknown) => Promise<unknown>), run = options as (lock: unknown) => Promise<unknown>) {
      if ("ifAvailable" in options && options.ifAvailable && held.has(name)) return run(null);
      while (held.has(name)) await new Promise<void>((r) => waiting.push(r));
      const gone = new Promise<void>((r) => held.set(name, r));
      try { return await Promise.race([run({ name }), gone]); } finally { held.delete(name); waiting.splice(0).forEach((w) => w()); }
    },
    query: async () => ({ held: [...held.keys()].map((name) => ({ name })) })
  } });
});
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.stop();
  delete (navigator as { locks?: unknown }).locks;
  vi.restoreAllMocks();
  Object.assign(device.state, { full: "", silent: "", unreadable: false });
  device.empty();
});
afterAll(() => { vi.unstubAllGlobals(); });

function setUp() {
  const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T09:00:00Z" }] });
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  const start = async (session = memoryStorage()) => {
    const store = new Store(storage, { fetch: ((url: string, init?: RequestInit) => server.fetch(url, init)) as typeof fetch, session });
    stores.push(store);
    await store.refresh();
    return store;
  };
  return { server, storage, start };
}
const today = (store: Store) => createRoot(() => todayDraft(store)());
const png = (name: string, bytes = [137, 80, 78, 71]) => new File([new Uint8Array(bytes)], name, { type: "image/png" });
const text = (draft: TrayDraft) => draft.text[0]();
const names = (draft: TrayDraft) => draft.pieces[0]().map((p) => p.name);
// As the browser does when the tab goes.
function close(store: Store) {
  held.get(`aquamarine:tab:${store.tab}`)?.();
  store.stop();
}
async function write(store: Store, words: string, files: File[] = []) {
  const draft = today(store);
  draft.text[1](words);
  draft.pieces[1](files.map(newPiece));
  await vi.waitFor(() => expect(draft.kept.words).toBe(true));
  return draft;
}
const stored = () => device.stored(DRAFTS);

describe("a draft in a write box", () => {
  // First, as the browser is asked once while the app runs.
  it("has the browser asked to keep it once, when it is written and not at the start, and a refusal changes nothing", async () => {
    const persist = vi.fn(() => Promise.reject(new Error("refused")));
    Object.defineProperty(navigator, "storage", { configurable: true, value: { persist } });
    onTestFinished(() => { delete (navigator as { storage?: unknown }).storage; });
    const { start } = setUp();
    const store = await start();
    await write(store, "");
    expect(persist).not.toHaveBeenCalled();
    await write(store, "Call mum");
    expect(persist).toHaveBeenCalledTimes(1);
    today(store).text[1]("");
    await vi.waitFor(() => expect(stored()).toBe(EMPTY));
    await write(store, "Call dad");
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("is there after a reload with its words, link, file and pick, and closing asks nothing", async () => {
    const { start } = setUp();
    const first = await start();
    const draft = await write(first, "Plan the ridge walk", [png("ridge.png")]);
    draft.links[1]([{ id: "l1", url: "https://example.com/map" }]);
    draft.picked[1]("task");
    await first.saveNow();
    expect([first.losesOnClose, first.holdsDraft]).toEqual([false, false]);
    close(first);

    const next = today(await start());
    await vi.waitFor(() => expect(text(next)).toBe("Plan the ridge walk"));
    expect(names(next)).toEqual(["ridge.png"]);
    expect([...new Uint8Array(await next.pieces[0]()[0].file.arrayBuffer())]).toEqual([137, 80, 78, 71]);
    expect(next.links[0]()).toEqual([{ id: "l1", url: "https://example.com/map" }]);
    expect(next.picked[0]()).toBe("task");
  });

  it("goes before what was typed while it was read, and leaves the device once the box is empty", async () => {
    const { start } = setUp();
    const first = await start();
    await write(first, "Call mum", [png("ridge.png")]);
    close(first);
    const store = await start();
    const draft = today(store);
    draft.text[1]("Buy milk");
    await vi.waitFor(() => expect(text(draft)).toBe("Call mum\nBuy milk"));
    draft.text[1]("");
    draft.pieces[1]([]);
    await store.saveNow();
    expect(stored()).toBe(EMPTY);
  });

  it("stays with its own day", async () => {
    const { start } = setUp();
    const first = await start();
    const day = (store: Store, date: string) => createRoot(() => keptDraft(store, () => store.keptKey(`draft ${date}`))());
    day(first, "2026-11-02").text[1]("Forgot this");
    await vi.waitFor(() => expect(day(first, "2026-11-02").kept.words).toBe(true));
    close(first);
    const store = await start();
    const now = today(store);
    const other = day(store, "2026-11-01");
    const same = day(store, "2026-11-02");
    await vi.waitFor(() => expect(text(same)).toBe("Forgot this"));
    expect([text(now), text(other)]).toEqual(["", ""]);
  });

  it("writes a file's bytes once, however much is typed after it", async () => {
    const { start } = setUp();
    const store = await start();
    const puts: string[] = [];
    const open = device.indexedDB.open;
    vi.spyOn(device.indexedDB, "open").mockImplementation((name) => {
      const req = open(name) as { result?: { transaction: (name: string) => { objectStore: () => { put: (row: unknown, key: string) => unknown } } }; onsuccess?: () => void };
      if (name === DRAFTS) queueMicrotask(() => {
        const done = req.onsuccess;
        req.onsuccess = () => {
          const { transaction } = req.result!;
          req.result!.transaction = (of) => {
            const tx = transaction(of), rows = tx.objectStore(), { put } = rows;
            rows.put = (row, key) => { puts.push(key); return put(row, key); };
            return tx;
          };
          done?.();
        };
      });
      return req as never;
    });
    // The next transaction opens a new connection, which is watched.
    device.close(true);
    const draft = await write(store, "a", [png("ridge.png")]);
    for (const words of ["ab", "abc"]) {
      draft.text[1](words);
      await store.saveNow();
    }
    expect(puts.filter((key) => key.includes("|bytes|"))).toHaveLength(1);
    expect(puts.filter((key) => key.includes("|draft|"))).toHaveLength(3);
  });

  it("keeps its words and still warns about the file when the file doesn't fit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { start } = setUp();
    const store = await start();
    const draft = await write(store, "Ridge");
    device.state.full = DRAFTS;
    draft.pieces[1]([newPiece(png("ridge.png"))]);
    await store.saveNow();
    expect([store.losesOnClose, store.holdsDraft]).toEqual([true, true]);
    device.state.full = "";
    draft.text[1]("Ridge walk");
    await store.saveNow();
    expect(draft.kept.words).toBe(true);
    expect(store.losesOnClose).toBe(true);
    expect(stored()).toContain("Ridge walk");
    expect(stored()).not.toContain("|bytes|");
  });

  it("comes back after a reload in the middle of a send, and not once the send is kept", async () => {
    const { start } = setUp();
    const { sent } = await import("../src/kept_drafts");
    const first = await start();
    const draft = await write(first, "Plan the walk", [png("ridge.png")]);
    const part = { text: "Plan the walk", picked: null, length: null, links: [], pieces: draft.pieces[0]() };
    draft.text[1]("");
    draft.pieces[1]([]);
    draft.out[1]([part]);
    await first.saveNow();
    close(first);
    const second = await start();
    const back = today(second);
    await vi.waitFor(() => expect(text(back)).toBe("Plan the walk"));
    expect(names(back)).toEqual(["ridge.png"]);

    const going = { ...part, pieces: back.pieces[0]() };
    back.text[1]("");
    back.pieces[1]([]);
    back.out[1]([going]);
    await sent(second, back, going);
    expect(stored()).toBe(EMPTY);
  });
});

describe("drafts of two tabs", () => {
  it("stay apart while both are open, and a closed tab's goes to one tab only", async () => {
    const { start } = setUp();
    const a = await start(), b = await start();
    await write(a, "From a");
    const inB = await write(b, "From b");
    expect(text(today(a))).toBe("From a");
    // Sent or emptied in one, it stays in the other.
    inB.text[1]("");
    await b.saveNow();
    expect(stored()).toContain("From a");
    inB.text[1]("From b again");
    await b.saveNow();
    close(b);
    const [c, d] = await Promise.all([start(), start()]);
    const drafts = [today(c), today(d)];
    await vi.waitFor(() => expect(drafts.map(text).sort()).toEqual(["", "From b again"]));
    await Promise.all([c.saveNow(), d.saveNow()]);
    expect(drafts.map(text).sort()).toEqual(["", "From b again"]);
    expect(text(today(a))).toBe("From a");
  });
});

describe("a draft where notes are encrypted", () => {
  const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => {});

  it("is kept sealed, and waits on the device until it can be opened", async () => {
    quiet();
    const { server, start } = setUp();
    const first = await start();
    await encryptPages(server, first, "");
    await write(first, "Secret ridge", [png("ridge.png", [1, 2, 3, 4, 5, 6, 7, 8, 9])]);
    const kept = stored();
    for (const plain of ["Secret ridge", "ridge.png", "image/png", '"0":1,"1":2,"2":3']) expect(kept).not.toContain(plain);
    close(first);

    const identity = server.state.identity!;
    server.state.identity = { ...identity, grant: null, devices: identity.devices.map((d: object) => ({ ...d, approved: false })) };
    const store = await start();
    const draft = today(store);
    await vi.waitFor(() => expect(keysFor(store).confirmed).toBe(true));
    draft.text[1]("Typed while locked");
    await store.saveNow();
    expect(text(draft)).toBe("Typed while locked");
    expect(stored()).not.toContain("Typed while locked");
    expect(stored()).toContain("|bytes|");
    expect((await store.lostBySignOut())!.changes).toHaveLength(1);

    server.state.identity = identity;
    await keysFor(store).ready(true);
    store.changed();
    await vi.waitFor(() => expect(text(draft)).toBe("Secret ridge\nTyped while locked"));
    expect(names(draft)).toEqual(["ridge.png"]);
    await vi.waitFor(() => expect(draft.kept.words).toBe(true));
    expect(stored()).not.toContain("Typed while locked");
  });

  it("kept before they were is written again sealed", async () => {
    quiet();
    const { server, start } = setUp();
    const store = await start();
    await write(store, "Plain ridge", [png("ridge.png")]);
    expect(stored()).toContain("Plain ridge");
    await encryptPages(server, store, "");
    store.changed();
    await vi.waitFor(() => expect(stored()).not.toContain("Plain ridge"));
    expect(stored()).not.toContain("ridge.png");
    close(store);
    const next = today(await start());
    await vi.waitFor(() => expect([text(next), names(next)]).toEqual(["Plain ridge", ["ridge.png"]]));
  });
});

describe("leaving with a draft", () => {
  it("counts the words and the file at sign-out, then deletes them", async () => {
    const { start } = setUp();
    const closed = await start();
    await write(closed, "In a closed tab");
    close(closed);
    const store = await start();
    await write(store, "Ridge", [png("ridge.png")]);
    const lost = (await store.lostBySignOut())!;
    expect([lost.files.length, lost.changes.length]).toEqual([1, 1]);
    await store.signOut();
    expect(stored()).toBe(EMPTY);
    expect(store.trayDrafts.size).toBe(0);
  });

  it("never shows it to another person or in another workspace", async () => {
    const { server, start } = setUp();
    server.me.accounts.push({ id: "a2", name: "Work" });
    const first = await start();
    await write(first, "For Personal");
    await first.switchWorkspace("a2");
    const work = today(first);
    await first.saveNow();
    expect(text(work)).toBe("");
    await first.switchWorkspace("a1");
    close(first);
    server.me.user.id = "u2";
    const other = await start();
    const draft = today(other);
    await other.saveNow();
    await new Promise((r) => setTimeout(r, 50));
    expect(text(draft)).toBe("");
    expect(stored()).toContain("For Personal");
  });

  it("tells of it before the account is deleted, and then deletes it", async () => {
    const { server, start } = setUp();
    const store = await start();
    await write(store, "Ridge", [png("ridge.png")]);
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("You have files or texts that you haven't sent. Try again to delete them too.");
    expect(server.state.accountDeleted).toBe(false);
    const told = await store.unsendable(true);
    expect(alsoDeleted(told)).toBe("2 files and texts that you haven't sent are deleted too.");
    await store.deleteAccount(SIGN_IN_CODE, pending, {}, told);
    expect(server.state.accountDeleted).toBe(true);
    expect(stored()).toBe(EMPTY);
  });
});

it("puts a kept reply in the box itself once its conversation is deleted", async () => {
  const { server, start } = setUp();
  const first = await start();
  today(first);
  draftOf(first, { id: "gone", conversation_id: "gone", text: "Which ridge?" }).words[1]("The north one");
  await vi.waitFor(async () => expect(await first.readKept(first.keptKey("capture_replies")!)).toContain("The north one"));
  close(first);
  const real = server.fetch;
  vi.spyOn(server, "fetch").mockImplementation((async (url: string, init?: RequestInit) => (String(url).includes("/ai/runs/gone/conversation") ? new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } }) : real(url, init))) as never);
  const store = await start();
  const draft = today(store);
  await restoreReplies(store, () => true);
  await vi.waitFor(() => expect(text(draft)).toBe("The north one"));
  await vi.waitFor(() => expect(store.captureChat.replies.some((r) => r.words[0]())).toBe(false));
});
