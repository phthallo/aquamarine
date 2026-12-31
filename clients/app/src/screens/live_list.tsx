import { createMemo, createSignal, ErrorBoundary, For, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { FileText, LayoutGrid } from "lucide-solid";
import type { Store } from "../store";
import type { Task } from "../types";
import type { Nav } from "./shell";
import type { Source } from "../views/generic/sources";
import type { SavedView, ViewItem, ViewSource } from "../views/generic/types";
import { signalPer } from "../signal_per";
import { useStore } from "../solid";
import { attempt, errorText, finishTask } from "../notify";
import { fmtDate } from "../format";
import { isClosed } from "../task_status";
import { openBlockers } from "../views/task_meta";
import { SETTLE_MS } from "../views/task_day";
import { TaskView } from "../views/task_views";
import { useSource } from "../views/generic/sources";
import { sameSource } from "../views/generic/types";
import { listText, withHeading, withLines, type ListText } from "../live_list";
import { filterLines, headingOf, linkedIn, listParts, nearChoices, readLines, sourceOf, type ReadLines, type UnreadLine } from "../live_list_filter";
import { filterChips } from "../views/generic/filter_parts";
import { FilterChips } from "../views/generic/filter_chips";
import { FilterButton } from "~/ui/filter-button";
import { LoadState } from "./load_state";
import { DraftNotice } from "./tasks";
import { NothingMatches, EmptyState } from "~/ui/empty-state";
import { RecordRow } from "~/ui/record-row";
import { Button } from "~/ui/button";
import "../styles/live_list.css";

type ListNav = Pick<Nav, "go" | "task" | "page"> & Partial<Pick<Nav, "open">>;

export interface ListHost {
  store: Store;
  nav: ListNav;
  // The note the list is in, which a list of notes leaves out.
  pageId: Accessor<string | null>;
}

const ROWS = 10;
const MORE_ROWS = 50;

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// What the rows are drawn from: the source and, once it is known, the filter
// read with the source's own fields and tags.
export function useList(host: ListHost, source: ViewSource, read: (from: Source) => ReadLines) {
  const [from, setFrom] = createSignal<Accessor<Source>>();
  const lines = createMemo(() => { const f = from(); return f ? read(f()) : { filter: {}, unread: [] }; }, undefined, { equals: sameJson });
  const view = createMemo((): SavedView => ({ id: "", name: "", source, kind: "table", filter: lines().filter, created_at: "" }));
  const drawn = useSource(host.store, host.nav, view, () => null);
  setFrom(() => drawn);
  return { source: drawn, lines };
}

// The items in the order of the rows: tasks by day, as their source has them,
// notes by their last edit and records by title.
export function rowsOf(host: ListHost, kind: ViewSource["kind"], source: Source, lines: ReadLines): ViewItem[] {
  if (lines.unread.length) return [];
  const all = source.items();
  if (kind === "tasks") return all;
  if (kind === "records") return [...all].sort((a, b) => a.title.localeCompare(b.title));
  const own = host.store.serverId(host.pageId() ?? "");
  const edited = (item: ViewItem) => String(item.values.edited ?? "");
  return all.filter((item) => item.id !== own).sort((a, b) => edited(b).localeCompare(edited(a)));
}

export const unreadText = (l: UnreadLine) => (l.gone ? `${l.gone} was deleted` : l.words.startsWith("Tag: ") ? `Nothing has the tag ${l.words.slice(5)}` : `“${l.words}” is not a filter`);
export const missingText = (name: string) => `Turn on the extension that keeps ${name} to see this list.`;

// The rows of a filter, with what to say in their place.
export function ListRows(props: { host: ListHost; kind: ViewSource["kind"]; source: Source; lines: ReadLines; leave?: (() => void) | undefined }) {
  const store = useStore(props.host.store);
  let root!: HTMLDivElement;
  const [limit, setLimit] = signalPer(() => props.lines, ROWS);
  const items = createMemo(() => rowsOf(props.host, props.kind, props.source, props.lines));

  // A task just ticked keeps its place, struck through, for SETTLE_MS.
  const [held, setHeld] = createSignal(new Map<string, number>());
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => timers.forEach(clearTimeout));
  const tasks = createMemo(() => {
    const rows = items().slice(0, limit()).flatMap((item) => (store().tasks.get(item.id) as Task | undefined) ?? []);
    for (const [id, at] of [...held()].sort((a, b) => a[1] - b[1])) {
      const task = store().tasks.get(id) as Task | undefined;
      if (task && isClosed(task) && !rows.some((t) => t.id === id)) rows.splice(at, 0, task);
    }
    return rows;
  }, [], { equals: (a, b) => a.length === b.length && a.every((t, i) => t === b[i]) });
  const release = (id: string) => {
    const focused = root.contains(document.activeElement);
    setHeld((now) => { const next = new Map(now); next.delete(id); return next; });
    // The row that had the focus is gone.
    if (focused) queueMicrotask(() => { if (!root.contains(document.activeElement)) (root.querySelector<HTMLElement>(".check-btn") ?? { focus: () => props.leave?.() }).focus(); });
  };
  let byKey = false;
  const toggle = (task: Task) => {
    if (isClosed(task)) return void attempt(() => props.host.store.reopenTask(task.id));
    if (!openBlockers(task, (id) => store().tasks.get(id) as Task | undefined).length) {
      const at = tasks().findIndex((t) => t.id === task.id);
      setHeld((now) => new Map(now).set(task.id, at));
      const timer = setTimeout(() => { timers.delete(timer); release(task.id); }, SETTLE_MS);
      timers.add(timer);
      const boxes = [...root.querySelectorAll<HTMLElement>(".check-btn")];
      if (byKey) queueMicrotask(() => boxes[at + 1]?.focus());
    }
    void finishTask(props.host.store, task.id);
  };

  // A Lists tab keeps its filter in the layout, which the server reads, so a
  // list from an encrypted note opens in its place.
  const lists = () => (props.kind === "tasks" && !store().pagesSealed ? props.host.nav.open : undefined);
  const showAll = () => {
    const open = lists();
    if (open) return open("tasks/list", { filter: props.lines.filter });
    const at = limit();
    setLimit((n) => (n === ROWS ? MORE_ROWS : n + MORE_ROWS));
    queueMicrotask(() => root.querySelectorAll<HTMLElement>("[role=listitem]")[at]?.querySelector<HTMLElement>("button")?.focus());
  };
  const today = () => store().today?.date;
  const edited = (item: ViewItem) => (item.values.edited ? fmtDate(new Date(String(item.values.edited))) : undefined);
  const open = (item: ViewItem) => props.source.open(item);

  const Line = (p: { children: JSX.Element }) => <div class="empty empty-line" role="status">{p.children}</div>;
  return (
    <div ref={(el) => { root = el; el.addEventListener("click", (e) => { byKey = e.detail === 0; }, true); }} class="live-rows">
      <Show when={store().syncedAt || store().tasks.size || store().pages.size}>
        <Show when={!props.source.missing()} fallback={<EmptyState size="line" title={missingText(props.source.missing()!)} />}>
        <Show when={!props.source.failed?.error()} fallback={<LoadState error={props.source.failed!.error()} retry={props.source.failed!.retry} />}>
        <Show when={!props.source.loading() || items().length} fallback={<LoadState retry={() => {}} />}>
        <Show when={!props.lines.unread.length} fallback={<Line>{unreadText(props.lines.unread[0])}</Line>}>
        <Show when={items().length || tasks().length} fallback={<NothingMatches />}>
          <Show when={props.kind === "tasks"} fallback={
            <div role="list">
              <For each={items().slice(0, limit())}>{(item) => (
                <div role="listitem"><RecordRow icon={props.kind === "notes" ? FileText : LayoutGrid} title={item.title} when={edited(item)} data-row="" onClick={() => open(item)} /></div>
              )}</For>
            </div>
          }>
            <TaskView view="list" plain tasks={tasks()} store={props.host.store} today={today()} timezone={store().pref("timezone")} projects={store().projectList}
              project={props.lines.filter.project_id || undefined} weekStart={store().pref("week_start")} timeFormat={store().timeFormat} tagColors={store().tagColors}
              onOpen={(task) => props.host.nav.task(task.id)} onToggle={toggle} cardNotice={(task) => <DraftNotice store={props.host.store} id={task.id} />} />
          </Show>
          <Show when={items().length > limit()}>
            <Button variant="link" size="sm" class="live-more h-auto p-0" onClick={showAll}>{lists() || items().length <= MORE_ROWS ? `Show all ${items().length}` : `Show ${Math.min(MORE_ROWS, items().length - limit())} more`}</Button>
          </Show>
        </Show>
        </Show>
        </Show>
        </Show>
        </Show>
      </Show>
    </div>
  );
}

