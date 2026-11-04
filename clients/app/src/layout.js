// The workspace layout: the tabs in the middle and the widgets docked on
// each side. Plain data, saved as the `layout` preference, changed only
// through these functions so every client reads the same shape.

export const SIDES = ["left", "top", "bottom", "right"];
const DEFAULT_SIZE = { left: 260, right: 260, top: 200, bottom: 200 };
const MIN_SIZE = 120;

export function emptyLayout() {
  return {
    tabs: [{ route: "today" }],
    active: 0,
    panes: Object.fromEntries(SIDES.map((side) => [side, { widgets: [], size: DEFAULT_SIZE[side], hidden: false }]))
  };
}

export function normalizeLayout(raw) {
  const out = emptyLayout();
  if (!raw || typeof raw !== "object") return out;
  if (Array.isArray(raw.tabs) && raw.tabs.length) {
    out.tabs = raw.tabs.filter((t) => t && typeof t.route === "string").map((t) => ({ route: t.route, ...(t.filter ? { filter: t.filter } : {}) }));
    if (!out.tabs.length) out.tabs = [{ route: "today" }];
  }
  out.active = Math.min(Math.max(0, Number(raw.active) || 0), out.tabs.length - 1);
  for (const side of SIDES) {
    const pane = raw.panes?.[side];
    if (!pane) continue;
    out.panes[side] = {
      widgets: (Array.isArray(pane.widgets) ? pane.widgets : []).filter((w) => w && typeof w.kind === "string").map((w) => ({ ...w })),
      size: Math.max(MIN_SIZE, Number(pane.size) || DEFAULT_SIZE[side]),
      hidden: pane.hidden === true
    };
  }
  return out;
}

// `at` is the position within the side; the end when omitted.
export function addWidget(layout, side, widget, at) {
  const widgets = layout.panes[side].widgets;
  widgets.splice(at == null ? widgets.length : Math.min(Math.max(0, at), widgets.length), 0, widget);
  layout.panes[side].hidden = false;
  return layout;
}

export function removeWidget(layout, side, index) {
  layout.panes[side].widgets.splice(index, 1);
  return layout;
}

export function moveWidget(layout, from, index, to, at) {
  const [widget] = layout.panes[from].widgets.splice(index, 1);
  if (!widget) return layout;
  if (from === to && at != null && at > index) at -= 1;
  return addWidget(layout, to, widget, at);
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

export function resizePane(layout, side, size) {
  layout.panes[side].size = Math.max(MIN_SIZE, Math.round(size));
  return layout;
}

export function togglePane(layout, side, hidden = !layout.panes[side].hidden) {
  layout.panes[side].hidden = hidden;
  return layout;
}

// A side shows when it has widgets and is not hidden.
export function paneOpen(layout, side) {
  const pane = layout.panes[side];
  return pane.widgets.length > 0 && !pane.hidden;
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
