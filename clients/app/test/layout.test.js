import { describe, it, expect } from "vitest";
import { normalizeLayout, leaves, mainNode, nodeHidden, dockWidget, addWidget, removeWidget, moveWidget, resizeSplit, toggleLeaf, moveTab, openTab, closeTab } from "../src/layout.js";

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

  it("reads a layout saved with four side panes", () => {
    const layout = normalizeLayout({ panes: { left: { widgets: [{ kind: "toc" }], size: 300 }, bottom: { widgets: [{ kind: "tasks" }], hidden: true }, top: { widgets: [] } } });
    expect(layout.root.dir).toBe("row");
    expect(kinds(layout)).toEqual(["toc", "main", "tasks"]);
    expect(layout.root.sizes[0]).toBeCloseTo(0.2);
    expect(leaves(layout)[2].hidden).toBe(true);
    expect(mainNode(layout).type).toBe("main");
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

  it("keeps most of the main view when a leaf docks beside it", () => {
    const layout = normalizeLayout({ root: { type: "split", dir: "row", children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "tags" }] }], sizes: [0.8, 0.2] } });
    dockWidget(layout, { kind: "links" }, layout.root.children[0], "left");
    expect(layout.root.sizes.map((s) => Math.round(s * 100))).toEqual([30, 50, 20]);
    dockWidget(layout, { kind: "counts" }, layout.root.children[2], "right");
    expect(layout.root.sizes.map((s) => Math.round(s * 100))).toEqual([30, 50, 10, 10]);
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
    moveWidget(layout, left, 1, { node: mainNode(layout), side: "bottom" });
    expect(kinds(layout)).toEqual(["toc+tags", "main", "links"]);
    const links = leaves(layout)[2];
    moveWidget(layout, links, 0, { node: links, side: "top" });
    expect(kinds(layout)).toEqual(["toc+tags", "main", "links"]);
    moveWidget(layout, links, 0, { leaf: left, at: 1 });
    expect(kinds(layout)).toEqual(["toc+links+tags", "main"]);
  });

  it("resizes within limits, hides leaves and reorders tabs", () => {
    const layout = normalizeLayout(null);
    const right = dockWidget(layout, { kind: "links" }, layout.root, "right");
    resizeSplit(layout, layout.root, 0, 0.2);
    expect(layout.root.sizes).toEqual([0.7, 0.3]);
    resizeSplit(layout, layout.root, 0, 0.9);
    expect(layout.root.sizes[1]).toBeCloseTo(0.08);
    toggleLeaf(layout, right);
    expect(nodeHidden(right)).toBe(true);
    expect(nodeHidden(layout.root)).toBe(false);
    toggleLeaf(layout, right);
    expect(right.hidden).toBeUndefined();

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
});
