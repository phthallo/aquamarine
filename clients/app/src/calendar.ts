import { isoDate } from "./format";
import { instant, wallClock } from "./zone";
import type { CalendarEvent, Project, Task } from "./types";

// Placement of timed blocks in a day column. Rows are hours of the wall
// clock in `tz`, the device's own when it is unset.

function clock(d: Date, tz?: string) {
  return tz ? wallClock(d, tz) : { hour: d.getHours(), minute: d.getMinutes() };
}
const hoursOf = (d: Date, tz?: string) => {
  const { hour, minute } = clock(d, tz);
  return hour + minute / 60;
};

export interface Timed<T> {
  item: T;
  start: Date;
  end: Date;
}

export interface Placed<T> extends Timed<T> {
  lane: number;
  lanes: number;
  // Set when its cluster has more lanes than are shown: the blocks leave
  // room on the right for the "+N" button.
  capped?: boolean;
  // Where the next block under it starts, for one that may be drawn longer
  // than it lasts.
  next?: Date;
}

// The blocks of one cluster left out for want of lanes, shown from a "+N"
// button at the start of the earliest of them.
export interface More<T> {
  start: Date;
  hidden: Timed<T>[];
}

// `next`, with each entry that equals one of `before` replaced by it, so a
// list drawn from it keeps that entry's element and the focus in it.
export function reuse<T>(before: T[] | undefined, next: T[]): T[] {
  if (!before?.length) return next;
  const kept = new Map(before.map((entry) => [JSON.stringify(entry), entry]));
  return next.map((entry) => kept.get(JSON.stringify(entry)) ?? entry);
}

export const HOUR_HEIGHT = 48;
const MIN_BLOCK_HEIGHT = 18;
// What holds its lane by its real time still holds it for the shortest event
// that a drag makes.
const LEAST_MS = 15 * 60000;
// Below this a block has room for one line, so title and time sit side by side.
const TWO_LINE_HEIGHT = 32;
// On a touch screen, where a title takes both lines.
const TOUCH_TWO_LINES = 36;

// Overlapping blocks share the column side by side. A block takes the first
// lane that is free when it starts; a run of overlapping blocks is one
// cluster and every block in it is as wide as the cluster's lane count.
// A block shorter than the minimum height holds its lane for the time it
// is drawn over, so back-to-back short blocks sit side by side instead of
// covering each other.
export function lanes<T>(items: Timed<T>[], hourHeight = HOUR_HEIGHT): Placed<T>[] {
  return fitLanes(items, Infinity, hourHeight).placed;
}

// As lanes, with at most `max` lanes in a cluster. A cluster that needs more
// shows its first `max` lanes, and the blocks of the others go in `more`.
// With `max` 0 every block of an overlap goes in `more`; a block that
// overlaps nothing is always drawn.
// With `until`, the end of the column, a block holds its lane for its real
// time, however tall it is drawn, and ends where the next one under it starts.
export function fitLanes<T>(items: Timed<T>[], max: number, hourHeight = HOUR_HEIGHT, least = MIN_BLOCK_HEIGHT, until?: Date): { placed: Placed<T>[]; more: More<T>[] } {
  const drawnMs = until ? LEAST_MS : (least / hourHeight) * 3600000;
  const result: Placed<T>[] = [];
  const more: More<T>[] = [];
  let cluster: { timed: Timed<T>; lane: number }[] = [];
  let laneEnds: number[] = [];
  const flush = () => {
    const count = laneEnds.length;
    if (count > Math.max(1, max)) {
      for (const { timed, lane } of cluster) if (lane < max) result.push({ ...timed, lane, lanes: max, capped: true });
      const hidden = cluster.filter((c) => c.lane >= max).map((c) => c.timed);
      more.push({ start: hidden[0].start, hidden });
    } else {
      for (const { timed, lane } of cluster) result.push({ ...timed, lane, lanes: count });
    }
    cluster = [];
    laneEnds = [];
  };
  for (const timed of [...items].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    const s = timed.start.getTime();
    if (laneEnds.length && laneEnds.every((le) => le <= s)) flush();
    let lane = laneEnds.findIndex((le) => le <= s);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = Math.max(timed.end.getTime(), s + drawnMs);
    cluster.push({ timed, lane });
  }
  flush();
  if (until) {
    const under = (a: Placed<T>, b: Placed<T>) => a.lane / a.lanes < (b.lane + 1) / b.lanes && b.lane / b.lanes < (a.lane + 1) / a.lanes;
    for (const block of result) {
      // A capped one leaves room for the "+N" buttons.
      const starts = [...result.filter((other) => under(block, other)), ...(block.capped ? [] : more)].map((other) => other.start.getTime());
      block.next = new Date(Math.min(until.getTime(), ...starts.filter((at) => at > block.start.getTime() && at >= block.end.getTime())));
    }
  }
  return { placed: result, more };
}

