// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { Store } from "../src/store.js";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workspace } from "../src/screens/workspace.js";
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

async function setup(layout) {
  const server = fakeServer({ tasks, pages, preferences: layout ? { layout } : {} });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  let changes = 0;
  const ws = workspace(store, nav, { onTabChange: () => { changes++; } });
  return { store, ws, tabChanges: () => changes };
}

describe("workspace", () => {
  it("docks widgets on each side and follows the open note", async () => {
    const { ws } = await setup({
      panes: { left: { widgets: [{ kind: "toc" }] }, right: { widgets: [{ kind: "links" }] }, top: { widgets: [{ kind: "counts" }] }, bottom: { widgets: [{ kind: "recent" }] } }
    });
    expect([...ws.el.querySelectorAll(".pane:not([hidden])")].map((p) => p.className)).toEqual(["pane left", "pane top", "pane bottom", "pane right"]);
    expect(ws.el.style.gridTemplateColumns).toBe("260px auto minmax(0, 1fr) auto 260px");
    expect(ws.el.querySelector(".pane.left .empty").textContent).toBe("No note open.");
    ws.setRoute("page/p1");
    await wait(20);
    expect([...ws.el.querySelectorAll(".pane.left .toc a")].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect([...ws.el.querySelectorAll(".pane.right a")].map((a) => a.textContent)).toEqual(["Packing", "Packing"]);
    expect(ws.el.querySelector(".pane.bottom .recent span").textContent).toBe("Packing");
  });

  it("keeps the layout as a preference when a widget moves or a pane resizes", async () => {
    const { store, ws } = await setup({ panes: { left: { widgets: [{ kind: "tags" }], size: 300 } } });
    expect(ws.el.style.gridTemplateColumns).toBe("300px auto minmax(0, 1fr)");
    ws.el.querySelector(".widget [aria-label=Remove]").click();
    expect(ws.el.querySelector(".pane.left").hidden).toBe(true);
    expect(ws.el.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    await wait(450);
    expect(store.preferences.layout.panes.left.widgets).toEqual([]);
    expect(store.preferences.layout.panes.left.size).toBe(300);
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

  it("moves a widget by drag, docks a dragged page, and turns a tab into a widget", async () => {
    const { store, ws } = await setup({ panes: { left: { widgets: [{ kind: "tags" }, { kind: "counts" }] } }, tabs: [{ route: "today" }, { route: "page/p2" }], active: 0 });
    ws.setRoute("today");
    const header = ws.el.querySelector(".pane.left .widget header");
    header.dispatchEvent(dragEvent("dragstart"));
    const right = ws.el.querySelector(".drop-edges .zone.right");
    right.dispatchEvent(dragEvent("dragover"));
    expect(right.classList.contains("over")).toBe(true);
    right.dispatchEvent(dragEvent("drop"));
    header.dispatchEvent(dragEvent("dragend"));
    expect(ws.layout.panes.left.widgets.map((w) => w.kind)).toEqual(["counts"]);
    expect(ws.layout.panes.right.widgets.map((w) => w.kind)).toEqual(["tags"]);

    startDrag(dragEvent("dragstart"), { type: "page", page_id: "p1" });
    ws.el.querySelector(".pane.left").dispatchEvent(dragEvent("drop"));
    endDrag();
    expect(ws.layout.panes.left.widgets).toEqual([{ kind: "counts" }, { kind: "note", page_id: "p1" }]);

    ws.el.querySelectorAll(".tab")[1].dispatchEvent(dragEvent("dragstart"));
    ws.el.querySelector(".drop-edges .zone.bottom").dispatchEvent(dragEvent("drop"));
    endDrag();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today"]);
    expect(ws.layout.panes.bottom.widgets).toEqual([{ kind: "note", page_id: "p2" }]);
    await wait(450);
    expect(store.preferences.layout.panes.bottom.widgets).toEqual([{ kind: "note", page_id: "p2" }]);
  });

  it("moves a widget with Shift+arrows along its pane and across sides", async () => {
    const { ws } = await setup({ panes: { left: { widgets: [{ kind: "tags" }, { kind: "counts" }] } } });
    ws.setRoute("today");
    document.body.append(ws.el);
    const key = (header, k, shift = true) => header.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true }));
    key(ws.el.querySelector(".pane.left .widget header"), "ArrowDown");
    expect(ws.layout.panes.left.widgets.map((w) => w.kind)).toEqual(["counts", "tags"]);
    key(ws.el.querySelectorAll(".pane.left .widget header")[1], "ArrowRight");
    expect(ws.layout.panes.left.widgets.map((w) => w.kind)).toEqual(["counts"]);
    expect(ws.layout.panes.right.widgets.map((w) => w.kind)).toEqual(["tags"]);
    expect(document.activeElement).toBe(ws.el.querySelector(".pane.right .widget header"));
    ws.el.remove();
  });

  it("adds a widget from the tray with a click", async () => {
    const { ws } = await setup();
    ws.setRoute("today");
    ws.el.querySelector('[aria-label="Widgets"]').click();
    const chip = [...ws.el.querySelectorAll(".tray .chip-btn")].find((c) => c.textContent === "Recent pages");
    chip.click();
    await wait(10);
    expect(ws.layout.panes.right.widgets).toEqual([{ kind: "recent" }]);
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
