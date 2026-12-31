// @vitest-environment jsdom
import { beforeAll, describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workspace } from "../src/screens/workspace";
import { leaves } from "../src/layout";
import { begin } from "../src/dnd";
import { undoLast } from "../src/notify";
import { ExtensionHost } from "../src/extensions/host";
import { ARRIVING_MS } from "../src/extensions/hosts";
import { inlineSandbox } from "../src/extensions/sandbox";
import { preload } from "./preload";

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
// A pane's `--x`, `--y`, `--w` and `--h` as "percent gaps", gaps left out when 0.
const rect = (el) => ["--x", "--y", "--w", "--h"].map((k) => {
  const [, pct, gaps] = el.style.getPropertyValue(k).match(/^calc\((-?[\d.]+)% \+ (-?[\d.]+) \* var\(--split-gap\)\)$/);
  return Number(gaps) ? `${pct} ${gaps}` : pct;
});
const kinds = (ws) =>leaves(ws.layout).map((n) => (n.type === "main" ? "main" : n.widgets.map((w) => w.kind).join("+")));

async function setup(layout) {
  const server = fakeServer({ tasks, pages, projects, routines, preferences: layout ? { layout } : {} });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  let changes = 0;
  const ws = workspace(store, nav, { onTabChange: () => { changes++; } });
  // Pointer events reach the window only from an attached tree.
  document.body.replaceChildren(ws.widgetPicker, ws.el);
  // The keys and drags of panes load after the first draw.
  await wait(0);
  return { server, store, ws, tabChanges: () => changes };
}
const tiles = (ws) => {
  ws.widgetPicker.querySelector('[aria-label="Widgets"]').click();
  return [...ws.widgetPicker.querySelectorAll(".tray .widget-tile")];
};

