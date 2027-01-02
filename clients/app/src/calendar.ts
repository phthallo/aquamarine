import { isoDate } from "./format";

// Placement of timed blocks in a day column. Rows are hours of the wall
// clock in `tz`, the device's own when it is unset.

export interface Timed<T> {
  item: T;
  start: Date;
  end: Date;
  // Where a block is drawn from, at its least height, when that would run
  // past the end of the column from its start.
  from?: Date;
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
