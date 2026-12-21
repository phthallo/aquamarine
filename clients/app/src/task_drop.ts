// What dropping a task on another part of the app does to it.

import type { Store } from "./store";
import { isoDate } from "./format";
import { isClosed } from "./task_status";

export type TaskDestination =
  | { kind: "inbox" }
  | { kind: "day"; date: string }
  | { kind: "project"; project_id: string }
  | { kind: "slot"; at: Date };

// The sidebar routes a task can be dropped on.
export function routeDestination(route: string, store: Store): TaskDestination | null {
  if (route === "today") return { kind: "day", date: store.today?.date || isoDate(new Date()) };
  if (route === "inbox") return { kind: "inbox" };
  return null;
}

export async function moveTask(store: Store, id: string, to: TaskDestination) {
  const task = store.tasks.get(id);
  if (!task || isClosed(task)) return;
  switch (to.kind) {
    case "inbox":
      if (task.scheduled_at) await store.unscheduleTask(id);
      return;
    case "project":
      if (task.project_id !== to.project_id) await store.updateTask(id, { project_id: to.project_id });
      return;
    case "slot":
      await store.updateTask(id, { scheduled_at: to.at.toISOString() });
      return;
    case "day": {
      // A scheduled task keeps its time of day; any other is due that day.
      if (!task.scheduled_at) {
        if (task.due_on !== to.date) await store.updateTask(id, { due_on: to.date });
        return;
      }
      const at = new Date(task.scheduled_at);
      const [y, m, d] = to.date.split("-").map(Number);
      at.setFullYear(y, m - 1, d);
      if (at.toISOString() !== new Date(task.scheduled_at).toISOString()) await store.updateTask(id, { scheduled_at: at.toISOString() });
    }
  }
}
