import { For, Show, batch, createRoot, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { Task, Project } from "../types";
import { dayLabel, fmtMinutes as minutes } from "../format";
import { taskMeta } from "./task_meta";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Stepper } from "~/ui/stepper";
import { CheckButton } from "~/ui/check-button";
import type { ViewOption } from "~/ui/view-picker";
import { Calendar, CalendarRange, ChartColumnBig, ChevronDown, ChevronRight, Columns3, Gauge, Grid2x2, List, Plus, Table2, Waves } from "lucide-solid";
import { dayOf, instant, validTimezone, wallClock } from "../zone";

// Task views. Every view turns the same task records (the API's JSON shape)
// into markup; the screen supplies the callbacks that open a task, toggle
// it done, move it, or move the date range.
//
// Days and clock times follow the workspace timezone when one is given, so
// a task scheduled at 18:00 reads 18:00 everywhere.

export type ViewId = "list" | "kanban" | "grid" | "planner" | "skyline" | "stream" | "workload" | "matrix" | "calendar";

export const VIEWS: ViewOption<ViewId>[] = [
  { id: "list", name: "List", icon: List }, { id: "kanban", name: "Kanban", icon: Columns3 }, { id: "grid", name: "Grid", icon: Table2 },
  { id: "planner", name: "Planner", icon: CalendarRange }, { id: "skyline", name: "Skyline", icon: ChartColumnBig }, { id: "stream", name: "Stream", icon: Waves },
  { id: "workload", name: "Workload", icon: Gauge }, { id: "matrix", name: "Matrix", icon: Grid2x2 }, { id: "calendar", name: "Calendar", icon: Calendar }
];

export const VIEW_IDS: string[] = VIEWS.map((v) => v.id);

export const isViewId = (id: unknown): id is ViewId => typeof id === "string" && VIEW_IDS.includes(id);

export type Patch = Partial<Task>;

export interface ViewOptions {
  today?: string | undefined;
  timezone?: string;
  anchor?: string | null;
  projects?: Project[];
  weekStart?: string;
  timeFormat?: string | undefined;
  tagColors?: Record<string, string>;
  onOpen?: (task: Task) => void;
  onToggle?: (task: Task) => void;
  onMove?: (task: Task, patch: Patch) => void;
  // A card dropped among the cards of a Kanban column or a List group:
  // `ids` is that column or group in its new order.
  onReorder?: (task: Task, ids: string[]) => void;
  onAdd?: (patch: Patch) => void;
  onNavigate?: (day: string) => void;
  // Drawn under a card's details, such as changes proposed to that task.
  cardExtra?: (task: Task) => JSX.Element;
  // Drawn under every card, compact ones too, such as "Not saved".
  cardNotice?: (task: Task) => JSX.Element;
  // A note's title, for the journal link on tasks made from a journal entry.
  pageTitle?: (id: string) => string | undefined;
  onSource?: (task: Task) => void;
  // Filters are narrowing the tasks, so an empty List says so instead of
  // offering a place to add one.
  filtered?: boolean;
}

// The classes for a tag chip, tinted when the workspace gave the tag a colour.
export function tagChipClass(color?: string) {
  return color ? `chip tag tinted c-${color}` : "chip tag";
}

interface Ctx {
  tz: string | undefined;
  today: string;
  anchor: string;
  projects: Project[];
  weekStart: "monday" | "sunday";
  timeFormat: string;
  tagColors: Record<string, string>;
  onOpen?: ((task: Task) => void) | undefined;
  onToggle?: ((task: Task, byPointer?: boolean) => void) | undefined;
  onMove?: ((task: Task, patch: Patch) => void) | undefined;
  onReorder?: ((task: Task, ids: string[]) => void) | undefined;
  onAdd?: ((patch: Patch) => void) | undefined;
  onNavigate?: ((day: string) => void) | undefined;
  cardExtra?: ((task: Task) => JSX.Element) | undefined;
  cardNotice?: ((task: Task) => JSX.Element) | undefined;
  pageTitle?: ((id: string) => string | undefined) | undefined;
  onSource?: ((task: Task) => void) | undefined;
  filtered: boolean;
  // The board's Done column, folded until opened. Held by the view, since
  // every task change draws the columns again.
  doneOpen: boolean;
  setDoneOpen: (open: boolean) => void;
  // How many finished tasks the list's Done group shows; "Show older" adds a page.
  doneShown: number;
  showOlderDone: () => void;
  // How many rows a list group or board column renders; the rest come a page at a time.
  rowsShown: (group: string, page?: number) => number;
  showMoreRows: (group: string, page?: number) => void;
  // Tasks just ticked, drawn done where they were.
  settling?: Map<string, Task>;
  rows?: RowCache;
}

