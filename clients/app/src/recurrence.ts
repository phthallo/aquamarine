import type { CalendarEvent } from "./types";
import { dayOf, instant, validTimezone, wallClock } from "./zone";

// Repeating calendar events on this device: the rule in an event's
// `recurrence`, the occurrences it gives, and the writes that change one
// occurrence, the ones from it on, or all of them. The rule and its
// occurrences follow the server's (crates/aquamarine-server/src/recurrence.rs),
// so a write still waiting to be sent is drawn as the server will answer it.

export type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface Rule {
  freq: Freq;
  interval: number;
  // Weekly only: 0 is Monday. Empty is the weekday the event starts on.
  days: number[];
  // The last day, on the event's clock, an occurrence may start on.
  until?: string;
  // How many occurrences there are, skipped ones included.
  count?: number;
}

const CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const WORDS: Record<string, Rule> = {
  daily: { freq: "DAILY", interval: 1, days: [] },
  weekdays: { freq: "WEEKLY", interval: 1, days: [0, 1, 2, 3, 4] },
  weekly: { freq: "WEEKLY", interval: 1, days: [] },
  monthly: { freq: "MONTHLY", interval: 1, days: [] },
  yearly: { freq: "YEARLY", interval: 1, days: [] }
};
const MAX_PERIODS = 100000;

export function parseRule(text?: string | null): Rule | null {
  if (!text) return null;
  const word = WORDS[text.trim().toLowerCase()];
  if (word) return { ...word, days: [...word.days] };
  const rule: Rule = { freq: "DAILY", interval: 1, days: [] };
  let freq: Freq | undefined;
  for (const part of text.trim().replace(/^rrule:/i, "").split(";").filter(Boolean)) {
    const at = part.indexOf("=");
    if (at < 0) return null;
    const key = part.slice(0, at).trim().toUpperCase();
    const value = part.slice(at + 1).trim().toUpperCase();
    if (key === "FREQ") {
      if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(value)) return null;
      freq = value as Freq;
    } else if (key === "INTERVAL") {
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 99) return null;
      rule.interval = Number(value);
    } else if (key === "BYDAY") {
      for (const code of value.split(",")) {
        const day = CODES.indexOf(code.trim());
        if (day < 0) return null;
        rule.days.push(day);
      }
    } else if (key === "UNTIL") {
      const m = /^(\d{4})-?(\d{2})-?(\d{2})(T.*)?$/.exec(value);
      if (!m) return null;
      rule.until = `${m[1]}-${m[2]}-${m[3]}`;
    } else if (key === "COUNT") {
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 999) return null;
      rule.count = Number(value);
    } else if (!(key === "WKST" && value === "MO")) return null;
  }
  if (!freq || (freq !== "WEEKLY" && rule.days.length) || (rule.until && rule.count)) return null;
  rule.freq = freq;
  rule.days = [...new Set(rule.days)].sort((a, b) => a - b);
  return rule;
}

export function formatRule(rule: Rule): string {
  let out = `FREQ=${rule.freq}`;
  if (rule.interval !== 1) out += `;INTERVAL=${rule.interval}`;
  if (rule.freq === "WEEKLY" && rule.days.length) out += `;BYDAY=${[...rule.days].sort((a, b) => a - b).map((d) => CODES[d]).join(",")}`;
  if (rule.until) out += `;UNTIL=${rule.until.replaceAll("-", "")}`;
  else if (rule.count) out += `;COUNT=${rule.count}`;
  return out;
}

// Days since 1970 of a YYYY-MM-DD, and back.
const dayNumber = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};
const ymdOf = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10);
export const shiftDay = (ymd: string, by: number) => ymdOf(dayNumber(ymd) + by);
// 0 is Monday.
export const weekdayOf = (ymd: string) => (new Date(dayNumber(ymd) * 86400000).getUTCDay() + 6) % 7;

// `ymd` plus whole months, on the last day of a shorter month.
function addMonths(ymd: string, months: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0));
  const day = Math.min(d, last.getUTCDate());
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), day)).toISOString().slice(0, 10);
}

