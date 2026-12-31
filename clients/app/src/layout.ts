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
  // The task list widget shows one of the Lists views, `view`, in place
  // of its simple list.
  detailed?: boolean;
  // The task list widget's Mine / Everyone in a shared workspace.
  owner?: "mine" | "everyone";
  // The Notes screen's Gallery / List in a pane.
  notes_view?: "gallery" | "list";
  // The calendar widget's view and the calendar settings it keeps apart
  // from the calendar screen's.
  calendar?: { mode?: "month" | "day" | "three" | "week"; fit?: boolean; rolling?: boolean; zone?: string };
  // The links widget's graph shows two steps out.
  depth?: 2;
  // The saved view the Saved view widget shows, and its own display, sort
  // and filter over the saved view's.
  view_id?: string;
  view_patch?: Record<string, unknown>;
  // The AI chat widget's conversation.
  conversation?: string;
}

export interface Tab {
  route: string;
  filter?: Record<string, unknown>;
}

// How a pane docked into a split took its room, so closing it can give the
// room back: `before` and `after` are the split's sizes around the insert,
// and `from` is the sibling it took from (-1 the one before it, 1 the one
// after it, 0 every sibling in proportion). It belongs to the node's place
// in the split, so a split that wraps the node takes it over.
export interface Dock { from: -1 | 0 | 1; before: number[]; after: number[] }

export interface MainNode { type: "main" }
export interface LeafNode { type: "leaf"; widgets: Widget[]; active: number; dock?: Dock }
export interface SplitNode { type: "split"; dir: "row" | "col"; children: LayoutNode[]; sizes: number[]; dock?: Dock }
export type LayoutNode = MainNode | LeafNode | SplitNode;

export interface Layout {
  tabs: Tab[];
  active: number;
  root: LayoutNode;
}

export type Side = "left" | "right" | "top" | "bottom";

// Where a widget goes: a place in a leaf's tab row, or a side of a node to split.
export type Target =
  | { leaf: LeafNode; at?: number | null | undefined; node?: undefined; side?: undefined }
  | { node: LayoutNode; side: Side; leaf?: undefined; at?: undefined };

// A leaf docked on the edge of a whole row of panes takes this much of it
// at most; dropped on a single pane it takes half of that pane.
const DOCK_SHARE = 0.3;

// One object for every layout: panes are drawn by node, so a new main node
// would take the open screen out of the document and reload its frames.
const MAIN: MainNode = { type: "main" };

export function emptyLayout(): Layout {
  return { tabs: [{ route: "today" }], active: 0, root: MAIN };
}

// Text typed in a Lists filter bar lasts for the visit, so a saved layout
// opens without it. A Task list widget keeps its own.
export const withoutText = (route: string | undefined, filter: any) =>
  (filter?.text && route?.split("/")[0] === "tasks" ? { ...filter, text: "" } : filter);

export function normalizeLayout(raw: unknown): Layout {
  const out = emptyLayout();
  if (!raw || typeof raw !== "object") return out;
  const data = raw as Record<string, any>;
  if (Array.isArray(data.tabs) && data.tabs.length) {
    out.tabs = data.tabs.filter((t: any) => t && typeof t.route === "string").map((t: any) => {
      const merged = currentRoute(t.route);
      const filter = merged.filter || withoutText(merged.route, t.filter);
      return { route: merged.route, ...(filter ? { filter } : {}) };
    });
    if (!out.tabs.length) out.tabs = [{ route: "today" }];
  }
  out.active = Math.min(Math.max(0, Number(data.active) || 0), out.tabs.length - 1);
  const root = data.root ? normalizeNode(data.root) : null;
  if (root && countMain(root) === 1) out.root = root;
  return out;
}

function normalizeWidgets(raw: unknown): Widget[] {
  return (Array.isArray(raw) ? raw : []).filter((w) => w && typeof w.kind === "string").map((w) => ({ ...w, ...(w.filter && { filter: withoutText(w.route, w.filter) }) }));
}