// The rows a view drew, by task and card options, with what each showed.
// `pass` counts the view's renders; a row not used in the latest is dropped.
interface RowCache { pass: number; rows: Map<string, { deps: unknown[]; node: JSX.Element; dispose: () => void; pass: number }> }

export const SETTLE_MS = 1500;

const DONE_PAGE = 20;
const ROW_PAGE = 200;
// Board columns scroll on their own, so they render less at a time.
const COLUMN_PAGE = 50;

const COLUMNS = ["Backlog", "Next", "Doing", "Done"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WORKLOAD: [string, number][] = [["XS", 15], ["S", 30], ["M", 60], ["L", 120], ["XL", Infinity]];

export function TaskView(props: { view: string; tasks: Task[] } & ViewOptions) {
  const [doneOpen, setDoneOpen] = createSignal(false);
  const [doneShown, setDoneShown] = createSignal(DONE_PAGE);
  const [rowsShown, setRowsShown] = createSignal<Record<string, number>>({});
  const ctx = (): Ctx => {
    const tz = validTimezone(props.timezone);
    const today = props.today || dayOf(new Date(), tz);
    return {
      tz,
      today,
      anchor: props.anchor || today,
      projects: props.projects || [],
      weekStart: props.weekStart === "sunday" ? "sunday" : "monday",
      timeFormat: props.timeFormat || "24h",
      tagColors: props.tagColors || {},
      onOpen: props.onOpen,
      onToggle: props.onToggle,
      onMove: props.onMove,
      onReorder: props.onReorder,
      onAdd: props.onAdd,
      onNavigate: props.onNavigate,
      cardExtra: props.cardExtra,
      cardNotice: props.cardNotice,
      pageTitle: props.pageTitle,
      onSource: props.onSource,
      filtered: !!props.filtered,
      doneOpen: doneOpen(),
      setDoneOpen,
      doneShown: doneShown(),
      showOlderDone: () => setDoneShown((n) => n + DONE_PAGE),
      rowsShown: (name, page = ROW_PAGE) => rowsShown()[name] ?? page,
      showMoreRows: (name, page = ROW_PAGE) => setRowsShown((all) => ({ ...all, [name]: (all[name] ?? page) + page }))
    };
  };
  const id = () => (isViewId(props.view) ? props.view : "list");
  // A task just ticked with the pointer keeps its place, struck through,
  // until the pointer leaves the view or SETTLE_MS pass, so the row after it
  // does not slide under the pointer and take a quick second click. A
  // keyboard tick lets the row go at once, so the cursor moves on.
  const [settling, setSettling] = createSignal(new Map<string, Task>());
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => { clearTimeout(settleTimer); if (settling().size) setSettling(new Map()); };
  onCleanup(() => clearTimeout(settleTimer));
  const toggle = (task: Task, byPointer = false) => {
    if (settling().has(task.id)) {
      const next = new Map(settling());
      next.delete(task.id);
      setSettling(next);
      props.onToggle?.(props.tasks.find((t) => t.id === task.id) ?? task);
      return;
    }
    // One render for the held row and the store's change, not two.
    batch(() => {
      if (byPointer && !isDone(task)) {
        setSettling(new Map(settling()).set(task.id, task));
        clearTimeout(settleTimer);
        settleTimer = setTimeout(settle, SETTLE_MS);
      }
      props.onToggle?.(task);
    });
  };
  const shown = () => {
    const held = settling();
    return held.size ? props.tasks.map((t) => (held.has(t.id) && isDone(t) ? held.get(t.id)! : t)) : props.tasks;
  };
  const roots = () => shown().filter((t) => t.parent_id == null);
  const rows: RowCache = { pass: 0, rows: new Map() };
  onCleanup(() => { for (const row of rows.rows.values()) row.dispose(); });
  const draw = () => {
    const had = document.activeElement;
    rows.pass++;
    const out = RENDER[id()](roots(), { ...ctx(), onToggle: props.onToggle && toggle, settling: settling(), rows });
    let kept = false;
    for (const [key, row] of rows.rows) {
      if (row.pass !== rows.pass) { row.dispose(); rows.rows.delete(key); }
      else if (had && row.node instanceof Node && row.node.contains(had)) kept = true;
    }
    // A kept row moves into the new group, and moving an element takes focus
    // off it. This runs once it is in place, before focus_return's watcher.
    if (kept && had instanceof HTMLElement) queueMicrotask(() => { if (had.isConnected && (!document.activeElement || document.activeElement === document.body)) had.focus({ preventScroll: true }); });
    return out;
  };
  return <div class={`view view-${id()}`} onPointerLeave={settle}>{draw()}</div>;
}

// Views -------------------------------------------------------------------

const RENDER: Record<ViewId, (tasks: Task[], ctx: Ctx) => JSX.Element> = { list, kanban, grid, planner, skyline, stream, workload, matrix, calendar };

function list(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const weekEnd = endOfWeek(ctx.today, ctx.weekStart);
  const tomorrow = addDays(ctx.today, 1);
  const groups: [string, (d: string | null) => boolean, (() => Patch) | null][] = [
    ["Overdue", (d) => d != null && d < ctx.today, null],
    ["Today", (d) => d === ctx.today, () => ({ due_on: ctx.today })],
    ["This week", (d) => d != null && d <= weekEnd, () => ({ due_on: tomorrow <= weekEnd ? tomorrow : ctx.today })],
    ["Later", (d) => d != null, () => ({ due_on: addDays(weekEnd, 1) })],
    ["No date", () => true, () => ({})]
  ];
  const sections: JSX.Element[] = [];
  let rest = open;
  for (const [name, test, add] of groups) {
    const hit: Task[] = [];
    const left: Task[] = [];
    for (const t of rest) (test(taskDay(t, ctx.tz)) ? hit : left).push(t);
    rest = left;
    // Under "Today" the cards leave the day out and keep the time.
    if (hit.length) sections.push(group(name, hit, ctx, add, true, name === "Today" ? { groupDay: ctx.today } : undefined));
  }
  // With nothing open there is still one place to add a task.
  if (!sections.length && !ctx.filtered) sections.push(group("No date", [], ctx, groups[4][2], false, undefined, "Nothing open"));
  const done = recentlyDone(tasks, Infinity);
  if (done.length) sections.push(group("Done", done.slice(0, ctx.doneShown), ctx, null));
  if (done.length > ctx.doneShown) {
    sections.push(<Button variant="link" size="sm" class="vmore h-auto p-0" onClick={ctx.showOlderDone}>Show older</Button>);
  }
  return <div class="vlist">{sections}</div>;
}

function kanban(tasks: Task[], ctx: Ctx) {
  // Ticking a card finishes or reopens the task without moving it, so the
  // status decides the Done column: a finished task is always there, and a
  // reopened one that was left there goes back to the first column.
  const at = (t: Task) => (isDone(t) ? 3 : (t.board_column ?? 0) === 3 ? 0 : t.board_column ?? 0);
  // Backlog is ordered by day, so what is due soon comes first; dragging
  // still orders the cards of one day, and those with none.
  return board(COLUMNS.map((name, n) => {
    const here = tasks.filter((t) => at(t) === n);
    const cards = n === 0 ? sortByDay(here, ctx.tz) : byPosition(here);
    const fold = n === 3 ? { open: ctx.doneOpen, set: ctx.setDoneOpen } : undefined;
    return column(name, cards, ctx, () => ({ board_column: n }), undefined, undefined, { fold, ordered: true });
  }));
}

// Columns share the width equally; the count is a CSS variable so the
// stylesheet can give each the same fraction and switch to a scrolling
// strip on narrow screens.
function board(columns: JSX.Element[], className = "") {
  return <div class={`vboard ${className}`.trim()} style={{ "--cols": String(columns.length) }}>{columns}</div>;
}

function grid(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const groups: [string, Task[], () => Patch][] = ctx.projects.map((p) => [p.name, open.filter((t) => t.project_id === p.id), () => ({ project_id: p.id })]);
  groups.push(["No project", open.filter((t) => !ctx.projects.some((p) => p.id === t.project_id)), () => ({ project_id: null })]);
  return <div class="vgrid">{groups.map(([name, cards, patch]) => column(name, cards, ctx, patch))}</div>;
}

function planner(tasks: Task[], ctx: Ctx) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(ctx.anchor, i));
  const range = `${dayLabel(days[0], ctx.today)} to ${dayLabel(days[6], ctx.today)}`;
  // Open tasks from before today and before the week shown would be in no
  // column. Their column takes no drops, so a task keeps its day.
  const before = days[0] < ctx.today ? days[0] : ctx.today;
  const overdue = sortByDay(tasks.filter((t) => { const d = taskDay(t, ctx.tz); return notDone(t) && d != null && d < before; }), ctx.tz);
  const late = overdue.length ? [column(<span class="late">Overdue</span>, overdue, ctx, null, {}, null, { key: "overdue" })] : [];
  return (
    <>
      {nav(ctx, "week", range, addDays(ctx.anchor, -7), addDays(ctx.anchor, 7))}
      {board([...late, ...days.map((day) => {
        const cards = sortByDay(tasks.filter((t) => taskDay(t, ctx.tz) === day), ctx.tz);
        const head = <span class={day === ctx.today ? "today" : ""}>{DAYS[parseYmd(day).getDay()]} <b>{parseYmd(day).getDate()}</b></span>;
        return column(head, cards, ctx, (t) => moveToDay(t, day, ctx.tz), { groupDay: day }, undefined, { key: day });
      })], "days")}
    </>
  );
}

