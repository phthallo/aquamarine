import { createSignal, createMemo, createEffect, createRoot, ErrorBoundary, onCleanup, untrack, For, Index, Show, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { render as mount, Dynamic } from "solid-js/web";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { attempt } from "../notify";
import type { Body } from "../pane_tabs";
import { noteTitle } from "../format";
import { desktopKeys } from "../platform";
import { ArrowUpRight, ChevronDown, LayoutGrid, Maximize2, Minimize2, MoreHorizontal, Plus, SlidersHorizontal, X } from "lucide-solid";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { appShortcut, keysOf, withKeys } from "../shortcuts";
import { NARROW } from "~/ui/responsive";
import { arrowKeys } from "~/ui/arrow_keys";
import { tabForKey } from "~/ui/tab_row";
import { focusName, setBarFree, titleMenu } from "~/ui/bar_title";
import { normalizeLayout, withoutText, leaves, findWidget, sameWidget, closeLeaf, dockWidget, addWidget, removeWidget, moveWidget, keep, fitted, moveTab, openTab as openTabIn, tabShowing, closeTab as closeTabIn, type Layout, type LayoutNode, type LeafNode, type MainNode, type SplitNode, type Widget, type Tab, type Target, type Side } from "../layout";
import { WIDGETS, widgetByKind as builtinByKind, WidgetIcon, widgetTitle as builtinTitle, pickRecord, preloadWidgets, type View, type WidgetDef } from "./widgets";
import { draggable, dragging, dropTarget, markAt, type DropHandlers, type Payload } from "../dnd";
import { hostFor } from "../extensions/hosts";
import { keptView } from "../extensions/kept_views";
import { ExtensionMenu, extensionOf } from "../extensions/menu";
import { MissingWidget } from "../extensions/missing_widget";
import { LOADING_DELAY } from "./load_state";
import { SCREEN_WIDGET } from "./screen_widget";
import { ROUTE_NAMES } from "./routes";
import { collectionName, openViewIn } from "../view_routes";
import { currentRoute } from "../merged_routes";
import { parseExtRoute } from "../ext_routes";
import { observeTile, type TileSize } from "~/ui/responsive";
import { IconButton } from "~/ui/icon-button";
import { Button } from "~/ui/button";
import { recordError } from "../diagnostics";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { ownMenu, paneTabMenu } from "../menu_target";
import { nextTask } from "../next_task";
import { focusScreen } from "../focus_return";
import { SEPARATOR, type MenuEntry } from "../actions/action";

// Loaded with the extensions, which start after the first screen is drawn.
const ExtensionWidget = lazy(() => import("../extensions/widget").then((m) => ({ default: m.ExtensionWidget })));

// Lucide "puzzle", for every extension widget in the tray.
const PUZZLE = "M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z";

// JSON with sorted keys, so a layout read back from the server (which does
// not keep key order) compares equal to the one in memory.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
// Below `SMALL` the half-pane preview is too thin to read and is drawn as a
// line on the edge instead.
const SMALL = 100;
const SAVE_DELAY = 400;
const CLOSED_KEPT = 10;
type Movable = HTMLElement & { moveBefore?: (node: Node, ref: Node | null) => void };

type Zone = Side | "center";

// A drag that started inside a pane's body (a task from its list) splits
// the pane only when it ends this close to an edge, so one put back
// inside the list opens nothing. The keyboard's spots sit at 10%.
const EDGE_BAND = 48;
const EDGE_SHARE = 0.12;
const fromInside = (body: Element) => { const source = dragging()?.source; return !!source && body.contains(source); };
function nearEdge(rect: DOMRect, e: MouseEvent, side: Side) {
  const across = side === "left" || side === "right" ? rect.width : rect.height;
  const gap = side === "left" ? e.clientX - rect.left : side === "right" ? rect.right - e.clientX : side === "top" ? e.clientY - rect.top : rect.bottom - e.clientY;
  return gap <= Math.max(EDGE_BAND, across * EDGE_SHARE);
}

// The edge of `rect` nearest to (x, y), relative to its size: the side a
// drop on a pane's body splits it on.
export function zoneAt(rect: DOMRect, x: number, y: number): Side {
  const px = (x - rect.left) / rect.width;
  const py = (y - rect.top) / rect.height;
  const edges: [Side, number][] = [["left", px], ["right", 1 - px], ["top", py], ["bottom", 1 - py]];
  return edges.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

const viewName = (store: Store, id: string) => (store.preferences.saved_views as Record<string, { name?: string }> | undefined)?.[id]?.name || "Saved view";

// What the screen in a tab is called.
export function screenName(store: Store, given: Tab) {
  const merged = currentRoute(given.route);
  const tab = merged.filter ? { route: merged.route, filter: merged.filter } : { ...given, route: merged.route };
  const [head, id] = tab.route.split("?")[0].split("/");
  if (head === "page") { const page = id === "new" ? null : store.pages.get(store.serverId(id)); return id === "new" ? "New note" : page?.title ? noteTitle(page) : "Note"; }
  if (head === "routines" && id) return store.routines.get(id)?.name || "Routine";
  if (head === "tag" && id) return `#${decodeURIComponent(id)}`;
  if (head === "project" && id) return store.projects.get(id)?.name || "Project";
  if (head === "channels") return id === "general" ? "General" : id ? store.projects.get(id)?.name || ROUTE_NAMES.channels! : ROUTE_NAMES.channels!;
  if (head === "view") return id ? viewName(store, id) : "Saved views";
  if (head === "collections" && id) return collectionName(store, tab.route) ?? ROUTE_NAMES.collections!;
  if (head === "ext") {
    const view = parseExtRoute(tab.route).viewId;
    const host = hostFor(store);
    return (host ? host.viewEntry(id, view) : keptView(store, id, view))?.name || host?.missingName(id) || "Extension";
  }
  if (head === "tasks" && id === "view") return viewName(store, tab.route.split("/")[2]!);
  if (head === "tasks") {
    const { tag, from, project_id, status } = tab.filter || {};
    if (tag) return `#${tag}`;
    if (status === "inbox" && !project_id) return "Unscheduled";
    if (project_id) return store.project(store.serverId(String(project_id)))?.name || "Project";
    return from ? String(from) : ROUTE_NAMES.tasks;
  }
  return ROUTE_NAMES[head] || head;
}

export interface Workspace {
  el: HTMLElement;
  main: HTMLElement;
  // The shown pane's title, and a menu of every pane when there are more,
  // that the shell puts in its top bar on narrow screens.
  switcher: HTMLElement;
  // The Widgets button and its tray, for the shell's header on wide screens.
  // A click on a tile adds the widget beside the main view.
  widgetPicker: HTMLElement;
  // The route of the widget in the side pane with the keyboard, "" for one
  // without a route, and null when the main view has it.
  paneRoute(): string | null;
  // Whether a pane shown full screen covers the shell's header.
  full(): boolean;
  leaveFull(): void;
  // The main view's tabs by name, for screens where the tab strip is hidden.
  tabs(): { label: string; active: boolean }[];
  // Whether the main view's tab strip starts at the left edge, so `lead` shows.
  stripAtLeft(): boolean;
  activateTab(i: number): void;
  closeTab(i: number): void;
  // Opens the tab closed last again; false when none was closed.
  reopenTab(): boolean;
  splitRight(): Promise<void>;
  newTab(): void;
  // The widgets the picker offers, and adding one as a pane beside the
  // largest pane, shown at once on a narrow screen.
  widgetKinds(): { kind: string; name: string }[];
  addWidget(kind: string): Promise<void>;
  // Brings forward an open widget of `kind`, or adds one as addWidget does,
  // or beside the main view with `config`, which is set on an open one too.
  openWidget(kind: string, config?: Partial<Widget>): Promise<void>;
  readonly layout: Layout;
  readonly activeTab: Tab;
  view(): View;
  setRoute(path: string): void;
  setTabFilter(filter: unknown): void;
  setTabRoute(path: string): void;
  openTab(path: string, extra?: Record<string, unknown>): void;
  // Points the active tab at another route and filter.
  showInTab(path: string, extra?: Record<string, unknown>): void;
  closeActive(): void;
  update(): void;
  shortcut(e: KeyboardEvent): boolean;
  dispose(): void;
}

// The content column: a tree of splits around the main view, each leaf a
// stack of widget tabs, with the whole arrangement saved as the workspace's
// `layout` preference. The shell builds screens; this module decides where
// they go and which tab they belong to. Dropping on a leaf's edge splits
// it; dropping on its middle adds a tab.
// `lead` is drawn first in the main view's tab strip while that strip
// starts at the workspace's left edge. `closeOver` closes what shows above a
// full screen pane, and answers whether there was anything.
export function workspace(store: Store, nav: Nav, { onTabChange, restoreTab = false, lead, closeOver }: { onTabChange: () => void; restoreTab?: boolean; lead?: () => JSX.Element; closeOver?: () => boolean }): Workspace {
  const main = document.createElement("div");
  main.className = "main";
  const el = document.createElement("div");
  el.className = "workspace";
  let layout = normalizeLayout(store.preferences.layout);
  // Edits not yet on the server; a sync must not overwrite them.
  let dirty = false;
  // A drag of a pane or a divider holds the layout: neither the save timer
  // nor a store change may swap it out from under the pointer.
  let resizing = false;
  // Before the first sync the layout is a placeholder and must not be saved
  // over the real one. After a workspace switch `me` still describes the old
  // workspace until the new one loads.
  let account = store.accountId;
  const loaded = () => store.me != null && store.me.account.id === store.accountId;
  let synced = loaded();
  // Until the first route is reported with a saved layout in hand, the
  // saved active tab wins over the shell's default route.
  let restore = restoreTab;
  const [route, setRouteSignal] = createSignal("");
  // Bumped when the tree changes shape, when a divider moves, and when only
  // tabs, titles or the active tab changed.
  const [structure, setStructure] = createSignal(1);
  const [resized, setResized] = createSignal(0);
  // The size of the box with the panes, in pixels, for their least sizes.
  const [room, setRoom] = createSignal({ width: 0, height: 0, gap: 0 });
  const [tick, setTick] = createSignal(0);
  // Bumped when a widget draws or drops a header button, which can be once it
  // has loaded, with the menu of panes open.
  const [tooled, setTooled] = createSignal(0);
  const [trayOpen, setTrayOpen] = createSignal(false);
  // On a narrow screen one pane is shown: this index into `leaves(layout)`.
  // It is not saved, so the tiled layout comes back unchanged when the
  // window widens.
  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => {
    setNarrow(!!narrowQuery?.matches);
    // A narrow window has no header row to show the tray in.
    if (narrow()) setTrayOpen(false);
  };
  narrowQuery?.addEventListener("change", onNarrow);
  const [pane, setPane] = createSignal(0);
  const panes = () => (structure(), leaves(layout));
  const shownPane = () => Math.min(pane(), panes().length - 1);
  const showMain = () => setPane(Math.max(0, leaves(layout).findIndex((n) => n.type === "main")));
  const shown = (node: LayoutNode) => narrow() && panes()[shownPane()] === node;
  // The pane shown full screen, if any. Not saved.
  const [fullChoice, setFull] = createSignal<LayoutNode | null>(null);
  // A narrow screen already shows one pane at a time.
  const full = () => (narrow() ? null : fullChoice());

  // Until the server's `me` arrives, the layout is the copy kept on this
  // device, which another device may have replaced. Following a route does
  // not save over the server's layout then; an edit to the layout here does.
  let fresh = store.meFromServer;
  let edited = false;
  // A route followed before then, to save once the server's layout is known.
  let held = false;
  // The kept layout as first shown, to tell whether the server's differs.
  let kept = "";
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function save({ route = false } = {}) {
    if (!fresh) {
      if (route) { held = true; return; }
      edited = true;
    }
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      // The drag's release saves again.
      if (!synced || resizing || store.accountId !== account) return;
      const snapshot = JSON.parse(JSON.stringify(normalizeLayout(layout)));
      dirty = false;
      attempt(() => store.updatePreferences({ layout: snapshot }));
    }, SAVE_DELAY);
  }
  onCleanup(() => clearTimeout(saveTimer));

  // Makes the active tab of `next`, a layout from the server, the screen open
  // in this window: the tab that shows it, else one on the same route, else
  // the active one with its screen replaced. True when `next` changed.
  // `first`: a screen opened from its address alone has no filter yet, so a
  // saved tab on its route keeps its own.
  function keepScreen(next: Layout, first = false) {
    const current = route();
    if (!current) return false;
    const open = layout.tabs[layout.active];
    // The filter of the open screen is not in the address.
    const filter = open?.route === current ? open.filter : undefined;
    const shows = (t: Tab) => t.route === current && stable(t.filter) === stable(filter);
    const alike = (t: Tab) => t.route === current && stable(withoutText(current, t.filter)) === stable(withoutText(current, filter));
    const active = next.tabs[next.active];
    if (shows(active) || (first && !filter && active.route === current)) return false;
    let at = next.tabs.findIndex(shows);
    if (at < 0 && filter && alike(active)) {
      active.filter = filter;
      return false;
    }
    if (at < 0) at = next.tabs.findIndex(alike);
    if (at < 0 && active.route !== current) at = next.tabs.findIndex((t) => t.route === current && !(first && t.filter));
    if (at >= 0) next.active = at;
    next.tabs[next.active] = { route: current, ...(filter ? { filter } : {}) };
    return true;
  }

  // Copies the text typed in this window's lists, which the server's layout
  // leaves out, to the same lists in `next`.
  function keepText(next: Layout) {
    const lists = (l: Layout): (Tab | Widget)[] => [...l.tabs, ...leaves(l).flatMap((n) => (n.type === "leaf" ? n.widgets : []))];
    const key = (x: Tab | Widget) => stable({ ...x, filter: withoutText(x.route, x.filter) });
    const open = lists(layout);
    for (const x of lists(next)) {
      const at = open.findIndex((o) => key(o) === key(x));
      if (at < 0) continue;
      const { filter } = open.splice(at, 1)[0]!;
      if (filter) x.filter = filter as NonNullable<Tab["filter"]>;
    }
  }

  function selectWidget(leaf: LeafNode, i: number) {
    if (leaf.active === i) return;
    leaf.active = i;
    changed();
  }

  function changed({ structure: shape = false } = {}) {
    save();
    if (shape) {
      placeBodies();
      setStructure((n) => n + 1);
    }
    setTick((n) => n + 1);
  }

  // Undo for a change of the panes (pane_undo.ts): `before` it, and `record`
  // after it. `quiet` has Ctrl+Z but no notice. A phone, with one pane at a
  // time, has nothing to undo.
  const before = () => ({ back: keep(layout.root), tabs: [...layout.tabs], tab: layout.tabs[layout.active] });
  function record(text: string, was: ReturnType<typeof before>, quiet = false) {
    if (!narrow()) void ready?.then(() => moves?.record(text, was, { quiet }));
  }
  function change(text: string, run: () => void, quiet?: boolean) {
    const was = before();
    run();
    changed({ structure: true });
    record(text, was, quiet);
  }

  // What the active tab shows, for widgets that follow the open note.
  const view = (): View => {
    const [head, id] = route().split("/");
    return { route: route(), pageId: head === "page" && id !== "new" ? id : null };
  };

  // Built-in widgets, then the ones running extensions registered.
  const extensionDefs = (): WidgetDef[] => {
    const host = hostFor(store);
    return host ? host.widgets().map((w) => ({ kind: host.widgetKind(w), name: w.name, icon: PUZZLE, component: ExtensionWidget })) : [];
  };
  const widgetByKind = (kind: string) => builtinByKind(kind) || (kind === SCREEN_WIDGET.kind ? SCREEN_WIDGET : kind.startsWith("ext:") ? extensionDefs().find((d) => d.kind === kind) || null : null);
  const widgetTitle = (s: Store, w: Widget) => {
    if (w.kind === SCREEN_WIDGET.kind) return tabName({ route: w.route || "today" });
    const f = w.filter as Record<string, unknown> | undefined;
    if (w.kind === "tasks" && (f?.tag || f?.from || f?.project_id || f?.status === "inbox")) return tabName({ route: "tasks/list", filter: w.filter as Record<string, unknown> });
    if (w.kind.startsWith("ext:")) return widgetByKind(w.kind)?.name || hostFor(store)?.installed.get(extensionOf(w.kind) ?? "")?.manifest.name || "Extension";
    return builtinTitle(s, w);
  };

  const tools = {
    openTab: (path: string, extra: Record<string, unknown> = {}) => {
      openTabIn(layout, path, extra);
      changed();
      onTabChange();
    },
    save
  };

  // Dragging panes, loaded once a wide window has two.
  let moves: ReturnType<typeof import("../pane_moves").paneMoves> | undefined;
  let ready: Promise<void> | undefined;
  let mainStrip!: DropHandlers;
  const movesPane = (p: Payload) => p.type === "widget" && !!moves?.on();
  function loadMoves() {
    if (narrow() || panes().length < 2) return;
    ready ??= import("../pane_moves").then((m) => {
      // Closed meanwhile.
      if (!ready) return;
      moves = m.paneMoves({
        tiles: box.parentElement!,
        room,
        dividers,
        resized: () => setResized((n) => n + 1),
        save,
        before,
        changed: (tab) => { changed({ structure: true }); if (tab) onTabChange(); },
        layout: () => layout,
        full,
        narrow,
        stable,
        rects: () => geometry().rects,
        style: rectStyle,
        paneEl: (node) => paneEls.get(node),
        order: visualOrder,
        strip: () => mainStrip,
        hold,
        move: (p, target) => { void place(p, target); }
      });
    });
  }

  // A header holding a horizontal list of tabs as a drop target: the
  // insertion point comes from the pointer against each tab's middle and is
  // marked on that tab. A drag that rests on a tab switches to it (`show`),
  // unless it is one of the list's own tabs being reordered (`own`). Answers
  // its handlers, for pane_moves.ts, which takes the drags of panes.
  function listTarget(list: HTMLElement, selector: string, accepts: (p: Payload) => boolean, drop: (p: Payload, at: number) => void, own: Payload["type"], show: (i: number) => void) {
    const indexAt = (e: MouseEvent) => {
      const items = [...list.querySelectorAll(selector)];
      const i = items.findIndex((t) => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
      return i < 0 ? items.length : i;
    };
    const clear = () => {
      list.classList.remove("drop-active");
      markAt(list.querySelectorAll(selector), null);
    };
    const handlers: DropHandlers = {
      accepts,
      over: (_p, e) => {
        list.classList.add("drop-active");
        markAt(list.querySelectorAll(selector), indexAt(e));
      },
      leave: clear,
      drop: (p, e) => drop(p, indexAt(e)),
      rest: (p, e) => {
        const i = [...list.querySelectorAll(selector)].indexOf(document.elementFromPoint(e.clientX, e.clientY)?.closest(selector)!);
        if (p.type !== own && i >= 0) show(i);
      }
    };
    onCleanup(dropTarget(list, { ...handlers, accepts: (p, e) => !movesPane(p) && accepts(p) }));
    return handlers;
  }

  // The main view's tab strip takes a tab to reorder, a note or sidebar
  // entry to open, and a widget that has a route.
  function acceptsTab(p: Payload) {
    return p.type === "tab" || !!tabFor(p) || (p.type === "widget" && !!routeFor(widgetOf(p)));
  }
  function dropOnTabs(p: Payload, at: number) {
    const tab = tabFor(p);
    if (p.type === "tab") {
      moveTab(layout, p.index, at);
      changed();
    } else if (tab) {
      openTabIn(layout, tab.route, tab.filter ? { filter: tab.filter } : {});
      changed();
      onTabChange();
    } else if (p.type === "widget") {
      const widget = widgetOf(p);
      const route = routeFor(widget);
      if (!widget || !route) return;
      change(`${widgetTitle(store, widget)} moved`, () => {
        removeWidget(layout, p.leaf, p.index);
        openTabIn(layout, route, widget.kind === "tasks" && widget.filter ? { filter: widget.filter as Record<string, unknown> } : {});
      });
      onTabChange();
    }
  }

  const widgetOf = (p: Payload): Widget | undefined => (p.type === "widget" ? p.leaf?.widgets[p.index] : undefined);
  function routeFor(widget: Widget | undefined) {
    if (!widget) return null;
    if (widget.kind === "note" && widget.page_id) return `page/${widget.page_id}`;
    if (widget.kind === "tasks") return `tasks/${widget.view || "list"}`;
    if (widget.kind === SCREEN_WIDGET.kind) return widget.route || null;
    return null;
  }
  // The tab a dragged record opens as, when it has one.
  function tabFor(p: Payload): Tab | null {
    if (p.type === "page") return { route: `page/${p.page_id}` };
    if (p.type === "route") return { route: p.route, ...(p.filter ? { filter: p.filter } : {}) };
    if (p.type === "project") return { route: "tasks/list", filter: { project_id: p.project_id } };
    return null;
  }
  // The widget form of a tab: a note, a task list, or the whole screen.
  function widgetFromRoute(tab: Tab | undefined): Widget | null {
    if (!tab) return null;
    const [head, id] = tab.route.split("/");
    if (head === "page" && id && id !== "new") return { kind: "note", page_id: id };
    if (head === "page") return null;
    const view = openViewIn(tab.route);
    if (view) return { kind: "saved-view", view_id: view };
    if (head === "tasks") return { kind: "tasks", view: id || "list", ...(tab.filter ? { filter: tab.filter } : {}) };
    return { kind: SCREEN_WIDGET.kind, route: tab.route };
  }

  // What a drop would add: a widget record, or null when the payload has
  // no widget form. A tray kind that needs a record is resolved on drop.
  function widgetFor(p: Payload): Widget | null {
    if (p.type === "widget") return widgetOf(p) || null;
    if (p.type === "page") return { kind: "note", page_id: p.page_id };
    if (p.type === "task") return { kind: "task", task_id: p.task_id || "pending" };
    if (p.type === "tab") return widgetFromRoute(layout.tabs[p.index]);
    if (p.type === "route" || p.type === "project") return widgetFromRoute(tabFor(p)!);
    if (p.type === "routine") return { kind: "routine", routine_id: p.routine_id };
    if (p.type === "kind") return widgetByKind(p.kind) ? { kind: p.kind } : null;
    return null;
  }
  // `reorder` is the leaf's own tab list, where a widget may move within its leaf.
  function accepts(node: LayoutNode, zone: Zone, p: Payload, reorder = false) {
    // A sync during the drag may have replaced the tree the payload points into.
    if (p.type === "widget" && !leaves(layout).includes(p.leaf)) return false;
    if (p.type === "widget" && zone === "center" && p.leaf === node && !reorder) return false;
    // Splitting a leaf with its only widget on its own edge changes nothing.
    if (p.type === "widget" && zone !== "center" && p.leaf === node && node.type === "leaf" && node.widgets.length === 1) return false;
    const widget = widgetFor(p);
    if (!widget) return false;
    // The main view refills an emptied tab row with Today, so the only tab
    // stays when it is Today.
    return !(layout.tabs.length === 1 && layout.tabs[0].route === "today" && tabOpenAs(p, widget) === 0);
  }
  async function drop(node: LayoutNode, zone: Zone, p: Payload, at?: number) {
    if (!accepts(node, zone, p, at != null)) return;
    const target: Target = zone === "center" ? { leaf: node as LeafNode, at } : { node, side: zone };
    await place(p, target);
  }
  async function place(p: Payload, target: Target) {
    if (p.type === "kind") setTrayOpen(false);
    const widget = widgetFor(p);
    if (!widget) return;
    let was = before(), moved = p.type === "widget" || p.type === "tab";
    if (p.type === "widget") {
      moveWidget(layout, p.leaf, p.index, target);
    } else {
      if (p.type === "task" && !p.task_id) return;
      if (p.type === "kind") {
        const needs = widgetByKind(p.kind)?.needs;
        if (needs) {
          const picked = await pickRecord(store, needs);
          if (!picked) return;
          Object.assign(widget, picked);
          was = before();
        }
      }
      const tab = tabOpenAs(p, widget);
      if (tab >= 0) closeTabIn(layout, tab);
      const open = findWidget(layout, widget);
      moved ||= !!open;
      if (open) moveWidget(layout, open.leaf, open.index, target);
      else if (target.leaf) addWidget(layout, target.leaf, widget, target.at);
      else dockWidget(layout, widget, target.node, target.side);
      if (tab >= 0) onTabChange();
    }
    changed({ structure: true });
    record(`${widgetTitle(store, widget)} ${moved ? "moved" : "added"}`, was, !moved);
  }
  const mainNode = () => leaves(layout).find((n) => n.type === "main");
  // Where a widget added with a click goes: beside `from`, or else the
  // largest pane, on its longer side. The room comes out of that pane
  // alone, not out of every pane in the row.
  function beside(from?: LayoutNode): Extract<Target, { node: LayoutNode }> {
    const all = leaves(layout);
    const { rects } = geometry();
    const area = (n: LayoutNode) => { const r = rects.get(n); return r ? r.w[0] * r.h[0] : 0; };
    const node = all.find((n) => n === from) ?? all.reduce((a, b) => (area(b) > area(a) ? b : a));
    const box = paneEls.get(node)?.getBoundingClientRect();
    return { node, side: box && box.height > box.width ? "bottom" : "right" };
  }
  // The main view's tab that a dropped screen is open in, which it leaves.
  function tabOpenAs(p: Payload, widget: Widget) {
    if (p.type === "tab") return p.index;
    if (p.type === "widget") return -1;
    return layout.tabs.findIndex((t) => { const w = widgetFromRoute(t); return !!w && sameWidget(w, widget); });
  }

  function tabName(tab: Tab) { return screenName(store, tab); }

  function activate(i: number) {
    if (i === layout.active) return;
    layout.active = i;
    changed();
    onTabChange();
  }

  // The last few tabs closed, newest last, for Reopen closed tab. Not saved.
  const closed: Tab[] = [];
  function closeTab(i: number) {
    const tab = layout.tabs[i];
    if (tab) {
      closed.push(JSON.parse(JSON.stringify(tab)) as Tab);
      if (closed.length > CLOSED_KEPT) closed.shift();
    }
    closeTabIn(layout, i);
    changed();
    onTabChange();
  }
  // The pane last focused or clicked; Close tab acts on it.
  let lastPane: LayoutNode | null = null;
  function focusMain() {
    queueMicrotask(() => el.querySelector<HTMLElement>('.main-leaf .tab[aria-selected="true"]')?.focus());
  }
  function closePane(leaf: LeafNode) {
    change(`${leaf.widgets.length > 1 ? "Pane" : widgetTitle(store, leaf.widgets[0])} closed`, () => {
      closeLeaf(layout, leaf);
      if (narrow()) showMain();
    });
    focusMain();
  }
  // Closes one widget, and with the last one its pane.
  function closeWidget(leaf: LeafNode, i: number) {
    change(`${widgetTitle(store, leaf.widgets[i])} closed`, () => { removeWidget(layout, leaf, i); });
  }
  // The widget pane in use, or null for the main view.
  function activePane(): LeafNode | null {
    const node = narrow() ? panes()[shownPane()] : lastPane;
    return node?.type === "leaf" && leaves(layout).includes(node) ? node : null;
  }
  // Closes the active tab of the pane in use: a widget pane's own tab,
  // closing the pane with its last one, or else the main view's tab.
  function closeActive() {
    const node = activePane();
    if (!node) return closeTab(layout.active);
    if (node.widgets.length <= 1) return closePane(node);
    closeWidget(node, node.active);
  }
  function reopenTab() {
    const tab = closed.pop();
    if (!tab) return false;
    tools.openTab(tab.route, tab.filter ? { filter: tab.filter } : {});
    return true;
  }
  // The active tab moved into a pane of its own on the right, as dropping
  // it on the main view's right edge does.
  async function splitRight() {
    const node = mainNode();
    if (node) await place({ type: "tab", index: layout.active }, { node, side: "right" });
  }

  function onDocumentClick(e: MouseEvent) {
    if (trayOpen() && !widgetPicker.contains(e.target as Node)) setTrayOpen(false);
  }
  document.addEventListener("click", onDocumentClick);

  const offered = () => [...WIDGETS.filter((def) => !def.ai || store.aiEnabled), ...extensionDefs()];
  function WidgetPicker() {
    let button!: HTMLButtonElement;
    const add = (kind: string) => {
      // The tile goes with the tray.
      button.focus();
      void place({ type: "kind", kind }, beside(mainNode()));
    };
    let tray!: HTMLDivElement;
    const tiles = () => [...tray.querySelectorAll<HTMLElement>(".widget-tile")];
    // Up and Down go to the tile above or below, as the grid is drawn now.
    const trayKey = (e: KeyboardEvent) => {
      const at = (e.target as Element).closest<HTMLElement>(".widget-tile")?.getBoundingClientRect();
      const down = e.key === "ArrowDown";
      if (!at || !(down || e.key === "ArrowUp") || e.altKey || e.ctrlKey || e.metaKey) return arrowKeys(e, tray);
      e.preventDefault();
      const all = tiles().map((el) => ({ el, r: el.getBoundingClientRect() }));
      const beyond = all.filter(({ r }) => (down ? r.top > at.top + 1 : r.top < at.top - 1));
      // Past the last line it starts at the other end, as the other keys do.
      const line = (beyond.length ? beyond : all).at(down ? 0 : -1)!.r.top;
      all.filter(({ r }) => Math.abs(r.top - line) <= 1 && r.left <= at.left + 1).at(-1)?.el.focus();
    };
    return <>
      <IconButton ref={button} label="Widgets" aria-expanded={trayOpen() ? "true" : "false"} onClick={(e: MouseEvent) => {
        preloadWidgets();
        setTrayOpen(!trayOpen());
        // A press of a key has no click count.
        if (!e.detail) tiles()[0]?.focus();
      }}><LayoutGrid size={16} aria-hidden="true" /></IconButton>
      <div class="tray" ref={tray} hidden={!trayOpen()} onKeyDown={trayKey}>
        <Show when={trayOpen()}>
          <For each={offered()}>{(def) => (
            <ExtensionMenu extensionId={extensionOf(def.kind)} go={(path) => { setTrayOpen(false); nav.go(path); }}>
              <button
                class="widget-tile"
                title="Drag anywhere, or click to add beside the main view"
                onClick={() => add(def.kind)}
                {...draggable({ type: "kind", kind: def.kind }, def.name)}
              ><WidgetIcon def={def} /><span class="label">{def.name}</span></button>
            </ExtensionMenu>
          )}</For>
        </Show>
      </div>
    </>;
  }

  function FullToggle(props: { node: LayoutNode }) {
    const on = () => full() === props.node;
    onCleanup(() => { if (fullChoice() === props.node) setFull(null); });
    return (
      <IconButton class="full-toggle" label="Full screen" pressed={on()} title={on() ? "Exit full screen (Esc)" : undefined} onClick={() => setFull(on() ? null : props.node)}>
        {on() ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </IconButton>
    );
  }

  // A widget's header buttons. In a narrow tile they fold into one ···
  // button (`.leaf-head` container rule in app.css), so the title keeps
  // the row; the same buttons then open under it.
  function LeafActions(props: { children: JSX.Element }) {
    const [open, setOpen] = createSignal(false);
    let box!: HTMLDivElement;
    // A widget's settings menu opens from a button in the fold and mounts
    // outside it; the fold stays open under the menu so the menu keeps its anchor.
    const inMenu = (e: Event) => !!(e.target as Element).closest?.("[role=menu]");
    const away = (e: Event) => { if (!box.contains(e.target as Node) && !inMenu(e)) setOpen(false); };
    createEffect(() => {
      if (!open()) return;
      document.addEventListener("pointerdown", away, true);
      onCleanup(() => document.removeEventListener("pointerdown", away, true));
    });
    return (
      <div class="leaf-actions" classList={{ open: open() }} ref={box}
        onKeyDown={(e) => { if (e.key === "Escape" && open()) { e.stopPropagation(); setOpen(false); box.querySelector<HTMLElement>(".leaf-more")?.focus(); } }}
        onClick={(e) => { if (open() && e.target !== box && !(e.target as Element).closest(".leaf-more, [aria-haspopup]")) setOpen(false); }}>
        <IconButton size="sm" class="leaf-more" label="Widget actions" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}><MoreHorizontal size={16} /></IconButton>
        <div class="leaf-actions-list">{props.children}</div>
      </div>
    );
  }

  // A right-click on a widget pane's bar: the bar's buttons, as its ··· fold
  // lists them. A button that opens a menu opens it from the bar, the fold
  // opened first in a narrow tile so the menu has its anchor.
  function barMenu(head: HTMLElement, leaf: LeafNode): MenuEntry[] {
    const fold = head.querySelector<HTMLElement>(".leaf-actions")!;
    const press = (button: HTMLElement) => {
      const more = fold.querySelector<HTMLElement>(".leaf-more")!;
      if (!fold.classList.contains("open") && getComputedStyle(more).display !== "none") more.click();
      if (button.getAttribute("aria-haspopup")) {
        // The menu trigger opens on a pointer press, not a click. It waits for
        // the click that picked this item, which would close the new menu.
        nextTask(() => button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })));
      } else button.click();
    };
    const tools: MenuEntry[] = [...fold.querySelectorAll<HTMLElement>(".leaf-tools button[aria-label]")]
      .map((b) => ({ label: b.getAttribute("aria-label")!, run: () => press(b) }));
    const on = full() === leaf;
    return [
      ...tools, ...(tools.length ? [SEPARATOR] as const : []),
      { label: on ? "Exit full screen" : "Full screen", glyph: on ? Minimize2 : Maximize2, run: () => setFull(on ? null : leaf) },
      { label: "Close pane", glyph: X, run: () => closePane(leaf) }
    ];
  }

  function Tabs(props: { node: LayoutNode }) {
    const s = useStore(store);
    let list!: HTMLDivElement;
    // Tabs keep a minimum width, so a full strip scrolls: keep the active one
    // in it. Layout is read only when the strip changes, since reading it
    // after every store change forced a layout of the whole page.
    const strip = createMemo(() => (tick(), s(), `${layout.active}\n${layout.tabs.map(tabName).join("\n")}`));
    createEffect(() => {
      strip();
      const tab = list.querySelectorAll<HTMLElement>(".tab")[layout.active];
      if (!tab) return;
      const t = tab.getBoundingClientRect(), l = list.getBoundingClientRect();
      if (t.left < l.left) list.scrollLeft -= l.left - t.left;
      else if (t.right > l.right) list.scrollLeft += t.right - l.right;
    });
    return (
      <div class="tabs" ref={(head) => { mainStrip = listTarget(head, ".tab", acceptsTab, dropOnTabs, "tab", activate); }}>
        <Show when={lead && stripAtLeft()}>{lead!()}</Show>
        <div class="tab-list" role="tablist" ref={list}
          onKeyDown={(e) => {
            const to = tabForKey(e, list) as HTMLElement | null;
            if (!to) return;
            e.preventDefault();
            to.focus();
            activate([...list.querySelectorAll(".tab")].indexOf(to));
          }}
          onWheel={(e) => {
            // A mouse wheel only scrolls up and down: turn it sideways over a full strip.
            if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || list.scrollWidth <= list.clientWidth) return;
            e.preventDefault();
            list.scrollLeft += e.deltaY;
          }}>
          <For each={(tick(), layout.tabs)}>{(tab, i) => (
            <ExtensionMenu extensionId={(tick(), extensionOf(tab.route))} go={nav.go}>
            <div class="tab-item" role="presentation">
              <button
                class="tab"
                role="tab"
                aria-selected={(tick(), i() === layout.active) ? "true" : "false"}
                tabIndex={(tick(), i() === layout.active) ? 0 : -1}
                onClick={() => activate(i())}
                onAuxClick={(e) => { if (e.button === 1) closeTab(i()); }}
                onPointerEnter={(e) => {
                  const label = e.currentTarget.querySelector(".label");
                  e.currentTarget.title = label && label.scrollWidth > label.clientWidth ? tabName(tab) : "";
                }}
                aria-keyshortcuts="Delete"
                onKeyDown={(e) => { if (e.key === "Delete") { e.preventDefault(); closeTab(i()); focusMain(); } }}
                {...draggable({ type: "tab", index: i() }, () => tabName(tab))}
              >
                <span class="label" data-bold={(tick(), s(), tabName(tab))}>{(tick(), s(), tabName(tab))}</span>
              </button>
              {/* A tablist holds only tabs: the pointer's close target is left
                  out of the tab order and the tree, and Delete on the tab closes it. */}
              <IconButton size="sm" class="close" label={`Close ${(tick(), s(), tabName(tab))}`} tabIndex={-1} aria-hidden="true" onClick={() => closeTab(i())}><X size={16} /></IconButton>
            </div>
            </ExtensionMenu>
          )}</For>
        </div>
        <IconButton label="New tab" title={keysOf("new-tab") && withKeys("New tab", "new-tab")} onClick={() => tools.openTab(store.pref("start_page") || "today")}><Plus size={16} /></IconButton>
        <span class="spacer" />
        <FullToggle node={props.node} />
      </div>
    );
  }

  // The title of the only pane, or the menu that its screen puts there.
  function BarTitle(props: { title: string }) {
    setBarFree(true);
    onCleanup(() => setBarFree(false));
    return <Show when={titleMenu()} keyed fallback={<div class="pane-title"><span>{props.title}</span></div>}>{(menu) => menu()}</Show>;
  }

  // The shown pane's title for narrow screens, where the leaves are shown
  // one at a time and their own headers are hidden. With more than one
  // pane it opens a menu of every pane's widgets; the main view is one
  // entry, named after its active tab. The shown widget's header buttons
  // follow as entries that press them.
  function Switcher() {
    const s = useStore(store);
    const shownLeaf = () => {
      const node = panes()[shownPane()];
      return node?.type === "leaf" ? node : null;
    };
    const entries = () => {
      tick(); s();
      return panes().flatMap((node, i) => node.type === "leaf"
        ? node.widgets.map((w, wi) => ({ key: `${i}:${wi}`, label: widgetTitle(store, w), pick: () => { setPane(i); selectWidget(node, wi); } }))
        : [{ key: `${i}:0`, label: tabName(layout.tabs[layout.active]), pick: () => setPane(i) }]);
    };
    const current = () => {
      tick();
      const leaf = shownLeaf();
      return `${shownPane()}:${leaf ? leaf.active : 0}`;
    };
    // The main view's name in the bar. An open note says Notes: the note's
    // title is the page's own heading.
    const mainName = () => {
      tick(); s();
      const tab = layout.tabs[layout.active];
      if (!tab) return "";
      return currentRoute(tab.route).route.split("/")[0] === "page" ? "Notes" : tabName(tab);
    };
    const buttons = () => {
      tick(); tooled();
      const leaf = shownLeaf();
      const tools = leaf && bodies.get(leaf.widgets[leaf.active])?.tools;
      return tools ? [...tools.querySelectorAll<HTMLElement>("button[aria-label]")] : [];
    };
    // A menu's button opens on the pointer, a popover's on the click.
    const press = (button: HTMLElement) => {
      for (const type of ["pointerdown", "pointerup"]) button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      button.click();
    };
    const title = () => (shownLeaf() ? entries().find((e) => e.key === current())?.label || "" : mainName());
    const remove = (leaf: LeafNode) => {
      const last = leaf.widgets.length === 1;
      closeWidget(leaf, leaf.active);
      if (!last) return;
      showMain();
      // The button went with the pane.
      queueMicrotask(() => { focusName(); if (document.activeElement === document.body) focusScreen(main); });
    };
    return (
      <Show when={narrow()}>
        <Show when={panes().length > 1} fallback={<BarTitle title={title()} />}>
          <DropdownMenu>
            <DropdownMenuTrigger class="pane-title pane-pick" aria-label={`Panes: ${title()}`}>
              <span>{title()}</span><ChevronDown size={16} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent class="pane-menu">
              <DropdownMenuRadioGroup value={current()} onChange={(key) => entries().find((e) => e.key === key)?.pick()}>
                <Index each={entries()}>{(e) => <DropdownMenuRadioItem value={e().key}>{e().label}</DropdownMenuRadioItem>}</Index>
              </DropdownMenuRadioGroup>
              <Show when={buttons().length}><DropdownMenuSeparator /></Show>
              <For each={buttons()}>{(b) => {
                const label = b.getAttribute("aria-label")!;
                const Glyph = !b.hasAttribute("aria-haspopup") ? ArrowUpRight : label === "View settings" ? SlidersHorizontal : MoreHorizontal;
                return <DropdownMenuItem onSelect={() => press(b)}><Glyph size={16} aria-hidden="true" />{label}</DropdownMenuItem>;
              }}</For>
            </DropdownMenuContent>
          </DropdownMenu>
          <Show when={shownLeaf()}>{(leaf) => (
            <IconButton label={`Close ${title()}`} onClick={() => remove(leaf())}><X size={16} /></IconButton>
          )}</Show>
        </Show>
      </Show>
    );
  }

  // A node's body as a drop target: a drop splits it on the edge nearest
  // the pointer, and an overlay previews the half the new leaf would take.
  // Adding a tab is the header's job.
  function dropBody(nodeOf: () => LayoutNode, body: HTMLElement) {
    const overlay = body.querySelector<HTMLElement>(":scope > .drop-overlay")!;
    let zone: Side | null = null;
    onCleanup(dropTarget(body, {
      accepts: (p) => !movesPane(p) && !!widgetFor(p),
      over: (p, e) => {
        const rect = body.getBoundingClientRect();
        zone = zoneAt(rect, e.clientX, e.clientY);
        if (!accepts(nodeOf(), zone, p) || (fromInside(body) && !nearEdge(rect, e, zone))) { zone = null; overlay.hidden = true; return; }
        overlay.hidden = false;
        overlay.className = `drop-overlay ${zone}${Math.min(rect.width, rect.height) < SMALL ? " line" : ""}`;
      },
      leave: () => { zone = null; overlay.hidden = true; },
      drop: (p) => { if (zone) drop(nodeOf(), zone, p); },
      // The keyboard's places: near each edge the drop may split.
      spots: (p) => {
        const r = body.getBoundingClientRect();
        const name = body.closest("[aria-label]")?.getAttribute("aria-label") || "this pane";
        const at: [Side, number, number, string][] = [
          ["left", 0.1, 0.5, `Left of ${name}`], ["right", 0.9, 0.5, `Right of ${name}`],
          ["top", 0.5, 0.1, `Above ${name}`], ["bottom", 0.5, 0.9, `Below ${name}`]
        ];
        return at.filter(([side]) => accepts(nodeOf(), side, p)).map(([, x, y, label]) => ({ x: r.left + r.width * x, y: r.top + r.height * y, label, el: body }));
      }
    }));
  }

  // Every pane and divider is drawn as a child of one box and placed by a
  // rectangle computed from the tree, so a drop that gives a pane a new
  // parent split moves no element: a moved element would lose its scroll
  // position and editor state, and an extension frame would load again.
  // A length is a share of the box plus a number of `--split-gap`s.
  type Length = [share: number, gaps: number];
  interface Rect { x: Length; y: Length; w: Length; h: Length }
  interface Divider { split: SplitNode; a: number }
  const calc = ([share, gaps]: Length) => `calc(${Number((share * 100).toFixed(4))}% + ${Number(gaps.toFixed(4))} * var(--split-gap))`;
  const rectStyle = (r: Rect | undefined) => (r ? { "--x": calc(r.x), "--y": calc(r.y), "--w": calc(r.w), "--h": calc(r.h) } : {});

  // Each node's rectangle, and where each divider of a split starts along
  // it. Plain functions, not memos: the workspace is built outside a
  // reactive root, and a tree of a few panes is cheap to walk.
  const geometry = () => {
    structure(); resized();
    const { width, height, gap } = room();
    const rects = new Map<LayoutNode, Rect>();
    const gaps = new Map<SplitNode, Length[]>();
    const lay = (node: LayoutNode, r: Rect) => {
      rects.set(node, r);
      if (node.type !== "split") return;
      const row = node.dir === "row";
      const total = node.sizes.reduce((a, b) => a + b, 0) || 1;
      const n = node.children.length;
      const [share, gaps0] = row ? r.w : r.h;
      let at = row ? r.x : r.y;
      const starts: Length[] = [];
      const length = share * (row ? width : height) + gaps0 * gap;
      const sizes = length > 0 ? fitted(node, length - gap * (n - 1), gap) : node.sizes.map((s) => s / total);
      node.children.forEach((child, i) => {
        const part = sizes[i];
        const len: Length = [share * part, (gaps0 - (n - 1)) * part];
        lay(child, row ? { ...r, x: at, w: len } : { ...r, y: at, h: len });
        at = [at[0] + len[0], at[1] + len[1]];
        if (i < n - 1) { starts.push(at); at = [at[0], at[1] + 1]; }
      });
      gaps.set(node, starts);
    };
    lay(layout.root, { x: [0, 0], y: [0, 0], w: [1, 0], h: [1, 0] });
    return { rects, gaps };
  };
  const dividers = () => {
    structure();
    const out: Divider[] = [];
    const walk = (node: LayoutNode) => {
      if (node.type !== "split") return;
      node.children.forEach((child, i) => { if (i) out.push({ split: node, a: i - 1 }); walk(child); });
    };
    walk(layout.root);
    return out;
  };
  // The panes in the order they first appeared: a new pane is appended and a
  // gone one removed, so rendering never takes an element that stays out of
  // the document. `sortPanes` reorders them afterwards.
  let drawn: (LeafNode | MainNode)[] = [];
  const drawOrder = () => {
    const live = panes();
    // Solid adds new panes in front of the element after its last old one. In
    // screen order that element can be a pane it has just removed.
    if (drawn.some((n) => !live.includes(n))) arrangePanes(drawn);
    drawn = [...drawn.filter((n) => live.includes(n)), ...live.filter((n) => !drawn.includes(n))];
    return drawn;
  };
  // The panes top to bottom, then left to right, for keyboard and screen
  // reader order, which the drawing order above does not follow.
  const visualOrder = () => {
    const { rects } = geometry();
    const at = (l: Length) => l[0] * 1e4 + l[1];
    return [...panes()].sort((a, b) => {
      const ra = rects.get(a)!, rb = rects.get(b)!;
      return Math.round(at(ra.y) - at(rb.y)) || Math.round(at(ra.x) - at(rb.x));
    });
  };
  const paneEls = new Map<LayoutNode, HTMLElement>();
  const paneEl = (node: LayoutNode) => (el: HTMLElement) => { paneEls.set(node, el); onCleanup(() => { if (paneEls.get(node) === el) paneEls.delete(node); }); };
  // `moveBefore` moves an element without taking it out of the document, so
  // it keeps its focus and frames.
  function moveInto(parent: Movable, el: HTMLElement, before: Node | null = null) {
    if (parent.moveBefore && el.isConnected && parent.isConnected) parent.moveBefore(el, before);
    else parent.insertBefore(el, before);
    moves?.scrollBack(el);
  }
  // Where it is missing the drawing order stays, and the keys follow
  // `visualOrder` instead.
  let box!: HTMLDivElement;
  const sortPanes = () => arrangePanes(visualOrder());
  function arrangePanes(order: LayoutNode[]) {
    if (!(box as Movable).moveBefore) return;
    const want = order.map((n) => paneEls.get(n)).filter((e): e is HTMLElement => !!e);
    want.forEach((el, i) => { if (box.children[i] !== el) moveInto(box, el, box.children[i] || null); });
  }

  function DividerView(props: { divider: Divider }) {
    const { split, a } = props.divider;
    const row = split.dir === "row";
    const style = () => {
      const g = geometry();
      const r = g.rects.get(split);
      const at = g.gaps.get(split)?.[a];
      if (!r || !at) return {};
      return rectStyle(row ? { ...r, x: at, w: [0, 1] } : { ...r, y: at, h: [0, 1] });
    };
    return (
      <div
        class={`divider ${row ? "v" : "h"}`}
        style={style()}
        role="separator"
        tabIndex={0}
        aria-label="Resize panes"
        aria-orientation={row ? "vertical" : "horizontal"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={(resized(), share(split, a))}
        onPointerDown={(e) => { e.preventDefault(); moves?.press(e, props.divider); }}
      />
    );
  }

  // A pane shown full screen covers the sidebar, so no strip counts then.
  const stripAtLeft = () => {
    if (full()) return false;
    const node = leaves(layout).find((n) => n.type === "main");
    const r = node && geometry().rects.get(node);
    return !!r && r.x[0] === 0 && r.x[1] === 0;
  };

  function MainPane(props: { node: MainNode }) {
    const node = props.node;
    const s = useStore(store);
    return (
      <div class="leaf main-leaf" classList={{ "pane-on": shown(node), full: full() === node }} style={rectStyle(geometry().rects.get(node))} ref={paneEl(node)}
        onFocusIn={() => { lastPane = node; }} onPointerDown={() => { lastPane = node; }}
        role="region" aria-label={(tick(), s(), tabName(layout.tabs[layout.active]))}>
        <Tabs node={node} />
        <div class="leaf-body" ref={(body) => { dropBody(() => node, body); onCleanup(observeTile(body)); }}><div class="drop-overlay" hidden />{main}</div>
      </div>
    );
  }

  function Leaf(props: { leaf: LeafNode }) {
    const leaf = props.leaf;
    const s = useStore(store);
    // The leaf object stays across drops while its widgets change in place.
    const widgets = createMemo(() => (structure(), tick(), [...leaf.widgets]));
    const active = createMemo(() => (structure(), tick(), leaf.active));
    const widget = () => widgets()[active()];
    return (
      <section class="leaf" classList={{ many: widgets().length > 1, "pane-on": shown(leaf), full: full() === leaf }} style={rectStyle(geometry().rects.get(leaf))} ref={paneEl(leaf)}
        onFocusIn={() => { lastPane = leaf; }} onPointerDown={() => { lastPane = leaf; }}
        aria-label={(tick(), s(), widget() ? widgetTitle(store, widget()) : undefined)} data-kind={widget()?.kind} data-route={widget()?.kind === SCREEN_WIDGET.kind ? widget().route || undefined : undefined}>
        <header class="leaf-head" classList={{ over: widgets().length === 1 && full() !== leaf && !narrow() }} onPointerLeave={(e) => { delete e.currentTarget.dataset.shut; }} ref={(head) => {
          listTarget(head, ".wtab", (p) => accepts(leaf, "center", p, true), (p, at) => drop(leaf, "center", p, at), "widget", (i) => selectWidget(leaf, i));
          ownMenu(head, () => barMenu(head, leaf));
        }}>
          <div class="wtabs" role="tablist">
            <For each={widgets()}>{(w, index) => {
              const remove = () => closeWidget(leaf, index());
              return (
                <ExtensionMenu extensionId={extensionOf(w.kind === SCREEN_WIDGET.kind ? w.route : w.kind)} go={nav.go}>
                <div class="wtab-item" role="presentation">
                  <button
                    class="wtab"
                    role="tab"
                    aria-selected={index() === active() ? "true" : "false"}
                    title="Drag to move. Shift+arrows dock it to an edge of the screen. Delete closes it."
                    ref={(b) => { paneTabMenu(b, () => ({ route: routeFor(w), close: remove })); }}
                    onClick={() => selectWidget(leaf, index())}
                    aria-keyshortcuts="Delete"
                    onKeyDown={(e) => { if (e.key === "Delete") { e.preventDefault(); remove(); } else moves?.titleKeys(e, leaf, index()); }}
                    {...draggable(() => ({ type: "widget", leaf, index: index() }), () => widgetTitle(store, w))}
                  >
                    <span class="title" data-bold={(tick(), s(), widgetTitle(store, w))}>{(tick(), s(), widgetTitle(store, w))}</span>
                  </button>
                  {/* With one widget the pane's own Close pane button closes it. */}
                  <Show when={widgets().length > 1}>
                    <IconButton size="sm" class="close" label={`Close ${(tick(), s(), widgetTitle(store, w))}`} tabIndex={-1} aria-hidden="true" onClick={remove}><X size={16} /></IconButton>
                  </Show>
                </div>
                </ExtensionMenu>
              );
            }}</For>
          </div>
          <LeafActions>
            <FullToggle node={leaf} />
            <IconButton class="leaf-close" label="Close pane" onClick={() => closePane(leaf)}><X size={16} /></IconButton>
          </LeafActions>
        </header>
      </section>
    );
  }

  // Each widget is drawn in a body of its own, which moves with it from pane
  // to pane, so its text and frames stay. Some stay loaded while another
  // tab is shown (pane_tabs.ts).
  const bodies = new Map<Widget, Body & { dispose: () => void }>();
  const leafOf = (w: Widget) => leaves(layout).find((n): n is LeafNode => n.type === "leaf" && n.widgets.includes(w))!;
  const makeBody = (w: Widget) => createRoot((dispose): Body & { dispose: () => void } => {
    const s = useStore(store);
    const [size, setSize] = createSignal<TileSize>("full");
    const buttons = (<div class="leaf-tools" />) as HTMLElement;
    new MutationObserver(() => setTooled((n) => n + 1)).observe(buttons, { childList: true, subtree: true });
    // Read again on each store change: an extension registers its
    // widgets once it has started, which can be after this pane drew.
    const component = createMemo(() => (s(), widgetByKind(w.kind)?.component));
    // A widget that throws says so, with a retry, instead of leaving
    // its body empty; the error goes to the diagnostics log.
    const drawn = <Show when={component()} keyed fallback={
      <Show when={extensionOf(w.kind)} fallback={<WidgetBody><WidgetEmpty text="Unknown widget" /></WidgetBody>}>{(id) =>
        <MissingWidget store={store} extensionId={id()} go={nav.go} close={() => {
          const at = leafOf(w);
          if (at.widgets.length === 1) closePane(at);
          else closeWidget(at, at.widgets.indexOf(w));
        }} />}</Show>
    }>{(c) => {
      // Not a Suspense: it would hide the whole widget again each time
      // something inside it loads.
      const [loading, setLoading] = createSignal(false);
      const slow = c.preload && setTimeout(() => setLoading(true), LOADING_DELAY);
      const settled = () => { clearTimeout(slow); setLoading(false); };
      c.preload?.().then(settled, settled);
      onCleanup(() => clearTimeout(slow));
      return <ErrorBoundary fallback={(error, reset) => {
        recordError(error);
        return <WidgetBody><WidgetEmpty text="This widget couldn't be shown" action={<Button variant="link" size="sm" onClick={reset}>Try again</Button>} /></WidgetBody>;
      }}>
        <Show when={loading()}><WidgetBody><WidgetEmpty text="Loading" /></WidgetBody></Show>
        <Dynamic component={c} store={store} nav={nav} config={w} view={view} tools={tools} size={size} head={() => buttons} />
      </ErrorBoundary>;
    }}</Show>;
    const el = (<div class="leaf-body"><div class="drop-overlay" hidden />{drawn}</div>) as HTMLElement;
    dropBody(() => leafOf(w), el);
    onCleanup(observeTile(el, setSize));
    return { el, tools: buttons, dispose };
  });
  function dropBodyOf(w: Widget) {
    const { el, tools, dispose } = bodies.get(w)!;
    bodies.delete(w);
    dispose();
    el.remove();
    tools.remove();
  }
  // Puts every body in the pane its widget is in. Run before panes that go are
  // taken out, and after new ones came in.
  function placeBodies() {
    const live = new Set<Widget>();
    for (const leaf of leaves(layout)) {
      const pane = paneEls.get(leaf);
      if (leaf.type === "leaf") leaf.widgets.forEach((w, i) => {
        live.add(w);
        const on = i === leaf.active;
        if (!pane || !(on || bodies.has(w))) return;
        if (!bodies.has(w)) bodies.set(w, untrack(() => makeBody(w)));
        const { el, tools } = bodies.get(w)!, bar = pane.querySelector(".leaf-actions-list")!;
        el.className = on ? "leaf-body" : "leaf-kept";
        if (el.parentNode !== pane) moveInto(pane, el);
        if (!on) tools.remove();
        else if (tools.parentNode !== bar) bar.prepend(tools);
      });
    }
    const off = [...bodies].filter(([w, { el }]) => !live.has(w) || el.className !== "leaf-body");
    for (const [w] of moves ? moves.unload(off, live) : off) dropBodyOf(w);
  }

  function share(split: SplitNode, a: number) {
    const total = split.sizes.reduce((x, y) => x + y, 0) || 1;
    return Math.round((split.sizes[a] / total) * 100);
  }

  function measure(tiles: HTMLElement) {
    if (typeof ResizeObserver !== "function") return;
    const seen = new ResizeObserver(() => setRoom({ width: tiles.clientWidth, height: tiles.clientHeight, gap: parseFloat(getComputedStyle(tiles).getPropertyValue("--split-gap")) || 0 }));
    seen.observe(tiles);
    onCleanup(() => seen.disconnect());
  }

  function hold(on: boolean) {
    resizing = on;
    if (on) return;
    // What waited: this device's edit, else what the server sent.
    if (dirty) save();
    else ws.update();
  }

  const dispose = mount(() => {
    createEffect(() => { structure(); el.classList.toggle("has-toc", leaves(layout).some((n) => n.type === "leaf" && n.widgets.some((w) => w.kind === "toc"))); });
    createEffect(() => el.classList.toggle("narrow", narrow()));
    createEffect(() => { structure(); sortPanes(); loadMoves(); });
    createEffect(() => { structure(); tick(); narrow(); placeBodies(); });
    return (
      <div class="tiles" ref={measure}>
        <div class="panes" ref={box}>
          <For each={drawOrder()}>{(node) => (node.type === "main" ? <MainPane node={node} /> : <Leaf leaf={node} />)}</For>
        </div>
        <For each={dividers()}>{(divider) => <DividerView divider={divider} />}</For>
      </div>
    );
  }, el);
  const switcher = document.createElement("div");
  switcher.className = "pane-switch-slot";
  const disposeSwitcher = mount(() => <Switcher />, switcher);
  const widgetPicker = document.createElement("div");
  widgetPicker.className = "widget-picker";
  const disposePicker = mount(() => <WidgetPicker />, widgetPicker);

  const ws: Workspace = {
    el,
    main,
    switcher,
    widgetPicker,
    paneRoute: () => {
      const node = activePane();
      if (!node) return null;
      // Focus in the sidebar or the header is in no pane.
      const at = document.activeElement;
      if (!narrow() && at && at !== document.body && !at.closest(".leaf, [role=dialog]")) return null;
      return routeFor(node.widgets[node.active]) ?? "";
    },
    full: () => !!full(),
    leaveFull: () => setFull(null),
    tabs: () => (tick(), layout.tabs.map((tab, i) => ({ label: tabName(tab), active: i === layout.active }))),
    stripAtLeft,
    activateTab: activate,
    closeTab,
    reopenTab,
    splitRight,
    newTab: () => tools.openTab(store.pref("start_page") || "today"),
    widgetKinds: () => offered().map((def) => ({ kind: def.kind, name: def.name })),
    async addWidget(kind) {
      const before = new Set(leaves(layout));
      await place({ type: "kind", kind }, beside());
      const added = leaves(layout).findIndex((n) => !before.has(n));
      if (added >= 0) setPane(added);
    },
    async openWidget(kind, config) {
      const find = () => leaves(layout).findIndex((n) => n.type === "leaf" && n.widgets.some((w) => w.kind === kind));
      let at = find();
      if (at < 0) {
        if (!config) return this.addWidget(kind);
        const { node, side } = beside(mainNode());
        const widget = { kind, ...config };
        change(`${widgetTitle(store, widget)} added`, () => { dockWidget(layout, widget, node, side); }, true);
        at = find();
      }
      const leaf = leaves(layout)[at] as LeafNode;
      const i = leaf.widgets.findIndex((w) => w.kind === kind);
      if (config) { Object.assign(leaf.widgets[i], config); save(); }
      selectWidget(leaf, i);
      setPane(at);
      if (full() !== leaf) setFull(null);
    },
    get layout() { return layout; },
    get activeTab() { return layout.tabs[layout.active]; },
    view,
    // The shell reports where the active tab went.
    setRoute(path) {
      setRouteSignal(path);
      // Going somewhere shows it, even when another pane was on screen.
      showMain();
      const tab = layout.tabs[layout.active];
      if (restore && synced) {
        restore = false;
        if (tab.route !== path) {
          nav.go(tab.route);
          return;
        }
      }
      const other = tab.route === path ? -1 : tabShowing(layout, path);
      if (other >= 0) {
        layout.active = other;
        save({ route: true });
      } else if (tab.route !== path) {
        tab.route = path;
        delete tab.filter;
        save({ route: true });
      }
      setTick((n) => n + 1);
    },
    // A tab with a local filter reports its edits here instead of through the hash.
    setTabFilter(filter) {
      layout.tabs[layout.active].filter = filter as Record<string, unknown>;
      save({ route: true });
      setTick((n) => n + 1);
    },
    setTabRoute(path) {
      setRouteSignal(path);
      layout.tabs[layout.active].route = path;
      save({ route: true });
      setTick((n) => n + 1);
    },
    openTab: tools.openTab,
    showInTab(path, extra = {}) {
      const other = extra.filter ? -1 : tabShowing(layout, path);
      if (other >= 0) return activate(other);
      layout.tabs[layout.active] = { route: path, ...extra };
      changed();
      onTabChange();
    },
    closeActive,
    update() {
      // A drag ends with another update.
      if (resizing && store.accountId === account) return void setTick((n) => n + 1);
      if (store.accountId !== account) {
        // Another workspace: its saved layout and active tab open once it loads.
        account = store.accountId;
        closed.length = 0;
        synced = false;
        dirty = false;
        restore = true;
        fresh = store.meFromServer;
        edited = false;
        held = false;
        clearTimeout(saveTimer);
      }
      const fromServer = normalizeLayout(store.preferences.layout);
      if (!fresh && store.meFromServer) {
        fresh = true;
        if (synced && !edited && stable(fromServer) !== kept) {
          // Another device changed the layout since this copy was kept: open
          // the server's as on a first sync.
          synced = false;
          restore = restoreTab;
        } else if (synced && held) save();
      }
      if (!synced && loaded()) {
        // First sync: take the saved layout and put the open route in its active tab.
        synced = true;
        dirty = false;
        held = false;
        if (!fresh) kept = stable(fromServer);
        const moved = !restore && keepScreen(fromServer, true);
        layout = fromServer;
        const saved = layout.tabs[layout.active].route;
        if (restore && route() && saved !== route()) nav.go(saved);
        if (moved) save({ route: true });
        restore = false;
        setStructure((n) => n + 1);
      } else if (fresh && !dirty) {
        // Not saved: two open windows would replace each other's tab without end.
        // The text goes back first: it tells two tabs on the same list apart.
        keepText(fromServer);
        keepScreen(fromServer);
        // Both sides normalized: the saved copy has its split sizes rescaled,
        // and that float difference alone must not rebuild every pane.
        const theirs = normalizeLayout(fromServer), ours = normalizeLayout(layout);
        if (stable(theirs) !== stable(ours)) {
          // With only tabs changed the panes stay as they are.
          if (stable(theirs.root) === stable(ours.root)) Object.assign(layout, { tabs: fromServer.tabs, active: fromServer.active });
          else {
            moves?.adopt(layout, fromServer);
            layout = fromServer;
          }
          setStructure((n) => n + 1);
        }
      }
      setTick((n) => n + 1);
    },
    shortcut(e) {
      if (e.key === "Escape" && trayOpen()) {
        e.preventDefault();
        setTrayOpen(false);
        widgetPicker.querySelector("button")?.focus();
        return true;
      }
      if (e.key === "Escape" && full()) {
        e.preventDefault();
        // A held key only does the first step. A drag ends on its own listener,
        // which runs after this one.
        if (!e.repeat && !dragging() && !closeOver?.()) setFull(null);
        return true;
      }
      // A bar that the pointer opened covers part of its widget, so Escape
      // closes it until the pointer leaves (WCAG 1.4.13).
      if (e.key === "Escape") {
        const bar = el.querySelector<HTMLElement>(".leaf-head.over:hover");
        if (bar) bar.dataset.shut = "";
      }
      if (e.key === "F6" && moves?.nextPane(e)) return true;
      const asked = appShortcut(e);
      if (asked === "reopen-tab") { e.preventDefault(); reopenTab(); return true; }
      if (asked === "new-tab") { e.preventDefault(); tools.openTab(store.pref("start_page") || "today"); return true; }
      if (asked === "close-tab") { e.preventDefault(); closeActive(); return true; }
      if (desktopKeys() && (e.ctrlKey || e.metaKey) && e.key === "Tab") { e.preventDefault(); activate((layout.active + (e.shiftKey ? -1 : 1) + layout.tabs.length) % layout.tabs.length); return true; }
      return false;
    },
    dispose() {
      ready = undefined;
      moves?.dispose();
      clearTimeout(saveTimer);
      document.removeEventListener("click", onDocumentClick);
      narrowQuery?.removeEventListener("change", onNarrow);
      for (const w of [...bodies.keys()]) dropBodyOf(w);
      dispose();
      disposeSwitcher();
      disposePicker();
    }
  };
  return ws;
}