function normalizeNode(raw: any): LayoutNode | null {
  if (!raw || typeof raw !== "object") return null;
  if (raw.type === "main") return MAIN;
  if (raw.type === "leaf") {
    const widgets = normalizeWidgets(raw.widgets);
    if (!widgets.length) return null;
    return withDock({ type: "leaf", widgets, active: Math.min(Math.max(0, Number(raw.active) || 0), widgets.length - 1) }, raw.dock);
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
    const split: SplitNode = { type: "split", dir: raw.dir === "col" ? "col" : "row", children, sizes: share(sizes) };
    // A child dropped as malformed leaves its siblings' records the wrong length.
    for (const child of children) if (child.type !== "main" && child.dock && child.dock.after.length !== children.length) delete child.dock;
    return withDock(split, raw.dock);
  }
  return null;
}

function withDock<T extends LeafNode | SplitNode>(node: T, raw: any): T {
  const sizes = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "number" && s > 0);
  if (raw && [-1, 0, 1].includes(raw.from) && sizes(raw.before) && sizes(raw.after) && raw.after.length === raw.before.length + 1) {
    node.dock = { from: raw.from, before: [...raw.before], after: [...raw.after] };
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

const IDENTITY = ["kind", "page_id", "task_id", "routine_id", "route", "view", "view_id"] as const;
export function sameWidget(a: Widget, b: Widget) {
  return IDENTITY.every((k) => (a[k] ?? null) === (b[k] ?? null)) && JSON.stringify(a.filter ?? null) === JSON.stringify(b.filter ?? null);
}

// Where a widget like `widget` is already open in a pane, or null.
export function findWidget(layout: Layout, widget: Widget): { leaf: LeafNode; index: number } | null {
  for (const leaf of leaves(layout)) {
    if (leaf.type !== "leaf") continue;
    const index = leaf.widgets.findIndex((w) => sameWidget(w, widget));
    if (index >= 0) return { leaf, index };
  }
  return null;
}

// Splits `node` on `side`, giving half of its space to a new leaf holding
// `widget`. A split in the same direction gains a sibling of DOCK_SHARE
// instead of a nested split. Returns the new leaf, or `leaf` when given.
export function dockWidget(layout: Layout, widget: Widget, node: LayoutNode, side: Side, leaf: LeafNode = { type: "leaf", widgets: [widget], active: 0 }): LeafNode {
  const dir = side === "left" || side === "right" ? "row" : "col";
  const before = side === "left" || side === "top";
  const parent = parentOf(layout, node);
  if (node.type === "split" && node.dir === dir) {
    const was = [...node.sizes];
    const take = Math.min(DOCK_SHARE, 1 / (node.sizes.length + 1));
    node.sizes = node.sizes.map((s) => s * (1 - take));
    if (before) { node.children.unshift(leaf); node.sizes.unshift(take); } else { node.children.push(leaf); node.sizes.push(take); }
    leaf.dock = { from: 0, before: was, after: [...node.sizes] };
    return leaf;
  }
  if (parent && parent.dir === dir) {
    const was = [...parent.sizes];
    const i = parent.children.indexOf(node);
    const take = parent.sizes[i] / 2;
    parent.sizes[i] -= take;
    parent.children.splice(before ? i : i + 1, 0, leaf);
    parent.sizes.splice(before ? i : i + 1, 0, take);
    leaf.dock = { from: before ? 1 : -1, before: was, after: [...parent.sizes] };
    return leaf;
  }
  const split: SplitNode = { type: "split", dir, children: before ? [leaf, node] : [node, leaf], sizes: [0.5, 0.5] };
  if (node.type !== "main" && node.dock) { split.dock = node.dock; delete node.dock; }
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

// Closes a pane with every widget in it.
export function closeLeaf(layout: Layout, leaf: LeafNode) {
  leaf.widgets.length = 0;
  removeNode(layout, leaf);
}

// The room of a removed node goes back where it came from: untouched since
// the node docked, the split gets its sizes from before back exactly;
// resized since, the sibling it took from gets its share. Otherwise, or with
// that sibling gone, every sibling grows in proportion.
function removeNode(layout: Layout, node: LayoutNode) {
  const parent = parentOf(layout, node);
  if (!parent) return;
  const i = parent.children.indexOf(node);
  const dock = node.type === "main" ? undefined : node.dock;
  if (dock) delete (node as LeafNode).dock;
  const donor = dock && dock.from !== 0 ? parent.children[i + dock.from] : undefined;
  if (dock && sameSizes(parent.sizes, dock.after)) {
    parent.children.splice(i, 1);
    parent.sizes = [...dock.before];
  } else {
    if (donor) parent.sizes[i + dock!.from] += parent.sizes[i];
    parent.children.splice(i, 1);
    parent.sizes.splice(i, 1);
    parent.sizes = share(parent.sizes);
  }
  if (parent.children.length === 1) {
    const only = parent.children[0];
    if (only.type !== "main") {
      delete only.dock;
      if (parent.dock) only.dock = parent.dock;
    }
    const grand = parentOf(layout, parent);
    if (grand) grand.children[grand.children.indexOf(parent)] = only;
    else layout.root = only;
  }
}

function sameSizes(a: number[], b: number[]) {
  return a.length === b.length && a.every((s, i) => Math.abs(s - b[i]) < 1e-6);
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
  const only = from.widgets.length === 1;
  if (target.side && target.node === from && only) return widget;
  // Taking the widget out can collapse the root into its other child.
  const whole = target.node === layout.root;
  // A pane that moves whole stays the same node, so its element stays too.
  if (target.side && only) removeNode(layout, from);
  else removeWidget(layout, from, index);
  if (target.leaf) return addWidget(layout, target.leaf, widget, target.at);
  dockWidget(layout, widget, whole ? layout.root : target.node, target.side, only ? from : undefined);
  return widget;
}

// The tree under `node` as it is now: the function answered puts it back,
// with the same nodes and widgets.
export function keep(node: LayoutNode): () => LayoutNode {
  if (node.type === "main") return () => node;
  const { dock } = node;
  let put: () => void;
  if (node.type === "leaf") {
    const { active } = node, widgets = [...node.widgets];
    put = () => {
      // The tab shown since stays shown where the tabs are the same ones.
      if (widgets.some((w, i) => w !== node.widgets[i]) || widgets.length !== node.widgets.length) node.active = active;
      node.widgets = [...widgets];
    };
  } else {
    const sizes = [...node.sizes], children = node.children.map(keep);
    put = () => {
      node.sizes = [...sizes];
      node.children = children.map((back) => back());
    };
  }
  return () => {
    put();
    if (dock) node.dock = dock;
    else delete node.dock;
    return node;
  };
}

// The least width and height of a pane, in pixels.
const LEAST = { main: [320, 180], leaf: [180, 120] } as const;
// The least room `node` takes, across (0) or down (1), with `gap` between panes.
export function least(node: LayoutNode, axis: 0 | 1, gap: number): number {
  if (node.type !== "split") return LEAST[node.type][axis];
  const each = node.children.map((c) => least(c, axis, gap));
  return (node.dir === "row") === !axis ? each.reduce((a, b) => a + b, gap * (each.length - 1)) : Math.max(...each);
}

// The shares a split is drawn with in `room` pixels, gaps left out. A child
// under its least takes from the others; `sizes` stays, so the panes are as
// they were once there is room. With too little for all, each gets a part of it.
export function fitted(split: SplitNode, room: number, gap: number): number[] {
  const need = split.children.map((c) => least(c, split.dir === "row" ? 0 : 1, gap));
  const sum = need.reduce((a, b) => a + b, 0);
  if (sum >= room) return need.map((n) => n / sum);
  // Each time round more of them are held at their least, until none is under it.
  let scale = room;
  for (let times = need.length; times--;) {
    let left = room, shares = 0;
    split.sizes.forEach((s, i) => { if (need[i] > s * scale) left -= need[i]; else shares += s; });
    scale = left / shares;
  }
  return split.sizes.map((s, i) => Math.max(need[i], s * scale) / room);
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

// Another tab that already shows `route` with no filter, or -1. Opening the
// route in the current tab switches to that tab instead of copying it.
export function tabShowing(layout: Layout, route: string) {
  return layout.tabs.findIndex((t, i) => i !== layout.active && t.route === route && !t.filter);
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