// The days occurrences start on from `first`, in order, each with its place
// in the series, up to `last`. Without a count the days may begin at the
// period holding `near` instead of at `first`.
function ruleDays(rule: Rule, first: string, near: string, last: string): { index: number; date: string }[] {
  const start = dayNumber(first);
  const week = start - weekdayOf(first);
  const days = rule.days.length ? rule.days : [weekdayOf(first)];
  const step = rule.interval;
  const gap = dayNumber(near) - start;
  const [fy, fm] = first.split("-").map(Number);
  const [ny, nm] = near.split("-").map(Number);
  const months = (ny - fy) * 12 + nm - fm;
  const before = rule.freq === "DAILY" ? gap / step
    : rule.freq === "WEEKLY" ? (dayNumber(near) - week) / (7 * step)
      : rule.freq === "MONTHLY" ? months / step : months / (12 * step);
  const skip = rule.count ? 0 : Math.max(0, Math.floor(before) - 1);
  const end = rule.until && rule.until < last ? rule.until : last;
  const out: { index: number; date: string }[] = [];
  let index = 0;
  for (let k = skip; k < skip + MAX_PERIODS; k++) {
    const period = rule.freq === "DAILY" ? [ymdOf(start + k * step)]
      : rule.freq === "WEEKLY" ? days.map((d) => ymdOf(week + 7 * k * step + d)).filter((d) => d >= first)
        : [addMonths(first, (rule.freq === "MONTHLY" ? 1 : 12) * k * step)];
    for (const date of period) {
      if (date > end || (rule.count != null && index >= rule.count)) return out;
      out.push({ index: index++, date });
    }
  }
  return out;
}

// The event's own start and end: an occurrence carries them beside its own.
export const seriesStart = (event: CalendarEvent) => event.series_starts_at ?? event.starts_at;
export const seriesEnd = (event: CalendarEvent) => event.series_ends_at ?? event.ends_at;

const zoneOf = (event: Partial<CalendarEvent>) => validTimezone(event.timezone);
const wallMinutes = (d: Date, tz?: string) => {
  const w = wallClock(d, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) / 60000;
};

// The day, on the event's clock, the occurrence `event` starts on.
export const occurrenceDate = (event: CalendarEvent) => dayOf(new Date(event.starts_at), zoneOf(event));

