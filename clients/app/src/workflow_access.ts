import type { Device, Provider, WorkflowStart, WorkflowWriter } from "./types";
import { confirm } from "./screens/confirm";

// Scope families as the app names them.
const FAMILY: Record<string, string> = { calendar: "calendar", extensions: "extension records" };
const family = (name: string) => FAMILY[name] ?? name;

const and = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

// The kinds a run held to `scopes` may touch: "tasks and notes".
export function scopeKinds(scopes: string[]) {
  const kinds = [...new Set(scopes.filter((s) => /^(read|write):/.test(s)).map((s) => family(s.split(":")[1])))];
  return and(kinds);
}

// What a token with `scopes` can do, after "can": "write tasks and read notes".
export function scopeWords(scopes: string[]) {
  const of = (verb: string) => scopes.filter((s) => s.startsWith(`${verb}:`)).map((s) => s.split(":")[1]);
  const writes = new Set(of("write"));
  const suggests = of("suggest").filter((f) => !writes.has(f));
  const reads = of("read").filter((f) => !writes.has(f));
  const parts = [];
  if (writes.size) parts.push(`write ${and([...writes].map(family))}`);
  if (suggests.length) parts.push(`suggest changes to ${and([...new Set(suggests)].map(family))}`);
  if (reads.length) parts.push(`read ${and([...new Set(reads)].map(family))}`);
  if (scopes.includes("run:workflows")) parts.push("start workflows");
  if (scopes.includes("propose:workflows")) parts.push("suggest workflows");
  return parts.length ? and(parts) : "reach nothing";
}

// A writer's reach under its name in the form, from its token where the
// device list has it, else the server's own summary.
export function writerReach(writer: WorkflowWriter, devices: Device[]) {
  const device = devices.find((d) => d.id === writer.id);
  if (device?.kind !== "extension" && device?.scopes) return `can ${scopeWords(device.scopes)}`;
  if (device && device.kind !== "extension") return "can do everything";
  // The server's summary lists the first three scopes, then "and <n> more".
  if (/ more$/.test(writer.scopes)) return "";
  return `can ${scopeWords(writer.scopes.split(", "))}`;
}

// The read scopes a limited run lacks, as `unreached` in routes/workflows.rs.
const KINDS: [string, string][] = [
  ["notes", "notes"], ["tasks", "tasks"], ["projects", "projects"],
  ["calendar", "calendar events"], ["routines", "routines"], ["extensions", "extension records"]
];
export function unreachedKinds(scopes: string[], fetches: boolean, servers: boolean) {
  const lost = KINDS.filter(([f]) => !scopes.includes(`read:${f}`)).map(([, kind]) => kind);
  if (fetches) lost.push("web pages");
  if (servers) lost.push("remote MCP servers");
  return lost;
}

// Asked once before a client or a connected account may start a workflow
// with its whole reach. `unreached`: what a limited run it started went
// without (unreachedKinds).
export function confirmFullAccess(name: string, integration = false, unreached: string[] = []) {
  const gains = unreached.length ? ` Its runs can then also reach ${and(unreached)}.` : "";
  return confirm(`Give ${name} full access to this workflow?`, {
    body: (integration ? `Text in ${name} could steer the run.` : `Text ${name} writes could steer the run.`) + gains,
    action: "Allow",
    focusCancel: true
  });
}

// The connected accounts whose syncs start limited runs, with the record
// each one writes, as `PROVIDERS` and `synced_scopes` in routes/workflows.rs.
const SYNCED: Record<string, string> = { todoist: "Task", slack: "Task", google_calendar: "CalendarEvent" };

// The scopes a run that a connected account's sync started is held to.
export function syncedScopes(provider: string) {
  const family = SYNCED[provider] === "Task" ? "tasks" : SYNCED[provider] === "CalendarEvent" ? "calendar" : null;
  return family ? [`read:${family}`, `write:${family}`] : [];
}

// The connected accounts that could start a workflow with these starts:
// those whose record a change start watches.
export function integrationStarters(providers: Provider[], starts: WorkflowStart[]) {
  const watched = new Set(starts.filter((s) => s.kind === "change").map((s) => s.on_record));
  return providers.filter((p) => p.connection && watched.has(SYNCED[p.provider]));
}
