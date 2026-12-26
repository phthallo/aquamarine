import type { CalendarEvent } from "./types";
import { allDayDays, allDayRange, dayOf, instant, onClock, validTimezone, wallClock } from "./zone";
import {
  recurrence_aligned_day, recurrence_count_before, recurrence_dates, recurrence_ended_before,
  recurrence_format, recurrence_parse, recurrence_shifted, recurrence_words
} from "./wasm/aquamarine_wasm.js";
import { wasmLoaded } from "./wasm";

// Repeating calendar events on this device: the rule in an event's
// `recurrence`, the occurrences it gives, and the writes that change one
// occurrence, the ones from it on, or all of them. Rules and the days they
// meet on are the server's (crates/aquamarine-core/src/recurrence.rs) built
// as WebAssembly, so a write still waiting to be sent is drawn as the server
// will answer it. Placing those days on the event's clock is done here.

export type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface Rule {
  freq: Freq;
  interval: number;
  // Weekly only: 0 is Monday. Empty is the weekday the event starts on.
  days: number[];
  // The last day, on the event's clock, an occurrence may start on.
  until?: string | undefined;
  // How many occurrences there are, skipped ones included.
  count?: number | undefined;
}

// A rule as the WebAssembly functions take it.
const fields = (r: Rule) => [r.freq, r.interval, Uint8Array.from(r.days), r.until ?? "", r.count ?? 0] as const;

export function parseRule(text?: string | null): Rule | null {
  return text ? JSON.parse(recurrence_parse(text)) : null;
}

export const formatRule = (rule: Rule): string => recurrence_format(...fields(rule));

// "every week on Tue", as the server's titles say it.
export const ruleWords = (rule: Rule): string => recurrence_words(...fields(rule));

// Days since 1970 of a YYYY-MM-DD, and back.
const dayNumber = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};
// A YYYY-MM-DD has no day after 9999-12-31, so that is the last one.
const LAST = dayNumber("9999-12-31");
const ymdOf = (day: number) => new Date(Math.min(day, LAST) * 86400000).toISOString().slice(0, 10);
export const shiftDay = (ymd: string, by: number) => ymdOf(dayNumber(ymd) + by);
// 0 is Monday.
export const weekdayOf = (ymd: string) => (new Date(dayNumber(ymd) * 86400000).getUTCDay() + 6) % 7;

// The days a series from `first` meets on from `near` to `last`, in order.
const ruleDays = (rule: Rule, first: string, near: string, last: string): string[] =>
  JSON.parse(recurrence_dates(...fields(rule), first, near, last));

// The event's own start and end: an occurrence carries them beside its own.
export const seriesStart = (event: CalendarEvent) => event.series_starts_at ?? event.starts_at;
export const seriesEnd = (event: CalendarEvent) => event.series_ends_at ?? event.ends_at;

// `home` is the workspace's zone, which an all-day event without one uses.
const zoneOf = (event: Partial<CalendarEvent>, home?: string) => validTimezone(event.timezone) ?? (event.all_day ? home : undefined);
const wallMinutes = (d: Date, tz?: string) => {
  const w = wallClock(d, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) / 60000;
};

// The day, on the event's clock, the occurrence `event` starts on.
export const occurrenceDate = (event: CalendarEvent, home?: string) => dayOf(new Date(event.starts_at), zoneOf(event, home));