describe("workspace", () => {
  // Screens and extension widgets load with a dynamic import. A cold import can finish after
  // the file's jsdom is torn down, where Solid's module setup needs `window`.
  beforeAll(() => preload("pane_moves", "screens/routines", "screens/today", "screens/views", "screens/calendar", "screens/pages", "screens/pane_widgets", "screens/link_graph_widget", "screens/settings/extensions", "extensions/widget"));

  it("lays leaves out as nested splits and follows the open note", async () => {
    const { ws } = await setup({
      root: { type: "split", dir: "row", children: [leaf({ kind: "toc" }), { type: "split", dir: "col", children: [leaf({ kind: "counts" }), { type: "main" }, leaf({ kind: "recent" })], sizes: [1, 4, 1] }, leaf({ kind: "links" })], sizes: [1, 3, 1] }
    });
    // Each pane's left, top, width and height: a share of the workspace,
    // less the 1px (or themed) gaps between panes.
    expect(rect(ws.el.querySelector('[data-kind="toc"]'))).toEqual(["0", "0", "20 -0.4", "100"]);
    expect(rect(ws.el.querySelector('[data-kind="counts"]'))).toEqual(["20 0.6", "0", "60 -1.2", "16.6667 -0.3333"]);
    expect(rect(ws.el.querySelector(".main-leaf"))).toEqual(["20 0.6", "16.6667 0.6667", "60 -1.2", "66.6667 -1.3333"]);
    expect(rect(ws.el.querySelector('[data-kind="links"]'))).toEqual(["80 0.4", "0", "20 -0.4", "100"]);
    expect([...ws.el.querySelectorAll(".divider")].map((d) => d.className)).toEqual(["divider v", "divider h", "divider h", "divider v"]);
    await vi.waitFor(() => expect(ws.el.querySelector(".leaf .empty")?.textContent).toBe("No note open"));
    expect(ws.el.classList.contains("has-toc")).toBe(true);
    ws.setRoute("page/p1");
    await wait(20);
    expect([...ws.el.querySelectorAll('[data-kind="toc"] .toc a')].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect([...ws.el.querySelectorAll('[data-kind="links"] a')].map((a) => a.textContent)).toEqual(["Packing", "Packing"]);
    expect(ws.el.querySelector('[data-kind="recent"] .recent span').textContent).toBe("Packing");
  });

  it("keeps a divider drag when an earlier save lands mid-drag", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }], sizes: [0.3, 0.7] } });
    const tiles = ws.el.firstElementChild;
    Object.defineProperty(tiles, "clientWidth", { value: 1000 });
    const divider = tiles.querySelector(".divider");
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
    expect(rect(ws.el.querySelector('[data-kind="tags"]'))[2]).toBe("50 -0.5");
    expect(rect(ws.el.querySelector(".main-leaf"))[0]).toBe("50 0.5");
    expect(divider.getAttribute("aria-valuenow")).toBe("50");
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

  it("keeps untouched panes and their widgets on screen while drops re-tile the workspace", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] }, tabs: [{ route: "today" }, { route: "page/p2" }], active: 0 });
    ws.setRoute("today");
    const pane = (kind) => ws.el.querySelector(`.leaf[data-kind="${kind}"]`);
    const body = (kind) => pane(kind).querySelector(".leaf-body > .widget-body");
    const mainLeaf = ws.el.querySelector(".main-leaf");
    ws.main.scrollTop = 40;
    // A pane that is rebuilt leaves the document for a frame and loses its
    // scroll position, its editor state and an extension frame's page.
    const removed = new Set();
    const observer = new MutationObserver((records) => records.forEach((r) => r.removedNodes.forEach((n) => removed.add(n))));
    observer.observe(ws.el, { childList: true, subtree: true });
    const kept = async (...nodes) => {
      await wait(0);
      for (const node of nodes) {
        expect(node.isConnected).toBe(true);
        expect([...removed].some((n) => n === node || n.contains(node))).toBe(false);
      }
      expect(ws.el.querySelector(".main-leaf")).toBe(mainLeaf);
      expect(ws.main.scrollTop).toBe(40);
      // The save goes to the server and comes back through a store update.
      await wait(450);
      ws.update();
      await wait(0);
      for (const node of nodes) expect([...removed].some((n) => n === node || n.contains(node))).toBe(false);
    };
    const tags = pane("tags"), tagsBody = body("tags"), links = pane("links"), linksBody = body("links");

    // The Packing tab, dropped below the main view, wraps it in a new split.
    drag(ws.el.querySelectorAll(".tab")[1], ws.el.querySelector(".main-leaf .leaf-body"), 50, 95);
    expect(kinds(ws)).toEqual(["tags+counts", "main", "note", "links"]);
    await kept(mainLeaf, ws.main, tags, tagsBody, links, linksBody);

    // That note, moved to the links pane's right edge, collapses the split
    // around the main view and wraps the links pane in one.
    drag(pane("note").querySelector(".wtab"), links.querySelector(".leaf-body"), 95, 50);
    expect(kinds(ws)).toEqual(["tags+counts", "main", "links", "note"]);
    await kept(mainLeaf, ws.main, tags, tagsBody, links, linksBody);

    // Tags, reordered to the end of its own tab row, stays the shown widget.
    drag(tags.querySelector(".wtab"), tags.querySelector(".leaf-head"));
    expect(kinds(ws)).toEqual(["counts+tags", "main", "links", "note"]);
    expect(tags.querySelector('.wtab[aria-selected="true"] .title').textContent).toBe("Tags");
    await kept(mainLeaf, ws.main, tags, tagsBody, links, linksBody);

    // Counts, now first in that row, drags as itself.
    drag(tags.querySelector(".wtab"), tags.querySelector(".leaf-body"), 50, 95);
    expect(kinds(ws)).toEqual(["tags", "counts", "main", "links", "note"]);
    await kept(mainLeaf, ws.main, tags, tagsBody, links, linksBody);
    observer.disconnect();
  });

  it("keeps keyboard and reading order on the panes' places on screen after drops", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] } });
    ws.setRoute("today");
    const order = () => [...ws.el.querySelectorAll(".panes > .leaf")].map((l) => l.getAttribute("aria-label"));
    // A note dropped on the main view's left edge sits between tags and main.
    drag({ type: "page", page_id: "p1" }, ws.el.querySelector(".main-leaf .leaf-body"), 5, 50);
    expect(kinds(ws)).toEqual(["tags", "note", "main", "links"]);
    // Without moveBefore the new pane is drawn last, and the keys follow the screen.
    expect(order()).toEqual(["Tags", "Today", "Links", "Trip"]);
    ws.el.querySelector('[data-kind="tags"] .wtab').dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(document.activeElement.textContent).toBe("Trip");
    ws.shortcut(new KeyboardEvent("keydown", { key: "F6" }));
    expect(document.activeElement.closest(".leaf")).toBe(ws.el.querySelector(".main-leaf"));

    HTMLElement.prototype.moveBefore = function (node, ref) { this.insertBefore(node, ref); };
    try {
      ws.main.scrollTop = 600;
      drag({ type: "page", page_id: "p2" }, ws.el.querySelector(".main-leaf .leaf-body"), 50, 95);
      await wait(0);
      expect(kinds(ws)).toEqual(["tags", "note", "main", "note", "links"]);
      expect(order()).toEqual(["Tags", "Trip", "Today", "Links", "Packing"]);
      expect(ws.main.scrollTop).toBe(600);
    } finally {
      delete HTMLElement.prototype.moveBefore;
    }
  });

  it("draws the saved layout again after its panes were put in screen order", async () => {
    // Drawn as main, tags, links, calendar; the calendar starts higher up than links.
    const layout = (size) => ({ root: { type: "split", dir: "row", sizes: [size, 1 - size], children: [{ type: "main" },
      { type: "split", dir: "row", sizes: [0.5, 0.5], children: [{ type: "split", dir: "col", sizes: [0.5, 0.5], children: [leaf({ kind: "tags" }), leaf({ kind: "links" })] }, leaf({ kind: "calendar" })] }] } });
    HTMLElement.prototype.moveBefore = function (node, ref) { this.insertBefore(node, ref); };
    try {
      const { store, ws } = await setup(layout(0.3));
      ws.update();
      const panes = () => [...ws.el.querySelectorAll(".panes > .leaf")];
      const order = () => panes().map((l) => l.dataset.kind ?? "main");
      expect(order()).toEqual(["main", "tags", "calendar", "links"]);
      const old = panes();
      await store.updatePreferences({ layout: layout(0.4) });
      ws.update();
      expect(order()).toEqual(["main", "tags", "calendar", "links"]);
      expect(panes().filter((l) => old.includes(l))).toEqual([ws.main.closest(".leaf")]);
    } finally {
      delete HTMLElement.prototype.moveBefore;
    }
  });

  it("keeps the layout as a preference when a pane is closed", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }, leaf({ kind: "links" })], sizes: [0.3, 0.4, 0.3] } });
    expect(rect(ws.el.querySelector('[data-kind="tags"]'))[2]).toBe("30 -0.6");
    ws.el.querySelector('[data-kind="links"] button[aria-label="Close pane"]').click();
    expect(rect(ws.el.querySelector('[data-kind="tags"]'))[2]).toBe("42.8571 -0.4286");
    expect(ws.el.querySelectorAll(".divider")).toHaveLength(1);
    await wait(450);
    const saved = store.preferences.layout.root;
    expect(saved.children).toEqual([{ type: "leaf", widgets: [{ kind: "tags" }], active: 0 }, { type: "main" }]);
    expect(saved.sizes[0]).toBeCloseTo(0.3 / 0.7);
    ws.el.querySelector('[data-kind="tags"] button[aria-label="Close pane"]').click();
    expect([...ws.el.querySelectorAll(".leaf")].map((l) => l.className)).toEqual(["leaf main-leaf"]);
    expect(rect(ws.el.querySelector(".main-leaf"))).toEqual(["0", "0", "100", "100"]);
  });

  it("keeps only tabs in a tab list for assistive tech and the Tab key, and closes a tab with Delete", async () => {
    const { ws } = await setup({ tabs: [{ route: "today" }, { route: "tasks" }], active: 0, root: { type: "split", dir: "row", sizes: [1, 1], children: [{ type: "main" }, leaf({ kind: "calendar" }, { kind: "tags" })] } });
    ws.setRoute("today");
    for (const list of ws.el.querySelectorAll("[role=tablist]")) {
      const exposed = [...list.querySelectorAll("*")].filter((el) => !el.closest("[aria-hidden=true]") && (el.matches("button, a, input, [tabindex]") || el.hasAttribute("role")) && !["tab", "presentation"].includes(el.getAttribute("role")));
      expect(exposed.map((el) => el.outerHTML.slice(0, 60))).toEqual([]);
      expect([...list.querySelectorAll("[aria-hidden=true]")].every((el) => el.tabIndex === -1)).toBe(true);
    }
    ws.el.querySelectorAll(".tab")[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today"]);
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

  it("keeps text typed in a local tab through a sync, and saves the layout without it", async () => {
    const { store, ws } = await setup({ tabs: [{ route: "tasks/list", filter: { tag: "trip" } }], active: 0 });
    ws.setRoute("tasks/list");
    ws.setTabFilter({ tag: "trip", text: "pack" });
    await wait(450);
    expect(store.preferences.layout.tabs).toEqual([{ route: "tasks/list", filter: { tag: "trip", text: "" } }]);
    const { layout } = ws;
    await store.refresh();
    ws.update();
    expect(ws.layout).toBe(layout);
    expect(ws.activeTab.filter.text).toBe("pack");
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

  it("moves a screen that is already open instead of opening it twice", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "screen", route: "pages" }), { type: "main" }], sizes: [0.3, 0.7] }, tabs: [{ route: "today" }, { route: "routines" }], active: 0 });
    ws.setRoute("today");
    // Notes, dropped from the sidebar on the main view's right edge, moves its pane there.
    drag({ type: "route", route: "pages" }, ws.el.querySelector(".main-leaf .leaf-body"), 95, 50);
    expect(kinds(ws)).toEqual(["main", "screen"]);
    // Routines, open as a tab, leaves the tab row for the pane it is dropped on.
    drag({ type: "route", route: "routines" }, ws.el.querySelector('[data-kind="screen"] .leaf-head'));
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today"]);
    expect(ws.layout.root.children[1].widgets.map((w) => w.route)).toEqual(["pages", "routines"]);
    // The only tab, Today, would come straight back, so it stays.
    drag(ws.el.querySelector(".tab"), ws.el.querySelector(".main-leaf .leaf-body"), 50, 95);
    drag(ws.el.querySelector(".tab"), ws.el.querySelector(".main-leaf .leaf-body"), 50, 95);
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["today"]);
    expect(kinds(ws)).toEqual(["main", "screen+screen"]);
  });

  it("closes a pane from its header, and Close tab closes the used pane's tab before the pane", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }, { kind: "counts" }), { type: "main" }, leaf({ kind: "recent" })], sizes: [0.3, 0.4, 0.3] }, tabs: [{ route: "today" }, { route: "routines" }], active: 0 });
    ws.setRoute("today");
    // One close control per pane: a widget tab has its own only beside other tabs.
    expect([...ws.el.querySelectorAll(".wtab-item .close")].map((b) => b.getAttribute("aria-label"))).toEqual(["Close Tags", "Close Counts"]);
    ws.el.querySelector('[data-kind="recent"] [aria-label="Close pane"]').click();
    expect(kinds(ws)).toEqual(["tags+counts", "main"]);
    await wait(0);
    expect(document.activeElement).toBe(ws.el.querySelector('.main-leaf .tab[aria-selected="true"]'));
    // Used last, the main view loses its tab.
    ws.closeActive();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["routines"]);
    ws.el.querySelector('[data-kind="tags"] .wtab').focus();
    ws.closeActive();
    expect(kinds(ws)).toEqual(["counts", "main"]);
    ws.closeActive();
    expect(kinds(ws)).toEqual(["main"]);
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["routines"]);
  });

  it("tiles or stacks a sidebar entry as a screen widget and opens it as a tab", async () => {
    const { ws, tabChanges } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "counts" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    // Notes, dropped on the counts pane's header, stacks as a tab there.
    drag({ type: "route", route: "pages" }, ws.el.querySelector('[data-kind="counts"] .leaf-head'));
    expect(kinds(ws)).toEqual(["counts+screen", "main"]);
    expect(ws.layout.root.children[0].widgets[1]).toEqual({ kind: "screen", route: "pages" });
    expect(ws.el.querySelector('[data-kind="screen"] .wtab[aria-selected="true"] .title').textContent).toBe("Notes");
    await vi.waitFor(() => expect(ws.el.querySelector('[data-kind="screen"] .widget-body.screen h1').textContent).toBe("Notes"));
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

  it("keeps words typed in a widget while other tabs show, through a move and when its closed pane comes back", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "routine", routine_id: "r1" }, { kind: "tags" }, { kind: "counts" }), { type: "main" }], sizes: [0.4, 0.6] } });
    ws.setRoute("today");
    const field = document.createElement("textarea");
    ws.el.querySelector(".leaf.many .leaf-body").append(field);
    field.value = "Half a thought";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const shown = () => field.isConnected && !field.closest(".leaf-kept");
    ws.el.querySelectorAll(".leaf.many .wtab")[1].click();
    ws.el.querySelectorAll(".leaf.many .wtab")[2].click();
    expect(field.isConnected).toBe(true);
    expect(shown()).toBe(false);
    ws.el.querySelectorAll(".leaf.many .wtab")[0].click();
    expect(shown()).toBe(true);
    drag(ws.el.querySelector(".leaf.many .wtab"), ws.el.querySelector(".main-leaf .leaf-body"), 95, 50);
    expect(kinds(ws)).toEqual(["tags+counts", "main", "routine"]);
    expect(shown()).toBe(true);
    ws.el.querySelector('[data-kind="routine"] [aria-label="Close pane"]').click();
    await wait(0);
    expect(field.isConnected).toBe(false);
    await undoLast();
    expect(kinds(ws)).toEqual(["tags+counts", "main", "routine"]);
    expect(shown()).toBe(true);
    expect(field.value).toBe("Half a thought");
  });

  it("undoes a change of the panes only while nothing was typed after it", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "tags" }), leaf({ kind: "counts" })], sizes: [0.4, 0.3, 0.3] } });
    ws.setRoute("today");
    const close = (kind) => ws.el.querySelector(`[data-kind="${kind}"] [aria-label="Close pane"]`).click();
    close("tags");
    await wait(0);
    await undoLast();
    expect(kinds(ws)).toEqual(["main", "tags", "counts"]);
    close("tags");
    await wait(0);
    const field = document.body.appendChild(document.createElement("textarea"));
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await undoLast();
    expect(kinds(ws)).toEqual(["main", "counts"]);
  });

  it("adds a widget from the tray with a click", async () => {
    const { ws } = await setup();
    ws.setRoute("today");
    tiles(ws).find((c) => c.textContent === "Recent notes").click();
    await wait(10);
    expect(kinds(ws)).toEqual(["main", "recent"]);
    expect(ws.widgetPicker.querySelector(".tray").hidden).toBe(true);
    expect(document.activeElement.getAttribute("aria-label")).toBe("Widgets");
  });

  it("drops a widget dragged from the tray where it is let go", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [leaf({ kind: "tags" }), { type: "main" }], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    drag(tiles(ws).find((c) => c.textContent === "Recent notes"), ws.el.querySelector('[data-kind="tags"] .leaf-body'));
    await wait(10);
    expect(kinds(ws)).toEqual(["recent", "tags", "main"]);
    expect(ws.widgetPicker.querySelector(".tray").hidden).toBe(true);
  });

  it("closes the tray on a click outside it, and on Escape with focus back on its button", async () => {
    const { ws } = await setup();
    ws.setRoute("today");
    const tray = ws.widgetPicker.querySelector(".tray");
    tiles(ws);
    ws.el.click();
    expect(tray.hidden).toBe(true);
    tiles(ws)[0].focus();
    expect(ws.shortcut(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))).toBe(true);
    expect(tray.hidden).toBe(true);
    expect(document.activeElement.getAttribute("aria-label")).toBe("Widgets");
  });

  it("adds a widget from the app's menu beside the largest pane", async () => {
    const { ws } = await setup({ root: { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "tags" })], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    await ws.addWidget("recent");
    expect(kinds(ws)).toEqual(["main", "tags", "recent"]);
    expect(ws.layout.root.sizes).toEqual([0.3, 0.35, 0.35]);
  });

  it("puts a conversation opened in the AI chat widget beside the main view, and offers the widget only with AI on", async () => {
    const { ws, store } = await setup({ root: { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "tags" })], sizes: [0.3, 0.7] } });
    ws.setRoute("today");
    const offered = () => tiles(ws).map((t) => t.textContent.trim()).filter((name) => name === "AI chat").length;
    store.setAiEnabled(false);
    expect(offered()).toBe(0);
    expect(ws.widgetKinds().map((w) => w.kind)).not.toContain("ai-chat");
    store.setAiEnabled(true);
    expect(ws.widgetKinds().map((w) => w.kind)).toContain("ai-chat");
    await ws.openWidget("ai-chat", { conversation: "c1" });
    expect(kinds(ws)).toEqual(["main", "ai-chat", "tags"]);
    expect(ws.layout.root.sizes).toEqual([0.15, 0.15, 0.7]);
  });

  it("moves between the tray's widgets with the arrow keys", async () => {
    const { ws } = await setup();
    ws.setRoute("today");
    const all = tiles(ws);
    const key = (k) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    all[0].focus();
    key("ArrowRight");
    expect(document.activeElement).toBe(all[1]);
    key("ArrowLeft");
    key("ArrowUp");
    expect(document.activeElement).toBe(all.at(-1));
    key("Home");
    expect(document.activeElement).toBe(all[0]);
  });

  it("opens the server's layout over a stale kept copy, saving nothing over it before the refresh", async () => {
    const kept = { tabs: [{ route: "tasks" }, { route: "page/p1" }], active: 1, root: { type: "split", dir: "row", sizes: [1, 1], children: [{ type: "main" }, leaf({ kind: "calendar" })] } };
    const server = fakeServer({ tasks, pages, preferences: { layout: kept } });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const earlier = new Store(storage, { fetch: server.fetch });
    await earlier.refresh();
    await earlier.saveNow();
    earlier.stop();
    const newer = { tabs: [{ route: "today" }, { route: "routines" }], active: 1 };
    const other = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await other.refresh();
    await other.updatePreferences({ layout: newer });
    other.stop();
    const patches = () => server.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH").length;
    const before = patches();

    const store = new Store(storage, { fetch: server.fetch });
    store.restore();
    expect(store.preferences.layout.tabs).toEqual(kept.tabs);
    const went = [];
    const ws = workspace(store, { ...nav, go: (p) => went.push(p) }, { onTabChange() {}, restoreTab: true });
    ws.update();
    ws.setRoute("today");
    expect(went).toEqual(["page/p1"]);
    ws.setRoute("page/p1");
    ws.setRoute("page/p2");
    ws.setTabRoute("page/p2");
    await wait(450);
    expect(patches()).toBe(before);

    await store.refresh();
    ws.update();
    expect(went).toEqual(["page/p1", "routines"]);
    expect(ws.layout.tabs).toEqual(newer.tabs);
    expect(ws.layout.root).toEqual({ type: "main" });
    ws.setRoute("routines");
    await wait(450);
    expect(server.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH").slice(before).map((r) => r.body.preferences.layout?.tabs)).not.toContainEqual(kept.tabs);
    expect(store.preferences.layout.tabs).toEqual(newer.tabs);
    store.stop();
  });

  it("keeps a layout edit made on this device before the refresh", async () => {
    const kept = { tabs: [{ route: "tasks" }], active: 0 };
    const server = fakeServer({ tasks, pages, preferences: { layout: kept } });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const earlier = new Store(storage, { fetch: server.fetch });
    await earlier.refresh();
    await earlier.saveNow();
    earlier.stop();
    const store = new Store(storage, { fetch: server.fetch });
    store.restore();
    expect(store.preferences.layout.tabs).toEqual(kept.tabs);
    const ws = workspace(store, nav, { onTabChange() {} });
    ws.update();
    ws.setRoute("tasks");
    ws.openTab("routines");
    await wait(450);
    await store.refresh();
    ws.update();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["tasks", "routines"]);
    expect(store.preferences.layout.tabs.map((t) => t.route)).toEqual(["tasks", "routines"]);
    store.stop();
  });

  // A second window of the same member, open beside the one `setup` made.
  async function otherWindow(server) {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    return { store, ws: workspace(store, nav, { onTabChange() {} }) };
  }
  const layoutSaves = (server) => server.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH").length;
  const syncAll = async (...windows) => {
    for (const w of windows) {
      await w.store.refresh();
      w.ws.update();
    }
  };

  it("keeps two open windows on their own screens as each opens another, and saves nothing back", async () => {
    const a = await setup({ tabs: [{ route: "page/p1" }], active: 0, root: { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "toc" })], sizes: [3, 1] } });
    const { server } = a;
    const b = await otherWindow(server);
    a.ws.setRoute("page/p1");
    b.ws.setRoute("page/p1");
    b.ws.setRoute("calendar");
    await wait(450);
    await syncAll(a, b);
    expect(a.ws.tabs()).toEqual([{ label: "Trip", active: true }]);
    expect(b.ws.tabs()).toEqual([{ label: "Calendar", active: true }]);

    a.ws.setRoute("page/p2");
    await wait(450);
    await syncAll(b, a);
    expect(b.ws.tabs()).toEqual([{ label: "Calendar", active: true }]);
    expect(a.ws.tabs()).toEqual([{ label: "Packing", active: true }]);

    const saves = layoutSaves(server);
    const pane = b.ws.el.querySelector('[data-kind="toc"]');
    expect(pane).not.toBeNull();
    await syncAll(a, b, a, b);
    await wait(450);
    expect(layoutSaves(server)).toBe(saves);
    expect(b.ws.el.querySelector('[data-kind="toc"]')).toBe(pane);
  });

  it("takes tabs and widgets from another window while its own filtered list stays open", async () => {
    const trip = { route: "tasks/list", filter: { tag: "trip" } };
    const a = await setup({ tabs: [{ route: "page/p1" }, trip], active: 1 });
    const { server, ws } = a;
    const b = await otherWindow(server);
    ws.setRoute("tasks/list");
    b.ws.setRoute("tasks/list");
    const root = { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "toc" })], sizes: [3, 1] };
    const saveInB = async (tabs, active) => {
      await b.store.updatePreferences({ layout: { tabs, active, root } });
      await b.store.flush();
      await syncAll(a);
    };
    // An extension's frame loads again when it leaves the document.
    let left = false;
    const observer = new MutationObserver((records) => { left ||= records.some((r) => [...r.removedNodes].some((n) => n.contains(ws.main))); });
    observer.observe(ws.el, { childList: true, subtree: true });

    await saveInB([trip, { route: "page/p1" }, { route: "calendar" }], 2);
    await wait(0);
    observer.disconnect();
    expect(left).toBe(false);
    expect(kinds(ws)).toEqual(["main", "toc"]);
    expect(ws.layout.tabs).toEqual([trip, { route: "page/p1" }, { route: "calendar" }]);
    expect(ws.activeTab).toEqual(trip);

    // The list's own tab was filtered in another way there.
    await saveInB([{ route: "tasks/list", filter: { tag: "home" } }, { route: "page/p1" }, { route: "calendar" }], 2);
    expect(ws.layout.tabs).toEqual([trip, { route: "page/p1" }, { route: "calendar" }]);
    expect(ws.activeTab).toEqual(trip);

    // No tab there has this window's screen.
    await saveInB([{ route: "page/p1" }, { route: "calendar" }], 1);
    expect(ws.layout.tabs).toEqual([{ route: "page/p1" }, trip]);

    const saves = layoutSaves(server);
    ws.openTab("routines");
    await wait(450);
    expect(layoutSaves(server)).toBe(saves + 1);
    expect(server.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH").at(-1).body.preferences.layout.tabs).toEqual([{ route: "page/p1" }, trip, { route: "routines" }]);
  });

  it("keeps text typed in lists that aren't the open screen when another window opens a tab", async () => {
    const home = { route: "tasks/list", filter: { tag: "home", text: "" } };
    const pane = (text) => leaf({ kind: "screen", route: "tasks/list", filter: { tag: "trip", text } });
    const root = (text) => ({ type: "split", dir: "row", children: [{ type: "main" }, pane(text)], sizes: [3, 1] });
    const { ws, ...a } = await setup({ tabs: [home, home, { route: "page/p1" }], active: 2, root: root("") });
    ws.setRoute("page/p1");
    ws.layout.tabs[1].filter = { tag: "home", text: "paint" };
    leaves(ws.layout)[1].widgets[0].filter = { tag: "trip", text: "pack" };
    const b = await otherWindow(a.server);
    await b.store.updatePreferences({ layout: { tabs: [home, home, { route: "page/p1" }, { route: "calendar" }], active: 3, root: root("") } });
    await b.store.flush();
    await syncAll({ ws, store: a.store });
    expect(ws.layout.tabs.map((t) => t.filter?.text)).toEqual(["", "paint", undefined, undefined]);
    expect(leaves(ws.layout)[1].widgets[0].filter).toEqual({ tag: "trip", text: "pack" });
  });

  it("keeps the open one of two tabs on the same list when another window opens and closes tabs", async () => {
    const list = { route: "tasks/list", filter: { tag: "trip", text: "" } };
    const root = { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "toc" })], sizes: [3, 1] };
    const { ws, ...a } = await setup({ tabs: [list, list], active: 1, root });
    ws.setRoute("tasks/list");
    ws.layout.tabs[0].filter = { tag: "trip", text: "pack" };
    ws.layout.tabs[1].filter = { tag: "trip", text: "paint" };
    const b = await otherWindow(a.server);
    const saveInB = async (tabs, active) => {
      await b.store.updatePreferences({ layout: { tabs, active, root } });
      await b.store.flush();
      await syncAll({ ws, store: a.store });
    };
    const texts = () => [ws.layout.active, ...ws.layout.tabs.map((t) => t.filter?.text)];

    await saveInB([list, list, { route: "calendar" }], 2);
    expect(texts()).toEqual([1, "pack", "paint", undefined]);
    await saveInB([list, list, { route: "calendar" }], 0);
    expect(texts()).toEqual([1, "pack", "paint", undefined]);

    // A pane built again loses its focus and scroll position.
    const pane = ws.el.querySelector('[data-kind="toc"]');
    await syncAll({ ws, store: a.store });
    expect(ws.el.querySelector('[data-kind="toc"]')).toBe(pane);

    await saveInB([list, { route: "calendar" }], 1);
    expect(texts()).toEqual([0, "paint", undefined]);
  });

  it("puts a list filtered before the first sync in the saved tab on that list, keeping the other tabs", async () => {
    const server = fakeServer({ tasks, pages, preferences: { layout: { tabs: [{ route: "tasks/list" }, { route: "calendar" }], active: 1 } } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    const ws = workspace(store, nav, { onTabChange() {} });
    ws.setRoute("tasks/list");
    ws.setTabFilter({ tag: "trip" });
    await store.refresh();
    ws.update();
    expect(ws.layout.tabs).toEqual([{ route: "tasks/list", filter: { tag: "trip" } }, { route: "calendar" }]);
    expect(ws.layout.active).toBe(0);
  });

  it("keeps an extension's pane while the extension is starting, off or not installed, and says which", async () => {
    const { store, ws } = await setup({ root: { type: "split", dir: "row", children: [{ type: "main" }, leaf({ kind: "ext:probe:w" })], sizes: [3, 1] } });
    const pane = () => ws.el.querySelector('[data-kind="ext:probe:w"]');
    const says = () => pane().querySelector(".leaf-body .empty")?.textContent;
    const title = () => pane().querySelector(".wtab").textContent;
    const press = (name) => [...pane().querySelectorAll(".leaf-body button")].find((b) => b.textContent === name).click();
    const drawn = () => vi.waitFor(() => expect(pane().querySelector(".ext-frame-host")).not.toBeNull());
    expect(says()).toBe("Loading");
    expect(pane().outerHTML.replace('data-kind="ext:probe:w"', "")).not.toContain("ext:probe:w");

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
    expect(says()).toBe("This widget's extension isn't installedClose");
    await host.install((await host.index())[0]);
    await host.enable("probe");
    await drawn();
    expect(title()).toBe("W");

    // Off for longer than a start may take, which must not count against the next start.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await host.disable("probe");
    vi.advanceTimersByTime(ARRIVING_MS);
    vi.useRealTimers();
    expect(says()).toBe("Probe is offTurn it on");
    expect(title()).toBe("Probe");
    const said = new Set();
    const listener = new MutationObserver(() => said.add(says()));
    listener.observe(ws.el, { childList: true, subtree: true, characterData: true });
    press("Turn it on");
    await drawn();
    listener.disconnect();
    expect([...said].filter(Boolean)).toEqual(["Loading"]);

    await host.uninstall("probe");
    expect(says()).toBe("This widget's extension isn't installedClose");
    press("Close");
    expect(kinds(ws)).toEqual(["main"]);
  });
});