function skyline(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  // In December "This month" holds the rest of the year, so the fourth
  // column holds next year instead.
  const december = parseYmd(ctx.today).getMonth() === 11;
  const names = ["Today", "This week", "This month", december ? "Next year" : "This year", "Someday"];
  // Where a task made in each column starts: today, tomorrow, after this
  // week, next month (or 1 January in December), and no date.
  const days = [ctx.today, addDays(ctx.today, 1), addDays(endOfWeek(ctx.today, ctx.weekStart), 1), nextMonth(ctx.today), null];
  // Today's cards leave today out, so only late ones show a date.
  return board(names.map((name, i) =>
    column(name, open.filter((t) => skylineBucket(t, ctx.today, ctx.weekStart, ctx.tz) === i), ctx, null, i === 0 ? { groupDay: ctx.today } : {}, () => (days[i] ? { due_on: days[i] } : {}))));
}

function stream(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const missed = open.filter((t) => { const d = taskDay(t, ctx.tz); return d != null && d < ctx.today; });
  // Undated tasks come last, after the dated ones.
  const upcoming = open.filter((t) => { const d = taskDay(t, ctx.tz); return d == null || d >= ctx.today; });
  return board([
    column("Missed", missed, ctx, null),
    column("Upcoming", upcoming, ctx, null, {}, () => ({ due_on: ctx.today })),
    column("Completed", recentlyDone(tasks, 30), ctx, null, { showDay: false })
  ]);
}

