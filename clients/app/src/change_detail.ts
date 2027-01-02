// What a proposed change sets, in the app's words: the day and time, the
// priority, and each changed field.
import type { Store } from "./store";
import type { AiAction, CalendarEvent, Task } from "./types";
import { itemLabel } from "./ai_session";
import { eventTimes, serverDay, workspaceTime } from "./event_times";
import { FIELD_LABELS } from "./field_labels";
import { fmtBefore, fmtDay, fmtMinutes, fmtTime, fmtTimeSpan, noteTitle, parseTime } from "./format";
import type { OwnCollection } from "./extensions/own";
import { ownLabel, ownOf, ownPerson } from "./own_words";
import { parseRule } from "./recurrence";
import { repeatText } from "./repeat";
import { PRIORITIES } from "./task_choices";
import { wasmLoaded } from "./wasm";
import { allDayDays, calendarZone, dayOf, validTimezone, zoneCity } from "./zone";

type Clock = { today: string; timeFormat?: string | undefined; zone?: string | undefined };
type Times = { start: Date | null; end: Date | null; allDay: boolean; zone?: string | undefined; recurrence?: unknown };

// On the clock of the zone that an open calendar shows, else the workspace's.
export const clockOf = (store: Store | undefined, zone = calendarZone() ?? store?.timezone): Clock => ({ today: (zone === store?.timezone && store?.today?.date) || dayOf(new Date(), zone), timeFormat: store?.timeFormat, zone });

// The clock a change's times are shown on: a new event's is that of the
// timezone it names, which is shown beside them.
export const changeClock = (store: Store, action: AiAction): Clock => clockOf(store, (action.tool === "events_create" && validTimezone(action.arguments.timezone as string | null)) || undefined);

export function moment(at: Date, clock: Clock) {
  return `${fmtDay(dayOf(at, clock.zone), clock.today)} ${fmtTime(at.toISOString(), clock.timeFormat, clock.zone)}`;
}

function repeats(recurrence: unknown, clock: Clock): string {
  const rule = typeof recurrence === "string" && recurrence && wasmLoaded() ? parseRule(recurrence) : null;
  return rule ? repeatText(rule, clock.today) : "";
}

// An event's day, time and repeat: "tomorrow, 07:00 – 07:30, daily". An all-day
// event's days are the ones in its own zone, `times.zone`.
export function eventWhen(times: Times, clock: Clock): string {
  const { start, end } = times;
  if (!start) return "";
  const day = (ymd: string) => fmtDay(ymd, clock.today);
  const out: string[] = [];
  if (times.allDay) {
    const { first, last } = allDayDays(start.toISOString(), end?.toISOString(), times.zone || clock.zone);
    out.push(first === last ? day(first) : `${day(first)} – ${day(last)}`);
  } else out.push(day(dayOf(start, clock.zone)), fmtTimeSpan(start.toISOString(), end?.toISOString(), clock.timeFormat, clock.zone));
  return [...out, repeats(times.recurrence, clock)].filter(Boolean).join(", ");
}

const listed = new Intl.ListFormat("en-GB");

// A task's title by its id. `new:<id>` is a task that another change makes.
function taskTitle(store: Store | undefined, id: string) {
  const made = id.startsWith("new:") ? store?.ai.actions.get(id.slice(4).toLowerCase()) : undefined;
  return (made ? itemLabel(made) : store?.tasks.get(id)?.title) || "a task";
}

export const isBlank = (value: unknown) => value == null || value === "" || (Array.isArray(value) && !value.length);

