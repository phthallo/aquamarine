import { h, replace, attempt, dialog, debounce } from "../dom.js";
import { SIDES, normalizeLayout, addWidget, removeWidget, moveWidget, resizePane, togglePane, paneOpen, openTab as openTabIn, closeTab as closeTabIn } from "../layout.js";
import { WIDGETS, widgetByKind, widgetTitle, pickRecord } from "./widgets.js";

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
  const el = h("div.workspace", [strip, main]);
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
    replace(strip,
      h("div.tab-list", { role: "tablist" }, layout.tabs.map((tab, i) => h("button.tab", {
        role: "tab",
        "aria-selected": i === layout.active ? "true" : "false",
        onclick: () => activate(i),
        onauxclick: (e) => { if (e.button === 1) closeTab(i); }
      }, [
        h("span.label", tabName(tab)),
        h("span.close", { role: "button", "aria-label": "Close tab", onclick: (e) => { e.stopPropagation(); closeTab(i); } }, "×")
      ]))),
      h("button.icon-btn", { "aria-label": "New tab", title: "New tab (Ctrl T)", onclick: () => tools.openTab(store.pref("start_page") || "today") }, "+"),
      h("span.spacer"),
      h("button.icon-btn", { "aria-label": "Layout", title: "Panes and widgets", onclick: layoutMenu }, "▣")
    );
  }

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
    main.style.gridArea = `${rows.main} / ${cols.start} / ${rows.main + 1} / ${cols.end}`;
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
        const paneEl = h(`aside.pane.${side}`, { "aria-label": `${SIDE_NAMES[side]} pane` });
        const divider = h("div.divider", { class: side === "left" || side === "right" ? "v" : "h", role: "separator", "aria-orientation": side === "left" || side === "right" ? "vertical" : "horizontal", onpointerdown: (e) => startDrag(e, side) });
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
      h("header", [
        h("span.title", widgetTitle(store, widget)),
        h("button.icon-btn", { "aria-label": "Move", title: "Move to another side", onclick: () => moveMenu(side, index) }, "⇄"),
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

  function moveMenu(from, index) {
    dialog((close) => h("div.stack", [
      h("h2", "Move to"),
      h("div.list", SIDES.filter((s) => s !== from).map((s) => h("button", { onclick: () => { close(); moveWidget(layout, from, index, s); changed({ structure: true }); } }, SIDE_NAMES[s])))
    ]), { className: "gate-list" });
  }

  function layoutMenu() {
    dialog((close) => h("div.stack", [
      h("h2", "Add widget"),
      h("div.list", WIDGETS.map((def) => h("button", { onclick: async () => { close(); await addWidgetFlow(def); } }, def.name))),
      h("h2", "Panes"),
      h("div.list", SIDES.map((side) => {
        const pane = layout.panes[side];
        const count = pane.widgets.length;
        return h("button", {
          disabled: !count,
          onclick: () => { close(); togglePane(layout, side); changed(); }
        }, [SIDE_NAMES[side], count ? ` · ${count}` : "", count ? (pane.hidden ? " · Show" : " · Hide") : ""]);
      }))
    ]), { className: "gate-list" });
  }

  async function addWidgetFlow(def) {
    const widget = { kind: def.kind };
    if (def.needs) {
      const picked = await pickRecord(store, def.needs);
      if (!picked) return;
      Object.assign(widget, picked);
    }
    const side = await dialog((close) => h("div.stack", [
      h("h2", "Add to"),
      h("div.list", SIDES.map((s) => h("button", { onclick: () => close(s) }, SIDE_NAMES[s])))
    ]), { className: "gate-list" });
    if (!side) return;
    addWidget(layout, side, widget);
    changed({ structure: true });
  }

  function startDrag(e, side) {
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
