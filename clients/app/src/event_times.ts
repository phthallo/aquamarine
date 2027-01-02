// The times a proposed event has once accepted, read as the server reads them.
import type { Store } from "./store";
import type { AiAction, CalendarEvent } from "./types";
import { occurrencesIn, occursAfter, parseRule, ruleWords, shiftDay } from "./recurrence";
import { wasmLoaded } from "./wasm";
import { allDayDays, dayOf, instant, validTimezone } from "./zone";

export const TIME_PASSED = "Time has passed";

// The event a change is for, if this device has it.
const eventOf = (store: Store, action: AiAction): CalendarEvent | undefined => store.cachedEvents().find((e) => e.id === action.arguments?.id);

// The zone the server reads the change's times in when they name no offset:
// the event's own, else the workspace's, which is UTC until one is set.
function eventZone(store: Store, action: AiAction, before = eventOf(store, action)): string {
  const timezone = action.arguments?.timezone;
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

// The hour, minute, second and its fraction, then the offset: Z, or its sign, hours and minutes.
const TIME = /^(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(\.\d+)?)?\s*(?:(z|utc)|([+-])(\d{2}):?(\d{2})?)?)?\s*$/i;

// A time as the server's `parse_time` reads it: without an offset it is on
// the clock of `zone`, and a day alone is that day's midnight there.
function serverTime(value: unknown, zone: string): Date | null {
  const day = serverDay(value);
  if (!day) return null;
  const time = TIME.exec((value as string).replace(DAY, ""));
  if (!time) return null;
  const [hour, minute, second, fraction] = time.slice(1, 5).map((n) => Number(n ?? 0));
  if (hour > 23 || minute > 59 || second > 60) return null;
  const [, , , , , utc, sign, hours, minutes] = time;
  if (!utc && !sign) return instant(day, hour, minute, zone);
  const offset = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * (sign === "-" ? -1 : 1);
  return new Date(Date.parse(day) + ((hour * 60 + minute - offset) * 60 + second) * 1000 + Math.round(fraction * 1000));
}

// The time that a task's or record's change sets.
export const workspaceTime = (store: Store | undefined, value: unknown): Date | null => serverTime(value, store?.timezone ?? "UTC");

// A time that a change of an event sends. A move of an all-day event takes a
// midnight, in whatever zone, as its day as written (the server's `write_days`).
function sentTime(action: AiAction, value: unknown, allDay: boolean, zone: string): Date | null {
  const at = serverTime(value, zone);
  const midnight = at && allDay && action.tool === "events_update" && (value as string).slice(11, 16) === "00:00";
  return midnight ? serverTime((value as string).slice(0, 10), zone) : at;
}

// A time that `action` names, whichever record it changes.
export const changeTime = (store: Store, action: AiAction, value: unknown): Date | null =>
  action.tool.startsWith("events_") ? sentTime(action, value, isAllDay(action, eventOf(store, action)), eventZone(store, action)) : workspaceTime(store, value);

// The end of an event moved to `start` that keeps its length. An all-day event
// keeps its number of days, which a clock change can make longer or shorter.
function movedEnd(start: Date, before: { start: string; end: string }, allDay: boolean, zone: string): Date {
  if (!allDay) return new Date(start.getTime() + Date.parse(before.end) - Date.parse(before.start));
  const { first, last } = allDayDays(before.start, before.end, zone);
  return instant(dayOf(start, zone), (Date.parse(last) - Date.parse(first)) / 3_600_000 + 24, 0, zone);
}

// A stored `all_day` as the server reads it (`params::boolean`): the model can
// send a word, a number or a list.
const isTrue = (sent: unknown) => sent != null && (typeof sent === "object" || !["", "0", "f", "F", "false", "FALSE", "off", "OFF"].includes(String(sent)));

const isAllDay = ({ arguments: args }: AiAction, before?: CalendarEvent) => isTrue(args?.all_day === undefined ? before?.all_day : args.all_day);

