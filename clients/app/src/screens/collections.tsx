// Collections: every record collection the extensions here list, as tiles,
// with one search and one set of filters over all of them. What a collection
// is called, what its rows show and what it filters by all come from the
// `listing` in its extension's manifest.
import { batch, createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { ChevronDown, Ellipsis, Eye, EyeOff, LoaderCircle, PanelTop, Plus, Puzzle, Search, X } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { collectionKey, defaultPick, fieldOf, merged, narrowing, type Collection, type Found } from "../collections";
import { ARRIVING_MS, hostFor, startsNoExtensions } from "../extensions/hosts";
import { keptViews } from "../extensions/kept_views";
import type { ViewEntry } from "../extensions/host";
import { keysFor } from "../collection_keys";
import type { MenuEntry } from "../actions/action";
import { extensionSettings } from "../actions/extension";
import { ActionMenuItems } from "../actions/menu";
import { ownMenu } from "../menu_target";
import { viewRoute } from "../ext_routes";
import { screenKey } from "../keys";
import { dayLabel } from "../format";
import { dayOf } from "../zone";
import { UPDATED, updatedSince, updatedWords, type SearchFilters } from "../search_filters";
import { valueText } from "../views/generic/model.js";
import { AdaptiveButton } from "~/ui/adaptive-button";
import { Button } from "~/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { MoreButton } from "~/ui/more-list";
import { RecordRow } from "~/ui/record-row";
import { LOADING_DELAY, LoadState } from "./load_state";
import { VIEW_ICONS } from "./nav";
import { isShown, setShown as showLink } from "./sidebar";

import "../styles/collections.css";

const TYPING_MS = 200;
const PAGE = 50;
// Asked of a collection whose rows are filtered on this device.
const FILTERED_PAGE = 100;
// Any read of an encrypted collection fetches all of it, so it is asked once.
const WHOLE_PAGE = 500;

type Updated = NonNullable<SearchFilters["updated"]>;
interface Asked { query: string; collection: string | null; fields: Record<string, string>; tag: string | null; updated: Updated | null }
const NONE: Asked = { query: "", collection: null, fields: {}, tag: null, updated: null };
interface Shown { asked: Asked; rows: Found[]; more: boolean; failed: { key: string; error: string }[] }

const iconOf = (name: string) => VIEW_ICONS[name] || Puzzle;
const filtered = (a: Asked) => !!(a.collection || a.tag || a.updated);
const listed = new Intl.ListFormat("en-GB");

// What each visit to the screen asked for, for Back and Forward. The words of
// a search can come from encrypted records, so they stay in memory: the
// history entry holds only the visit's id, and a workspace switch or sign-out
// drops them all.
interface Visit { asked: Asked; count: number; top: number }
const visits = new WeakMap<Store, { generation: number; byId: Map<string, Visit> }>();
const VISIT = "collectionsVisit";

function visitOf(store: Store): Visit {
  let mine = visits.get(store);
  if (!mine || store.stale(mine.generation)) {
    const made = mine = { generation: store.generation, byId: new Map() };
    visits.set(store, made);
    const off = store.subscribe(() => {
      if (!store.stale(made.generation)) return;
      off();
      if (visits.get(store) === made) visits.delete(store);
    });
  }
  const state = history.state as Record<string, unknown> | null;
  const known = mine.byId.get(String(state?.[VISIT]));
  if (known) return known;
  const id = crypto.randomUUID();
  const visit = { asked: NONE, count: PAGE, top: 0 };
  mine.byId.set(id, visit);
  history.replaceState({ ...state, [VISIT]: id }, "");
  return visit;
}

// A row that didn't change keeps its object, so it stays in the page with its focus.
function kept(before: Found[], rows: Found[]) {
  const id = (f: Found) => `${f.key}/${f.record.id}`;
  const old = new Map(before.map((f) => [id(f), f]));
  return rows.map((f) => {
    const was = old.get(id(f));
    // An encrypted record can open later under the same updated_at.
    return was && was.record.updated_at === f.record.updated_at && JSON.stringify(was.record.data) === JSON.stringify(f.record.data) ? was : f;
  });
}

// One filter: a button that names what is chosen, over a menu of choices.
function Pick(props: { label: string; words?: string | undefined; value: string; options: { value: string; label: string }[]; onPick: (value: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} variant="ghost" size="sm" class="collections-pick" aria-pressed={props.words != null} aria-label={props.words != null && props.words !== props.label ? `${props.label}: ${props.words}` : undefined}>
        <span>{props.words ?? props.label}</span><ChevronDown size={14} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent class="max-h-[50vh] overflow-y-auto" sheet={props.label}>
        <DropdownMenuRadioGroup value={props.value} onChange={props.onPick}>
          <For each={props.options}>{(o) => <DropdownMenuRadioItem value={o.value} closeOnSelect>{o.label}</DropdownMenuRadioItem>}</For>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Collections(props: { store: Store; nav: Nav; field: (el: HTMLInputElement) => void }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const visit = visitOf(props.store);
  const [asked, setAsked] = createSignal<Asked>(visit.asked);
  const [shown, setShown] = createSignal<Shown | null>(null);
  const [busy, setBusy] = createSignal(false);
  const set = (patch: Partial<Asked>) => setAsked((a) => ({ ...a, ...patch }));
  let field!: HTMLInputElement;
  let filters!: HTMLDivElement;
  let header!: HTMLElement;
  const scroller = () => header.closest(".main");
  // Where Back returns to, until the member asks for something else.
  let top = visit.top;
  createEffect(() => { visit.asked = asked(); visit.count = shown()?.rows.length ?? visit.count; });
  onCleanup(() => { visit.top = scroller()?.scrollTop ?? 0; });

  // The tabs kept from the last run draw the tiles before the extensions start.
  const tiles = createMemo(() => (host()?.views() ?? keptViews(store())).filter((v): v is ViewEntry & { listing: NonNullable<ViewEntry["listing"]> } => !!v.listing));
  // The same object until a listing changes, so a sync reads nothing again.
  const live = createMemo(() => {
    const at = tiles().map((t) => `${t.extensionId}/${t.id}`);
    const place = (c: Collection) => at.indexOf(`${c.extensionId}/${c.listing.view}`);
    return (host()?.collections() ?? []).filter((c): c is Collection => !!c.listing).sort((a, b) => place(a) - place(b));
  }, [], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const named = createMemo(() => new Map(live().map((c) => [collectionKey(c), c])));
  const chosen = () => named().get(asked().collection ?? "");
  // A collection that went away with its extension filters nothing.
  const inForce = createMemo((): Asked => (chosen() ? asked() : { ...asked(), collection: null, fields: {} }));

  const [waited, setWaited] = createSignal(false);
  const waiting = setTimeout(() => setWaited(true), ARRIVING_MS);
  onCleanup(() => clearTimeout(waiting));
  const starting = createMemo(() => {
    const h = host();
    if (waited() || startsNoExtensions(props.store)) return false;
    if (!h?.loaded) return true;
    const known = new Set([...tiles().map((t) => t.extensionId), ...Object.keys(store().preferences.extensions ?? {})]);
    return [...known].some((id) => h.arriving(id));
  });

  // Read again when the server is back after being offline.
  const [tagUses] = createResource(() => !store().offline || null, () => props.store.api.tagUses().catch(() => []));
  const tags = () => (tagUses.latest ?? []).filter((t) => !store().heldTags.has(t.name));

  let run = 0;
  let list: ReturnType<typeof merged> | null = null;
  const show = (a: Asked, rows: Found[]) => batch(() => { setShown({ asked: a, rows, more: list!.more(), failed: list!.failed() }); setBusy(false); });

  // The rows on screen stay until the new ones are here.
  async function load(count: number) {
    const mine = ++run;
    const h = host();
    const keys = keysFor(props.store);
    const a = inForce();
    const query = a.query.trim() || undefined;
    const next = merged(live().filter((c) => !a.collection || collectionKey(c) === a.collection).map((c) => {
      const { filter, keep, whole } = narrowing(c, a.fields);
      return {
        key: collectionKey(c),
        page: keys.encrypted(c.extensionId, c.collection) ? WHOLE_PAGE : whole ? PAGE : FILTERED_PAGE,
        keep,
        read: (offset: number, limit: number) => h!.collectionRecords(c.extensionId, c.collection, { ...(query && { query }), ...(Object.keys(filter).length && { filter }), ...(a.tag && { tag: a.tag }), limit, offset })
      };
    }), a.updated && updatedSince(a.updated));
    setBusy(true);
    const rows = await next.next(count);
    if (mine !== run) return;
    list = next;
    show(a, kept(shown()?.rows ?? [], rows));
    if (top) scroller()!.scrollTop = top;
    top = 0;
  }
  async function more() {
    const at = shown();
    if (busy() || !at || !list) return;
    const mine = run;
    setBusy(true);
    const rows = await list.next(PAGE);
    if (mine === run) show(at.asked, [...at.rows, ...rows]);
  }
  const again = () => void load(Math.max(PAGE, visit.count));

  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => { clearTimeout(timer); run++; });
  const version = createMemo(() => store().extensionRecordsVersion);
  createEffect(on([asked, live, version, starting], ([a, , , wait], before) => {
    clearTimeout(timer);
    // An answer still on its way is to an older question.
    run++;
    if (!live().length && wait) return;
    const other = before && before[0] !== a;
    if (other) top = 0;
    // Extensions start one after another, so their collections are read together.
    timer = setTimeout(() => (other ? void load(PAGE) : again()), wait || (before && before[0].query !== a.query) ? TYPING_MS : 0);
  }));
  const reachable = createMemo(() => !store().offline);
  createEffect(on(reachable, (up) => { if (up && shown()?.failed.length) again(); }, { defer: true }));

  const making = createMemo(() => live().filter((c) => c.listing.new));
  const make = (c: Collection) => props.nav.open(viewRoute(c.extensionId, c.listing.view, c.listing.new!));
  // The collection whose form New opens at once; without one it is a menu.
  const single = () => {
    const c = chosen();
    if (c?.listing.new) return c;
    if (starting() && tiles().length > 1) return undefined;
    return making().length === 1 ? making()[0] : undefined;
  };

  // The tiles, the heading and the rows all follow the question that the rows
  // answer, so they change together.
  const answered = () => shown()?.asked ?? inForce();
  const idle = () => !answered().query.trim() && !filtered(answered());
  const waitingFor = createMemo(() => busy() && !!shown() && shown()!.asked !== inForce());
  const [slow, setSlow] = createSignal(false);
  createEffect(on(waitingFor, (is) => {
    if (!is) return void setSlow(false);
    const late = setTimeout(() => setSlow(true), LOADING_DELAY);
    onCleanup(() => clearTimeout(late));
  }));

  const nothing = () => {
    const words = answered().query.trim();
    const some = filtered(answered());
    if (words) return `Nothing matches “${words}”${some ? " with these filters" : ""}`;
    return some ? "Nothing matches these filters" : "Nothing added yet";
  };
  const failure = (failed: Shown["failed"]) => {
    const names = failed.map((f) => named().get(f.key)?.listing.name ?? "a collection");
    return `Couldn't load ${listed.format(names)}. ${[...new Set(failed.map((f) => f.error))].join(" ")}`;
  };

  const fieldPick = (c: Collection, id: string): JSX.Element => {
    const field = fieldOf(c, id);
    if (!field) return null;
    const options = field.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : field.options ?? [];
    const value = () => asked().fields[id] ?? defaultPick(id);
    const words = () => (value() === defaultPick(id) ? undefined : `${field.label}: ${options.find((o) => o.value === value())?.label ?? "Any"}`);
    return <Pick label={field.label} words={words()} value={value()} options={[{ value: "", label: "Any" }, ...options]} onPick={(v) => set({ fields: { ...asked().fields, [id]: v } })} />;
  };

  const row = (found: Found) => {
    const c = () => named().get(found.key);
    const data = found.record.data ?? {};
    const second = () => {
      const l = c()!.listing;
      if (!answered().collection) return l.name;
      const field = l.subtitle ? fieldOf(c()!, l.subtitle) : null;
      return field ? valueText(field, data[field.id]) : "";
    };
    const when = () => {
      const at = new Date(found.record.updated_at);
      const zone = store().timezone;
      return Number.isNaN(at.getTime()) ? undefined : dayLabel(dayOf(at, zone), dayOf(new Date(), zone));
    };
    // Its extension can stop while the rows are on screen.
    return (
      <Show when={c()}>{(c) => (
        <RecordRow href={`#/${viewRoute(c().extensionId, c().listing.view, found.record.id)}`} icon={iconOf(c().listing.icon)} when={when()}
          title={<><span class="name">{String(data[c().listing.title] ?? "").trim() || "Untitled"}</span><span class="collections-second">{second()}</span></>} />
      )}</Show>
    );
  };

  return (
    <>
      <header ref={header}>
        <h1 class="repeats-bar">Collections</h1>
        <div class="actions">
          <Show when={single()} fallback={
            <Show when={!starting() && making().length} fallback={
              // On a phone, as wide as the button that takes its place.
              <Show when={starting() && tiles().length}>
                <Show when={tiles().length > 1} fallback={<AdaptiveButton label="New" icon={Plus} variant="default" disabled />}>
                  <Button size="sm" disabled><Plus size={14} aria-hidden="true" />New</Button>
                </Show>
              </Show>
            }>
              <DropdownMenu>
                <DropdownMenuTrigger as={Button} size="sm"><Plus size={14} aria-hidden="true" />New</DropdownMenuTrigger>
                <DropdownMenuContent sheet="New">
                  <For each={making()}>{(c) => {
                    const Icon = iconOf(c.listing.icon);
                    return <DropdownMenuItem onSelect={() => make(c)}><Icon size={14} aria-hidden="true" /><span class="collections-singular">{c.listing.singular}</span></DropdownMenuItem>;
                  }}</For>
                </DropdownMenuContent>
              </DropdownMenu>
            </Show>
          }>
            {(c) => <AdaptiveButton label={`New ${c().listing.singular}`} icon={Plus} variant="default" onClick={() => make(c())} />}
          </Show>
        </div>
      </header>
      <Show when={tiles().length || starting()} fallback={
        <EmptyState size="line" title="No collections yet" action={<Show when={store().manager && !startsNoExtensions(props.store)}><a class="link" href="#/settings/extensions">Add extensions</a></Show>} />
      }>
        <div class="collections-find">
          <div class="collections-search">
            <Show when={slow()} fallback={<Search size={16} aria-hidden="true" />}><LoaderCircle size={16} class="spin" aria-hidden="true" /></Show>
            <span class="sr-only" role="status">{slow() ? "Loading" : ""}</span>
            <input ref={(el) => { field = el; props.field(el); }} type="search" class="search-box" enterkeyhint="search" placeholder="Search collections" aria-label="Search collections" autocomplete="off" maxlength="200"
              value={asked().query} onInput={(e) => set({ query: e.currentTarget.value })} />
            <Show when={asked().query}>
              <IconButton label="Clear search" size="sm" onClick={() => { set({ query: "" }); field.focus(); }}><X size={14} aria-hidden="true" /></IconButton>
            </Show>
          </div>
          <div ref={filters} class="collections-filters" role="group" aria-label="Filters">
            <Pick label="Collection" words={chosen()?.listing.name} value={chosen() ? asked().collection! : ""}
              options={[{ value: "", label: "All collections" }, ...live().map((c) => ({ value: collectionKey(c), label: c.listing.name }))]}
              onPick={(key) => set({ collection: key || null, fields: {} })} />
            <Show when={chosen()} keyed>{(c) => <For each={c.listing.filters}>{(id) => fieldPick(c, id)}</For>}</Show>
            <Pick label="Tag" words={asked().tag ? `#${asked().tag}` : undefined} value={asked().tag ?? ""}
              options={[{ value: "", label: "Any tag" }, ...tags().map((t) => ({ value: t.name, label: `#${t.name}` }))]} onPick={(tag) => set({ tag: tag || null })} />
            <Pick label="Any date" words={asked().updated ? updatedWords(asked().updated!) : undefined} value={asked().updated ?? ""}
              options={[{ value: "", label: "Any date" }, ...UPDATED.map((u) => ({ value: u, label: updatedWords(u) }))]} onPick={(u) => set({ updated: (u || null) as Updated | null })} />
            <Show when={filtered(inForce())}>
              <Button variant="ghost" size="sm" onClick={() => { setAsked({ ...NONE, query: asked().query }); filters.querySelector("button")?.focus(); }}>Clear all</Button>
            </Show>
          </div>
        </div>
        <Show when={idle()}>
          <nav class="collections-tiles" aria-label="Collections">
            <For each={tiles()}>{(t) => {
              const Icon = iconOf(t.listing.icon);
              const route = viewRoute(t.extensionId, t.id, "");
              const entries = (): MenuEntry[] => [
                { label: "Open in new tab", glyph: PanelTop, run: () => props.nav.openTab(route) },
                isShown(props.store, route)
                  ? { label: "Hide from sidebar", glyph: EyeOff, run: () => showLink(props.store, route, false) }
                  : { label: "Show in sidebar", glyph: Eye, run: () => showLink(props.store, route, true) },
                extensionSettings(t.extensionId, props.nav.go)
              ];
              return (
                <div class="collections-item">
                  <a class="collections-tile" href={`#/${route}`} title={t.listing.name} ref={(el) => ownMenu(el, entries, { beside: true })}>
                    <Icon size={18} aria-hidden="true" /><span>{t.listing.name}</span>
                  </a>
                  <DropdownMenu placement="bottom-end">
                    <DropdownMenuTrigger as={IconButton} label={`${t.listing.name} actions`}><Ellipsis size={16} aria-hidden="true" /></DropdownMenuTrigger>
                    <DropdownMenuContent sheet={t.listing.name}><ActionMenuItems entries={entries} /></DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            }}</For>
          </nav>
        </Show>
        <section class="collections-rows" aria-label={idle() ? undefined : "Results"} aria-labelledby={idle() ? "collections-recent" : undefined} aria-busy={busy()}>
          <Show when={idle()}><h2 id="collections-recent">Recent</h2></Show>
          <Show when={shown()} fallback={<LoadState retry={again} />}>{(at) => (
            <>
              <Show when={at().failed.length}><LoadState error={failure(at().failed)} retry={() => { if (!busy()) again(); }} /></Show>
              <For each={at().rows}>{row}</For>
              <Show when={!at().rows.length && !at().failed.length && !starting()}><EmptyState size="line" title={nothing()} /></Show>
              <Show when={at().more}><MoreButton label="Show more" shown={at().rows.length} disabled={busy()} onMore={() => void more()} class="collections-more" /></Show>
            </>
          )}</Show>
        </section>
      </Show>
    </>
  );
}

export function collectionsScreen(store: Store, nav: Nav): Screen {
  let field: HTMLInputElement | undefined;
  const screen = mountScreen(() => {
    const live = useStore(store);
    // A workspace switch starts the screen again.
    const workspace = createMemo(() => `${live().generation}`);
    return <Show when={workspace()} keyed>{(_) => <Collections store={store} nav={nav} field={(el) => { field = el; }} />}</Show>;
  }, "page collections-screen");
  return {
    ...screen,
    shortcut: (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || !screenKey(e) || !field?.isConnected) return false;
      e.preventDefault();
      field.focus();
      field.select();
      return true;
    }
  };
}
