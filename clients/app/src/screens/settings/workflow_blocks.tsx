import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { createStore, produce, unwrap, type SetStoreFunction } from "solid-js/store";
import { X } from "lucide-solid";
import type { Store } from "../../store";
import type { TagUse, Workflow, WorkflowBlocks, WorkflowCondition, WorkflowConditions, WorkflowRecordKind, WorkflowStart, WorkflowTrigger } from "../../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { fmtTime, noteTitle } from "../../format";
import { Field } from "./row";
import { Facts } from "~/ui/facts";

// The server's limits (routes/workflow_starts.rs, routes/workflow_conditions.rs).
// Clock conditions are not counted toward MAX_CONDITIONS.
const MAX_STARTS = 5;
const MAX_CONDITIONS = 8;
const MAX_GROUPS = 4;
const MAX_TEXT = 100;
const MAX_DAYS = 365;

const DAYS = [["MO", "Mon", "mon"], ["TU", "Tue", "tue"], ["WE", "Wed", "wed"], ["TH", "Thu", "thu"], ["FR", "Fri", "fri"], ["SA", "Sat", "sat"], ["SU", "Sun", "sun"]] as const;
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"];
const WEEKEND = ["sat", "sun"];

// The record kinds of a server that does not list them in `workflow_blocks`.
const RECORDS: WorkflowBlocks["records"] = [
  { record: "Task", label: "task", actions: ["created", "updated", "deleted"], sealed: false },
  { record: "CalendarEvent", label: "calendar event", actions: ["created", "updated", "deleted"], sealed: false },
  { record: "Page", label: "note", actions: ["created", "updated", "deleted"], sealed: false }
];
// Each action as a start names it, and as a verb for the outside-client warning.
const ACTIONS: Record<string, [string, string]> = {
  created: ["is added", "add"], updated: ["is changed", "change"], deleted: ["is deleted", "delete"], completed: ["is completed", "complete"], tagged: ["gets a tag", "tag"]
};
// The tag a change start waits for; "" while none is chosen.
const TAGGED = "tagged:";
const tagOf = (s: WorkflowStart) => (s.on_action?.startsWith(TAGGED) ? s.on_action.slice(TAGGED.length) : undefined);
const actionOf = (s: WorkflowStart) => (tagOf(s) === undefined ? s.on_action ?? "" : "tagged");
// A missing start whose tag, not its extension's collection, is gone.
export const tagGone = (s: WorkflowStart, records: WorkflowRecordKind[] | undefined) =>
  !!s.missing && tagOf(s) !== undefined && (s.on_record !== EXTENSION || !!records?.some((r) => kindKey(r) === watchKey(s)));
const START_LABELS: Record<string, string> = {
  schedule: "On days at a time", interval: "Every few hours", before_event: "Before each event", relative: "Before or after a date",
  presence: "You come or go", call: "An outside client asks"
};
const START_KINDS: string[] = ["schedule", "interval", "relative", "change", "call", "presence"];
// The changes of presence a presence start waits for, as its menu and phrase name them.
const PRESENCE: [NonNullable<WorkflowStart["on_presence"]>, string, string][] = [
  ["back", "You come back", "you come back"],
  ["away", "You go away", "you go away"],
  ["asleep", "Quiet hours begin", "your quiet hours begin"],
  ["focus_start", "Focus session starts", "a focus session starts"],
  ["focus_end", "Focus session ends", "a focus session ends"]
];
// "Before each event" saves a plain relative start on an event's start.
const beforeEvent = (s: WorkflowStart) => s.kind === "relative" && s.anchor === "event_start" && (s.offset_minutes ?? 0) < 0;
// What a relative start counts from, as its card and phrase name it.
const ANCHORS: [NonNullable<WorkflowStart["anchor"]>, string, string][] = [
  ["event_start", "An event starts", "an event starts"],
  ["event_end", "An event ends", "an event ends"],
  ["task_due", "A task is due", "a task is due"],
  ["task_overdue", "A task becomes overdue", "a task becomes overdue"]
];
// The server's limit either way: 7 days.
const MAX_OFFSET_MINUTES = 10080;

// "15 min", "2 hours", "3 days".
function minutesText(n: number) {
  if (n && n % 1440 === 0) return n === 1440 ? "1 day" : `${n / 1440} days`;
  if (n && n % 60 === 0) return n === 60 ? "1 hour" : `${n / 60} hours`;
  return `${n} min`;
}

// A relative start's time, typed in minutes, hours or days and kept in
// minutes. A saved value shows in the largest unit it is a whole number of.
export const OFFSET_UNITS = [["minutes", 1], ["hours", 60], ["days", 1440]] as const;
export type OffsetUnit = (typeof OFFSET_UNITS)[number][0];
const unitSize = (unit: OffsetUnit) => OFFSET_UNITS.find(([u]) => u === unit)![1];

export function offsetParts(minutes: number): { amount: number; unit: OffsetUnit; before: boolean } {
  const n = Math.abs(minutes);
  const unit = [...OFFSET_UNITS].reverse().find(([, size]) => n && n % size === 0)?.[0] ?? "minutes";
  return { amount: n / unitSize(unit), unit, before: minutes <= 0 };
}

export function offsetMinutes(amount: number | null, unit: OffsetUnit, before: boolean): number | null {
  if (amount === null) return null;
  const n = Math.round(amount * unitSize(unit) * 1000) / 1000;
  return before && n ? -n : n;
}

// "How long" and "When" ("minutes before" … "days after") of a relative start.
export function RelativeTime(props: { minutes: number | null; onChange: (minutes: number | null) => void }) {
  const [unit, setUnit] = createSignal(offsetParts(props.minutes ?? 0).unit);
  // 0 and a blank field have no sign, so the side chosen last is kept here.
  const [side, setSide] = createSignal(offsetParts(props.minutes ?? 0).before);
  const isBefore = () => (props.minutes === null || props.minutes === 0 ? side() : props.minutes < 0);
  const amount = () => (props.minutes === null ? "" : Math.abs(props.minutes) / unitSize(unit()));
  return (
    <>
      <Field label="How long">
        <input type="number" inputMode="decimal" required min={0} max={MAX_OFFSET_MINUTES / unitSize(unit())} value={amount()} onInput={(e) => props.onChange(offsetMinutes(numberIn(e.currentTarget), unit(), isBefore()))} />
      </Field>
      <Field label="When">
        <select value={`${unit()} ${isBefore() ? "before" : "after"}`} onChange={(e) => {
          const [u, chosen] = e.currentTarget.value.split(" ") as [OffsetUnit, string];
          const n = props.minutes === null ? null : Math.abs(props.minutes) / unitSize(unit());
          setUnit(u);
          setSide(chosen === "before");
          props.onChange(offsetMinutes(n, u, chosen === "before"));
        }}>
          <For each={OFFSET_UNITS.flatMap(([u]) => [`${u} before`, `${u} after`])}>{(v) => <option value={v}>{v}</option>}</For>
        </select>
      </Field>
    </>
  );
}
const NEVER_ON_DELETE = "Deleted records are checked only for Made by.";
const PRIORITIES = ["No priority", "Low priority", "Medium priority", "High priority"];
const MAKERS = [["person", "A person or API client"], ["client", "An outside client"], ["sync", "A sync"]] as const;
const SOURCES = [["google", "Google"], ["aquamarine", "Aquamarine"]] as const;

