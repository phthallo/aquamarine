import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerStore } from "../src/answer_store";
import type { StoredRecord } from "../src/collection_keys";
import { openDemoStorage } from "../src/demo/storage";
import { RecordCopy } from "../src/extensions/record_copy";
import { database, request } from "../src/idb";
import { inkCache } from "../src/ink/cache";
import type { InkData } from "../src/ink/group";
import { outboxDb } from "../src/outbox_db";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { memoryIdb, withoutInk } from "./memory_idb";

const kept = memoryIdb();
beforeAll(() => { vi.stubGlobal("indexedDB", kept.indexedDB); });
afterAll(() => { vi.unstubAllGlobals(); });

const signedIn = { server: "https://s", token: "tok", account: "a1" };
const settled = () => new Promise((r) => setTimeout(r, 20));

// What each user of IndexedDB keeps: `keep` one more thing with the connection
// it has, and `list` what a new session finds.
const users: Record<string, () => { keep(name: string): unknown; list(): Promise<string[]> }> = {
  outbox: () => {
    const db = outboxDb(memoryStorage());
    return { keep: (name) => db.write(name, "[]"), list: () => outboxDb(memoryStorage()).keys() };
  },
  "AI answers": () => ({
    keep: (name) => answerStore("a1").put([[name, { items: [] }]]),
    list: async () => [...(await answerStore("a1").get(["one", "two"])).keys()]
  }),
  "demo workspace": () => {
    const opened = openDemoStorage();
    return {
      keep: async (name) => { const storage = await opened; storage.setItem(name, "1"); await storage.written(); },
      list: async () => { const storage = await openDemoStorage(); return Array.from({ length: storage.length }, (_, i) => storage.key(i)!); }
    };
  },
  "extension records": () => {
    const copy = () => new RecordCopy(new Store(memoryStorage(signedIn), { fetch: fakeServer().fetch }));
    const mine = copy();
    const row = (id: string): StoredRecord => ({ id, extension_id: "people", collection: "people", data: {}, created_at: "", updated_at: "" });
    return { keep: (name) => mine.put("people", "people", row(name)), list: async () => (await copy().rows("people", "people")).map((r) => r.id) };
  },
  ink: () => {
    const target = { kind: "page" as const, id: "p1" };
    const data: InkData = { v: 1, mode: "text", anchor: { quote: "Lunch", prefix: "", suffix: "", start: 0 }, strokes: "AQABAgA=", size: 0.15, color: null, pen: true };
    const storage = memoryStorage(signedIn);
    const session = () => inkCache(new Store(storage, { fetch: withoutInk(fakeServer().fetch) }));
    const mine = session();
    return {
      // Read from the fake: a transaction here would open the connection that the ink has to open again.
      keep: async (name) => { await mine.add(target, name, data); await vi.waitFor(() => expect(kept.stored("aquamarine-ink")).toContain(`"${name}"`)); },
      list: async () => { const groups = session().groups(target); await vi.waitFor(() => expect(groups()).toHaveLength(2)); return groups().map((g) => g.id); }
    };
  }
};

describe("IndexedDB after the browser closes the connection", () => {
  it.each(Object.keys(users).flatMap((user) => [[user, "with", true], [user, "without", false]] as const))("keeps and reads the %s again, %s a close event", async (user, _, told) => {
    kept.empty();
    const { keep, list } = users[user]();
    await keep("one");
    await settled();
    kept.close(told);
    await keep("two");
    await settled();
    kept.close(told);
    expect((await list()).sort()).toEqual(["one", "two"]);
  });
});

describe("database", () => {
  // Still at work during each test, as what an earlier test left can be.
  beforeEach(() => { void names(database("another", "rows")); });
  const names = (db: ReturnType<typeof database>) => db.transaction("readonly", (store) => request(store.getAllKeys()));

  it("opens one new connection for transactions that start together, also after a close without an event", async () => {
    const db = database("together", "rows");
    await Promise.all([names(db), names(db)]);
    kept.close(false);
    await Promise.all([names(db), names(db), names(db)]);
    expect(kept.opened("together")).toBe(2);
  });

  it("keeps the new connection when the old one's close event comes late", async () => {
    const db = database("late", "rows");
    await names(db);
    const late = kept.close(false);
    await names(db);
    for (const event of late) event();
    await names(db);
    expect(kept.opened("late")).toBe(2);
  });

  it("closes its connection for a newer version in another tab", async () => {
    const db = database("newer", "rows");
    await names(db);
    kept.upgrade();
    expect(kept.connected("newer")).toBe(0);
    await names(db);
    expect(kept.connected("newer")).toBe(1);
  });
});
