// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { viewsScreen } from "../src/screens/views";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nav = { task() {}, newTask() {}, capture() {}, replace() {} } as unknown as Nav;
const tasks = [
  { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: ["home"] },
  { id: "t2", title: "Write report", status: "inbox", position: 2, tags: ["work"] }
];

async function setup() {
  const server = fakeServer({ tasks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

const titles = (el: HTMLElement) => [...el.querySelectorAll(".vcard .vtitle")].map((n) => n.textContent);
// The filter bar is behind the Filter button until a filter is set. Solid
// delegates clicks through the document, so the screen is attached first.
const pickTag = (el: HTMLElement, tag: string) => {
  document.body.append(el);
  el.querySelector<HTMLButtonElement>('button[title="Filters"]')!.click();
  const select = el.querySelector<HTMLSelectElement>('select[aria-label="Tag"]')!;
  select.value = tag;
  select.dispatchEvent(new Event("change"));
};

describe("views screen filters", () => {
  it("saves the global filter as a preference and applies it to the main tab", async () => {
    const { store } = await setup();
    const main = viewsScreen(store, nav, "list");
    expect(titles(main.el)).toEqual(["Buy milk", "Write report"]);
    pickTag(main.el, "home");
    expect(titles(main.el)).toEqual(["Buy milk"]);
    await wait(450);
    expect((store.preferences.task_filter as { tag: string }).tag).toBe("home");
    expect(viewsScreen(store, nav, "list").filter.tag).toBe("home");
  });

  it("says when the filters match nothing and clears them from there", async () => {
    const { store } = await setup();
    const pane = viewsScreen(store, nav, "list", { scope: "local", filter: { text: "no such task" } });
    document.body.append(pane.el);
    expect(titles(pane.el)).toEqual([]);
    const notice = pane.el.querySelector(".no-match")!;
    expect(notice.textContent).toContain("No tasks match the filters.");
    notice.querySelector("button")!.click();
    expect(titles(pane.el)).toEqual(["Buy milk", "Write report"]);
    expect(pane.el.querySelector(".no-match")).toBeNull();
  });

  it("keeps a local filter to its own screen", async () => {
    const { store } = await setup();
    const main = viewsScreen(store, nav, "list");
    const pane = viewsScreen(store, nav, "list", { scope: "local" });
    pickTag(pane.el, "work");
    expect(titles(pane.el)).toEqual(["Write report"]);
    expect(titles(main.el)).toEqual(["Buy milk", "Write report"]);
    await wait(450);
    expect(store.preferences.task_filter).toBeUndefined();
    expect(pane.filter.tag).toBe("work");
  });
});
