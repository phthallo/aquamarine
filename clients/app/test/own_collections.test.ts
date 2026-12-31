import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { Store } from "../src/store";
import { ExtensionHost } from "../src/extensions/host";
import { keptViews } from "../src/extensions/kept_views";
import { followed } from "../src/views/generic/sources";
import type { SavedView } from "../src/views/generic/types";
import { keysFor } from "../src/collection_keys";
import { takeMerges } from "../src/kept";
import { encryptRecords } from "./account_key_fixture";
import { fakeServer, memoryStorage } from "./fake_server.js";

const ID = "own-3f2a91c4";
const RECORD = "0f8fad5b-d9cb-469f-a165-70867728950e";
const field = (type: string, title: string) => ({ type, title });
const BOOKS = {
  id: ID, name: "Lent books", singular: "book", icon: "book", listing: { name: "Lent books", singular: "book", icon: "book", view: "list", title: "title", new: "new" },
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

  // Two records sealed with a key this device has: Dune with 412 pages, and
  // one whose pages are no number. `own` is what the server says of the
  // collection, and it takes a record only for the fields it has then.
  async function sealed() {
    const at = { own: { ...BOOKS, key_version: 1 } as typeof BOOKS & { key_version: number }, down: false, refuse: 0, sent: [] as { path: string; body: any }[] };
    const { store, host, server } = await started(() => json([]));
    const [dune] = await encryptRecords(server, store, [{ title: "Dune", pages: "412" }, { title: "Emma", pages: "many" }], ID, "records");
    const rows = server.state.records as any[];
    rows.forEach((r, i) => { r.updated_at = `2026-11-01T00:00:0${i}.000Z`; });
    const get = store.api.get.bind(store.api);
    vi.spyOn(store.api, "get").mockImplementation((async (path: string, ...rest: []) => {
      if (at.down) throw new ApiError(0, "offline");
      if (path !== "/collections" && !path.includes("/records/records")) return get(path, ...rest);
      if (path === "/collections") return [at.own];
      const id = path.split("/records/records/")[1];
      return structuredClone(id ? rows.find((r) => r.id === id) : rows);
    }) as typeof store.api.get);
    vi.spyOn(store.api, "patch").mockImplementation((async (path: string, body: any) => {
      if (at.down) throw new ApiError(0, "offline");
      at.sent.push({ path, body: structuredClone(body) });
      if (at.refuse-- > 0) throw new ApiError(409, "records changed since they were read; read them again and retry");
      if (path === `/collections/${ID}`) {
        for (const r of body.sealed.records) if (r.ciphertext) rows.find((row) => row.id === r.id).ciphertext = r.ciphertext;
        return (at.own = { ...RETYPED, key_version: 1 } as never);
      }
      if (String(body.fields) !== String(at.own.order)) throw new ApiError(409, "The fields changed.", { fields_changed: true });
      const row = rows.find((r) => path.endsWith(r.id));
      return structuredClone(Object.assign(row, { ciphertext: body.ciphertext }));
    }) as typeof store.api.patch);
    await host.readOwn();
    const kept = async (id: string) => (await keysFor(store).open(rows.find((r) => r.id === id))).data;
    return { at, store, host, dune, rows, kept };
  }

  it("changes the type of an encrypted field on the device, again when a record was saved meanwhile, and never shows a value under the wrong field", async () => {
    const { at, host, dune, rows, kept } = await sealed();
    const ops = { change: [{ field: "pages", type: "number" }] };
    expect(await host.changeOwn(ID, ops, true)).toEqual({ values: 1, titles: ["Emma"] });
    expect(at.sent).toEqual([]);
    at.refuse = 1;
    await host.changeOwn(ID, ops);
    expect(at.sent).toHaveLength(2);
    expect(at.sent[1]!.body.sealed).toMatchObject({ key_version: 1, into: ["pages_2"] });
    expect(JSON.stringify(at.sent)).not.toMatch(/"412"|Dune|many/);
    const read = await host.collectionRecords(ID, "records");
    expect(read.map((r) => r.data)).toEqual([{ title: "Dune", pages_2: 412 }, { title: "Emma" }]);
    // What didn't fit is still there, unseen, for as long as it can come back.
    expect(await kept(rows[1].id)).toEqual({ title: "Emma", pages: "many" });
    await host.updateRecord(ID, "records", rows[1].id, { title: "Emma 2" });
    expect(await kept(rows[1].id)).toEqual({ title: "Emma 2", pages: "many" });
    expect(await kept(dune!)).toEqual({ title: "Dune", pages: "412", pages_2: 412 });
  });

  it("puts an encrypted edit made offline into the field whose type changed meanwhile", async () => {
    const { at, store, host, dune, kept } = await sealed();
    await host.collectionRecords(ID, "records");
    at.down = true;
    await host.updateRecord(ID, "records", dune!, { pages: "500" });
    expect(store.extensionWrites(ID)).toHaveLength(1);
    at.down = false;
    at.own = { ...RETYPED, key_version: 1 } as never;
    await vi.waitFor(async () => {
      await store.flush();
      expect(store.extensionWrites(ID)).toHaveLength(0);
    });
    expect(await kept(dune!)).toEqual({ title: "Dune", pages: "500", pages_2: 500 });
  });

  it("doesn't change a person field to text while a name can't be asked for", async () => {
    const { at, host, kept, rows } = await sealed();
    const link = "people/7c9e6679-7425-40de-944b-e07fc1f90ae7";
    at.own = { ...at.own, schema: { ...BOOKS.schema, properties: { title: field("string", "Book"), pages: { ...field("string", "Who"), "x-ref": "people/people" } } } } as never;
    await host.readOwn();
    await host.updateRecord(ID, "records", rows[0].id, { pages: link });
    at.sent.length = 0;
    vi.spyOn(host, "record").mockRejectedValue(new ApiError(503, "Unavailable"));
    await expect(host.changeOwn(ID, { change: [{ field: "pages", type: "text" }] })).rejects.toThrow("Unavailable");
    expect(at.sent).toEqual([]);
    expect(await kept(rows[0].id)).toMatchObject({ pages: link });
  });

  it("keeps a new encrypted record waiting while the server says its fields are others", async () => {
    const { at, store, host } = await sealed();
    at.down = true;
    const post = vi.spyOn(store.api, "post").mockRejectedValue(new ApiError(0, "offline"));
    await host.createRecord(ID, "records", { title: "Persuasion" });
    expect(store.extensionWrites(ID)).toHaveLength(1);
    at.down = false;
    post.mockRejectedValue(new ApiError(409, "The fields changed.", { fields_changed: true }));
    await store.flush();
    expect(post.mock.calls.length).toBeGreaterThan(1);
    expect(store.extensionWrites(ID)).toHaveLength(1);
  });

  it("keeps an encrypted record's hidden value when it is deleted and put back, also once its field is back", async () => {
    const { at, store, host, rows } = await sealed();
    await host.changeOwn(ID, { change: [{ field: "pages", type: "number" }] });
    await host.collectionRecords(ID, "records");
    const emma = rows[1].id;
    const sent: any[] = [];
    vi.spyOn(store.api, "delete").mockResolvedValue(null as never);
    const post = vi.spyOn(store.api, "post").mockImplementation((async (_: string, body: any) => { sent.push(body); return { ...body, updated_at: "" }; }) as typeof store.api.post);
    const back = async () => {
      await host.deleteRecord(ID, "records", emma);
      await host.createRecord(ID, "records", { title: "Emma" }, emma);
      return (await keysFor(store).open({ extension_id: ID, collection: "records", ...sent.at(-1) })).data;
    };
    expect(await back()).toEqual({ title: "Emma", pages: "many" });
    expect(JSON.stringify(post.mock.calls)).not.toMatch(/Emma|many/);
    // Refused, as the first type came back meanwhile, and made again for it.
    post.mockImplementationOnce(async () => {
      at.own = { ...BOOKS, key_version: 1 } as never;
      throw new ApiError(409, "The fields changed.", { fields_changed: true });
    });
    await host.collectionRecords(ID, "records");
    expect(await back()).toEqual({ title: "Emma", pages: "many" });
  });

  it("shows the kept person of an encrypted link, and keeps the link and a hidden value as stored through an edit, a delete and Undo", async () => {
    const { at, store, host, dune, kept } = await sealed();
    const [HIDDEN, KEPT] = ["7c9e6679-7425-40de-944b-e07fc1f90ae7", "7c9e6679-7425-40de-944b-e07fc1f90ae8"];
    const who = { ...field("string", "Who"), "x-ref": "people/people" };
    at.own = { ...at.own, order: ["title", "pages", "who"], schema: { ...BOOKS.schema, properties: { ...BOOKS.schema.properties, who } } } as never;
    await host.readOwn();
    await host.updateRecord(ID, "records", dune!, { who: `people/${HIDDEN}` });
    at.own = { ...at.own, order: ["title", "who"], schema: { ...BOOKS.schema, properties: { title: field("string", "Book"), who } }, removed: { pages: { property: field("string", "Pages"), at: "2027-01-01T00:00:00.000000Z" } } } as never;
    await host.readOwn();
    takeMerges(JSON.stringify([[HIDDEN, KEPT]]));
    try {
      const [read] = await host.collectionRecords(ID, "records", { filter: { who: `people/${KEPT}` } });
      expect(read!.data).toEqual({ title: "Dune", who: `people/${KEPT}` });
      await host.updateRecord(ID, "records", dune!, { title: "Dune 2" });
      const stored = { title: "Dune 2", pages: "412", who: `people/${HIDDEN}` };
      expect(await kept(dune!)).toEqual(stored);
      const shown = (await host.record(ID, "records", dune!))!.data!;
      expect(shown).toEqual({ title: "Dune 2", who: `people/${KEPT}` });
      vi.spyOn(store.api, "delete").mockResolvedValue(null as never);
      const post = vi.spyOn(store.api, "post").mockImplementation((async (_: string, body: any) => ({ ...body, updated_at: "" })) as typeof store.api.post);
      await host.deleteRecord(ID, "records", dune!);
      await host.createRecord(ID, "records", shown, dune!);
      expect((await keysFor(store).open({ extension_id: ID, collection: "records", ...post.mock.calls[0]![1] as any })).data).toEqual(stored);
    } finally {
      takeMerges(null);
    }
  });

  it("puts a deleted encrypted record back whole after the collection moved to a new key", async () => {
    const { at, store, host, rows } = await sealed();
    await host.changeOwn(ID, { change: [{ field: "pages", type: "number" }] });
    await host.collectionRecords(ID, "records");
    const emma = rows[1].id;
    vi.spyOn(store.api, "delete").mockResolvedValue(null as never);
    await host.deleteRecord(ID, "records", emma);
    const keys = keysFor(store);
    const open = keys.open.bind(keys);
    // The server drops the old key with the move.
    vi.spyOn(keys, "open").mockImplementation(async (row) => { if (row.ciphertext === rows[1].ciphertext) throw new Error("no key"); return open(row); });
    const post = vi.spyOn(store.api, "post").mockImplementation((async (_: string, body: any) => ({ ...body, updated_at: "" })) as typeof store.api.post);
    await host.createRecord(ID, "records", { title: "Emma" }, emma);
    expect((await open({ extension_id: ID, collection: "records", ...post.mock.calls[0]![1] as any })).data).toEqual({ title: "Emma", pages: "many" });
    expect(at.own.key_version).toBe(1);
  });

  it("sends nothing readable to an encrypted collection when the keys can't be loaded", async () => {
    const { at, store, host } = await sealed();
    vi.spyOn(keysFor(store), "ready").mockRejectedValue(new Error("The keychain is locked"));
    const post = vi.spyOn(store.api, "post");
    await expect(host.createRecord(ID, "records", { title: "Persuasion" })).rejects.toThrow("The keychain is locked");
    expect([post.mock.calls, at.sent, store.extensionWrites(ID)]).toEqual([[], [], []]);
  });

  it("takes no record for a collection that waits for its key, says why, and sends nothing", async () => {
    const { store, host, asked } = await started((path) => (path === "/collections" ? json([{ ...BOOKS, key_version: 0 }]) : undefined));
    await expect(host.createRecord(ID, "records", { title: "Dune" })).rejects.toThrow("Lent books takes no records yet: it waits for its encryption key.");
    expect(asked.filter((path) => path !== "/collections")).toEqual([]);
    expect(store.extensionWrites(ID)).toEqual([]);
  });
});
