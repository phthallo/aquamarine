import type { Task } from "./types";

const RESTORED_FIELDS = [
  "title", "position", "project_id", "page_id", "tags", "notes", "location", "category", "record_refs", "priority",
  "due_on", "scheduled_at", "duration_minutes", "recurrence", "repeat_from_completion", "reminder_minutes",
  "snoozed_until", "blocked_by"
] as const satisfies readonly (keyof Task)[];

// The fields a deleted task is made again with. The server gives the new
// task its own id, and a done task is made open first, then completed.
export function restoredFields(task: Task): Partial<Task> {
  const attrs: Partial<Task> = {};
  for (const key of RESTORED_FIELDS) if (task[key] != null) (attrs as Record<string, unknown>)[key] = task[key];
  // Sent when null too: left out, the server gives the task to whoever restores it.
  if ("assignee_id" in task) attrs.assignee_id = task.assignee_id ?? null;
  return attrs;
}