function drawnHeight(block: Timed<unknown> & { next?: Date }, hourHeight: number, least: number) {
  const pixels = (to: Date) => (Math.max(0, to.getTime() - block.start.getTime()) / 3600000) * hourHeight;
  return Math.max(pixels(block.end), Math.min(least, block.next ? pixels(block.next) : Infinity));
}

// True when a block is drawn too short for its title and time on two lines.
export function isShort(block: Timed<unknown> & { next?: Date }, hourHeight = HOUR_HEIGHT, least = MIN_BLOCK_HEIGHT) {
  return drawnHeight(block, hourHeight, least) < (least > MIN_BLOCK_HEIGHT ? TOUCH_TWO_LINES : TWO_LINE_HEIGHT);
}

// Blocks leave this strip on the right of a column empty, so there is always
// room to press and drag out a new block beside them.
const FREE_STRIP = 12;
// A capped cluster's "+N" button sits in this strip instead.
export const MORE_STRIP = 30;
// The narrowest a block is drawn, so its title shows more than a letter.
const MIN_LANE = 48;
const MAX_LANES = 3;

// How many blocks side by side fit a day column `width` pixels wide beside
// the "+N" strip. 0 when not even one does: an overlap then shows only "+N".
export function lanesThatFit(width: number): number {
  return Math.max(0, Math.min(MAX_LANES, Math.floor((width - MORE_STRIP) / (MIN_LANE + 4))));
}

// Pixel box of one placed block in a column whose first row is `firstHour`.
export function blockStyle(block: Placed<unknown>, firstHour: number, hourHeight = HOUR_HEIGHT, tz?: string, least = MIN_BLOCK_HEIGHT): Record<string, string> {
  const startHour = hoursOf(block.start, tz);
  const lane = `(100% - ${block.capped ? MORE_STRIP : FREE_STRIP}px) / ${block.lanes}`;
  return {
    top: `${Math.round((startHour - firstHour) * hourHeight)}px`,
    height: `${Math.round(drawnHeight(block, hourHeight, least))}px`,
    left: `calc(${lane} * ${block.lane} + 2px)`,
    width: `calc(${lane} - 4px)`
  };
}

// Pixels from the top of a column whose first row is `firstHour` to the
// time `at`, or null when `at` is outside the rows shown.
export function offsetOf(at: Date, hours: number[], hourHeight = HOUR_HEIGHT, tz?: string): number | null {
  const h = hoursOf(at, tz);
  if (!hours.length || h < hours[0] || h >= hours[hours.length - 1] + 1) return null;
  return Math.round((h - hours[0]) * hourHeight);
}

// The workday hours widened to cover every block, so nothing is drawn
// outside the column, and to the hour of `now` when the days shown include it.
export function visibleHours(hours: number[], blocks: Timed<unknown>[], tz?: string, now?: Date): number[] {
  let first = hours[0] ?? 8;
  let last = hours[hours.length - 1] ?? 18;
  if (now) {
    const { hour } = clock(now, tz);
    first = Math.min(first, hour);
    last = Math.max(last, hour);
  }
  for (const b of blocks) {
    first = Math.min(first, clock(b.start, tz).hour);
    // The last row is the hour the block ends in; an end on the hour is
    // already covered by the row before it. One that ends at midnight or later
    // goes to the end of the day.
    const end = clock(b.end, tz);
    const lastRow = b.end > b.start && hoursOf(b.end, tz) <= hoursOf(b.start, tz) ? 23 : end.minute > 0 ? end.hour : end.hour - 1;
    last = Math.max(last, Math.min(lastRow, 23));
  }
  const out: number[] = [];
  for (let h = first; h <= last; h++) out.push(h);
  return out;
}

// The rows drawn for `hours`: one per hour, or longer intervals when an hour
// is too short for its label. The last interval stops at the last hour.
const MIN_ROW = 24;
const ROW_SPANS = [1, 2, 3, 4, 6];
export function hourRows(hours: number[], hourHeight: number): { hour: number; height: number }[] {
  const span = ROW_SPANS.find((s) => s * hourHeight >= MIN_ROW) ?? 6;
  const out: { hour: number; height: number }[] = [];
  for (let i = 0; i < hours.length; i += span) out.push({ hour: hours[i], height: Math.min(span, hours.length - i) * hourHeight });
  return out;
}

export const hourName = (h: number, timeFormat: string) =>
  timeFormat === "12h" ? `${h % 12 || 12}${h < 12 ? "am" : "pm"}` : String(h).padStart(2, "0");

