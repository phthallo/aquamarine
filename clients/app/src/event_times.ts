// The times a proposed event has once accepted, read as the server reads them.
import type { Store } from "./store";
import type { AiAction, CalendarEvent } from "./types";
import { parseTime } from "./format";
import { occurrencesIn, occursAfter, parseRule, ruleWords, shiftDay } from "./recurrence";
import { wasmLoaded } from "./wasm";
import { allDayDays, dayOf, instant, validTimezone } from "./zone";

export const TIME_PASSED = "This time has passed.";

// The event a change is for, if this device has it.
const eventOf = (store: Store, action: AiAction): CalendarEvent | undefined => store.cachedEvents().find((e) => e.id === action.arguments.id);

// The zone the server reads the change's times in when they name no offset:
// the event's own, else the workspace's, which is UTC until one is set.
function eventZone(store: Store, action: AiAction, before = eventOf(store, action)): string {
  const { timezone } = action.arguments;
  const own = timezone === undefined ? before?.timezone : timezone;
  return validTimezone(typeof own === "string" ? own : null) ?? store.timezone ?? "UTC";
}

const DAY = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/;

// The day a value starts with as the server's `parse_date` reads it, in
// YYYY-MM-DD: a month or day may have one digit. Null for a day that isn't on
// the calendar, such as 2026-13-45.
export function serverDay(value: unknown): string | null {
  const found = typeof value === "string" && DAY.exec(value);
  const day = found ? found.slice(1).map((n) => n.padStart(2, "0")).join("-") : null;
  return day && shiftDay(day, 0) === day ? day : null;
}

const WITHOUT_OFFSET = /^(?:[Tt ](\d{2}):(\d{2})(?::[\d.]+)?)?\s*$/;

// A time as the server's `parse_time` reads it: without an offset it is on
// the clock of `zone`, and a day alone is that day's midnight there.
function serverTime(value: unknown, zone: string): Date | null {
  const day = serverDay(value);
  if (!day) return null;
  const time = (value as string).replace(DAY, "");
  const local = WITHOUT_OFFSET.exec(time);
  return local ? instant(day, Number(local[1] ?? 0), Number(local[2] ?? 0), zone) : parseTime(day + time);
}

// The time that a task's or record's change sets.
export const workspaceTime = (store: Store | undefined, value: unknown): Date | null => serverTime(value, store?.timezone ?? "UTC");

// A time that `action` names, whichever record it changes.
export const changeTime = (store: Store, action: AiAction, value: unknown): Date | null =>
  action.tool.startsWith("events_") ? serverTime(value, eventZone(store, action)) : workspaceTime(store, value);

// An event's change with its times as instants, for code that reads them
// without the zone they are in.
export function withInstants(store: Store, action: AiAction): AiAction {
  const args = { ...action.arguments };
  for (const key of ["starts_at", "ends_at"]) {
    const at = changeTime(store, action, args[key]);
    if (at) args[key] = at.toISOString();
  }
  if (action.tool === "events_update" && args.starts_at && !args.ends_at) args.ends_at = eventTimes(store, action).end?.toISOString();
  return { ...action, arguments: args };
}

