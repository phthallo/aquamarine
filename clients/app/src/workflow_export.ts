// Workflow history and files (plan W8). A version's `settings` is the
// workflow as the server answered it, without its run state
// (`routes/workflow_versions.rs`); restoring one saves those settings. A file
// holds workflows in the shape of a manifest's `workflows` (F9), with their
// starts and conditions in full beside the one `trigger` a manifest takes.
import type { Workflow, WorkflowAttrs, WorkflowStart, WorkflowStep } from "./types";

export interface WorkflowVersion { id: string; replaced_at: string; settings: Record<string, unknown> }

// Keys of an answered workflow that are its state, as the server leaves them out.
const STATE = new Set([
  "id", "enabled", "warning", "next_run_at", "failures", "may_loop", "last_run", "waiting", "device_context",
  "waiting_for_device", "due", "writers", "full_access_clients", "full_access_integrations", "key", "conditions_gone",
  "proposed_by", "proposed_saves", "proposed_fetches", "extension"
]);

export function settingsOf(workflow: Workflow | Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(workflow)) {
    if (STATE.has(key)) continue;
    out[key] = key === "starts" && Array.isArray(value)
      ? value.map((s: Record<string, unknown>) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== "id" && k !== "missing")))
      : value;
  }
  return out;
}

// The keys whose values differ, in the order the form shows them.
const ORDER = ["name", "instructions", "tool", "tool_arguments", "steps", "starts", "conditions", "saves", "save_after_read", "fetches", "remote_server_ids", "runs_on", "send_rules", "agent_id"];
export function changedKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k]));
  const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
  return keys.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(sorted(a ?? null)) === JSON.stringify(sorted(b ?? null));
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]));
  return v;
}

export const LABELS: Record<string, string> = {
  name: "Name", instructions: "Instructions", tool: "Tool", tool_arguments: "Tool settings", steps: "Steps",
  saves: "Saves without asking", save_after_read: "Saves after reading encrypted notes",
  fetches: "Reads web pages", remote_server_ids: "Tool servers", runs_on: "Runs on", send_rules: "Send rules", agent_id: "Agent"
};

// Settings as lines a person reads, for the history's diff. `phrase`
// words the starts and conditions as the workflow's row does.
export function settingsText(settings: Record<string, unknown>, phrase: (s: Record<string, unknown>) => string): string {
  const out: string[] = [];
  let worded = false;
  for (const key of [...ORDER, ...Object.keys(settings).filter((k) => !ORDER.includes(k)).sort()]) {
    if (key === "starts" || key === "conditions") {
      if (!worded) out.push(`When: ${phrase(settings)}`);
      worded = true;
      continue;
    }
    const v = settings[key];
    if (v == null || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length)) continue;
    const label = LABELS[key] ?? key;
    if (typeof v === "boolean") out.push(`${label}: ${v ? "yes" : "no"}`);
    else if (typeof v === "string") out.push(v.includes("\n") ? `${label}:\n${v}` : `${label}: ${v}`);
    else out.push(`${label}: ${JSON.stringify(sorted(v), null, 2)}`);
  }
  return out.join("\n") + "\n";
}

// ---- Files ----

export const FILE_KIND = "aquamarine.workflows";

const TRIGGERS = new Set(["schedule", "interval", "change", "relative"]);

// A manifest id: a lowercase letter, then up to 30 letters, digits and underscores.
const slug = (name: string) => {
  const s = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 26).replace(/_+$/, "");
  return s || "workflow";
};

// One workflow as a manifest entry: the first start as its `trigger`, and
// every setting a save takes beside it. Remote servers and agents are left
// out: their ids belong to this workspace.
export function exportEntry(w: Workflow, taken = new Set<string>()): Record<string, unknown> {
  let id = slug(w.name);
  for (let n = 2; taken.has(id); n++) id = `${slug(w.name)}_${n}`;
  taken.add(id);
  const first = w.starts.find((s) => TRIGGERS.has(s.kind));
  const trigger = first ? {
    trigger: first.kind,
    ...(first.days != null && { days: first.days }),
    ...(first.run_at != null && { run_at: first.run_at }),
    ...(first.every_hours != null && { every_hours: first.every_hours }),
    ...(first.on_record != null && { on_record: first.on_record }),
    ...(first.on_action != null && { on_action: first.on_action }),
    ...(first.anchor != null && { anchor: first.anchor }),
    ...(first.offset_minutes != null && { offset_minutes: first.offset_minutes })
  } : { trigger: "manual" };
  const rest = settingsOf(w);
  delete rest.remote_server_ids;
  delete rest.agent_id;
  return { id, purpose: `run “${w.name}”`, ...rest, ...trigger, starts: rest.starts ?? [] };
}

export function exportFile(workflows: Workflow[]): string {
  const taken = new Set<string>();
  return `${JSON.stringify({ kind: FILE_KIND, version: 1, workflows: workflows.map((w) => exportEntry(w, taken)) }, null, 2)}\n`;
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

// The workflows a file describes, as new workflows to save, paused and
// asking first: a file's `saves` and `fetches` are not taken, as a
// proposal's are not, so the member turns them on after reading it. A
// manifest's `workflows` list, or a whole manifest, reads too.
export function importFile(raw: string): (WorkflowAttrs & { enabled: false })[] {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new Error("This file is not JSON."); }
  const list = Array.isArray(data) ? data : (data as { workflows?: unknown })?.workflows;
  if (!Array.isArray(list) || !list.length) throw new Error("This file has no workflows.");
  return list.map((entry: Record<string, unknown>, i) => {
    const name = text(entry?.name);
    if (!name) throw new Error(`Workflow ${i + 1} in this file has no name.`);
    const steps = Array.isArray(entry.steps) && entry.steps.length > 1 ? (entry.steps as WorkflowStep[]) : null;
    const tool = steps ? null : text(entry.tool);
    const instructions = steps || tool ? null : text(entry.instructions);
    if (!steps && !tool && !instructions) throw new Error(`“${name}” has neither instructions nor a tool.`);
    const starts = Array.isArray(entry.starts) ? (entry.starts as WorkflowStart[]) : startFromTrigger(entry);
    return {
      name: name.slice(0, 80),
      instructions,
      tool,
      tool_arguments: tool && entry.tool_arguments && typeof entry.tool_arguments === "object" ? (entry.tool_arguments as Record<string, unknown>) : null,
      ...(steps && { steps }),
      saves: false,
      fetches: false,
      remote_server_ids: [],
      starts: starts.map((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== "id" && k !== "missing")) as unknown as WorkflowStart),
      conditions: (entry.conditions as WorkflowAttrs["conditions"]) ?? null,
      ...(entry.runs_on === "device" || entry.runs_on === "server" ? { runs_on: entry.runs_on } : {}),
      enabled: false
    };
  });
}

function startFromTrigger(entry: Record<string, unknown>): WorkflowStart[] {
  const kind = entry.trigger;
  if (typeof kind !== "string" || !TRIGGERS.has(kind)) return [];
  const field = <T>(k: string) => (entry[k] ?? null) as T | null;
  const start: WorkflowStart = { kind: kind as WorkflowStart["kind"], days: field("days"), run_at: field("run_at"), every_hours: field("every_hours"), on_record: field("on_record"), on_action: field("on_action") };
  return [kind === "relative" ? { ...start, anchor: field("anchor"), offset_minutes: field("offset_minutes") } : start];
}
