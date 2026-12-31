import { createMemo, createSignal, For, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { FileText, LayoutGrid } from "lucide-solid";
import type { Store } from "../store";
import type { Task } from "../types";
import type { Nav } from "./shell";
import type { Source } from "../views/generic/sources";
import type { SavedView, ViewItem, ViewSource } from "../views/generic/types";
import { signalPer } from "../signal_per";
import { useStore } from "../solid";
import { attempt, finishTask } from "../notify";
import { fmtDate } from "../format";
import { isClosed } from "../task_status";
import { openBlockers } from "../views/task_meta";
import { SETTLE_MS } from "../views/task_day";
import { TaskView } from "../views/task_views";
import { useSource } from "../views/generic/sources";
import { sameSource } from "../views/generic/types";
import { listText, type ListLine, type ListText } from "../live_list";
import { listParts, readLines, sourceOf, type ReadLines, type UnreadLine } from "../live_list_filter";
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

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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

// The rows of a filter, with what to say in their place.
export function ListRows(props: { host: ListHost; kind: ViewSource["kind"]; source: Source; lines: ReadLines; leave?: (() => void) | undefined }) {
  const store = useStore(props.host.store);
  let root!: HTMLDivElement;
  const [limit, setLimit] = signalPer(() => props.lines, ROWS);
  const items = createMemo((): ViewItem[] => {
    if (props.lines.unread.length) return [];
    const all = props.source.items();
    if (props.kind === "tasks") return all;
    if (props.kind === "records") return [...all].sort((a, b) => a.title.localeCompare(b.title));
    const own = store().serverId(props.host.pageId() ?? "");
    const edited = (item: ViewItem) => String(item.values.edited ?? "");
    return all.filter((item) => item.id !== own).sort((a, b) => edited(b).localeCompare(edited(a)));
  });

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
  const unreadLine = (l: UnreadLine) => (l.gone ? `${l.gone} was deleted` : l.words.startsWith("Tag: ") ? `Nothing has the tag ${l.words.slice(5)}` : `“${l.words}” is not a filter`);
  return (
    <div ref={(el) => { root = el; el.addEventListener("click", (e) => { byKey = e.detail === 0; }, true); }} class="live-rows">
      <Show when={store().syncedAt || store().tasks.size || store().pages.size}>
        <Show when={!props.source.missing()} fallback={<EmptyState size="line" title={`Turn on the extension that keeps ${props.source.missing()} to see this list.`} />}>
        <Show when={!props.source.failed?.error()} fallback={<LoadState error={props.source.failed!.error()} retry={props.source.failed!.retry} />}>
        <Show when={!props.source.loading() || items().length} fallback={<LoadState retry={() => {}} />}>
        <Show when={!props.lines.unread.length} fallback={<Line>{unreadLine(props.lines.unread[0])}</Line>}>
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

// One list, made again when its source changes.
function Filtered(props: { host: ListHost; source: ViewSource; lines: ListLine[]; list: ListText; leave?: (() => void) | undefined }) {
  const store = useStore(props.host.store);
  const lines = createMemo(() => props.lines, undefined, { equals: sameJson });
  const tagged = createMemo(() => lines().some((l) => l.words?.startsWith("Tag: ")));
  const { source, lines: read } = useList(props.host, props.source, (from) => {
    const tags = tagged() ? from.tags() : [];
    return readLines(store(), listParts(store(), props.source, from.fields, tags, lines()), { ...props.list, lines: lines() });
  });
  return <ListRows host={props.host} kind={props.source.kind} source={source()} lines={read()} leave={props.leave} />;
}

export function LiveList(props: { host: ListHost; text: string; leave?: (() => void) | undefined }) {
  const list = createMemo(() => listText(props.text));
  const source = createMemo(() => sourceOf(list()?.source ?? ""), undefined, { equals: sameSource });
  return (
    <Show when={list()}>
      <div role="group" aria-label={list()!.heading || "Live list"} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && props.leave) { e.preventDefault(); e.stopPropagation(); props.leave(); } }}>
        <div class="live-head"><span class="live-heading">{list()!.heading}</span></div>
        <Show when={source()} keyed>{(from) => <Filtered host={props.host} source={from} lines={list()!.lines} list={list()!} leave={props.leave} />}</Show>
      </div>
    </Show>
  );
}

// Draws the list of `text` into `el`, in place of what is there.
export function drawList(el: HTMLElement, host: ListHost, text: Accessor<string>, leave?: () => void) {
  el.replaceChildren();
  return render(() => <LiveList host={host} text={text()} leave={leave} />, el);
}
