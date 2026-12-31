import type { Store } from "../store";
import type { Task } from "../types";
import { dayOf, validTimezone } from "../zone";
import { taskDay } from "./task_day";
import { isSnoozed, openBlockers } from "./task_meta";
import { isClosed } from "../task_status";
import { laterTime } from "../task_times";

// The tasks the day has left behind, which Replan (views/reset_day.tsx)
// plans again and Today counts. Kept out of reset_day.tsx, which loads only
// when Replan is asked for.

const MINUTE = 60_000;

// Tasks Replan leaves alone: snoozed ones and ones waiting on a task that
// is not done yet.
function skipped(task: Task, find: (id: string) => Task | undefined, now: number) {
  return isSnoozed(task, now) || openBlockers(task, find).length > 0;
}

// Open top-level tasks on a day before today, and today's blocks that
// ended before `now` without being done. One with another time ahead is on
// its way.
export function overdueTasks(tasks: Task[], today: string, now: number, tz?: string, defaultMinutes = 30) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.filter((t) => {
    if (isClosed(t) || t.parent_id != null || laterTime(t, now) || skipped(t, (id) => byId.get(id), now)) return false;
    const day = taskDay(t, tz);
    if (day != null && day < today) return true;
    if (!t.scheduled_at || day !== today) return false;
    return Date.parse(t.scheduled_at) + (t.duration_minutes || defaultMinutes) * MINUTE <= now;
  });
}

// The member's own slipped tasks, and those assigned to nobody, at `now`.
export function slippedTasks(store: Store, now = Date.now()) {
  const tz = validTimezone(store.pref("timezone"));
  const today = store.today?.date ?? dayOf(new Date(now), tz);
  const mine = [...store.tasks.values()].filter((t) => store.mine(t));
  return overdueTasks(mine, today, now, tz, Number(store.pref("default_task_minutes")) || 30);
}
