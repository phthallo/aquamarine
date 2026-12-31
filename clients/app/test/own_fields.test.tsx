import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { Store } from "../src/store";
import { undoLast } from "../src/notify";
import { registerHost } from "../src/extensions/hosts";
import type { ExtensionHost } from "../src/extensions/host";
import type { OwnCollection } from "../src/extensions/own";
import { OwnFields } from "../src/screens/own_fields";
import { fakeServer, memoryStorage } from "./fake_server.js";

const text = (title: string) => ({ type: "string", title });
const BOOKS = {
  id: "own-3f2a91c4", name: "Lent books", singular: "book", icon: "book", listing: { title: "title" }, order: ["title", "pages"], tools: [], removed: {},
  schema: { properties: { title: text("Book"), pages: text("Pages") } }
} as unknown as OwnCollection;
// Pages is a number now, and its field a new one.
const RETYPED = {
  ...BOOKS, order: ["title", "pages_2"], removed: { pages: { property: text("Pages"), at: new Date().toISOString(), into: "pages_2" } },
  schema: { properties: { title: text("Book"), pages_2: { type: "number", title: "Pages" } } }
} as unknown as OwnCollection;

afterEach(cleanup);

function fields(own: OwnCollection, after = own, readOwn: (store: Store) => void = () => {}) {
  const store = new Store(memoryStorage({ server: "https://s", token: "t", account: "a1" }), { fetch: fakeServer().fetch, session: memoryStorage() });
  const [now, setNow] = createSignal(own);
  const changeOwn = vi.fn(async (_id: string, ops: any, dry?: boolean) => {
    if (dry) return { values: ops.remove ? 3 : 2, titles: [] };
    setNow(after);
    return undefined;
  });
  registerHost(store, { ownCollection: now, readOwn: async () => readOwn(store), changeOwn, ownMissing: () => "" } as unknown as ExtensionHost);
  return { changeOwn, setNow, show: () => render(() => <OwnFields store={store} own={now()} show={() => {}} />) };
}

it("puts the earlier field back when its type is chosen again, so what didn't fit returns", async () => {
  const { changeOwn, show } = fields(RETYPED, BOOKS);
  show();
  fireEvent.change(screen.getByLabelText("Type of Pages"), { target: { value: "text" } });
  await vi.waitFor(() => expect(changeOwn).toHaveBeenLastCalledWith(BOOKS.id, { restore: ["pages"] }));
});

it("keeps a name that is typed while its type changes elsewhere, when it can't be saved, and after leaving", async () => {
  const { changeOwn, setNow, show } = fields(BOOKS);
  const page = show();
  fireEvent.input(screen.getByLabelText("Pages"), { target: { value: "Book" } });
  setNow(RETYPED);
  const box = screen.getByLabelText<HTMLInputElement>("Pages");
  expect(box.value).toBe("Book");
  changeOwn.mockRejectedValue(new ApiError(422, "Lent books already has Book"));
  fireEvent.focusOut(box);
  await vi.waitFor(() => expect(screen.getAllByRole("alert").map((e) => e.textContent)).toContain("Lent books already has Book"));
  expect(changeOwn).toHaveBeenLastCalledWith(BOOKS.id, { change: [{ field: "pages_2", name: "Book" }] });
  page.unmount();
  show();
  expect(screen.getByLabelText<HTMLInputElement>("Pages").value).toBe("Book");
});

it("refuses an Undo that would take values out of sight that were written since", async () => {
  const added = { ...BOOKS, order: [...BOOKS.order, "shelf"], schema: { properties: { ...BOOKS.schema.properties, shelf: text("Shelf") } } } as unknown as OwnCollection;
  const adding = fields(BOOKS, added);
  adding.show();
  fireEvent.input(screen.getByLabelText("New field"), { target: { value: "Shelf" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await vi.waitFor(() => expect(screen.getByText("Added “Shelf”")).toBeTruthy());
  await undoLast();
  expect(adding.changeOwn).toHaveBeenLastCalledWith(BOOKS.id, { remove: ["shelf"] }, true);
  cleanup();

  const typing = fields(BOOKS, RETYPED);
  typing.show();
  fireEvent.change(screen.getByLabelText("Type of Pages"), { target: { value: "number" } });
  await vi.waitFor(() => expect(screen.getByText("Changed “Pages” to number. 2 of 3 values don't fit")).toBeTruthy());
  await undoLast();
  expect(typing.changeOwn).toHaveBeenLastCalledWith(BOOKS.id, { restore: ["pages"] }, true);
});

it("sends no change for the person who signs in to the workspace while it waits", async () => {
  const { changeOwn, show } = fields(BOOKS, BOOKS, (store) => { vi.spyOn(store, "stale").mockReturnValue(true); });
  show();
  const box = screen.getByLabelText("Pages");
  fireEvent.input(box, { target: { value: "Leaves" } });
  fireEvent.focusOut(box);
  await new Promise((r) => setTimeout(r));
  expect(changeOwn).not.toHaveBeenCalled();
});