export function fieldValue(store: Store | undefined, key: string, value: unknown): string {
  // An event without a choice follows the member's setting.
  if (key === "reminder") {
    const before = String(value ?? store?.pref("event_reminder") ?? "off");
    return before === "off" ? "none" : fmtBefore(Number(before));
  }
  if (isBlank(value)) return "none";
  const clock = clockOf(store);
  switch (key) {
    case "due_on": case "original_date": return fmtDay(String(value), clock.today);
    case "scheduled_at": case "snoozed_until": { const at = workspaceTime(store, value); return at ? moment(at, clock) : String(value); }
    case "duration_minutes": return fmtMinutes(Number(value)) || "none";
    case "priority": return PRIORITIES[Number(value)]?.[1] || String(value);
    case "project_id": return store?.projects.get(String(value))?.name || "a project";
    case "page_id": { const page = store?.pages.get(String(value)); return page?.title ? noteTitle(page) : "a note"; }
    case "parent_id": return taskTitle(store, String(value));
    case "reminder_minutes": return fmtBefore(Number(value));
    case "assignee": return String(value).toLowerCase() === "me" ? store?.memberName(store.me?.user.id) || "you" : store?.memberName(String(value)) || String(value);
    case "blocked_by": return listed.format((value as string[]).map((id) => taskTitle(store, id)));
    // The model can send any JSON, such as days joined with commas.
    case "excluded_dates": return listed.format([value].flat().filter((sent) => typeof sent !== "object").join().split(",").map((sent) => {
      const day = serverDay(sent);
      return day ? fmtDay(day, clock.today) : sent.trim();
    })) || "none";
    case "tags": return (value as string[]).map((t) => `#${t}`).join(" ");
    case "status": return value === "wont_do" ? "won't do" : String(value);
    case "timezone": return zoneCity(String(value));
    case "recurrence": return repeats(value, clock) || String(value);
    case "record_refs": { const n = (value as unknown[]).length; return `${n} ${n === 1 ? "record" : "records"}`; }
    default: return value === true ? "yes" : value === false ? "no" : String(value);
  }
}

export const labelOf = (key: string) => FIELD_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, " ");

export type FieldChange = { label: string; from: string; to: string };

// Text too long for a row.
const LONG = new Set(["notes", "description"]);

// Fields that name other records, whose names this device may not know.
const NAMES_OTHERS = new Set(["project_id", "page_id", "parent_id", "blocked_by", "record_refs"]);
const idsIn = (value: unknown) => (isBlank(value) ? "" : [value].flat().map(String).sort().join());

// One changed field. `from` is empty when the record as it was isn't known, or
// who had it isn't yet, and the answer is null when the field stays as it is.
function fieldChange(store: Store | undefined, before: Task | CalendarEvent | undefined, key: string, next: unknown): FieldChange | null {
  // "High priority" already names the field.
  const label = key === "priority" ? "" : labelOf(key);
  if (LONG.has(key)) return { label, from: "", to: isBlank(next) ? "removed" : "edited" };
  const to = fieldValue(store, key, next);
  if (!before) return { label, from: "", to };
  const assignee = key === "assignee" ? (before as Task).assignee_id : undefined;
  const now = key === "assignee" ? null : (before as unknown as Record<string, unknown>)[key];
  if (assignee && assignee === (String(next).toLowerCase() === "me" ? store?.me?.user.id : next)) return null;
  const from = assignee ? store?.memberName(assignee) || (store?.members.length ? "a former member" : "") : fieldValue(store, key, now);
  if (from !== to) return { label, from, to };
  return NAMES_OTHERS.has(key) && idsIn(now) !== idsIn(next) ? { label, from: "", to: "changed" } : null;
}

// Where a change came from, and what the app never shows.
const UNSHOWN = new Set(["id", "source_anchor", "differs_from", "confirm", "anyway", "series_id"]);

export const shownFields = (args: Record<string, unknown>) => Object.entries(args).filter(([key]) => !UNSHOWN.has(key));

const changesOf = (store: Store | undefined, task: Task | undefined, fields: [string, unknown][]) =>
  fields.map(([key, value]) => fieldChange(store, task, key, value)).filter((c): c is FieldChange => !!c);

// The fields a change to an existing task sets.
export const taskChanges = (store: Store | undefined, task: Task | undefined, action: AiAction): FieldChange[] => changesOf(store, task, shownFields(action.arguments));

// The fields that an update sets, with what each had before. Null for a change
// of another kind. `before`: the event, where this device doesn't hold it.
export function changedFields(store: Store, action: AiAction, before?: CalendarEvent): FieldChange[] | null {
  if (action.remote) return null;
  if (action.tool === "events_update") return eventFields(store, action, before).flat();
  return action.tool === "tasks_update" || action.tool === "tasks_schedule" ? taskChanges(store, store.tasks.get(String(action.arguments.id)), action) : null;
}

