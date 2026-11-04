import { describe, it, expect } from "vitest";
import { normalizeLayout, addWidget, moveWidget, moveTab, removeWidget, resizePane, togglePane, paneOpen, openTab, closeTab } from "../src/layout.js";

describe("layout", () => {
  it("fills in a default layout and drops malformed parts", () => {
    const layout = normalizeLayout({ tabs: [{ route: "pages" }, { nope: 1 }], active: 9, panes: { left: { widgets: [{ kind: "toc" }, "junk"], size: 10 } } });
    expect(layout.tabs).toEqual([{ route: "pages" }]);
    expect(layout.active).toBe(0);
    expect(layout.panes.left.widgets).toEqual([{ kind: "toc" }]);
    expect(layout.panes.left.size).toBe(120);
    expect(layout.panes.right.widgets).toEqual([]);
    expect(normalizeLayout(null).tabs).toEqual([{ route: "today" }]);
  });

  it("adds, moves, removes, resizes and hides widgets by side", () => {
    const layout = normalizeLayout(null);
    addWidget(layout, "right", { kind: "links" });
    addWidget(layout, "right", { kind: "tags" });
    expect(paneOpen(layout, "right")).toBe(true);
    expect(paneOpen(layout, "left")).toBe(false);
    moveWidget(layout, "right", 0, "bottom");
    expect(layout.panes.right.widgets.map((w) => w.kind)).toEqual(["tags"]);
    expect(layout.panes.bottom.widgets.map((w) => w.kind)).toEqual(["links"]);
    togglePane(layout, "bottom");
    expect(paneOpen(layout, "bottom")).toBe(false);
    addWidget(layout, "bottom", { kind: "counts" });
    expect(paneOpen(layout, "bottom")).toBe(true);
    resizePane(layout, "bottom", 40);
    expect(layout.panes.bottom.size).toBe(120);
    removeWidget(layout, "right", 0);
    expect(paneOpen(layout, "right")).toBe(false);
  });

  it("places a widget at a position, also within its own side", () => {
    const layout = normalizeLayout(null);
    for (const kind of ["a", "b", "c"]) addWidget(layout, "left", { kind });
    addWidget(layout, "left", { kind: "x" }, 1);
    expect(layout.panes.left.widgets.map((w) => w.kind)).toEqual(["a", "x", "b", "c"]);
    moveWidget(layout, "left", 0, "left", 3);
    expect(layout.panes.left.widgets.map((w) => w.kind)).toEqual(["x", "b", "a", "c"]);
    moveWidget(layout, "left", 3, "left", 0);
    expect(layout.panes.left.widgets.map((w) => w.kind)).toEqual(["c", "x", "b", "a"]);
    moveWidget(layout, "left", 1, "top", 0);
    expect(layout.panes.top.widgets.map((w) => w.kind)).toEqual(["x"]);
  });

  it("reorders tabs and keeps the active one active", () => {
    const layout = normalizeLayout({ tabs: [{ route: "today" }, { route: "inbox" }, { route: "pages" }], active: 1 });
    moveTab(layout, 0, 3);
    expect(layout.tabs.map((t) => t.route)).toEqual(["inbox", "pages", "today"]);
    expect(layout.active).toBe(0);
    moveTab(layout, 2, 0);
    expect(layout.tabs.map((t) => t.route)).toEqual(["today", "inbox", "pages"]);
    expect(layout.active).toBe(1);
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