function workload(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const buckets = [...WORKLOAD.map(([size]) => size), "Unsized"];
  return board(buckets.map((size, i) => {
    const cards = open.filter((t) => workloadBucket(t) === i);
    const total = cards.reduce((sum, t) => sum + (t.duration_minutes || 0), 0);
    const head = <span>{size}<Show when={total}><small>{minutes(total)}</small></Show></span>;
    const sized = WORKLOAD[i] && (WORKLOAD[i][1] === Infinity ? 240 : WORKLOAD[i][1]);
    return column(head, cards, ctx, null, {}, () => (sized ? { duration_minutes: sized } : {}), { key: size });
  }));
}

function matrix(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const cells: [string, boolean, boolean][] = [
    ["Urgent and important", true, true], ["Important", true, false],
    ["Urgent", false, true], ["Neither", false, false]
  ];
  return (
    <div class="vmatrix">
      {cells.map(([name, important, urgent]) => {
        const cards = open.filter((t) => isImportant(t) === important && isUrgent(t, ctx.today, ctx.tz) === urgent);
        return column(name, cards, ctx, (t) => matrixPatch(t, important, urgent, ctx));
      })}
    </div>
  );
}

function calendar(tasks: Task[], ctx: Ctx) {
  const first = ctx.anchor.slice(0, 8) + "01";
  const d = parseYmd(first);
  const prev = ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1));
  const next = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 1));
  const startDow = ctx.weekStart === "sunday" ? 0 : 1;
  const lead = (d.getDay() - startDow + 7) % 7;
  const start = addDays(first, -lead);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const byDay = new Map<string, Task[]>();
  for (const t of sortByDay(tasks, ctx.tz)) {
    const day = taskDay(t, ctx.tz);
    if (!day) continue;
    const list = byDay.get(day);
    if (list) list.push(t);
    else byDay.set(day, [t]);
  }
  return (
    <>
      {nav(ctx, "month", `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`, prev, next)}
      <div class="vcal">
        {Array.from({ length: 7 }, (_, i) => <div class="vcal-head">{DAYS[(startDow + i) % 7]}</div>)}
        {cells.map((day) => (
          <div
            class={["vcal-day", day.slice(0, 7) !== first.slice(0, 7) ? "outside" : "", day === ctx.today ? "today" : ""].join(" ").trim()}
            onClick={ctx.onAdd ? (e) => { if (!(e.target as Element).closest(".vcard")) ctx.onAdd!({ due_on: day }); } : undefined}
            {...dropZone(ctx, (t) => moveToDay(t, day, ctx.tz))}
          >
            <div class="n">{parseYmd(day).getDate()}</div>
            {(byDay.get(day) || []).map((t) => card(t, ctx, { showDay: false, compact: true }))}
          </div>
        ))}
      </div>
    </>
  );
}

