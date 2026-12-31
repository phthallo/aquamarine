import type { Store } from "./store";
import { kept } from "./kept";
import { isClosed } from "./task_status";

// A project's top-level tasks, split into open and closed (done or won't do).
export function projectTasks(store: Store, id: string) {
  const mine = [...store.tasks.values()].filter((t) => kept(t.project_id ?? "") === kept(id) && !t.parent_id);
  return { open: mine.filter((t) => !isClosed(t)), done: mine.filter(isClosed) };
}
