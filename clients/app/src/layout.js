// The workspace layout: the tabs on the main view and a tree of splits
// around it, each leaf holding one or more widgets as tabs. Plain data,
// saved as the `layout` preference, changed only through these functions
// so every client reads the same shape. Nodes are passed by reference;
// the tree is small enough that parents are found by walking it.
//
// node = { type: "split", dir: "row" | "col", children: [node], sizes: [fraction] }
//      | { type: "main" }
//      | { type: "leaf", widgets: [widget], active: 0, hidden?: true }

const MIN_SHARE = 0.08;
// A leaf docked beside an existing row of panes takes this much of it at
// most, so the main view is not halved by every dock.
const DOCK_SHARE = 0.3;

export function emptyLayout() {
  return { tabs: [{ route: "today" }], active: 0, root: { type: "main" } };
}

export function normalizeLayout(raw) {
  const out = emptyLayout();
  if (!raw || typeof raw !== "object") return out;
  if (Array.isArray(raw.tabs) && raw.tabs.length) {
    out.tabs = raw.tabs.filter((t) => t && typeof t.route === "string").map((t) => ({ route: t.route, ...(t.filter ? { filter: t.filter } : {}) }));
    if (!out.tabs.length) out.tabs = [{ route: "today" }];
  }
  out.active = Math.min(Math.max(0, Number(raw.active) || 0), out.tabs.length - 1);
  const root = raw.root ? normalizeNode(raw.root) : raw.panes ? fromPanes(raw.panes) : null;
  if (root && countMain(root) === 1) out.root = root;
  return out;
}

function normalizeNode(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.type === "main") return { type: "main" };
  if (raw.type === "leaf") {
    const widgets = (Array.isArray(raw.widgets) ? raw.widgets : []).filter((w) => w && typeof w.kind === "string").map((w) => ({ ...w }));
    if (!widgets.length) return null;
    const leaf = { type: "leaf", widgets, active: Math.min(Math.max(0, Number(raw.active) || 0), widgets.length - 1) };
    if (raw.hidden === true) leaf.hidden = true;
    return leaf;
  }
  if (raw.type === "split" && Array.isArray(raw.children)) {
    const children = [];
    const sizes = [];
    raw.children.forEach((c, i) => {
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
function fromPanes(panes) {
  const leaf = (side) => {
    const pane = panes[side];
    const widgets = (Array.isArray(pane?.widgets) ? pane.widgets : []).filter((w) => w && typeof w.kind === "string").map((w) => ({ ...w }));
    if (!widgets.length) return null;
    return { type: "leaf", widgets, active: 0, ...(pane.hidden ? { hidden: true } : {}) };
  };
  const part = (side, across) => Math.min(0.4, Math.max(MIN_SHARE, (Number(panes[side]?.size) || 240) / across));
  let node = { type: "main" };
  const top = leaf("top");
  const bottom = leaf("bottom");
  if (top || bottom) {
    node = { type: "split", dir: "col", children: [top, node, bottom].filter(Boolean), sizes: share([top ? part("top", 800) : 0, 1, bottom ? part("bottom", 800) : 0].filter(Boolean)) };
  }
  const left = leaf("left");
  const right = leaf("right");
  if (left || right) {
    node = { type: "split", dir: "row", children: [left, node, right].filter(Boolean), sizes: share([left ? part("left", 1200) : 0, 1, right ? part("right", 1200) : 0].filter(Boolean)) };
  }
  return node;
}

function share(sizes) {
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return sizes.map((s) => s / total);
}

function countMain(node) {
  if (node.type === "main") return 1;
  if (node.type === "split") return node.children.reduce((n, c) => n + countMain(c), 0);
  return 0;
}

export function parentOf(layout, node, from = layout.root) {
  if (from.type !== "split") return null;
  if (from.children.includes(node)) return from;
  for (const c of from.children) {
    const found = parentOf(layout, node, c);
    if (found) return found;
  }
  return null;
}

// Every leaf and the main view, in reading order.
export function leaves(layout, node = layout.root, out = []) {
  if (node.type === "split") node.children.forEach((c) => leaves(layout, c, out));
  else out.push(node);
  return out;
}

export function mainNode(layout) {
  return leaves(layout).find((n) => n.type === "main");
}

export function nodeHidden(node) {
  if (node.type === "leaf") return node.hidden === true;
  if (node.type === "split") return node.children.every(nodeHidden);
  return false;
}

// Splits `node` on `side`, giving half of its space to a new leaf holding
// `widget`. A split in the same direction gains a sibling instead of a
// nested split. Returns the new leaf.
export function dockWidget(layout, widget, node, side) {
  const leaf = { type: "leaf", widgets: [widget], active: 0 };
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
    const take = node.type === "main" ? Math.min(DOCK_SHARE, parent.sizes[i] / 2) : parent.sizes[i] / 2;
    parent.sizes[i] -= take;
    parent.children.splice(before ? i : i + 1, 0, leaf);
    parent.sizes.splice(before ? i : i + 1, 0, take);
    return leaf;
  }
  const split = { type: "split", dir, children: before ? [leaf, node] : [node, leaf], sizes: [0.5, 0.5] };
  if (parent) parent.children[parent.children.indexOf(node)] = split;
  else layout.root = split;
  return leaf;
}

// Adds a widget as a tab of `leaf` at `at` (the end when omitted) and shows it.
export function addWidget(layout, leaf, widget, at) {
  const i = at == null ? leaf.widgets.length : Math.min(Math.max(0, at), leaf.widgets.length);
  leaf.widgets.splice(i, 0, widget);
  leaf.active = i;
  delete leaf.hidden;
  return widget;
}

// Takes a widget out of its leaf; an emptied leaf leaves the tree and a
// split left with one child collapses into it.
export function removeWidget(layout, leaf, index) {
  const [widget] = leaf.widgets.splice(index, 1);
  if (!leaf.widgets.length) removeNode(layout, leaf);
  else leaf.active = Math.min(leaf.active, leaf.widgets.length - 1);
  return widget;
}

function removeNode(layout, node) {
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
export function moveWidget(layout, from, index, target) {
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

// Moves the divider between children `a` and `b` of a split by a share of
// the split's size. `b` is the next child unless a hidden one lies between.
export function resizeSplit(layout, split, a, delta, b = a + 1) {
  const d = Math.max(MIN_SHARE - split.sizes[a], Math.min(split.sizes[b] - MIN_SHARE, delta));
  split.sizes[a] += d;
  split.sizes[b] -= d;
  return split;
}

export function toggleLeaf(layout, leaf, hidden = !leaf.hidden) {
  if (hidden) leaf.hidden = true;
  else delete leaf.hidden;
  return leaf;
}

export function moveTab(layout, from, to) {
  const tabs = layout.tabs;
  if (from === to || from < 0 || from >= tabs.length) return layout;
  const active = tabs[layout.active];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(Math.min(Math.max(0, to > from ? to - 1 : to), tabs.length), 0, tab);
  layout.active = tabs.indexOf(active);
  return layout;
}

export function openTab(layout, route, extra = {}) {
  layout.tabs.push({ route, ...extra });
  layout.active = layout.tabs.length - 1;
  return layout;
}

export function closeTab(layout, index) {
  if (layout.tabs.length === 1) {
    layout.tabs[0] = { route: "today" };
    layout.active = 0;
    return layout;
  }
  layout.tabs.splice(index, 1);
  layout.active = Math.min(layout.active > index ? layout.active - 1 : layout.active, layout.tabs.length - 1);
  return layout;
}
