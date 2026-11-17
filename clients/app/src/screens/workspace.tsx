import { createSignal, createMemo, createEffect, onCleanup, For, Show, type JSX } from "solid-js";
import { render as mount, Dynamic } from "solid-js/web";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { attempt } from "../notify";
import { X } from "lucide-solid";
import { normalizeLayout, leaves, dockWidget, addWidget, removeWidget, moveWidget, resizeSplit, moveTab, openTab as openTabIn, closeTab as closeTabIn, type Layout, type LayoutNode, type LeafNode, type SplitNode, type Widget, type Tab, type Target, type Side } from "../layout";
import { WIDGETS, widgetByKind as builtinByKind, WidgetIcon, widgetTitle as builtinTitle, pickRecord, type View, type WidgetDef } from "./widgets";
import { draggable, dropTarget, bridgeTaskDrag, type Payload } from "../dnd";
import { hostFor } from "../extensions/host";
import { ExtensionWidget } from "../extensions/widget";
import { ExtensionMenu, extensionOf } from "../extensions/menu";
import { SCREEN_WIDGET } from "./screen_widget";
import { ROUTE_NAMES } from "./routes";
import { currentRoute } from "../merged_routes";
import { observeTile, CARD_COLUMN, CARDS_BESIDE_WIDTH, type TileSize } from "~/ui/responsive";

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

type Zone = Side | "center";