const changeText = ({ label, from, to }: FieldChange) => [label, from ? `${from} → ${to}` : to].filter(Boolean).join(" ");

// The lines of a row that say something, each fact after a comma.
const linesOf = (...lines: string[][]) => lines.map((facts) => facts.filter(Boolean).join(", ")).filter(Boolean);

const EVENT_TIMES = new Set(["starts_at", "ends_at", "all_day", "recurrence"]);

// Its times, then its other fields.
function eventFields(store: Store, action: AiAction, found?: CalendarEvent): [FieldChange[], FieldChange[]] {
  const args = action.arguments;
  // Once accepted, the event no longer reads as it did before.
  const before = action.status === "proposed" ? store.cachedEvents().find((e) => e.id === args.id) ?? found : undefined;
  const clock = clockOf(store);
  const when: FieldChange[] = [];
  if (Object.keys(args).some((key) => EVENT_TIMES.has(key) || key === "timezone")) {
    const times = eventTimes(store, action);
    const to = eventWhen({ ...times, recurrence: args.recurrence === undefined ? before?.recurrence : args.recurrence }, clock);
    const from = before ? eventWhen({
      start: parseTime(before.series_starts_at ?? before.starts_at), end: parseTime(before.series_ends_at ?? before.ends_at),
      allDay: !!before.all_day, zone: before.timezone ?? undefined, recurrence: before.recurrence
    }, clock) : "";
    if (to && from !== to) when.push({ label: "", from, to });
    // An event that this device doesn't have shows each part that is named.
    if (!to && times.end) when.push({ label: labelOf("ends_at"), from: "", to: times.allDay ? fmtDay(dayOf(new Date(times.end.getTime() - 1), times.zone), clock.today) : moment(times.end, clock) });
    if (!to && args.all_day !== undefined) when.push({ label: labelOf("all_day"), from: "", to: fieldValue(store, "all_day", args.all_day) });
    if (!before && args.recurrence !== undefined && (!to || !args.recurrence)) when.push({ label: labelOf("recurrence"), from: "", to: repeats(args.recurrence, clock) || (args.recurrence ? "changed" : "none") });
  }
  const rest = shownFields(args).filter(([key]) => !EVENT_TIMES.has(key)).map(([key, value]) => fieldChange(store, before, key, value)).filter((c): c is FieldChange => !!c);
  return [when, rest];
}

// A task's fields for the first line, in the order they are read.
const TASK_TIMES = ["scheduled_at", "due_on", "duration_minutes", "priority"];
const REST = ["location", "reminder", "reminder_minutes", "snoozed_until", "assignee", "blocked_by", "parent_id", "project_id", "page_id", "record_refs", "source_text", "tags", "original_date", "excluded_dates", "timezone", "meeting_url", "notes", "description"];

// One field of a new task or event, as a row in a list would show it.
export function newField(store: Store | undefined, key: string, value: unknown): string {
  if (isBlank(value) || value === false) return "";
  const shown = fieldValue(store, key, value);
  switch (key) {
    case "priority": case "duration_minutes": return value ? shown : "";
    case "scheduled_at": case "project_id": case "tags": case "location": return shown;
    case "due_on": return `due ${shown}`;
    case "reminder": case "reminder_minutes": return `reminder ${shown.toLowerCase()}`;
    case "snoozed_until": return `snoozed until ${shown}`;
    case "assignee": return `for ${shown}`;
    case "blocked_by": return `blocked by ${shown}`;
    case "parent_id": return `part of ${shown}`;
    case "page_id": case "record_refs": return `linked to ${shown}`;
    case "original_date": return `in place of ${shown}`;
    case "excluded_dates": return `skips ${shown}`;
    case "timezone": return value === store?.timezone && value === clockOf(store).zone ? "" : `${shown} time`;
    case "meeting_url": return "with a meeting link";
    case "notes": return "with notes";
    case "source_text": return `from “${shown}”`;
    case "description": return "with a description";
    // A field that this app has no words for still shows.
    default: return `${labelOf(key)} ${shown}`;
  }
}

