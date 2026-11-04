// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { Store } from "../src/store.js";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workspace } from "../src/screens/workspace.js";
import { leaves } from "../src/layout.js";
import { startDrag, endDrag, TYPE } from "../src/dnd.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// jsdom has no DataTransfer; a plain event with a stand-in is enough.
function dragEvent(type) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const data = {};
  e.dataTransfer = { types: [TYPE], setData: (k, v) => { data[k] = v; }, getData: (k) => data[k] || "", effectAllowed: "" };
  e.clientX = 0;
  e.clientY = 0;
  return e;
}
const nav = { page() {}, newPage() {}, task() {}, routine() {} };
const pages = [
  { id: "p1", title: "Trip", body: "# Plan\n\nSee [[Packing]]\n\n## Days", links: ["Packing"], tags: [], updated_at: "2026-11-01T00:00:00Z" },
  { id: "p2", title: "Packing", body: "Back to [[Trip]]", links: ["Trip"], tags: [], updated_at: "2026-11-02T00:00:00Z" }
];
const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"] }];
const leaf = (...widgets) => ({ type: "leaf", widgets, active: 0 });
const kinds = (ws) => leaves(ws.layout).map((n) => (n.type === "main" ? "main" : n.widgets.map((w) => w.kind).join("+")));

async function setup(layout) {
  const server = fakeServer({ tasks, pages, preferences: layout ? { layout } : {} });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  let changes = 0;
  const ws = workspace(store, nav, { onTabChange: () => { changes++; } });
  return { store, ws, tabChanges: () => changes };
}

