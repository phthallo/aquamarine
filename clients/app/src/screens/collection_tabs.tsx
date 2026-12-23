// The heading and the tabs that Collections shares with each collection's view:
// All, then every view an extension's `listing` names.
import { createSignal, onMount, Show, type JSX } from "solid-js";
import { Ellipsis, Eye, EyeOff, PanelTop, Plus } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { ViewEntry } from "../extensions/host";
import { hostFor } from "../extensions/hosts";
import { keptViews } from "../extensions/kept_views";
import { viewRoute } from "../ext_routes";
import { replaceHash } from "../history_nav";
import type { MenuEntry } from "../actions/action";
import { extensionSettings } from "../actions/extension";
import { ActionMenuItems } from "../actions/menu";
import { COLLECTIONS, viewIcon } from "./nav";
import { isShown, setShown } from "./sidebar";
import { AdaptiveButton } from "~/ui/adaptive-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import { Tabs } from "~/ui/tabs";

import "../styles/collections.css";

export type ListedView = ViewEntry & { listing: NonNullable<ViewEntry["listing"]> };
// The tabs kept from the last run stand in before the extensions start.
export const listedViews = (store: Store) =>
  (hostFor(store)?.views() ?? keptViews(store)).filter((v): v is ListedView => !!v.listing);

// What the tab panel of `route` carries, under the tabs with this `id`.
export const collectionPanel = (route: string, id = "collections") => ({ role: "tabpanel", id: `${id}-panel`, "aria-labelledby": `${id}-${route}` }) as const;

// Each collection starts a frame, so an arrow key held down opens only the
// one it stops on.
const ARROW_MS = 150;
let opening: ReturnType<typeof setTimeout> | undefined;
// The route a tab is opening. Its screen has tabs of its own, and focus goes to
// the chosen one, unless something else is opened first.
let fromTab: string | null = null;
addEventListener("hashchange", () => { if (location.hash !== `#/${fromTab}`) fromTab = null; });

function open(nav: Nav, route: string, replace: boolean) {
  clearTimeout(opening);
  const from = location.hash;
  const go = () => {
    if (location.hash !== from || from === `#/${route}`) return;
    fromTab = route;
    if (replace) replaceHash(route);
    else nav.go(route);
  };
  if (replace) opening = setTimeout(go, ARROW_MS);
  else go();
}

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

// In a widget or a split pane a tab opens its collection in the main view, as
// a link there does, so the chosen tab stays `current` and arrow keys only
// move focus. Each needs an `id` of its own there.
export function CollectionTabs(props: { store: Store; nav: Nav; current: string; main: boolean; id?: string; children?: JSX.Element }) {
  const store = useStore(props.store);
  const views = () => (store(), listedViews(props.store));
  const viewOf = (route: string) => listedViews(props.store).find((v) => viewRoute(v.extensionId, v.id) === route);
  // Pressed at once, while the screen it opens is still on its way.
  const [chosen, setChosen] = createSignal(props.current);
  function pick(route: string, { replace, second }: { replace: boolean; second?: boolean }) {
    if (props.main) {
      const again = route === chosen();
      if (again && (route === props.current || location.hash === `#/${route}`)) return;
      // The second click of a double click opens a new tab, so this one stays
      // where it was.
      setChosen(again && second ? props.current : route);
    } else if (replace || route === props.current) return;
    open(props.nav, route, replace);
  }
  let heading!: HTMLElement;
  onMount(() => {
    if (!props.main || fromTab !== props.current) return;
    fromTab = null;
    // focusScreen looks for this before the heading.
    const tab = heading.nextElementSibling?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    tab?.setAttribute("autofocus", "");
    tab?.addEventListener("focus", () => tab.removeAttribute("autofocus"), { once: true });
  });
  return (
    <>
      <header ref={heading} class="collections-head">
        <h1 class="repeats-bar">{COLLECTIONS.label}</h1>
        <div class="actions">{props.children}</div>
      </header>
      <Show when={views().length}>
        <Tabs id={props.id ?? "collections"} label={COLLECTIONS.label} value={chosen()} onChange={pick}
          onNewTab={(route) => props.nav.openTab(route)}
          menu={(route) => { const view = viewOf(route); return view ? menuOf(props.store, props.nav, view) : [openInNewTab(props.nav, route)]; }}
          items={[{ id: COLLECTIONS.route, label: "All", icon: COLLECTIONS.icon }, ...views().map((v) => ({ id: viewRoute(v.extensionId, v.id), label: v.listing.name, icon: viewIcon(v.listing.icon) }))]} />
      </Show>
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