// The end of an event moved to `start` that keeps its length. An all-day event
// keeps its number of days, which a clock change can make longer or shorter.
function movedEnd(start: Date, before: { start: string; end: string }, allDay: boolean, zone: string): Date {
  if (!allDay) return new Date(start.getTime() + Date.parse(before.end) - Date.parse(before.start));
  const { first, last } = allDayDays(before.start, before.end, zone);
  const day = new Date(`${dayOf(start, zone)}T00:00Z`);
  day.setUTCDate(day.getUTCDate() + (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1);
  return instant(day.toISOString().slice(0, 10), 0, 0, zone);
}

// The start and end an event has once the change is accepted. A move keeps
// what it doesn't name, and one of the start alone the event's length.
export function eventTimes(store: Store, action: AiAction): { start: Date | null; end: Date | null; allDay: boolean; zone: string } {
  const args = action.arguments;
  const before = eventOf(store, action);
  const zone = eventZone(store, action, before);
  const start = serverTime(args.starts_at ?? before?.series_starts_at ?? before?.starts_at, zone);
  const allDay = (args.all_day ?? before?.all_day) === true;
  const was = before && { start: before.series_starts_at ?? before.starts_at, end: before.series_ends_at ?? before.ends_at };
  let end = was && start && args.starts_at && !args.ends_at ? movedEnd(start, was, allDay, zone) : serverTime(args.ends_at ?? was?.end, zone);
  // An all-day event may name its one day as both start and end.
  if (allDay && start && (!end || end.getTime() === start.getTime())) end = new Date(start.getTime() + 86_400_000);
  return { start, end, allDay, zone };
}

// The server stores a proposal's arguments as the model sent them.
const skippedDays = (args: AiAction["arguments"], before?: CalendarEvent) =>
  Array.isArray(args.excluded_dates) ? args.excluded_dates : before?.excluded_dates;

// For a title: the times `eventTimes` gives, or for a repeating event those
// of the occurrence that comes next, with the repeat in words. Null for one
// until the WebAssembly has loaded.
export function nextTimes(store: Store, action: AiAction): (ReturnType<typeof eventTimes> & { repeat: string }) | null {
  const times = eventTimes(store, action);
  const args = action.arguments;
  const before = eventOf(store, action);
  const recurrence = args.recurrence === undefined ? before?.recurrence : args.recurrence;
  if (!recurrence || !times.start || !times.end) return { ...times, repeat: "" };
  if (!wasmLoaded()) return null;
  const rule = parseRule(String(recurrence));
  if (!rule) return { ...times, repeat: "" };
  const series = {
    recurrence, all_day: times.allDay, timezone: times.zone, excluded_dates: skippedDays(args, before),
    starts_at: times.start.toISOString(), ends_at: times.end.toISOString()
  } as CalendarEvent;
  const now = Date.now();
  const today = dayOf(new Date(now), times.zone);
  // A month holds the next one of most rules.
  for (const days of [31, 366, 366 * rule.interval * ((series.excluded_dates?.length ?? 0) + 1)]) {
    const next = occurrencesIn(series, today, shiftDay(today, days)).find((one) => Date.parse(one.ends_at) > now);
    if (next) return { ...times, start: new Date(next.starts_at), end: new Date(next.ends_at), repeat: ruleWords(rule) };
  }
  return { ...times, repeat: ruleWords(rule) };
}

// Whether the time a proposed event is for went by while it waited: for a
// repeating one, its last time. An event that was already over when proposed
// is a record of the past. A move needs the event itself, for the times it
// doesn't name. False for a repeating one until the WebAssembly has loaded.
export function timePassed(store: Store, action: AiAction, now: number): boolean {
  if (action.status !== "proposed") return false;
  const args = action.arguments;
  const move = action.tool === "events_update";
  if (!move && action.tool !== "events_create") return false;
  const before = move ? eventOf(store, action) : undefined;
  if (move && (!before || (!args.starts_at && !args.ends_at))) return false;
  const { start, end, zone } = eventTimes(store, action);
  if (!start) return false;
  const over = Math.max(start.getTime(), end?.getTime() ?? 0);
  const proposed = new Date(action.created_at).getTime();
  const recurrence = args.recurrence === undefined ? before?.recurrence : args.recurrence;
  if (!recurrence) return over <= now && !(proposed >= over);
  if (!wasmLoaded()) return false;
  const series = {
    recurrence, timezone: zone, excluded_dates: skippedDays(args, before),
    starts_at: start.toISOString(), ends_at: new Date(over).toISOString()
  } as CalendarEvent;
  return !occursAfter(series, now) && occursAfter(series, proposed);
}
