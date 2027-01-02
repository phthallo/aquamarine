// What an entry's changes came to, as the words of a row for each record.
import { CalendarDays, CircleCheck, FileText, Folder, Plug, Puzzle, User, Workflow } from "lucide-solid";
import { CORE, itemLabel, kindsOf, movesShown, pastOf, summaryText, targetOf } from "../ai_session";
import { changeDetail, changedFields, clockOf, newField, shownFields } from "../change_detail";
import { doneWords, quoted } from "../done_words";
import { fmtDay, fmtMinutes, noteTitle, titleDay, workspaceTimeOfDay } from "../format";
import { closedWord, eventTimesOf, taskWhen } from "../result_words";
import type { Store } from "../store";
import { PRIORITIES } from "../task_choices";
import { askedLine } from "./ai_args";
import type { AiAction, CalendarEvent, Moves, Task } from "../types";
import type { ResultIcon } from "../ui/result-row";

// The changes that one record got, oldest first.
export interface Made { key: string; kind: "task" | "event" | "page" | null; id: string; actions: AiAction[] }
export interface Words { icon: ResultIcon; name: string; state?: string; was?: string[]; note?: string; tone?: "off" }

const str = (value: unknown) => (typeof value === "string" ? value : "");

// Changes of one record go in one row. One that names no record has its own.
export function madeOf(store: Store, actions: AiAction[]): Made[] {
  const rows = new Map<string, Made>();
  for (const action of actions) {
    const target = targetOf(action);
    const id = store.serverId(target?.id || (!action.remote && (str(action.arguments.id) || action.created_id || action.result?.id)) || "");
    const kind = target?.kind ?? null;
    const key = id ? `${kind ?? action.tool.split("_")[0]}:${id}` : action.id;
    const row = rows.get(key) ?? { key, kind, id, actions: [] };
    row.actions.push(action);
    rows.set(key, row);
  }
  return [...rows.values()];
}

// The value that each of `keys` had before the first of the changes that set
// it. Null where it had none, and left out where nobody knows.
function before(actions: AiAction[], keys: string[]) {
  const out: Record<string, unknown> = {};
  if (actions.some((a) => a.tool.endsWith("_create"))) return out;
  // An older server doesn't say.
  if (!actions.some((a) => a.was)) return out;
  for (const key of keys) {
    const first = actions.find((a) => a.was?.[key] !== undefined || key in a.arguments);
    if (first) out[key] = first.was?.[key] ?? null;
  }
  return out;
}

const sets = (actions: AiAction[]) => [...new Set(actions.flatMap((a) => shownFields(a.arguments).map(([key]) => key)))];
const TIMES = new Set(["title", "due_on", "scheduled_at", "starts_at", "ends_at", "all_day", "recurrence", "timezone", "this_one_only"]);