// Pieces ------------------------------------------------------------------

// `groupDay`: the day the card's group stands for, left out of a card on it.
interface CardOptions { showDay?: boolean; compact?: boolean; groupDay?: string }
type PatchFor = (task: Task) => Patch;

// A column that folds: its cards hide while `open` is false, and the count
// and drop target stay.
interface Fold { open: boolean; set: (open: boolean) => void }
// `ordered`: the cards are in position order, so a drop between two cards
// puts the task there.
// `key` names the column's paging, for a head that is not plain text.
interface ColumnOptions { fold?: Fold | undefined; ordered?: boolean; key?: string }

// `patch` moves a dropped task into the column; `add` gives the fields a
// task made here starts with. A column that takes drops takes new tasks
// the same way unless told otherwise.
function column(head: JSX.Element, cards: Task[], ctx: Ctx, patch: PatchFor | null, cardOptions?: CardOptions, add: (() => Patch) | null = patch && (() => patch({} as Task)), { fold, ordered, key }: ColumnOptions = {}) {
  const addable = Boolean(ctx.onAdd && add);
  const name = typeof head === "string" ? <span>{head}</span> : head;
  const page = `column:${key ?? (typeof head === "string" ? head : "")}`;
  const shown = ctx.rowsShown(page, COLUMN_PAGE);
  return (
    <section class={fold && !fold.open ? "vcol folded" : "vcol"} {...(patch ? dropZone(ctx, patch, ordered ? cards : undefined) : {})}>
      <h2>
        {fold
          ? <button type="button" class="vfold" aria-expanded={fold.open} onClick={() => fold.set(!fold.open)}>{fold.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{name}</button>
          : name}
        <span class="count">{cards.length}</span>{addButton(ctx, add)}
      </h2>
      <Show when={!fold || fold.open}>
        <div class={addable ? "vcards addable" : "vcards"} onClick={addable ? addOnEmptySpace(ctx, add!) : undefined}>
          <For each={cards.slice(0, shown)} fallback={<div class="vnone" />}>{(t) => card(t, ctx, cardOptions)}</For>
          <Show when={cards.length > shown}>
            <MoreRows count={Math.min(COLUMN_PAGE, cards.length - shown)} onMore={() => ctx.showMoreRows(page, COLUMN_PAGE)} />
          </Show>
        </div>
      </Show>
    </section>
  );
}

// The button under a group's rendered rows. It also loads the next page by
// itself once it scrolls within a screen of view.
function MoreRows(props: { count: number; onMore: () => void }) {
  let el!: HTMLButtonElement;
  onMount(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) props.onMore(); }, { rootMargin: "100% 0px" });
    watch.observe(el);
    onCleanup(() => watch.disconnect());
  });
  return <Button ref={el} variant="link" size="sm" class="vmore h-auto p-0" onClick={() => props.onMore()}>Show {props.count} more</Button>;
}

// An `ordered` group takes drops of its own cards, to reorder them.
function group(name: string, cards: Task[], ctx: Ctx, add: (() => Patch) | null, ordered = false, cardOptions?: CardOptions, empty = "") {
  const addable = Boolean(ctx.onAdd && add);
  return (
    <section class={addable ? "vgroup addable" : "vgroup"} onClick={addable ? addOnEmptySpace(ctx, add!) : undefined} {...(ordered ? dropZone(ctx, null, cards) : {})}>
      <h2>{name}<span class="count">{cards.length}</span>{addButton(ctx, add)}</h2>
      <For each={cards.slice(0, ctx.rowsShown(name))} fallback={<div class="vnone">{empty || undefined}</div>}>{(t) => card(t, ctx, cardOptions)}</For>
      <Show when={cards.length > ctx.rowsShown(name)}>
        <MoreRows count={Math.min(ROW_PAGE, cards.length - ctx.rowsShown(name))} onMore={() => ctx.showMoreRows(name)} />
      </Show>
    </section>
  );
}

