// What an entry's changes came to, as the words of a row for each record.
import { CalendarDays, CircleCheck, FileText, Folder, Plug, Puzzle, User, Workflow } from "lucide-solid";
import { itemLabel, summaryText, targetOf } from "../ai_session";
import { changeDetail, newField, shownFields } from "../change_detail";
import { doneWords, quoted } from "../done_words";
import { fmtMinutes, noteTitle } from "../format";
import { closedWord, eventTimesOf, taskWhen } from "../result_words";
import type { Store } from "../store";
import { PRIORITIES } from "../task_choices";
import type { AiAction, CalendarEvent, Task } from "../types";
import type { ResultIcon } from "../ui/result-row";
import { stateOf } from "./ai_bar";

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
  if (kind) return { task: CircleCheck, event: CalendarDays, page: FileText }[kind];
  if (action!.remote) return Plug;
  const [of] = action!.tool.split("_");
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
    if (old.starts_at) {
      // A repeating event's times are read for its whole series.
      const then = eventTimesOf(store, { ...event, ...old, recurrence: null } as CalendarEvent);
      if (then !== eventTimesOf(store, { ...event, recurrence: null })) was.push(then);
    }
  }
  return { icon, name, state: state || (created ? "Added" : did(store, applied, name)), was: was.filter(Boolean) };
}
