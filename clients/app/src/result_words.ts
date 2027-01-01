// How a task or an event is now, in the few words of a result's row.
import { eventWhen } from "./change_detail";
import { dayLabel, fmtDay, parseTime } from "./format";
import type { Store } from "./store";
import type { CalendarEvent, Task } from "./types";
import { dayOf } from "./zone";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const todayOf = (store: Store) => store.today?.date || undefined;

// A task's day and time: "Today, 5:00 pm", "Due Mon 9", "" without either.
export function taskWhen(store: Store, task: Pick<Task, "scheduled_at" | "due_on">) {
  const { scheduled_at: at, due_on: due } = task;
  if (at) return `${dayLabel(dayOf(new Date(at), store.timezone), todayOf(store))}, ${store.clock(at)}`;
  return due ? `Due ${fmtDay(due, todayOf(store))}` : "";
}

// "Today, 1:00 pm – 2:00 pm, weekly".
export function eventTimesOf(store: Store, e: Pick<CalendarEvent, "starts_at" | "ends_at" | "all_day" | "timezone" | "recurrence">) {
  return capital(eventWhen({ start: parseTime(e.starts_at), end: parseTime(e.ends_at), allDay: !!e.all_day, zone: e.timezone ?? undefined, recurrence: e.recurrence },
    { today: todayOf(store) || dayOf(new Date(), store.timezone), timeFormat: store.timeFormat, zone: store.timezone }));
}

// What a closed task is, which says more than its day. "" for an open one.
export const closedWord = (task: Pick<Task, "status">) => (task.status === "done" ? "Done" : task.status === "wont_do" ? "Won't do" : "");
