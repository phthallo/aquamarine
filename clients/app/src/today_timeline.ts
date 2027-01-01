// Today as one timeline: what was done, the task to do now, events and
// scheduled tasks, and the free time between them. Each stretch of free time
// has every task without a time that fits it, so one task can be in several.

import { createSignal } from "solid-js";
import type { CalendarEvent, Task } from "./types";
import { plan_free_gaps } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded, wasmReady } from "./wasm";
import { addDays } from "./calendar";
import { localDay } from "./format";
import { isClosed, isWontDo } from "./task_status";

const MINUTE = 60_000;
// Shorter free time isn't worth showing or filling.
const MIN_GAP = 15;
// A task with no deadline untouched this long is asked about once.
const STALE_DAYS = 28;

export type Row =
  | { kind: "done"; at: number; task: Task }
  | { kind: "now"; at: number; task: Task; minutes: number }
  | { kind: "task"; at: number; task: Task; minutes: number }
  | { kind: "event"; at: number; event: CalendarEvent }
  | Gap;

// A stretch of free time. `begun`: it starts now, or after the unscheduled
// task in the Now row, so its start moves with the clock; its end does not.
export interface Gap { kind: "gap"; at: number; until: number; minutes: number; begun: boolean; tasks: Task[] }

export interface TimelineInput {
  now: number;
  // The work window today, as instants; null when today has none.
  workStart: number | null;
  workEnd: number | null;
  // Midnight at the end of today. No block runs past it.
  dayEnd?: number;
  // Midnight at the start of today.
  dayStart?: number;
  events: CalendarEvent[];
  // Top-level tasks with a time today, done or not.
  scheduled: Task[];
  // Top-level tasks finished today without a time today.
  doneToday: Task[];
  // Open top-level tasks with no time, overdue ones left out.
  unscheduled: Task[];
  // Open top-level tasks due or planned on an earlier day, with no time today
  // or later. One that had a time leads before a task with no day, any other
  // only when nothing else can.
  late?: Task[];
  // Tasks the user moved out of the Now row this session; they can still
  // be suggested for free time.
  skipped: ReadonlySet<string>;
  // An unscheduled task the user picked for the Now row.
  picked?: string | null;
  defaultMinutes: number;
}

export interface Timeline {
  rows: Row[];
  // Unscheduled tasks that fit no stretch, most urgent first.
  left: Task[];
}

// A task's length: its own, else the end time set for it, as the calendar
// draws its block, else the default.
export function minutesOf(t: Task, fallback: number) {
  if (t.duration_minutes) return Number(t.duration_minutes);
  const set = t.scheduled_at && typeof t.scheduled_end === "string" ? Math.round((Date.parse(t.scheduled_end) - Date.parse(t.scheduled_at)) / MINUTE) : 0;
  return set > 0 ? set : fallback;
}
const startOf = (t: Task) => Date.parse(t.scheduled_at || "");

// Due soonest first, then higher priority, then the one waiting longest.
export function byUrgency(a: Task, b: Task) {
  const due = (t: Task) => t.due_on || "9999";
  const made = (t: Task) => t.created_at || "9999";
  return due(a).localeCompare(due(b)) || (b.priority || 0) - (a.priority || 0) || made(a).localeCompare(made(b));
}

// The highest priority first, then the one that is late the longest.
function byLateness(a: Task, b: Task) {
  const since = (t: Task) => Math.min(...[t.due_on, t.scheduled_at].map((day) => Date.parse(day || "9999")));
  return (b.priority || 0) - (a.priority || 0) || since(a) - since(b);
}

// Finished with Done on Today. An event moved since starts at another time, and
// so does the next occurrence of one that repeats.
export const eventDone = (e: CalendarEvent) => !!e.done_start && Date.parse(e.done_start) === Date.parse(e.starts_at);

// Time kept for work on tasks. The calendar's own mark for it isn't stored, so
// the title tells.
const isFocusBlock = (row: Row) => row.kind === "event" && /\b(focus|deep work)\b/i.test(row.event.title);

// Minutes until midnight, unrounded so a capped block ends on it. Past
// midnight, today's date is stale until the next refresh, so there is no
// limit yet.
export function minutesLeftToday(now: number, dayEnd: number | undefined) {
  return dayEnd == null || dayEnd <= now ? Infinity : (dayEnd - now) / MINUTE;
}

