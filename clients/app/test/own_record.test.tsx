import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { Store } from "../src/store";
import { hostFor, registerHost } from "../src/extensions/hosts";
import type { ExtensionHost } from "../src/extensions/host";
import type { OwnCollection } from "../src/extensions/own";
import { undoLast } from "../src/notify";
import { ownCollectionScreen } from "../src/screens/own_collection";
import { OwnRecord } from "../src/screens/own_record";
import { fakeServer, memoryStorage } from "./fake_server.js";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const BOOKS = {
  id: "own-3f2a91c4", name: "Lent books", singular: "book", icon: "book", listing: { title: "title" }, order: ["title", "shelf"], tools: [], removed: {},
  schema: { properties: { title: { type: "string", title: "Book" }, shelf: { type: "string", title: "Shelf", maxLength: 2000 } } }
} as unknown as OwnCollection;

afterEach(cleanup);

it("saves one field without the others, keeps what is typed when that fails, and never undoes another's edit", async () => {
  const store = new Store(memoryStorage({ server: "https://s", token: "t", account: "a1" }), { fetch: fakeServer().fetch, session: memoryStorage() });
  let data: Record<string, unknown> = { title: "Dune", shelf: "A" };
  const updateRecord = vi.fn(async (_e: string, _c: string, _id: string, change: Record<string, unknown>) => { data = { ...data, ...change }; store.extensionRecordsVersion++; store.changed(); });
  registerHost(store, { record: async () => ({ id: ID, data, tags: [] }), updateRecord, running: new Map(), views: () => [], collectionRecords: async () => [] } as unknown as ExtensionHost);
  const show = () => render(() => <OwnRecord store={store} nav={{} as never} own={BOOKS} main record={ID} show={() => {}} />);
  const page = show();
  const shelf = await screen.findByLabelText<HTMLTextAreaElement>("Shelf");
  fireEvent.input(shelf, { target: { value: "B" } });
  // Another device changes the record while this is typed.
  data = { title: "Dune Messiah", shelf: "C" };
  store.extensionRecordsVersion++;
  store.changed();
  await vi.waitFor(() => expect(screen.getByRole("heading").textContent).toBe("Dune Messiah"));
  expect(shelf.value).toBe("B");
  updateRecord.mockRejectedValueOnce(new Error("Not now"));
  fireEvent.focusOut(shelf);
  expect((await screen.findByRole("alert")).textContent).toBe("Not now");
  updateRecord.mockRejectedValueOnce(new Error("Not now"));
  page.unmount();
  await vi.waitFor(() => expect(updateRecord).toHaveBeenCalledTimes(2));
  show();
  const again = await screen.findByLabelText<HTMLTextAreaElement>("Shelf");
  expect(again.value).toBe("B");
  fireEvent.focusOut(again);
  await vi.waitFor(() => expect(data).toEqual({ title: "Dune Messiah", shelf: "B" }));
  expect(updateRecord.mock.calls.map((call) => call[3])).toEqual([{ shelf: "B" }, { shelf: "B" }, { shelf: "B" }]);
  await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Saved “Shelf”"));
  data = { ...data, shelf: "D" };
  await undoLast();
  expect(data.shelf).toBe("D");
});

// The record on a server of its own, where `wait` holds back the first save.
function book(wait?: Promise<void>) {
  const store = new Store(memoryStorage({ server: "https://s", token: "t", account: "a1" }), { fetch: fakeServer().fetch, session: memoryStorage() });
  const at = { data: { title: "Dune", shelf: "A" } as Record<string, unknown> | null };
  const told = () => { store.extensionRecordsVersion++; store.changed(); };
  const updateRecord = vi.fn(async (_e: string, _c: string, _id: string, change: Record<string, unknown>) => {
    if (updateRecord.mock.calls.length === 1) await wait;
    at.data = { ...at.data, ...change };
    told();
  });
  const createRecord = vi.fn(async (_e: string, _c: string, data: Record<string, unknown>, id: string) => { at.data = data; told(); return id; });
  registerHost(store, { record: async () => at.data && { id: ID, data: at.data, tags: [] }, updateRecord, createRecord, running: new Map(), views: () => [], collectionRecords: async () => [], ownMissing: () => "This collection was deleted." } as unknown as ExtensionHost);
  const show = (record: string | null = ID) => render(() => <OwnRecord store={store} nav={{} as never} own={BOOKS} main record={record} show={() => {}} />);
  const type = async (label: string, value: string) => { const el = await screen.findByLabelText<HTMLTextAreaElement>(label); fireEvent.input(el, { target: { value } }); return el; };
  return { store, at, told, updateRecord, createRecord, show, type };
}
const note = () => document.getElementById("note")?.textContent;

