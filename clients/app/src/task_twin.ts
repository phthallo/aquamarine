import type { Store } from "./store";
import type { Task } from "./types";
import { isClosed } from "./task_status";

// The open top-level task that a new one titled `title` would repeat, up to
// case and outer spaces, as the server's `tasks::open_twin` decides for the
// AI's own changes. The AI makes no task that has one; a person still can.
export function openTwin(store: Store, title: string): Task | undefined {
  const want = title.trim().toLowerCase();
  if (!want) return undefined;
  for (const t of store.tasks.values()) {
    if (!isClosed(t) && !t.parent_id && t.title.trim().toLowerCase() === want) return t;
  }
  return undefined;
}
