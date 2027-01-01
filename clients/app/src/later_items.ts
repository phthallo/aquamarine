// What of today "Move later" lists: every task and event with a time that
// hasn't started, in order.
import type { Store } from "./store";
import type { CalendarEvent, Task } from "./types";
import { addDays } from "./calendar";
import { movableEvent } from "./event_moves";
import { dayTasks, minutesOf } from "./screens/today_timeline";
import { isClosed } from "./task_status";
import { timeId, timesOf } from "./task_times";
import { instant } from "./zone";

export interface LaterItem {
  // Of a task's several times, each is an item.
  key: string;
  title: string;
  at: number;
  // Whether it can start `minutes` later and still end today.
  moves: (minutes: number) => boolean;
  task?: Task;
  event?: CalendarEvent;
}

const MINUTE = 60_000;

export function laterItems(store: Store, now: number): LaterItem[] {
  const { today, timezone } = store;
  if (!today) return [];
  const midnight = instant(addDays(today.date, 1), 0, 0, timezone).getTime();
  const item = (key: string, title: string, at: number, length: number, can: boolean) =>
    ({ key, title: title || "Untitled", at, moves: (minutes: number) => can && at + length + minutes * MINUTE <= midnight });
  return [
    ...dayTasks(store, now).flatMap((t) => timesOf(t, timezone)).filter((t) => !isClosed(t) && t.scheduled_at)
      .map((task) => ({ ...item(`${task.id} ${timeId(task)}`, task.title, Date.parse(task.scheduled_at!), minutesOf(task, store) * MINUTE, true), task })),
    // One day of a repeating event is made again with its words, which a
    // locked one doesn't show here.
    ...today.events.filter((e) => !e.all_day).map((event) => {
      const at = Date.parse(event.starts_at);
      return { ...item(event.id, event.title, at, (Date.parse(event.ends_at) || at) - at, movableEvent(event) && !(event.recurrence && event.locked)), event };
    })
  ].filter((i) => i.at > now && i.at < midnight).sort((a, b) => a.at - b.at);
}