// The edge of `rect` nearest to (x, y), relative to its size: the side a
// drop on a pane's body splits it on.
export function zoneAt(rect: DOMRect, x: number, y: number): Side {
  const px = (x - rect.left) / rect.width;
  const py = (y - rect.top) / rect.height;
  const edges: [Side, number][] = [["left", px], ["right", 1 - px], ["top", py], ["bottom", 1 - py]];
  return edges.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

// Below this width the panes are shown one at a time instead of tiled.
export const NARROW = "(max-width: 767.98px)";

export interface Workspace {
  el: HTMLElement;
  main: HTMLElement;
  // The pane switcher the shell puts in its top bar on narrow screens.
  switcher: HTMLElement;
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
export function workspace(store: Store, nav: Nav, { onTabChange, restoreTab = false }: { onTabChange: () => void; restoreTab?: boolean }): Workspace {
  const main = document.createElement("div");
  main.className = "main";
  const el = document.createElement("div");
  el.className = "workspace";
  let layout = normalizeLayout(store.preferences.layout);
  // Edits not yet on the server; a sync must not overwrite them.
  let dirty = false;
  // A divider drag holds the layout: neither the save timer nor a store
  // change may swap it out from under the pointer.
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
  // Bumped when the tree changes shape (the panes are rebuilt) and when
  // only tabs, titles or the active tab changed.
  const [structure, setStructure] = createSignal(1);
  const [tick, setTick] = createSignal(0);
  const [trayOpen, setTrayOpen] = createSignal(false);
  // The tab button of each widget, to refocus after a keyboard move.
  const tabEls = new WeakMap<Widget, HTMLElement>();
  // On a narrow screen one pane is shown: this index into `leaves(layout)`.
  // It is not saved, so the tiled layout comes back unchanged when the
  // window widens.
  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => setNarrow(!!narrowQuery?.matches);
  narrowQuery?.addEventListener("change", onNarrow);
  const [pane, setPane] = createSignal(0);
  const panes = () => (structure(), leaves(layout));
  const shownPane = () => Math.min(pane(), panes().length - 1);
  const showMain = () => setPane(Math.max(0, leaves(layout).findIndex((n) => n.type === "main")));
  const shown = (node: LayoutNode) => narrow() && panes()[shownPane()] === node;
  // The `widget_placement` preference: widgets as cards in a column of the
  // main panel instead of panes. Only the rendering changes; the saved tree
  // stays as it is, so switching back brings the same panes.
  const [inside, setInside] = createSignal(store.pref("widget_placement") === "inside");

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function save() {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      // The drag's release saves again.
      if (!synced || resizing || store.accountId !== account) return;
      const snapshot = JSON.parse(JSON.stringify(layout));
      dirty = false;
      attempt(() => store.updatePreferences({ layout: snapshot }));
    }, SAVE_DELAY);
  }

  // Each rendered leaf's active-widget setter, so switching widgets re-renders
  // that leaf alone instead of rebuilding the tree and every pane in it.
  const leafActive = new WeakMap<LeafNode, (i: number) => void>();
  function selectWidget(leaf: LeafNode, i: number) {
    if (leaf.active === i) return;
    leaf.active = i;
    const set = leafActive.get(leaf);
    if (!set) return changed({ structure: true });
    set(i);
    setTick((n) => n + 1);
    save();
  }

  function changed({ structure: shape = false } = {}) {
    save();
    if (shape) setStructure((n) => n + 1);
    setTick((n) => n + 1);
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
    if (w.kind.startsWith("ext:")) return widgetByKind(w.kind)?.name || w.kind;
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

  // A list of tabs or cards as a drop target: the insertion point comes
  // from the pointer against each item's middle along `axis` and is marked
  // on that item.
  function listTarget(list: HTMLElement, selector: string, accepts: (p: Payload) => boolean, drop: (p: Payload, at: number) => void, axis: "x" | "y" = "x") {
    const indexAt = (e: MouseEvent) => {
      const items = [...list.querySelectorAll(selector)];
      const i = items.findIndex((t) => {
        const r = t.getBoundingClientRect();
        return axis === "x" ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
      });
      return i < 0 ? items.length : i;
    };
    const clear = () => {
      list.classList.remove("drop-active");
      for (const t of list.querySelectorAll(".drop-before, .drop-after")) t.classList.remove("drop-before", "drop-after");
    };
    onCleanup(dropTarget(list, {
      accepts,
      over: (p, e) => {
        clear();
        list.classList.add("drop-active");
        const i = indexAt(e);
        const items = list.querySelectorAll(selector);
        (items[i] || items[items.length - 1])?.classList.add(items[i] ? "drop-before" : "drop-after");
      },
      leave: clear,
      drop: (p, e) => drop(p, indexAt(e))
    }));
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
      removeWidget(layout, p.leaf, p.index);
      openTabIn(layout, route, widget.kind === "tasks" && widget.filter ? { filter: widget.filter as Record<string, unknown> } : {});
      changed({ structure: true });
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
    return !!widgetFor(p);
  }
  async function drop(node: LayoutNode, zone: Zone, p: Payload, at?: number) {
    if (!accepts(node, zone, p, at != null)) return;
    const target: Target = zone === "center" ? { leaf: node as LeafNode, at } : { node, side: zone };
    await place(p, target);
  }
  async function place(p: Payload, target: Target) {
    if (p.type === "widget") {
      moveWidget(layout, p.leaf, p.index, target);
    } else {
      const widget = widgetFor(p);
      if (!widget) return;
      if (p.type === "task" && !p.task_id) return;
      if (p.type === "kind") {
        const needs = widgetByKind(p.kind)?.needs;
        if (needs) {
          const picked = await pickRecord(store, needs);
          if (!picked) return;
          Object.assign(widget, picked);
        }
      }
      if (p.type === "tab") closeTabIn(layout, p.index);
      if (target.leaf) addWidget(layout, target.leaf, widget, target.at);
      else dockWidget(layout, widget, target.node, target.side);
    }
    changed({ structure: true });
    if (p.type === "tab") onTabChange();
  }

  function tabName(given: Tab) {
    const merged = currentRoute(given.route);
    const tab = merged.filter ? { route: merged.route, filter: merged.filter } : { ...given, route: merged.route };
    const [head, id] = tab.route.split("/");
    if (head === "page") return id === "new" ? "New note" : store.pages.get(id)?.title || "Note";
    if (head === "routines" && id) return store.routines.get(id)?.name || "Routine";
    if (head === "tag" && id) return `#${decodeURIComponent(id)}`;
    if (head === "project" && id) return store.projects.get(id)?.name || "Project";
    if (head === "ext") return hostFor(store)?.viewEntry(id, tab.route.split("/")[2] || "")?.name || "Extension";
    if (head === "tasks") {
      const { tag, from, project_id, status } = tab.filter || {};
      if (tag) return `#${tag}`;
      if (status === "inbox" && !project_id) return "Inbox";
      if (project_id) return store.projects.get(String(project_id))?.name || "Project";
      return from ? String(from) : ROUTE_NAMES.tasks;
    }
    return ROUTE_NAMES[head] || head;
  }

  function activate(i: number) {
    if (i === layout.active) return;
    layout.active = i;
    changed();
    onTabChange();
  }

  function closeTab(i: number) {
    closeTabIn(layout, i);
    changed();
    onTabChange();
  }

  // A click on a tray tile rebuilds the strip before the event reaches the
  // document, so the target is checked against the strip it was in.
  function onDocumentClick(e: MouseEvent) {
    if (trayOpen() && !(e.target as Element).closest?.(".tabs")) setTrayOpen(false);
  }
  document.addEventListener("click", onDocumentClick);

  function Tabs() {
    const s = useStore(store);
    return (
      <div class="tabs" ref={(head) => listTarget(head, ".tab", acceptsTab, dropOnTabs)}>
        <div class="tab-list" role="tablist">
          <For each={(tick(), layout.tabs)}>{(tab, i) => (
            <ExtensionMenu extensionId={(tick(), extensionOf(tab.route))} go={nav.go}>
            <div class="tab-item" role="presentation">
              <button
                class="tab"
                role="tab"
                aria-selected={(tick(), i() === layout.active) ? "true" : "false"}
                onClick={() => activate(i())}
                onAuxClick={(e) => { if (e.button === 1) closeTab(i()); }}
                onKeyDown={(e) => { if (e.key === "Delete") { e.preventDefault(); closeTab(i()); } }}
                {...draggable({ type: "tab", index: i() }, () => tabName(tab))}
              >
                <span class="label">{(tick(), s(), tabName(tab))}</span>
              </button>
              <button type="button" class="close" aria-label={`Close ${(tick(), s(), tabName(tab))}`} onClick={() => closeTab(i())}>×</button>
            </div>
            </ExtensionMenu>
          )}</For>
        </div>
        <button class="icon-btn" aria-label="New tab" title="New tab (Ctrl T)" onClick={() => tools.openTab(store.pref("start_page") || "today")}>+</button>
        <span class="spacer" />
        <button class="icon-btn" aria-label="Widgets" title="Widgets" aria-expanded={trayOpen() ? "true" : "false"} onClick={(e) => { e.stopPropagation(); setTrayOpen(!trayOpen()); }}>▣</button>
        <div class="tray" hidden={!trayOpen()}>
          <Show when={trayOpen()}>
            <For each={[...WIDGETS, ...extensionDefs()]}>{(def) => (
              <ExtensionMenu extensionId={extensionOf(def.kind)} go={(path) => { setTrayOpen(false); nav.go(path); }}>
                <button
                  class="widget-tile"
                  title="Drag anywhere, or click to add on the right"
                  onClick={() => place({ type: "kind", kind: def.kind }, { node: layout.root, side: "right" })}
                  {...draggable({ type: "kind", kind: def.kind }, def.name)}
                ><WidgetIcon def={def} /><span class="label">{def.name}</span></button>
              </ExtensionMenu>
            )}</For>
          </Show>
        </div>
      </div>
    );
  }

  // Every pane's widgets as one row of tabs, for narrow screens where the
  // leaves are shown one at a time and their own headers are hidden. The
  // main view is one entry, named after its active tab.
  function Switcher() {
    const s = useStore(store);
    const pick = (i: number, leaf: LeafNode | null, w: number) => {
      setPane(i);
      if (leaf) selectWidget(leaf, w);
    };
    const shownLeaf = () => {
      const node = panes()[shownPane()];
      return node?.type === "leaf" ? node : null;
    };
    const remove = (leaf: LeafNode) => {
      const last = leaf.widgets.length === 1;
      removeWidget(layout, leaf, leaf.active);
      if (last) showMain();
      changed({ structure: true });
    };
    return (
      <Show when={narrow() && panes().length > 1}>
        <div class="pane-switch" role="tablist" aria-label="Panes">
          <For each={panes()}>{(node, i) => (
            <Show when={node.type === "leaf" && node} fallback={
              <button type="button" role="tab" aria-selected={i() === shownPane() ? "true" : "false"} onClick={() => pick(i(), null, 0)}>
                {(tick(), s(), tabName(layout.tabs[layout.active]))}
              </button>
            }>{(leaf) => (
              <For each={(structure(), [...leaf().widgets])}>{(w, wi) => (
                <button type="button" role="tab" aria-selected={(tick(), i() === shownPane() && leaf().active === wi()) ? "true" : "false"} onClick={() => pick(i(), leaf(), wi())}>
                  {(tick(), s(), widgetTitle(store, w))}
                </button>
              )}</For>
            )}</Show>
          )}</For>
        </div>
        <Show when={shownLeaf()}>{(leaf) => (
          <button type="button" class="tool" aria-label={`Remove ${(tick(), s(), widgetTitle(store, leaf().widgets[leaf().active]))}`} title="Remove" onClick={() => remove(leaf())}><X size={18} /></button>
        )}</Show>
      </Show>
    );
  }

  // A node's body as a drop target: a drop splits it on the edge nearest
  // the pointer, and an overlay previews the half the new leaf would take.
  // Adding a tab is the header's job.
  function dropBody(node: LayoutNode, body: HTMLElement) {
    const overlay = document.createElement("div");
    overlay.className = "drop-overlay";
    overlay.hidden = true;
    body.append(overlay);
    let zone: Side | null = null;
    onCleanup(dropTarget(body, {
      accepts: (p) => !!widgetFor(p),
      over: (p, e) => {
        const rect = body.getBoundingClientRect();
        zone = zoneAt(rect, e.clientX, e.clientY);
        if (!accepts(node, zone, p)) { zone = null; overlay.hidden = true; return; }
        overlay.hidden = false;
        overlay.className = `drop-overlay ${zone}${Math.min(rect.width, rect.height) < SMALL ? " line" : ""}`;
      },
      leave: () => { zone = null; overlay.hidden = true; },
      drop: (p) => { if (zone) drop(node, zone, p); }
    }));
  }

  // The grid template for a split. Shares are scaled to sum to 1: fr
  // tracks below 1 in total leave the rest of the row empty. A plain `fr`
  // track cannot shrink below its content, so each is a minmax and the leaf
  // scrolls instead.
  function tracks(split: SplitNode) {
    const total = split.sizes.reduce((a, b) => a + b, 0) || 1;
    return split.sizes.map((s) => `minmax(0, ${Number((s / total).toFixed(4))}fr)`).join(" auto ");
  }

  function Node(props: { node: LayoutNode }): JSX.Element {
    const node = props.node;
    if (node.type === "main") {
      return (
        <div class="leaf main-leaf" classList={{ "pane-on": shown(node) }}>
          <Tabs />
          <div class="leaf-body" ref={(body) => { dropBody(node, body); onCleanup(observeTile(body)); }}>{main}</div>
        </div>
      );
    }
    if (node.type === "leaf") return <Leaf leaf={node} />;
    const parts: JSX.Element[] = [];
    node.children.forEach((child, i) => {
      if (i) {
        parts.push(
          <div
            class={`divider ${node.dir === "row" ? "v" : "h"}`}
            role="separator"
            tabIndex={0}
            aria-label="Resize panes"
            aria-orientation={node.dir === "row" ? "vertical" : "horizontal"}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={share(node, i - 1)}
            onPointerDown={(e) => startResize(e, node, i - 1, i)}
            onKeyDown={(e) => resizeByKey(e, node, i - 1)}
          />
        );
      }
      parts.push(<Node node={child} />);
    });
    return (
      <div class="split" data-dir={node.dir} style={{ [node.dir === "row" ? "grid-template-columns" : "grid-template-rows"]: tracks(node) }}>{parts}</div>
    );
  }

  function Leaf(props: { leaf: LeafNode }) {
    const leaf = props.leaf;
    const s = useStore(store);
    const [active, setActive] = createSignal(leaf.active);
    leafActive.set(leaf, setActive);
    const widget = () => leaf.widgets[active()];
    const [size, setSize] = createSignal<TileSize>("full");
    const [head, setHead] = createSignal<HTMLElement>();
    return (
      <section class={`leaf${leaf.widgets.length > 1 ? " many" : ""}`} classList={{ "pane-on": shown(leaf) }} data-kind={widget().kind}>
        <header class="leaf-head" ref={(head) => listTarget(head, ".wtab", (p) => accepts(leaf, "center", p, true), (p, at) => drop(leaf, "center", p, at))}>
          <div class="wtabs" role="tablist">
            <For each={leaf.widgets}>{(w, index) => {
              const remove = () => { removeWidget(layout, leaf, index()); changed({ structure: true }); };
              return (
                <ExtensionMenu extensionId={extensionOf(w.kind === SCREEN_WIDGET.kind ? w.route : w.kind)} go={nav.go}>
                <div class="wtab-item" role="presentation">
                  <button
                    class="wtab"
                    role="tab"
                    aria-selected={index() === active() ? "true" : "false"}
                    title="Drag to move. Shift+arrows dock it to an edge of the screen. Delete removes it."
                    ref={(b) => tabEls.set(w, b)}
                    onClick={() => selectWidget(leaf, index())}
                    onKeyDown={(e) => { if (e.key === "Delete") { e.preventDefault(); remove(); } else widgetKeys(e, leaf, index()); }}
                    {...draggable({ type: "widget", leaf, index: index() }, () => widgetTitle(store, w))}
                  >
                    <span class="title">{(tick(), s(), widgetTitle(store, w))}</span>
                  </button>
                  <button type="button" class="close" aria-label={`Remove ${(tick(), s(), widgetTitle(store, w))}`} title="Remove" onClick={remove}>×</button>
                </div>
                </ExtensionMenu>
              );
            }}</For>
          </div>
          <div class="leaf-tools" ref={setHead} />
        </header>
        <div class="leaf-body" ref={(body) => { dropBody(leaf, body); onCleanup(observeTile(body, setSize)); }}>
          <Show when={widget()} keyed>{(w) => {
            const def = widgetByKind(w.kind);
            return def ? <Dynamic component={def.component} store={store} nav={nav} config={w} view={view} tools={tools} size={size} head={head} /> : <div class="empty">Unknown widget</div>;
          }}</Show>
        </div>
      </section>
    );
  }

  // Every widget of every leaf, in reading order: the cards of the main
  // panel when widgets are shown inside it.
  const cards = () => leaves(layout).flatMap((n) => (n.type === "leaf" ? n.widgets.map((_, index) => ({ leaf: n, index })) : []));

  // Puts a dropped payload before card `at` of the column, as a widget of
  // that card's leaf, or after the last card.
  function placeInColumn(p: Payload, at: number) {
    const all = cards();
    if (p.type === "widget") {
      const self = all.findIndex((c) => c.leaf === p.leaf && c.index === p.index);
      if (self < 0 || at === self || at === self + 1) return;
    }
    const last = all[all.length - 1];
    const target: Target = at < all.length ? { leaf: all[at].leaf, at: all[at].index }
      : last ? { leaf: last.leaf, at: last.index + 1 }
      : { node: layout.root, side: "right" };
    place(p, target);
  }

  // The main panel with the widgets as cards in a column on its right, or
  // under the content when the panel is too narrow for both.
  function Inside() {
    const [below, setBelow] = createSignal(false);
    const watch = (body: HTMLElement) => {
      if (typeof ResizeObserver !== "function") return;
      const observer = new ResizeObserver(() => {
        const width = body.getBoundingClientRect().width;
        if (width) setBelow(width < CARDS_BESIDE_WIDTH);
      });
      observer.observe(body);
      onCleanup(() => observer.disconnect());
    };
    const all = cards();
    return (
      <div class="leaf main-leaf inside">
        <Tabs />
        <div class="inside-body" classList={{ below: below() }} style={{ "--card-column": `${CARD_COLUMN}px` }} ref={watch}>
          <div class="leaf-body" ref={(body) => onCleanup(observeTile(body))}>{main}</div>
          <Show when={all.length}>
            <div class="wcards" ref={(list) => listTarget(list, ".wcard", (p) => (p.type !== "widget" || leaves(layout).includes(p.leaf)) && !!widgetFor(p), placeInColumn, "y")}>
              <For each={all}>{(c) => <Card leaf={c.leaf} index={c.index} />}</For>
            </div>
          </Show>
        </div>
      </div>
    );
  }

  function Card(props: { leaf: LeafNode; index: number }) {
    const { leaf, index } = props;
    const w = leaf.widgets[index];
    const def = widgetByKind(w.kind);
    const s = useStore(store);
    const [size, setSize] = createSignal<TileSize>("compact");
    const [head, setHead] = createSignal<HTMLElement>();
    const title = () => (tick(), s(), widgetTitle(store, w));
    const remove = () => removeCard(leaf, index);
    return (
      <ExtensionMenu extensionId={extensionOf(w.kind === SCREEN_WIDGET.kind ? w.route : w.kind)} go={nav.go}>
        <section class="wcard" data-kind={w.kind}>
          <header class="wcard-head" {...draggable({ type: "widget", leaf, index }, title)}>
            <button
              type="button"
              class="handle"
              aria-label={`Move ${title()}`}
              title="Drag to move. Shift+Up and Shift+Down move it in the column. Delete removes it."
              ref={(b) => tabEls.set(w, b)}
              onKeyDown={(e) => cardKeys(e, leaf, index)}
            >⠿</button>
            <span class="title">{title()}</span>
            <div class="leaf-tools" ref={setHead} />
            <button type="button" class="close" aria-label={`Remove ${title()}`} title="Remove" onClick={remove}>×</button>
          </header>
          <div class="wcard-body" ref={(body) => onCleanup(observeTile(body, setSize))}>
            {def ? <Dynamic component={def.component} store={store} nav={nav} config={w} view={view} tools={tools} size={size} head={head} /> : <div class="empty">Unknown widget</div>}
          </div>
        </section>
      </ExtensionMenu>
    );
  }

  function removeCard(leaf: LeafNode, index: number) {
    removeWidget(layout, leaf, index);
    changed({ structure: true });
  }

  // Shift+Up and Shift+Down move a card one place in the column; Delete removes it.
  function cardKeys(e: KeyboardEvent, leaf: LeafNode, index: number) {
    if (e.key === "Delete") {
      e.preventDefault();
      removeCard(leaf, index);
      return;
    }
    if (!e.shiftKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const widget = leaf.widgets[index];
    const self = cards().findIndex((c) => c.leaf === leaf && c.index === index);
    const at = e.key === "ArrowUp" ? self - 1 : self + 2;
    if (at < 0 || at > cards().length) return;
    placeInColumn({ type: "widget", leaf, index }, at);
    tabEls.get(widget)?.focus();
  }

  // Arrow keys on a widget tab walk the widget tabs; with Shift they dock
  // the widget to that edge of the screen, as a leaf of its own.
  function widgetKeys(e: KeyboardEvent, leaf: LeafNode, index: number) {
    const side = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" } as Record<string, Side>)[e.key];
    if (!side) return;
    e.preventDefault();
    if (!e.shiftKey) {
      const tabs = [...el.querySelectorAll<HTMLElement>(".wtab")];
      const step = side === "top" || side === "left" ? -1 : 1;
      tabs[(tabs.indexOf(e.currentTarget as HTMLElement) + step + tabs.length) % tabs.length]?.focus();
      return;
    }
    const widget = moveWidget(layout, leaf, index, { node: layout.root, side });
    changed({ structure: true });
    if (widget) tabEls.get(widget)?.focus();
  }

  // Drags the divider between children `a` and `b` of a split.
  function startResize(e: PointerEvent, split: SplitNode, a: number, b: number) {
    e.preventDefault();
    const divider = e.currentTarget as HTMLElement;
    const splitEl = divider.parentElement!;
    const row = split.dir === "row";
    const total = row ? splitEl.clientWidth : splitEl.clientHeight;
    const start = { x: e.clientX, y: e.clientY, a: split.sizes[a], b: split.sizes[b] };
    resizing = true;
    divider.setPointerCapture(e.pointerId);
    divider.classList.add("dragging");
    const move = (ev: PointerEvent) => {
      if (!total) return;
      const delta = (row ? ev.clientX - start.x : ev.clientY - start.y) / total;
      split.sizes[a] = start.a;
      split.sizes[b] = start.b;
      resizeSplit(layout, split, a, delta);
      splitEl.style[row ? "gridTemplateColumns" : "gridTemplateRows"] = tracks(split);
    };
    // On the window, so the drag still ends if the divider leaves the DOM
    // and takes its pointer capture with it.
    const win = divider.ownerDocument.defaultView!;
    const up = () => {
      resizing = false;
      divider.classList.remove("dragging");
      win.removeEventListener("pointermove", move);
      win.removeEventListener("pointerup", up);
      win.removeEventListener("pointercancel", up);
      save();
    };
    win.addEventListener("pointermove", move);
    win.addEventListener("pointerup", up);
    win.addEventListener("pointercancel", up);
  }

  function share(split: SplitNode, a: number) {
    const total = split.sizes.reduce((x, y) => x + y, 0) || 1;
    return Math.round((split.sizes[a] / total) * 100);
  }

  function resizeByKey(e: KeyboardEvent, split: SplitNode, a: number) {
    const row = split.dir === "row";
    const step = ({ [row ? "ArrowLeft" : "ArrowUp"]: -0.05, [row ? "ArrowRight" : "ArrowDown"]: 0.05 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const total = split.sizes.reduce((x, y) => x + y, 0) || 1;
    resizeSplit(layout, split, a, step * total);
    const divider = e.currentTarget as HTMLElement;
    divider.parentElement!.style[row ? "gridTemplateColumns" : "gridTemplateRows"] = tracks(split);
    divider.setAttribute("aria-valuenow", String(share(split, a)));
    save();
  }

  const dispose = mount(() => {
    // The whole tree is rebuilt when its shape changes, as the saved
    // layout is plain data without signals of its own. Narrow windows show
    // one pane at a time whatever the placement.
    const tree = createMemo(() => { structure(); return inside() && !narrow() ? <Inside /> : <Node node={layout.root} />; });
    createEffect(() => { structure(); el.classList.toggle("has-toc", leaves(layout).some((n) => n.type === "leaf" && n.widgets.some((w) => w.kind === "toc"))); });
    createEffect(() => el.classList.toggle("narrow", narrow()));
    return <>{tree()}</>;
  }, el);
  const switcher = document.createElement("div");
  switcher.className = "pane-switch-slot";
  const disposeSwitcher = mount(() => <Switcher />, switcher);
  bridgeTaskDrag(el);

  return {
    el,
    main,
    switcher,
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
      if (tab.route !== path) {
        tab.route = path;
        delete tab.filter;
        save();
      }
      setTick((n) => n + 1);
    },
    // A tab with a local filter reports its edits here instead of through the hash.
    setTabFilter(filter) {
      layout.tabs[layout.active].filter = filter as Record<string, unknown>;
      save();
      setTick((n) => n + 1);
    },
    setTabRoute(path) {
      setRouteSignal(path);
      layout.tabs[layout.active].route = path;
      save();
      setTick((n) => n + 1);
    },
    openTab: tools.openTab,
    showInTab(path, extra = {}) {
      layout.tabs[layout.active] = { route: path, ...extra };
      changed();
      onTabChange();
    },
    closeActive: () => closeTab(layout.active),
    update() {
      if (store.accountId !== account) {
        // Another workspace: its saved layout and active tab open once it loads.
        account = store.accountId;
        synced = false;
        dirty = false;
        restore = true;
        clearTimeout(saveTimer);
      }
      const fromServer = normalizeLayout(store.preferences.layout);
      if (!synced && loaded()) {
        // First sync: take the saved layout and put the open route in its active tab.
        synced = true;
        dirty = false;
        layout = fromServer;
        const tab = layout.tabs[layout.active];
        const current = route();
        if (current && tab.route !== current) {
          if (restore) {
            nav.go(tab.route);
          } else {
            tab.route = current;
            delete tab.filter;
            save();
          }
        }
        restore = false;
        setStructure((n) => n + 1);
      } else if (!dirty && !resizing && stable(fromServer) !== stable(normalizeLayout(layout))) {
        // Both sides normalized: the saved copy has its split sizes rescaled,
        // and that float difference alone must not rebuild every pane.
        layout = fromServer;
        setStructure((n) => n + 1);
      }
      setInside(store.pref("widget_placement") === "inside");
      setTick((n) => n + 1);
    },
    shortcut(e) {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "t") { e.preventDefault(); tools.openTab(store.pref("start_page") || "today"); return true; }
      if (mod && e.key === "w") { e.preventDefault(); closeTab(layout.active); return true; }
      if (mod && e.key === "Tab") { e.preventDefault(); activate((layout.active + (e.shiftKey ? -1 : 1) + layout.tabs.length) % layout.tabs.length); return true; }
      return false;
    },
    dispose() {
      clearTimeout(saveTimer);
      document.removeEventListener("click", onDocumentClick);
      narrowQuery?.removeEventListener("change", onNarrow);
      dispose();
      disposeSwitcher();
    }
  };
}
