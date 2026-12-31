// The times of a task that has several: the next open one in `scheduled_at`,
// as on the server, and the others in `other_times`, by start.
import type { Task, TaskTime } from "./types";
import { isClosed } from "./task_status";
import { dayOf } from "./zone";

// A scheduled task without a length, as the calendar draws it.
const BLOCK_MINUTES = 30;

// Without its own length a task takes the workspace default, which the
// server's `scheduled_end` reflects.
export function blockMinutes(task: Task) {
  if (task.duration_minutes) return Number(task.duration_minutes);
  if (task.scheduled_at && typeof task.scheduled_end === "string") return Math.round((Date.parse(task.scheduled_end) - Date.parse(task.scheduled_at)) / 60000);
  return BLOCK_MINUTES;
}

// What only a change to a time needs, loaded with the first one.
export const timeEdits = () => import("./task_time_edits");

// The id of the time in `scheduled_at`; a task's first time has the task's.
export const timeId = (t: Task) => t.time_id ?? t.id;
export const plus = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
export const byStart = (a: TaskTime, b: TaskTime) => Date.parse(a.starts_at) - Date.parse(b.starts_at);
export const dayAt = (at: string | number, zone?: string) => dayOf(new Date(at), zone);

export function times(t: Task): TaskTime[] {
  const others = t.other_times ?? [];
  return t.scheduled_at
    ? [...others, { id: timeId(t), starts_at: t.scheduled_at, ends_at: plus(t.scheduled_at, blockMinutes(t)), minutes: t.duration_minutes ?? null, done: false }].sort(byStart)
    : others;
}

// The task with its time `x` in `scheduled_at` and the rest of `all` beside it.
export const holding = (t: Task, x: TaskTime, all: TaskTime[]): Task => ({
  ...t, time_id: x.id === t.id ? null : x.id, scheduled_at: x.starts_at, scheduled_end: x.ends_at, duration_minutes: x.minutes, other_times: all.filter((o) => o !== x)
});

// The task once for each of its times, that time in `scheduled_at`: a ticked
// one reads as done, and a closed task leaves out those after the day it was
// closed on.
export function timesOf(t: Task, zone?: string): Task[] {
  if (!t.other_times?.length) return [t];
  const closed = isClosed(t) && dayAt(t.completed_at || t.updated_at!, zone);
  return times(t).filter((x) => x.done || !closed || dayAt(x.starts_at, zone) <= closed)
    .map((x, _, all) => Object.assign(holding(t, x, all), x.done && { status: "done", completed_at: null }));
}

// The first of the task's other times that is still ahead. One that was missed
// is not: it doesn't keep the task open.
export const laterTime = (t: Task, now = Date.now()) => t.other_times?.find((x) => !x.done && Date.parse(x.ends_at) > now);

// What Done on the time in `scheduled_at` does: all of the task, or that time.
export function doneLabel(t: Task, zone?: string, now = Date.now()) {
  const later = laterTime(t, now);
  return later ? `Done for ${dayAt(later.starts_at, zone) === dayAt(now, zone) ? "now" : "today"}` : "Done";
}
