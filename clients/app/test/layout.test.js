import { describe, it, expect } from "vitest";
import { normalizeLayout, leaves, dockWidget, addWidget, removeWidget, moveWidget, resizeSplit, moveTab, openTab, closeTab } from "../src/layout";

const kinds = (layout) => leaves(layout).map((n) => (n.type === "main" ? "main" : n.widgets.map((w) => w.kind).join("+")));

describe("layout", () => {
  it("fills in a default layout and drops malformed parts", () => {
    const layout = normalizeLayout({ tabs: [{ route: "pages" }, { nope: 1 }], active: 9, root: { type: "split", dir: "row", children: [{ type: "leaf", widgets: [{ kind: "toc" }, "junk"] }, { type: "main" }, { type: "leaf", widgets: [] }], sizes: [1, 3] } });
    expect(layout.tabs).toEqual([{ route: "pages" }]);
    expect(layout.active).toBe(0);
    expect(layout.root.children.length).toBe(2);
    expect(layout.root.sizes).toEqual([0.25, 0.75]);
    expect(layout.root.children[0].widgets).toEqual([{ kind: "toc" }]);
    expect(normalizeLayout(null).root).toEqual({ type: "main" });
    expect(normalizeLayout({ root: { type: "leaf", widgets: [{ kind: "toc" }] } }).root).toEqual({ type: "main" });
  });

  it("reopens tabs saved on screens merged into Today and Tasks", () => {
    const layout = normalizeLayout({ tabs: [{ route: "inbox" }, { route: "projects" }, { route: "project/pr1" }, { route: "report" }, { route: "notifications" }, { route: "tasks/list", filter: { tag: "x" } }] });
    expect(layout.tabs).toEqual([
      { route: "tasks/list", filter: { status: "inbox" } },
      { route: "tasks" },
      { route: "tasks/list", filter: { project_id: "pr1" } },
      { route: "today" },
      { route: "today" },
      { route: "tasks/list", filter: { tag: "x" } }
    ]);
  });

  it.each([
    ["a Lists tab", { tabs: [{ route: "tasks/list", filter: { tag: "x", text: "milk" } }] }, (l) => l.tabs[0].filter, ""],
    ["Lists in a pane", { root: { type: "split", dir: "row", children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "screen", route: "tasks/list", filter: { tag: "x", text: "milk" } }] }] } }, (l) => l.root.children[1].widgets[0].filter, ""],
    ["a Task list widget", { root: { type: "split", dir: "row", children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "tasks", filter: { tag: "x", text: "milk" } }] }] } }, (l) => l.root.children[1].widgets[0].filter, "milk"]
  ])("opens %s with its saved tag, and text only in the widget", (_name, saved, filter, text) => {
    expect(filter(normalizeLayout(saved))).toEqual({ tag: "x", text });
  });

  it.each([
    ["settings/members", "settings/workspace"],
    ["settings/members-and-folder", "settings/workspace"],
    ["settings/about/webhooks", "settings/integrations/webhooks"],
    ["settings/models-and-tools/workflows", "workflows"],
    ["settings/models-and-tools?workflow=w1", "workflows?workflow=w1"],
    ["settings/workflows", "workflows"],
    ["settings/workflows?workflow=w1", "workflows?workflow=w1"]
  ])("reopens a tab saved on the old address %s at %s", (old, now) => {
    expect(normalizeLayout({ tabs: [{ route: old }] }).tabs).toEqual([{ route: now }]);
  });

  it("docks widgets by splitting, joining a split in the same direction", () => {
    const layout = normalizeLayout(null);
    const right = dockWidget(layout, { kind: "links" }, layout.root, "right");
    expect(layout.root).toEqual({ type: "split", dir: "row", children: [{ type: "main" }, right], sizes: [0.5, 0.5] });
    dockWidget(layout, { kind: "tags" }, layout.root, "right");
    expect(kinds(layout)).toEqual(["main", "links", "tags"]);
    expect(layout.root.sizes.map((s) => Math.round(s * 100))).toEqual([35, 35, 30]);
    dockWidget(layout, { kind: "counts" }, right, "left");
    expect(kinds(layout)).toEqual(["main", "counts", "links", "tags"]);
    expect(layout.root.children.length).toBe(4);
    dockWidget(layout, { kind: "recent" }, right, "bottom");
    expect(layout.root.children[2]).toEqual({ type: "split", dir: "col", children: [right, { type: "leaf", widgets: [{ kind: "recent" }], active: 0 }], sizes: [0.5, 0.5] });
  });

  it("halves the pane a leaf docks beside", () => {
    const layout = normalizeLayout({ root: { type: "split", dir: "row", children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "tags" }] }], sizes: [0.8, 0.2] } });
    dockWidget(layout, { kind: "links" }, layout.root.children[0], "left");
    expect(layout.root.sizes.map((s) => Math.round(s * 100))).toEqual([40, 40, 20]);
    dockWidget(layout, { kind: "counts" }, layout.root.children[2], "right");
    expect(layout.root.sizes.map((s) => Math.round(s * 100))).toEqual([40, 40, 10, 10]);
  });

  it("gives a closed pane's room back to the panes it was taken from", () => {
    const start = () => normalizeLayout({ root: { type: "split", dir: "row", children: [{ type: "main" }, { type: "split", dir: "col", children: [{ type: "leaf", widgets: [{ kind: "calendar" }] }, { type: "leaf", widgets: [{ kind: "tasks" }] }], sizes: [1, 1] }], sizes: [0.67, 0.33] } });
    const main = (layout) => layout.root.children[0];

    // Closed untouched, after a save and load in between: the sizes from before.
    let layout = start();
    dockWidget(layout, { kind: "note", page_id: "canvas" }, main(layout), "right");
    expect(layout.root.children).toHaveLength(3);
    layout = normalizeLayout(JSON.parse(JSON.stringify(layout)));
    removeWidget(layout, layout.root.children[1], 0);
    expect(layout.root.sizes).toEqual([0.67, 0.33]);

    // Two panes closed in either order.
    for (const order of [[1, 2], [2, 1]]) {
      layout = start();
      const a = dockWidget(layout, { kind: "links" }, main(layout), "right");
      const b = dockWidget(layout, { kind: "tags" }, a, "right");
      const panes = { 1: a, 2: b };
      for (const n of order) removeWidget(layout, panes[n], 0);
      expect(layout.root.sizes.map((s) => Math.round(s * 1000))).toEqual([670, 330]);
    }

    // Resized in between: the pane it was taken from gets its share.
    layout = start();
    const canvas = dockWidget(layout, { kind: "note", page_id: "canvas" }, main(layout), "right");
    resizeSplit(layout, layout.root, 1, 0.1);
    removeWidget(layout, canvas, 0);
    expect(layout.root.sizes.map((s) => Math.round(s * 1000))).toEqual([770, 230]);

    // A widget tile moved out of its column and back.
    layout = start();
    const calendar = layout.root.children[1].children[0];
    const moved = moveWidget(layout, calendar, 0, { node: layout.root, side: "right" });
    const out = leaves(layout).find((n) => n.type === "leaf" && n.widgets[0] === moved);
    moveWidget(layout, out, 0, { node: leaves(layout).find((n) => n.type === "leaf" && n.widgets[0].kind === "tasks"), side: "top" });
    expect(kinds(layout)).toEqual(["main", "calendar", "tasks"]);
    expect(layout.root.sizes).toEqual([0.67, 0.33]);
    expect(layout.root.children[1].sizes).toEqual([0.5, 0.5]);
  });

  it.each([["left", ["links", "main"]], ["right", ["main", "links"]], ["top", ["links", "main"]], ["bottom", ["main", "links"]]])("keeps the only pane when it is docked to the %s edge of the window", (side, order) => {
    const layout = normalizeLayout(null);
    const only = dockWidget(layout, { kind: "links" }, layout.root, "right");
    moveWidget(layout, only, 0, { node: layout.root, side });
    expect(kinds(layout)).toEqual(order);
  });

  it("removes widgets, collapsing emptied leaves and single-child splits", () => {
    const layout = normalizeLayout(null);
    const right = dockWidget(layout, { kind: "links" }, layout.root, "right");
    addWidget(layout, right, { kind: "tags" });
    expect(right.active).toBe(1);
    const below = dockWidget(layout, { kind: "recent" }, right, "bottom");
    removeWidget(layout, below, 0);
    expect(layout.root.children[1]).toBe(right);
    removeWidget(layout, right, 1);
    removeWidget(layout, right, 0);
    expect(layout.root).toEqual({ type: "main" });
  });

  it("moves widgets between leaves, within a leaf and into a new split", () => {
    const layout = normalizeLayout(null);
    const left = dockWidget(layout, { kind: "toc" }, layout.root, "left");
    addWidget(layout, left, { kind: "links" });
    addWidget(layout, left, { kind: "tags" });
    moveWidget(layout, left, 0, { leaf: left, at: 3 });
    expect(left.widgets.map((w) => w.kind)).toEqual(["links", "tags", "toc"]);
    expect(left.active).toBe(2);
    moveWidget(layout, left, 2, { leaf: left, at: 0 });
    expect(left.widgets.map((w) => w.kind)).toEqual(["toc", "links", "tags"]);
    moveWidget(layout, left, 1, { node: leaves(layout).find((n) => n.type === "main"), side: "bottom" });
    expect(kinds(layout)).toEqual(["toc+tags", "main", "links"]);
    const links = leaves(layout)[2];
    moveWidget(layout, links, 0, { node: links, side: "top" });
    expect(kinds(layout)).toEqual(["toc+tags", "main", "links"]);
    moveWidget(layout, links, 0, { leaf: left, at: 1 });
    expect(kinds(layout)).toEqual(["toc+links+tags", "main"]);
  });

  it("resizes within limits and reorders tabs", () => {
    const layout = normalizeLayout(null);
    dockWidget(layout, { kind: "links" }, layout.root, "right");
    resizeSplit(layout, layout.root, 0, 0.2);
    expect(layout.root.sizes).toEqual([0.7, 0.3]);
    resizeSplit(layout, layout.root, 0, 0.9);
    expect(layout.root.sizes[1]).toBeCloseTo(0.08);

    layout.tabs = [{ route: "today" }, { route: "inbox" }, { route: "pages" }];
    layout.active = 1;
    moveTab(layout, 0, 3);
    expect(layout.tabs.map((t) => t.route)).toEqual(["inbox", "pages", "today"]);
    expect(layout.active).toBe(0);
  });

  it("opens and closes tabs, keeping one open", () => {
    const layout = normalizeLayout(null);
    openTab(layout, "tasks/list", { filter: { tag: "home" } });
    openTab(layout, "pages");
    expect(layout.active).toBe(2);
    closeTab(layout, 0);
    expect(layout.tabs.map((t) => t.route)).toEqual(["tasks/list", "pages"]);
    expect(layout.active).toBe(1);
    closeTab(layout, 1);
    closeTab(layout, 0);
    expect(layout.tabs).toEqual([{ route: "today" }]);
  });

  it("retargets an open tab with the same route and filter keys instead of adding one", () => {
    const layout = normalizeLayout(null);
    openTab(layout, "tasks/list", { filter: { from: "2026-11-04", to: "2026-11-04" } });
    openTab(layout, "pages");
    openTab(layout, "tasks/list", { filter: { from: "2026-11-05", to: "2026-11-05" } });
    expect(layout.tabs.map((t) => t.filter?.from)).toEqual([undefined, "2026-11-05", undefined]);
    expect(layout.active).toBe(1);
    openTab(layout, "tasks/list", { filter: { tag: "home" } });
    expect(layout.tabs).toHaveLength(4);
    openTab(layout, "pages");
    expect(layout.tabs).toHaveLength(5);
  });
});
