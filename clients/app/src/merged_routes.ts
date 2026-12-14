// Routes of screens that were merged into others. Saved tabs, pane widgets,
// start pages and notification links may still hold them.

const MERGED: Record<string, { route: string; filter?: Record<string, string> }> = {
  report: { route: "today" },
  notifications: { route: "today" },
  inbox: { route: "tasks/list", filter: { status: "inbox" } },
  projects: { route: "tasks" }
};

// The first part of every route a screen answers. Any other address, such as
// a typed "#/lists", shows Today, so it is moved there.
const SCREENS = new Set(["today", "tasks", "calendar", "routines", "pages", "page", "settings", "focus", "search", "tag", "ext", "server-stats"]);

export function currentRoute(path: string): { route: string; filter?: Record<string, string> } {
  const project = /^project\/([^/]+)$/.exec(path);
  if (project) return { route: "tasks/list", filter: { project_id: project[1] } };
  const merged = MERGED[path];
  if (merged) return { route: merged.route, ...(merged.filter ? { filter: { ...merged.filter } } : {}) };
  return SCREENS.has(path.split("/")[0]!) ? { route: path } : { route: "today" };
}
