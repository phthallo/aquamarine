import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { registerHost } from "../src/extensions/hosts";
import type { ExtensionHost } from "../src/extensions/host";
import type { OwnCollection } from "../src/extensions/own";
import { undoLast } from "../src/notify";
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