it("forgets what was typed once it is saved after leaving, so it never goes over a newer value", async () => {
  const { at, show, type } = book();
  const page = show();
  await type("Shelf", "B");
  page.unmount();
  await vi.waitFor(() => expect(at.data!.shelf).toBe("B"));
  await new Promise((done) => setTimeout(done));
  at.data = { ...at.data, shelf: "C" };
  const again = show();
  await vi.waitFor(async () => expect((await screen.findByLabelText<HTMLTextAreaElement>("Shelf")).value).toBe("C"));
  again.unmount();
  await new Promise((done) => setTimeout(done, 20));
  expect(at.data!.shelf).toBe("C");
});

it("saves in the order of typing, also when the page was left while the first save was on its way", async () => {
  let go!: () => void;
  const { at, show, type } = book(new Promise((done) => { go = done; }));
  const page = show();
  await type("Shelf", "B");
  page.unmount();
  show();
  fireEvent.focusOut(await type("Shelf", "BC"));
  await new Promise((done) => setTimeout(done, 20));
  go();
  await vi.waitFor(() => expect(note()).toContain("Saved “Shelf”"));
  await new Promise((done) => setTimeout(done, 20));
  expect(at.data!.shelf).toBe("BC");
});

it("names a newer value that an edit replaces, and Undo puts that one back", async () => {
  const { at, show, type } = book();
  show();
  const shelf = await type("Shelf", "B");
  // Not synced to this device yet.
  at.data = { ...at.data, shelf: "C" };
  fireEvent.focusOut(shelf);
  await vi.waitFor(() => expect(note()).toContain("Saved “Shelf” in place of “C”"));
  await undoLast();
  expect(at.data!.shelf).toBe("C");
});

it("saves what was changed in a new record between a lost answer and the next try", async () => {
  const { at, show, type, createRecord, updateRecord } = book();
  at.data = null;
  createRecord.mockImplementationOnce(async (_e, _c, data) => { at.data = data; throw new ApiError(502, "Bad gateway"); });
  show(null);
  await type("Book", "Emma");
  await type("Shelf", "A");
  fireEvent.click(screen.getByRole("button", { name: "Add book" }));
  await screen.findByRole("alert");
  await type("Shelf", "B");
  createRecord.mockRejectedValueOnce(new ApiError(409, "a record with that id already exists"));
  fireEvent.click(screen.getByRole("button", { name: "Add book" }));
  await vi.waitFor(() => expect(note()).toContain("Added “Emma”"));
  expect(updateRecord).toHaveBeenCalledTimes(1);
  expect(at.data).toEqual({ title: "Emma", shelf: "B" });
});

it("keeps what is typed in a new record while it is being added", async () => {
  const { show, type, createRecord } = book();
  let go!: () => void;
  createRecord.mockImplementationOnce(async (_e, _c, _data, id) => { await new Promise<void>((done) => { go = done; }); return id; });
  const page = show(null);
  await type("Book", "Emma");
  fireEvent.click(screen.getByRole("button", { name: "Add book" }));
  await type("Shelf", "B");
  go();
  await vi.waitFor(() => expect(note()).toContain("Added “Emma”"));
  const id = createRecord.mock.calls[0]![3];
  page.unmount();
  show(id);
  expect((await screen.findByLabelText<HTMLTextAreaElement>("Shelf")).value).toBe("B");
});

it("puts text that was kept for a field into the field its type's change made", async () => {
  const { store, show, type } = book();
  const page = show(null);
  await type("Shelf", "Top");
  page.unmount();
  const retyped = { ...BOOKS, order: ["title", "row"], removed: { shelf: { property: { type: "string", title: "Shelf" }, into: "row" } }, schema: { properties: { title: BOOKS.schema.properties.title, row: { type: "number", title: "Row" } } } } as unknown as OwnCollection;
  render(() => <OwnRecord store={store} nav={{} as never} own={retyped} main record={null} show={() => {}} />);
  expect((await screen.findByLabelText<HTMLInputElement>("Row")).value).toBe("Top");
});

it("says so when typed text that doesn't fit is left behind, and when the collection is deleted meanwhile", async () => {
  const { show, type, store, updateRecord } = book();
  const page = show();
  await type("Book", "");
  page.unmount();
  await vi.waitFor(() => expect(note()).toContain("“Book” wasn't saved. Book can't be blank"));
  updateRecord.mockRejectedValue(new Error("This collection was deleted."));
  let own: OwnCollection | null = BOOKS;
  Object.assign(hostFor(store)!, { ownCollection: () => own, arriving: () => false });
  const { el } = ownCollectionScreen(store, {} as never, `ext/${BOOKS.id}/list/${ID}`);
  document.body.append(el);
  await type("Shelf", "B");
  own = null;
  store.changed();
  await vi.waitFor(() => expect(note()).toContain("“Shelf” wasn't saved. This collection was deleted."));
  expect(el.textContent).toContain("This collection was deleted.");
});
