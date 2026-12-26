// The parts of the task views that Today, the sidebar and the note tree use.
// Apart from task_views.tsx, which would otherwise load at startup.
import type { Task } from "../types";
import { dayOf, instant, wallClock } from "../zone";
import type { Patch } from "./task_views";

// How long a ticked task keeps its place before the list closes up.
export const SETTLE_MS = 1500;
// A press on Today this soon after what is under the pointer changed was meant
// for what was there before.
export const MOVED_MS = 500;

// The classes for a tag chip, tinted when the workspace gave the tag a colour.
export function tagChipClass(color?: string) {
  return color ? `chip tag tinted c-${color}` : "chip tag";
}

// The day a task sits on in every view, as the calendar places it: the day
// it is scheduled for, else the day it is due.
export function taskDay(task: Task, tz?: string): string | null {
  if (task.scheduled_at) {
    const d = new Date(task.scheduled_at);
    if (!Number.isNaN(d.getTime())) return dayOf(d, tz);
  }
  return task.due_on || null;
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
