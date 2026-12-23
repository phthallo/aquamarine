// What dropping a task on another part of the app does to it.

import type { Store } from "./store";
import type { Task } from "./types";
import { todayOf } from "./needs";
import { undoNote } from "./notify";
import { isClosed } from "./task_status";
import { moveToDay } from "./views/task_views";

export type TaskDestination =
  | { kind: "inbox" }
  | { kind: "day"; date: string }
  | { kind: "project"; project_id: string }
  | { kind: "slot"; at: Date };

// The sidebar routes a task can be dropped on.
export function routeDestination(route: string, store: Store): TaskDestination | null {
  if (route === "today") return { kind: "day", date: todayOf(store) };
  if (route === "inbox") return { kind: "inbox" };
  return null;
}

// Saves a drop on a task with `save` and puts it on the undo list: undo saves
// the fields it changed as they were. The task's create may be answered in
// between, so `save` looks its id up each time.
export async function moveWithUndo(task: Task, patch: Partial<Task>, save: (patch: Partial<Task>) => unknown, text = `Moved ${task.title}`) {
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task] ?? null])) as Partial<Task>;
  await save(patch);
  undoNote(text, () => save(before), () => save(patch));
}

export async function moveTask(store: Store, id: string, to: TaskDestination) {
  const task = store.tasks.get(id);
  if (!task || isClosed(task)) return;
  const patch = dropPatch(task, to, store.timezone);
  if (!patch) return;
  await moveWithUndo(task, patch, (fields) => {
    const now = store.serverId(id);
    return fields.scheduled_at === null ? store.unscheduleTask(now) : store.updateTask(now, fields);
  }, dropText(store, task, to));
}

function dropText(store: Store, task: Task, to: TaskDestination) {
  if (to.kind === "inbox") return `Unscheduled ${task.title}`;
  const place = to.kind === "day" ? "Today" : to.kind === "project" ? store.projects.get(to.project_id)?.name : null;
  return place ? `Moved ${task.title} to ${place}` : undefined;
}

// The one field a drop changes, or null when the task is there already.
function dropPatch(task: Task, to: TaskDestination, zone: string | undefined): Partial<Task> | null {
  switch (to.kind) {
    case "inbox":
      return task.scheduled_at ? { scheduled_at: null } : null;
    case "project":
      return task.project_id === to.project_id ? null : { project_id: to.project_id };
    case "slot":
      return to.at.getTime() === instantOf(task) ? null : { scheduled_at: to.at.toISOString() };
    case "day": {
      const patch = moveToDay(task, to.date, zone);
      return task.scheduled_at ? (instantOf(patch) === instantOf(task) ? null : patch) : task.due_on === to.date ? null : patch;
    }
  }
}

const instantOf = (task: Partial<Task>) => (task.scheduled_at ? Date.parse(task.scheduled_at) : null);