// One list, made again when its source changes. With `set`, which writes its
// text, its heading and filter can be changed.
interface ListProps { host: ListHost; text: string; leave?: (() => void) | undefined; set?: ((text: string) => void) | undefined }

function Filtered(props: ListProps & { source: ViewSource; list: ListText }) {
  const store = useStore(props.host.store);
  const lines = createMemo(() => props.list.lines, undefined, { equals: sameJson });
  const [open, setOpen] = createSignal(false);
  const tagged = createMemo(() => open() || lines().some((l) => l.words?.startsWith("Tag: ")));
  const partsOf = (from: Source) => listParts(store(), props.source, from.fields, tagged() ? from.tags() : [], linkedIn(store(), lines()));
  const { source, lines: read } = useList(props.host, props.source, (from) => readLines(store(), partsOf(from), { ...props.list, lines: lines() }));
  // The same until they change, so that a chip or its menu keeps the focus
  // through a sync.
  const parts = createMemo(() => (props.set ? partsOf(source()) : []), undefined, { equals: sameJson });
  const chips = () => filterChips(parts(), read().filter);
  const editing = () => !!props.set && !source().missing() && (open() || (!!read().unread.length && !source().loading()));

  // Lines that can't be read stay as they are. The heading follows the filter
  // until the member types one.
  const change = (filter: Record<string, string>, unread = read().unread) => {
    const { heading, source: from } = props.list;
    const text = withLines(props.text, from, filterLines(store(), parts(), filter), unread.map((l) => l.raw));
    props.set!(heading === headingOf(parts(), read().filter, source().name) ? withHeading(text, headingOf(parts(), filter, source().name)) : text);
  };
  const actions = (line: UnreadLine) => {
    const without = () => read().unread.filter((l) => l !== line);
    return [
      ...nearChoices(parts(), line.words).map((near) => ({ label: near.words, run: () => change({ ...read().filter, [near.key]: near.value }, without()) })),
      { label: "Remove", run: () => change(read().filter, without()) }
    ];
  };
  const unread = createMemo(() => read().unread.map((line) => ({ words: line.words, get actions() { return actions(line); } })));
  return (
    <>
      <div class="live-head">
        <Show when={props.set} fallback={<span class="live-heading">{props.list.heading}</span>}>
          <input class="live-heading" type="text" aria-label="List heading" placeholder="Live list" value={props.list.heading}
            onInput={(e) => props.set!(withHeading(props.text, e.currentTarget.value))}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); props.leave?.(); } }} />
          <FilterButton quiet count={chips().length + read().unread.length} expanded={editing()} onClick={() => setOpen(!open())} />
        </Show>
      </div>
      <Show when={editing()}>
        <div class="live-filters">
          <FilterChips parts={parts()} filter={read().filter} unread={unread()} onChange={(next) => change(next)} />
        </div>
      </Show>
      <ListRows host={props.host} kind={props.source.kind} source={source()} lines={read()} leave={props.leave} />
    </>
  );
}

export function LiveList(props: ListProps) {
  const list = createMemo(() => listText(props.text));
  const source = createMemo(() => sourceOf(list()?.source ?? ""), undefined, { equals: sameSource });
  let root!: HTMLDivElement;
  // A menu's Escape is its own.
  const escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || !props.leave || !root.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    props.leave();
  };
  return (
    <Show when={list()}>
      <div ref={root} role="group" aria-label={list()!.heading || "Live list"} onKeyDown={escape}>
        <Show when={source()} keyed>{(from) => <Filtered {...props} source={from} list={list()!} />}</Show>
      </div>
    </Show>
  );
}

// Draws the list of `text` into `el`, in place of what is there.
export function drawList(el: HTMLElement, host: ListHost, list: { text: Accessor<string>; leave?: () => void; set?: (text: string) => void }) {
  el.replaceChildren();
  return render(() => (
    <ErrorBoundary fallback={(e, again) => <LoadState error={errorText(e)} retry={again} />}>
      <LiveList host={host} text={list.text()} leave={list.leave} set={list.set} />
    </ErrorBoundary>
  ), el);
}
