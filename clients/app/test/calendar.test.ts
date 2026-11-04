import { describe, it, expect } from "vitest";
import { lanes, blockStyle, visibleHours, slotAt, weekStart, addDays } from "../src/calendar";

const at = (h: number, m = 0) => new Date(2026, 10, 4, h, m);
const timed = (item: string, start: Date, end: Date) => ({ item, start, end });

describe("calendar placement", () => {
  it("puts overlapping blocks in lanes and leaves separate ones full width", () => {
    const placed = lanes([
      timed("c", at(11), at(12)),
      timed("a", at(9), at(10, 30)),
      timed("b", at(10), at(11)),
      timed("d", at(11, 30), at(12))
    ]);
    const by = Object.fromEntries(placed.map((p) => [p.item, [p.lane, p.lanes]]));
    expect(by).toEqual({ a: [0, 2], b: [1, 2], c: [0, 2], d: [1, 2] });
  });

  it("reuses a lane once the block in it has ended", () => {
    const placed = lanes([timed("a", at(9), at(10)), timed("b", at(9, 30), at(11)), timed("c", at(10), at(10, 30))]);
    const by = Object.fromEntries(placed.map((p) => [p.item, [p.lane, p.lanes]]));
    expect(by).toEqual({ a: [0, 2], b: [1, 2], c: [0, 2] });
  });

  it("sizes a block from its time and widens short ones to be readable", () => {
    expect(blockStyle({ item: "x", start: at(9, 30), end: at(10, 30), lane: 0, lanes: 1 }, 8)).toEqual({ top: "72px", height: "48px" });
    expect(blockStyle({ item: "x", start: at(9), end: at(9, 5), lane: 1, lanes: 2 }, 8)).toEqual({
      top: "48px", height: "18px", left: "calc(50% + 3px)", width: "calc(50% - 6px)"
    });
  });

  it("widens the visible hours to cover blocks outside the workday", () => {
    const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
    expect(visibleHours(hours, [])).toEqual(hours);
    expect(visibleHours(hours, [timed("x", at(6, 30), at(7)), timed("y", at(20), at(21, 15))])).toEqual([6, 7, ...hours, 19, 20, 21]);
    expect(visibleHours(hours, [timed("x", at(22), at(23, 59))])).toEqual([...hours, 19, 20, 21, 22, 23]);
  });

  it("turns a click in a column into a quarter-hour slot", () => {
    expect(slotAt("2026-11-04", 0, 8)).toEqual(at(8));
    expect(slotAt("2026-11-04", 48 * 1.5 + 10, 8)).toEqual(at(9, 30));
    expect(slotAt("2026-11-04", -5, 8)).toEqual(at(8));
  });

  it("finds the week start by the workspace's week start preference", () => {
    expect(weekStart("2026-11-04", false)).toBe("2026-11-02");
    expect(weekStart("2026-11-04", true)).toBe("2026-11-01");
    expect(weekStart("2026-11-01", true)).toBe("2026-11-01");
    expect(weekStart("2026-11-02", false)).toBe("2026-11-02");
    expect(addDays("2026-11-30", 7)).toBe("2026-12-07");
  });
});