// With less time left in the day than the shortest free time shown, "Later
// today" has no later to move a task to.
export const tooLateForLater = (now: number, dayEnd: number | undefined) => minutesLeftToday(now, dayEnd) < MIN_GAP;

// When something put in the stretch starts: at its start, or once that has
// passed at the next five-minute mark. The minutes from then to its end.
export const startIn = (gap: Gap, now: number) => (gap.begun || gap.at < now ? Math.ceil(Math.max(gap.at, now) / (5 * MINUTE)) * 5 * MINUTE : gap.at);
export const roomIn = (gap: Gap, now: number) => (gap.until - startIn(gap, now)) / MINUTE;

// Where and how long `task` sits in the Now row: from its time for its
// length when it has one, else from now for its length, cut at midnight.
function nowSpan(task: Task, now: number, dayLeft: number, defaultMinutes: number) {
  return task.scheduled_at
    ? { at: startOf(task), minutes: minutesOf(task, defaultMinutes) }
    : { at: now, minutes: Math.min(minutesOf(task, defaultMinutes), dayLeft) };
}

// How long focus on `task` started at `now` runs: to the end of its Now row
// span. Undefined when that span has not started or is already over, such
// as a task planned for later or one that is late, which then takes its
// usual length.
export function focusMinutes(task: Task, now: number, dayEnd: number | undefined, defaultMinutes: number): number | undefined {
  const span = nowSpan(task, now, minutesLeftToday(now, dayEnd), defaultMinutes);
  if (span.at > now) return undefined;
  const left = Math.ceil((span.at + span.minutes * MINUTE - now) / MINUTE);
  return left > 0 ? left : undefined;
}

// The free time from `from` to `until` between `busy` stretches, by the
// server's rule (crates/aquamarine-core/src/plan.rs). Before the
// WebAssembly has loaded there is none; reading `ready` makes a memo that
// built the timeline run again once it has.
const [ready, setReady] = createSignal(wasmLoaded());
if (!wasmLoaded()) void wasmReady.then(() => setReady(true));
function freeGaps(from: number, until: number, busy: { start: number; end: number }[]) {
  if (!ready()) return [];
  const pairs = busy.filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end)).flatMap((b) => [b.start, b.end]);
  const flat = plan_free_gaps(from, until, Float64Array.from(pairs), 0, MIN_GAP * MINUTE);
  const gaps: Gap[] = [];
  for (let i = 0; i < flat.length; i += 2) gaps.push({ kind: "gap", at: flat[i], until: flat[i] + flat[i + 1], minutes: Math.round(flat[i + 1] / MINUTE), begun: false, tasks: [] });
  return gaps;
}