function addButton(ctx: Ctx, add: (() => Patch) | null) {
  if (!ctx.onAdd || !add) return null;
  return <IconButton size="sm" class="vadd" label="Add task" onClick={() => ctx.onAdd!(add())}><Plus size={14} /></IconButton>;
}

// Clicking the empty part of a column, not a card, also adds a task there.
function addOnEmptySpace(ctx: Ctx, add: () => Patch) {
  return (e: MouseEvent) => {
    const target = e.target as Element;
    if (target === e.currentTarget || target.classList.contains("vnone")) ctx.onAdd!(add());
  };
}

function nav(ctx: Ctx, unit: string, label: string, back: string, forward: string) {
  const go = (to: string) => ctx.onNavigate?.(to);
  return (
    <div class="vnav">
      <Stepper unit={unit} onStep={(d) => go(d < 0 ? back : forward)}>
        <Button size="sm" variant="outline" onClick={() => go(ctx.today)}>Today</Button>
      </Stepper>
      <span class="range">{label}</span>
    </div>
  );
}

// A row is drawn again only when something it shows has changed; any task
// change draws the whole view again, which with hundreds of rows took
// hundreds of milliseconds a tick.
function card(task: Task, ctx: Ctx, options: CardOptions = {}): JSX.Element {
  const cache = ctx.rows;
  if (!cache) return drawCard(task, ctx, options);
  const project = ctx.projects.find((p) => p.id === task.project_id);
  const deps = [task, !!ctx.settling?.has(task.id), ctx.today, ctx.tz, ctx.timeFormat, project, (task.tags ?? []).map((t) => ctx.tagColors[t] ?? "").join(" "), journalLabel(task, ctx), ctx.onOpen, ctx.onToggle, ctx.onMove, ctx.onReorder, ctx.onSource, ctx.cardExtra, ctx.cardNotice];
  const key = `${task.id} ${options.showDay ?? true} ${options.compact ?? false} ${options.groupDay ?? ""}`;
  const kept = cache.rows.get(key);
  // A task shown twice in one view gets a second row of its own.
  if (kept?.pass === cache.pass) return drawCard(task, ctx, options);
  if (kept && kept.deps.every((d, i) => d === deps[i])) {
    kept.pass = cache.pass;
    return kept.node;
  }
  kept?.dispose();
  return createRoot((dispose) => {
    const node = drawCard(task, ctx, options);
    cache.rows.set(key, { deps, node, dispose, pass: cache.pass });
    return node;
  });
}