function newFields(store: Store | undefined, args: Record<string, unknown>, leaveOut: Set<string>): string[] {
  const keys = shownFields(args).map(([key]) => key).filter((key) => key !== "title" && !leaveOut.has(key));
  const place = (key: string) => (REST.includes(key) ? REST.indexOf(key) : REST.length);
  return keys.sort((a, b) => place(a) - place(b)).map((key) => newField(store, key, args[key]));
}

// What a waiting or saved change to a task sets, in up to two lines: when and
// how urgent, then the rest. `leaveOut` names the fields of a new task that
// the row shows itself.
export function taskDetail(store: Store | undefined, action: AiAction, leaveOut: string[] = []): string[] {
  const args = action.arguments;
  if (action.tool === "tasks_create") {
    const at = workspaceTime(store, args.scheduled_at);
    const planned = at && dayOf(at, clockOf(store).zone) === args.due_on ? ["due_on"] : [];
    const first = TASK_TIMES.filter((key) => ![...leaveOut, ...planned].includes(key));
    return linesOf(first.map((key) => newField(store, key, args[key])), newFields(store, args, new Set([...TASK_TIMES, ...leaveOut])));
  }
  // Once accepted, the task no longer reads as it did before.
  const before = action.status === "proposed" ? store?.tasks.get(String(args.id)) : undefined;
  const [first, rest] = [true, false].map((times) => changesOf(store, before, shownFields(args).filter(([key]) => TASK_TIMES.includes(key) === times)).map(changeText));
  return linesOf(first, rest);
}

// The fields of a new record of an own collection, in its order: "Lent to
// Priya Raman, Date lent Sat 12 Dec, Returned". An update's summary has its
// changes, but for an encrypted record's.
function ownDetail(store: Store, own: OwnCollection, action: AiAction): string[] {
  const updates = !action.tool.endsWith("_create");
  if (updates && action.summary.includes("“")) return [];
  const { today } = clockOf(store);
  return linesOf(own.order.map((key) => {
    const value = action.arguments[key];
    const label = ownLabel(own, key) ?? labelOf(key);
    if (isBlank(value) || action.summary.includes(`“${value}”`)) return "";
    if (typeof value === "boolean") return updates ? `${label} ${value ? "yes" : "no"}` : value ? label : "";
    const shown = ownPerson(store, value) ?? (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? fmtDay(value, today) : String(value));
    return shown && `${label} ${shown}`;
  }));
}

const DAY_OR_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}.*)?$/;

// What a change's row says after its name, in up to two lines. None when the
// name says it all.
export function changeDetail(store: Store, action: AiAction, leaveOut: string[] = []): string[] {
  if (action.remote) return [];
  const args = action.arguments;
  switch (action.tool) {
    case "tasks_create": case "tasks_update": case "tasks_schedule": return taskDetail(store, action, leaveOut);
    case "events_create": return linesOf([eventWhen({ ...eventTimes(store, action), recurrence: args.recurrence }, changeClock(store, action))], newFields(store, args, action.moves ? new Set([...EVENT_TIMES, "original_date"]) : EVENT_TIMES));
    case "events_update": return linesOf(...eventFields(store, action).map((fields) => fields.map(changeText)));
    case "events_delete": {
      const event = store.cachedEvents().find((e) => e.id === args.id);
      return event ? linesOf([eventWhen({ ...eventTimes(store, action), recurrence: event.recurrence }, clockOf(store))]) : [];
    }
    default: {
      // A line suggested from words of the note, and those words.
      if (action.tool === "notes_upsert" && args.source_text) return linesOf([args.entries].flat().map(String), [newField(store, "source_text", args.source_text)]);
      // A daily note's name is its day.
      if (action.tool.startsWith("notes_")) return [];
      const own = ownOf(store, action);
      if (own) return ownDetail(store, own, action);
      // An extension's record: its days and times.
      const clock = clockOf(store);
      return linesOf(shownFields(args).flatMap(([key, value]) => {
        if (typeof value !== "string" || !DAY_OR_TIME.test(value)) return [];
        // A record without a name is named by its day.
        if (action.summary.includes(`“${value}”`)) return [];
        return [`${labelOf(key)} ${value.length > 10 ? fieldValue(store, "scheduled_at", value) : fmtDay(value, clock.today)}`];
      }));
    }
  }
}
