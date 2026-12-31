// The page of a collection made without an extension (extensions/own.ts):
// its records under the tabs and actions of every listed collection, one
// record or the form of a new one (own_record.tsx), and its fields
// (own_fields.tsx).
import { createEffect, createMemo, createSignal, createUniqueId, onCleanup, Show } from "solid-js";
import { Search, X } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { CollectionPane } from "../extensions/view";
import { ARRIVING_MS, hostFor } from "../extensions/hosts";
import { keptViews } from "../extensions/kept_views";
import { OWN_FIELDS, OWN_NEW, OWN_RECORDS, OWN_VIEW, type OwnCollection } from "../extensions/own";
import { parseExtRoute, viewRoute } from "../ext_routes";
import { replaceHash } from "../history_nav";
import { searchKey } from "../keys";
import { nextTask } from "../next_task";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { atMost, useTileSize } from "~/ui/responsive";
import { defaultsFor } from "../views/generic/defaults";
import { ViewBody } from "../views/generic/screen";
import type { ViewPatch } from "../views/generic/saved";
import type { Part, SavedView } from "../views/generic/types";
import { OpenView, stayHere, type RowSlot } from "../views/generic/view_tabs";
import { CollectionActions, CollectionHead, collectionPanel, CollectionTabs, listedViews } from "./collection_tabs";
import { LoadState } from "./load_state";
import { COLLECTIONS } from "./nav";
import { OwnFields } from "./own_fields";
import { OwnRecord } from "./own_record";
import "../styles/own_collection.css";

const position = () => (history.state as { aqPos?: number } | null)?.aqPos;

export function ownCollectionScreen(store: Store, nav: Nav, route: string, main = false, pane: CollectionPane = {}): Screen {
  const { extensionId } = parseExtRoute(route);
  const [shown, setShown] = createSignal(route);
  const [saved, setSaved] = createSignal(pane.saved ?? null);
  const openSaved = (id: string | null) => {
    if (id === saved()) return;
    setSaved(id);
    pane.onSaved?.(id);
  };
  let field: HTMLInputElement | undefined;
  const screen = mountScreen(() => {
    const live = useStore(store);
    // The view's id is only known once the collection is.
    const path = createMemo(() => (live(), parseExtRoute(shown()).path));
    const at = (to: string) => viewRoute(extensionId, OWN_VIEW, to);
    // The paths this page showed, by their place in the history, so that
    // leaving a record steps back to the list where it was opened from it.
    const places = new Map<number, string>();
    createEffect(() => {
      const now = path();
      if (main) nextTask(() => { const place = position(); if (place !== undefined) places.set(place, now); });
    });
    const show = (to: string, keep = false) => {
      if (!main) setShown(at(to));
      else if (to === "" && places.get((position() ?? 0) - 1) === "") history.back();
      else if (keep) nav.go(at(to));
      else replaceHash(at(to));
    };
    return <Collection store={store} nav={nav} id={extensionId} path={path()} main={main} show={show} saved={saved()} setSaved={openSaved} field={(el) => { field = el; }} />;
  }, "page wide own-collection");
  return {
    ...screen,
    show(next) {
      if (!next.startsWith("ext/") || parseExtRoute(next).extensionId !== extensionId) return false;
      setShown(next);
      return true;
    },
    shortcut: (e) => searchKey(e, () => (field?.isConnected ? field : undefined))
  };
}

interface Props {
  store: Store; nav: Nav; id: string; path: string; main: boolean;
  // Another path of the collection in place of this one, or with `keep` after it.
  show: (path: string, keep?: boolean) => void;
  saved: string | null; setSaved: (id: string | null) => void; field: (el: HTMLInputElement) => void;
}