// A repeating event once for each occurrence that starts between the days
// `from` and `to`, with a day's margin either side; any other event as it is.
// An occurrence keeps the event's id with its own times. None until the
// WebAssembly has loaded. Placing one is slow, so `most` stops at the first few.
export function occurrencesIn(event: CalendarEvent, from: string, to: string, home?: string, most?: number): CalendarEvent[] {
  if (event.recurrence && !wasmLoaded()) return [];
  const rule = parseRule(event.recurrence);
  if (!rule) return [event];
  const tz = zoneOf(event, home);
  const [starts, ends] = [new Date(seriesStart(event)), new Date(seriesEnd(event))];
  if (Number.isNaN(starts.getTime()) || Number.isNaN(ends.getTime())) return [event];
  const first = dayOf(starts, tz);
  const place = placing(starts, ends, !!event.all_day, tz);
  const reach = Math.max(0, Math.floor((wallMinutes(ends, tz) - wallMinutes(starts, tz)) / 1440)) + 2;
  const skipped = new Set(event.excluded_dates || []);
  const near = shiftDay(from, -reach);
  return ruleDays(rule, first, near, shiftDay(to, 1))
    .filter((date) => !skipped.has(date))
    .slice(0, most)
    .map((date) => ({
      ...event,
      ...place(date),
      series_starts_at: starts.toISOString(),
      series_ends_at: ends.toISOString()
    }));
}

// Whether an occurrence of a repeating event ends after `time`. Needs the
// WebAssembly.
export function occursAfter(event: CalendarEvent, time: number): boolean {
  const rule = parseRule(event.recurrence);
  if (!rule?.until && !rule?.count) return true;
  const tz = zoneOf(event);
  const [start, end] = [Date.parse(seriesStart(event)), Date.parse(seriesEnd(event))];
  const first = dayOf(new Date(start), tz);
  const skipped = new Set(event.excluded_dates || []);
  // One that started a full length before `time` is over by then.
  const near = shiftDay(dayOf(new Date(time - (end - start)), tz), -1);
  const from = near > first ? near : first;
  // A year holds the next one of most rules. All the days up to a far
  // `until` can be millions.
  return [shiftDay(from, 366), "9999-12-31"].some((to) => {
    const day = ruleDays(rule, first, from, to).filter((date) => !skipped.has(date)).at(-1);
    return !!day && occurrencesIn(event, day, day).some((one) => Date.parse(one.ends_at) > time);
  });
}

// An event of `length` minutes on the clock that starts `minutes` into `day`.
// A start that a clock change skips is moved on, and the end with it.
function spanOn(day: string, minutes: number, length: number, tz?: string) {
  const start = instant(day, 0, minutes, tz);
  const w = wallClock(start, tz);
  return { starts_at: start.toISOString(), ends_at: instant(dayOf(start, tz), w.hour, w.minute + length, tz).toISOString() };
}

// Where `start`..`end` goes on another first day: the same time of day and
// length on the clock in `tz`, or an all-day event's whole days, also where
// the clocks skip midnight.
function placing(start: Date, end: Date, allDay: boolean, tz?: string): (day: string) => { starts_at: string; ends_at: string } {
  if (allDay) {
    const { first, last } = allDayDays(start.toISOString(), end.toISOString(), tz);
    const more = dayNumber(last) - dayNumber(first);
    return (day) => allDayRange(day, shiftDay(day, more), tz);
  }
  const clock = wallClock(start, tz);
  const length = wallMinutes(end, tz) - wallMinutes(start, tz);
  return (day) => spanOn(day, clock.hour * 60 + clock.minute, length, tz);
}

// The first day from `day` on that the rule meets on and that fits. `day`
// itself when it fits, or when no day does.
export function firstDay(rule: Rule, day: string, fits: (on: string) => boolean): string {
  if (fits(day)) return day;
  // Two weeks nearly always hold it, and a year of days is slow to list.
  const within = (days: number) => ruleDays(rule, day, day, shiftDay(day, days)).find((on) => on > day && fits(on));
  return within(14) ?? within(400) ?? day;
}

// The datetime-local values `from` and `to` moved together to start on `day`.
export function startingOn(day: string, from: string, to: string): [string, string] {
  const by = dayNumber(day) - dayNumber(from.slice(0, 10));
  const moved = (value: string) => shiftDay(value.slice(0, 10), by) + value.slice(10);
  return [moved(from), moved(to)];
}

