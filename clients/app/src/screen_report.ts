// What the presence heartbeat says the member is looking at: the route's
// first word, or an extension's view, and the id of the note, project or
// routine on it. Never titles, filters or search words. The server refuses
// anything else and keeps only the latest (`context_now`).
const RECORDS: Record<string, string> = { page: "Page", project: "Project", routines: "Routine" };

export interface ScreenReport { screen: string; record?: string }

export function screenReport(route: string, serverId: (id: string) => string): ScreenReport {
  const [head, id, view] = route.split(/[?#]/)[0].split("/");
  if (head === "ext") return { screen: [head, id, view].filter(Boolean).join("/") };
  const kind = RECORDS[head];
  return kind && id && id !== "new" ? { screen: head, record: `${kind}:${serverId(id)}` } : { screen: head };
}

let source = () => "";
// The shell names the route of the active tab.
export function reportRouteFrom(route: () => string) { source = route; }
export function reportedRoute() { return source(); }
