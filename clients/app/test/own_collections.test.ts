import { describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { ExtensionHost } from "../src/extensions/host";
import { keptViews } from "../src/extensions/kept_views";
import { followed } from "../src/views/generic/sources";
import type { SavedView } from "../src/views/generic/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

const ID = "own-3f2a91c4";
const RECORD = "0f8fad5b-d9cb-469f-a165-70867728950e";
const field = (type: string, title: string) => ({ type, title });
const BOOKS = {
  id: ID, name: "Lent books", singular: "book", icon: "book", listing: { title: "title" },
  schema: { type: "object", required: ["title"], properties: { pages: field("string", "Pages"), title: field("string", "Book") } },
  order: ["title", "pages"], tools: [], removed: {}, can_delete: true
};
// Pages is a number now, and its field a new one.
const RETYPED = {
  ...BOOKS, order: ["title", "pages_2"], removed: { pages: { property: field("string", "Pages"), at: "2027-01-01T00:00:00.000000Z", into: "pages_2" } },
  schema: { ...BOOKS.schema, properties: { title: field("string", "Book"), pages_2: field("number", "Pages") } }
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// `answer` stands for GET /collections and the records.
async function started(answer: (path: string) => Response | undefined, storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" })) {
  const server = fakeServer();
  const asked: string[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^.*\/api\/v1/, "");
    if (path === "/collections" || path.startsWith(`/extensions/${ID}/`)) {
      asked.push(path);
      return answer(path) ?? json({ error: "Not found" }, 404);
    }
    return server.fetch(url, init);
  }) as typeof globalThis.fetch;
  const store = new Store(storage, { fetch, session: memoryStorage() });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: (async () => json([])) as typeof globalThis.fetch });
  await host.load();
  await vi.waitFor(() => expect(host.arriving(ID)).toBe(false));
  return { store, host, asked, storage, server };
}

describe("collections made without an extension", () => {
  it("keeps nothing of them on the device after signing out", async () => {
    const { store, host, storage } = await started((path) => (path === "/collections" ? json([BOOKS]) : json([])));
    expect(host.collections().map((c) => c.extensionName)).toEqual(["Lent books"]);
    expect(host.states()).toEqual([]);
    expect(keptViews(store).map((v) => v.name)).toEqual(["Lent books"]);
    store.dropSession();
    store.changed();
    expect(host.running.size).toBe(0);
    const left = Array.from({ length: storage.length }, (_, i) => `${storage.key(i)} ${storage.getItem(storage.key(i)!)}`);
    expect(left.filter((text) => /own-|Lent books/.test(text))).toEqual([]);
  });

  it("asks a server without them once", async () => {
    const { store, host, asked } = await started(() => undefined);
    await store.sync();
    await store.sync();
    expect(asked).toEqual(["/collections"]);
    expect([...host.errors, ...host.collections()]).toEqual([]);
  });

  it("shows no value of a field that is gone, also from the copy on this device, and views follow a field to its new type", async () => {
    let list = [BOOKS] as unknown[];
    let data: Record<string, unknown> = { title: "Dune", pages: "412" };
    let down = false;
    const row = () => ({ id: RECORD, created_at: "", updated_at: "2026-11-01T00:00:00Z", tags: [], data });
    const { store, host } = await started((path) => {
      if (down) throw new TypeError("offline");
      return json(path === "/collections" ? list : [row()]);
    });
    expect((await host.collectionRecords(ID, "records"))[0]!.data).toEqual(data);
    list = [RETYPED];
    const version = store.extensionRecordsVersion;
    store.apply({ id: 1, type: "Collection", record_id: "x", action: "updated", record: null } as never);
    store.changed();
    await vi.waitFor(() => expect(store.extensionRecordsVersion).toBeGreaterThan(version));
    // The rows read before the change are gone, not shown under the new fields.
    down = true;
    await expect(host.collectionRecords(ID, "records")).rejects.toThrow();
    down = false;
    data = { title: "Dune", pages_2: 412 };
    await host.collectionRecords(ID, "records");
    down = true;
    expect((await host.collectionRecords(ID, "records", { query: "dune" }))[0]!.data).toEqual(data);
    const view = { id: "v", name: "", kind: "table", created_at: "", source: { kind: "records", extension: ID, collection: "records" }, columns: ["pages"], sort: { field: "pages" }, filter: { pages: "412", tag: "a" } } as SavedView;
    expect(followed(store, view)).toMatchObject({ columns: ["pages_2"], sort: { field: "pages_2" }, filter: { tag: "a" } });
  });
});
