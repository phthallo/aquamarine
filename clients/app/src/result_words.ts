// How a task or an event is now, in the few words of a result's row.
import { clockOf, eventWhen } from "./change_detail";
import { dayLabel, fmtDay, fmtTime, parseTime } from "./format";
import type { Store } from "./store";
import type { CalendarEvent, Task } from "./types";
import { dayOf } from "./zone";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// A task's day and time: "Today, 5:00 pm", "Due Mon 9", "" without either.
export function taskWhen(store: Store, task: Pick<Task, "scheduled_at" | "due_on">) {
  const { scheduled_at: at, due_on: due } = task;
  const { today, timeFormat, zone } = clockOf(store);
  if (at) return `${dayLabel(dayOf(new Date(at), zone), today)}, ${fmtTime(at, timeFormat, zone)}`;
  return due ? `Due ${fmtDay(due, today)}` : "";
}

// "Today, 1:00 pm – 2:00 pm, weekly".
export function eventTimesOf(store: Store, e: Pick<CalendarEvent, "starts_at" | "ends_at" | "all_day" | "timezone" | "recurrence">) {
  return capital(eventWhen({ start: parseTime(e.starts_at), end: parseTime(e.ends_at), allDay: !!e.all_day, zone: e.timezone ?? undefined, recurrence: e.recurrence },
    clockOf(store)));
}

// What a closed task is, which says more than its day. "" for an open one.
export const closedWord = (task: Pick<Task, "status">) => (task.status === "done" ? "Done" : task.status === "wont_do" ? "Won't do" : "");
