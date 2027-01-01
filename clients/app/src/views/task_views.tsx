import { Index, Show, batch, createEffect, createMemo, createRenderEffect, createRoot, createSignal, on, onCleanup, onMount, untrack, type Accessor, type JSX } from "solid-js";
import type { Store } from "../store";
import type { Task, Project } from "../types";
import { addDays } from "../calendar";
import { dayLabel, fmtFullDate, fmtMinutes as minutes, fmtSpan, isoDate, localDay, MONTHS_LONG } from "../format";
import { openBlockers, taskMeta } from "./task_meta";
import { columnOf, isClosed, isWontDo } from "../task_status";
import { moveToDay, SETTLE_MS, tagChipClass, taskDay } from "./task_day";
import { ProjectName, RowEnd, TaskMetaLine, type MetaItem } from "./task_meta_line";
import { SourceLine } from "~/ui/source-line";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Stepper } from "~/ui/stepper";
import { CheckButton } from "~/ui/check-button";
import type { ViewOption } from "~/ui/view-picker";
import { Calendar, CalendarRange, ChartColumnBig, ChevronDown, ChevronRight, Columns3, Gauge, Grid2x2, List, Plus, Table2, Waves } from "lucide-solid";
import { dayOf, validTimezone } from "../zone";
import { draggable, dropTarget, markAt, rowMoves, type Payload } from "../dnd";
import "../styles/later/views_screen.css";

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

// The views made of boxes that each say what a task in it is.
export const BOX_VIEWS: string[] = ["matrix", "kanban", "grid", "planner", "skyline", "stream", "workload"] satisfies ViewId[];

export type Patch = Partial<Task>;

export interface ViewOptions {
  // For what a task was made from (ui/source-line.tsx).
  store?: Store;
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
  // The agent that has the task, named with its details; the board says more
  // of it in `cardExtra`.
  agentOf?: (task: Task) => string | undefined;
  // The task whose thread is open beside the view.
  opened?: string | undefined;
  // A note's title, for the journal link on tasks made from a journal entry.
  pageTitle?: (id: string) => string | undefined;
  onSource?: (task: Task) => void;
  // Filters are narrowing the tasks, so an empty List says so instead of
  // offering a place to add one.
  filtered?: boolean;
  // The project the view is filtered to, which its rows leave out.
  project?: string | undefined;
  // The List as its rows only, in the order of `tasks`, done ones too.
  plain?: boolean;
  // No room for cards in the Calendar's days: they get dots, and the picked
  // day's tasks are listed under the month.
  smallMonth?: boolean;
  // Tasks the AI proposes, each drawn by `drawProposed` in the box where the
  // view would put it. For the views in BOX_VIEWS only.
  proposed?: Task[];
  drawProposed?: (id: string) => JSX.Element;
  // The view's element, such as for a selection (views/selection.tsx).
  ref?: (el: HTMLElement) => void;
}

interface Ctx {
  store: Store | undefined;
  view: ViewId;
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
  agentOf?: ((task: Task) => string | undefined) | undefined;
  opened: string | undefined;
  pageTitle?: ((id: string) => string | undefined) | undefined;
  onSource?: ((task: Task) => void) | undefined;
  filtered: boolean;
  plain: boolean;
  smallMonth: boolean;
  project: string | undefined;
  // One of the view's tasks, by id.
  task: (id: string) => Task | undefined;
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
  // The list groups after Today show GROUP_CAP rows until opened.
  groupOpen: (group: string) => boolean;
  openGroup: (group: string) => void;
  // The ids of the tasks the AI proposes, which are no tasks yet: they are
  // not counted, dragged or put in order.
  proposed: ReadonlySet<string>;
  drawProposed?: ((id: string) => JSX.Element) | undefined;
  // Tasks just ticked, drawn done where they were.
  settling?: Map<string, Task>;
  rows?: RowCache;
}

// The rows a view drew, by task and card options, with what each showed,
// and the groups, columns and other parts around them (see `keep`).
// `pass` counts the view's renders; a row or part not used in the latest is dropped.
interface RowCache {
  pass: number;
  rows: Map<string, { deps: unknown[]; node: JSX.Element; set: (input: CardInput) => void; dispose: () => void; pass: number }>;
  parts: Map<string, { node: JSX.Element; set: (input: unknown) => void; dispose: () => void; pass: number }>;
}

const DONE_PAGE = 20;
const ROW_PAGE = 200;
const GROUP_CAP = 5;
// Board columns scroll on their own, so they render less at a time.
const COLUMN_PAGE = 50;

