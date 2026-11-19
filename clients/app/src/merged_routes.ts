// Routes of screens that were merged into others. Saved tabs, pane widgets,
// start pages and notification links may still hold them.

const MERGED: Record<string, { route: string; filter?: Record<string, string> }> = {
  report: { route: "today" },
  notifications: { route: "today" }
};

export function currentRoute(path: string): { route: string; filter?: Record<string, string> } {
  const merged = MERGED[path];
  return merged ? { route: merged.route, ...(merged.filter ? { filter: { ...merged.filter } } : {}) } : { route: path };
}
