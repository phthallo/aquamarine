// The heading that Collections shares with each collection an extension's
// `listing` names, and the tabs of one collection.
import { createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Check, ChevronDown, Ellipsis, Eye, EyeOff, PanelTop, Plus } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { ViewEntry } from "../extensions/host";
import { hostFor } from "../extensions/hosts";
import { keptViews } from "../extensions/kept_views";
import { viewRoute } from "../ext_routes";
import type { MenuEntry } from "../actions/action";
import { extensionSettings } from "../actions/extension";
import { ActionMenuItems } from "../actions/menu";
import { COLLECTIONS, viewIcon } from "./nav";
import { isShown, setShown } from "./sidebar";
import { AdaptiveButton } from "~/ui/adaptive-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import { TabMenuItem } from "~/ui/tab_menu_item";
import { savedViews } from "../views/generic/saved";
import { openFromTab, viewPanel, ViewTabs } from "../views/generic/view_tabs";
import { sameSource, type ViewSource } from "../views/generic/types";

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
    extensionSettings(view.extensionId, nav.go)
  ];
}
const openInNewTab = (nav: Nav, route: string) => ({ label: "Open in new tab", glyph: PanelTop, run: () => nav.openTab(route) });

const ALL = "all";
const TABS = "collection";
export const collectionPanel = (value = ALL) => viewPanel(TABS, value);

// The route of one collection's own list, or of a saved view over it.
export const collectionViewRoute = (extensionId: string, collection: string, id: string) => `collections/${extensionId}/${collection}/${id}`;

// The heading, a menu of the collections with the one open here in it. In a
// widget or a split pane it opens a collection in the main view, as a link
// there does. `current` is the route of the collection, `label` its name.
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
  return (
    <header ref={head} class="collections-head">
      <h1>
        <Show when={views().length} fallback={name()}>
          <DropdownMenu open={open()} onOpenChange={setOpen}>
            <DropdownMenuTrigger class="collection-switch"><span>{name()}</span><ChevronDown size={18} aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent sheet={COLLECTIONS.label}>
              <For each={places().map((p) => p.route)}>{(route) => (
                <Show when={places().find((p) => p.route === route)}>{(p) => (
                  <TabMenuItem row={() => head} close={() => setOpen(false)} current={route === props.current} menu={() => p().menu()}
                    onPick={() => { if (route !== props.current) props.nav.go(route); }} onNewTab={() => props.nav.openTab(route)}>
                    <Dynamic component={p().icon} size={14} aria-hidden="true" />
                    <span class="collection-name">{p().label}</span>
                    <Show when={route === props.current}><Check size={14} aria-hidden="true" /></Show>
                  </TabMenuItem>
                )}</Show>
              )}</For>
            </DropdownMenuContent>
          </DropdownMenu>
        </Show>
      </h1>
      <div class="actions">{props.children}</div>
    </header>
  );
}

// One collection's heading, and the row of its list and its saved views.
export function CollectionTabs(props: { store: Store; nav: Nav; extensionId: string; collection: string; label: string; route: string; saved?: string | undefined; controls?: (el: HTMLElement) => void; children?: JSX.Element }) {
  const store = useStore(props.store);
  const source = (): ViewSource => ({ kind: "records", extension: props.extensionId, collection: props.collection });
  const views = createMemo(() => (store(), savedViews(props.store).filter((v) => sameSource(v.source, source()))));
  const routeOf = (id: string) => (id === ALL ? props.route : collectionViewRoute(props.extensionId, props.collection, id));
  return (
    <>
      <CollectionHead store={props.store} nav={props.nav} current={props.route} label={props.label}>{props.children}</CollectionHead>
      <ViewTabs store={props.store} nav={props.nav} id={TABS} label={props.label} own={[{ id: ALL, label: "All", icon: COLLECTIONS.icon }]} views={views()} value={props.saved ?? ALL}
        onPick={(id, how) => openFromTab(props.nav, routeOf(id), how)} onNewTab={(id) => props.nav.openTab(routeOf(id))}
        sources={[source()]} preset={() => ({ source: source() })} controls={(el) => props.controls?.(el)} />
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

// The view's HTML without what the heading above it already shows: its own
// title, and its button for the form that New opens. Hidden, not removed, so
// the button's key still works. Its other buttons join the row with the search.
export function underTabs(html: string, form: string | undefined) {
  const root = document.createElement("template");
  root.innerHTML = html;
  const top = [...root.content.children];
  const header = top.find((el): el is HTMLElement => el.matches("header:not(.ext-profile, .ext-record-head)"));
  if (!header) return html;
  for (const el of header.querySelectorAll<HTMLElement>("h1, [data-go]")) el.hidden ||= el.matches("h1") || el.dataset.go === form;
  const shows = (el: Element | null | undefined) => !!el?.querySelector(":is(button, summary, input, select, p):not([hidden])");
  const actions = header.querySelector(":scope > .actions");
  if (shows(actions)) top.find((el) => el.matches(".ext-toolbar"))?.append(...actions!.children);
  header.hidden = !shows(header);
  return root.innerHTML;
}
