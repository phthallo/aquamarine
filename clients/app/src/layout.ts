// The workspace layout: the tabs on the main view and a tree of splits
// around it, each leaf holding one or more widgets as tabs. Plain data,
// saved as the `layout` preference, changed only through these functions
// so every client reads the same shape. Nodes are passed by reference;
// the tree is small enough that parents are found by walking it.

import { currentRoute } from "./merged_routes";

export interface Widget {
  kind: string;
  page_id?: string;
  task_id?: string;
  routine_id?: string;
  // The `screen` widget's route.
  route?: string;
  view?: string;
  filter?: unknown;
  // The task list widget shows its filters and views.
  detailed?: boolean;
}

export interface Tab {
  route: string;
  filter?: Record<string, unknown>;
}

export interface MainNode { type: "main" }
export interface LeafNode { type: "leaf"; widgets: Widget[]; active: number }
export interface SplitNode { type: "split"; dir: "row" | "col"; children: LayoutNode[]; sizes: number[] }
export type LayoutNode = MainNode | LeafNode | SplitNode;

export interface Layout {
  tabs: Tab[];
  active: number;
  root: LayoutNode;
}

export type Side = "left" | "right" | "top" | "bottom";

// Where a widget goes: a place in a leaf's tab row, or a side of a node to split.
export type Target =
  | { leaf: LeafNode; at?: number | null; node?: undefined; side?: undefined }
  | { node: LayoutNode; side: Side; leaf?: undefined; at?: undefined };

const MIN_SHARE = 0.08;
// A leaf docked on the edge of a whole row of panes takes this much of it
// at most; dropped on a single pane it takes half of that pane.
const DOCK_SHARE = 0.3;

export function emptyLayout(): Layout {
  return { tabs: [{ route: "today" }], active: 0, root: { type: "main" } };
}

export function normalizeLayout(raw: unknown): Layout {
  const out = emptyLayout();
  if (!raw || typeof raw !== "object") return out;
  const data = raw as Record<string, any>;
  if (Array.isArray(data.tabs) && data.tabs.length) {
    out.tabs = data.tabs.filter((t: any) => t && typeof t.route === "string").map((t: any) => {
      const merged = currentRoute(t.route);
      const filter = merged.filter || t.filter;
      return { route: merged.route, ...(filter ? { filter } : {}) };
    });
    if (!out.tabs.length) out.tabs = [{ route: "today" }];
  }
  out.active = Math.min(Math.max(0, Number(data.active) || 0), out.tabs.length - 1);
  const root = data.root ? normalizeNode(data.root) : data.panes ? fromPanes(data.panes) : null;
  if (root && countMain(root) === 1) out.root = root;
  return out;
}

function normalizeWidgets(raw: unknown): Widget[] {
  return (Array.isArray(raw) ? raw : []).filter((w) => w && typeof w.kind === "string").map((w) => ({ ...w }));
}

function normalizeNode(raw: any): LayoutNode | null {
  if (!raw || typeof raw !== "object") return null;
  if (raw.type === "main") return { type: "main" };
  if (raw.type === "leaf") {
    // Older layouts could hide a leaf; those leaves are dropped.
    if (raw.hidden === true) return null;
    const widgets = normalizeWidgets(raw.widgets);
    if (!widgets.length) return null;
    return { type: "leaf", widgets, active: Math.min(Math.max(0, Number(raw.active) || 0), widgets.length - 1) };
  }
  if (raw.type === "split" && Array.isArray(raw.children)) {
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    raw.children.forEach((c: unknown, i: number) => {
      const node = normalizeNode(c);
      if (!node) return;
      children.push(node);
      sizes.push(Number(raw.sizes?.[i]) > 0 ? Number(raw.sizes[i]) : 1);
    });
    if (!children.length) return null;
    if (children.length === 1) return children[0];
    return { type: "split", dir: raw.dir === "col" ? "col" : "row", children, sizes: share(sizes) };
  }
  return null;
}

