// The words of a change and of a set of changes in Needs you. Only code that
// loads after the first screen uses them.
import type { Store } from "./store";
import type { AiAction } from "./types";
import { eventTimes, nextTimes, serverDay } from "./event_times";
import { allDayDays, dayOf } from "./zone";
import { extensionTitle, kindsOf, kindSummary, summaryText, titleDate } from "./ai_session";
import { noteTitle } from "./format";
import { fieldWord } from "./field_labels";

// A set's title in Needs you: the change itself for one; "Check N changes
// to <note>" when every change is to one note, or "… in <service>" to one
// service; "Add 2 tasks and 1 event" when every change adds; else the
// changes by kind.
export function setTitle(store: Store, actions: AiAction[]): string {
  const [first] = actions;
  if (actions.length === 1) return oneTitle(store, first);
  const check = `Check ${actions.length} changes`;
  if (first.remote && first.server && actions.every((a) => a.remote && a.server === first.server)) return `${check} in ${first.server}`;
  const note = noteOf(first);
  if (note && actions.every((a) => noteOf(a) === note)) {
    const page = store.pages.get(note) ?? [...store.pages.values()].find((p) => store.serverId(p.id) === note);
    return `${check} to ${page ? noteTitle(page) : "a note"}`;
  }
  const kinds = kindsOf(actions);
  if (kinds.some((k) => k.verb !== "Add")) return kindSummary(actions, false, ", ");
  const parts = kinds.map((k) => `${k.n} ${k.n === 1 ? k.noun : k.many}`);
  const last = parts.pop();
  return `Add ${parts.length ? `${parts.join(", ")} and ` : ""}${last}`;
}

// "Claude wants to complete 26 more tasks", over the changes of a client that
// is over its limit; of more than one kind, "… wants to make 5 more changes:
// add 4 tasks and delete an event".
export function burstTitle(actions: AiAction[]): string {
  const n = actions.length;
  const wants = `${actions[0].client} wants to`;
  const kinds = kindsOf(actions);
  const [kind] = kinds;
  const known = kinds.every((k) => k.verb !== "Accept");
  if (known && kind.n === n) return `${wants} ${kind.verb.toLowerCase()} ${n} more ${n === 1 ? kind.noun : kind.many}`;
  const what = kindSummary(actions);
  return `${wants} make ${n} more ${n === 1 ? "change" : "changes"}${known ? `: ${what.charAt(0).toLowerCase()}${what.slice(1)}` : ""}`;
}

// A talk a workflow found in a note, such as People pages' "Maya Chen ·
// last talked about: budget, 18 Dec": one row each, not a change set. An
// added one leaves; Activity keeps its Undo.
export const isTalk = (a: AiAction) => a.tool === "people_log_interaction" && !!a.workflow_name;

// The summaries of these start with a name: "Linear: create issue “Bug”",
// "Sprint planner · dismissed 5 times in 14 days", "Reading list: add “Dune”".
function oneTitle(store: Store, action: AiAction): string {
  if (isTalk(action)) return summaryText(action);
  if (action.remote && action.server && action.summary.startsWith(`${action.server}: `)) {
    const text = action.summary.slice(action.server.length + 2);
    return `${text.charAt(0).toUpperCase()}${text.slice(1)} in ${action.server}`;
  }
  const tuned = tuning(action);
  return tuned ? `Change the instructions of “${tuned.name}”` : extensionTitle(action) ?? changeLine(store, action);
}

// The workflow a tuning proposal is for, and why it was made.
export function tuning(action: AiAction): { name: string; reason: string } | null {
  const [, name, reason] = (action.tool === "workflows_tune" && action.summary.match(/^(.+) · dismissed (\d+ times in \d+ days)$/)) || [];
  return name ? { name, reason: `Dismissed ${reason}` } : null;
}

