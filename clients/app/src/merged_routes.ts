import { canonicalExtRoute } from "./ext_routes";

// Routes of screens that were merged into others. Saved tabs, pane widgets,
// start pages and notification links may still hold them.
const MERGED: Record<string, { route: string; filter?: Record<string, string> }> = {
  report: { route: "today" },
  notifications: { route: "today" },
  inbox: { route: "tasks/list", filter: { status: "inbox" } },
  projects: { route: "tasks" },
  agents: { route: "workflows?tab=agents" }
};

// The first part of every route a screen answers. Any other address, such as
// a typed "#/lists", shows Today, so it is moved there.
const SCREENS = new Set(["today", "collections", "tasks", "calendar", "routines", "pages", "page", "settings", "focus", "search", "tag", "view", "ext", "server-stats", "activity", "workflows", "channels"]);

// Settings tabs and subpages that moved; the query, such as ?workflow=, is kept.
// Workflows left Settings for a screen of their own.
const MOVED_SETTINGS: Record<string, string> = {
  "settings/members": "settings/workspace",
  "settings/members-and-folder": "settings/workspace",
  "settings/about/webhooks": "settings/integrations/webhooks",
  "settings/models-and-tools/workflows": "workflows",
  "settings/workflows": "workflows"
};

function movedSettings(path: string): string | undefined {
  const at = path.indexOf("?");
  const bare = (at < 0 ? path : path.slice(0, at)).toLowerCase();
  const query = at < 0 ? "" : path.slice(at);
  if (bare === "settings/models-and-tools" && new URLSearchParams(query).has("workflow")) return `workflows${query}`;
  const moved = MOVED_SETTINGS[bare];
  return moved && moved + query;
}

export function currentRoute(path: string): { route: string; filter?: Record<string, string> } {
  const settings = movedSettings(path);
  if (settings) return { route: settings };
  const project = /^project\/([^/]+)$/.exec(path);
  if (project) return { route: "tasks/list", filter: { project_id: project[1] } };
  if (path.startsWith("ext/")) return { route: canonicalExtRoute(path) };
  const merged = MERGED[path];
  if (merged) return { route: merged.route, ...(merged.filter ? { filter: { ...merged.filter } } : {}) };
  return SCREENS.has(path.split(/[/?]/)[0]!) ? { route: path } : { route: "today" };
}