// A repeating event once for each occurrence that starts between the days
// `from` and `to`, with a day's margin either side; any other event as it is.
// An occurrence keeps the event's id with its own times.
export function occurrencesIn(event: CalendarEvent, from: string, to: string): CalendarEvent[] {
  const rule = parseRule(event.recurrence);
  if (!rule) return [event];
  const tz = zoneOf(event);
  const [starts, ends] = [new Date(seriesStart(event)), new Date(seriesEnd(event))];
  if (Number.isNaN(starts.getTime()) || Number.isNaN(ends.getTime())) return [event];
  const first = dayOf(starts, tz);
  const clock = wallClock(starts, tz);
  const length = wallMinutes(ends, tz) - wallMinutes(starts, tz);
  const reach = Math.floor(length / 1440) + 2;
  const skipped = new Set(event.excluded_dates || []);
  const near = shiftDay(from, -reach);
  return ruleDays(rule, first, near, shiftDay(to, 1))
    .filter(({ date }) => date >= near && !skipped.has(date))
    .map(({ date }) => ({
      ...event,
      starts_at: instant(date, clock.hour, clock.minute, tz).toISOString(),
      ends_at: instant(date, clock.hour, clock.minute + length, tz).toISOString(),
      series_starts_at: starts.toISOString(),
      series_ends_at: ends.toISOString()
    }));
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
export function alignedDay(rule: Rule | null, ymd: string): string {
  if (!rule || rule.freq !== "WEEKLY" || !rule.days.length) return ymd;
  for (let by = 0; by < 7; by++) if (rule.days.includes(weekdayOf(shiftDay(ymd, by)))) return shiftDay(ymd, by);
  return ymd;
}

// `start`..`end` moved to the first day the rule meets on, at the same
// time of day on the clock in `tz`.
function aligned(rule: Rule | null, start: Date, end: Date, tz?: string): { starts_at: string; ends_at: string } {
  const day = dayOf(start, tz);
  const to = alignedDay(rule, day);
  if (to === day) return { starts_at: start.toISOString(), ends_at: end.toISOString() };
  const clock = wallClock(start, tz);
  const length = wallMinutes(end, tz) - wallMinutes(start, tz);
  return {
    starts_at: instant(to, clock.hour, clock.minute, tz).toISOString(),
    ends_at: instant(to, clock.hour, clock.minute + length, tz).toISOString()
  };
}

// The attributes a new or single event is saved with: its start moved to
// the first day its rule meets on.
export function withRule(attrs: Partial<CalendarEvent>, rule: Rule | null): Partial<CalendarEvent> {
  const out: Partial<CalendarEvent> = { ...attrs, recurrence: rule ? formatRule(rule) : null };
  if (rule && attrs.starts_at && attrs.ends_at) Object.assign(out, aligned(rule, new Date(attrs.starts_at), new Date(attrs.ends_at), zoneOf(attrs)));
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
function endedBefore(rule: Rule, date: string): string {
  return formatRule({ ...rule, count: undefined, until: shiftDay(date, -1) });
}

// How many occurrences of the event start before `date`, skipped ones included.
function countBefore(rule: Rule, first: string, date: string): number {
  return ruleDays(rule, first, first, shiftDay(date, -1)).length;
}

// A rule moved `by` days with its event: the weekdays it names and its
// last day move too.
function shiftedRule(rule: Rule, by: number): Rule {
  if (!by) return rule;
  return {
    ...rule,
    days: rule.days.map((d) => (((d + by) % 7) + 7) % 7).sort((a, b) => a - b),
    until: rule.until && shiftDay(rule.until, by)
  };
}

// Saves `attrs`, edited on the occurrence `occurrence`, to that occurrence
// alone, to it and the later ones, or to the whole event. `attrs.starts_at`
// and `ends_at` are the occurrence's new times; `attrs.recurrence`, when
// given, is the rule as edited. Without it, an event moved to another day
// takes its rule's weekdays, last day and skipped days with it.
export function seriesChange(occurrence: CalendarEvent, attrs: Partial<CalendarEvent>, scope: Scope): SeriesWrites {
  const tz = zoneOf({ timezone: attrs.timezone ?? occurrence.timezone });
  const date = occurrenceDate(occurrence);
  const old = parseRule(occurrence.recurrence);
  const first = dayOf(new Date(seriesStart(occurrence)), zoneOf(occurrence));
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
        ...aligned(rule, start, end, tz),
        recurrence: rule ? formatRule(rule) : null,
        excluded_dates: (occurrence.excluded_dates || []).filter((d) => d >= date).map((d) => shiftDay(d, by))
      }
    };
  }
  // The whole event moves by as much as this occurrence did on the clock.
  const moved = wallMinutes(start, tz) - wallMinutes(new Date(occurrence.starts_at), tz);
  const from = new Date(seriesStart(occurrence));
  const w = wallClock(from, tz);
  const newStart = instant(dayOf(from, tz), w.hour, w.minute + moved, tz);
  const length = wallMinutes(end, tz) - wallMinutes(start, tz);
  const s = wallClock(newStart, tz);
  const newEnd = instant(dayOf(newStart, tz), s.hour, s.minute + length, tz);
  const by = kept ? dayNumber(dayOf(newStart, tz)) - dayNumber(dayOf(from, tz)) : 0;
  const rule = edited && shiftedRule(edited, by);
  const skipped = by && occurrence.excluded_dates?.length ? { excluded_dates: occurrence.excluded_dates.map((d) => shiftDay(d, by)) } : {};
  return { update: { ...attrs, ...aligned(rule, newStart, newEnd, tz), recurrence: rule ? formatRule(rule) : null, ...skipped } };
}

// Deletes the occurrence alone, it and the later ones, or the whole event.
export function seriesDelete(occurrence: CalendarEvent, scope: Scope): SeriesWrites {
  const date = occurrenceDate(occurrence);
  const rule = parseRule(occurrence.recurrence);
  const first = dayOf(new Date(seriesStart(occurrence)), zoneOf(occurrence));
  if (!rule || scope === "all" || (scope === "following" && !countBefore(rule, first, date))) return { remove: true };
  if (scope === "one") return { update: { excluded_dates: withDate(occurrence, date) } };
  return { update: { recurrence: endedBefore(rule, date) } };
}