// An event block is filled and a task block outlined with a tick, both in
// their colour.
function tagClass(tags: string[] | undefined, colors: Record<string, string>) {
  const color = (tags || []).map((t) => colors[t]).find(Boolean);
  return color ? ` tagged c-${color}` : "";
}
// An event from a calendar feed takes the feed's colour.
export function eventClass(event: CalendarEvent, colors: Record<string, string>) {
  return event.feed ? ` tagged c-${event.feed.colour} from-feed` : tagClass(event.tags, colors);
}
// A task takes its project's colour, else its first coloured tag's.
export function taskClass(task: Task, colors: Record<string, string>, projects: Map<string, Project>) {
  const color = task.project_id ? projects.get(task.project_id)?.color : null;
  return color ? ` tagged c-${color}` : tagClass(task.tags, colors);
}

// The slot a click at `offsetY` pixels into a column means, rounded down
// to the quarter hour, on `ymd` in `tz`.
export function slotAt(ymd: string, offsetY: number, firstHour: number, hourHeight = HOUR_HEIGHT, tz?: string): Date {
  const quarters = Math.max(0, Math.floor((offsetY / hourHeight) * 4));
  const hour = firstHour + Math.floor(quarters / 4);
  const minute = (quarters % 4) * 15;
  if (tz) return instant(ymd, hour, minute, tz);
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d, hour, minute);
}

// The span a drag from `fromY` to `toY` pixels covers in a column, in either
// direction: from the quarter hour under the higher point to the end of the
// quarter hour under the lower one, so it is never empty.
export function slotRange(ymd: string, fromY: number, toY: number, firstHour: number, hourHeight = HOUR_HEIGHT, tz?: string): { start: Date; end: Date } {
  const start = slotAt(ymd, Math.min(fromY, toY), firstHour, hourHeight, tz);
  const last = slotAt(ymd, Math.max(fromY, toY), firstHour, hourHeight, tz);
  return { start, end: new Date(last.getTime() + 15 * 60000) };
}

// Where a parsed title puts an event that now runs `start`..`end`. A parsed
// time moves the start; a parsed date alone moves the event to that day at
// the same time of day. The length is the parsed one, else the current one.
// Null when the title named no time, date or length.
export function parsedEventTimes(
  p: { scheduled_at: string | null; due_on: string | null; duration_minutes: number | null },
  start: Date,
  end: Date,
  tz?: string
): { start: Date; end: Date } | null {
  const current = end.getTime() - start.getTime();
  const length = p.duration_minutes ? p.duration_minutes * 60000 : current > 0 ? current : 3600000;
  let at: Date;
  if (p.scheduled_at) at = new Date(p.scheduled_at);
  else if (p.due_on) {
    const { hour, minute } = clock(start, tz);
    if (tz) at = instant(p.due_on, hour, minute, tz);
    else {
      const [y, m, d] = p.due_on.split("-").map(Number);
      at = new Date(y, m - 1, d, hour, minute);
    }
  } else if (p.duration_minutes) at = start;
  else return null;
  return { start: at, end: new Date(at.getTime() + length) };
}

export function addDays(ymd: string, by: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return isoDate(new Date(y, m - 1, d + by));
}

export type CycleUnit = "day" | "week" | "month" | "year";

// `ymd` plus `every` units. A month or year that lacks the day lands on its
// last day, as the server's recurrence.rs does (Jan 31 + 1 month is Feb 28).
// That clamp carries into chained calls (Jan 31, Feb 28, Mar 28), so the nth
// date of a series is addCycle(first, { every: n * every, unit }).
export function addCycle(ymd: string, { every, unit }: { every: number; unit: CycleUnit }): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (unit === "day" || unit === "week") return new Date(Date.UTC(y, m - 1, d + every * (unit === "week" ? 7 : 1))).toISOString().slice(0, 10);
  const months = every * (unit === "year" ? 12 : 1);
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

// The weekly note's title for the week starting `start`, as "2026-W50": the
// ISO week of the Monday among its seven days, so a week starting on Sunday
// has the number of the ISO week it mostly overlaps.
export function weekTitle(start: string): string {
  const [y, m, d] = start.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, d));
  const monday = new Date(first.getTime() + ((8 - first.getUTCDay()) % 7) * 86400000);
  // The ISO year is the year of the week's Thursday.
  const thursday = new Date(monday.getTime() + 3 * 86400000);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86400000)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

// First day of the week holding `ymd`, by the workspace's week start.
export function weekStart(ymd: string, startsOnSunday: boolean): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const shift = startsOnSunday ? date.getDay() : (date.getDay() + 6) % 7;
  return isoDate(new Date(y, m - 1, d - shift));
}