export const COLUMNS = ["Backlog", "Next", "Doing", "Done"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WORKLOAD: [string, number][] = [["XS", 15], ["S", 30], ["M", 60], ["L", 120], ["XL", Infinity]];

export function TaskView(props: { view: string; tasks: Task[] } & ViewOptions) {
  const [doneOpen, setDoneOpen] = createSignal(false);
  const [doneShown, setDoneShown] = createSignal(DONE_PAGE);
  const [rowsShown, setRowsShown] = createSignal<Record<string, number>>({});
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  const ctx = (): Ctx => {
    const tz = validTimezone(props.timezone);
    const today = props.today || dayOf(new Date(), tz);
    return {
      store: props.store,
      view: id(),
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
      agentOf: props.agentOf,
      opened: props.opened,
      pageTitle: props.pageTitle,
      onSource: props.onSource,
      proposed: new Set(proposed().map((t) => t.id)),
      drawProposed: props.drawProposed,
      filtered: !!props.filtered,
      plain: !!props.plain,
      smallMonth: smallMonth(),
      project: props.project || undefined,
      task: (task) => props.tasks.find((t) => t.id === task),
      doneOpen: doneOpen(),
      setDoneOpen,
      doneShown: doneShown(),
      showOlderDone: () => setDoneShown((n) => n + DONE_PAGE),
      rowsShown: (name, page = ROW_PAGE) => rowsShown()[name] ?? page,
      showMoreRows: (name, page = ROW_PAGE) => setRowsShown((all) => ({ ...all, [name]: (all[name] ?? page) + page })),
      groupOpen: (name) => opened().has(name),
      openGroup: (name) => setOpened((all) => new Set(all).add(name))
    };
  };
  const id = () => (isViewId(props.view) ? props.view : "list");
  const smallMonth = () => id() === "calendar" && !!props.smallMonth;
  const proposed = () => (BOX_VIEWS.includes(id()) ? props.proposed ?? [] : []);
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
      // A blocked task is not completed by the tick (finishTask asks first).
      if (byPointer && !isDone(task) && !openBlockers(task, ctx().task).length) {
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
  const rows: RowCache = { pass: 0, rows: new Map(), parts: new Map() };
  onCleanup(() => { for (const row of [...rows.rows.values(), ...rows.parts.values()]) row.dispose(); });
  const draw = () => {
    const had = document.activeElement;
    rows.pass++;
    const out = RENDER[id()]([...roots(), ...proposed()], { ...ctx(), onToggle: props.onToggle && toggle, settling: settling(), rows });
    for (const [key, part] of rows.parts) if (part.pass !== rows.pass) { part.dispose(); rows.parts.delete(key); }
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
  // The small month's tasks are List rows, so it takes their styles too.
  return <div ref={(el) => props.ref?.(el)} class={`view view-${id()}${smallMonth() ? " view-list" : ""}`} onPointerLeave={settle}>{draw()}</div>;
}

// Views -------------------------------------------------------------------

const RENDER: Record<ViewId, (tasks: Task[], ctx: Ctx) => JSX.Element> = { list, kanban, grid, planner, skyline, stream, workload, matrix, calendar };

function list(tasks: Task[], ctx: Ctx) {
  if (ctx.plain) return keep(ctx, "rows", tasks.map((t) => card(t, ctx)), (nodes) => <div class="vlist"><div class="vgroup" role="list"><Rows nodes={nodes()} /></div></div>);
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const tomorrow = addDays(ctx.today, 1);
  const after = addDays(ctx.today, 2);
  // On the week's last two days nothing is left of it after tomorrow, so
  // the group after Tomorrow is next week.
  const weekEnd = endOfWeek(ctx.today, ctx.weekStart);
  const nextWeek = after > weekEnd;
  const restEnd = nextWeek ? addDays(weekEnd, 7) : weekEnd;
  // [name, holds the day, a new task's fields, shows GROUP_CAP rows until opened]
  const groups: [string, (d: string | null) => boolean, (() => Patch) | null, boolean][] = [
    ["Overdue", (d) => d != null && d < ctx.today, null, false],
    ["Today", (d) => d === ctx.today, () => ({ due_on: ctx.today }), false],
    ["Tomorrow", (d) => d === tomorrow, () => ({ due_on: tomorrow }), true],
    [nextWeek ? "Next week" : "Rest of this week", (d) => d != null && d <= restEnd, () => ({ due_on: after }), true],
    ["Later", (d) => d != null, () => ({ due_on: addDays(restEnd, 1) }), true],
    ["No date", () => true, () => ({}), true]
  ];
  const sections: JSX.Element[] = [];
  let rest = open;
  for (const [name, test, add, cap] of groups) {
    const hit: Task[] = [];
    const left: Task[] = [];
    for (const t of rest) (test(taskDay(t, ctx.tz)) ? hit : left).push(t);
    rest = left;
    // Under "Today" and "Tomorrow" the cards leave the day out and keep the time.
    const groupDay = name === "Today" ? ctx.today : name === "Tomorrow" ? tomorrow : undefined;
    if (hit.length) sections.push(group(name, hit, ctx, add, (ts) => sortByDay(ts, ctx.tz), groupDay ? { groupDay } : undefined, "", cap));
  }
  // With nothing open there is still one place to add a task.
  if (!sections.length && !ctx.filtered) sections.push(group("No date", [], ctx, groups[5][2], undefined, undefined, "Nothing open"));
  const done = recentlyDone(tasks, Infinity);
  if (done.length) sections.push(group("Done", done.slice(0, ctx.doneShown), ctx, null));
  if (done.length > ctx.doneShown) {
    sections.push(keep(ctx, "older", ctx, (c) => <Button variant="link" size="sm" class="vmore h-auto p-0" onClick={() => c().showOlderDone()}>Show older</Button>));
  }
  return keep(ctx, "list", sections, (s) => <div class="vlist">{s()}</div>);
}

function kanban(tasks: Task[], ctx: Ctx) {
  // Backlog is ordered by day, so what is due soon comes first; dragging
  // still orders the cards of one day, and those with none.
  return board(ctx, COLUMNS.map((name, n) => {
    const here = tasks.filter((t) => columnOf(t) === n);
    const order = n === 0 ? (ts: Task[]) => sortByDay(ts, ctx.tz) : byPosition;
    const fold = n === 3 ? { open: ctx.doneOpen, set: ctx.setDoneOpen } : undefined;
    return column(name, order(here), ctx, () => ({ board_column: n }), undefined, undefined, { fold, order });
  }));
}

// Columns share the width equally; the count is a CSS variable so the
// stylesheet can give each the same fraction and switch to a scrolling
// strip on narrow screens.
function board(ctx: Ctx, columns: JSX.Element[], className = "") {
  return keep(ctx, "board", columns, (c) => <div class={`vboard ${className}`.trim()} style={{ "--cols": String(c().length) }}>{c()}</div>);
}

function grid(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const groups: [string, Task[], () => Patch, string][] = ctx.projects.map((p) => [p.name, open.filter((t) => t.project_id === p.id), () => ({ project_id: p.id }), `project:${p.id}`]);
  groups.push(["No project", open.filter((t) => !ctx.projects.some((p) => p.id === t.project_id)), () => ({ project_id: null }), "No project"]);
  const columns = groups.map(([name, cards, patch, key]) => column(name, cards, ctx, patch, undefined, undefined, { key }));
  return keep(ctx, "grid", columns, (c) => <div class="vgrid">{c()}</div>);
}

function planner(tasks: Task[], ctx: Ctx) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(ctx.anchor, i));
  const range = fmtSpan(localDay(days[0]), localDay(days[6]), ctx.today);
  // Open tasks from before today and before the week shown would be in no
  // column. Their column takes no drops, so a task keeps its day.
  const before = days[0] < ctx.today ? days[0] : ctx.today;
  const overdue = sortByDay(tasks.filter((t) => { const d = taskDay(t, ctx.tz); return notDone(t) && d != null && d < before; }), ctx.tz);
  const late = overdue.length ? [column(<span class="late">Overdue</span>, overdue, ctx, null, {}, null, { key: "overdue" })] : [];
  // A task goes unshown when no day of the week takes it, but one that the AI
  // proposes waits to be decided.
  const elsewhere = sortByDay(tasks.filter((t) => ctx.proposed.has(t.id) && !overdue.includes(t) && !days.includes(taskDay(t, ctx.tz) ?? "")), ctx.tz);
  const other = elsewhere.length ? [column("Other or no date", elsewhere, ctx, null, {}, null)] : [];
  // Plain nodes, not a fragment: the view keeps both from one draw to the next.
  return [
    nav(ctx, "week", range, addDays(ctx.anchor, -7), addDays(ctx.anchor, 7)),
    board(ctx, [...late, ...other, ...days.map((day) => {
      const cards = sortByDay(tasks.filter((t) => taskDay(t, ctx.tz) === day), ctx.tz);
      const head = <span class={day === ctx.today ? "today" : ""}>{DAYS[localDay(day).getDay()]} <b>{localDay(day).getDate()}</b></span>;
      return column(head, cards, ctx, (t) => moveToDay(t, day, ctx.tz), { groupDay: day }, undefined, { key: day });
    })], "days")
  ];
}

function skyline(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  // In December "This month" holds the rest of the year, so the fourth
  // column holds next year instead.
  const december = localDay(ctx.today).getMonth() === 11;
  const names = ["Today", "This week", "This month", december ? "Next year" : "This year", "Someday"];
  // Where a task made in each column starts: today, tomorrow, after this
  // week, next month (or 1 January in December), and no date.
  const days = [ctx.today, addDays(ctx.today, 1), addDays(endOfWeek(ctx.today, ctx.weekStart), 1), nextMonth(ctx.today), null];
  // Today's cards leave today out, so only late ones show a date.
  return board(ctx, names.map((name, i) =>
    column(name, open.filter((t) => skylineBucket(t, ctx.today, ctx.weekStart, ctx.tz) === i), ctx, null, i === 0 ? { groupDay: ctx.today } : {}, () => (days[i] ? { due_on: days[i] } : {}))));
}

function stream(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const missed = open.filter((t) => { const d = taskDay(t, ctx.tz); return d != null && d < ctx.today; });
  // Undated tasks come last, after the dated ones.
  const upcoming = open.filter((t) => { const d = taskDay(t, ctx.tz); return d == null || d >= ctx.today; });
  return board(ctx, [
    column("Missed", missed, ctx, null),
    column("Upcoming", upcoming, ctx, null, {}, () => ({ due_on: ctx.today })),
    column("Completed", recentlyDone(tasks, 30), ctx, null, { showDay: false })
  ]);
}

function workload(tasks: Task[], ctx: Ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const buckets = [...WORKLOAD.map(([size]) => size), "Unsized"];
  return board(ctx, buckets.map((size, i) => {
    const cards = open.filter((t) => workloadBucket(t) === i);
    const total = cards.filter((t) => !ctx.proposed.has(t.id)).reduce((sum, t) => sum + (t.duration_minutes || 0), 0);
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
  const columns = cells.map(([name, important, urgent]) => {
    const cards = open.filter((t) => isImportant(t) === important && isUrgent(t, ctx.today, ctx.tz) === urgent);
    return column(name, cards, ctx, (t) => matrixPatch(t, important, urgent, ctx));
  });
  return keep(ctx, "matrix", columns, (c) => <div class="vmatrix">{c()}</div>);
}

function calendar(tasks: Task[], ctx: Ctx) {
  const first = ctx.anchor.slice(0, 8) + "01";
  const d = localDay(first);
  // The small month shows the anchor's tasks, so its own month opens on today.
  const month = (by: number) => {
    const to = isoDate(new Date(d.getFullYear(), d.getMonth() + by, 1));
    return ctx.smallMonth && to.slice(0, 7) === ctx.today.slice(0, 7) ? ctx.today : to;
  };
  const head = nav(ctx, "month", `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`, month(-1), month(1));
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
  const heads = Array.from({ length: 7 }, (_, i) => DAYS[(startDow + i) % 7]);
  const classOf = (day: string) => ["vcal-day", day.slice(0, 7) !== first.slice(0, 7) ? "outside" : "", day === ctx.today ? "today" : ""].join(" ").trim();
  if (ctx.smallMonth) return [head, smallMonth(heads, cells.map((day) => ({ day, class: classOf(day), count: byDay.get(day)?.length ?? 0 })), ctx), dayTasks(byDay.get(ctx.anchor) ?? [], ctx)];
  // Kept by position in the grid, so a month change updates the cells.
  const days = cells.map((day, i) => {
    const input = {
      ctx, day,
      class: classOf(day),
      cards: (byDay.get(day) || []).map((t) => card(t, ctx, { showDay: false, compact: true }))
    };
    return keep(ctx, `day:${i}`, input, (c) => (
      <div
        class={c().class}
        onClick={(e) => { const { ctx, day } = c(); if (ctx.onAdd && !(e.target as Element).closest(".vcard")) ctx.onAdd({ due_on: day }); }}
        ref={dropZone(() => ({ ctx: c().ctx, patch: (t) => moveToDay(t, c().day, c().ctx.tz) }))}
      >
        <div class="n">{localDay(c().day).getDate()}</div>
        <Rows nodes={c().cards} />
      </div>
    ));
  });
  return [
    head,
    keep(ctx, "cal", { heads, days }, (c) => (
      <div class="vcal">
        <Index each={c().heads}>{(name) => <div class="vcal-head">{name()}</div>}</Index>
        {c().days}
      </div>
    ))
  ];
}

// The month where a day is too narrow for a title: a dot on each day with
// tasks, and the anchor's tasks listed under it.
function smallMonth(heads: string[], cells: { day: string; class: string; count: number }[], ctx: Ctx) {
  const days = cells.map((cell, i) => keep(ctx, `small-day:${i}`, { ctx, ...cell }, (c) => (
    <button
      type="button"
      class={c().class}
      aria-pressed={c().day === c().ctx.anchor}
      aria-current={c().day === c().ctx.today ? "date" : undefined}
      aria-label={`${fmtFullDate(localDay(c().day))}, ${c().count ? `${c().count} ${c().count === 1 ? "task" : "tasks"}` : "no tasks"}`}
      data-busy={c().count ? "" : undefined}
      onClick={(e) => {
        c().ctx.onNavigate?.(c().day);
        // A day of another month changes places when its month is drawn.
        e.currentTarget.parentElement?.querySelector<HTMLElement>("[aria-pressed='true']")?.focus({ preventScroll: true });
      }}
      ref={dropZone(() => ({ ctx: c().ctx, patch: (t) => moveToDay(t, c().day, c().ctx.tz) }))}
    >
      <span class="n">{localDay(c().day).getDate()}</span>
    </button>
  )));
  return keep(ctx, "small-cal", { heads, days }, (c) => (
    <div class="vcal-small">
      <Index each={c().heads}>{(name) => <div class="vcal-head" aria-hidden="true">{name()}</div>}</Index>
      {c().days}
    </div>
  ));
}

function dayTasks(tasks: Task[], ctx: Ctx) {
  const day = ctx.anchor;
  const section = group(dayLabel(day, ctx.today), tasks, { ...ctx, view: "list" }, () => ({ due_on: day }), (ts) => sortByDay(ts, ctx.tz), { groupDay: day }, "No tasks");
  return keep(ctx, "small-list", section, (s) => <div class="vlist">{s()}</div>);
}

// Pieces ------------------------------------------------------------------

// `groupDay`: the day the card's group stands for, left out of a card on it.
interface CardOptions { showDay?: boolean; compact?: boolean; groupDay?: string }
type PatchFor = (task: Task) => Patch;

// A column that folds: its cards hide while `open` is false, and the count
// and drop target stay.
interface Fold { open: boolean; set: (open: boolean) => void }
// `order`: how the cards are sorted, ending with their positions, so a
// drop between two cards puts the task there.
// `key` names the column's paging, for a head that is not plain text.
interface ColumnOptions { fold?: Fold | undefined; order?: Order; key?: string }
type Order = (tasks: Task[]) => Task[];

// `patch` moves a dropped task into the column; `add` gives the fields a
// task made here starts with. A column that takes drops takes new tasks
// the same way unless told otherwise.
function column(head: JSX.Element, cards: Task[], ctx: Ctx, patch: PatchFor | null, cardOptions?: CardOptions, add: (() => Patch) | null = patch && (() => patch({} as Task)), { fold, order, key }: ColumnOptions = {}) {
  const all = cards;
  cards = all.filter((t) => !ctx.proposed.has(t.id));
  const page = `column:${key ?? (typeof head === "string" ? head : "")}`;
  const shown = ctx.rowsShown(page, COLUMN_PAGE);
  const after = cards[shown];
  const nodes = !fold || fold.open ? all.slice(0, after && all.indexOf(after)).map((t) => (ctx.proposed.has(t.id) ? proposal(t.id, ctx) : card(t, ctx, cardOptions))) : [];
  return keep(ctx, page, { head, cards, nodes, shown, ctx, patch, add, fold, order }, (c) => {
    const addable = () => Boolean(c().ctx.onAdd && c().add);
    const title = () => <Show when={typeof c().head === "string" && (c().head as string)} fallback={c().head}>{(text) => <span>{text()}</span>}</Show>;
    return (
      <section class={c().fold && !c().fold!.open ? "vcol folded" : "vcol"} ref={dropZone(() => c().patch && c())}>
        <h2>
          <Show when={c().fold} fallback={title()}>
            {(fold) => <button type="button" class="vfold" aria-expanded={fold().open} onClick={() => fold().set(!fold().open)}>{fold().open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{title()}</button>}
          </Show>
          <span class="count">{c().cards.length}</span>{addButton(c)}
        </h2>
        <Show when={!c().fold || c().fold!.open}>
          <div class={addable() ? "vcards addable" : "vcards"} onClick={(e) => { if (addable()) addOnEmptySpace(c().ctx, c().add!)(e); }}>
            <Rows nodes={c().nodes} />
            <Show when={!c().nodes.length}><div class="vnone" /></Show>
            <Show when={c().cards.length > c().shown}>
              <MoreRows count={Math.min(COLUMN_PAGE, c().cards.length - c().shown)} shown={c().shown} onMore={() => c().ctx.showMoreRows(page, COLUMN_PAGE)} />
            </Show>
          </div>
        </Show>
      </section>
    );
  });
}

const proposal = (id: string, ctx: Ctx) => keep(ctx, `proposed:${id}`, ctx.drawProposed!, (draw) => <div class="ai-pending-group">{untrack(draw)(id)}</div>);

// The rows of a group, column or day, put in order before a marker on each
// change. Parts update one after another in no set order, so a row another
// part has taken since is left where it is rather than removed.
function Rows(props: { nodes: JSX.Element[] }) {
  const end = document.createTextNode("");
  let placed = untrack(() => props.nodes) as Node[];
  createRenderEffect(on(() => props.nodes as Node[], (next) => {
    const parent = end.parentNode;
    if (!parent) return;
    const keep = new Set(next);
    for (const n of placed) if (!keep.has(n) && n.parentNode === parent) parent.removeChild(n);
    let at: Node = end;
    for (let i = next.length - 1; i >= 0; i--) {
      const n = next[i];
      if (n.parentNode !== parent || n.nextSibling !== at) parent.insertBefore(n, at);
      at = n;
    }
    placed = next;
  }, { defer: true }));
  return [...placed, end];
}

// The button under a group's rendered rows. It also loads the next page by
// itself once it scrolls within a screen of view.
export function MoreRows(props: { count: number; shown: number; onMore: () => void }) {
  let el!: HTMLButtonElement;
  onMount(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) props.onMore(); }, { rootMargin: "100% 0px" });
    // Watched again once a page has loaded, so a button still near the
    // screen loads the next one too.
    const shown = createMemo(() => props.shown);
    createEffect(on(shown, () => { watch.disconnect(); watch.observe(el); }));
    onCleanup(() => watch.disconnect());
  });
  return <Button ref={el} variant="link" size="sm" class="vmore h-auto p-0" onClick={() => props.onMore()}>Show {props.count} more</Button>;
}

// A group with an `order` takes drops of its own cards, to reorder them.
// With `cap` it shows GROUP_CAP rows until "Show N more" opens it; that
// button has no observer, unlike MoreRows, so the group never opens itself.
function group(name: string, cards: Task[], ctx: Ctx, add: (() => Patch) | null, order?: Order, cardOptions?: CardOptions, empty = "", cap = false) {
  const capped = cap && !ctx.groupOpen(name) && cards.length > GROUP_CAP;
  const shown = capped ? GROUP_CAP : ctx.rowsShown(name);
  const nodes = cards.slice(0, shown).map((t) => card(t, ctx, cardOptions));
  return keep(ctx, `group:${name}`, { cards, nodes, shown, capped, ctx, add, order, empty, patch: null }, (g) => {
    let el!: HTMLElement;
    const addable = () => Boolean(g().ctx.onAdd && g().add);
    // Focus goes to the first row the button showed, which takes its place.
    const open = () => {
      g().ctx.openGroup(name);
      queueMicrotask(() => el.querySelectorAll<HTMLElement>(".vcard")[GROUP_CAP]?.focus());
    };
    return (
      <section ref={(s) => { el = s; dropZone(() => g().order && g())(s); }} class={addable() ? "vgroup addable" : "vgroup"} onClick={(e) => { if (addable()) addOnEmptySpace(g().ctx, g().add!)(e); }}>
        <h2>{name}<span class="count">{g().cards.length}</span>{addButton(g)}</h2>
        <Rows nodes={g().nodes} />
        <Show when={!g().nodes.length}><div class="vnone">{g().empty || undefined}</div></Show>
        <Show when={g().capped} fallback={
          <Show when={g().cards.length > g().shown}>
            <MoreRows count={Math.min(ROW_PAGE, g().cards.length - g().shown)} shown={g().shown} onMore={() => g().ctx.showMoreRows(name)} />
          </Show>
        }>
          <Button variant="link" size="sm" class="vmore h-auto p-0" aria-expanded="false" onClick={open}>Show {g().cards.length - GROUP_CAP} more</Button>
        </Show>
      </section>
    );
  });
}

function addButton(part: Accessor<{ ctx: Ctx; add: (() => Patch) | null }>) {
  return (
    <Show when={part().ctx.onAdd && part().add}>
      <IconButton size="sm" class="vadd" label="Add task" onClick={() => part().ctx.onAdd!(part().add!())}><Plus size={16} /></IconButton>
    </Show>
  );
}

// A part of the view, such as a group or a column, drawn once and kept from
// one draw to the next: `input` reaches it through a signal, so its element,
// and focus, scroll and a Show more button inside it, survive a change to
// another task. A key used twice in one draw gets a second part of its own.
function keep<P>(ctx: Ctx, key: string, input: P, build: (input: Accessor<P>) => JSX.Element): JSX.Element {
  const cache = ctx.rows;
  const at = `${ctx.view}:${key}`;
  const kept = cache?.parts.get(at);
  if (!cache || kept?.pass === cache.pass) return build(() => input);
  if (kept) {
    kept.set(input);
    kept.pass = cache.pass;
    return kept.node;
  }
  return createRoot((dispose) => {
    const [get, set] = createSignal(input, { equals: false });
    const node = build(get);
    cache.parts.set(at, { node, set: (next) => set(() => next as P), dispose, pass: cache.pass });
    return node;
  });
}

// Clicking the empty part of a column, not a card, also adds a task there.
function addOnEmptySpace(ctx: Ctx, add: () => Patch) {
  return (e: MouseEvent) => {
    const target = e.target as Element;
    if (target === e.currentTarget || target.classList.contains("vnone")) ctx.onAdd!(add());
  };
}

function nav(ctx: Ctx, unit: string, label: string, back: string, forward: string) {
  return keep(ctx, "nav", { ctx, label, back, forward }, (n) => {
    const go = (to: string) => n().ctx.onNavigate?.(to);
    return (
      <div class="vnav">
        <Stepper unit={unit} onStep={(d) => go(d < 0 ? n().back : n().forward)}>
          <Button size="sm" variant="outline" onClick={() => go(n().ctx.today)}>Today</Button>
        </Stepper>
        <span class="range">{n().label}</span>
      </div>
    );
  });
}

// A row is drawn once per task and card options and kept: what it shows
// reaches it through a signal, set only when something it shows has
// changed. A ticked task keeps its element, and focus, as it moves to Done.
function card(task: Task, ctx: Ctx, options: CardOptions = {}): JSX.Element {
  const cache = ctx.rows;
  const compact = options.compact ?? false;
  if (!cache) return drawCard(() => ({ task, ctx, options }), compact);
  const project = ctx.projects.find((p) => p.id === task.project_id);
  const deps = [task, ctx.view, !!ctx.settling?.has(task.id), options.showDay ?? true, options.groupDay, ctx.today, ctx.tz, ctx.timeFormat, project, (task.tags ?? []).map((t) => ctx.tagColors[t] ?? "").join(" "), journalLabel(task, ctx), ctx.project, ctx.opened === task.id, ctx.onOpen, ctx.onToggle, ctx.onMove, ctx.onReorder, ctx.onSource, ctx.cardExtra, ctx.cardNotice, ctx.agentOf];
  const key = `${task.id} ${compact}`;
  const kept = cache.rows.get(key);
  // A task shown twice in one view gets a second row of its own.
  if (kept?.pass === cache.pass) return drawCard(() => ({ task, ctx, options }), compact);
  if (kept) {
    if (kept.deps.some((d, i) => d !== deps[i])) {
      kept.deps = deps;
      kept.set({ task, ctx, options });
    }
    kept.pass = cache.pass;
    return kept.node;
  }
  return createRoot((dispose) => {
    const [row, set] = createSignal<CardInput>({ task, ctx, options }, { equals: false });
    const node = drawCard(row, compact);
    cache.rows.set(key, { deps, node, set, dispose, pass: cache.pass });
    return node;
  });
}

interface CardInput { task: Task; ctx: Ctx; options: CardOptions }

function drawCard(row: Accessor<CardInput>, compact: boolean) {
  const task = () => row().task;
  const ctx = () => row().ctx;
  const settling = () => !!ctx().settling?.has(task().id);
  const done = () => isDone(task()) || settling();
  const priority = () => task().priority || 0;
  const where = () => ({ showDay: row().options.showDay ?? true, compact, groupDay: row().options.groupDay });
  // List rows put their details on a quiet second line; other views keep tag chips.
  const line = createMemo(() => (ctx().view === "list" && !compact ? lineOf(task(), ctx(), where()) : null));
  const meta = createMemo(() => (line() ? [] : metaOf(task(), ctx(), where())));
  const id = task().id;

  return (
    <div
      class={["vcard", done() ? "done" : "", compact ? "compact" : ""].join(" ").trim()}
      role={ctx().plain ? "listitem" : undefined}
      tabIndex={-1}
      data-id={id}
      data-row=""
      data-task-id={id}
      data-settling={settling() ? "" : undefined}
      data-ref={`task:${id}`}
      data-opened={ctx().opened === id ? "" : undefined}
      onClick={() => ctx().onOpen?.(task())}
      {...(ctx().onMove || ctx().onReorder ? { "data-lift": "", ...draggable({ type: "task", task_id: id }, () => task().title) } : {})}
    >
      <CheckButton done={done()} wontDo={isWontDo(task())} label={task().title} onCheck={(e) => { e.stopPropagation(); ctx().onToggle?.(task(), e.detail > 0); }} />
      <div class="vbody">
        <button type="button" class="vtitle open-task">
          <span class="vtext">{task().title}</span>
          <Show when={priority() >= 2}><span class={priority() === 3 ? "prio p3" : "prio"}>{"!".repeat(priority() - 1)}</span></Show>
        </button>
        <Show when={!compact}><SourceLine store={ctx().store} source={task().source} open={!line()} /></Show>
        <Show when={line()} fallback={<Show when={meta().length}><div class="vmeta">{meta()}</div></Show>}>
          {(parts) => <TaskMetaLine class="vmeta" parts={parts()} maxTags={1} />}
        </Show>
        <Show when={!compact && ctx().cardExtra}><div class="vextra" onClick={(e) => e.stopPropagation()}>{ctx().cardExtra!(task())}</div></Show>
        {ctx().cardNotice?.(task())}
      </div>
      <Show when={line()}>{(parts) => <RowEnd store={ctx().store} parts={parts()} source={task().source} />}</Show>
    </div>
  );
}

// The line under a card's title: its days, minutes, subtasks, project, tags
// and the journal entry it came from. The project is left out when the view
// is filtered to it. Who made the task shows in the task, not here.
function partsOf(task: Task, ctx: Ctx, { showDay, compact, groupDay }: MetaWhere) {
  const project = ctx.project === task.project_id ? undefined : ctx.projects.find((p) => p.id === task.project_id);
  const blockers = openBlockers(task, ctx.task).map((b) => b.title);
  return taskMeta(task, { today: ctx.today, tz: ctx.tz, timeFormat: ctx.timeFormat, project: compact ? undefined : project, planned: showDay, due: showDay, groupDay, blockers });
}

interface MetaWhere { showDay: boolean; compact: boolean; groupDay: string | undefined }

// A List row's second line: plain text, the project as a dot and name, its
// first tag and the journal entry it came from.
function lineOf(task: Task, ctx: Ctx, where: MetaWhere): MetaItem[] {
  const source = ctx.onSource ? journalLabel(task, ctx) : null;
  const agent = ctx.agentOf?.(task);
  const parts: MetaItem[] = [...(agent ? [{ kind: "text" as const, text: agent }] : []), ...partsOf(task, ctx, where)];
  return source ? [...parts, { kind: "source", text: source, onOpen: () => ctx.onSource!(task) }] : parts;
}

function metaOf(task: Task, ctx: Ctx, where: MetaWhere) {
  const { compact } = where;
  const parts = partsOf(task, ctx, where);
  const meta: JSX.Element[] = [];
  const agent = ctx.view === "kanban" ? undefined : ctx.agentOf?.(task);
  if (agent) meta.push(<span>{agent}</span>);
  for (const part of compact ? parts.filter((p) => p.kind !== "tag") : parts) {
    switch (part.kind) {
      case "planned": meta.push(<span class={part.late ? "vday late" : "vday"}>{part.text}</span>); break;
      case "due": meta.push(<span class={part.late ? "vday due late" : "vday due"}>{part.text}</span>); break;
      case "blocked": meta.push(<span>{part.text}</span>); break;
      case "minutes": meta.push(<span>{part.text}</span>); break;
      case "subtasks": meta.push(<span title="Subtasks done">{part.text}</span>); break;
      case "project": meta.push(<ProjectName project={part.project} />); break;
      case "tag": meta.push(<span class={tagChipClass(ctx.tagColors[part.tag])} data-tag={part.tag}>{part.tag}</span>); break;
    }
  }
  const source = !compact && ctx.onSource ? journalLabel(task, ctx) : null;
  if (source) meta.push(<button type="button" class="chip src" title="Open the journal entry" onClick={(e) => { e.stopPropagation(); ctx.onSource!(task); }}>{source}</button>);
  return meta;
}

// A part of the view that takes dropped cards of the view's tasks. `patch`
// moves a task dropped from elsewhere; with `order`, how its `cards` are
// sorted, a drop between two cards also puts the task there, the list
// opening a gap where it will land, and the cards' menus offer Move up and
// Move down. Read again on every call, as the part is kept between draws.
interface Zone { ctx: Ctx; patch: PatchFor | null; cards?: Task[]; order?: Order | undefined }

function dropZone(zone: () => Zone | null | undefined) {
  return (el: HTMLElement) => {
    const cards = (task: Task) => [...el.querySelectorAll<HTMLElement>(".vcard")].filter((c) => c.dataset.id !== task.id);
    // The dropped task and what the zone does with it, or null to refuse it.
    const take = (p: Payload) => {
      const z = zone();
      const task = z && p.type === "task" && p.task_id ? z.ctx.task(p.task_id) : undefined;
      if (!z || !task) return null;
      const here = !!z.cards?.some((t) => t.id === task.id);
      const movable = !!(z.patch && z.ctx.onMove);
      const reorders = !!(z.order && z.ctx.onReorder);
      return movable || (here && reorders) ? { z, task, moves: movable && !here, reorders } : null;
    };
    // The card the task lands before, by the pointer against each card's
    // middle; past the last card, their count.
    const landing = (task: Task, y: number) => {
      const all = cards(task);
      const i = all.findIndex((c) => { const b = c.getBoundingClientRect(); return y < b.top + b.height / 2; });
      return { all, at: i < 0 ? all.length : i };
    };
    const clear = () => {
      el.classList.remove("drop-into");
      markAt(el.querySelectorAll(".drag-gap"), null, "drag-gap");
    };
    onCleanup(dropTarget(el, {
      accepts: (p) => !!take(p),
      over: (p, e) => {
        const t = take(p)!;
        if (!t.reorders) return el.classList.add("drop-into");
        const { all, at } = landing(t.task, e.clientY);
        if (all.length) markAt(all, at, "drag-gap");
        else el.classList.add("drop-into");
      },
      leave: clear,
      drop: (p, e) => {
        const t = take(p);
        clear();
        if (!t) return;
        const { z, task } = t;
        if (t.moves) {
          const patch = z.patch!(task);
          if (patch) z.ctx.onMove!(task, patch);
        }
        if (!t.reorders) return;
        const { all, at } = landing(task, e.clientY);
        const ids = z.cards!.map((c) => c.id).filter((id) => id !== task.id);
        const next = all[at] ? ids.indexOf(all[at].dataset.id!) : -1;
        ids.splice(next < 0 ? ids.length : next, 0, task.id);
        if (ids.join() !== z.cards!.map((c) => c.id).join()) z.ctx.onReorder!(task, ids);
      }
    }));
    onCleanup(rowMoves(el, (row, by) => {
      const z = zone();
      if (!z?.order || !z.ctx.onReorder) return null;
      const ids = z.cards!.map((c) => c.id);
      const i = ids.indexOf((row as HTMLElement).dataset.id!);
      if (i < 0 || !ids[i + by]) return null;
      [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
      // A swap the zone's sort would undo, such as across two days, is no move.
      const sorted = z.order(ids.map((id, position) => ({ ...z.cards!.find((c) => c.id === id)!, position })));
      if (sorted.some((t, n) => t.id !== ids[n])) return null;
      const task = z.cards![i];
      return () => z.ctx.onReorder!(task, ids);
    }));
  };
}

// Buckets and patches -----------------------------------------------------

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
function workloadBucket(task: Task) {
  const m = task.duration_minutes;
  if (!m) return 5;
  return WORKLOAD.findIndex(([, max]) => m <= max);
}

function matrixPatch(task: Task, important: boolean, urgent: boolean, ctx: Ctx): Patch {
  const patch: Patch = { priority: important ? Math.max(task.priority || 0, 2) : Math.min(task.priority || 0, 1) };
  const urgentNow = isUrgent(task, ctx.today, ctx.tz);
  if (urgent && !urgentNow) Object.assign(patch, moveToDay(task, ctx.today, ctx.tz));
  if (!urgent && urgentNow) Object.assign(patch, moveToDay(task, addDays(ctx.today, 7), ctx.tz));
  return patch;
}

export type MoveStep = ["complete"] | ["skip"] | ["reopen"] | ["update", Patch];

// The API calls a move needs: the Done column completes, leaving it reopens.
export function planMove(task: Task, patch: Patch): MoveStep[] {
  // The undo of a move out of Done says how the task was closed.
  const { status, ...fields } = patch;
  if (patch.board_column === 3 && !isDone(task)) return status === "wont_do" ? [["skip"]] : [["complete"]];
  if (isDone(task) && patch.board_column != null && patch.board_column < 3) return [["reopen"], ["update", fields]];
  return [["update", fields]];
}

export async function applyMove(store: Store, task: Task, patch: Patch) {
  for (const step of planMove(task, patch)) {
    if (step[0] === "complete") await store.completeTask(task.id);
    else if (step[0] === "skip") await store.wontDoTask(task.id);
    else if (step[0] === "reopen") await store.reopenTask(task.id);
    else await store.updateTask(task.id, step[1]);
  }
}

// Dates and text ----------------------------------------------------------

function nextMonth(s: string) {
  const d = localDay(s);
  return isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}

export function endOfWeek(today: string, weekStart: string) {
  const dow = localDay(today).getDay();
  const last = weekStart === "sunday" ? 6 : 0;
  return addDays(today, (last - dow + 7) % 7);
}

// "From journal Thu 17" for a task made from an entry in a daily note.
function journalLabel(task: Task, ctx: Ctx) {
  if (!task.page_id || !task.source_anchor) return null;
  const title = ctx.pageTitle?.(task.page_id);
  return /^\d{4}-\d{2}-\d{2}$/.test(title ?? "") ? `From journal ${dayLabel(title!, ctx.today)}` : "From journal";
}


// Won't-do tasks go where done ones do, marked by their check button.
const isDone = isClosed;
const notDone = (t: Task) => !isClosed(t);

// The views with a place for finished tasks: the list's Done group, the
// board's Done column and the stream's Completed column.
export const SHOWS_DONE: ViewId[] = ["list", "kanban", "stream"];

export function recentlyDone(tasks: Task[], limit: number) {
  // A won't-do task has no completed_at; it was closed when last updated.
  const closedAt = (t: Task) => t.completed_at || t.updated_at || "";
  return tasks.filter(isDone).sort((a, b) => closedAt(b).localeCompare(closedAt(a))).slice(0, limit);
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
