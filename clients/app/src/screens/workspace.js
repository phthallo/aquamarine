import { h, replace, attempt, debounce } from "../dom.js";
import { normalizeLayout, leaves, nodeHidden, dockWidget, addWidget, removeWidget, moveWidget, resizeSplit, toggleLeaf, moveTab, openTab as openTabIn, closeTab as closeTabIn } from "../layout.js";
import { WIDGETS, widgetByKind, widgetTitle, pickRecord } from "./widgets.js";
import { draggable, dropTarget, bridgeTaskDrag } from "../dnd.js";

// JSON with sorted keys, so a layout read back from the server (which does
// not keep key order) compares equal to the one in memory.
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
const TAB_NAMES = { today: "Today", inbox: "Inbox", tasks: "Tasks", routines: "Routines", pages: "Pages", settings: "Settings" };
// The band along each edge of a pane that splits it on a drop, as a share
// of the pane; the rest of the pane adds a tab. Below `SMALL` the band is
// too thin to aim for and the preview is a line on the edge instead.
const EDGE = 0.2;
const SMALL = 100;

// Where a drop at (x, y) over `rect` lands: left, right, top, bottom or center.
export function zoneAt(rect, x, y) {
  const px = (x - rect.left) / rect.width;
  const py = (y - rect.top) / rect.height;
  if (px < EDGE) return "left";
  if (px > 1 - EDGE) return "right";
  if (py < EDGE) return "top";
  if (py > 1 - EDGE) return "bottom";
  return "center";
}