// The other fields that the changes set, as the record has them now.
function others(store: Store, record: Task | CalendarEvent, actions: AiAction[]) {
  const now = record as unknown as Record<string, unknown>;
  const changed = actions.filter((a) => !a.tool.endsWith("_create"));
  return sets(changed).filter((key) => !TIMES.has(key)).map((key) => newField(store, key, now[key === "assignee" ? "assignee_id" : key])).filter(Boolean);
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

// The word for a change that is done, none where its own words say so.
const stateOf = (action: AiAction) => (action.status !== "applied" || doneWords(action) ? "" : capital(pastOf(action)));
const joined = (parts: string[]) => capital(parts.filter(Boolean).join(", "));

// What the changes did, where the record has no state to show.
function did(store: Store, actions: AiAction[], name: string): string {
  const said = actions.map((action) => {
    const words = doneWords(action);
    if (words) {
      // "Added to" the record that the row names.
      const own = words.name === name ? words.lead.replace(/ (?:to|from|in|into|of|under|on|with)$/, "") : `${words.lead} ${words.name}`;
      return `${own}${words.rest}`;
    }
    const detail = changeDetail(store, action).join(", ");
    return [stateOf(action), detail].filter(Boolean).join(": ");
  });
  const each = [...new Set(said.filter(Boolean))];
  return each.length > 2 ? `${actions.length} changes` : joined(each.map((text, i) => (i ? text.charAt(0).toLowerCase() + text.slice(1) : text)));
}

function iconOf({ kind, actions: [action] }: Made): ResultIcon {
  if (!kind && action!.remote) return Plug;
  const [of] = action!.tool.split("_");
  const known = { tasks: CircleCheck, events: CalendarDays, notes: FileText }[kind ? `${kind === "page" ? "note" : kind}s` : of!];
  if (known) return known;
  return of === "people" ? User : of === "projects" ? Folder : of === "workflows" || of === "routines" ? Workflow : Puzzle;
}

// `record`: as it is stored now, null once deleted, undefined while this
// device doesn't know.
export function wordsOf(store: Store, made: Made, record: Task | CalendarEvent | null | undefined): Words {
  const icon = iconOf(made), last = made.actions.at(-1)!;
  const page = made.kind === "page" ? store.pages.get(made.id) : undefined;
  const title = str(made.actions.filter((a) => str(a.arguments.title)).at(-1)?.arguments.title);
  const named = last.remote || last.moves ? "" : quoted(summaryText(last))?.name;
  const name = page?.locked ? "Encrypted note" : page ? noteTitle(page) : record?.title || (made.kind ? title : "") || named || (last.remote || last.moves ? summaryText(last) : itemLabel(last)) || "Untitled";
  const applied = made.actions.filter((a) => a.status === "applied");
  if (!applied.length) return { icon, name, note: "Undone", tone: "off" };
  if (made.kind !== "task" && made.kind !== "event") return { icon, name, state: did(store, applied, name) };
  if (record === null) return { icon, name, state: "Deleted" };
  // Until it is known: what the change says.
  if (!record) return { icon, name, state: joined(changeDetail(store, last)) || did(store, applied, name) };
  const was: string[] = [], created = applied.some((a) => a.tool.endsWith("_create"));
  let when: string, state: string;
  if (made.kind === "task") {
    const task = record as Task, old = before(applied, ["due_on", "scheduled_at", "duration_minutes", "priority"]);
    when = taskWhen(store, task);
    state = joined([closedWord(task) || (task.paused_at ? "Paused" : ""), closedWord(task) ? "" : when, ...others(store, task, applied)]);
    if ("due_on" in old || "scheduled_at" in old) {
      const then = taskWhen(store, { ...task, ...old } as Task);
      if (then && then !== when) was.push(when.startsWith("Due ") ? capital(then.replace(/^Due /, "")) : then);
    }
    if (old.duration_minutes && old.duration_minutes !== task.duration_minutes) was.push(fmtMinutes(Number(old.duration_minutes)));
    if (old.priority && old.priority !== task.priority) was.push(PRIORITIES[Number(old.priority)]?.[1] ?? "");
  } else {
    const event = record as CalendarEvent, old = before(applied, ["starts_at", "ends_at", "all_day"]);
    when = eventTimesOf(store, event);
    state = joined([when, ...others(store, event, applied)]);
    if (last.moves) was.push(...movedWords(store, last.moves).was);
    if (old.starts_at) {
      // A repeating event's times are read for its whole series.
      const then = eventTimesOf(store, { ...event, ...old, recurrence: null } as CalendarEvent);
      if (then !== eventTimesOf(store, { ...event, recurrence: null })) was.push(then);
    }
  }
  return { icon, name, state: state || (created ? "Added" : did(store, applied, name)), was: was.filter(Boolean) };
}

// A change's own words without the name they quote: "Add entries: “Decisions”".
function without(text: string, name: string) {
  const at = text.indexOf(`“${name}”`);
  if (at < 0) return text === name ? "" : text;
  const before = text.slice(0, at).trim().replace(/ (?:to|in|into|from|of|under|on|with)$/, ""), after = text.slice(at + name.length + 2);
  return `${before}${after}`.trim().replace(/[:,]$/, "");
}

// The name of what a change is about, from the change's own fields, else from
// the server's words.
function nameOf(store: Store, action: AiAction) {
  const { tool, remote, moves } = action, args = action.arguments ?? {}, target = targetOf(action);
  const server = `${action.server}: `;
  const text = remote && action.summary.startsWith(server) ? capital(action.summary.slice(server.length)) : summaryText(action);
  const said = quoted(text)?.name;
  if (moves) return { text, name: moves.title || str(args.title) || "An event" };
  // A line that is asked about is the question's own.
  if (!remote && target && !askedLine(action)) {
    const page = target.kind === "page" ? store.pages.get(store.serverId(target.id)) ?? store.pages.get(target.id) : undefined;
    if (page) return { text, name: page.locked ? "Encrypted note" : noteTitle(page), said };
    const record = target.kind === "task" ? store.knownTask(store.serverId(target.id)) : target.kind === "event" ? store.eventNow(store.serverId(target.id)) : undefined;
    if (record?.title) return { text, name: record.title, said };
  }
  const title = !remote && /_(create|upsert)$/.test(tool) ? str(args.title).trim() || str(args.name).trim() : "";
  // A record without a name is called by its day.
  const dayOnly = !(tool in CORE) && !!titleDay(quoted(action.summary)?.name ?? "");
  return { text, name: title ? noteTitle({ title }) : (!dayOnly && said) || itemLabel(remote ? { ...action, summary: text } : action) || "Untitled", said };
}

// A moved date of a repeating event: the day it gets, and the one it had.
function movedWords(store: Store, moves: Moves) {
  const { from, to, at, was, all_day, until } = movesShown(moves), { today } = clockOf(store);
  const day = (ymd: string) => fmtDay(ymd, today);
  const span = (times: string[]) => times.map((time) => workspaceTimeOfDay(time)).join(" – ") || "all day";
  const times = at ? span(at) : all_day ? "all day" : "";
  return { state: joined([day(to), times, until ? `until ${day(until)}` : ""]), was: from === to && !was ? [] : [joined([day(from), was ? span(was) : ""])] };
}

// What a waiting change would leave: its name and, under it, the value, with
// the one it takes the place of. `mixed`: it stands among changes of another
// kind, so a new record says that it is one. `leaveOut`: fields that the row
// shows itself, before these words. `above`: fields that stand over the set.
// `before`: the event, where this device doesn't hold it.
export interface Wording { mixed?: boolean | undefined; leaveOut?: string[] | undefined; above?: string[] | undefined; before?: CalendarEvent | undefined }
export function waitingWords(store: Store, action: AiAction, { mixed, leaveOut = [], above = [], before }: Wording = {}): Words {
  const icon = iconOf({ key: "", kind: targetOf(action)?.kind ?? null, id: "", actions: [action] });
  const { text, name, said } = nameOf(store, action);
  if (action.moves) return { icon, name, ...movedWords(store, action.moves) };
  const [{ verb, noun }] = kindsOf([action]) as [ReturnType<typeof kindsOf>[number]];
  const own = without(text, text.includes(`“${name}”`) ? name : said ?? name);
  if (action.remote) return { icon, name, note: own ? `${own} in ${action.server || "another service"}` : `In ${action.server || "another service"}` };
  const fields = changedFields(store, action, before);
  if (fields?.length) {
    const was = fields.filter((f) => f.from && f.from !== "none").map((f) => (fields.length > 1 ? [f.label, f.from].filter(Boolean).join(" ") : capital(f.from)));
    const now = joined(fields.map((f) => [f.label, f.to].filter(Boolean).join(" ")));
    return was.length ? { icon, name, state: now, was } : { icon, name, note: now };
  }
  const detail = changeDetail(store, action, [...leaveOut, ...above]).join(", ");
  if (leaveOut.length) return { icon, name, note: [mixed && `new ${noun}`, detail].filter(Boolean).join(", ") };
  if (verb === "Add" && action.tool.endsWith("_create")) {
    if (above.length && !mixed && !detail) return { icon, name };
    return { icon, name, note: mixed || !detail ? joined([`New ${noun}`, detail && small(detail)]) : capital(detail) };
  }
  // "Delete", where its icon says of what.
  return { icon, name, note: joined([own === `${verb} ${noun}` && /^(task|event|note|project)$/.test(noun) ? verb : own, detail && small(detail)]) };
}

// A change as it stands, in the words of its row.
export function changeWords(store: Store, action: AiAction, wording: Wording = {}): Words {
  const waiting = waitingWords(store, action, wording), { icon, name } = waiting;
  const off = (note: string): Words => ({ icon, name, note, tone: "off" });
  switch (action.status) {
    case "proposed": case "tried": return waiting;
    case "rejected": return off(askedLine(action) ? "Kept" : "Dismissed");
    case "undone": return off("Undone");
    case "replaced": return off("Replaced");
    case "failed": return { icon, name, note: "Failed" };
    default: {
      if (action.remote) return { icon, name, state: `Sent to ${action.server || "another service"}` };
      const [made] = madeOf(store, [{ ...action, status: "applied" }]) as [Made];
      const words = wordsOf(store, made, made.kind === "task" ? store.knownTask(made.id) : made.kind === "event" ? store.eventNow(made.id) : undefined);
      return made.kind ? words : { ...words, name };
    }
  }
}
