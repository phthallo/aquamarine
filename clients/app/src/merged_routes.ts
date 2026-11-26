// Routes of screens that were merged into others. Saved tabs, pane widgets,
// start pages and notification links may still hold them.

const MERGED: Record<string, { route: string; filter?: Record<string, string> }> = {
  report: { route: "today" },
  notifications: { route: "today" },
  inbox: { route: "tasks/list", filter: { status: "inbox" } },
  projects: { route: "tasks" }
};

export function currentRoute(path: string): { route: string; filter?: Record<string, string> } {
  const project = /^project\/([^/]+)$/.exec(path);
  if (project) return { route: "tasks/list", filter: { project_id: project[1] } };
  const merged = MERGED[path];
  return merged ? { route: merged.route, ...(merged.filter ? { filter: { ...merged.filter } } : {}) } : { route: path };
}
