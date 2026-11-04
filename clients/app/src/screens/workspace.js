import { h, replace, attempt, debounce } from "../dom.js";
import { SIDES, normalizeLayout, addWidget, removeWidget, moveWidget, moveTab, resizePane, togglePane, paneOpen, openTab as openTabIn, closeTab as closeTabIn } from "../layout.js";
import { WIDGETS, widgetByKind, widgetTitle, pickRecord } from "./widgets.js";
import { startDrag, endDrag, dragPayload } from "../dnd.js";

const SIDE_NAMES = { left: "Left", top: "Top", bottom: "Bottom", right: "Right" };

// JSON with sorted keys, so a layout read back from the server (which does
// not keep key order) compares equal to the one in memory.
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
const TAB_NAMES = { today: "Today", inbox: "Inbox", tasks: "Tasks", routines: "Routines", pages: "Pages", settings: "Settings" };

// The content column: a tab strip, the active tab's screen in the middle and
// widget panes docked on the four sides, with the whole arrangement saved as
// the workspace's `layout` preference. The shell builds screens; this
// module decides where they go and which tab they belong to.
export function workspace(store, nav, { onTabChange, restoreTab = false }) {
  const main = h("div.main");
  const strip = h("div.tabs");
  // Drop targets over the main view's edges, shown while a layout drag is on.
  const edges = h("div.drop-edges", SIDES.map((side) => h("div.zone", {
    class: side,
    ondragover: (e) => { if (acceptsWidget(e)) { e.preventDefault(); e.currentTarget.classList.add("over"); } },
    ondragleave: (e) => e.currentTarget.classList.remove("over"),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove("over"); dropWidget(e, side); }
  })));
  const el = h("div.workspace", [strip, main, edges]);
  const panes = {};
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
  const widgets = new Map();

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
    structure ? drawPanes() : updateWidgets();
    drawTabs();
    drawGrid();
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
    const list = h("div.tab-list", {
      role: "tablist",
      ondragover: (e) => { if (acceptsTab(e)) { e.preventDefault(); markTabDrop(list, e); } },
      ondragleave: (e) => { if (!list.contains(e.relatedTarget)) clearTabDrop(list); },
      ondrop: (e) => { e.preventDefault(); dropOnTabs(e, tabDropIndex(list, e)); clearTabDrop(list); }
    }, layout.tabs.map((tab, i) => h("button.tab", {
      role: "tab",
      draggable: true,
      "aria-selected": i === layout.active ? "true" : "false",
      onclick: () => activate(i),
      onauxclick: (e) => { if (e.button === 1) closeTab(i); },
      ondragstart: (e) => startDrag(e, { type: "tab", index: i }, tabName(tab)),
      ondragend: endDrag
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
    if (!tray.hidden) drawTray();
  }

  // Dropping onto the tab list: a tab reorders, a note opens, a widget
  // that has a route becomes a tab.
  function acceptsTab(e) {
    const p = dragPayload(e);
    return !!p && (p.type === "tab" || p.type === "page" || (p.type === "widget" && !!routeFor(widgetAt(p))));
  }
  function tabDropIndex(list, e) {
    const tabs = [...list.querySelectorAll(".tab")];
    const i = tabs.findIndex((t) => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
    return i < 0 ? tabs.length : i;
  }
  function markTabDrop(list, e) {
    clearTabDrop(list);
    const i = tabDropIndex(list, e);
    const tabs = list.querySelectorAll(".tab");
    (tabs[i] || tabs[tabs.length - 1])?.classList.add(tabs[i] ? "drop-before" : "drop-after");
  }
  function clearTabDrop(list) {
    for (const t of list.querySelectorAll(".drop-before, .drop-after")) t.classList.remove("drop-before", "drop-after");
  }
  function dropOnTabs(e, at) {
    const p = dragPayload(e);
    if (!p) return;
    if (p.type === "tab") {
      moveTab(layout, p.index, at);
      changed();
    } else if (p.type === "page") {
      openTabIn(layout, `page/${p.page_id}`);
      changed();
      onTabChange();
    } else if (p.type === "widget") {
      const widget = widgetAt(p);
      const route = routeFor(widget);
      if (!route) return;
      removeWidget(layout, p.side, p.index);
      openTabIn(layout, route, widget.kind === "tasks" && widget.filter ? { filter: widget.filter } : {});
      changed({ structure: true });
      onTabChange();
    }
  }

  const widgetAt = (p) => layout.panes[p.side]?.widgets[p.index];
  function routeFor(widget) {
    if (!widget) return null;
    if (widget.kind === "note" && widget.page_id) return `page/${widget.page_id}`;
    if (widget.kind === "tasks") return `tasks/${widget.view || "list"}`;
    return null;
  }

  // Dropping onto a pane or an edge: a widget moves, a note, task or
  // tab becomes a widget, a kind from the tray is added (after picking
  // its record when it needs one).
  function acceptsWidget(e) {
    const p = dragPayload(e);
    if (!p) return false;
    if (p.type === "tab") return !!widgetFromRoute(layout.tabs[p.index]);
    return true;
  }
  function widgetFromRoute(tab) {
    if (!tab) return null;
    const [head, id] = tab.route.split("/");
    if (head === "page" && id && id !== "new") return { kind: "note", page_id: id };
    if (head === "tasks") return { kind: "tasks", view: id || "list", ...(tab.filter ? { filter: tab.filter } : {}) };
    return null;
  }
  function dropWidget(e, side, at) {
    const p = dragPayload(e);
    if (p) place(p, side, at);
  }
  async function place(p, side, at) {
    if (p.type === "widget") {
      if (p.side === side && (at === p.index || at === p.index + 1)) return;
      moveWidget(layout, p.side, p.index, side, at);
    } else if (p.type === "page") {
      addWidget(layout, side, { kind: "note", page_id: p.page_id }, at);
    } else if (p.type === "task") {
      if (!p.task_id) return;
      addWidget(layout, side, { kind: "task", task_id: p.task_id }, at);
    } else if (p.type === "tab") {
      const widget = widgetFromRoute(layout.tabs[p.index]);
      if (!widget) return;
      closeTabIn(layout, p.index);
      addWidget(layout, side, widget, at);
      changed({ structure: true });
      onTabChange();
      return;
    } else if (p.type === "kind") {
      const def = widgetByKind(p.kind);
      if (!def) return;
      const widget = { kind: def.kind };
      if (def.needs) {
        const picked = await pickRecord(store, def.needs);
        if (!picked) return;
        Object.assign(widget, picked);
      }
      addWidget(layout, side, widget, at);
    }
    changed({ structure: true });
  }

  // Where in a pane a drop would go, from the pointer against each card's middle.
  function paneDropIndex(side, e) {
    const cards = [...panes[side].el.querySelectorAll(":scope > .widget")];
    const horizontal = side === "top" || side === "bottom";
    const i = cards.findIndex((c) => {
      const r = c.getBoundingClientRect();
      return horizontal ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
    });
    return i < 0 ? cards.length : i;
  }
  function markPaneDrop(side, e) {
    clearPaneDrop(side);
    const i = paneDropIndex(side, e);
    const cards = panes[side].el.querySelectorAll(":scope > .widget");
    panes[side].el.classList.add("over");
    if (cards[i]) cards[i].classList.add("drop-before");
    else cards[cards.length - 1]?.classList.add("drop-after");
  }
  function clearPaneDrop(side) {
    panes[side].el.classList.remove("over");
    for (const c of panes[side].el.querySelectorAll(".drop-before, .drop-after")) c.classList.remove("drop-before", "drop-after");
  }

  const tray = h("div.tray", { hidden: true });
  function toggleTray() {
    tray.hidden = !tray.hidden;
    drawTabs();
  }
  function drawTray() {
    const chip = (text, attrs) => h("button.chip-btn", attrs, text);
    replace(tray,
      h("div.tray-row", WIDGETS.map((def) => chip(def.name, {
        draggable: true,
        title: "Drag to a side, or click to add on the right",
        ondragstart: (e) => startDrag(e, { type: "kind", kind: def.kind }, def.name),
        ondragend: endDrag,
        onclick: () => place({ type: "kind", kind: def.kind }, "right")
      }))),
      h("div.tray-row", SIDES.filter((s) => layout.panes[s].widgets.length).map((side) => chip(`${layout.panes[side].hidden ? "Show" : "Hide"} ${SIDE_NAMES[side].toLowerCase()}`, {
        onclick: () => { togglePane(layout, side); changed(); }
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

  // Lays the sides out as grid tracks; closed sides take no space.
  function drawGrid() {
    const open = Object.fromEntries(SIDES.map((s) => [s, paneOpen(layout, s)]));
    const px = (s) => `${layout.panes[s].size}px`;
    el.classList.toggle("has-right", open.right);
    el.style.gridTemplateColumns = [open.left ? `${px("left")} auto` : "", "minmax(0, 1fr)", open.right ? `auto ${px("right")}` : ""].filter(Boolean).join(" ");
    el.style.gridTemplateRows = ["auto", open.top ? `${px("top")} auto` : "", "minmax(0, 1fr)", open.bottom ? `auto ${px("bottom")}` : ""].filter(Boolean).join(" ");
    const cols = { start: open.left ? 3 : 1 };
    cols.end = cols.start + 1;
    const rows = { strip: 1, main: open.top ? 4 : 2 };
    strip.style.gridArea = `1 / ${cols.start} / 2 / ${cols.end}`;
    main.style.gridArea = edges.style.gridArea = `${rows.main} / ${cols.start} / ${rows.main + 1} / ${cols.end}`;
    const rowEnd = rows.main + (open.bottom ? 3 : 1);
    for (const side of SIDES) {
      const pane = panes[side];
      if (!pane) continue;
      pane.el.hidden = pane.divider.hidden = !open[side];
      if (!open[side]) continue;
      if (side === "left") { pane.el.style.gridArea = `1 / 1 / ${rowEnd} / 2`; pane.divider.style.gridArea = `1 / 2 / ${rowEnd} / 3`; }
      if (side === "right") { pane.el.style.gridArea = `1 / ${cols.end + 1} / ${rowEnd} / ${cols.end + 2}`; pane.divider.style.gridArea = `1 / ${cols.end} / ${rowEnd} / ${cols.end + 1}`; }
      if (side === "top") { pane.el.style.gridArea = `2 / ${cols.start} / 3 / ${cols.end}`; pane.divider.style.gridArea = `3 / ${cols.start} / 4 / ${cols.end}`; }
      if (side === "bottom") { pane.divider.style.gridArea = `${rows.main + 1} / ${cols.start} / ${rows.main + 2} / ${cols.end}`; pane.el.style.gridArea = `${rows.main + 2} / ${cols.start} / ${rows.main + 3} / ${cols.end}`; }
    }
  }

  function drawPanes() {
    for (const w of widgets.values()) w.dispose?.();
    widgets.clear();
    for (const side of SIDES) {
      if (!panes[side]) {
        const paneEl = h(`aside.pane.${side}`, {
          "aria-label": `${SIDE_NAMES[side]} pane`,
          ondragover: (e) => { if (acceptsWidget(e)) { e.preventDefault(); markPaneDrop(side, e); } },
          ondragleave: (e) => { if (!panes[side].el.contains(e.relatedTarget)) clearPaneDrop(side); },
          ondrop: (e) => { e.preventDefault(); const at = paneDropIndex(side, e); clearPaneDrop(side); dropWidget(e, side, at); }
        });
        const divider = h("div.divider", { class: side === "left" || side === "right" ? "v" : "h", role: "separator", "aria-orientation": side === "left" || side === "right" ? "vertical" : "horizontal", onpointerdown: (e) => startResize(e, side) });
        panes[side] = { el: paneEl, divider };
        el.append(paneEl, divider);
      }
      const pane = layout.panes[side];
      replace(panes[side].el, pane.widgets.map((widget, index) => widgetCard(side, index, widget)));
    }
  }

  function widgetCard(side, index, widget) {
    const def = widgetByKind(widget.kind);
    const built = def ? def.build(store, nav, widget, view, tools) : { el: h("div.empty", "Unknown widget") };
    widgets.set(widget, built);
    return h("section.widget", { "data-kind": widget.kind }, [
      h("header", {
        draggable: true,
        tabindex: 0,
        title: "Drag to move. Shift+arrows move it by keyboard.",
        ondragstart: (e) => { startDrag(e, { type: "widget", side, index }, widgetTitle(store, widget)); e.currentTarget.parentElement.classList.add("dragging"); },
        ondragend: (e) => { endDrag(); e.currentTarget.parentElement.classList.remove("dragging"); },
        onkeydown: (e) => widgetKeys(e, side, index)
      }, [
        h("span.title", widgetTitle(store, widget)),
        h("button.icon-btn", { "aria-label": "Remove", title: "Remove", onclick: () => { removeWidget(layout, side, index); changed({ structure: true }); } }, "×")
      ]),
      built.el
    ]);
  }

  function updateWidgets() {
    for (const w of widgets.values()) w.update?.();
    for (const card of el.querySelectorAll(".widget")) {
      const title = card.querySelector(":scope > header > .title");
      const widget = [...widgets.keys()].find((w) => widgets.get(w).el === card.lastElementChild);
      if (widget && title) title.textContent = widgetTitle(store, widget);
    }
  }

  // Arrow keys on a widget header walk the widgets; with Shift they move
  // the widget along its pane, or across to the pane in that direction.
  function widgetKeys(e, side, index) {
    const dir = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" }[e.key];
    if (!dir) return;
    e.preventDefault();
    const headers = [...el.querySelectorAll(".pane:not([hidden]) .widget > header")];
    const along = (side === "left" || side === "right") ? (dir === "top" || dir === "bottom") : (dir === "left" || dir === "right");
    const step = dir === "top" || dir === "left" ? -1 : 1;
    if (!e.shiftKey) {
      const at = headers.indexOf(e.currentTarget);
      headers[(at + step + headers.length) % headers.length]?.focus();
      return;
    }
    let target;
    if (along) {
      const widgets = layout.panes[side].widgets;
      const to = index + step;
      if (to < 0 || to >= widgets.length) return;
      moveWidget(layout, side, index, side, to + (step > 0 ? 1 : 0));
      target = { side, index: to };
    } else {
      moveWidget(layout, side, index, dir);
      target = { side: dir, index: layout.panes[dir].widgets.length - 1 };
    }
    changed({ structure: true });
    panes[target.side].el.querySelectorAll(":scope > .widget > header")[target.index]?.focus();
  }

  function startResize(e, side) {
    e.preventDefault();
    const divider = e.currentTarget;
    const start = { x: e.clientX, y: e.clientY, size: layout.panes[side].size };
    const limit = side === "left" || side === "right" ? el.clientWidth - 320 : el.clientHeight - 200;
    divider.setPointerCapture(e.pointerId);
    divider.classList.add("dragging");
    const move = (ev) => {
      const delta = side === "left" ? ev.clientX - start.x : side === "right" ? start.x - ev.clientX : side === "top" ? ev.clientY - start.y : start.y - ev.clientY;
      resizePane(layout, side, Math.min(limit, start.size + delta));
      drawGrid();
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

  drawPanes();
  drawTabs();
  drawGrid();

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
        drawPanes();
        drawGrid();
      } else if (!dirty && stable(fromServer) !== stable(layout)) {
        layout = fromServer;
        drawPanes();
        drawGrid();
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
