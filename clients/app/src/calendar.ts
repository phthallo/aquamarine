import { isoDate } from "./format";

// Placement of timed blocks in a day column. Dates are the device's clock,
// as everywhere else in the client.

export interface Timed<T> {
  item: T;
  start: Date;
  end: Date;
}

export interface Placed<T> extends Timed<T> {
  lane: number;
  lanes: number;
}

export const HOUR_HEIGHT = 48;
const MIN_BLOCK_HEIGHT = 18;

// Overlapping blocks share the column side by side. A block takes the first
// lane that is free when it starts; a run of overlapping blocks is one
// cluster and every block in it is as wide as the cluster's lane count.
export function lanes<T>(items: Timed<T>[]): Placed<T>[] {
  const result: Placed<T>[] = [];
  let cluster: { timed: Timed<T>; lane: number }[] = [];
  let laneEnds: number[] = [];
  const flush = () => {
    for (const { timed, lane } of cluster) result.push({ ...timed, lane, lanes: laneEnds.length });
    cluster = [];
    laneEnds = [];
  };
  for (const timed of [...items].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    const s = timed.start.getTime();
    if (laneEnds.length && laneEnds.every((le) => le <= s)) flush();
    let lane = laneEnds.findIndex((le) => le <= s);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = timed.end.getTime();
    cluster.push({ timed, lane });
  }
  flush();
  return result;
}

// Pixel box of one placed block in a column whose first row is `firstHour`.
export function blockStyle(block: Placed<unknown>, firstHour: number, hourHeight = HOUR_HEIGHT): Record<string, string> {
  const startHour = block.start.getHours() + block.start.getMinutes() / 60;
  const minutes = Math.max(0, (block.end.getTime() - block.start.getTime()) / 60000);
  const style: Record<string, string> = {
    top: `${Math.round((startHour - firstHour) * hourHeight)}px`,
    height: `${Math.round(Math.max((minutes / 60) * hourHeight, MIN_BLOCK_HEIGHT))}px`
  };
  if (block.lanes > 1) {
    style.left = `calc(${(block.lane * 100) / block.lanes}% + 3px)`;
    style.width = `calc(${100 / block.lanes}% - 6px)`;
  }
  return style;
}

// The workday hours widened to cover every block, so nothing is drawn
// outside the column.
export function visibleHours(hours: number[], blocks: Timed<unknown>[]): number[] {
  let first = hours[0] ?? 8;
  let last = hours[hours.length - 1] ?? 18;
  for (const b of blocks) {
    first = Math.min(first, b.start.getHours());
    // The last row is the hour the block ends in; an end on the hour is
    // already covered by the row before it.
    const lastRow = b.end.getMinutes() > 0 ? b.end.getHours() : b.end.getHours() - 1;
    last = Math.max(last, Math.min(lastRow, 23));
  }
  const out: number[] = [];
  for (let h = first; h <= last; h++) out.push(h);
  return out;
}

// The slot a click at `offsetY` pixels into a column means, rounded down
// to the quarter hour, as a local Date on `ymd`.
export function slotAt(ymd: string, offsetY: number, firstHour: number, hourHeight = HOUR_HEIGHT): Date {
  const quarters = Math.max(0, Math.floor((offsetY / hourHeight) * 4));
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d, firstHour + Math.floor(quarters / 4), (quarters % 4) * 15);
}

export function addDays(ymd: string, by: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return isoDate(new Date(y, m - 1, d + by));
}

// First day of the week holding `ymd`, by the workspace's week start.
export function weekStart(ymd: string, startsOnSunday: boolean): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const shift = startsOnSunday ? date.getDay() : (date.getDay() + 6) % 7;
  return isoDate(new Date(y, m - 1, d - shift));
}
