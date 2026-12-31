import type { Store } from "./store";

// The server's Project::COLORS; the shared stylesheet has a `c-<name>` class for each.
export const PROJECT_COLORS = ["gray", "blue", "teal", "green", "amber", "rose", "violet"];
// One that no other open project has, as long as there is one. Gray, which looks like none, comes last.
export const freeColor = (store: Store) => [...PROJECT_COLORS.slice(1), "gray"].find((color) => !store.projectList.some((p) => (p.color || "gray") === color)) ?? "blue";
