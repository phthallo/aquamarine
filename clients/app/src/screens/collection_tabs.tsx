// The heading that Collections shares with each collection an extension's
// `listing` names, and the tabs of one collection.
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Check, ChevronDown, Ellipsis, Eye, EyeOff, Highlighter, PanelTop, Pencil, Plus, TableProperties, Trash2 } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { ViewEntry } from "../extensions/host";
import { hostFor } from "../extensions/hosts";
import { EXTENSION_ICONS } from "../extensions/icons";
import { isOwn, keptViews } from "../extensions/kept_views";
import { OWN_FIELDS } from "../extensions/own";
import { parseExtRoute, viewRoute } from "../ext_routes";
import { SEPARATOR, type MenuEntry } from "../actions/action";
import { extensionSettings } from "../actions/extension";
import { ActionMenuItems } from "../actions/menu";
import { COLLECTIONS, viewIcon } from "./nav";
import { isShown, setShown } from "./sidebar";
import { AdaptiveButton } from "~/ui/adaptive-button";
import { barFree, setTitleMenu } from "~/ui/bar_title";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import { TabMenuItem } from "~/ui/tab_menu_item";
import { savedViews } from "../views/generic/saved";
import { openFromTab, viewPanel, ViewTabs, type OwnTab, type Pick, type RowSlot } from "../views/generic/view_tabs";
import { sameSource, type ViewSource } from "../views/generic/types";

import "../styles/later/extension.css";
import "../styles/collections.css";

export type ListedView = ViewEntry & { listing: NonNullable<ViewEntry["listing"]> };
// The tabs kept from the last run stand in before the extensions start.
export const listedViews = (store: Store) =>
  (hostFor(store)?.views() ?? keptViews(store)).filter((v): v is ListedView => !!v.listing);

export const listedView = (store: Store, extensionId: string, collection: string) =>
  listedViews(store).find((v) => v.extensionId === extensionId && v.listing.collection === collection);

// The right-click and ⋯ menu of a collection.
function menuOf(store: Store, nav: Nav, view: ListedView): MenuEntry[] {
  const route = viewRoute(view.extensionId, view.id);
  return [
    openInNewTab(nav, route),
    isShown(store, route)
      ? { label: "Hide from sidebar", glyph: EyeOff, run: () => setShown(store, route, false) }
      : { label: "Show in sidebar", glyph: Eye, run: () => setShown(store, route, true) },
    ...(isOwn(view.extensionId) ? ownEntries(store, nav, view) : [extensionSettings(view.extensionId, nav.go)])
  ];
}
// The server renames and deletes it, so not while it can't be reached.
function ownEntries(store: Store, nav: Nav, { extensionId: id, id: viewId }: ListedView): MenuEntry[] {
  const own = hostFor(store)?.ownCollection(id);
  if (!own) return [];
  const disabled = store.offline;
  return [
    { label: "Rename", glyph: Pencil, disabled, run: () => void import("./own_rename").then((m) => m.renameCollection(store, id)) },
    { label: "Edit fields", glyph: TableProperties, run: () => nav.go(viewRoute(id, viewId, OWN_FIELDS)) },
    ...(own.can_delete ? [SEPARATOR, { label: "Delete", glyph: Trash2, danger: true, disabled, run: () => void import("./own_delete").then((m) => m.deleteCollection(store, id)) }] satisfies MenuEntry[] : [])
  ];
}
const openInNewTab = (nav: Nav, route: string) => ({ label: "Open in new tab", glyph: PanelTop, run: () => nav.openTab(route) });

const ALL = "all";
export const collectionPanel = (id: string, value = ALL) => viewPanel(id, value);

// A tab an extension's list has of its own, such as Unread in Saved.
export interface ListTab { path: string; label: string; icon: string; count: string; disabled: boolean }
const PATH = "path/";
export const listTabId = (path: string) => (path ? PATH + path : ALL);
// The tab the app adds to Saved's list, and draws (pdf/highlights_tab.tsx).
export const HIGHLIGHTS_TAB = "highlights";
export const hasHighlights = (extensionId: string) => extensionId === "saved";