export function buildTimeline(input: TimelineInput): Timeline {
  const { now, defaultMinutes } = input;
  const dayLeft = minutesLeftToday(now, input.dayEnd);
  const rows: Row[] = [];
  // A won't-do task leaves the timeline: it is neither left to do nor done.
  const open = input.scheduled.filter((t) => !isClosed(t));
  const done = [...input.doneToday, ...input.scheduled.filter((t) => t.status === "done")];
  // A done row sits at when it was finished, unless that was on another day,
  // such as a task for today ticked last night: then at its time today.
  const today = (at: number) => (input.dayStart == null || at >= input.dayStart) && (input.dayEnd == null || at < input.dayEnd);
  const doneAt = (t: Task) => {
    const finished = Date.parse(t.completed_at || "");
    return Number.isFinite(finished) && (today(finished) || !t.scheduled_at) ? finished : Date.parse(t.scheduled_at || "") || now;
  };
  for (const t of done) rows.push({ kind: "done", at: doneAt(t), task: t });

  const pool = [...input.unscheduled].sort(byUrgency);

  // The Now row: a task the user picked, else the scheduled task running
  // now, else the newest one whose time has passed, else a task due from
  // today on that fits before the next fixed thing, else the newest one missed
  // on an earlier day, else a task with no day that fits, else the first
  // unscheduled one, cut there, else a late one.
  const live = open.filter((t) => !input.skipped.has(t.id));
  let current: Task | undefined = (input.picked ? pool.find((t) => t.id === input.picked) : undefined)
    || live.find((t) => startOf(t) <= now && startOf(t) + minutesOf(t, defaultMinutes) * MINUTE > now)
    || live.filter((t) => startOf(t) <= now).sort((a, b) => startOf(b) - startOf(a))[0];

  const fixed = [
    ...input.events.filter((e) => !e.all_day && e.starts_at).map((e) => ({ start: Date.parse(e.starts_at!), end: Date.parse((!eventDone(e) && e.ends_at) || e.starts_at!), row: { kind: "event", at: Date.parse(e.starts_at!), event: e } as Row })),
    ...open.filter((t) => t !== current).map((t) => ({ start: startOf(t), end: startOf(t) + minutesOf(t, defaultMinutes) * MINUTE, row: { kind: "task", at: startOf(t), task: t, minutes: minutesOf(t, defaultMinutes) } as Row }))
  ].sort((a, b) => a.start - b.start);
  for (const f of fixed) rows.push(f.row);

  // Free time from now (or the work start) to the work end, between fixed things.
  let cursor = Math.max(now, input.workStart ?? now);
  if (current?.scheduled_at) cursor =Math.max(cursor, startOf(current) + minutesOf(current, defaultMinutes) * MINUTE);
  const end = input.workEnd == null || input.dayEnd == null ? input.workEnd : Math.min(input.workEnd, input.dayEnd);
  const gaps = end != null && cursor < end ? freeGaps(cursor, end, fixed) : [];

  const first = gaps[0];
  const startsNow = first && first.at - now < MIN_GAP * MINUTE;
  if (first) first.begun = first.at === now;
  let span = current && nowSpan(current, now, dayLeft, defaultMinutes);
  const running = fixed.filter((f) => f.row.kind === "event" && f.start <= now && f.end > now);
  // An unscheduled task in the Now row takes the start of the free time, but
  // not one for the time in a focus block.
  let takes = startsNow;
  if (!current) {
    if (running.length) takes = false;
    // A focus block is free time until it ends or something else starts. No
    // task is suggested during another event.
    const inFocus = running.length > 0 && running.every((f) => isFocusBlock(f.row));
    const until = takes ? first.until : inFocus
      ? Math.min(now + dayLeft * MINUTE, Math.max(...running.map((f) => f.end)), ...fixed.filter((f) => f.start > now && !isFocusBlock(f.row)).map((f) => f.start))
      : end == null && !running.length ? now + dayLeft * MINUTE : now;
    const free = takes ? first.minutes : (until - now) / MINUTE;
    const [ready, late] = [pool, (input.late || []).sort(byLateness)].map((tasks) => tasks.filter((t) => !input.skipped.has(t.id)));
    const fits = (t: Task) => minutesOf(t, defaultMinutes) <= free;
    const missed = late.filter((t) => t.scheduled_at).sort((a, b) => startOf(b) - startOf(a));
    const room = takes || inFocus;
    if (!inFocus || free >= MIN_GAP) {
      current = ready.find((t) => t.due_on && fits(t)) || (room ? missed[0] : missed.find(fits))
        || ready.find(fits) || (room ? ready[0] || late[0] : late.find(fits));
    }
    // Its old time says nothing of now.
    if (current) span = { at: now, minutes: Math.min(minutesOf(current, defaultMinutes), (until - now) / MINUTE) };
  }
  // A picked task gets only the time left in the day.
  const nowMinutes = span?.minutes;
  if (current && !live.includes(current) && takes) {
    first.at += nowMinutes! * MINUTE;
    first.minutes -= nowMinutes!;
    if (first.minutes < MIN_GAP) gaps.shift();
  }
  if (current) rows.push({ kind: "now", at: span!.at, task: current, minutes: nowMinutes! });

  // A second task with the Now task's title would read as the same task
  // twice; it stays in the tasks without a time.
  const title = (t: Task) => t.title.trim().toLowerCase();
  const rest = pool.filter((t) => t !== current);
  const spare = current ? rest.filter((t) => title(t) !== title(current)) : rest;
  for (const g of gaps) {
    g.tasks = spare.filter((t) => minutesOf(t, defaultMinutes) <= roomIn(g, now));
    rows.push(g);
  }

  // Ties sort done before events before now before gaps and planned tasks.
  const order = { done: 0, event: 1, now: 2, gap: 3, task: 4 } as const;
  rows.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind]);
  return { rows, left: rest.filter((t) => !gaps.some((g) => g.tasks.includes(t))) };
}

