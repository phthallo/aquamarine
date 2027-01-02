import type { Store } from "./store";
import type { Member, Parsed } from "./types";
import { fmtDay, fmtMinutes } from "./format";
import { firstMeeting, parseRule } from "./recurrence";
import { repeatLabel } from "./repeat";
import { PRIORITIES } from "./task_choices";
import { intent_line, intent_readings, workflows_named } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded, wasmReady } from "./wasm";
import { dateOrder, type DateOrder } from "./date_phrases";
import { dayOf, instant } from "./zone";
import { byPosition } from "./store/shared";

// What a line typed into the composer could be for, read by the server's
// parser (crates/aquamarine-core/src/dates/intent.rs) built as WebAssembly,
// so the device reads a line as `/parse` does without sending it. Each
// reading has a score from 0 to 100, highest first; the task reading is
// always one of them. Days and times are on the workspace's wall clock.
export interface IntentTask {
  title: string;
  due_on: string | null;
  // YYYY-MM-DDTHH:MM on the wall clock.
  scheduled_at: string | null;
  duration_minutes: number | null;
  priority: number;
  tags: string[];
  project_id: string | null;
  recurrence: string | null;
  location: string | null;
  // The sentences of the line that aren't the title.
  notes?: string;
}

export type TaskFilterReading = {
  record: "tasks" | "events" | "notes";
  status: "open" | "all" | "inbox" | "planned" | "done";
  tag: string | null;
  project_id: string | null;
  from: string | null;
  to: string | null;
  priority: number;
  text: string | null;
};

export type WorkflowStart =
  | { kind: "schedule"; days: string; run_at: string | null }
  | { kind: "interval"; every_hours: number }
  | { kind: "change"; on_record: "Task" | "CalendarEvent" | "Page"; on_action: "created" | "updated" | "deleted" | "completed" };

export interface IntentEvent {
  title: string;
  date: string | null;
  time: string | null;
  duration_minutes: number | null;
  repeat: string | null;
  location: string | null;
  tags: string[];
  project_id: string | null;
  notes?: string;
}

export type Intent =
  // `parts`: the words of each task, when one line gives several.
  | { kind: "task"; tasks: IntentTask[]; parts?: string[] }
  | ({ kind: "event" } & IntentEvent)
  // One line that gives several events, and the words of each.
  | { kind: "events"; events: IntentEvent[]; parts: string[] }
  | { kind: "routine"; name: string; days: string | null; time: string | null; steps: { name: string; minutes: number | null }[] }
  | { kind: "workflow"; start: WorkflowStart; instructions: string }
  | ({ kind: "filter" } & TaskFilterReading)
  | { kind: "bulk_move"; filter: TaskFilterReading; to_due_on: string | null; to_project_id: string | null; shift_days: number | null }
  // A request to the assistant without a question mark, or a line that says
  // something existing changed.
  | { kind: "ask" }
  // An event with something else written after it.
  | { kind: "journal" };

export type Reading = Intent & { score: number };

// What a line is read against: today in the workspace's zone, its date
// order and its active projects.
export interface ReadContext {
  today: string;
  order: DateOrder;
  projects: { id: string; name: string; keyword: string | null; other_names: string[] }[];
  // Unset: the device's zone, as elsewhere in the app.
  zone?: string | undefined;
}

export function readContext(store: Store): ReadContext {
  const zone = store.timezone;
  const projects = [...store.projects.values()].filter((p) => !p.archived_at).sort(byPosition).map((p) => ({ id: p.id, name: p.name, keyword: p.keyword ?? null, other_names: p.other_names ?? [] }));
  return { today: dayOf(new Date(), zone), order: dateOrder(store.pref("date_format")), projects, zone };
}

// The readings of `text`, or none until the WebAssembly has loaded. `on` is
// the day of the page it was typed on, null for today's: a task or an event
// that names no day is on that day.
export function readingsOf(text: string, cx: ReadContext, on: string | null = null): Reading[] {
  if (!wasmLoaded()) return [];
  return JSON.parse(intent_readings(text, cx.today, cx.order ?? "", JSON.stringify(cx.projects), on ?? ""));
}

