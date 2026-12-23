// The demo's Autoplan: the server's planner (core `schedule`) without the
// lengths it reads from done tasks. Days are the browser's own, as in the rest
// of the demo.
import type { Autoplan, AutoplanPlacement, AutoplanUnplaced, CalendarEvent, Task } from "../types";
import { isClosed } from "../task_status";
import { addDays, at, ymd } from "./starter";

const MINUTE = 60_000;
const GAP = 5 * MINUTE;
const MAX_DAYS = 31;
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

interface Ask {
  from?: string;
  to?: string;
  preview?: boolean;
  task_ids?: string[];
  replan?: boolean;
  next_work_day?: boolean;
  placements?: { id: string; scheduled_at: string }[];
}

interface Day { date: string; open: number; cursor: number; end: number; window: number; busy: [number, number][] }

const day = (text: string) => {
  const [y, m, d] = text.split("-").map(Number);
  return new Date(y, m - 1, d);
};

export function planTasks(tasks: Task[], events: CalendarEvent[], preferences: Record<string, unknown>, ask: Ask, now = new Date()): Autoplan {
  const today = ymd(now);
  const names = Array.isArray(preferences.work_days) ? preferences.work_days : DAY_NAMES.slice(1, 6);
  const works = (date: Date) => names.includes(DAY_NAMES[date.getDay()]);
  const usual = Number(preferences.default_task_minutes) || 30;
  const minutes = (task: Task) => task.duration_minutes ?? usual;
  const starts = (task: Task) => Date.parse(task.scheduled_at!);

  const range = (first: Date, last: Date) => {
    const dates: Date[] = [];
    for (let date = first; date <= last && dates.length < MAX_DAYS; date = addDays(date, 1)) dates.push(date);
    return dates;
  };
  const first = day(ask.from ?? today);
  let dates = range(first, ask.to && ask.to > ymd(first) ? day(ask.to) : first);
  if (ask.next_work_day && !dates.some(works)) {
    const after = dates[dates.length - 1]!;
    const next = range(addDays(after, 1), addDays(after, 7)).find(works);
    if (next) dates = [next];
  }
  const from = ymd(dates[0]!);
  const to = ymd(dates[dates.length - 1]!);
  const answer = (placements: AutoplanPlacement[], unplaced: AutoplanUnplaced[], moved = 0): Autoplan =>
    ({ from, to, preview: !!ask.preview, past: to < today, planned: placements.length, moved, placements, unplaced, realistic: 0 });
  if (to < today) return answer([], []);

  const busy: [number, number][] = [
    ...tasks.filter((t) => !t.parent_id && t.scheduled_at).map((t): [number, number] => [starts(t), starts(t) + minutes(t) * MINUTE]),
    ...events.map((e): [number, number] => [Date.parse(e.starts_at), Date.parse(e.ends_at)])
  ];
  const next = Math.ceil(now.getTime() / GAP) * GAP;
  const days = dates.filter((date) => ymd(date) >= today && works(date)).map((date): Day => {
    const start = Date.parse(at(date, String(preferences.work_start || "09:00")));
    const end = Date.parse(at(date, String(preferences.work_end || "17:00")));
    const isToday = ymd(date) === today;
    return {
      date: ymd(date), end, window: end - start, busy: busy.filter(([s, e]) => s < end && e > start),
      open: isToday ? Math.max(start, next - GAP) : start, cursor: isToday ? Math.max(start, next) : start
    };
  });

  const horizon = addDays(dates[dates.length - 1]!, 1).getTime();
  const wakes = (t: Task) => (t.snoozed_until ? Date.parse(t.snoozed_until) : 0);
  const blockers = (t: Task) => tasks.filter((b) => t.blocked_by?.includes(b.id) && !isClosed(b));
  const kept = new Map(ask.placements?.map((p) => [p.id, Date.parse(p.scheduled_at)]));
  const chosen = tasks.filter((t) => !t.parent_id && !isClosed(t)
    && (!t.scheduled_at || (ask.replan && starts(t) < now.getTime()))
    && wakes(t) < horizon
    && blockers(t).every((b) => b.scheduled_at)
    && (!ask.task_ids || ask.task_ids.includes(t.id))
    && (!ask.placements || kept.has(t.id)));
  const planned = new Set(chosen.map((t) => t.id));
  const waiting = chosen.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)
    || (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999")
    || (a.position ?? 0) - (b.position ?? 0));
  // Each task after those it waits for; of tasks in a loop, the first goes first.
  const ordered: Task[] = [];
  while (waiting.length) {
    const ready = waiting.findIndex((t) => !waiting.some((b) => t.blocked_by?.includes(b.id)));
    ordered.push(...waiting.splice(Math.max(ready, 0), 1));
  }

  const ends = new Map<string, number>();
  // Infinity while a task it waits for has no place in this plan.
  const earliest = (t: Task) => Math.max(wakes(t), ...blockers(t).map((b) =>
    (planned.has(b.id) ? (ends.get(b.id) ?? Infinity) + GAP : starts(b) + minutes(b) * MINUTE)));
  // When the first task that waits for it starts.
  const before = (t: Task) => Math.min(...tasks.filter((d) => d.blocked_by?.includes(t.id) && !isClosed(d)
    && !planned.has(d.id) && d.scheduled_at && starts(d) > now.getTime()).map(starts));

  // The last day a task may go on: its due day, or today once that is over.
  const latest = (t: Task) => (!t.due_on || (t.due_on < today && ask.replan) ? "9999" : t.due_on < today ? today : t.due_on);
  const placements: AutoplanPlacement[] = [];
  const unplaced: AutoplanUnplaced[] = [];
  const put = (task: Task, on: Day, start: number) => {
    const end = start + minutes(task) * MINUTE;
    on.busy.push([start, end]);
    ends.set(task.id, end);
    placements.push({
      id: task.id, title: task.title, scheduled_at: new Date(start).toISOString(), duration_minutes: minutes(task),
      ...(task.duration_minutes == null && { given_minutes: usual, given_from: { kind: "default" as const, count: null } })
    });
  };

  // Times from a preview first, each while it is still free.
  const rest = ordered.filter((task) => {
    const start = kept.get(task.id);
    if (start == null) return true;
    const end = start + minutes(task) * MINUTE;
    if (start < earliest(task) || end > before(task)) return true;
    const on = days.find((d) => d.open <= start && end <= d.end && d.date <= latest(task) && !d.busy.some(([s, e]) => s < end && e > start));
    if (on) put(task, on, start);
    return !on;
  });
  for (const task of rest) {
    const length = minutes(task) * MINUTE;
    const allowed = days.filter((d) => d.date <= latest(task));
    const after = earliest(task);
    const until = before(task);
    const free = (d: Day) => {
      let slot = Math.max(d.cursor, after);
      for (const [s, e] of [...d.busy].sort((a, b) => a[0] - b[0])) {
        if (slot + length <= s) break;
        if (e > slot) slot = e + GAP;
      }
      return slot + length <= Math.min(d.end, until) ? slot : null;
    };
    const on = allowed.find((d) => free(d) != null);
    if (on) {
      const start = free(on)!;
      put(task, on, start);
      if (after <= on.cursor) on.cursor = start + length + GAP;
      continue;
    }
    unplaced.push({
      id: task.id, title: task.title, duration_minutes: minutes(task),
      reason: after === Infinity ? "blocked" : !days.length ? "no_work_days" : days.every((d) => d.window < length) ? "too_long"
        : allowed.length < days.length ? "due_date" : days.some((d) => until < d.end) ? "blocks" : days.every((d) => d.open >= d.end) ? "hours_over" : "no_room"
    });
  }
  return answer(placements, unplaced, ask.placements ? rest.length : 0);
}
