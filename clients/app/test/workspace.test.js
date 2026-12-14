// @vitest-environment jsdom
import { beforeAll, describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workspace } from "../src/screens/workspace";
import { leaves } from "../src/layout";
import { begin } from "../src/dnd";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// jsdom has no layout, so the pointer is "over" whatever element the move
// is dispatched on, at the given place in a 100 by 100 box.
const pointer = (type, x, y) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
function box(el) {
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 });
  return el;
}
// Drags `from` (an element, or a payload started by hand) and drops it on `to`.
function drag(from, to, x = 50, y = 50) {
  if (from instanceof Element) {
    from.dispatchEvent(pointer("pointerdown", 0, 0));
    window.dispatchEvent(pointer("pointermove", 20, 20));
  } else {
    begin(from);
  }
  box(to).dispatchEvent(pointer("pointermove", x, y));
  window.dispatchEvent(pointer("pointerup", x, y));
}
const nav = { page() {}, newPage() {}, task() {}, routine() {} };
const pages = [
  { id: "p1", title: "Trip", body: "# Plan\n\nSee [[Packing]]\n\n## Days", links: ["Packing"], tags: [], updated_at: "2026-11-01T00:00:00Z" },
  { id: "p2", title: "Packing", body: "Back to [[Trip]]", links: ["Trip"], tags: [], updated_at: "2026-11-02T00:00:00Z" }
];
const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"] }];
const projects = [{ id: "pr1", name: "Garden", color: "green", keyword: null, archived_at: null, position: 0 }];
const routines = [{ id: "r1", name: "Morning", steps: [] }];
const leaf = (...widgets) => ({ type: "leaf", widgets, active: 0 });
const kinds = (ws) => leaves(ws.layout).map((n) => (n.type === "main" ? "main" : n.widgets.map((w) => w.kind).join("+")));

async function setup(layout) {
  const server = fakeServer({ tasks, pages, projects, routines, preferences: layout ? { layout } : {} });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  let changes = 0;
  const ws = workspace(store, nav, { onTabChange: () => { changes++; } });
  // Pointer events reach the window only from an attached tree.
  document.body.replaceChildren(ws.el);
  return { server, store, ws, tabChanges: () => changes };
}