// The readings of one line kept whole: with a task box, the core reads no
// more than one task in it.
export function readingsWhole(line: string, cx: ReadContext, on: string | null = null): Reading[] {
  const read = readingsOf(line, cx, on);
  return read.some((r) => r.kind === "task" && r.parts) ? readingsOf(`- [ ] ${line}`, cx, on) : read;
}

// The workflows a line names, as places in `names` (dates/run_line.rs), and
// whether the line only asks to start the one it names, or says more.
export function workflowsNamed(line: string, names: string[]): { command: boolean; more: boolean; found: number[] } {
  if (!names.length || !wasmLoaded()) return { command: false, more: false, found: [] };
  return JSON.parse(workflows_named(line, JSON.stringify(names)));
}

// The readings `/parse` answers for a line: a member's "@name" is taken out
// first, as for a task.
export async function readings(store: Store, line: string): Promise<Reading[]> {
  await wasmReady;
  return readingsOf(takeMember(line, store.assignable)?.title ?? line, readContext(store));
}

// `/parse` on the device: one line read as a task, or with kind "event" as
// an event's title, with the same fields the server answers. A member's
// "@name" in a task line assigns them first, as on the server. `skipped_day`
// is the day an event would start on if a clock change didn't skip its time.
// `today`: the day that its words count from, when it was written on another.
export async function parseLine(store: Store, line: string, kind?: "event", today?: string): Promise<Parsed & { skipped_day?: string }> {
  await wasmReady;
  const cx = { ...readContext(store), ...(today && { today }) };
  const named = kind ? null : takeMember(line, store.assignable);
  const read = JSON.parse(intent_line(named?.title ?? line, cx.today, cx.order ?? "", JSON.stringify(cx.projects), kind ?? "task"));
  if (read.repeat && read.scheduled_at) {
    const [first] = firstMeeting(parseRule(read.repeat)!, read.scheduled_at, read.scheduled_at, cx.zone);
    if (first !== read.scheduled_at) Object.assign(read, { scheduled_at: first, due_on: first.slice(0, 10), skipped_day: read.scheduled_at.slice(0, 10) });
  }
  const parsed: Parsed & { skipped_day?: string } ={ ...read, scheduled_at: toInstant(read.scheduled_at, cx.zone) };
  if (!kind) parsed.assignee_id = named?.member.user_id ?? null;
  return parsed;
}

function toInstant(wall: string | null, zone?: string) {
  if (!wall) return null;
  const [day, time] = wall.split("T");
  const [hour, minute] = time.split(":").map(Number);
  return instant(day, hour, minute, zone).toISOString();
}

// A task line typed without the AI: "- [ ] call mum", "[ ] call mum".
export const TASK_LINE = /^\s*(?:-\s*)?\[\s?\]\s+(.+)$/;
const BOX_LINE = /^\s*(?:-\s*)?\[[\sxX]?\](?:\s|$)/;

// The server counts it too (agent.rs checkbox_lines).
const indentOf = (line: string) => [...line.match(/^\s*/)![0]].reduce((n, c) => n + (c === "\t" ? 4 : 1), 0);

// The task lines of `text`. `under` is the place in the answer of the task
// that a line is a subtask of: the topmost it is indented under. A ticked or
// empty box makes no task, and the lines under it are not the task's above it.
export function taskLinesOf(text: string) {
  const made: { text: string; under: number | null }[] = [];
  const open: { indent: number; top: number | null }[] = [];
  for (const line of text.split("\n")) {
    if (!BOX_LINE.test(line)) continue;
    const words = line.trim().match(TASK_LINE)?.[1];
    const indent = indentOf(line);
    while (open.length && open[open.length - 1].indent >= indent) open.pop();
    const under = open[open.length - 1]?.top ?? null;
    open.push({ indent, top: under ?? (words ? made.length : null) });
    if (words) made.push({ text: words, under });
  }
  return made;
}

// `text` trimmed. That takes the first line's indent, so the boxes beside it
// lose theirs too, or they would be under it.
export function trimEntry(text: string) {
  if (!BOX_LINE.test(text.trimStart())) return text.trim();
  let least = Infinity;
  return text.split("\n").map((line) => {
    if (!BOX_LINE.test(line)) return line;
    const indent = indentOf(line);
    least = Math.min(least, indent);
    return least ? " ".repeat(indent - least) + line.trimStart() : line;
  }).join("\n").trim();
}