// `from` and `to` as they are when a clock change skips neither, there or on
// the first day the rule meets on; else on the first such day that has both.
// A repeating event takes its times from its first meeting.
export function firstMeeting(rule: Rule, from: string, to: string, tz?: string): [string, string] {
  const day = from.slice(0, 10);
  const fits = (date: string) => startingOn(date, from, to).every((value) => onClock(value, tz));
  const first = alignedDay(rule, day);
  return fits(day) && fits(first) ? [from, to] : startingOn(firstDay(rule, first, fits), from, to);
}

// What an event known on this device becomes with `attrs` written to it.
// The known one may be an occurrence, so times not written go back to the
// event's own.
export function writtenEvent(known: CalendarEvent, attrs: Partial<CalendarEvent>): CalendarEvent {
  const next: CalendarEvent = { ...known, ...attrs };
  if (!("starts_at" in attrs)) next.starts_at = seriesStart(known);
  if (!("ends_at" in attrs)) next.ends_at = seriesEnd(known);
  delete next.series_starts_at;
  delete next.series_ends_at;
  return next;
}

// The first day from `ymd` on that a weekly rule with named weekdays
// meets on; `ymd` itself for any other rule.
export const alignedDay = (rule: Rule | null, ymd: string): string => (rule ? recurrence_aligned_day(...fields(rule), ymd) : ymd);

// `start`..`end` moved to the first day the rule meets on, at the same
// time of day on the clock in `tz`.
function aligned(rule: Rule | null, start: Date, end: Date, allDay: boolean, tz?: string): { starts_at: string; ends_at: string } {
  const day = dayOf(start, tz);
  const to = alignedDay(rule, day);
  if (to === day) return { starts_at: start.toISOString(), ends_at: end.toISOString() };
  return placing(start, end, allDay, tz)(to);
}

// The attributes a new or single event is saved with: its start moved to
// the first day its rule meets on.
export function withRule(attrs: Partial<CalendarEvent>, rule: Rule | null): Partial<CalendarEvent> {
  const out: Partial<CalendarEvent> = { ...attrs, recurrence: rule ? formatRule(rule) : null };
  if (rule && attrs.starts_at && attrs.ends_at) Object.assign(out, aligned(rule, new Date(attrs.starts_at), new Date(attrs.ends_at), !!attrs.all_day, zoneOf(attrs)));
  return out;
}

export type Scope = "one" | "following" | "all";

// The writes one change to a repeating event makes: an update of the event
// itself, a new event, both or a delete.
export interface SeriesWrites {
  update?: Partial<CalendarEvent>;
  create?: Partial<CalendarEvent>;
  remove?: boolean;
}

// What a new event that takes over from `occurrence` copies from it.
const COPIED = ["title", "timezone", "all_day", "location", "meeting_url", "description", "record_refs", "tags"] as const;
function copied(occurrence: CalendarEvent): Partial<CalendarEvent> {
  return Object.fromEntries(COPIED.filter((f) => occurrence[f] != null).map((f) => [f, occurrence[f]]));
}

const withDate = (event: CalendarEvent, date: string) => [...new Set([...(event.excluded_dates || []), date])].sort();

// The rule cut short so its last occurrence is before `date`.
const endedBefore = (rule: Rule, date: string): string => recurrence_ended_before(...fields(rule), date);

// How many occurrences of the event start before `date`, skipped ones included.
const countBefore = (rule: Rule, first: string, date: string): number => recurrence_count_before(...fields(rule), first, date);

// A rule moved `by` days with its event: the weekdays it names and its
// last day move too.
const shiftedRule = (rule: Rule, by: number): Rule => (by ? JSON.parse(recurrence_shifted(...fields(rule), by)) : rule);