function Collection(props: Props) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const own = createMemo(() => host()?.ownCollection(props.id) ?? null);
  // What a record's page saves as it closes still needs the fields when the
  // collection is gone.
  const known = createMemo<OwnCollection | null>((before) => own() ?? before, null);
  const [waited, setWaited] = createSignal(false);
  const waiting = setTimeout(() => setWaited(true), ARRIVING_MS);
  onCleanup(() => clearTimeout(waiting));
  const gone = () => !own() && !!host() && (waited() || !host()!.arriving(props.id));
  // Deleted while on screen, here or on another device.
  const { generation } = props.store;
  let had = false;
  createEffect(() => {
    store();
    if (own()) had = true;
    else if (props.main && had && !props.store.stale(generation) && !keptViews(props.store).some((v) => v.extensionId === props.id)) replaceHash(COLLECTIONS.route);
  });
  // How the list is drawn and searched stays while a record is open over it.
  const [patch, setPatch] = createSignal<ViewPatch>({});
  const [words, setWords] = createSignal("");
  return (
    <Show when={own()} fallback={
      <>
        <CollectionHead store={props.store} nav={props.nav} current={viewRoute(props.id, OWN_VIEW)} />
        <Show when={gone()} fallback={<LoadState retry={() => {}} />}><EmptyState size="line" title={host()!.ownMissing()} /></Show>
      </>
    }>{(own) => (
      <Show when={props.path} keyed fallback={
        <List {...props} own={own()} patch={patch()} setPatch={(next) => setPatch((now) => ({ ...now, ...next }))} words={words()} setWords={setWords} />
      }>
        {(path) => (path === OWN_FIELDS
          ? <OwnFields store={props.store} own={known()!} show={props.show} />
          : <OwnRecord store={props.store} nav={props.nav} own={known()!} record={path === OWN_NEW ? null : path} main={props.main} show={props.show} />)}
      </Show>
    )}</Show>
  );
}

// The most fields a list's row has under its title (model.js VIEW_PARTS).
const ROW_FIELDS = 7;

function List(props: Props & { own: OwnCollection; patch: ViewPatch; setPatch: (patch: ViewPatch) => void; words: string; setWords: (words: string) => void }) {
  const store = useStore(props.store);
  const tabsId = props.main ? "collection" : `collection-${createUniqueId()}`;
  const route = viewRoute(props.id, OWN_VIEW);
  const listed = createMemo(() => (store(), listedViews(props.store).find((v) => v.extensionId === props.id)));
  const [slot, setSlot] = createSignal<RowSlot>();
  const [panel, setPanel] = createSignal<HTMLElement>();
  let field!: HTMLInputElement;
  const size = useTileSize(panel);
  const view = createMemo((): SavedView => {
    const source = { kind: "records", extension: props.id, collection: OWN_RECORDS } as const;
    const fields = props.own.order.filter((id) => id !== "title");
    const parts: Part[] = [{ part: "title" }, ...fields.slice(0, ROW_FIELDS).map((id) => ({ part: "field", field: id, as: "text", label: true }) as const)];
    const kind = atMost(size(), "medium") ? { kind: "custom", layout: { arrange: "list", size: "medium", parts } } as const : { kind: "table" } as const;
    // Without a column, a table would choose some.
    return { ...defaultsFor(props.store, source), id: `all-${props.id}`, name: props.own.name, source, created_at: "", columns: ["title", ...fields], ...kind } as SavedView;
  }, undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  return (
    <>
      <CollectionTabs store={props.store} nav={props.nav} id={tabsId} extensionId={props.id} collection={OWN_RECORDS} label={props.own.name} route={route}
        value={props.saved ?? undefined} onPick={props.main ? undefined : () => { stayHere(); props.setSaved(null); }} onSaved={props.main ? undefined : props.setSaved} controls={setSlot}>
        <Show when={listed()}>{(view) => <CollectionActions store={props.store} nav={props.nav} view={view()} onNew={(to) => props.nav.go(viewRoute(props.id, OWN_VIEW, to))} />}</Show>
      </CollectionTabs>
      <div ref={setPanel} {...collectionPanel(tabsId, props.saved ?? undefined)}>
        <Show when={props.saved} fallback={
          <>
            <div class="collections-search">
              <Search size={16} aria-hidden="true" />
              <input ref={(el) => { field = el; props.field(el); }} type="search" class="search-box" enterkeyhint="search" placeholder="Search" aria-label={`Search ${props.own.name}`} autocomplete="off" maxlength="200"
                value={props.words} onInput={(e) => props.setWords(e.currentTarget.value)} />
              <Show when={props.words}>
                <IconButton label="Clear search" size="sm" onClick={() => { props.setWords(""); field.focus(); }}><X size={16} aria-hidden="true" /></IconButton>
              </Show>
            </div>
            <ViewBody store={props.store} nav={props.nav} view={view()} controls={slot} words={props.words} local={{ patch: () => props.patch, set: props.setPatch }} />
          </>
        }>{(id) => <OpenView store={props.store} nav={props.nav} id={id()} slot={slot()} />}</Show>
      </div>
    </>
  );
}