function drawCard(task: Task, ctx: Ctx, { showDay = true, compact = false, groupDay }: CardOptions = {}) {
  const settling = !!ctx.settling?.has(task.id);
  const done = isDone(task) || settling;
  const project = ctx.projects.find((p) => p.id === task.project_id);
  const parts = taskMeta(task, { today: ctx.today, tz: ctx.tz, timeFormat: ctx.timeFormat, project: compact ? undefined : project, planned: showDay, due: showDay, groupDay });
  const meta: JSX.Element[] = [];
  for (const part of compact ? parts.filter((p) => p.kind !== "tag") : parts) {
    switch (part.kind) {
      case "planned": meta.push(<span class={part.late ? "vday late" : "vday"}>{part.text}</span>); break;
      case "due": meta.push(<span class={part.late ? "vday due late" : "vday due"}>{part.text}</span>); break;
      case "minutes": meta.push(<span>{part.text}</span>); break;
      case "subtasks": meta.push(<span title="Subtasks done">{part.text}</span>); break;
      case "project": meta.push(<span class={`chip proj ${part.project.color ? `c-${part.project.color}` : ""}`.trim()} data-project={part.project.id} data-ref={`project:${part.project.id}`} title={part.project.name}>{part.project.name}</span>); break;
      case "tag": meta.push(<span class={tagChipClass(ctx.tagColors[part.tag])} data-tag={part.tag}>{part.tag}</span>); break;
    }
  }
  const source = !compact && ctx.onSource ? journalLabel(task, ctx) : null;
  if (source) meta.push(<button type="button" class="chip src" title="Open the journal entry" onClick={(e) => { e.stopPropagation(); ctx.onSource!(task); }}>{source}</button>);
  // Only the server's kind marks a workflow: any token may be named "Workflow: …".
  if (task.created_by && !compact) {
    const workflow = task.created_by_kind === "workflow";
    meta.push(<span class={workflow ? "chip agent workflow" : "chip agent"} title={`Made by ${workflow ? "a workflow, " : ""}${task.created_by}`}>{task.created_by}</span>);
  }
  const priority = task.priority || 0;
  const movable = Boolean(ctx.onMove || ctx.onReorder);

  return (
    <div
      class={["vcard", done ? "done" : "", compact ? "compact" : ""].join(" ").trim()}
      draggable={movable ? true : undefined}
      tabIndex={-1}
      data-id={task.id}
      data-row=""
      data-task-id={task.id}
      data-settling={settling ? "" : undefined}
      data-ref={`task:${task.id}`}
      onClick={() => ctx.onOpen?.(task)}
      onDragStart={movable ? (e) => {
        dragged = task;
        e.currentTarget.classList.add("dragging");
        e.dataTransfer!.effectAllowed = "move";
        e.dataTransfer!.setData("text/plain", task.id);
        // Lets the app's panes take the card as a task widget.
        e.dataTransfer!.setData("application/x-aquamarine-task", task.id);
      } : undefined}
      onDragEnd={movable ? (e) => { dragged = null; e.currentTarget.classList.remove("dragging"); } : undefined}
    >
      <CheckButton done={done} label={task.title} onCheck={(e) => { e.stopPropagation(); ctx.onToggle?.(task, e.detail > 0); }} />
      <div class="vbody">
        <button type="button" class="vtitle open-task">
          {task.title}
          <Show when={priority >= 2}><span class={priority === 3 ? "prio p3" : "prio"}>{"!".repeat(priority - 1)}</span></Show>
        </button>
        <Show when={meta.length}><div class="vmeta">{meta}</div></Show>
        <Show when={!compact && ctx.cardExtra}><div class="vextra" onClick={(e) => e.stopPropagation()}>{ctx.cardExtra!(task)}</div></Show>
        {ctx.cardNotice?.(task)}
      </div>
    </div>
  );
}

let dragged: Task | null = null;

// `patchFor` moves a task dropped from elsewhere. With `order`, the cards
// the zone shows in position order, a drop between two cards also puts the
// task there.
function dropZone(ctx: Ctx, patchFor: PatchFor | null, order?: Task[]) {
  const moves = Boolean(patchFor && ctx.onMove);
  const reorders = Boolean(order && ctx.onReorder);
  if (!moves && !reorders) return {};
  const here = (task: Task) => !!order?.some((t) => t.id === task.id);
  const accepts = (task: Task | null): task is Task => !!task && (moves || here(task));
  return {
    onDragOver: (e: DragEvent) => {
      if (!accepts(dragged)) return;
      e.preventDefault();
      (e.currentTarget as Element).classList.add("over");
    },
    onDragLeave: (e: DragEvent) => {
      const node = e.currentTarget as Element;
      if (!node.contains(e.relatedTarget as Node | null)) node.classList.remove("over");
    },
    onDrop: (e: DragEvent) => {
      const task = dragged;
      if (!accepts(task)) return;
      e.preventDefault();
      (e.currentTarget as Element).classList.remove("over");
      dragged = null;
      if (!here(task) && moves) {
        const patch = patchFor!(task);
        if (patch) ctx.onMove!(task, patch);
      }
      if (!reorders) return;
      const ids = placed(e, order!, task);
      if (ids.join() !== order!.map((t) => t.id).join()) ctx.onReorder!(task, ids);
    }
  };
}