// Layouts saved before the tree: widgets docked on four sides of the main view.
function fromPanes(panes: Record<string, any>): LayoutNode {
  const leaf = (side: string): LeafNode | null => {
    const pane = panes[side];
    const widgets = normalizeWidgets(pane?.widgets);
    if (!widgets.length || pane.hidden) return null;
    return { type: "leaf", widgets, active: 0 };
  };
  const part = (side: string, across: number) => Math.min(0.4, Math.max(MIN_SHARE, (Number(panes[side]?.size) || 240) / across));
  let node: LayoutNode = { type: "main" };
  const top = leaf("top");
  const bottom = leaf("bottom");
  if (top || bottom) {
    node = { type: "split", dir: "col", children: [top, node, bottom].filter(Boolean) as LayoutNode[], sizes: share([top ? part("top", 800) : 0, 1, bottom ? part("bottom", 800) : 0].filter(Boolean)) };
  }
  const left = leaf("left");
  const right = leaf("right");
  if (left || right) {
    node = { type: "split", dir: "row", children: [left, node, right].filter(Boolean) as LayoutNode[], sizes: share([left ? part("left", 1200) : 0, 1, right ? part("right", 1200) : 0].filter(Boolean)) };
  }
  return node;
}

function share(sizes: number[]) {
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return sizes.map((s) => s / total);
}

function countMain(node: LayoutNode): number {
  if (node.type === "main") return 1;
  if (node.type === "split") return node.children.reduce((n, c) => n + countMain(c), 0);
  return 0;
}

export function parentOf(layout: Layout, node: LayoutNode, from: LayoutNode = layout.root): SplitNode | null {
  if (from.type !== "split") return null;
  if (from.children.includes(node)) return from;
  for (const c of from.children) {
    const found = parentOf(layout, node, c);
    if (found) return found;
  }
  return null;
}

// Every leaf and the main view, in reading order.
export function leaves(layout: Layout, node: LayoutNode = layout.root, out: (LeafNode | MainNode)[] = []): (LeafNode | MainNode)[] {
  if (node.type === "split") node.children.forEach((c) => leaves(layout, c, out));
  else out.push(node);
  return out;
}

export function mainNode(layout: Layout): MainNode {
  return leaves(layout).find((n) => n.type === "main") as MainNode;
}

// Splits `node` on `side`, giving half of its space to a new leaf holding
// `widget`. A split in the same direction gains a sibling of DOCK_SHARE
// instead of a nested split. Returns the new leaf.
export function dockWidget(layout: Layout, widget: Widget, node: LayoutNode, side: Side): LeafNode {
  const leaf: LeafNode = { type: "leaf", widgets: [widget], active: 0 };
  const dir = side === "left" || side === "right" ? "row" : "col";
  const before = side === "left" || side === "top";
  const parent = parentOf(layout, node);
  if (node.type === "split" && node.dir === dir) {
    const take = Math.min(DOCK_SHARE, 1 / (node.sizes.length + 1));
    node.sizes = node.sizes.map((s) => s * (1 - take));
    if (before) { node.children.unshift(leaf); node.sizes.unshift(take); } else { node.children.push(leaf); node.sizes.push(take); }
    return leaf;
  }
  if (parent && parent.dir === dir) {
    const i = parent.children.indexOf(node);
    const take = parent.sizes[i] / 2;
    parent.sizes[i] -= take;
    parent.children.splice(before ? i : i + 1, 0, leaf);
    parent.sizes.splice(before ? i : i + 1, 0, take);
    return leaf;
  }
  const split: SplitNode = { type: "split", dir, children: before ? [leaf, node] : [node, leaf], sizes: [0.5, 0.5] };
  if (parent) parent.children[parent.children.indexOf(node)] = split;
  else layout.root = split;
  return leaf;
}