describe("workspace", () => {
  // Routine tabs import their screen lazily. A cold import can finish after
  // the file's jsdom is torn down, where Solid's module setup needs `window`.
  beforeAll(() => import("../src/screens/routines"));

  it("lays leaves out as nested splits and follows the open note", async () => {
    const { ws } = await setup({
      root: { type: "split", dir: "row", children: [leaf({ kind: "toc" }), { type: "split", dir: "col", children: [leaf({ kind: "counts" }), { type: "main" }, leaf({ kind: "recent" })], sizes: [1, 4, 1] }, leaf({ kind: "links" })], sizes: [1, 3, 1] }
    });
    const root = ws.el.firstElementChild;
    expect(root.dataset.dir).toBe("row");
    expect(root.style.gridTemplateColumns).toBe("minmax(0, 0.2fr) auto minmax(0, 0.6fr) auto minmax(0, 0.2fr)");
    expect([...root.children].map((c) => c.className)).toEqual(["leaf", "divider v", "split", "divider v", "leaf"]);
    expect(root.children[2].dataset.dir).toBe("col");
    expect(root.children[2].style.gridTemplateRows).toBe(`minmax(0, 0.1667fr) auto minmax(0, 0.6667fr) auto minmax(0, 0.1667fr)`);
    expect(ws.el.querySelector(".leaf .empty").textContent).toBe("No note open");
    expect(ws.el.classList.contains("has-toc")).toBe(true);
    ws.setRoute("page/p1");
    await wait(20);
    expect([...ws.el.querySelectorAll('[data-kind="toc"] .toc a')].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect([...ws.el.querySelectorAll('[data-kind="links"] a')].map((a) => a.textContent)).toEqual(["Packing", "Packing"]);
    expect(ws.el.querySelector('[data-kind="recent"] .recent span').textContent).toBe("Packing");
  });

  it("keeps the same tiled panes with widgets inside the main panel", async () => {
    const saved = { root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] } };
    const { server, store, ws } = await setup(saved);
    ws.setRoute("today");
    const before = JSON.parse(JSON.stringify(store.preferences.layout));
    const place = async (value) => { await store.updatePreferences({ widget_placement: value }); ws.update(); };

    await place("inside");
    expect(ws.el.classList.contains("inside")).toBe(true);
    expect(kinds(ws)).toEqual(["tags+counts", "main", "links"]);
    expect(ws.el.querySelectorAll(".divider")).toHaveLength(2);

    await place("panes");
    expect(ws.el.classList.contains("inside")).toBe(false);
    expect(kinds(ws)).toEqual(["tags+counts", "main", "links"]);
    await wait(450);
    expect(store.preferences.layout).toEqual(before);
    expect(server.state.requests.some((r) => r.method === "PATCH" && r.body.preferences.layout)).toBe(false);
  });

  it("keeps a divider drag when an earlier save lands mid-drag", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }], sizes: [0.3, 0.7] } });
    const split = ws.el.firstElementChild;
    Object.defineProperty(split, "clientWidth", { value: 1000 });
    const divider = split.querySelector(".divider");
    divider.setPointerCapture = () => {};
    ws.setTabFilter({ tag: "trip" });
    divider.dispatchEvent(pointer("pointerdown", 300, 0));
    await wait(450);
    ws.update();
    divider.dispatchEvent(pointer("pointermove", 500, 0));
    await wait(50);
    ws.update();
    divider.dispatchEvent(pointer("pointerup", 500, 0));
    await wait(450);
    expect(ws.el.firstElementChild.style.gridTemplateColumns).toBe("minmax(0, 0.5fr) auto minmax(0, 0.5fr)");
    expect(store.preferences.layout.root.sizes[0]).toBeCloseTo(0.5);
  });

  it("switches a widget tab, replacing its widget, without remounting the other panes", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] } });
    const links = ws.el.querySelector('[data-kind="links"]');
    ws.el.querySelectorAll(".leaf.many .wtab")[1].click();
    expect(ws.el.querySelector('.leaf[data-kind="counts"]')).not.toBeNull();
    expect([...ws.el.querySelectorAll(".leaf.many .leaf-body > .widget-body")].map((body) => body.querySelector(".counts") !== null)).toEqual([true]);
    await wait(450);
    ws.update();
    expect(links.isConnected).toBe(true);
    expect(store.preferences.layout.root.children[0].active).toBe(1);
  });

  it("keeps the layout as a preference when a widget is removed", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] } });
    expect(ws.el.firstElementChild.style.gridTemplateColumns).toBe(`minmax(0, 0.3fr) auto minmax(0, 0.4fr) auto minmax(0, 0.3fr)`);
    ws.el.querySelector('[data-kind="links"] button[aria-label^="Remove "]').click();
    expect(ws.el.firstElementChild.style.gridTemplateColumns).toBe(`minmax(0, 0.4286fr) auto minmax(0, 0.5714fr)`);
    await wait(450);
    const saved = store.preferences.layout.root;
    expect(saved.children).toEqual([{ type: "leaf", widgets: [{ kind: "tags" }], active: 0 }, { type: "main" }]);
    expect(saved.sizes[0]).toBeCloseTo(0.3 / 0.7);
    ws.el.querySelector('[data-kind="tags"] button[aria-label^="Remove "]').click();
    expect(ws.el.firstElementChild.className).toBe("leaf main-leaf");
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

  it("opens the other workspace's saved active tab after a switch and saves nothing into it", async () => {
    const first = fakeServer({ tasks, pages, preferences: { layout: { tabs: [{ route: "page/p1" }], active: 0 } } });
    const second = fakeServer({ accountId: "a2", preferences: { layout: { tabs: [{ route: "routines" }], active: 0 } } });
    const fetch = (url, init) => (init?.headers?.["X-Aquamarine-Account"] === "a2" ? second : first).fetch(url, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    const went = [];
    const ws = workspace(store, { ...nav, go: (p) => went.push(p) }, { onTabChange() {}, restoreTab: true });
    await store.refresh();
    ws.update();
    ws.setRoute("page/p1");
    ws.setRoute("page/p2");

    store.switchWorkspace("a2");
    ws.update();
    // The old page stays on screen until the workspace loads.
    ws.setRoute("page/p2");
    // The switch starts loading the new workspace itself.
    await wait(50);
    ws.update();
    expect(went).toEqual(["routines"]);
    expect(ws.layout.tabs).toEqual([{ route: "routines" }]);
    await wait(450);
    const saved = second.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH").map((r) => r.body.preferences.layout.tabs);
    expect(saved.flat().map((t) => t.route)).not.toContain("page/p2");
    store.stop();
  });

  it("keeps a drag with the finger that started it when a second finger moves and lifts", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] }, tabs: [{ route: "today" }], active: 0 });
    ws.setRoute("today");
    const finger = (id) => (type, x, y) => Object.assign(pointer(type, x, y), { pointerId: id });
    const first = finger(1), second = finger(2);
    const body = box(ws.el.querySelector(".main-leaf .leaf-body"));
    ws.el.querySelector(".leaf .wtab").dispatchEvent(first("pointerdown", 0, 0));
    window.dispatchEvent(first("pointermove", 20, 20));
    body.dispatchEvent(first("pointermove", 95, 50));
    const ghost = document.querySelector(".drag-ghost").style.transform;

    window.dispatchEvent(second("pointermove", 5, 5));
    expect(document.querySelector(".drag-ghost").style.transform).toBe(ghost);
    window.dispatchEvent(second("pointerup", 5, 5));
    expect(document.documentElement.classList.contains("layout-drag")).toBe(true);
    expect(kinds(ws)).toEqual(["tags+counts", "main"]);

    window.dispatchEvent(first("pointerup", 95, 50));
    expect(kinds(ws)).toEqual(["counts", "main", "tags"]);
  });

  it("splits on a body drop and stacks as a tab on a header drop", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] }, tabs: [{ route: "today" }, { route: "page/p2" }], active: 0 });
    ws.setRoute("today");
    // The tags widget tab, dragged to the main view's right edge: the
    // preview covers the right half, the drop docks it there.
    const tab = ws.el.querySelector(".leaf .wtab");
    const body = box(ws.el.querySelector(".main-leaf .leaf-body"));
    tab.dispatchEvent(pointer("pointerdown", 0, 0));
    window.dispatchEvent(pointer("pointermove", 20, 20));
    expect(document.documentElement.classList.contains("layout-drag")).toBe(true);
    expect(tab.classList.contains("drag-source")).toBe(true);
    body.dispatchEvent(pointer("pointermove", 95, 50));
    expect(body.querySelector(".drop-overlay").className).toBe("drop-overlay right");
    window.dispatchEvent(pointer("pointerup", 95, 50));
    expect(document.documentElement.classList.contains("layout-drag")).toBe(false);
    expect(document.querySelector(".drag-ghost")).toBeNull();
    expect(kinds(ws)).toEqual(["counts", "main", "tags"]);
    expect(ws.layout.root.sizes.map((s) => Math.round(s * 100))).toEqual([30, 35, 35]);

    // A page from the sidebar, dropped on the counts leaf's header.
    drag({ type: "page", page_id: "p1" }, ws.el.querySelector('[data-kind="counts"] .leaf-head'));
    expect(kinds(ws)).toEqual(["counts+note", "main", "tags"]);
    expect(ws.el.querySelector('[data-kind="note"] .wtab[aria-selected="true"] .title').textContent).toBe("Trip");

    // The Packing tab, dropped below the main view.
    drag(ws.el.querySelectorAll(".tab")[1], ws.el.querySelector(".main-leaf .leaf-body"), 50, 95);
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today"]);
    expect(kinds(ws)).toEqual(["counts+note", "main", "note", "tags"]);
    expect(ws.layout.root.children[1].dir).toBe("col");

    // A note widget dropped on the main view's header opens as a tab.
    const note = [...ws.el.querySelectorAll(".wtab")].find((t) => t.textContent.startsWith("Trip"));
    drag(note, ws.el.querySelector(".main-leaf .tabs"));
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today", "page/p1"]);
    expect(kinds(ws)).toEqual(["counts", "main", "note", "tags"]);
    await wait(450);
    expect(store.preferences.layout.root.children[1].children[1]).toEqual({ type: "leaf", widgets: [{ kind: "note", page_id: "p2" }], active: 0 });
  });

  it("refuses drops that change nothing and reorders within a leaf's tab row", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    // Dropped on its own leaf's left edge, the tags widget becomes a leaf of its own.
    drag(ws.el.querySelector(".wtab"), ws.el.querySelector('[data-kind="tags"] .leaf-body'), 5, 50);
    expect(kinds(ws)).toEqual(["tags", "counts", "main"]);
    // Alone in its leaf, over that leaf's body, it shows no preview.
    const tags = ws.el.querySelector('[data-kind="tags"] .wtab');
    const body = ws.el.querySelector('[data-kind="tags"] .leaf-body');
    tags.dispatchEvent(pointer("pointerdown", 0, 0));
    window.dispatchEvent(pointer("pointermove", 20, 20));
    box(body).dispatchEvent(pointer("pointermove", 90, 50));
    expect(body.querySelector(".drop-overlay").hidden).toBe(true);
    window.dispatchEvent(pointer("pointerup", 90, 50));
    expect(kinds(ws)).toEqual(["tags", "counts", "main"]);
    // Escape cancels a drag.
    const first = ws.el.querySelector(".wtab");
    first.dispatchEvent(pointer("pointerdown", 0, 0));
    window.dispatchEvent(pointer("pointermove", 20, 20));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.documentElement.classList.contains("layout-drag")).toBe(false);
    window.dispatchEvent(pointer("pointerup", 20, 20));
    expect(kinds(ws)).toEqual(["tags", "counts", "main"]);
  });

  it("tiles or stacks a sidebar entry as a screen widget and opens it as a tab", async () => {
    const { ws, tabChanges } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    // Notes, dropped on the counts pane's header, stacks as a tab there.
    drag({ type: "route", route: "pages" }, ws.el.querySelector('[data-kind="counts"] .leaf-head'));
    expect(kinds(ws)).toEqual(["counts+screen", "main"]);
    expect(ws.layout.root.children[0].widgets[1]).toEqual({ kind: "screen", route: "pages" });
    expect(ws.el.querySelector('[data-kind="screen"] .wtab[aria-selected="true"] .title').textContent).toBe("Notes");
    expect(ws.el.querySelector('[data-kind="screen"] .widget-body.screen h1').textContent).toBe("Notes");
    // Routines, dropped on the main view's right edge, tiles beside it.
    drag({ type: "route", route: "routines" }, ws.el.querySelector(".main-leaf .leaf-body"), 95, 50);
    expect(kinds(ws)).toEqual(["counts+screen", "main", "screen"]);
    // The pages widget tab, dropped on the main view's header, becomes a tab there.
    drag(ws.el.querySelector('[data-kind="screen"] .wtab[aria-selected="true"]'), ws.el.querySelector(".main-leaf .tabs"));
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today", "pages"]);
    expect(kinds(ws)).toEqual(["counts", "main", "screen"]);
    // Search, dropped on the empty part of the header past the tabs, opens a tab.
    drag({ type: "route", route: "search" }, ws.el.querySelector(".main-leaf .tabs .spacer"));
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today", "pages", "search"]);
    expect(ws.layout.active).toBe(2);
    expect(tabChanges()).toBe(2);
  });

  it("names a new note's tab after its title once the server has the note, and as the title changes", async () => {
    const { store, ws } = await setup();
    const made = store.createPage("Release plan", "");
    ws.setTabRoute(`page/${made.id}`);
    await store.flush();
    expect(store.pages.has(made.id)).toBe(false);
    await wait(0);
    expect(ws.el.querySelector(".tab .label").textContent).toBe("Release plan");
    await store.updatePage(store.serverId(made.id), { title: "Release plan v2" });
    await wait(0);
    expect(ws.el.querySelector(".tab .label").textContent).toBe("Release plan v2");
  });

  it("opens projects and filtered lists as task lists and routines as routine widgets", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    // A project on the tab strip opens its task list, named after it.
    drag({ type: "project", project_id: "pr1" }, ws.el.querySelector(".tab-list"));
    expect(ws.layout.tabs[1]).toEqual({ route: "tasks/list", filter: { project_id: "pr1" } });
    expect(ws.el.querySelectorAll(".tab .label")[1].textContent).toBe("Garden");
    // A tag from the tags widget, stacked in a pane, keeps its filter.
    drag({ type: "route", route: "tasks/list", filter: { tag: "trip" } }, ws.el.querySelector('[data-kind="counts"] .leaf-head'));
    expect(ws.layout.root.children[0].widgets[1]).toEqual({ kind: "tasks", view: "list", filter: { tag: "trip" } });
    expect(ws.el.querySelector('.wtab[aria-selected="true"] .title').textContent).toBe("#trip");
    // A routine just right of the main view's middle docks on the right.
    drag({ type: "routine", routine_id: "r1" }, ws.el.querySelector(".main-leaf .leaf-body"), 55, 50);
    expect(kinds(ws)).toEqual(["counts+tasks", "main", "routine"]);
    expect(ws.layout.root.children[2].widgets[0]).toEqual({ kind: "routine", routine_id: "r1" });
    // A page, which has a tab form, also tiles there rather than opening a tab.
    drag({ type: "page", page_id: "p1" }, ws.el.querySelector(".main-leaf .leaf-body"), 55, 50);
    expect(ws.layout.tabs).toHaveLength(2);
    expect(kinds(ws)).toEqual(["counts+tasks", "main", "note", "routine"]);
  });

  it("docks a widget to a screen edge with Shift+arrows", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    ws.el.querySelector(".wtab").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true }));
    expect(kinds(ws)).toEqual(["counts", "main", "tags"]);
    expect(ws.layout.root.dir).toBe("col");
    expect(document.activeElement.textContent).toBe("Tags");
  });

  it("adds a widget from the tray with a click", async () => {
    const { ws } = await setup();
    ws.setRoute("today");
    ws.el.querySelector('[aria-label="Widgets"]').click();
    [...ws.el.querySelectorAll(".tray .widget-tile")].find((c) => c.textContent === "Recent notes").click();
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

  it("draws an extension's widget once the extension starts after the pane", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "ext:probe:w" })], sizes: [3, 1] } });
    const pane = () => ws.el.querySelector('[data-kind="ext:probe:w"]');
    expect(pane().textContent).toContain("Unknown widget");

    const files = {
      "index.json": [{ id: "probe", name: "Probe", url: "probe/" }],
      "manifest.json": { id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", scopes: [], main: "main.js" },
      "main.js": 'aquamarine.widgets.register({ kind: "w", name: "W", render: () => "drawn" });'
    };
    const fetch = (url) => {
      const body = files[url.split("/").pop()];
      return Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body)));
    };
    const host = new ExtensionHost(store, { fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index())[0]);
    await host.enable("probe");
    await wait(20);
    expect(pane().textContent).not.toContain("Unknown widget");
    expect(pane().querySelector(".ext-frame-host")).not.toBeNull();
  });
});