// The content column: a tree of splits around the main view, each leaf a
// stack of widget tabs, with the whole arrangement saved as the workspace's
// `layout` preference. The shell builds screens; this module decides where
// they go and which tab they belong to. Dropping on a leaf's edge splits
// it; dropping on its middle adds a tab.
export function workspace(store, nav, { onTabChange, restoreTab = false }) {
  const main = h("div.main");
  const strip = h("div.tabs");
  const el = h("div.workspace");
  let layout = normalizeLayout(store.preferences.layout);
  // Edits not yet on the server; a sync must not overwrite them.
  let dirty = false;
  // Before the first sync the layout is a placeholder and must not be saved
  // over the real one.
  let synced = store.me != null;
  let route = "";
  // Until the first route is reported with a saved layout in hand, the
  // saved active tab wins over the shell's default route.
  let restore = restoreTab;
  // Built widgets and their title elements, by widget record.
  const built = new Map();

  const persist = debounce(() => {
    if (!synced) return;
    const snapshot = JSON.parse(JSON.stringify(layout));
    dirty = false;
    attempt(() => store.updatePreferences({ layout: snapshot }));
  }, 400);
  function save() {
    dirty = true;
    persist();
  }

  function changed({ structure = false } = {}) {
    save();
    structure ? drawTree() : updateWidgets();
    drawTabs();
  }

  // What the active tab shows, for widgets that follow the open note.
  const view = () => {
    const [head, id] = route.split("/");
    return { route, pageId: head === "page" && id !== "new" ? id : null };
  };

  const tools = {
    openTab: (path, extra = {}) => {
      openTabIn(layout, path, extra);
      changed();
      onTabChange();
    },
    save
  };

  function drawTabs() {
    const list = h("div.tab-list", { role: "tablist" }, layout.tabs.map((tab, i) => h("button.tab", {
      role: "tab",
      "aria-selected": i === layout.active ? "true" : "false",
      onclick: () => activate(i),
      onauxclick: (e) => { if (e.button === 1) closeTab(i); },
      ...draggable({ type: "tab", index: i }, tabName(tab))
    }, [
      h("span.label", tabName(tab)),
      h("span.close", { role: "button", "aria-label": "Close tab", onclick: (e) => { e.stopPropagation(); closeTab(i); } }, "×")
    ])));
    replace(strip,
      list,
      h("button.icon-btn", { "aria-label": "New tab", title: "New tab (Ctrl T)", onclick: () => tools.openTab(store.pref("start_page") || "today") }, "+"),
      h("span.spacer"),
      h("button.icon-btn", { "aria-label": "Widgets", title: "Widgets", "aria-expanded": tray.hidden ? "false" : "true", onclick: (e) => { e.stopPropagation(); toggleTray(); } }, "▣"),
      tray
    );
    listTarget(list, ".tab", acceptsTab, dropOnTabs);
    if (!tray.hidden) drawTray();
  }

  // A horizontal list of tabs as a drop target: the insertion point comes
  // from the pointer against each tab's middle and is marked on that tab.
  function listTarget(list, selector, accepts, drop) {
    const indexAt = (e) => {
      const items = [...list.querySelectorAll(selector)];
      const i = items.findIndex((t) => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
      return i < 0 ? items.length : i;
    };
    const clear = () => { for (const t of list.querySelectorAll(".drop-before, .drop-after")) t.classList.remove("drop-before", "drop-after"); };
    dropTarget(list, {
      accepts,
      over: (p, e) => {
        clear();
        const i = indexAt(e);
        const items = list.querySelectorAll(selector);
        (items[i] || items[items.length - 1])?.classList.add(items[i] ? "drop-before" : "drop-after");
      },
      leave: clear,
      drop: (p, e) => drop(p, indexAt(e))
    });
  }

  // The main view's tab strip takes a tab to reorder, a note to open, and a
  // widget that has a route.
  function acceptsTab(p) {
    return p.type === "tab" || p.type === "page" || (p.type === "widget" && !!routeFor(widgetOf(p)));
  }
  function dropOnTabs(p, at) {
    if (p.type === "tab") {
      moveTab(layout, p.index, at);
      changed();
    } else if (p.type === "page") {
      openTabIn(layout, `page/${p.page_id}`);
      changed();
      onTabChange();
    } else if (p.type === "widget") {
      const widget = widgetOf(p);
      const route = routeFor(widget);
      if (!route) return;
      removeWidget(layout, p.leaf, p.index);
      openTabIn(layout, route, widget.kind === "tasks" && widget.filter ? { filter: widget.filter } : {});
      changed({ structure: true });
      onTabChange();
    }
  }

  const widgetOf = (p) => p.leaf?.widgets[p.index];
  function routeFor(widget) {
    if (!widget) return null;
    if (widget.kind === "note" && widget.page_id) return `page/${widget.page_id}`;
    if (widget.kind === "tasks") return `tasks/${widget.view || "list"}`;
    return null;
  }
  function widgetFromRoute(tab) {
    if (!tab) return null;
    const [head, id] = tab.route.split("/");
    if (head === "page" && id && id !== "new") return { kind: "note", page_id: id };
    if (head === "tasks") return { kind: "tasks", view: id || "list", ...(tab.filter ? { filter: tab.filter } : {}) };
    return null;
  }

  // What a drop would add: a widget record, or null when the payload has
  // no widget form. A tray kind that needs a record is resolved on drop.
  function widgetFor(p) {
    if (p.type === "widget") return widgetOf(p);
    if (p.type === "page") return { kind: "note", page_id: p.page_id };
    if (p.type === "task") return { kind: "task", task_id: p.task_id || "pending" };
    if (p.type === "tab") return widgetFromRoute(layout.tabs[p.index]);
    if (p.type === "kind") return widgetByKind(p.kind) ? { kind: p.kind } : null;
    return null;
  }
  // `reorder` is the leaf's own tab list, where a widget may move within its leaf.
  function accepts(node, zone, p, reorder = false) {
    // A sync during the drag may have replaced the tree the payload points into.
    if (p.type === "widget" && !leaves(layout).includes(p.leaf)) return false;
    if (node.type === "main" && zone === "center") return p.type === "page" || (p.type === "widget" && !!routeFor(widgetOf(p)));
    if (p.type === "widget" && zone === "center" && p.leaf === node && !reorder) return false;
    // Splitting a leaf with its only widget on its own edge changes nothing.
    if (p.type === "widget" && zone !== "center" && p.leaf === node && node.widgets.length === 1) return false;
    return !!widgetFor(p);
  }
  async function drop(node, zone, p, at) {
    if (!accepts(node, zone, p, at != null)) return;
    if (node.type === "main" && zone === "center") return dropOnTabs(p, layout.tabs.length);
    const target = zone === "center" ? { leaf: node, at } : { node, side: zone };
    await place(p, target);
  }
  async function place(p, target) {
    if (p.type === "widget") {
      moveWidget(layout, p.leaf, p.index, target);
    } else {
      const widget = widgetFor(p);
      if (!widget) return;
      if (p.type === "task" && !p.task_id) return;
      if (p.type === "kind" && widgetByKind(p.kind).needs) {
        const picked = await pickRecord(store, widgetByKind(p.kind).needs);
        if (!picked) return;
        Object.assign(widget, picked);
      }
      if (p.type === "tab") closeTabIn(layout, p.index);
      if (target.leaf) addWidget(layout, target.leaf, widget, target.at);
      else dockWidget(layout, widget, target.node, target.side);
    }
    changed({ structure: true });
    if (p.type === "tab") onTabChange();
  }

  const tray = h("div.tray", { hidden: true });
  function toggleTray() {
    tray.hidden = !tray.hidden;
    drawTabs();
  }
  function drawTray() {
    const chip = (text, attrs) => h("button.chip-btn", attrs, text);
    const hidden = leaves(layout).filter((n) => n.type === "leaf" && n.hidden);
    replace(tray,
      h("div.tray-row", WIDGETS.map((def) => chip(def.name, {
        title: "Drag anywhere, or click to add on the right",
        onclick: () => place({ type: "kind", kind: def.kind }, { node: layout.root, side: "right" }),
        ...draggable({ type: "kind", kind: def.kind }, def.name)
      }))),
      h("div.tray-row", hidden.map((leaf) => chip(`Show ${widgetTitle(store, leaf.widgets[leaf.active])}`, {
        onclick: () => { toggleLeaf(layout, leaf, false); changed({ structure: true }); }
      })))
    );
  }
  document.addEventListener("click", (e) => {
    if (!tray.hidden && !strip.contains(e.target)) toggleTray();
  });

  function tabName(tab) {
    const [head, id] = tab.route.split("/");
    if (head === "page") return id === "new" ? "New note" : store.pages.get(id)?.title || "Note";
    if (head === "routines" && id) return store.routines.get(id)?.name || "Routine";
    if (head === "tasks") {
      const tag = tab.filter?.tag;
      return tag ? `#${tag}` : tab.filter?.from ? tab.filter.from : TAB_NAMES.tasks;
    }
    return TAB_NAMES[head] || head;
  }

  function activate(i) {
    if (i === layout.active) return;
    layout.active = i;
    changed();
    onTabChange();
  }

  function closeTab(i) {
    closeTabIn(layout, i);
    changed();
    onTabChange();
  }

  // A node's body as a drop target. The pointer's place over it picks the
  // zone, and an overlay previews the half the new leaf would take, or the
  // whole body for a tab.
  function dropBody(node, body) {
    const overlay = h("div.drop-overlay", { hidden: true });
    body.append(overlay);
    let zone = null;
    dropTarget(body, {
      accepts: (p) => !!widgetFor(p) || (node.type === "main" && p.type === "page"),
      over: (p, e) => {
        const rect = body.getBoundingClientRect();
        zone = zoneAt(rect, e.clientX, e.clientY);
        // The main view's middle only takes what can be a tab; a widget
        // dropped there docks on the right, as a click in the tray does.
        if (node.type === "main" && zone === "center" && !accepts(node, zone, p)) zone = "right";
        if (!accepts(node, zone, p)) { zone = null; overlay.hidden = true; return; }
        overlay.hidden = false;
        overlay.className = `drop-overlay ${zone}${Math.min(rect.width, rect.height) < SMALL ? " line" : ""}`;
      },
      leave: () => { zone = null; overlay.hidden = true; },
      drop: (p) => { if (zone) drop(node, zone, p); }
    });
    return body;
  }

  function drawTree() {
    for (const w of built.values()) w.dispose?.();
    built.clear();
    replace(el, render(layout.root));
    el.classList.toggle("has-toc", leaves(layout).some((n) => n.type === "leaf" && !n.hidden && n.widgets.some((w) => w.kind === "toc")));
  }

  function render(node) {
    if (node.type === "main") {
      return h("div.leaf.main-leaf", [strip, dropBody(node, h("div.leaf-body", main))]);
    }
    if (node.type === "leaf") return renderLeaf(node);
    const shown = node.children.filter((c) => !nodeHidden(c));
    if (shown.length === 1) return render(shown[0]);
    const parts = [];
    const tracks = [];
    // Shares are saved for every child, hidden ones included; the shown ones
    // must sum to 1, or fr tracks below 1 in total leave the rest empty.
    const total = shown.reduce((sum, c) => sum + node.sizes[node.children.indexOf(c)], 0) || 1;
    shown.forEach((child, i) => {
      if (i) {
        const before = shown[i - 1];
        parts.push(h("div.divider", {
          class: node.dir === "row" ? "v" : "h",
          role: "separator",
          "aria-orientation": node.dir === "row" ? "vertical" : "horizontal",
          onpointerdown: (e) => startResize(e, node, node.children.indexOf(before), node.children.indexOf(child))
        }));
        tracks.push("auto");
      }
      parts.push(render(child));
      tracks.push(track(node.sizes[node.children.indexOf(child)] / total));
    });
    const splitEl = h("div.split", { dataset: { dir: node.dir } }, parts);
    splitEl.style[node.dir === "row" ? "gridTemplateColumns" : "gridTemplateRows"] = tracks.join(" ");
    return splitEl;
  }

  // A plain `fr` track cannot shrink below its content; the leaf scrolls instead.
  const track = (size) => `minmax(0, ${Number(size.toFixed(4))}fr)`;

  function renderLeaf(leaf) {
    const widget = leaf.widgets[leaf.active];
    const def = widgetByKind(widget.kind);
    const made = def ? def.build(store, nav, widget, view, tools) : { el: h("div.empty", "Unknown widget") };
    const titles = new Map();
    const tabs = h("div.wtabs", { role: "tablist" }, leaf.widgets.map((w, index) => {
      const title = h("span.title", widgetTitle(store, w));
      titles.set(w, title);
      return h("button.wtab", {
        role: "tab",
        "aria-selected": index === leaf.active ? "true" : "false",
        title: "Drag to move. Shift+arrows dock it to an edge of the screen.",
        onclick: () => { if (leaf.active !== index) { leaf.active = index; changed({ structure: true }); } },
        onkeydown: (e) => widgetKeys(e, leaf, index),
        ...draggable({ type: "widget", leaf, index }, () => widgetTitle(store, w))
      }, [
        title,
        h("span.close", { role: "button", "aria-label": "Remove", title: "Remove", onclick: (e) => { e.stopPropagation(); removeWidget(layout, leaf, index); changed({ structure: true }); } }, "×")
      ]);
    }));
    listTarget(tabs, ".wtab", (p) => accepts(leaf, "center", p, true), (p, at) => drop(leaf, "center", p, at));
    built.set(widget, { ...made, titles });
    return h("section.leaf", { "data-kind": widget.kind, class: leaf.widgets.length > 1 ? "many" : "" }, [
      h("header.leaf-head", [
        tabs,
        h("button.icon-btn", { "aria-label": "Hide", title: "Hide (show again from the widget tray)", onclick: () => { toggleLeaf(layout, leaf, true); changed({ structure: true }); } }, "–")
      ]),
      dropBody(leaf, h("div.leaf-body", made.el))
    ]);
  }

  function updateWidgets() {
    for (const w of built.values()) {
      w.update?.();
      for (const [widget, title] of w.titles) title.textContent = widgetTitle(store, widget);
    }
  }

  // Arrow keys on a widget tab walk the widget tabs; with Shift they dock
  // the widget to that edge of the screen, as a leaf of its own.
  function widgetKeys(e, leaf, index) {
    const side = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" }[e.key];
    if (!side) return;
    e.preventDefault();
    if (!e.shiftKey) {
      const tabs = [...el.querySelectorAll(".wtab")];
      const step = side === "top" || side === "left" ? -1 : 1;
      tabs[(tabs.indexOf(e.currentTarget) + step + tabs.length) % tabs.length]?.focus();
      return;
    }
    const widget = moveWidget(layout, leaf, index, { node: layout.root, side });
    changed({ structure: true });
    [...el.querySelectorAll(".wtab")].find((t) => built.get(widget)?.titles.get(widget) === t.firstChild)?.focus();
  }

  // Drags the divider between children `a` and `b` of a split.
  function startResize(e, split, a, b) {
    e.preventDefault();
    const divider = e.currentTarget;
    const splitEl = divider.parentElement;
    const row = split.dir === "row";
    const total = row ? splitEl.clientWidth : splitEl.clientHeight;
    const start = { x: e.clientX, y: e.clientY, a: split.sizes[a], b: split.sizes[b] };
    divider.setPointerCapture(e.pointerId);
    divider.classList.add("dragging");
    const move = (ev) => {
      if (!total) return;
      const delta = (row ? ev.clientX - start.x : ev.clientY - start.y) / total;
      split.sizes[a] = start.a;
      split.sizes[b] = start.b;
      resizeSplit(layout, split, a, delta, b);
      const tracks = [];
      split.children.forEach((c, i) => { if (nodeHidden(c)) return; if (tracks.length) tracks.push("auto"); tracks.push(track(split.sizes[i])); });
      splitEl.style[row ? "gridTemplateColumns" : "gridTemplateRows"] = tracks.join(" ");
    };
    const up = () => {
      divider.classList.remove("dragging");
      divider.removeEventListener("pointermove", move);
      divider.removeEventListener("pointerup", up);
      divider.removeEventListener("pointercancel", up);
      save();
    };
    divider.addEventListener("pointermove", move);
    divider.addEventListener("pointerup", up);
    divider.addEventListener("pointercancel", up);
  }

  drawTree();
  drawTabs();
  bridgeTaskDrag(el);

  return {
    el,
    main,
    get layout() { return layout; },
    get activeTab() { return layout.tabs[layout.active]; },
    // The shell reports where the active tab went.
    setRoute(path) {
      route = path;
      const tab = layout.tabs[layout.active];
      if (restore && synced) {
        restore = false;
        if (tab.route !== path) {
          nav.go(tab.route);
          return;
        }
      }
      if (tab.route !== path) {
        tab.route = path;
        delete tab.filter;
        save();
      }
      drawTabs();
      updateWidgets();
    },
    // A tab with a local filter reports its edits here instead of through the hash.
    setTabFilter(filter) {
      layout.tabs[layout.active].filter = filter;
      save();
      drawTabs();
    },
    setTabRoute(path) {
      route = path;
      layout.tabs[layout.active].route = path;
      save();
      drawTabs();
    },
    openTab: tools.openTab,
    closeActive: () => closeTab(layout.active),
    update() {
      const fromServer = normalizeLayout(store.preferences.layout);
      if (!synced && store.me) {
        // First sync: take the saved layout and put the open route in its active tab.
        synced = true;
        dirty = false;
        layout = fromServer;
        const tab = layout.tabs[layout.active];
        if (route && tab.route !== route) {
          if (restore) {
            nav.go(tab.route);
          } else {
            tab.route = route;
            delete tab.filter;
            save();
          }
        }
        restore = false;
        drawTree();
      } else if (!dirty && stable(fromServer) !== stable(layout)) {
        layout = fromServer;
        drawTree();
      }
      drawTabs();
      updateWidgets();
    },
    shortcut(e) {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "t") { e.preventDefault(); tools.openTab(store.pref("start_page") || "today"); return true; }
      if (mod && e.key === "w") { e.preventDefault(); closeTab(layout.active); return true; }
      if (mod && e.key === "Tab") { e.preventDefault(); activate((layout.active + (e.shiftKey ? -1 : 1) + layout.tabs.length) % layout.tabs.length); return true; }
      return false;
    }
  };
}
