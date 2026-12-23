// Wall clocks in an IANA timezone. An unset tz means the browser's own.

// The zone an open calendar shows its times in, so a request made beside it
// reads and writes times in that zone too.
let shown: string | undefined;
export const calendarZone = () => shown;
export function showCalendarZone(tz: string | undefined) {
  shown = tz;
}

// Making an Intl.DateTimeFormat takes far longer than using one, and a
// calendar week asks for hundreds, so one is kept per named zone. The
// browser's own zone is read afresh, since it changes when the device moves.
// An empty tz, as an unset timezone preference reads, is the browser's own.
const clocks = new Map<string, Intl.DateTimeFormat>();
function clock(tz: string | undefined) {
  const kept = tz ? clocks.get(tz) : undefined;
  if (kept) return kept;
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    if (tz) clocks.set(tz, f);
    return f;
  } catch {
    return null;
  }
}

export function validTimezone(tz?: string | null) {
  return tz && clock(tz) ? tz : undefined;
}

export function wallClock(d: Date, tz?: string) {
  const f = clock(tz);
  if (!f) throw new RangeError(`Invalid time zone specified: ${tz}`);
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(d)) o[p.type] = Number(p.value);
  return { year: o.year, month: o.month, day: o.day, hour: o.hour % 24, minute: o.minute };
}

export function dayOf(d: Date, tz?: string) {
  const w = wallClock(d, tz);
  return `${w.year}-${two(w.month)}-${two(w.day)}`;
}

// The instant whose wall clock in tz is the given day and time. Minutes past
// 59 roll into the next hours. As on the server, a time that a clock change
// repeats is its first, and one it skips is read on the clock before it.
export function instant(day: string, hour: number, minute: number, tz?: string) {
  const [y, m, d] = day.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, hour, minute);
  const offset = (at: number) => {
    const w = wallClock(new Date(at), tz);
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - at;
  };
  // A day earlier is before any clock change near the wanted time.
  const before = wall - offset(wall - 86_400_000);
  const after = wall - offset(before);
  return new Date(after === before || offset(after) !== offset(before) ? before : after);
}

// An all-day event is stored as iCalendar stores it: from midnight on its
// first day to midnight after its last. These are the first and last day
// as people read them. An end on or before the start's day counts as the
// start's day, for events saved before the end was exclusive.
export function allDayDays(startsAt: string, endsAt: string | null | undefined, tz?: string) {
  const start = new Date(startsAt);
  const first = dayOf(start, tz);
  const end = endsAt ? new Date(endsAt) : null;
  const last = end && end.getTime() > start.getTime() ? dayOf(new Date(end.getTime() - 1), tz) : first;
  return { first, last: last < first ? first : last };
}

// The stored start and exclusive end of an all-day event on the days
// first to last, both inclusive.
export function allDayRange(first: string, last: string, tz?: string) {
  const end = new Date(`${last < first ? first : last}T00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { starts_at: instant(first, 0, 0, tz).toISOString(), ends_at: instant(end.toISOString().slice(0, 10), 0, 0, tz).toISOString() };
}

// A datetime-local value on the wall clock in `tz`, or blank.
export function toInput(d: Date | null | undefined, tz?: string): string {
  if (!d || Number.isNaN(d.getTime())) return "";
  const w = wallClock(d, tz);
  return `${w.year}-${two(w.month)}-${two(w.day)}T${two(w.hour)}:${two(w.minute)}`;
}

// The instant a datetime-local value means on the wall clock in `tz`.
export function fromInput(value: string, tz?: string): Date {
  const [day, time = ""] = value.split("T");
  const [hour, minute] = time.split(":").map(Number);
  return day && !Number.isNaN(hour) && !Number.isNaN(minute) ? instant(day, hour, minute, tz) : new Date(NaN);
}

// The instants two datetime-local values mean on the wall clock in `tz`. A
// start that a clock change skips is moved on, and the end with it.
export function spanFrom(from: string, to: string, tz?: string): [Date, Date] {
  const [start, end] = [fromInput(from, tz), fromInput(to, tz)];
  const moved = Date.parse(`${toInput(start, tz)}Z`) - Date.parse(`${from}Z`);
  if (!moved || !to) return [start, end];
  const [hour, minute] = to.slice(11).split(":").map(Number);
  return [start, instant(to.slice(0, 10), hour, minute + moved / 60000, tz)];
}

// Whether the clock in `tz` shows the time in a datetime-local value: a
// clock change can skip it.
export const onClock = (value: string, tz?: string) => toInput(fromInput(value, tz), tz) === value;

// Whether two zones show different wall clocks at `d`. Zones that differ in
// name only, such as Sydney and Melbourne, agree.
export function clocksDiffer(d: Date, a: string, b: string) {
  const x = wallClock(d, a), y = wallClock(d, b);
  return x.day !== y.day || x.hour !== y.hour || x.minute !== y.minute;
}

// POSIX flips the sign in Etc zones: "Etc/GMT+12" is twelve hours behind UTC.
export function etcZoneLabel(tz: string): string | null {
  const offset = /^Etc\/GMT([+-])(\d{1,2})$/.exec(tz);
  if (offset) return offset[2] === "0" ? "UTC" : `UTC${offset[1] === "+" ? "-" : "+"}${offset[2]}`;
  return /^(Etc\/)?(UTC|UCT|GMT|GMT0|Zulu|Universal|Greenwich)$/.test(tz) ? "UTC" : null;
}

// "America/Los_Angeles" as "Los Angeles".
export function zoneCity(tz: string) {
  return etcZoneLabel(tz) ?? (tz.split("/").pop() || tz).replace(/_/g, " ");
}

function two(n: number) {
  return String(n).padStart(2, "0");
}
