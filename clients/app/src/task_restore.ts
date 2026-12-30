import type { Task } from "./types";

const RESTORED_FIELDS = [
  "title", "position", "project_id", "page_id", "source_anchor", "tags", "notes", "location", "category", "record_refs", "priority",
  "due_on", "scheduled_at", "duration_minutes", "recurrence", "repeat_from_completion", "reminder_minutes",
  "snoozed_until", "blocked_by", "source"
] as const satisfies readonly (keyof Task)[];

// The fields of a new task that an edit since would show in. The position
// changes when others move, and the server picks the person when none was sent.
export function madeFields(task: Task): Partial<Task> {
  const fields: Partial<Task> = {};
  for (const key of RESTORED_FIELDS) if (key !== "position") (fields as Record<string, unknown>)[key] = task[key] ?? null;
  if (task.assignee_id) fields.assignee_id = task.assignee_id;
  return fields;
}

// The fields a deleted task is made again with. The server gives the new
// task its own id, and a done task is made open first, then completed.
export function restoredFields(task: Task): Partial<Task> {
  const attrs: Partial<Task> = {};
  for (const key of RESTORED_FIELDS) if (task[key] != null) (attrs as Record<string, unknown>)[key] = task[key];
  // Sent when null too: left out, the server gives the task to whoever restores it.
  if ("assignee_id" in task) attrs.assignee_id = task.assignee_id ?? null;
  return attrs;
}
