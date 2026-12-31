import { For, Index, Show, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import "../../styles/saved_views.css";
import { Portal } from "solid-js/web";
import { ArrowUpRight, CalendarPlus, Copy, Ellipsis, LayoutGrid, ListFilter, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-solid";
import type { PaletteItem } from "../../screens/palette";
import { IconButton } from "~/ui/icon-button";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import type { WidgetProps } from "../../screens/widgets";
import { mountScreen, useStore } from "../../solid";
import type { Store } from "../../store";
import type { Nav } from "../../screens/shell";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { OverflowMenu } from "~/ui/overflow-menu";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { useBox, useTileSize, atMost, type TileSize } from "~/ui/responsive";
import { fitsMonthOfCards } from "../../screens/month_fit";
import { Field } from "../../screens/shared_fields";
import { confirm } from "../../screens/confirm";
import { attempt, notice } from "../../notify";
import { fmtRelative } from "../../format";
import { todayOf } from "../../needs";
import { hostFor } from "../../extensions/hosts";
import { FilterBar, filterCount, normalizeFilter } from "../task_filters";
import { FilterButton } from "~/ui/filter-button";
import type { Panel } from "~/ui/view-picker";
import { fieldsOf } from "./model.js";
import { SHAPE, dayField, layoutOf } from "./layout";
import { LayoutParts } from "./layout_parts";
import { Setting } from "./setting";
import { dated, groupable } from "./view_items";
import { KIND_OPTIONS, RecordView, daysOfEvents } from "./record_view";
import { NoView, type RowSlot } from "./view_tabs";
import { followed, sourceChoices, sourceName, useSource, type Source } from "./sources";
import { NAME_MAX, createView, deleteView, duplicateView, feedable, type ViewPatch, resumeFeed, roomForView, savedView, savedViews, startFeed, stopFeed, tagPatch, updateView, viewFeeds, viewTag, type ViewFeed } from "./saved";
import { defaultPick } from "../../collections";
import { sameSource, type Layout, type SavedView, type ViewKind, type ViewSource } from "./types";
import { Facts } from "~/ui/facts";

// A saved view's tab (`view/<id>`) and the list of them (`view`). The
// heading holds one Display menu with the kind and its settings (option C
// in docs/behaviour/tasks/saved-views.md), so the chrome stays one row at
// every tile size and only the view's items scroll.

const FILTER_SAVE_MS = 400;

export function savedViewScreen(store: Store, nav: Nav, id: string) {
  return mountScreen(() => <SavedViewPage store={store} nav={nav} id={id} />, "page wide saved-view-page");
}

export function savedViewsScreen(store: Store, nav: Nav) {
  return mountScreen(() => <SavedViewsIndex store={store} nav={nav} />, "page saved-views-page");
}

function SavedViewPage(props: { store: Store; nav: Nav; id: string }) {
  const s = useStore(props.store);
  const view = createMemo(() => (s(), savedView(props.store, props.id)));
  return (
    <Show when={view()} fallback={
      <NoView store={props.store}>{(title) => <EmptyState title={title} action={<Button size="sm" variant="outline" onClick={() => props.nav.go("view")}>Saved views</Button>} />}</NoView>
    }>
      {(v) => <ViewBody store={props.store} nav={props.nav} view={v()} />}
    </Show>
  );
}

// The view with its heading, also drawn by the Saved view widget with
// `compact`: the pane's heading names it and `headSlot` takes its buttons.
// `controls`: over a row of view tabs, the slot there takes Filter and
// Display, the row has the rest, and `tag` is the tag its page narrows to.
// `local`: a pane's own display, sort and filter laid over the saved view,
// so the widget leaves the saved view as it is.
export interface ViewOverlay { patch: () => ViewPatch; set: (patch: ViewPatch) => void }
export function ViewBody(props: { store: Store; nav: Nav; view: SavedView; compact?: boolean; headSlot?: () => HTMLElement | undefined; size?: () => TileSize; local?: ViewOverlay; controls?: () => RowSlot | undefined; tag?: string | undefined; words?: string | undefined }) {
  const s = useStore(props.store);
  // A filter still waiting as the view closes is this view's, not the next one's.
  const id = props.view.id;
  const change = (patch: ViewPatch) => (props.local ? props.local.set(patch) : updateView(props.store, id, patch));
  // A filter being typed applies at once and is saved, as one change to
  // undo, FILTER_SAVE_MS after the last keystroke, as on Lists.
  const [draft, setDraft] = createSignal<SavedView["filter"] | null>(null);
  let saving: ReturnType<typeof setTimeout> | undefined;
  const editFilter = (next: SavedView["filter"]) => {
    setDraft(next);
    clearTimeout(saving);
    saving = setTimeout(() => {
      change({ filter: next });
      setDraft(null);
    }, FILTER_SAVE_MS);
  };
  onCleanup(() => {
    clearTimeout(saving);
    const next = draft();
    if (next) change({ filter: next });
  });
  const shown = (): SavedView => (props.local ? { ...props.view, ...props.local.patch() } as SavedView : props.view);
  const view = createMemo(() => (s(), followed(props.store, draft() ? { ...shown(), filter: draft()! } : shown())), undefined, { equals: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b) });
  const today = () => todayOf(s());
  const [anchor, setAnchor] = createSignal<string | null>(null);
  const day = () => anchor() || today();
  // An events view reads the month or weeks the calendar or timeline shows.
  const from = () => (view().source.kind !== "events" ? null : view().kind === "calendar" ? `${day().slice(0, 7)}-01` : view().kind === "timeline" || daysOfEvents(view()) ? day() : null);
  const source = useSource(props.store, props.nav, view, from);
  let head: HTMLElement | undefined;
  const measured = useTileSize(() => props.controls?.()?.el ?? head);
  const size = () => props.size?.() ?? measured();
  const [filterOpen, setFilterOpen] = createSignal(false);
  const [displayOpen, setDisplayOpen] = createSignal(false);
  const sort = (field: string) => {
    const now = view().sort;
    const next = now?.field !== field ? { field } : now.desc ? undefined : { field, desc: true };
    change({ sort: next });
  };
  const image = (item: { id: string; values: Record<string, unknown> }, field: string) => {
    const src = view().source;
    const handle = item.values[field];
    if (src.kind !== "records" || typeof handle !== "string" || !handle) return Promise.resolve(null);
    return hostFor(props.store)?.image(src.extension, handle, 480) ?? Promise.resolve(null);
  };
  const isTasks = () => view().source.kind === "tasks";
  const filter = () => normalizeFilter(view().filter);
  const picks = (): Record<string, string> => (view().source.kind === "events" ? { tag: viewTag(view()) } : view().filter ?? {});
  const count = () => {
    const locked = props.tag != null ? { tag: "" } : {};
    return isTasks() ? filterCount({ ...filter(), ...locked }) : Object.values({ ...picks(), ...locked }).filter(Boolean).length;
  };
  const pickFilter = (next: Record<string, string>) => change(view().source.kind === "events" ? { tag: next.tag || undefined } : { filter: next });
  // The row draws the items itself, so they go once this view is closed.
  const offer = (slot: RowSlot) => {
    slot.offer(() => [
      { label: "Filter", icon: ListFilter, count: count(), run: () => setFilterOpen(!filterOpen()) },
      { label: "Display", icon: SlidersHorizontal, run: () => setDisplayOpen(true) }
    ]);
    onCleanup(() => slot.offer(() => []));
    return slot.el;
  };
  const actions = () => (
    <div class="actions gview-actions">
          <Show when={!props.headSlot}>
            <FilterButton count={count()} expanded={filterOpen()} label={!atMost(size(), "compact")} onClick={() => setFilterOpen(!filterOpen())} />
          </Show>
          <Display view={view()} source={source()} compact={atMost(size(), "compact")} set={change} pane={!!props.headSlot}
            panel={{ open: displayOpen, setOpen: setDisplayOpen, closed: () => props.controls?.()?.closed() }}
            filters={props.headSlot ? { open: filterOpen(), count: count(), toggle: () => setFilterOpen(!filterOpen()) } : undefined} />
          <Show when={props.compact}>
            <IconButton label="Open view" onClick={() => props.nav.open(`view/${view().id}`)}><ArrowUpRight size={16} /></IconButton>
          </Show>
          <Show when={!props.compact && !props.controls}>
            <OverflowMenu actions={[
              { label: "Rename", icon: Pencil, collapse: "full", run: () => renameView(props.store, view()) },
              { label: "Duplicate", icon: Copy, collapse: "full", run: () => { const made = duplicateView(props.store, view()); if (made) props.nav.go(`view/${made.id}`); } },
              ...(feedable(view()) ? [{ label: "Calendar feed", icon: CalendarPlus, collapse: "full" as const, run: () => feedDialog(props.store, view()) }] : []),
              { label: "Delete", icon: Trash2, collapse: "full", run: () => void removeView(props.store, view()).then((gone) => { if (gone) props.nav.replace("view"); }) },
              ...(view().source.kind === "tasks" ? [{ label: "New task", icon: Plus, primary: true, run: () => props.nav.newTask({}) }]
                : view().source.kind === "notes" ? [{ label: "New note", icon: Plus, primary: true, run: () => props.nav.newPage() }] : [])
            ]} />
          </Show>
    </div>
  );
  return (
    <>
      <Show when={props.controls ? props.controls() : props.headSlot?.()} keyed fallback={
        <Show when={!props.controls}><header ref={head} class={props.compact ? "gview-head compact" : "gview-head"}>
          <Show when={!props.compact}><h1 class="repeats-bar">{view().name}</h1></Show>
          {actions()}
        </header></Show>
      }>
        {(slot) => <Portal mount={slot instanceof HTMLElement ? slot : offer(slot)}>{actions()}</Portal>}
      </Show>
      <Show when={filterOpen()}>
        <Show when={isTasks()} fallback={<PickBar picks={picks()} source={source()} lockedTag={props.tag} onChange={pickFilter} />}>
          <FilterBar filter={filter()} projects={s().projectList} tags={source().tags()} lockedTag={props.tag} onChange={(next) => editFilter({ ...next })} />
        </Show>
      </Show>
      <RecordView filtered={count() > 0} words={props.words} view={view()} source={source()} size={size()} widget={props.compact} anchor={day()} today={today()} weekStart={s().pref("week_start") === "sunday" ? "sunday" : "monday"}
        tagColors={s().tagColors} onAnchor={setAnchor} onSort={sort} image={image} />
    </>
  );
}

// The filters of notes, events and records: the tag, and for each field with
// choices of its own one of them.
function PickBar(props: { picks: Record<string, string>; source: Source; lockedTag?: string | undefined; onChange: (picks: Record<string, string>) => void }) {
  const fields = () => props.source.fields.filter((f) => f.type === "boolean" || ((f.type === "choice" || f.type === "choices") && f.options?.length));
  const active = () => Object.entries(props.picks).some(([id, value]) => value && !(id === "tag" && props.lockedTag != null));
  const select = (id: string, label: string, options: { value: string; label: string }[]) => (
    <select aria-label={label} value={props.picks[id] ?? ""} onChange={(e) => props.onChange({ ...props.picks, [id]: e.currentTarget.value })}>
      <option value="">{`Any ${label.toLowerCase()}`}</option>
      <For each={options}>{(o) => <option value={o.value} selected={props.picks[id] === o.value}>{o.label}</option>}</For>
    </select>
  );
  const tags = () => [...new Set([...props.source.tags(), ...(props.picks.tag ? [props.picks.tag] : [])])];
  return (
    <div class={active() ? "vfilter active" : "vfilter"}>
      <Show when={props.lockedTag == null}>{select("tag", "Tag", tags().map((t) => ({ value: t, label: `#${t}` })))}</Show>
      <For each={fields()}>{(f) => select(f.id, f.label, f.type === "boolean" ? [{ value: "true", label: `${f.label}: yes` }, { value: "false", label: `${f.label}: no` }] : f.options!)}</For>
      <Show when={active()}>
        <Button size="sm" variant="ghost" onClick={() => props.onChange(props.lockedTag != null ? { tag: props.lockedTag } : {})}>Clear</Button>
      </Show>
    </div>
  );
}

const ARRANGE = [{ id: "list", label: "List" }, { id: "shelf", label: "Shelf" }, { id: "days", label: "Days" }];
const SIZES = [{ id: "small", label: "Small" }, { id: "medium", label: "Medium" }, { id: "large", label: "Large" }];

// The Display menu: the kind, then the settings that kind reads. With
// `filters`, in a pane, it opens from the pane's ⋯ View settings button and
// holds the Filters toggle too.
function Display(props: { view: SavedView; source: Source; compact: boolean; set: (patch: ViewPatch) => void; pane: boolean; panel: Panel; filters?: { open: boolean; count: number; toggle: () => void } | undefined }) {
  const set = (patch: ViewPatch) => props.set(patch);
  const current = () => KIND_OPTIONS.find((k) => k.id === props.view.kind)!;
  const fields = () => props.source.fields;
  const layout = createMemo(() => layoutOf(props.view, fields(), false, !!props.source.missing() || props.source.loading()));
  const setLayout = (patch: Partial<Layout>) => set({ layout: { ...layout(), ...patch } });
  const shelf = () => props.view.kind === "custom" && layout().arrange === "shelf";
  const asOptions = (list: { id: string; label: string }[]) => list.map((f) => ({ id: f.id, label: f.label }));
  const columns = () => props.view.columns?.length ? props.view.columns : fields().slice(0, 4).map((f) => f.id);
  const toggleColumn = (id: string, on: boolean) => {
    const now = columns().filter((c) => c !== id);
    const next = on ? fields().map((f) => f.id).filter((f) => f === id || now.includes(f)) : now;
    set({ columns: next });
  };
  return (
    <Popover open={props.panel.open()} onOpenChange={props.panel.setOpen}>
      <Show when={props.pane} fallback={
        <PopoverTrigger as={Button} size="sm" variant="outline" class="view-picker" aria-label={`Display: ${current().name}`} title="Display">
          <SlidersHorizontal size={16} aria-hidden="true" />
          <Show when={!props.compact}><span>Display</span></Show>
        </PopoverTrigger>
      }>
        <PopoverTrigger as={IconButton} class="widget-settings" label="View settings"><Ellipsis size={16} aria-hidden="true" /></PopoverTrigger>
      </Show>
      <PopoverContent class="gview-display" data-view={props.pane ? undefined : props.view.id} trapFocus onCloseAutoFocus={() => props.panel.closed()}>
        <div class="gview-kinds" role="radiogroup" aria-label="Show as">
          <Index each={KIND_OPTIONS}>{(k) => (
            <button type="button" role="radio" aria-checked={props.view.kind === k().id} class={props.view.kind === k().id ? "on" : ""} onClick={() => set({ kind: k().id as ViewKind })}>
              {(() => { const Icon = k().icon; return <Icon size={16} aria-hidden="true" />; })()}
              <span>{k().name}</span>
            </button>
          )}</Index>
        </div>
        <Show when={props.view.kind === "table"}>
          <fieldset class="gview-columns">
            <legend>Columns</legend>
            <For each={fields().filter((f) => f.id !== "title" && f.type !== "image")}>{(f) => (
              <label><input type="checkbox" checked={columns().includes(f.id)} onChange={(e) => toggleColumn(f.id, e.currentTarget.checked)} />{f.label}</label>
            )}</For>
          </fieldset>
        </Show>
        <Show when={props.view.kind === "custom"}>
          <Setting label="Arrange" value={layout().arrange} options={ARRANGE} onChange={(v) => setLayout({ arrange: v as "list" | "shelf" | "days" })} />
        </Show>
        <Show when={shelf()}>
          <Setting label="Group by" value={props.view.group} options={asOptions(groupable(fields()).filter((f) => f.id !== "title"))} onChange={(v) => set({ group: v })} none="None" />
        </Show>
        <Show when={props.view.kind === "custom" && layout().arrange === "days" && dated(fields()).length}>
          <Setting label="Date" value={dayField(props.view, fields())?.id} options={asOptions(dated(fields()))} onChange={(v) => set({ date: v })} />
        </Show>
        <Show when={props.view.kind === "board" || props.view.kind === "chart"}>
          <Setting label={props.view.kind === "board" ? "Group by" : "Bars by"} value={props.view.group} options={asOptions(groupable(fields()).filter((f) => f.id !== "title"))} onChange={(v) => set({ group: v })} />
        </Show>
        <Show when={props.view.kind === "chart"}>
          <Setting label="Value" value={props.view.measure} options={asOptions(fields().filter((f) => f.type === "number"))} onChange={(v) => set({ measure: v })} none="Count" />
        </Show>
        <Show when={props.view.kind === "board"}>
          <Setting label="Card shows" value={props.view.subtitle} options={asOptions(fields().filter((f) => f.id !== "title" && f.type !== "image"))} onChange={(v) => set({ subtitle: v })} none="Title only" />
        </Show>
        <Show when={props.view.kind === "gallery" || props.view.kind === "custom"}>
          <Setting label="Size" value={layout().size} options={SIZES} onChange={(v) => setLayout({ size: v as Layout["size"] })} />
          <LayoutParts parts={layout().parts} fields={fields()} title={props.source.titleLabel} shape={SHAPE[layout().arrange && props.view.kind === "custom" ? layout().arrange! : "gallery"]} onChange={(parts) => setLayout({ parts })} />
        </Show>
        <Show when={(props.view.kind === "calendar" || props.view.kind === "timeline") && dated(fields()).length}>
          <Setting label={props.view.kind === "timeline" ? "Starts" : "Date"} value={props.view.date} options={asOptions(dated(fields()))} onChange={(v) => set({ date: v })} />
        </Show>
        <Show when={props.view.kind === "timeline" && dated(fields()).length}>
          <Setting label="Ends" value={props.view.end} options={asOptions(dated(fields()))} onChange={(v) => set({ end: v })} none="Same day" />
        </Show>
        <Show when={props.view.kind !== "chart"}>
          <Setting label="Sort" value={props.view.sort?.field} options={asOptions([{ id: "title", label: props.source.titleLabel ?? "Title" }, ...fields().filter((f) => f.id !== "title" && f.type !== "image")])} onChange={(v) => set({ sort: v ? (props.view.sort?.desc ? { field: v, desc: true } : { field: v }) : undefined })} none="As they come" />
        </Show>
        <Show when={props.filters}>{(f) => (
          <FilterButton count={f().count} expanded={f().open} label onClick={f().toggle} />
        )}</Show>
      </PopoverContent>
    </Popover>
  );
}

export function renameView(store: Store, view: SavedView) {
  return openDialog<void>((close) => {
    const [name, setName] = createSignal(view.name);
    const save = (e: SubmitEvent) => {
      e.preventDefault();
      const next = name().trim();
      if (next && next !== view.name) updateView(store, view.id, { name: next }, `Renamed view to ${next}`);
      close();
    };
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
        <DialogContent class="gview-dialog">
          <DialogTitle>Rename view</DialogTitle>
          <form class="stack tight" onSubmit={save}>
            <Field id="gview-rename" label="Name">
              <input type="text" id="gview-rename" maxlength={NAME_MAX} value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.select())} />
            </Field>
            <div class="form-actions"><Button type="submit" class="end" disabled={!name().trim()}>Save</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}

// Answers whether it was deleted.
export async function removeView(store: Store, view: SavedView) {
  const feeds = feedable(view) ? await viewFeeds(store).catch(() => [] as ViewFeed[]) : [];
  const hasFeed = feeds.some((f) => f.view_id === view.id);
  if (hasFeed && !(await confirm(`Delete ${view.name}?`, { body: "Its calendar feed stops too.", action: "Delete", danger: true }))) return false;
  await deleteView(store, view.id, hasFeed);
  return true;
}

// The view's calendar feed: make a link, copy it, or stop it.
export function feedDialog(store: Store, view: SavedView) {
  return openDialog<void>((close) => {
    const [feeds, { refetch }] = createResource(() => viewFeeds(store));
    const [made, setMade] = createSignal<ViewFeed | null>(null);
    const feed = () => made() ?? feeds()?.find((f) => f.view_id === view.id) ?? null;
    const [busy, setBusy] = createSignal(false);
    const make = () => attempt(async () => {
      setBusy(true);
      try { setMade(await startFeed(store, view.id)); } finally { setBusy(false); }
    });
    const stop = () => attempt(async () => {
      await stopFeed(store, view.id);
      setMade(null);
      await refetch();
      notice({ text: `Stopped the feed for ${view.name}`, undo: { run: async () => { await resumeFeed(store, view.id); await refetch(); }, redo: () => stopFeed(store, view.id) } });
    });
    const copy = (url: string) => attempt(async () => {
      await navigator.clipboard.writeText(url);
      notice({ text: "Copied the feed link" });
    });
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
        <DialogContent class="gview-dialog">
          <DialogTitle>Calendar feed</DialogTitle>
          <Show when={!feeds.loading || made()} fallback={<p class="muted">Loading</p>}>
            <Show when={feed()} fallback={
              <div class="form-actions"><Button class="end" disabled={busy() || store.offline} onClick={make}>Make feed link</Button></div>
            }>
              {(f) => (
                <div class="stack tight">
                  <Show when={f().url} fallback={<p class="muted">The link is shown once. Stop the feed to make a new one.</p>}>
                    <Field id="gview-feed-url" label="Link">
                      <input type="text" id="gview-feed-url" readOnly value={f().url} ref={(el) => queueMicrotask(() => el.select())} />
                    </Field>
                  </Show>
                  <p class="muted gview-feed-status">{f().fetched_at ? `Last read ${fmtRelative(f().fetched_at!)}` : "Not read yet"}</p>
                  <div class="form-actions">
                    <Button variant="danger-quiet" onClick={stop}>Stop feed</Button>
                    <Show when={f().url}><Button class="end" onClick={() => copy(f().url!)}>Copy link</Button></Show>
                  </div>
                </div>
              )}
            </Show>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

// The palette's commands: each view, the index and New view. The shell
// loads them when the palette opens.
export function savedViewCommands(store: Store, nav: Nav): PaletteItem[] {
  return [
    ...savedViews(store).map((v) => ({ label: v.name, kind: "View", glyph: LayoutGrid, run: () => nav.open(`view/${v.id}`) })),
    { label: "Saved views", kind: "Go", glyph: LayoutGrid, aliases: ["views", "board", "gallery", "table"], run: () => nav.open("view") },
    { label: "New view", kind: "Do", glyph: Plus, aliases: ["new saved view", "new board", "new table", "new gallery", "new custom view"], run: () => void newViewDialog(store).then((v) => { if (v) nav.go(`view/${v.id}`); }) }
  ];
}

// Asks for a new view's source, kind and name, starting from `preset`, saves
// it and answers it. `sources`: the ones to choose from; a single one is not
// asked for. `tag` narrows the view, whichever source is picked.
export async function newViewDialog(store: Store, preset?: ViewPatch, { sources, tag }: { sources?: ViewSource[] | undefined; tag?: string | undefined } = {}): Promise<SavedView | null> {
  if (!roomForView(store)) return null;
  return openDialog<SavedView | null>((close) => {
    const choices = sources ? sources.map((source) => ({ source, name: sourceName(store, source) })) : sourceChoices(store);
    const single = choices.length === 1;
    const fallbackName = () => (single ? KIND_OPTIONS.find((k) => k.id === kind())!.name : choices[at()].name);
    const [at, setAt] = createSignal(Math.max(0, preset?.source ? choices.findIndex((c) => sameSource(c.source, preset.source!)) : 0));
    const [kind, setKind] = createSignal<ViewKind>(preset?.kind ?? "table");
    const [name, setName] = createSignal(preset?.name ?? "");
    const source = (): ViewSource => choices[at()].source;
    const save = (e: SubmitEvent) => {
      e.preventDefault();
      const defaults = defaultsFor(store, source());
      const view = createView(store, { ...defaults, ...preset, ...(tag && tagPatch(source(), tag)), source: source(), kind: kind(), name: name().trim() || fallbackName() });
      close(view);
    };
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close(null); }}>
        <DialogContent class="gview-dialog">
          <DialogTitle>New view</DialogTitle>
          <form class="stack tight" onSubmit={save}>
            <Show when={!single}><Field id="gview-new-source" label="Shows">
              <select id="gview-new-source" value={String(at())} onChange={(e) => setAt(Number(e.currentTarget.value))}>
                <For each={choices}>{(c, i) => <option value={String(i())}>{c.name}</option>}</For>
              </select>
            </Field></Show>
            <Field id="gview-new-kind" label="As">
              <select id="gview-new-kind" value={kind()} onChange={(e) => setKind(e.currentTarget.value as ViewKind)}>
                <For each={KIND_OPTIONS}>{(k) => <option value={k.id}>{k.name}</option>}</For>
              </select>
            </Field>
            <Field id="gview-new-name" label="Name">
              <input type="text" id="gview-new-name" maxlength={NAME_MAX} placeholder={fallbackName()} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
            </Field>
            <div class="form-actions"><Button type="submit" class="end">Save</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}

// The settings a new view of `source` starts with, so every kind shows
// something before the member picks fields.
export function defaultsFor(store: Store, source: ViewSource): ViewPatch {
  if (source.kind === "tasks") return { group: "column", date: "day", columns: ["day", "project", "priority"], subtitle: "project", filter: { status: "open" } };
  if (source.kind === "notes") return { group: "folder", date: "edited", columns: ["folder", "tags", "edited"], subtitle: "folder" };
  if (source.kind === "events") return { group: "tags", date: "starts_at", end: "ends_at", columns: ["starts_at", "location"], subtitle: "location" };
  const entry = hostFor(store)?.collections().find((c) => c.extensionId === source.extension && c.collection === source.collection);
  const fields = entry ? fieldsOf(entry.schema) : [];
  const first = (type: string) => fields.find((f) => f.type === type)?.id;
  const hidden = fields.filter((f) => f.type === "boolean" && defaultPick(f.id));
  return {
    ...(hidden.length && { filter: Object.fromEntries(hidden.map((f) => [f.id, defaultPick(f.id)])) }),
    group: first("choice") ?? first("boolean") ?? "tags",
    date: first("date") ?? first("datetime"),
    image: first("image"),
    subtitle: fields.find((f) => f.type === "text" && f.id !== entry?.title)?.id,
    columns: fields.filter((f) => f.type !== "image" && f.id !== entry?.title).slice(0, 4).map((f) => f.id)
  };
}

// The Saved view widget: one saved view in a pane, at the pane's size.
// Until it has one it lists the member's views to pick from. Kept in this
// module so the widget and the tab load as one chunk.
export function SavedViewWidget(props: WidgetProps) {
  const s = useStore(props.store);
  const view = createMemo(() => (s(), props.config.view_id ? savedView(props.store, props.config.view_id) : null));
  const views = createMemo(() => (s(), savedViews(props.store)));
  // The widget's own display, sort and filter, over the saved view's.
  const [patch, setPatch] = createSignal<ViewPatch>({ ...(props.config.view_patch as ViewPatch | undefined) });
  const change = (next: ViewPatch) => {
    // A cleared key is null, as JSON drops undefined and the saved view's own
    // value would be back after a reload.
    const merged = Object.fromEntries(Object.entries({ ...patch(), ...next }).map(([k, v]) => [k, v ?? null])) as ViewPatch;
    setPatch(merged);
    props.config.view_patch = merged;
    props.tools.save();
  };
  const pick = (id: string) => {
    props.config.view_id = id;
    delete props.config.view_patch;
    setPatch({});
    props.tools.save();
  };
  const add = async () => {
    const made = await newViewDialog(props.store);
    if (made) pick(made.id);
  };
  const empty = (text: string) => <WidgetEmpty text={text} action={<Button size="sm" variant="outline" onClick={add}>New view</Button>} />;
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const size = (): TileSize => ((patch().kind ?? view()?.kind) === "calendar" && !fitsMonthOfCards(box()) ? "compact" : props.size());
  return (
    <WidgetBody ref={setRoot} class="gview-widget">
      <Show when={view()} fallback={
        <Show when={views().length} fallback={
          <Show when={props.config.view_id} fallback={empty("No saved views")}><NoView store={props.store}>{empty}</NoView></Show>
        }>
          <ul class="gview-index" aria-label="Show a saved view">
            <For each={views()}>{(v) => {
              const kind = KIND_OPTIONS.find((k) => k.id === v.kind)!;
              return <li><button type="button" onClick={() => pick(v.id)}><kind.icon size={16} aria-hidden="true" /><span class="name">{v.name}</span></button></li>;
            }}</For>
          </ul>
        </Show>
      }>
        {(v) => <ViewBody store={props.store} nav={props.nav} view={v()} compact headSlot={props.head} size={size} local={{ patch, set: change }} />}
      </Show>
    </WidgetBody>
  );
}

function SavedViewsIndex(props: { store: Store; nav: Nav }) {
  const s = useStore(props.store);
  const views = createMemo(() => (s(), savedViews(props.store)));
  const add = async () => {
    const view = await newViewDialog(props.store);
    if (view) props.nav.go(`view/${view.id}`);
  };
  return (
    <>
      <header>
        <h1 class="repeats-bar">Saved views</h1>
        <div class="actions"><Button size="sm" onClick={add}><Plus size={16} aria-hidden="true" />New view</Button></div>
      </header>
      <Show when={views().length} fallback={<EmptyState title="No saved views" action={<Button size="sm" variant="outline" onClick={add}>New view</Button>} />}>
        <ul class="gview-index">
          <For each={views()}>{(v) => {
            const kind = KIND_OPTIONS.find((k) => k.id === v.kind)!;
            return (
              <li>
                <button type="button" onClick={() => props.nav.open(`view/${v.id}`)}>
                  <kind.icon size={16} aria-hidden="true" />
                  <span class="name">{v.name}</span>
                  <span class="muted"><Facts of={[sourceName(props.store, v.source), kind.name]} /></span>
                </button>
              </li>
            );
          }}</For>
        </ul>
      </Show>
    </>
  );
}
