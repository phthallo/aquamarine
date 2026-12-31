// @vitest-environment jsdom
// The rows of a live list: none while a line of its filter can't be read, and
// a list of an encrypted note never puts its filter in a tab, which the
// server reads.
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { drawList } from "../src/screens/live_list";
import { fakeServer, memoryStorage } from "./fake_server.js";

const settle = () => new Promise((r) => setTimeout(r, 0));
const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: "inbox", position: i, tags: [], priority: 0 }));
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

async function draw(text: string) {
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({ tasks }).fetch });
  await store.refresh();
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn(), open: vi.fn() };
  const el = document.createElement("div");
  document.body.append(el);
  return { store, nav, el, dispose: drawList(el, { store, nav, pageId: () => "p1" }, { text: () => text }), rows: () => [...el.querySelectorAll(".vtext")].map((n) => n.textContent) };
}

it("shows no rows while a line of its filter can't be read", async () => {
  const list = await draw("> [!list] Mine\n> - Tasks\n> - Not done\n> - Colour: green");
  await settle();
  expect(list.rows()).toEqual([]);
  expect(list.el.textContent).toContain("Colour: green");
  list.dispose();
});

it.each([[false, 1, 10], [true, 0, 12]])("opens all its tasks in Lists, or in the note when notes are encrypted (%s)", async (sealed, opened, rows) => {
  vi.spyOn(Store.prototype, "pagesSealed", "get").mockReturnValue(sealed);
  const list = await draw("> [!list] Mine\n> - Tasks\n> - Not done");
  await settle();
  expect(list.rows()).toHaveLength(10);
  fireEvent.click([...list.el.querySelectorAll("button")].find((b) => b.textContent === "Show all 12")!);
  await settle();
  expect(list.nav.open).toHaveBeenCalledTimes(opened);
  expect(list.rows()).toHaveLength(rows);
  list.dispose();
});