const EXTENSION = "ExtensionRecord";
// A start on a new project comes with the ready-made Kickoff; no menu offers it.
const PROJECT = "Project";
const recordLabel = (record: string | null | undefined) => (record === EXTENSION ? "extension record" : record === PROJECT ? "project" : RECORDS.find((r) => r.record === record)?.label ?? "record");
const article = (noun: string) => `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
// A number box's value; null when it is empty.
const numberIn = (input: HTMLInputElement) => (Number.isNaN(input.valueAsNumber) ? null : input.valueAsNumber);

// What a change start watches, as one key: the record kind, or an
// extension's collection.
const kindKey = (r: WorkflowRecordKind) => (r.record === EXTENSION ? `${EXTENSION}:${r.extension_id}/${r.collection}` : r.record);
const watchKey = (s: WorkflowStart) => (s.on_record === EXTENSION ? `${EXTENSION}:${s.extension_id}/${s.collection}` : s.on_record ?? "");
// An extension collection's label is its title, then the extension's name in brackets.
function titleAndExtension(r: WorkflowRecordKind): [string, string] {
  const m = r.label.match(/\s*\(([^()]*)\)$/);
  return m ? [r.label.slice(0, m.index), m[1]] : [r.label, r.extension_id ?? ""];
}

// The ops `record_field` takes for each type of field, with their labels.
const FIELD_OPS: Record<string, [string, string][]> = {
  text: [["is", "Is"], ["contains", "Contains"]],
  number: [["is", "Is"], ["lt", "Less than"], ["gt", "More than"]],
  bool: [["is", "Is"]],
  date: [["within_days", "Within"]]
};
type FieldType = "text" | "number" | "bool" | "date";
const fieldStart = (type: FieldType | undefined) => (type === "number" ? { op: "is", value: 0 } : type === "bool" ? { op: "is", value: true } : type === "date" ? { op: "within_days", value: 7 } : { op: "is", value: "" });
function fieldPhrase(c: WorkflowCondition, names: Names) {
  const field = names.records?.flatMap((r) => r.fields ?? []).find((f) => f.field === c.field)?.label ?? String(c.field ?? "a field");
  const v = c.value;
  if (c.op === "contains") return `${field} contains “${String(v ?? "")}”`;
  if (c.op === "lt") return `${field} is less than ${String(v)}`;
  if (c.op === "gt") return `${field} is more than ${String(v)}`;
  if (c.op === "within_days") return `${field} ${inDays(v)}`;
  return `${field} is ${v === true ? "yes" : v === false ? "no" : String(v ?? "")}`;
}

// What a value field holds: how it is entered, and the comparison its label names.
type Value = "maker" | "tag" | "project" | "member" | "priority" | "bool" | "days" | "text" | "source" | "note" | "field";

// One kind of condition: the label in the Field menu, the record kind it is
// checked for (null: every kind), the field its value is sent in, and its
// phrase in the row hint. `clock` kinds have their own card.
interface Kind {
  kind: string;
  label: string;
  record: string | null;
  clock?: boolean;
  key?: string;
  value?: Value;
  compare?: string;
  initial: Record<string, unknown>;
  phrase: (c: WorkflowCondition, names: Names) => string;
}

// How the row hint and the menus name the projects and folders a condition
// picks, and the extension collections a start watches (the server's
// `workflow_blocks.records`).
export interface Names { project: (id: string) => string | undefined; note: (id: string) => string | undefined; member?: (id: string) => string | null; records?: WorkflowRecordKind[] | undefined }

const yes = (c: WorkflowCondition) => c.is !== false;
const quoted = (c: WorkflowCondition) => `title contains “${String(c.text ?? "")}”`;
const inDays = (n: unknown) => (n === 0 ? "today" : n === 1 ? "within 1 day" : `within ${String(n)} days`);

const KINDS: Kind[] = [
  { kind: "time_between", label: "Time of day", record: null, clock: true, initial: { from: "09:00", to: "17:00" }, phrase: () => "" },
  { kind: "day_in", label: "Days of the week", record: null, clock: true, initial: { days: WEEKDAYS }, phrase: () => "" },
  { kind: "calendar_free", label: "Calendar is free", record: null, clock: true, initial: {}, phrase: () => "only when your calendar is free" },
  {
    kind: "made_by", label: "Made by", record: null, key: "by", value: "maker", compare: "Is", initial: { by: "person" },
    phrase: (c) => (c.by === "client" ? `made by ${c.client ? String(c.client) : "an outside client"}` : c.by === "sync" ? "made by a sync" : "made by a person or API client")
  },
  { kind: "tag", label: "Tag", record: null, key: "tag", value: "tag", compare: "Is", initial: { tag: "" }, phrase: (c) => `${c.added ? "newly tagged" : "tagged"} ${String(c.tag)}` },
  { kind: "task_project", label: "Project", record: "Task", key: "project_id", value: "project", compare: "Is", initial: { project_id: "" }, phrase: (c, n) => `in ${n.project(String(c.project_id)) ?? "a deleted project"}` },
  { kind: "task_assignee", label: "Assignee", record: "Task", key: "user_id", value: "member", compare: "Is", initial: { user_id: "" }, phrase: (c, n) => `${c.changed ? "newly assigned" : "assigned"} to ${n.member?.(String(c.user_id)) ?? "a former member"}` },
  { kind: "task_priority", label: "Priority", record: "Task", key: "priority", value: "priority", compare: "Is", initial: { priority: 3 }, phrase: (c) => PRIORITIES[Number(c.priority)]?.toLowerCase() ?? "a priority" },
  { kind: "task_completed", label: "Completed", record: "Task", key: "is", value: "bool", compare: "Is", initial: { is: true }, phrase: (c) => (yes(c) ? "completed" : "not completed") },
  { kind: "task_has_due", label: "Has a due date", record: "Task", key: "is", value: "bool", compare: "Is", initial: { is: true }, phrase: (c) => (yes(c) ? "with a due date" : "without a due date") },
  { kind: "task_due_within", label: "Due", record: "Task", key: "days", value: "days", compare: "Within", initial: { days: 7 }, phrase: (c) => `due ${inDays(c.days)}` },
  { kind: "task_title_contains", label: "Task title", record: "Task", key: "text", value: "text", compare: "Contains", initial: { text: "" }, phrase: quoted },
  { kind: "event_starts_within", label: "Event starts", record: "CalendarEvent", key: "days", value: "days", compare: "Within", initial: { days: 7 }, phrase: (c) => `starting ${inDays(c.days)}` },
  { kind: "event_all_day", label: "All-day event", record: "CalendarEvent", key: "is", value: "bool", compare: "Is", initial: { is: true }, phrase: (c) => (yes(c) ? "all day" : "not all day") },
  { kind: "event_source", label: "Event source", record: "CalendarEvent", key: "source", value: "source", compare: "Is", initial: { source: "google" }, phrase: (c) => `from ${c.source === "aquamarine" ? "Aquamarine" : "Google"}` },
  { kind: "event_title_contains", label: "Event title", record: "CalendarEvent", key: "text", value: "text", compare: "Contains", initial: { text: "" }, phrase: quoted },
  { kind: "event_has_link", label: "Has a link", record: "CalendarEvent", key: "is", value: "bool", compare: "Is", initial: { is: true }, phrase: (c) => (yes(c) ? "with a link" : "without a link") },
  { kind: "note_folder", label: "Folder", record: "Page", key: "page_id", value: "note", compare: "Is", initial: { page_id: "" }, phrase: (c, n) => `in ${n.note(String(c.page_id)) ?? "a deleted folder"}` },
  { kind: "note_daily", label: "Daily note", record: "Page", key: "is", value: "bool", compare: "Is", initial: { is: true }, phrase: (c) => (yes(c) ? "a daily note" : "not a daily note") },
  { kind: "note_favorite", label: "Starred", record: "Page", key: "is", value: "bool", compare: "Is", initial: { is: true }, phrase: (c) => (yes(c) ? "starred" : "not starred") },
  { kind: "note_category", label: "Category", record: "Page", key: "category", value: "text", compare: "Is", initial: { category: "" }, phrase: (c) => `in category ${String(c.category)}` },
  { kind: "note_title_contains", label: "Note title", record: "Page", key: "text", value: "text", compare: "Contains", initial: { text: "" }, phrase: quoted },
  // The Field menu lists each field of the collections the starts watch in its place.
  { kind: "record_field", label: "Record field", record: EXTENSION, key: "value", value: "field", compare: "Is", initial: { field: "", op: "is", value: "" }, phrase: fieldPhrase }
];
const kindOf = (kind: string) => KINDS.find((k) => k.kind === kind);
const isTitle = (k: Kind | undefined) => !!k?.kind.endsWith("_title_contains");

// The condition kinds a server checks. Each entry of `workflow_blocks.conditions`
// is read as a kind's name, or as an object whose `kind` names it.
function offeredConditions(blocks: WorkflowBlocks | undefined): Set<string> {
  return new Set((blocks?.conditions ?? []).map((c) => (typeof c === "string" ? c : (c as { kind?: unknown } | null)?.kind)).filter((k): k is string => typeof k === "string"));
}

// ---- Phrases ----

function daysText(days: string | null) {
  if (days === "daily") return "Every day";
  if (days === "weekdays") return "Weekdays";
  return (days || "").split(",").map((code) => DAYS.find(([c]) => c === code)?.[1] ?? code).join(", ");
}

// A start as the row hint names it: "Every day at 07:00", "a task is added",
// "a Recipe record is added".
function startPhrase(s: WorkflowStart, timeFormat?: string, records = RECORDS) {
  if (s.kind === "schedule") return `${daysText(s.days)} at ${fmtTime(`2000-01-01T${s.run_at}`, timeFormat)}`;
  if (s.kind === "interval") return s.every_hours === 1 ? "Every hour" : `Every ${s.every_hours} hours`;
  if (s.kind === "call") return "an outside client asks";
  if (s.kind === "presence") return PRESENCE.find(([on]) => on === s.on_presence)?.[2] ?? "your presence changes";
  if (s.kind === "relative") {
    const anchor = ANCHORS.find(([a]) => a === s.anchor)?.[2] ?? "a time";
    const n = s.offset_minutes ?? 0;
    return n === 0 ? `When ${anchor}` : `${minutesText(Math.abs(n))} ${n < 0 ? "before" : "after"} ${anchor}`;
  }
  if (s.kind !== "change") return "a start this app version doesn't show";
  const tag = tagOf(s);
  const action = tag ? `gets the tag ${tag}` : ACTIONS[actionOf(s)]?.[0] ?? "changes";
  if (s.on_record === EXTENSION) {
    const entry = records.find((r) => kindKey(r) === watchKey(s));
    return `${article(`${entry ? titleAndExtension(entry)[0] : s.collection ?? "extension"} record`)} ${action}`;
  }
  const label = records.find((r) => r.record === s.on_record)?.label ?? recordLabel(s.on_record);
  return `${article(label)} ${action}`;
}

// The starts joined by "or", times first: "Every day at 07:00 or when a task is added".
export function startsPhrase(starts: WorkflowStart[], timeFormat?: string, records = RECORDS) {
  if (!starts.length) return "Only when you run it";
  const clocked = (s: WorkflowStart) => s.kind === "schedule" || s.kind === "interval" || s.kind === "relative";
  const timed = starts.filter(clocked).map((s) => startPhrase(s, timeFormat));
  const events = starts.filter((s) => !clocked(s)).map((s) => startPhrase(s, timeFormat, records));
  const parts = [...timed, ...(events.length ? [`When ${events.join(" or ")}`] : [])];
  // Day names stay capitalised.
  return parts.map((p, i) => (i && /^(Every|Weekdays|When)\b/.test(p) ? p.charAt(0).toLowerCase() + p.slice(1) : p)).join(" or ");
}

function clockDays(days: unknown) {
  const list = Array.isArray(days) ? days.map(String) : [];
  const same = (want: string[]) => list.length === want.length && want.every((d) => list.includes(d));
  if (same(WEEKDAYS)) return "weekdays";
  if (same(WEEKEND)) return "weekends";
  return DAY_NAMES_IN_ORDER.filter((d) => list.includes(d)).map((d) => DAYS.find(([, , n]) => n === d)![1]).join(", ");
}
const DAY_NAMES_IN_ORDER = DAYS.map(([, , name]) => name as string);

// A condition as the row hint names it: "only between 09:00 and 17:00", "tagged work".
function conditionPhrase(c: WorkflowCondition, names: Names, timeFormat?: string) {
  if (c.kind === "time_between") return `only between ${fmtTime(`2000-01-01T${String(c.from)}`, timeFormat)} and ${fmtTime(`2000-01-01T${String(c.to)}`, timeFormat)}`;
  if (c.kind === "day_in") return `only on ${clockDays(c.days)}`;
  return kindOf(c.kind)?.phrase(c, names) ?? "a condition this app can't show";
}

// "only between 09:00 and 17:00", "only if tagged work and (due within 7 days or high priority)".
function conditionsPhrases(conditions: WorkflowConditions | null | undefined, names: Names, timeFormat?: string): string[] {
  if (!conditions) return [];
  const word = conditions.match === "any" ? " or " : " and ";
  const inner = conditions.match === "any" ? " and " : " or ";
  const items = conditions.items.map((item) => {
    if ("kind" in item) return conditionPhrase(item as WorkflowCondition, names, timeFormat);
    const members = item.items.map((c) => conditionPhrase(c, names, timeFormat));
    return members.length > 1 && conditions.items.length > 1 ? `(${members.join(inner)})` : members.join(inner);
  });
  return [...conditions.clock.map((c) => conditionPhrase(c, names, timeFormat)), ...(items.length ? [`only if ${items.join(word)}`] : [])];
}

// The first parts of a workflow's row hint: its starts, then its conditions.
export function blocksHint(w: Pick<Workflow, "starts" | "conditions">, names: Names, timeFormat?: string) {
  return [startsPhrase(w.starts ?? [], timeFormat, names.records ?? RECORDS), ...conditionsPhrases(w.conditions, names, timeFormat)];
}

// "Claude", "Claude and Cursor", "Claude, Cursor and Zed".
export const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const either = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);

// MCP clients that write the kind of record a workflow watches may answer
// its changes with their own, which start it again.
function writersHint(names: string[], record: string, actions: string[]) {
  const noun = `${recordLabel(record)}s`;
  const verbs = either([...new Set(actions.map((a) => ACTIONS[a]?.[1] ?? "change"))]);
  return `${listed(names)} can also ${verbs} ${noun}, so ${names.length > 1 ? "one of them" : "it"} may loop with this workflow.`;
}

// ---- The draft the form edits ----

interface StartCard { key: number; start: WorkflowStart }
// `gone`: the server found its tag, project or folder deleted; cleared once
// the card is edited.
interface ConditionCard { key: number; c: WorkflowCondition; gone?: boolean }
interface GroupCard { key: number; items: ConditionCard[] }
type ItemCard = ConditionCard | GroupCard;
export interface BlocksDraft { starts: StartCard[]; clock: ConditionCard[]; match: "all" | "any"; items: ItemCard[] }

let cardKey = 0;
const isGroup = (item: ItemCard): item is GroupCard => "items" in item;
const card = (c: WorkflowCondition, gone = false): ConditionCard => ({ key: cardKey++, c: structuredClone(c), ...(gone ? { gone } : {}) });

// The workflow's starts and conditions as the form edits them; a new one has none.
export function draftOf(w: Pick<Workflow, "starts" | "conditions" | "conditions_gone"> | null): BlocksDraft {
  const c = w?.conditions;
  const gone = (...at: number[]) => (w?.conditions_gone ?? []).some((p) => p.length === at.length && p.every((n, i) => n === at[i]));
  return {
    starts: (w?.starts ?? []).map((start) => ({ key: cardKey++, start: structuredClone(start) })),
    clock: (c?.clock ?? []).map((x) => card(x)),
    match: c?.match === "any" ? "any" : "all",
    items: (c?.items ?? []).map((item, i) => ("kind" in item ? card(item as WorkflowCondition, gone(i)) : { key: cardKey++, items: item.items.map((x, j) => card(x, gone(i, j))) }))
  };
}

export const createBlocksDraft = () => createStore<BlocksDraft>(draftOf(null));

// The starts as a write sends them: no ids, and null for what a kind does not
// use. A kind this client does not know goes back as the server sent it.
export function startsOf(draft: BlocksDraft): WorkflowStart[] {
  return unwrap(draft).starts.map(({ start: s }) => (!START_KINDS.includes(s.kind) ? (({ id: _id, missing: _missing, ...rest }) => structuredClone(rest))(s) : {
    kind: s.kind, days: s.days ?? null, run_at: s.run_at ?? null, every_hours: s.every_hours ?? null, on_record: s.on_record ?? null, on_action: s.on_action ?? null,
    ...(s.extension_id ? { extension_id: s.extension_id, collection: s.collection ?? null } : {}),
    ...(s.kind === "relative" ? { anchor: s.anchor ?? null, offset_minutes: s.offset_minutes ?? null } : {}),
    ...(s.kind === "presence" ? { on_presence: s.on_presence ?? null } : {})
  }));
}

// The conditions as a write sends them; null for none.
export function conditionsOf(draft: BlocksDraft): WorkflowConditions | null {
  const d = unwrap(draft);
  if (!d.clock.length && !d.items.length) return null;
  const plain = (c: WorkflowCondition) => structuredClone(c);
  return {
    clock: d.clock.map((x) => plain(x.c)),
    match: d.match,
    items: d.items.map((item) => (isGroup(item) ? { items: item.items.map((x) => plain(x.c)) } : plain(item.c)))
  };
}

const sameStart = (a: WorkflowStart, b: WorkflowStart) =>
  a.kind === b.kind && (a.days ?? null) === (b.days ?? null) && (a.run_at ?? null) === (b.run_at ?? null) && (a.every_hours ?? null) === (b.every_hours ?? null)
  && (a.on_record ?? null) === (b.on_record ?? null) && (a.on_action ?? null) === (b.on_action ?? null) && (a.extension_id ?? null) === (b.extension_id ?? null) && (a.collection ?? null) === (b.collection ?? null)
  && (a.anchor ?? null) === (b.anchor ?? null) && (a.offset_minutes ?? null) === (b.offset_minutes ?? null) && (a.on_presence ?? null) === (b.on_presence ?? null);

const conditionsIn = (draft: BlocksDraft) => draft.items.flatMap((item) => (isGroup(item) ? item.items : [item]));

const GONE: Record<string, string> = { tag: "tag", task_project: "project", note_folder: "folder" };
const GONE_START = "This start's collection no longer exists. Remove it to save other changes.";
const TAG_GONE = "This tag no longer exists.";
// Said on the card; the refused save adds what to do.
const goneNote = (c: WorkflowCondition) => (c.kind === "task_assignee" ? "This person is no longer in this workspace." : `This ${GONE[c.kind] ?? "record"} no longer exists.`);

// What keeps the draft from being saved, in the words of a note; null when
// nothing. `before`: the saved workflow, whose deleted tag, project, folder
// or extension collection the server lets stand only while the starts and
// conditions are left alone. An extension's own workflow has no remove
// control and changes only its times, so it passes none.
// `card`: the key of the card at fault; `at`: its control to mark, when not its last field.
export interface BlocksProblem { text: string; card: number; at?: "days" | "remove" | undefined }
export function blocksProblem(draft: BlocksDraft, before?: Pick<Workflow, "starts" | "conditions" | "conditions_gone"> | null, records?: WorkflowRecordKind[]): BlocksProblem | null {
  const gone = conditionsIn(draft).find((x) => x.gone);
  const goneStart = draft.starts.find((s) => s.start.missing);
  if ((gone || goneStart) && before) {
    const was = draftOf(before);
    const same = (a: BlocksDraft, b: BlocksDraft) => JSON.stringify([startsOf(a), conditionsOf(a)]) === JSON.stringify([startsOf(b), conditionsOf(b)]);
    if (!same(draft, was)) return gone ? { text: `${goneNote(gone.c)} Remove it to save other changes.`, card: gone.key, at: "remove" } : { text: tagGone(goneStart!.start, records) ? `${TAG_GONE} Remove it to save other changes.` : GONE_START, card: goneStart!.key, at: "remove" };
  }
  const starts = draft.starts;
  const at = (text: string, card: { key: number } | undefined, control?: BlocksProblem["at"]): BlocksProblem | null => (card ? { text, card: card.key, at: control } : null);
  const problem = at("Choose at least one day.", starts.find(({ start: s }) => s.kind === "schedule" && !s.days), "days")
    ?? at("Hours must be a whole number from 1 to 168.", starts.find(({ start: s }) => s.kind === "interval" && !(Number.isInteger(s.every_hours) && s.every_hours! >= 1 && s.every_hours! <= 168)))
    ?? at("Choose up to 7 days, in whole minutes.", starts.find(({ start: s }) => s.kind === "relative" && !(Number.isInteger(s.offset_minutes) && Math.abs(s.offset_minutes!) <= MAX_OFFSET_MINUTES)))
    ?? at("Choose a tag.", starts.find(({ start: s }) => tagOf(s) === ""))
    ?? at("The same start can't be added twice.", starts.find((s, i) => starts.findIndex((t) => sameStart(s.start, t.start)) !== i))
    ?? at("Choose two different times.", draft.clock.find(({ c }) => c.kind === "time_between" && c.from === c.to))
    ?? at("Choose at least one day.", draft.clock.find(({ c }) => c.kind === "day_in" && !(c.days as unknown[] | undefined)?.length), "days");
  if (problem) return problem;
  for (const x of conditionsIn(draft)) {
    const k = kindOf(x.c.kind);
    if (!k?.key) continue;
    const value = x.c[k.key];
    if ((k.value === "days" || x.c.op === "within_days") && !(Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_DAYS)) return { text: `Days must be a whole number from 0 to ${MAX_DAYS}.`, card: x.key };
    // A cleared number box leaves null.
    if ((typeof value === "number" && !Number.isFinite(value)) || (typeof value === "string" && !value.trim()) || (value === null && x.c.kind === "record_field")) return { text: "Fill in every condition.", card: x.key };
  }
  return null;
}

// ---- The form ----

type Props = {
  store: Store;
  draft: BlocksDraft;
  setDraft: SetStoreFunction<BlocksDraft>;
  // The kinds of start the server accepts; an older server names only "manual".
  triggers: WorkflowTrigger[];
  blocks?: WorkflowBlocks | undefined;
  // An extension's workflow: only the time of its schedules can change.
  owned: boolean;
  // The saved workflow's starts that its clock conditions never let through.
  warning?: Workflow["warning"];
  // Why an outside client's ask can't send text: the workflow runs one tool,
  // reads the member's services, or holds a key copy.
  noInput?: "tool" | "news" | "key" | null;
  // What the last save refused, shown under its card.
  invalid?: BlocksProblem | null;
};

// "When", the starts, and "Only if", the conditions, as stacked cards.
export function WorkflowBlocksForm(props: Props) {
  const draft = () => props.draft;
  const set = props.setDraft;
  const records = () => props.blocks?.records ?? RECORDS;
  const offered = createMemo(() => offeredConditions(props.blocks));
  const sealed = (record: string | null) => !!record && !!records().find((r) => r.record === record)?.sealed;
  let root!: HTMLDivElement;

  // ---- Lookups for the value menus ----
  const [tags, setTags] = createSignal<TagUse[]>([]);
  if (offered().has("tag")) void props.store.api.tagUses().then(setTags, () => {});
  const projects = () => [...props.store.projects.values()].filter((p) => !p.archived_at).sort((a, b) => a.name.localeCompare(b.name));
  // A folder is a note that other notes sit under.
  const folders = () => {
    const pages = [...props.store.pages.values()];
    const parents = new Set(pages.map((p) => p.parent_id).filter(Boolean));
    return pages.filter((p) => parents.has(p.id) && !p.archived_at).sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  };

  // ---- Focus ----
  const focusCard = (key: number) => requestAnimationFrame(() => root.querySelector<HTMLElement>(`[data-card="${key}"] :is(select, input, button)`)?.focus());
  // Where focus goes when a card goes: the next card of its section, else
  // the one before, else `fallback`.
  function leaving(key: number, fallback: () => HTMLElement | null | undefined) {
    const el = root.querySelector<HTMLElement>(`[data-card="${key}"]`);
    const others = el ? [...(el.closest(".wf-section") ?? root).querySelectorAll<HTMLElement>("[data-card]")].filter((c) => !el.contains(c) && !c.contains(el)) : [];
    const target = others.find((c) => el!.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)
      ?? others.reverse().find((c) => el!.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING);
    return () => requestAnimationFrame(() => (target?.isConnected ? target.querySelector<HTMLElement>("select, input, button") : fallback())?.focus());
  }
  const button = (name: string) => () => [...root.querySelectorAll<HTMLButtonElement>(":scope > .wf-section > .wf-adds button, :scope > .wf-section > .wf-empty button")].find((b) => b.textContent === name && !b.disabled) ?? null;

  // ---- Starts ----
  const timed = (s: WorkflowStart) => s.kind === "schedule" || s.kind === "interval";
  const changeRecords = createMemo(() => [...new Set(draft().starts.filter((s) => s.start.kind === "change").map((s) => s.start.on_record!))]);
  const entryOf = (s: WorkflowStart) => records().find((r) => kindKey(r) === watchKey(s));
  const actionsOf = (s: WorkflowStart) => { const r = entryOf(s); return r ? [...r.actions, ...(r.tagged ? ["tagged"] : [])] : [actionOf(s)]; };
  // The menu entry a relative start's card shows: "Before each event" when
  // it opens as one, and after that the entry chosen, so editing the time
  // does not switch the fields under it.
  const [startModes, setStartModes] = createStore<Record<number, string>>({});
  const startValue = (s: WorkflowStart, key?: number) => {
    if (s.kind === "change") return `change:${watchKey(s)}`;
    if (s.kind === "relative") return (key !== undefined && startModes[key]) || (beforeEvent(s) ? "before_event" : "relative");
    return s.kind;
  };
  const fresh = (value: string): WorkflowStart => {
    const blank = { days: null, run_at: null, every_hours: null, on_record: null, on_action: null };
    if (value === "schedule") return { ...blank, kind: "schedule", days: "daily", run_at: "07:00" };
    if (value === "interval") return { ...blank, kind: "interval", every_hours: 6 };
    if (value === "before_event") return { ...blank, kind: "relative", anchor: "event_start", offset_minutes: -10 };
    if (value === "relative") return { ...blank, kind: "relative", anchor: "event_start", offset_minutes: -15 };
    if (value === "presence") return { ...blank, kind: "presence", on_presence: "back" };
    if (value === "call") return { ...blank, kind: "call" };
    const entry = records().find((r) => `change:${kindKey(r)}` === value);
    const own = entry?.record === EXTENSION ? { ...(entry.extension_id !== undefined && { extension_id: entry.extension_id }), ...(entry.collection !== undefined && { collection: entry.collection }) } : {};
    return { ...blank, kind: "change", on_record: entry?.record ?? value.slice("change:".length), on_action: entry?.actions[0] ?? "created", ...own };
  };
  // The kinds of start the server takes, each with the extension it belongs
  // to, if any; the start being shown keeps its own.
  const startOptions = (current?: WorkflowStart) => {
    const list: [string, string, string?][] = [];
    if (props.triggers.includes("change")) {
      for (const r of records()) {
        if (r.record !== EXTENSION) list.push([`change:${kindKey(r)}`, capital(article(r.label))]);
        else {
          const [title, ext] = titleAndExtension(r);
          list.push([`change:${kindKey(r)}`, capital(title), ext]);
        }
      }
    }
    for (const [value, kind] of [["schedule", "schedule"], ["interval", "interval"], ["before_event", "relative"], ["relative", "relative"], ["presence", "presence"], ["call", "call"]] as const) {
      if (props.triggers.includes(kind)) list.push([value, START_LABELS[value]]);
    }
    if (current && !list.some(([v]) => v === startValue(current))) {
      const label = current.on_record === EXTENSION ? capital(current.collection ?? "Extension record")
        : current.kind === "change" ? capital(article(entryOf(current)?.label ?? recordLabel(current.on_record))) : START_LABELS[current.kind];
      list.push([startValue(current), label ?? current.kind]);
    }
    return list;
  };
  const startable = () => startOptions().length > 0;
  function addStart() {
    // The first kind offered that is not already a start.
    const candidates = startOptions().flatMap(([value]) => (value.startsWith("change:")
      ? (records().find((r) => `change:${kindKey(r)}` === value)?.actions ?? []).map((action) => ({ ...fresh(value), on_action: action }))
      : value === "presence" ? PRESENCE.map(([on]) => ({ ...fresh(value), on_presence: on }))
      : [fresh(value)]));
    const start = candidates.find((c) => !draft().starts.some((s) => sameStart(s.start, c))) ?? candidates[0];
    if (!start) return;
    const key = cardKey++;
    set("starts", (list) => [...list, { key, start }]);
    focusCard(key);
  }
  const startAt = (key: number) => draft().starts.findIndex((s) => s.key === key);
  // The start cards edited since the form opened.
  const [touched, setTouched] = createSignal<ReadonlySet<number>>(new Set());
  // The saved warning is about the clock conditions as saved too.
  const clockText = () => JSON.stringify(draft().clock.map((x) => x.c));
  const savedClock = clockText();
  const touch = (key: number) => { if (!touched().has(key)) setTouched(new Set([...touched(), key])); };
  const setStart = <K extends "on_action" | "days" | "run_at" | "every_hours" | "anchor" | "offset_minutes" | "on_presence">(key: number, field: K, value: WorkflowStart[K]) => {
    touch(key);
    const before = draft().starts[startAt(key)].start;
    if (before.kind === "relative" && !startModes[key]) setStartModes(key, startValue(before));
    // Another tag in place of a deleted one.
    if (field === "on_action") set("starts", startAt(key), "start", "missing", false);
    set("starts", startAt(key), "start", field, value);
  };
  function chooseStart(key: number, value: string) {
    touch(key);
    if (value === "before_event" || value === "relative") setStartModes(key, value);
    const at = startAt(key);
    const before = draft().starts[at].start;
    const next = fresh(value);
    // A start on another kind of record keeps its action where it can.
    if (before.kind === "change" && next.kind === "change" && actionsOf(next).includes(actionOf(before))) next.on_action = before.on_action;
    // Replaced, not merged, so no field of the old kind (or its id) stays.
    set(produce((d) => { d.starts[at].start = next; }));
  }
  function removeStart(key: number) {
    const refocus = leaving(key, () => button("Add start")());
    set("starts", (list) => list.filter((s) => s.key !== key));
    refocus();
  }

  // MCP clients that can write each kind of record a change start watches,
  // asked once per kind. No answer shows nothing.
  const [writers, setWriters] = createSignal<Record<string, string[]>>({});
  const watched = createMemo(() => changeRecords().join(","));
  createEffect(on(watched, () => {
    setWriters({});
    let current = true;
    onCleanup(() => (current = false));
    for (const record of changeRecords().filter((r) => r !== EXTENSION && r !== PROJECT)) {
      void props.store.api.workflowWriters(record).then((answer) => {
        if (current && answer?.mcp_writers?.length) setWriters({ ...writers(), [record]: answer.mcp_writers });
      }, () => {});
    }
  }));

  // ---- Conditions ----
  const count = () => conditionsIn(draft()).length;
  const groups = () => draft().items.filter(isGroup).length;
  const full = () => count() >= MAX_CONDITIONS;
  const hasConditions = () => draft().clock.length + draft().items.length > 0;
  const clockFree = () => KINDS.filter((k) => k.clock && offered().has(k.kind) && !draft().clock.some((c) => c.c.kind === k.kind));
  // The extension collections the starts watch, and the fields of theirs a
  // condition can test: none while one of them is end-to-end encrypted, as
  // the server can't read its fields.
  const watchedCollections = createMemo(() => draft().starts.map((s) => s.start).filter((s) => s.on_record === EXTENSION).map(entryOf).filter((r): r is WorkflowRecordKind => !!r));
  const fields = createMemo(() => {
    const watched = watchedCollections();
    if (watched.some((r) => r.sealed)) return [];
    const all = watched.flatMap((r) => r.fields ?? []);
    return all.filter((f, i) => all.findIndex((g) => g.field === f.field) === i);
  });
  const fieldOf = (name: unknown) => fields().find((f) => f.field === name);
  // Every change start is on a deletion: the server passes no record
  // condition for a deleted record, only "Made by".
  const deletedOnly = () => {
    const changes = draft().starts.filter((s) => s.start.kind === "change");
    return changes.length > 0 && changes.every((s) => s.start.on_action === "deleted");
  };
  const recordKinds = () => KINDS.filter((k) => !k.clock && offered().has(k.kind) && !(isTitle(k) && sealed(k.record)) && (k.kind !== "record_field" || fields().length > 0) && (!deletedOnly() || k.value === "maker"));
  const conditionable = () => recordKinds().length > 0 || clockFree().length > 0;
  const initial = (k: Kind): WorkflowCondition => (k.kind === "record_field" && fields()[0]
    ? { kind: k.kind, field: fields()[0].field, ...fieldStart(fields()[0].type) }
    : { kind: k.kind, ...structuredClone(k.initial) });
  // A new condition is a tag where the server checks one; at the limit, a clock condition.
  const newCondition = () => {
    const kinds = recordKinds();
    if (!full() && kinds.length) return initial(kinds.find((k) => k.kind === "tag") ?? kinds[0]);
    return clockFree()[0] ? initial(clockFree()[0]) : null;
  };
  function addCondition() {
    const c = newCondition();
    if (!c) return;
    const key = cardKey++;
    if (kindOf(c.kind)?.clock) set("clock", (list) => [...list, { key, c }]);
    else set("items", (list) => [...list, { key, c }]);
    focusCard(key);
  }
  function addGroup() {
    const kinds = recordKinds();
    if (!kinds.length) return;
    const key = cardKey++;
    set("items", (list) => [...list, { key: cardKey++, items: [{ key, c: initial(kinds.find((k) => k.kind === "tag") ?? kinds[0]) }] }]);
    focusCard(key);
  }
  // Edits change the cards in place, so a card being typed in is not drawn again.
  const edit = (change: (d: BlocksDraft) => void) => set(produce(change));
  function addToGroup(group: number) {
    const kinds = recordKinds();
    if (!kinds.length) return;
    const key = cardKey++;
    edit((d) => (d.items.find((item) => item.key === group) as GroupCard).items.push({ key, c: initial(kinds.find((k) => k.kind === "tag") ?? kinds[0]) }));
    focusCard(key);
  }
  // A condition card in the draft and the list that holds it.
  function locate(d: BlocksDraft, key: number): { list: ConditionCard[]; card: ConditionCard; group?: GroupCard } | null {
    const clock = d.clock.find((c) => c.key === key);
    if (clock) return { list: d.clock, card: clock };
    for (const item of d.items) {
      if (item.key === key && !isGroup(item)) return { list: d.items as ConditionCard[], card: item };
      if (isGroup(item)) {
        const inner = item.items.find((c) => c.key === key);
        if (inner) return { list: item.items, card: inner, group: item };
      }
    }
    return null;
  }
  // `undefined` takes a field out.
  function patch(key: number, values: Record<string, unknown>) {
    edit((d) => {
      const found = locate(d, key);
      if (!found) return;
      delete found.card.gone;
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined) delete found.card.c[k];
        else found.card.c[k] = v;
      }
    });
  }
  function removeCondition(key: number) {
    const found = locate(draft(), key);
    if (!found) return;
    // A group left with nothing in it goes too.
    if (found.group && found.group.items.length === 1) return removeGroup(found.group.key);
    const refocus = leaving(key, () => button("Add condition")() ?? button("Add start")());
    edit((d) => {
      const at = locate(d, key)!;
      at.list.splice(at.list.indexOf(at.card), 1);
    });
    refocus();
  }
  function removeGroup(key: number) {
    const refocus = leaving(key, () => button("Add condition")() ?? button("Add start")());
    set("items", (list) => list.filter((c) => c.key !== key));
    refocus();
  }
  // Choosing a clock kind moves the card to the clock conditions, which are
  // joined by "and" outside the record conditions.
  function chooseKind(key: number, kind: string) {
    // "record_field:<field>": a field of a watched collection.
    if (kind.startsWith("record_field:")) {
      const field = kind.slice("record_field:".length);
      edit((d) => { const found = locate(d, key)!; delete found.card.gone; found.card.c = { kind: "record_field", field, ...fieldStart(fieldOf(field)?.type) }; });
      return;
    }
    const k = kindOf(kind);
    const found = locate(draft(), key);
    if (!k || !found) return;
    if (k.clock && found.list !== draft().clock) {
      removeCondition(key);
      const next = cardKey++;
      set("clock", (list) => [...list, { key: next, c: initial(k) }]);
      focusCard(next);
      return;
    }
    edit((d) => { const found = locate(d, key)!; delete found.card.gone; found.card.c = initial(k); });
  }

  // ---- Notes beside the conditions ----
  const startWord = (record: string) => {
    const n = draft().starts.filter((s) => s.start.kind === "change" && s.start.on_record === record).length;
    return `the ${recordLabel(record)} ${n === 1 ? "start" : "starts"}`;
  };
  // Which change starts a condition, or a group of them, is checked for,
  // when that is not all of them.
  function applies(kinds: string[]) {
    const own = [...new Set(kinds.map((k) => kindOf(k)?.record))];
    if (own.length !== 1 || !own[0]) return null;
    const record = own[0];
    const watched = changeRecords();
    if (!watched.length) return null;
    if (!watched.includes(record)) return `Not checked: no start is on ${article(recordLabel(record))}.`;
    return watched.length > 1 ? `Applies to ${startWord(record)} only.` : null;
  }
  // Time starts and outside asks change no record, so record conditions pass for them.
  const unchecked = () => {
    if (!draft().items.length) return null;
    const parts = draft().starts.map((s) => s.start).filter((s) => timed(s)).map((s) => (s.kind === "schedule" ? `the ${fmtTime(`2000-01-01T${s.run_at}`, props.store.timeFormat)} start` : `the start every ${s.every_hours === 1 ? "hour" : `${s.every_hours} hours`}`));
    if (draft().starts.some((s) => s.start.kind === "call")) parts.push("when an outside client asks");
    for (const { start } of draft().starts) if (start.kind === "presence") parts.push(`when ${startPhrase(start)}`);
    return parts.length ? `Not checked for ${either(parts)}.` : null;
  };

  // ---- Menus of values ----
  // `blank`: it starts on this prompt, to be chosen. A saved choice missing
  // from the options (a tag still loading, a deleted project) stays chosen
  // under `missing`. Accessors, so a choice made or a list that arrives
  // keeps the select in place.
  const menu = (named: string, v: () => unknown, choose: (value: string) => void, options: () => [string, string][], blank?: string, missing?: () => string, disabled?: () => boolean, required = !!blank) => (
    <select required={required} aria-label={named} disabled={disabled?.()} value={String(v() ?? "")} onChange={(e) => choose(e.currentTarget.value)}>
      <Show when={blank}><option value="" disabled>{blank}</option></Show>
      <For each={options()}>{([value, label]) => <option value={value} selected={value === String(v() ?? "")}>{label}</option>}</For>
      <Show when={v() && !options().some(([value]) => value === v())}><option value={String(v())} selected>{missing?.() ?? String(v())}</option></Show>
    </select>
  );
  const tagMenu = (named: string, v: () => unknown, choose: (tag: string) => void, disabled?: () => boolean, required?: boolean) =>
    menu(named, v, choose, () => tags().map((t) => [t.name, t.name]), "Choose a tag", undefined, disabled, required);

  // ---- Cards ----
  // Each remove button names what it removes: "Remove condition: Tagged work".
  const removeLabel = (x: ConditionCard) => `Remove condition: ${capital(conditionPhrase(x.c, names(), props.store.timeFormat))}`;
  const remove = (label: string, run: () => void) => <IconButton size="sm" label={label} class="wf-remove" onClick={run}><X size={16} aria-hidden="true" /></IconButton>;
  // The refused save's reason, under the card it is about. The control at
  // fault is marked invalid, described by the reason, and focused.
  const cardError = (key: number) => <Show when={props.invalid?.card === key}><p class="form-error" id={`wf-error-${key}`}>{props.invalid!.text}</p></Show>;
  createEffect(on(() => props.invalid, (problem) => {
    for (const el of root?.querySelectorAll<HTMLElement>(".wf-card [aria-describedby^='wf-error-']") ?? []) {
      el.removeAttribute("aria-invalid");
      el.removeAttribute("aria-describedby");
    }
    if (!problem) return;
    const card = root?.querySelector(`.wf-card[data-card="${problem.card}"]`);
    // The day boxes, the remove button, or else the card's last field: a
    // start's time or hours, or a condition's value.
    const control = problem.at === "days" ? card?.querySelector<HTMLElement>("input[type=checkbox]")
      : problem.at === "remove" ? card?.querySelector<HTMLElement>(".wf-remove")
      : [...card?.querySelectorAll<HTMLElement>("input:not([type=checkbox]):not(:disabled), select:not(:disabled)") ?? []].at(-1);
    if (!control) return;
    if (problem.at !== "remove") control.setAttribute("aria-invalid", "true");
    control.setAttribute("aria-describedby", `wf-error-${problem.card}`);
    control.focus();
  }));

  // Its collection is gone, so nothing on the card but Remove works.
  const dead = (s: WorkflowStart) => !!s.missing && !tagGone(s, records());
  const startCard = (s: StartCard, i: () => number) => (
    <div class="wf-card" data-card={s.key} role="group" aria-label={`Start ${i() + 1}`}>
      <div class="wf-fields wf-start">
        <Field label="Start">
          <select value={startValue(s.start, s.key)} disabled={dead(s.start)} onChange={(e) => chooseStart(s.key, e.currentTarget.value)}>
            <For each={startOptions(s.start).filter(([, , ext]) => !ext)}>{([value, label]) => <option value={value} selected={value === startValue(s.start, s.key)}>{label}</option>}</For>
            {/* An extension's collections under the extension's name. */}
            <For each={[...new Set(startOptions(s.start).map(([, , ext]) => ext).filter((ext): ext is string => !!ext))]}>{(ext) => (
              <optgroup label={ext}>
                <For each={startOptions(s.start).filter(([, , e]) => e === ext)}>{([value, label]) => <option value={value} selected={value === startValue(s.start)}>{label}</option>}</For>
              </optgroup>
            )}</For>
          </select>
        </Field>
        <Show when={s.start.kind === "change"}>
          <Field label="Change">
            <select value={actionOf(s.start)} disabled={dead(s.start)} onChange={(e) => setStart(s.key, "on_action", e.currentTarget.value === "tagged" ? TAGGED : e.currentTarget.value)}>
              <For each={actionsOf(s.start)}>{(a) => <option value={a} selected={a === actionOf(s.start)}>{ACTIONS[a]?.[0] ?? a}</option>}</For>
            </select>
          </Field>
        </Show>
        <Show when={tagOf(s.start) !== undefined}>
          {/* Not required: the browser's own message would come before "Choose a tag.". */}
          <Field label="Tag">{tagMenu("Tag", () => tagOf(s.start), (tag) => setStart(s.key, "on_action", TAGGED + tag), () => dead(s.start), false)}</Field>
        </Show>
        <Show when={s.start.kind === "schedule"}>
          <Field label="Days">
            <select value={s.start.days === "daily" || s.start.days === "weekdays" ? s.start.days : "chosen"} onChange={(e) => setStart(s.key, "days", e.currentTarget.value === "chosen" ? "" : e.currentTarget.value)}>
              <option value="daily">Every day</option>
              <option value="weekdays">Weekdays</option>
              <option value="chosen">Chosen days</option>
            </select>
          </Field>
          <Field label="Time">
            <input type="time" required value={s.start.run_at ?? ""} onInput={(e) => setStart(s.key, "run_at", e.currentTarget.value)} />
          </Field>
        </Show>
        <Show when={s.start.kind === "interval"}>
          <Field label="Hours">
            <input type="number" inputMode="decimal" required min={1} max={168} value={s.start.every_hours ?? ""} onInput={(e) => setStart(s.key, "every_hours", numberIn(e.currentTarget))} />
          </Field>
        </Show>
        <Show when={startValue(s.start, s.key) === "before_event"}>
          <Field label="Minutes before">
            <input type="number" inputMode="numeric" required min={0} max={MAX_OFFSET_MINUTES} value={s.start.offset_minutes === null || s.start.offset_minutes === undefined ? "" : Math.abs(s.start.offset_minutes)}
              onInput={(e) => { const n = numberIn(e.currentTarget); setStart(s.key, "offset_minutes", n === null ? null : n && -n); }} />
          </Field>
        </Show>
        <Show when={s.start.kind === "presence"}>
          <Field label="When">
            <select value={s.start.on_presence ?? "back"} onChange={(e) => setStart(s.key, "on_presence", e.currentTarget.value as WorkflowStart["on_presence"])}>
              <For each={PRESENCE}>{([value, label]) => <option value={value} selected={value === s.start.on_presence}>{label}</option>}</For>
            </select>
          </Field>
        </Show>
        <Show when={startValue(s.start, s.key) === "relative"}>
          <RelativeTime minutes={s.start.offset_minutes ?? null} onChange={(n) => setStart(s.key, "offset_minutes", n)} />
          <Field label="From">
            <select value={s.start.anchor ?? "event_start"} onChange={(e) => setStart(s.key, "anchor", e.currentTarget.value as WorkflowStart["anchor"])}>
              <For each={ANCHORS}>{([value, label]) => <option value={value} selected={value === s.start.anchor}>{label}</option>}</For>
            </select>
          </Field>
        </Show>
      </div>
      <Show when={s.start.kind === "schedule" && s.start.days !== "daily" && s.start.days !== "weekdays"}>
        <DayChecks codes={(s.start.days || "").split(",").filter(Boolean)} onChange={(codes) => setStart(s.key, "days", DAYS.map(([code]) => code as string).filter((code) => codes.includes(code)).join(","))} values={DAYS.map(([code, label]) => [code, label])} />
      </Show>
      <Show when={s.start.kind === "change" && s.start.on_record === "Page" && s.start.on_action === "updated"}>
        <div class="hint">At most once every 5 minutes.</div>
      </Show>
      <Show when={s.start.missing && props.invalid?.card !== s.key}>
        <div class="hint">{tagGone(s.start, records()) ? TAG_GONE : `${records().some((r) => r.extension_id && r.extension_id === s.start.extension_id) ? "Collection removed" : "Extension removed"}, so this never starts.`}</div>
      </Show>
      <Show when={s.start.on_record === EXTENSION && entryOf(s.start)?.sealed}>
        <div class="hint">Encrypted: conditions see only tags and author.</div>
      </Show>
      <Show when={s.start.kind === "call"}>
        <div class="hint">{props.noInput === "tool" ? "Runs one tool: callers can't send text." : props.noInput === "news" ? "Reads your services: callers can't send text." : props.noInput === "key" ? "Holds a key: callers can't send text." : "Started by tokens allowed to run workflows."}</div>
      </Show>
      {/* The saved warning is about the start and clock as saved, so an edit to either clears it. */}
      <Show when={s.start.id && props.warning?.starts.includes(s.start.id) && !touched().has(s.key) && clockText() === savedClock}>
        <div class="hint">Never falls within the clock conditions.</div>
      </Show>
      {cardError(s.key)}
      {remove(`Remove start: ${capital(startPhrase(s.start, props.store.timeFormat, records()))}`, () => removeStart(s.key))}
    </div>
  );

  // A "Days of the week" card's menu, once chosen: ticking Mon to Fri under
  // "Chosen days" keeps the boxes rather than turning into "Weekdays".
  const [dayModes, setDayModes] = createStore<Record<number, string>>({});
  const dayMode = (x: ConditionCard) => dayModes[x.key] ?? (clockDays(x.c.days) === "weekdays" ? "weekdays" : clockDays(x.c.days) === "weekends" ? "weekends" : "chosen");
  const clockCard = (x: ConditionCard, i: () => number) => (
    <div class="wf-card" data-card={x.key} role="group" aria-label={`Clock condition ${i() + 1}`}>
      <div class="wf-fields">
        <Show when={x.c.kind === "time_between"} fallback={
          <Show when={x.c.kind === "day_in"} fallback={<span class="hint">{conditionPhrase(x.c, names(), props.store.timeFormat)}</span>}>
            <Field label="Days">
              <select value={dayMode(x)} onChange={(e) => {
                const v = e.currentTarget.value;
                setDayModes(x.key, v);
                patch(x.key, { days: v === "weekdays" ? WEEKDAYS : v === "weekends" ? WEEKEND : [] });
              }}>
                <option value="weekdays">Weekdays</option>
                <option value="weekends">Weekends</option>
                <option value="chosen">Chosen days</option>
              </select>
            </Field>
          </Show>
        }>
          <Field label="From">
            <input type="time" required value={String(x.c.from ?? "")} onInput={(e) => patch(x.key, { from: e.currentTarget.value })} />
          </Field>
          <Field label="To">
            <input type="time" required value={String(x.c.to ?? "")} onInput={(e) => patch(x.key, { to: e.currentTarget.value })} />
          </Field>
        </Show>
      </div>
      <Show when={x.c.kind === "day_in" && dayMode(x) === "chosen"}>
        <DayChecks codes={(x.c.days as string[] | undefined) ?? []} values={DAYS.map(([, label, name]) => [name, label])} onChange={(days) => patch(x.key, { days: DAY_NAMES_IN_ORDER.filter((d) => days.includes(d)) })} />
      </Show>
      {cardError(x.key)}
      {remove(removeLabel(x), () => removeCondition(x.key))}
    </div>
  );

  const names = (): Names => ({
    project: (id) => props.store.project(id)?.name,
    note: (id) => { const p = props.store.pages.get(id); return p ? noteTitle(p) : undefined; },
    member: (id) => props.store.memberName(id),
    records: records()
  });

  // The value of a maker or record condition, entered as its kind needs.
  function valueField(x: ConditionCard, k: Kind, off: boolean) {
    const key = k.key!;
    const v = () => x.c[key];
    // The visible label is only the comparison ("Is"); the name adds the field ("Tag is").
    const named = `${k.label} ${(k.compare ?? "").toLowerCase()}`;
    const pick = (options: () => [string, string][], blank?: string, missing?: () => string) =>
      menu(named, v, (value) => patch(x.key, { [key]: value }), options, blank, missing);
    switch (k.value) {
      case "maker": return (
        <>
          <Field label={k.compare!}>
            <select aria-label={named} value={String(v())} onChange={(e) => patch(x.key, { by: e.currentTarget.value, client: undefined })}>
              <For each={MAKERS}>{([value, label]) => <option value={value} selected={value === v()}>{label}</option>}</For>
            </select>
          </Field>
          <Show when={v() === "client"}>
            <Field label="Client">
              <input type="text" maxLength={MAX_TEXT} placeholder="Any" value={String(x.c.client ?? "")} onInput={(e) => patch(x.key, { client: e.currentTarget.value.trim() ? e.currentTarget.value : undefined })} />
            </Field>
          </Show>
        </>
      );
      case "tag": return <Field label={k.compare!}>{tagMenu(named, v, (tag) => patch(x.key, { [key]: tag }))}</Field>;
      case "project": return <Field label={k.compare!}>{pick(() => projects().map((p) => [p.id, p.name]), "Choose a project",() => names().project(String(v())) ?? "Deleted project")}</Field>;
      case "member": return <Field label={k.compare!}>{pick(() => props.store.assignable.map((m) => [m.user_id, m.name]), "Choose someone", () => names().member?.(String(v())) ?? "Former member")}</Field>;
      case "note": return <Field label={k.compare!}>{pick(() => folders().map((p) => [p.id, p.title || "Untitled"]), "Choose a folder",() => names().note(String(v())) ?? "Deleted folder")}</Field>;
      case "priority": return (
        <Field label={k.compare!}>
          <select aria-label={named} value={String(v())} onChange={(e) => patch(x.key, { priority: Number(e.currentTarget.value) })}>
            <For each={PRIORITIES}>{(label, i) => <option value={i()} selected={i() === v()}>{label}</option>}</For>
          </select>
        </Field>
      );
      case "bool": return (
        <Field label={k.compare!}>
          <select aria-label={named} value={v() === false ? "no" : "yes"} onChange={(e) => patch(x.key, { is: e.currentTarget.value === "yes" })}>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </Field>
      );
      case "source": return <Field label={k.compare!}>{pick(() => SOURCES.map(([a, b]) => [a, b]))}</Field>;
      case "field": {
        // A field no collection declares any more is tested as text.
        const type = () => fieldOf(x.c.field)?.type ?? "text";
        const ops = () => FIELD_OPS[type()];
        const compare = () => ops().find(([op]) => op === x.c.op)?.[1] ?? String(x.c.op);
        const fieldName = () => fieldOf(x.c.field)?.label ?? String(x.c.field);
        const valueName = () => `${fieldName()} ${compare().toLowerCase()}`;
        const valueInput = () => {
          if (type() === "bool") return (
            <Field label={compare()}>
              <select aria-label={valueName()} value={v() === false ? "no" : "yes"} onChange={(e) => patch(x.key, { value: e.currentTarget.value === "yes" })}>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </Field>
          );
          if (x.c.op === "within_days") return (
            <Field label={compare()}>
              <span class="wf-unit"><input type="number" inputMode="decimal" required aria-label={`${valueName()} days`} min={0} max={MAX_DAYS} value={String(v() ?? "")} onInput={(e) => patch(x.key, { value: numberIn(e.currentTarget) })} />days</span>
            </Field>
          );
          if (type() === "number") return (
            <Field label="Value">
              <input type="number" required aria-label={valueName()} step="any" value={String(v() ?? "")} onInput={(e) => patch(x.key, { value: numberIn(e.currentTarget) })} />
            </Field>
          );
          return (
            <Field label={ops().length > 1 ? "Value" : compare()}>
              <input type="text" required aria-label={valueName()} maxLength={MAX_TEXT} value={String(v() ?? "")} onInput={(e) => patch(x.key, { value: e.currentTarget.value })} />
            </Field>
          );
        };
        return (
          <>
            <Show when={ops().length > 1}>
              <Field label="Comparison">
                <select aria-label={`${fieldName()} comparison`} value={String(x.c.op)} onChange={(e) => patch(x.key, { op: e.currentTarget.value })}>
                  <For each={ops()}>{([op, label]) => <option value={op} selected={op === x.c.op}>{label}</option>}</For>
                </select>
              </Field>
            </Show>
            {valueInput()}
          </>
        );
      }
      case "days": return (
        <Field label={k.compare!}>
          <span class="wf-unit"><input type="number" inputMode="decimal" required aria-label={`${named} days`} min={0} max={MAX_DAYS} value={String(v() ?? "")} onInput={(e) => patch(x.key, { days: numberIn(e.currentTarget) })} />days</span>
        </Field>
      );
      default: return (
        <Field label={k.compare!}>
          <input type="text" required aria-label={named} disabled={off} maxLength={MAX_TEXT} value={String(v() ?? "")} onInput={(e) => patch(x.key, { [key]: e.currentTarget.value })} />
        </Field>
      );
    }
  }

  // `groupNumber`: the number of the group it is in, where clock kinds are
  // not offered and the group carries the "Applies to" note.
  const conditionCard = (x: ConditionCard, i: () => number, groupNumber: (() => number) | null) => {
    const inGroup = !!groupNumber;
    const k = () => kindOf(x.c.kind);
    // A title the server can't read: kept as saved, but it never passes.
    const off = () => isTitle(k()) && sealed(k()!.record);
    const fieldKinds = () => KINDS.filter((kind) => kind.kind !== "record_field" && (kind.kind === x.c.kind || (offered().has(kind.kind) && (kind.clock ? !inGroup && clockFree().includes(kind) : !deletedOnly() || kind.value === "maker"))));
    const group = (record: string | null) => fieldKinds().filter((kind) => !kind.clock && kind.record === record);
    const option = (kind: Kind) => <option value={kind.kind} selected={kind.kind === x.c.kind} disabled={kind.kind !== x.c.kind && isTitle(kind) && sealed(kind.record)}>{kind.label}</option>;
    // Each field of the watched collections is its own entry; a saved field
    // no longer offered stays chosen.
    const selected = () => (x.c.kind === "record_field" ? `record_field:${String(x.c.field)}` : x.c.kind);
    const fieldOptions = () => {
      const list: [string, string][] = (recordKinds().some((kind) => kind.kind === "record_field") ? fields() : []).map((f) => [`record_field:${f.field}`, f.label]);
      if (x.c.kind === "record_field" && !list.some(([v]) => v === selected())) list.push([selected(), String(x.c.field)]);
      return list;
    };
    const fieldGroup = () => (watchedCollections().length === 1 ? titleAndExtension(watchedCollections()[0])[0] : "Extension records");
    // The refused save's reason replaces the gone note.
    const note = () => (x.gone ? (props.invalid?.card === x.key ? null : goneNote(x.c))
      : off() ? `${capital(recordLabel(k()!.record))}s are encrypted, so titles can't be read.`
      : !inGroup && deletedOnly() && x.c.kind !== "made_by" ? NEVER_ON_DELETE
      : !inGroup && k() ? applies([x.c.kind]) : null);
    return (
      <div class="wf-card" data-card={x.key} role="group" aria-label={groupNumber ? `Group ${groupNumber()}, condition ${i() + 1}` : `Condition ${i() + 1}`}>
        <Show when={k()} fallback={<div class="hint">{conditionPhrase(x.c, names())}</div>}>
          <div class="wf-fields wf-pair">
            <Field label="Field">
              <select value={selected()} disabled={off()} onChange={(e) => chooseKind(x.key, e.currentTarget.value)}>
                <Show when={!inGroup && fieldKinds().some((kind) => kind.clock)}>
                  <optgroup label="Clock"><For each={fieldKinds().filter((kind) => kind.clock)}>{option}</For></optgroup>
                </Show>
                <For each={group(null)}>{option}</For>
                <For each={records().filter((r) => r.record !== EXTENSION)}>{(r) => (
                  <Show when={group(r.record).length}>
                    <optgroup label={capital(r.label)}><For each={group(r.record)}>{option}</For></optgroup>
                  </Show>
                )}</For>
                <Show when={fieldOptions().length}>
                  <optgroup label={fieldGroup()}>
                    <For each={fieldOptions()}>{([value, label]) => <option value={value} selected={value === selected()}>{label}</option>}</For>
                  </optgroup>
                </Show>
              </select>
            </Field>
            {valueField(x, k()!, off())}
          </div>
        </Show>
        <Show when={note()}><div class="hint">{note()}</div></Show>
        {cardError(x.key)}
        {remove(removeLabel(x), () => removeCondition(x.key))}
      </div>
    );
  };

  const groupCard = (g: GroupCard) => {
    const word = () => (draft().match === "any" ? "All of" : "Any of");
    const note = () => (deletedOnly() && g.items.some((x) => x.c.kind !== "made_by") ? NEVER_ON_DELETE : applies(g.items.map((x) => x.c.kind)));
    const number = () => draft().items.filter(isGroup).indexOf(g) + 1;
    return (
      <div class="wf-card wf-group" data-card={g.key} role="group" aria-label={`Group ${number()}, ${word().toLowerCase()}`}>
        <div class="wf-group-head group-label">{word()}</div>
        <Show when={note()}><div class="hint">{note()}</div></Show>
        <div class="wf-list">
          <For each={g.items}>{(x, j) => (
            <>
              <Show when={j() > 0}><div class="wf-join">{draft().match === "any" ? "and" : "or"}</div></Show>
              {conditionCard(x, j, number)}
            </>
          )}</For>
        </div>
        <div class="wf-adds">
          <Button size="sm" variant="ghost" type="button" disabled={full()} aria-label={`Add condition to group ${number()}`} onClick={() => addToGroup(g.key)}>Add condition</Button>
        </div>
        {remove(`Remove group ${number()}`, () => removeGroup(g.key))}
      </div>
    );
  };

  if (props.owned) {
    return (
      <div class="ai-fields" ref={root}>
        <div class="field wide">
          <span class="label">When</span>
          <div class="hint"><Facts of={blocksHint({ starts: draft().starts.map((s) => s.start), conditions: conditionsOf(draft()) }, names(), props.store.timeFormat)} /></div>
        </div>
        <For each={draft().starts}>{(s) => (
          <Show when={s.start.kind === "schedule"}>
            <Field label="Time">
              <input type="time" required value={s.start.run_at ?? ""} onInput={(e) => setStart(s.key, "run_at", e.currentTarget.value)} />
            </Field>
          </Show>
        )}</For>
      </div>
    );
  }

  const top = () => (draft().match === "any" ? "or" : "and");
  return (
    <div class="wf-blocks" ref={root}>
      <div class="wf-section" role="group" aria-labelledby="workflow-when">
        <span class="label" id="workflow-when">When</span>
        <Show when={draft().starts.length} fallback={
          <div class="wf-empty">
            <span class="quiet">Only when you run it</span>
            <Show when={startable()}><Button size="sm" variant="ghost" type="button" onClick={addStart}>Add start</Button></Show>
          </div>
        }>
          <div class="wf-list">
            <For each={draft().starts}>{(s, i) => (
              <>
                <Show when={i() > 0}><div class="wf-join">or</div></Show>
                {startCard(s, i)}
              </>
            )}</For>
          </div>
          <div class="wf-adds">
            <Show when={startable()}>
              <Button size="sm" variant="ghost" type="button" disabled={draft().starts.length >= MAX_STARTS} onClick={addStart}>Add start</Button>
            </Show>
            <Show when={!hasConditions() && conditionable()}><Button size="sm" variant="ghost" type="button" onClick={addCondition}>Add condition</Button></Show>
            <Show when={draft().starts.length >= MAX_STARTS}><span class="quiet">At most {MAX_STARTS} starts</span></Show>
          </div>
        </Show>
        <For each={changeRecords().filter((r) => writers()[r]?.length)}>{(record) => (
          <div class="hint">{writersHint(writers()[record], record, draft().starts.filter((s) => s.start.kind === "change" && s.start.on_record === record).map((s) => actionOf(s.start)))}</div>
        )}</For>
      </div>
      <Show when={hasConditions()}>
        <div class="wf-section" role="group" aria-labelledby="workflow-only-if">
          <span class="label" id="workflow-only-if">Only if</span>
          <Show when={draft().clock.length}>
            <div class="wf-list">
              <For each={draft().clock}>{(x, i) => (
                <>
                  <Show when={i() > 0}><div class="wf-join">and</div></Show>
                  {clockCard(x, i)}
                </>
              )}</For>
            </div>
          </Show>
          <Show when={draft().clock.length && draft().items.length}><div class="wf-join">and</div></Show>
          <Show when={draft().starts.length} fallback={<div class="hint">Conditions need a start.</div>}>
            <Show when={unchecked()}><div class="hint">{unchecked()}</div></Show>
          </Show>
          <Show when={draft().items.length > 1}>
            <div class="wf-fields wf-match">
              <Field label="Conditions that must hold">
                <select value={draft().match} onChange={(e) => set("match", e.currentTarget.value as "all" | "any")}>
                  <option value="all">All of</option>
                  <option value="any">Any of</option>
                </select>
              </Field>
            </div>
          </Show>
          <Show when={draft().items.length}>
            <div class="wf-list">
              <For each={draft().items}>{(item, i) => (
                <>
                  <Show when={i() > 0}><div class="wf-join">{top()}</div></Show>
                  {isGroup(item) ? groupCard(item) : conditionCard(item, i, null)}
                </>
              )}</For>
            </div>
          </Show>
          <div class="wf-adds">
            <Button size="sm" variant="ghost" type="button" disabled={!newCondition()} onClick={addCondition}>Add condition</Button>
            <Show when={recordKinds().length}>
              <Button size="sm" variant="ghost" type="button" disabled={full() || groups() >= MAX_GROUPS} onClick={addGroup}>Add group</Button>
            </Show>
            <Show when={full()} fallback={<Show when={recordKinds().length && groups() >= MAX_GROUPS}><span class="quiet">At most {MAX_GROUPS} groups</span></Show>}>
              <span class="quiet">At most {MAX_CONDITIONS} conditions</span>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

// Day checkboxes: `values` pairs each value with its label.
function DayChecks(props: { codes: string[]; values: (readonly [string, string])[]; onChange: (codes: string[]) => void }): JSX.Element {
  return (
    <div class="checks" role="group" aria-label="Days">
      <For each={props.values}>{([value, label]) => (
        <label><input type="checkbox" checked={props.codes.includes(value)} onChange={(e) => props.onChange(e.currentTarget.checked ? [...props.codes, value] : props.codes.filter((c) => c !== value))} />{label}</label>
      )}</For>
    </div>
  );
}