// A checkbox line for a task. A title saved with a box of its own, as
// captures once kept "[ ] milk", gets no second one.
export function checkboxLine(title: string, done: boolean) {
  return `- [${done ? "x" : " "}] ${title.replace(/^\s*(?:(?:[-*+]\s+)?\[[ xX]\]\s+)+/, "")}`;
}

// The task text of the line the caret is on, or null when that line is
// not a task line.
export function taskAtCaret(text: string, caret: number) {
  const start = caret === 0 ? 0 : text.lastIndexOf("\n", caret - 1) + 1;
  const end = text.indexOf("\n", caret);
  const line = text.slice(start, end < 0 ? text.length : end);
  return line.match(TASK_LINE)?.[1].trim() || null;
}

// The device's copy of the server's "@name" rule (`captures::take_member`),
// for when a draft may not be sent to be parsed: lower case, without accents.
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const MENTION = /(^|\s)@([\p{L}\p{N}][\p{L}\p{N}_'’-]*)(?:[ \t]+([\p{L}\p{N}][\p{L}\p{N}_'’-]*))?/gu;

// The member or agent an "@name" in `line` names, and the line without it.
// A full name wins over a first name, and a first name two of them share
// names nobody. Only a workspace with someone besides you has anyone to name.
// `at` is where in the title the name stood, and `said` is the "@name".
type Named = Pick<Member, "user_id" | "name">;
export function takeMember(line: string, members: readonly Named[]): { title: string; member: Named; at: number; said: string } | null {
  if (members.length < 2) return null;
  const named = (name: string) => {
    const only = (found: readonly Named[]) => (found.length === 1 ? found[0] : undefined);
    const words = (m: Named) => m.name.trim().split(/\s+/);
    return only(members.filter((m) => fold(words(m).join(" ")) === fold(name)))
      ?? only(members.filter((m) => fold(words(m)[0] ?? "") === fold(name)));
  };
  for (const match of line.matchAll(MENTION)) {
    const [whole, , first, second] = match;
    const tries: [string, string][] = second ? [[`${first} ${second}`, whole], [first!, whole.slice(0, whole.indexOf(first!) + first!.length)]] : [[first!, whole]];
    const found = tries.map(([name, text]) => [named(name), text] as const).find(([member]) => member);
    if (!found) continue;
    const [member, text] = found;
    const squeeze = (s: string) => s.replace(/\s{2,}/g, " ").trim();
    const before = line.slice(0, match.index);
    const title = squeeze(before + line.slice(match.index + text.length));
    // A line of only the name is a task called that name.
    if (title) return { title, member: member!, at: squeeze(before).length, said: text.trim() };
  }
  return null;
}

// What the rule-based parser read from a task line, as the parts of one line:
// "Task", the title, then the time and the other fields it found.
export function describeParsed(store: Store, parsed: Parsed) {
  const today = store.today?.date || "";
  const parts = ["Task", parsed.title];
  if (parsed.scheduled_at) parts.push(`${fmtDay(parsed.due_on || today, today)} ${store.clock(parsed.scheduled_at)}`);
  else if (parsed.due_on) parts.push(fmtDay(parsed.due_on, today));
  if (parsed.duration_minutes) parts.push(fmtMinutes(parsed.duration_minutes));
  if (parsed.recurrence) parts.push(repeatLabel(parsed.recurrence, today));
  if (parsed.location) parts.push(`@ ${parsed.location}`);
  parts.push(...parsed.tags.map((t) => `#${t}`));
  const project = parsed.project_id ? store.projects.get(parsed.project_id) : undefined;
  if (project) parts.push(project.name);
  if (parsed.priority > 0 && PRIORITIES[parsed.priority]) parts.push(PRIORITIES[parsed.priority][1]);
  const assignee = store.memberName(parsed.assignee_id);
  if (assignee) parts.push(`For ${assignee}`);
  if (parsed.notes) parts.push(parsed.notes);
  return parts;
}