// A change's line in Needs you. The server's summary of an update names
// the fields only ("Change task “Venue walkthrough”: due on"), so two
// merged changes read alike; this adds the new values from the arguments:
// "…: due Mon 21 Dec, priority". A change of the date alone reads "Move
// “Venue walkthrough” to Mon 21 Dec". A repeating event's names its next
// day and its repeat. The server words the Android widget and notifications
// the same (routes/ai/change_titles.rs). Any other summary, or one whose field
// list isn't the server's (such as a sealed change's), stays as it is.
const UPDATES = new Set(["tasks_update", "events_update", "projects_update"]);
const DAYS: Record<string, string> = { __proto__: null as never, due_on: "due", scheduled_on: "scheduled" };
const TIMES: Record<string, string> = { __proto__: null as never, starts_at: "starts", ends_at: "ends" };
const REPEAT = "repeat";
export function changeLine(store: Store, action: AiAction): string {
  const text = summaryText(action);
  if (action.moves) return text;
  const args = action.arguments ?? {};
  // The summary of a new all-day event has its days without a year, or a time
  // in one stored when it still gave that.
  if (action.tool === "events_create") {
    const times = eventTimes(store, action);
    if (!times.start || !times.allDay) return text;
    const { first, last } = daysOf(times);
    const days = first === last ? `on ${titleDate(first)}` : `from ${titleDate(first)} to ${titleDate(last)}`;
    return text.replace(/” (at|on|from) [^”,]*(?=[^”]*$)/, `” ${days}`);
  }
  // The server lists the fields in key order (a serde_json map).
  const keys = Object.keys(args).filter((k) => k !== "id").sort();
  if (!UPDATES.has(action.tool) || !keys.length) return text;
  const named = keys.map((k) => (k === "title" ? titleTo(args.title) : fieldWord(k))).join(", ");
  if (!text.endsWith(`: ${named}`)) return text;
  const times = keys.some((k) => TIMES[k]) ? nextTimes(store, action) : undefined;
  if (times === null) return text;
  const fields = times?.repeat ? keys.filter((k) => k !== "recurrence") : keys;
  const day = movedTo(store, action, fields, times?.start);
  if (day) return `Move ${text.slice(0, -named.length - 2).replace(/^Change (task |event )?/, "")} to ${[titleDate(day), times?.repeat].filter(Boolean).join(", ")}`;
  // An event's start reads before its end, and its repeat after both.
  const place = (k: string) => (k === "starts_at" ? "ends_at" : k === "ends_at" ? "ends_at_" : k === REPEAT ? "ends_at__" : k);
  const shown = [...fields, ...(times?.repeat ? [REPEAT] : [])].sort((a, b) => (place(a) < place(b) ? -1 : 1));
  return text.slice(0, text.length - named.length) + shown.map((k) => (k === REPEAT ? times!.repeat : fieldValue(store, action, k, times))).join(", ");
}

// The day a change moves a task's due date or an event to, when it changes
// nothing else. An event's move names both its times, so its clock times and
// length must be the ones this device has for it. `next`: when it starts next.
function movedTo(store: Store, action: AiAction, keys: string[], next?: Date | null): string | null {
  const { due_on } = action.arguments;
  if (action.tool === "tasks_update") return keys.length === 1 ? serverDay(due_on) : null;
  if (action.tool !== "events_update" || keys.join() !== "ends_at,starts_at") return null;
  const to = eventTimes(store, action);
  const from = eventTimes(store, { ...action, arguments: { id: action.arguments.id } });
  if (!to.start || !to.end || !from.start || !from.end) return null;
  if (to.allDay !== from.allDay || lengthOf(to) !== lengthOf(from)) return null;
  const zone = to.allDay ? to.zone : store.timezone;
  const sameClock = to.allDay || store.clock(to.start.toISOString()) === store.clock(from.start.toISOString());
  return sameClock && dayOf(to.start, zone) !== dayOf(from.start, zone) ? dayOf(next ?? to.start, zone) : null;
}

// An all-day event's is its number of days, which a clock change can make
// longer or shorter.
function lengthOf(times: ReturnType<typeof eventTimes>): number {
  if (!times.allDay) return +times.end! - +times.start!;
  const { first, last } = daysOf(times);
  return Date.parse(last) - Date.parse(first);
}

// The first and last day of an all-day event.
const daysOf = ({ start, end, zone }: ReturnType<typeof eventTimes>) => allDayDays(start!.toISOString(), end!.toISOString(), zone);

function fieldValue(store: Store, action: AiAction, key: string, times?: ReturnType<typeof eventTimes>): string {
  const value = action.arguments[key];
  if (key === "title") return titleTo(value);
  const day = DAYS[key];
  if (day && value === null) return `no ${day} date`;
  const date = day && serverDay(value);
  if (date) return `${day} ${titleDate(date)}`;
  if (TIMES[key] && times && typeof value === "string") {
    const { start, end, allDay, zone } = times;
    const at = key === "starts_at" ? start : end;
    // An all-day event ends at the midnight after its last day, which is its
    // first when its end is before that.
    const on = at && dayOf(allDay && at === end ? new Date(Math.max(at.getTime() - 1, start?.getTime() ?? 0)) : at, allDay ? zone : store.timezone);
    if (on) return `${TIMES[key]} ${titleDate(on)}${allDay ? "" : ` ${store.clock(at.toISOString())}`}`;
  }
  // Other values are codes, ids or text that read badly on one line.
  return fieldWord(key);
}

// The model can send any JSON for a title; the server writes an object as JSON.
const titleTo = (value: unknown) => `title to “${typeof value === "object" ? JSON.stringify(value) : value}”`;

// The note a change writes to. A new task's page_id is only its link.
function noteOf(action: AiAction): string | null {
  const id = !action.remote && action.tool.startsWith("notes_") ? action.arguments?.id : null;
  return typeof id === "string" ? id : null;
}