// Adds a widget as a tab of `leaf` at `at` (the end when omitted) and shows it.
export function addWidget(layout: Layout, leaf: LeafNode, widget: Widget, at?: number | null) {
  const i = at == null ? leaf.widgets.length : Math.min(Math.max(0, at), leaf.widgets.length);
  leaf.widgets.splice(i, 0, widget);
  leaf.active = i;
  return widget;
}

// Takes a widget out of its leaf; an emptied leaf leaves the tree and a
// split left with one child collapses into it.
export function removeWidget(layout: Layout, leaf: LeafNode, index: number) {
  const [widget] = leaf.widgets.splice(index, 1);
  if (!leaf.widgets.length) removeNode(layout, leaf);
  else leaf.active = Math.min(leaf.active, leaf.widgets.length - 1);
  return widget;
}

function removeNode(layout: Layout, node: LayoutNode) {
  const parent = parentOf(layout, node);
  if (!parent) return;
  const i = parent.children.indexOf(node);
  parent.children.splice(i, 1);
  parent.sizes.splice(i, 1);
  if (parent.children.length === 1) {
    const only = parent.children[0];
    const grand = parentOf(layout, parent);
    if (grand) grand.children[grand.children.indexOf(parent)] = only;
    else layout.root = only;
  } else {
    parent.sizes = share(parent.sizes);
  }
}

// Moves a widget into `leaf` at `at`, or splits `node` on `side` with it.
export function moveWidget(layout: Layout, from: LeafNode, index: number, target: Target): Widget | null {
  const widget = from.widgets[index];
  if (!widget) return null;
  if (target.leaf === from) {
    let at = target.at == null ? from.widgets.length : target.at;
    if (at > index) at -= 1;
    from.widgets.splice(index, 1);
    return addWidget(layout, from, widget, at);
  }
  // Splitting the widget's own leaf when it is the only widget changes nothing.
  if (target.side && target.node === from && from.widgets.length === 1) return widget;
  removeWidget(layout, from, index);
  if (target.leaf) return addWidget(layout, target.leaf, widget, target.at);
  return dockWidget(layout, widget, target.node, target.side).widgets[0];
}

// Moves the divider after child `a` of a split by a share of the split's size.
export function resizeSplit(layout: Layout, split: SplitNode, a: number, delta: number) {
  const d = Math.max(MIN_SHARE - split.sizes[a], Math.min(split.sizes[a + 1] - MIN_SHARE, delta));
  split.sizes[a] += d;
  split.sizes[a + 1] -= d;
  return split;
}

export function moveTab(layout: Layout, from: number, to: number) {
  const tabs = layout.tabs;
  if (from === to || from < 0 || from >= tabs.length) return layout;
  const active = tabs[layout.active];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(Math.min(Math.max(0, to > from ? to - 1 : to), tabs.length), 0, tab);
  layout.active = tabs.indexOf(active);
  return layout;
}

// A filtered tab replaces an open tab with the same route and the same
// filter keys, so clicking through days or tags retargets one tab instead
// of adding one per click.
export function openTab(layout: Layout, route: string, extra: Partial<Tab> = {}) {
  const keys = extra.filter ? Object.keys(extra.filter).sort().join() : null;
  const existing = keys === null ? -1 : layout.tabs.findIndex((t) => t.route === route && t.filter && Object.keys(t.filter).sort().join() === keys);
  if (existing >= 0) {
    layout.tabs[existing] = { route, ...extra };
    layout.active = existing;
  } else {
    layout.tabs.push({ route, ...extra });
    layout.active = layout.tabs.length - 1;
  }
  return layout;
}

export function closeTab(layout: Layout, index: number) {
  if (layout.tabs.length === 1) {
    layout.tabs[0] = { route: "today" };
    layout.active = 0;
    return layout;
  }
  layout.tabs.splice(index, 1);
  layout.active = Math.min(layout.active > index ? layout.active - 1 : layout.active, layout.tabs.length - 1);
  return layout;
}