export type DayRow =
  | { kind: "done"; at: number; task: Task }
  | { kind: "missed"; at: number; task: Task }
  | { kind: "planned"; at: number; task: Task }
  | { kind: "event"; at: number; event: CalendarEvent };

// A day other than today, in time order: what was done, the events, and the
// scheduled tasks left undone, which on a later day are still planned.
export function dayRows(input: { events: CalendarEvent[]; scheduled: Task[]; doneThatDay: Task[]; past: boolean }): DayRow[] {
  const undone = input.past ? "missed" as const : "planned" as const;
  const rows: DayRow[] = [
    ...input.doneThatDay.map((t) => ({ kind: "done" as const, at: Date.parse(t.completed_at || t.scheduled_at || ""), task: t })),
    ...input.scheduled.filter((t) => !isWontDo(t)).map((t) => ({ kind: t.status === "done" ? "done" as const : undone, at: startOf(t), task: t })),
    ...input.events.filter((e) => !e.all_day && e.starts_at).map((e) => ({ kind: "event" as const, at: Date.parse(e.starts_at!), event: e }))
  ];
  return rows.sort((a, b) => a.at - b.at);
}

// The all-day events shown before the rest fold, and the rest. A fold for one
// event would be as tall as the event.
const ALL_DAY_SHOWN = 2;
export function allDayRows(events: CalendarEvent[]) {
  const all = events.filter((e) => e.all_day);
  const shown = all.length > ALL_DAY_SHOWN + 1 ? ALL_DAY_SHOWN : all.length;
  return { shown: all.slice(0, shown), more: all.slice(shown) };
}

// The questions to page through: every overdue task, then the finished
// tasks to ask the time taken of, then the task with no deadline that has
// waited longest past the stale limit.
export function questions(overdue: Task[], unscheduled: Task[], now: number, dismissed: ReadonlySet<string>, took: Task[] = []): Question[] {
  const out: Question[] = overdue.filter((t) => !dismissed.has(t.id)).map((task) => ({ kind: "overdue", task }));
  for (const task of took) if (!dismissed.has(task.id)) out.push({ kind: "took", task, planned: task.estimated_minutes! });
  const stale = nextQuestion(unscheduled, now, dismissed);
  if (stale) out.push(stale);
  return out;
}

// At most this many "How long did it take?" questions a day.
export const TOOK_PER_DAY = 3;

// The tasks finished since `dayStart` to ask the time taken of, newest
// first: ones with a length the person set and no time taken, whose focus
// sessions cover under half of that length. `asked` holds today's answered
// and skipped ids; they count toward the day's limit.
export function tookTasks(done: Task[], focus: ReadonlyMap<string, number>, dayStart: number, asked: readonly string[]): Task[] {
  const room = TOOK_PER_DAY - asked.length;
  if (room <= 0) return [];
  return done
    .filter((t) => t.status === "done" && t.completed_at && Date.parse(t.completed_at) >= dayStart
      && (t.estimated_minutes ?? 0) > 0 && t.actual_minutes == null && !asked.includes(t.id)
      && (focus.get(t.id) ?? 0) < t.estimated_minutes! / 2)
    .sort((a, b) => b.completed_at!.localeCompare(a.completed_at!))
    .slice(0, room);
}

export type Question =
  | { kind: "overdue"; task: Task }
  | { kind: "took"; task: Task; planned: number }
  | { kind: "stale"; task: Task; weeks: number };

// The task with no deadline that has waited longest past the stale limit.
export function nextQuestion(unscheduled: Task[], now: number, dismissed: ReadonlySet<string>): Question | null {
  const waited = (t: Task) => now - Date.parse(t.updated_at || t.created_at || "");
  const stale = unscheduled
    .filter((t) => !t.due_on && !dismissed.has(t.id) && waited(t) >= STALE_DAYS * 24 * 60 * MINUTE)
    .sort((a, b) => waited(b) - waited(a))[0];
  return stale ? { kind: "stale", task: stale, weeks: Math.floor(waited(stale) / (7 * 24 * 60 * MINUTE)) } : null;
}

// The last day of this work week (Friday), or today from Friday on.
export function endOfWeek(today: string) {
  const day = localDay(today).getDay();
  return day === 0 || day === 6 ? today : addDays(today, 5 - day);
}