describe("workspace", () => {
  it("lays leaves out as nested splits and follows the open note", async () => {
    const { ws } = await setup({
      root: { type: "split", dir: "row", children: [leaf({ kind: "toc" }), { type: "split", dir: "col", children: [leaf({ kind: "counts" }), { type: "main" }, leaf({ kind: "recent" })], sizes: [1, 4, 1] }, leaf({ kind: "links" })], sizes: [1, 3, 1] }
    });
    const root = ws.el.firstElementChild;
    expect(root.dataset.dir).toBe("row");
    expect(root.style.gridTemplateColumns).toBe("minmax(0, 0.2fr) auto minmax(0, 0.6fr) auto minmax(0, 0.2fr)");
    expect([...root.children].map((c) => c.className)).toEqual(["leaf", "divider v", "split", "divider v", "leaf"]);
    expect(root.children[2].dataset.dir).toBe("col");
    expect(root.children[2].style.gridTemplateRows).toBe(`minmax(0, ${1 / 6}fr) auto minmax(0, ${4 / 6}fr) auto minmax(0, ${1 / 6}fr)`);
    expect(ws.el.querySelector(".leaf .empty").textContent).toBe("No note open.");
    expect(ws.el.classList.contains("has-toc")).toBe(true);
    ws.setRoute("page/p1");
    await wait(20);
    expect([...ws.el.querySelectorAll('[data-kind="toc"] .toc a')].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect([...ws.el.querySelectorAll('[data-kind="links"] a')].map((a) => a.textContent)).toEqual(["Packing", "Packing"]);
    expect(ws.el.querySelector('[data-kind="recent"] .recent span').textContent).toBe("Packing");
  });

  it("keeps the layout as a preference when a widget is removed or a leaf hidden", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] } });
    ws.el.querySelector('.leaf [aria-label="Hide"]').click();
    expect(ws.el.firstElementChild.style.gridTemplateColumns).toBe("minmax(0, 0.4fr) auto minmax(0, 0.3fr)");
    ws.el.querySelector('.leaf [aria-label="Remove"]').click();
    expect(ws.el.firstElementChild.className).toBe("leaf main-leaf");
    await wait(450);
    const saved = store.preferences.layout.root;
    expect(saved.children).toEqual([{ type: "leaf", widgets: [{ kind: "tags" }], active: 0, hidden: true }, { type: "main" }]);
    expect(saved.sizes[0]).toBeCloseTo(0.3 / 0.7);
    ws.el.querySelector('[aria-label="Widgets"]').click();
    ws.el.querySelector(".tray .chip-btn[title]") && [...ws.el.querySelectorAll(".tray .chip-btn")].find((c) => c.textContent === "Show Tags").click();
    expect(kinds(ws)).toEqual(["tags", "main"]);
    expect(ws.el.firstElementChild.className).toBe("split");
  });

  it("opens, switches and closes tabs, reporting each change", async () => {
    const { store, ws, tabChanges } = await setup();
    ws.setRoute("today");
    ws.openTab("tasks/list", { filter: { tag: "trip" } });
    expect(ws.activeTab).toEqual({ route: "tasks/list", filter: { tag: "trip" } });
    expect([...ws.el.querySelectorAll(".tab .label")].map((t) => t.textContent)).toEqual(["Today", "#trip"]);
    expect(tabChanges()).toBe(1);
    ws.setRoute("tasks/list");
    expect(ws.activeTab.filter).toEqual({ tag: "trip" });
    ws.el.querySelector(".tab").click();
    expect(ws.activeTab.route).toBe("today");
    expect(tabChanges()).toBe(2);
    ws.closeActive();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["tasks/list"]);
    await wait(450);
    expect(store.preferences.layout.tabs).toEqual([{ route: "tasks/list", filter: { tag: "trip" } }]);
  });

  it("saves a local tab's filter and view in the layout", async () => {
    const { store, ws } = await setup({ tabs: [{ route: "tasks/list", filter: { tag: "trip" } }], active: 0 });
    ws.setRoute("tasks/list");
    ws.setTabFilter({ tag: "trip", status: "done" });
    ws.setTabRoute("tasks/kanban");
    await wait(450);
    expect(store.preferences.layout.tabs).toEqual([{ route: "tasks/kanban", filter: { tag: "trip", status: "done" } }]);
  });

  it("opens the saved active tab when launched without a route", async () => {
    const server = fakeServer({ tasks, pages, preferences: { layout: { tabs: [{ route: "page/p1" }], active: 0 } } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    const went = [];
    const ws = workspace(store, { ...nav, go: (p) => went.push(p) }, { onTabChange() {}, restoreTab: true });
    ws.setRoute("today");
    await store.refresh();
    ws.update();
    expect(went).toEqual(["page/p1"]);
    expect(ws.layout.tabs[0].route).toBe("page/p1");
    ws.setRoute("page/p1");
    ws.setRoute("today");
    expect(ws.layout.tabs[0].route).toBe("today");
  });

  it("splits on an edge drop and stacks as a tab on a middle drop", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] }, tabs: [{ route: "today" }, { route: "page/p2" }], active: 0 });
    ws.setRoute("today");
    // The tags widget tab, dropped on the main view's right edge.
    const tab = ws.el.querySelector(".leaf .wtab");
    tab.dispatchEvent(dragEvent("dragstart"));
    const right = ws.el.querySelector(".main-leaf .zone.right");
    right.dispatchEvent(dragEvent("dragover"));
    expect(right.classList.contains("over")).toBe(true);
    right.dispatchEvent(dragEvent("drop"));
    tab.dispatchEvent(dragEvent("dragend"));
    expect(kinds(ws)).toEqual(["counts", "main", "tags"]);
    expect(ws.layout.root.sizes).toEqual([0.3, 0.35, 0.35]);

    // A page from the sidebar, dropped in the middle of the counts leaf.
    startDrag(dragEvent("dragstart"), { type: "page", page_id: "p1" });
    ws.el.querySelector('[data-kind="counts"] .zone.center').dispatchEvent(dragEvent("drop"));
    endDrag();
    expect(kinds(ws)).toEqual(["counts+note", "main", "tags"]);
    expect(ws.el.querySelector('[data-kind="note"] .wtab[aria-selected="true"] .title').textContent).toBe("Trip");

    // The Packing tab, dropped below the main view.
    ws.el.querySelectorAll(".tab")[1].dispatchEvent(dragEvent("dragstart"));
    ws.el.querySelector(".main-leaf .zone.bottom").dispatchEvent(dragEvent("drop"));
    endDrag();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today"]);
    expect(kinds(ws)).toEqual(["counts+note", "main", "note", "tags"]);
    expect(ws.layout.root.children[1].dir).toBe("col");

    // A note widget dropped in the middle of the main view opens as a tab.
    const note = [...ws.el.querySelectorAll(".wtab")].find((t) => t.textContent.startsWith("Trip"));
    note.dispatchEvent(dragEvent("dragstart"));
    ws.el.querySelector(".main-leaf .zone.center").dispatchEvent(dragEvent("drop"));
    endDrag();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today", "page/p1"]);
    expect(kinds(ws)).toEqual(["counts", "main", "note", "tags"]);
    await wait(450);
    expect(store.preferences.layout.root.children[1].children[1]).toEqual({ type: "leaf", widgets: [{ kind: "note", page_id: "p2" }], active: 0 });
  });

  it("docks a widget to a screen edge with Shift+arrows", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    document.body.append(ws.el);
    ws.el.querySelector(".wtab").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true }));
    expect(kinds(ws)).toEqual(["counts", "main", "tags"]);
    expect(ws.layout.root.dir).toBe("col");
    expect(document.activeElement.textContent).toBe("Tags×");
    ws.el.remove();
  });

  it("adds a widget from the tray with a click", async () => {
    const { ws } = await setup();
    ws.setRoute("today");
    ws.el.querySelector('[aria-label="Widgets"]').click();
    [...ws.el.querySelectorAll(".tray .chip-btn")].find((c) => c.textContent === "Recent pages").click();
    await wait(10);
    expect(kinds(ws)).toEqual(["main", "recent"]);
  });

  it("opens the saved active tab when the layout is already synced", async () => {
    const server = fakeServer({ tasks, pages, preferences: { layout: { tabs: [{ route: "page/p1" }], active: 0 } } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const went = [];
    const ws = workspace(store, { ...nav, go: (p) => went.push(p) }, { onTabChange() {}, restoreTab: true });
    ws.setRoute("today");
    expect(went).toEqual(["page/p1"]);
    expect(ws.layout.tabs[0].route).toBe("page/p1");
  });
});
