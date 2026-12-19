import type { Store } from "./store";

// A project's top-level tasks, split into open and done.
export function projectTasks(store: Store, id: string) {
  const mine = [...store.tasks.values()].filter((t) => t.project_id === id && !t.parent_id);
  return { open: mine.filter((t) => t.status !== "done"), done: mine.filter((t) => t.status === "done") };
}