// The start and end an event has once the change is accepted. A move keeps
// what it doesn't name, and one of the start alone the event's length.
export function eventTimes(store: Store, action: AiAction): { start: Date | null; end: Date | null; allDay: boolean; zone: string } {
  const args = action.arguments ?? {};
  const before = eventOf(store, action);
  const zone = eventZone(store, action, before);
  const allDay = isAllDay(action, before);
  const time = (sent: unknown, now?: string) => (sent == null ? serverTime(now, zone) : sentTime(action, sent, allDay, zone));
  const start = time(args.starts_at, before?.series_starts_at ?? before?.starts_at);
  const was = before && { start: before.series_starts_at ?? before.starts_at, end: before.series_ends_at ?? before.ends_at };
  let end = was && start && args.starts_at && !args.ends_at ? movedEnd(start, was, allDay, zone) : time(args.ends_at, was?.end);
  // An all-day event may name its one day as both start and end.
  if (allDay && start && (!end || +end === +start)) end = instant(dayOf(start, zone), 24, 0, zone);
  return { start, end, allDay, zone };
}

// The server stores a proposal's arguments as the model sent them: a list, or
// days joined with commas. As there, anything else in it is passed over.
const skippedDays = ({ excluded_dates: sent }: AiAction["arguments"], before?: CalendarEvent) =>
  Array.isArray(sent) || typeof sent === "string"
    ? [sent].flat().filter((days) => typeof days === "string").join().split(",").flatMap((day) => (/^\s*\d+-\d+-\d+\s*$/.test(day) && serverDay(day)) || [])
    : before?.excluded_dates;

// The rule the event has once the change is accepted. The server passes over
// one that isn't text.
function ruleText({ recurrence: sent }: AiAction["arguments"], before?: CalendarEvent): string | null {
  const rule = sent === undefined ? before?.recurrence : sent;
  return typeof rule === "string" ? rule : null;
}

// The most days from one occurrence to the next, for an interval of 1.
const APART = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 };

// For a title: the times `eventTimes` gives, or for a repeating event those
// of the occurrence that comes next, with the repeat in words. Null for one
// until the WebAssembly has loaded.
export function nextTimes(store: Store, action: AiAction): (ReturnType<typeof eventTimes> & { repeat: string }) | null {
  const times = eventTimes(store, action);
  const args = action.arguments;
  const before = eventOf(store, action);
  const recurrence = ruleText(args, before);
  if (!recurrence || !times.start || !times.end) return { ...times, repeat: "" };
  if (!wasmLoaded()) return null;
  const rule = parseRule(recurrence);
  if (!rule) return { ...times, repeat: "" };
  const series = {
    recurrence, all_day: times.allDay, timezone: times.zone, excluded_dates: skippedDays(args, before),
    starts_at: times.start.toISOString(), ends_at: times.end.toISOString()
  } as CalendarEvent;
  const now = Date.now();
  // One that ends before it starts is over by its start; an all-day one lasts at least its day.
  const from = dayOf(new Date(Math.max(now, +times.start, times.allDay ? now : now + +times.start - +times.end)), times.zone);
  // Every day of the rule in these but one could be skipped, and that one over.
  const ahead = new Set(series.excluded_dates?.filter((day) => day >= from));
  const days = APART[rule.freq] * rule.interval * (ahead.size + 2);
  // Only those of the first few days can be over.
  const next = occurrencesIn(series, from, shiftDay(from, days), undefined, 5).find((one) => Date.parse(one.ends_at) > now);
  return { ...times, ...(next && { start: new Date(next.starts_at), end: new Date(next.ends_at) }), repeat: ruleWords(rule) };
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
  const recurrence = ruleText(args, before);
  if (!recurrence) return over <= now && !(proposed >= over);
  if (!wasmLoaded()) return false;
  const series = {
    recurrence, timezone: zone, excluded_dates: skippedDays(args, before),
    starts_at: start.toISOString(), ends_at: new Date(over).toISOString()
  } as CalendarEvent;
  return !occursAfter(series, now) && occursAfter(series, proposed);
}