// The row with the tabs of the list itself, which one of them opens. A row in
// a record's page has no tab for the list.
const listRow = (root: ParentNode, path: string) => [...root.querySelectorAll<HTMLElement>(".tab-row")].find((row) => {
  const paths = [...row.querySelectorAll<HTMLElement>('[role="tab"]')].map((t) => t.dataset.go);
  return paths.includes("") && paths.includes(path);
});

export function listTabs(html: string, path: string): ListTab[] {
  const root = document.createElement("template");
  root.innerHTML = html;
  return [...listRow(root.content, path)?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []].map((t) => ({
    path: t.dataset.go!, label: t.querySelector(".tab-label")?.textContent ?? "", icon: t.querySelector<HTMLElement>(".tab-icon")?.dataset.icon ?? "",
    count: t.querySelector(".count")?.textContent ?? "", disabled: t.disabled
  }));
}

// The route of one collection's own list, or of a saved view over it.
export const collectionViewRoute = (extensionId: string, collection: string, id: string) => `collections/${extensionId}/${collection}/${id}`;

// The heading, a menu of the collections with the one open here in it. In a
// widget or a split pane it opens a collection in the main view, as a link
// there does. `current` is the route of the collection, `label` its name. On a
// phone the menu is the title in the top bar, and the heading is only for
// screen readers.
export function CollectionHead(props: { store: Store; nav: Nav; current: string; label?: string | undefined; children?: JSX.Element }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  let head!: HTMLElement;
  const views = () => (store(), listedViews(props.store));
  const places = (): { route: string; label: string; icon: ReturnType<typeof viewIcon>; menu: () => MenuEntry[] }[] => [
    { route: COLLECTIONS.route, label: "All", icon: COLLECTIONS.icon, menu: () => [openInNewTab(props.nav, COLLECTIONS.route)] },
    ...views().map((v) => ({ route: viewRoute(v.extensionId, v.id), label: v.listing.name, icon: viewIcon(v.listing.icon), menu: () => menuOf(props.store, props.nav, v) }))
  ];
  const name = () => props.label ?? COLLECTIONS.label;
  const menu = (trigger: string) => (
    <DropdownMenu open={open()} onOpenChange={setOpen}>
      <DropdownMenuTrigger class={trigger}><span>{name()}</span><ChevronDown size={16} aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent sheet={COLLECTIONS.label}>
        <For each={places().map((p) => p.route)}>{(route) => (
          <Show when={places().find((p) => p.route === route)}>{(p) => (
            <TabMenuItem row={() => head} close={() => setOpen(false)} current={route === props.current} menu={() => p().menu()}
              onPick={() => { if (route !== props.current) props.nav.go(route); }} onNewTab={() => props.nav.openTab(route)}>
              <Dynamic component={p().icon} size={16} aria-hidden="true" />
              <span class="collection-name">{p().label}</span>
              <Show when={route === props.current}><Check size={12} aria-hidden="true" /></Show>
            </TabMenuItem>
          )}</Show>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const some = createMemo(() => views().length > 0);
  createEffect(() => {
    if (!barFree() || !some()) return;
    const bar = () => menu("pane-title pane-pick");
    setTitleMenu(() => bar);
    // The next screen's heading can be there before this one goes.
    onCleanup(() => setTitleMenu((now) => (now === bar ? null : now)));
  });
  return (
    <header ref={head} class="collections-head">
      <h1 classList={{ "repeats-bar": barFree() }}>
        <Show when={some() && !barFree()} fallback={name()}>{menu("collection-switch")}</Show>
      </h1>
      <div class="actions">{props.children}</div>
    </header>
  );
}

// One collection's heading, and the row of its list, the `tabs` its extension
// gives that list, and its saved views. `value` is the id of the chosen tab.
// In a pane `onSaved` opens a saved view there.
export function CollectionTabs(props: { store: Store; nav: Nav; id: string; extensionId: string; collection: string; label: string; route: string; tabs?: ListTab[] | undefined; value?: string | undefined; onPick?: ((path: string, how: Pick) => void) | undefined; onSaved?: ((id: string) => void) | undefined; controls?: (slot: RowSlot) => void; children?: JSX.Element }) {
  const store = useStore(props.store);
  const source = (): ViewSource => ({ kind: "records", extension: props.extensionId, collection: props.collection });
  const views = createMemo(() => (store(), savedViews(props.store).filter((v) => sameSource(v.source, source()))));
  const own = (): OwnTab[] => [
    ...(props.tabs?.length ? props.tabs.map((t) => ({ id: listTabId(t.path), label: t.label, icon: Object.hasOwn(EXTENSION_ICONS, t.icon) ? EXTENSION_ICONS[t.icon] : undefined, count: t.count, disabled: t.disabled })) : [{ id: ALL, label: "All", icon: COLLECTIONS.icon }]),
    ...(props.tabs && hasHighlights(props.extensionId) ? [{ id: listTabId(HIGHLIGHTS_TAB), label: "Highlights", icon: Highlighter }] : [])
  ];
  const pathOf = (id: string) => (id === ALL ? "" : id.startsWith(PATH) ? id.slice(PATH.length) : null);
  const routeOf = (id: string) => {
    const path = pathOf(id);
    if (path === null) return collectionViewRoute(props.extensionId, props.collection, id);
    const at = parseExtRoute(props.route);
    return viewRoute(at.extensionId, at.viewId, path);
  };
  const pick = (id: string, how: Pick) => {
    const path = pathOf(id);
    if (path !== null && props.onPick) props.onPick(path, how);
    else if (path === null && props.onSaved) props.onSaved(id);
    else openFromTab(props.nav, routeOf(id), how);
  };
  return (
    <>
      <CollectionHead store={props.store} nav={props.nav} current={props.route} label={props.label}>{props.children}</CollectionHead>
      <ViewTabs store={props.store} nav={props.nav} id={props.id} label={props.label} own={own()} views={views()} value={props.value ?? ALL}
        onPick={pick} onNewTab={(id) => props.nav.openTab(routeOf(id))}
        sources={[source()]} preset={() => ({ source: source() })} controls={(slot) => props.controls?.(slot)} />
    </>
  );
}

// The menu and New of one collection, for its view.
export function CollectionActions(props: { store: Store; nav: Nav; view: ListedView; onNew: (path: string) => void }) {
  const store = useStore(props.store);
  const entries = () => (store(), menuOf(props.store, props.nav, props.view));
  return (
    <>
      <DropdownMenu placement="bottom-end">
        <DropdownMenuTrigger as={IconButton} label={`${props.view.listing.name} actions`}><Ellipsis size={16} aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent sheet={props.view.listing.name}><ActionMenuItems entries={entries} /></DropdownMenuContent>
      </DropdownMenu>
      <Show when={props.view.listing.form}>{(form) => (
        <AdaptiveButton label={`New ${form().singular}`} icon={Plus} variant="default" onClick={() => props.onNew(form().path)} />
      )}</Show>
    </>
  );
}

// The view's HTML without what the heading and the tabs above it already show:
// the list's tabs, its title, and its button for the form that New opens. That
// one is hidden, not removed, so its key still works. Its other buttons join
// the row with the search.
export function underTabs(html: string, path: string, form: string | undefined) {
  const root = document.createElement("template");
  root.innerHTML = html;
  const row = listRow(root.content, path);
  // The styles for the top level of a view also apply in the tabs' panel.
  const panel = row?.querySelector('[role="tab"]')?.getAttribute("aria-controls");
  if (panel) root.content.getElementById(panel)?.classList.add("ext-html");
  row?.remove();
  const top = [...root.content.children];
  const header = top.find((el): el is HTMLElement => el.matches("header:not(.ext-profile, .ext-record-head)"));
  if (!header) return root.innerHTML;
  for (const el of header.querySelectorAll<HTMLElement>("h1, [data-go]")) el.hidden ||= el.matches("h1") || el.dataset.go === form;
  const shows = (el: Element | null | undefined) => !!el?.querySelector(":is(button, summary, input, select, p):not([hidden])");
  const actions = header.querySelector(":scope > .actions");
  if (shows(actions)) top.find((el) => el.matches(".ext-toolbar"))?.append(...actions!.children);
  header.hidden = !shows(header);
  return root.innerHTML;
}