// The zone's ids with `task` put before the first card whose middle is
// below the pointer, or last.
function placed(e: DragEvent, order: Task[], task: Task) {
  const ids = order.map((t) => t.id).filter((id) => id !== task.id);
  const cards = [...(e.currentTarget as Element).querySelectorAll<HTMLElement>(".vcard")].filter((c) => c.dataset.id !== task.id);
  const next = cards.find((c) => { const b = c.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
  const at = next ? ids.indexOf(next.dataset.id!) : -1;
  ids.splice(at < 0 ? ids.length : at, 0, task.id);
  return ids;
}

// Buckets and patches -----------------------------------------------------

// The day a task sits on in every view, as the calendar places it: the day
// it is scheduled for, else the day it is due.
export function taskDay(task: Task, tz?: string): string | null {
  if (task.scheduled_at) {
    const d = new Date(task.scheduled_at);
    if (!Number.isNaN(d.getTime())) return dayOf(d, tz);
  }
  return task.due_on || null;
}

export function isUrgent(task: Task, today: string, tz?: string) {
  const day = taskDay(task, tz);
  return day != null && day <= addDays(today, 2);
}

export function isImportant(task: Task) {
  return (task.priority || 0) >= 2;
}

// 0 today or overdue, 1 this week, 2 this month, 3 this year (next year in
// December, when this month holds the rest of the year), 4 later or no date.
export function skylineBucket(task: Task, today: string, weekStart = "monday", tz?: string) {
  const day = taskDay(task, tz);
  if (day == null) return 4;
  if (day <= today) return 0;
  if (day <= endOfWeek(today, weekStart)) return 1;
  if (day.slice(0, 7) === today.slice(0, 7)) return 2;
  const year = Number(today.slice(0, 4)) + (today.slice(5, 7) === "12" ? 1 : 0);
  if (day.slice(0, 4) === String(year)) return 3;
  return 4;
}

// 0 XS (15 min or less), 1 S, 2 M, 3 L, 4 XL, 5 unsized.
export function workloadBucket(task: Task) {
  const m = task.duration_minutes;
  if (!m) return 5;
  return WORKLOAD.findIndex(([, max]) => m <= max);
}

// Moves a task to a day, keeping its clock time when it is scheduled. A
// scheduled task keeps its due date: planning it for another day is not a
// new deadline.
export function moveToDay(task: Task, day: string, tz?: string): Patch {
  if (task.scheduled_at) {
    const at = new Date(task.scheduled_at);
    const { hour, minute } = wallClock(at, tz);
    return { scheduled_at: instant(day, hour, minute, tz).toISOString() };
  }
  return { due_on: day };
}

function matrixPatch(task: Task, important: boolean, urgent: boolean, ctx: Ctx): Patch {
  const patch: Patch = { priority: important ? Math.max(task.priority || 0, 2) : Math.min(task.priority || 0, 1) };
  const urgentNow = isUrgent(task, ctx.today, ctx.tz);
  if (urgent && !urgentNow) Object.assign(patch, moveToDay(task, ctx.today, ctx.tz));
  if (!urgent && urgentNow) Object.assign(patch, moveToDay(task, addDays(ctx.today, 7), ctx.tz));
  return patch;
}

export type MoveStep = ["complete"] | ["reopen"] | ["update", Patch];

// The API calls a move needs: the Done column completes, leaving it reopens.
export function planMove(task: Task, patch: Patch): MoveStep[] {
  if (patch.board_column === 3 && !isDone(task)) return [["complete"]];
  if (isDone(task) && patch.board_column != null && patch.board_column < 3) return [["reopen"], ["update", patch]];
  return [["update", patch]];
}

// Dates and text ----------------------------------------------------------

export function ymd(d: Date) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function parseYmd(s: string) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function nextMonth(s: string) {
  const d = parseYmd(s);
  return ymd(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}

export function addDays(s: string, n: number) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

export function endOfWeek(today: string, weekStart: string) {
  const dow = parseYmd(today).getDay();
  const last = weekStart === "sunday" ? 6 : 0;
  return addDays(today, (last - dow + 7) % 7);
}

// "Journal · 27 Nov" for a task made from an entry in a daily note.
function journalLabel(task: Task, ctx: Ctx) {
  if (!task.page_id || !task.source_anchor) return null;
  const title = ctx.pageTitle?.(task.page_id);
  return /^\d{4}-\d{2}-\d{2}$/.test(title ?? "") ? `Journal · ${dayLabel(title!, ctx.today)}` : "Journal";
}


function two(n: number) {
  return String(n).padStart(2, "0");
}

const isDone = (t: Task) => t.status === "done";
const notDone = (t: Task) => t.status !== "done";

// The views with a place for finished tasks: the list's Done group, the
// board's Done column and the stream's Completed column.
export const SHOWS_DONE: ViewId[] = ["list", "kanban", "stream"];

export function recentlyDone(tasks: Task[], limit: number) {
  return tasks.filter(isDone).sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || "")).slice(0, limit);
}

function byPosition(tasks: Task[]) {
  return [...tasks].sort((a, b) => (a.position || 0) - (b.position || 0) || (a.created_at || "").localeCompare(b.created_at || ""));
}

function sortByDay(tasks: Task[], tz?: string) {
  return [...tasks].sort((a, b) => {
    const da = taskDay(a, tz) || "9999";
    const db = taskDay(b, tz) || "9999";
    return da.localeCompare(db) || (a.scheduled_at || "").localeCompare(b.scheduled_at || "") || (a.position || 0) - (b.position || 0);
  });
}