// Saves `attrs`, edited on the occurrence `occurrence`, to that occurrence
// alone, to it and the later ones, or to the whole event. `attrs.starts_at`
// and `ends_at` are the occurrence's new times; `attrs.recurrence`, when
// given, is the rule as edited. Without it, an event moved to another day
// takes its rule's weekdays, last day and skipped days with it.
export function seriesChange(occurrence: CalendarEvent, attrs: Partial<CalendarEvent>, scope: Scope, home?: string): SeriesWrites {
  const tz = zoneOf({ timezone: attrs.timezone ?? occurrence.timezone ?? null, all_day: attrs.all_day ?? !!occurrence.all_day }, home);
  const date = occurrenceDate(occurrence, home);
  const old = parseRule(occurrence.recurrence);
  const first = dayOf(new Date(seriesStart(occurrence)), zoneOf(occurrence, home));
  const edited = "recurrence" in attrs ? parseRule(attrs.recurrence) : old;
  const start = new Date(attrs.starts_at ?? occurrence.starts_at);
  const end = new Date(attrs.ends_at ?? occurrence.ends_at);
  if (scope === "one" || !old) {
    return {
      update: { excluded_dates: withDate(occurrence, date) },
      create: { ...copied(occurrence), ...attrs, starts_at: start.toISOString(), ends_at: end.toISOString(), recurrence: null, series_id: occurrence.id, original_date: date }
    };
  }
  const kept = !("recurrence" in attrs);
  const allDay = !!(attrs.all_day ?? occurrence.all_day);
  const earlier = countBefore(old, first, date);
  if (scope === "following" && earlier > 0) {
    const by = kept ? dayNumber(dayOf(start, tz)) - dayNumber(date) : 0;
    // A rule that still counts the whole series counts what is left of it.
    const left = edited && edited.count && edited.count === old.count
      ? { ...edited, count: Math.max(1, edited.count - earlier) }
      : edited;
    const rule = left && shiftedRule(left, by);
    return {
      update: { recurrence: endedBefore(old, date) },
      create: {
        ...copied(occurrence), ...attrs,
        ...aligned(rule, start, end, allDay, tz),
        recurrence: rule ? formatRule(rule) : null,
        excluded_dates: (occurrence.excluded_dates || []).filter((d) => d >= date).map((d) => shiftDay(d, by))
      }
    };
  }
  // The whole event moves by as much as this occurrence did on the clock.
  const moved = wallMinutes(start, tz) - wallMinutes(new Date(occurrence.starts_at), tz);
  const from = new Date(seriesStart(occurrence));
  // An all-day one by days, since the clocks can skip a midnight.
  const whole = allDay && placing(start, end, true, tz)(shiftDay(first, dayNumber(dayOf(start, tz)) - dayNumber(date)));
  const w = wallClock(from, tz);
  const newStart = whole ? new Date(whole.starts_at) : instant(dayOf(from, tz), w.hour, w.minute + moved, tz);
  const length = wallMinutes(end, tz) - wallMinutes(start, tz);
  const s = wallClock(newStart, tz);
  const newEnd = whole ? new Date(whole.ends_at) : instant(dayOf(newStart, tz), s.hour, s.minute + length, tz);
  const by = kept ? dayNumber(dayOf(newStart, tz)) - dayNumber(whole ? first : dayOf(from, tz)) : 0;
  const rule = edited && shiftedRule(edited, by);
  const skipped = by && occurrence.excluded_dates?.length ? { excluded_dates: occurrence.excluded_dates.map((d) => shiftDay(d, by)) } : {};
  return { update: { ...attrs, ...aligned(rule, newStart, newEnd, allDay, tz), recurrence: rule ? formatRule(rule) : null, ...skipped } };
}

// Deletes the occurrence alone, it and the later ones, or the whole event.
export function seriesDelete(occurrence: CalendarEvent, scope: Scope, home?: string): SeriesWrites {
  const date = occurrenceDate(occurrence, home);
  const rule = parseRule(occurrence.recurrence);
  const first = dayOf(new Date(seriesStart(occurrence)), zoneOf(occurrence, home));
  if (!rule || scope === "all" || (scope === "following" && !countBefore(rule, first, date))) return { remove: true };
  if (scope === "one") return { update: { excluded_dates: withDate(occurrence, date) } };
  return { update: { recurrence: endedBefore(rule, date) } };
}
