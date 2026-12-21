import { describe, it, expect } from "vitest";
import { lanes, fitLanes, lanesThatFit, blockStyle, visibleHours, slotAt, slotRange, offsetOf, parsedEventTimes, weekStart, weekTitle, addDays, addCycle } from "../src/calendar";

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

  it("draws short blocks at a readable height and puts them side by side when that height would reach the next block", () => {
    const placed = lanes([
      timed("a", at(9), at(9, 5)),
      timed("b", at(9, 5), at(9, 10)),
      timed("c", at(9, 30), at(9, 45)),
      timed("d", at(11, 10), at(11, 25)),
      timed("e", at(11, 30), at(14, 30))
    ]);
    const by = Object.fromEntries(placed.map((p) => [p.item, [p.lane, p.lanes, blockStyle(p, 8).height]]));
    expect(by).toEqual({
      a: [0, 2, "18px"], b: [1, 2, "18px"], c: [0, 1, "18px"], d: [0, 2, "18px"], e: [1, 2, "144px"]
    });
  });

  it("draws blocks at a finger's height on a touch screen, side by side where that height reaches the next block", () => {
    const blocks = [timed("a", at(9), at(9, 5)), timed("b", at(9, 5), at(9, 10)), timed("c", at(9, 30), at(9, 45)), timed("d", at(11, 10), at(11, 25)), timed("e", at(11, 30), at(14, 30))];
    const { placed } = fitLanes(blocks, Infinity, 48, 44);
    const by = Object.fromEntries(placed.map((p) => [p.item, [p.lane, p.lanes, blockStyle(p, 8, 48, undefined, 44).height]]));
    expect(by).toEqual({
      a: [0, 3, "44px"], b: [1, 3, "44px"], c: [2, 3, "44px"], d: [0, 2, "44px"], e: [1, 2, "144px"]
    });
  });

  it("sizes a block from its time, widens short ones to be readable and leaves a free strip on the right", () => {
    expect(blockStyle({ item: "x", start: at(9, 30), end: at(10, 30), lane: 0, lanes: 1 }, 8)).toEqual({
      top: "72px", height: "48px", left: "calc((100% - 12px) / 1 * 0 + 2px)", width: "calc((100% - 12px) / 1 - 4px)"
    });
    expect(blockStyle({ item: "x", start: at(9), end: at(9, 5), lane: 1, lanes: 2 }, 8)).toEqual({
      top: "48px", height: "18px", left: "calc((100% - 12px) / 2 * 1 + 2px)", width: "calc((100% - 12px) / 2 - 4px)"
    });
  });

  it("shows only the lanes a column has room for, at 48 px or wider, and puts the rest of a cluster behind a +N at the first hidden block's start", () => {
    // Lanes: a column's width less the "+N" strip, in blocks of 48 px and a 4 px gap, from 0 to 3.
    expect([60, 100, 130, 160, 200, 1000].map(lanesThatFit)).toEqual([0, 1, 1, 2, 3, 3]);
    const five = ["a", "b", "c", "d", "e"].map((id, i) => timed(id, at(9, i * 10), at(11)));
    const { placed, more } = fitLanes([...five, timed("late", at(13), at(14))], 3);
    expect(placed.map((p) => [p.item, p.lane, p.lanes, !!p.capped])).toEqual([["a", 0, 3, true], ["b", 1, 3, true], ["c", 2, 3, true], ["late", 0, 1, false]]);
    expect(more).toEqual([{ start: at(9, 30), hidden: [five[3], five[4]] }]);
    expect(blockStyle(placed[0], 8).width).toBe("calc((100% - 30px) / 3 - 4px)");
    expect(fitLanes(five, 5).more).toEqual([]);
  });

  it.each([
    // [column width, overlapping blocks, shown, behind "+N"]
    [1000, 3, 3, 0], [1000, 4, 3, 1], [1000, 5, 3, 2], [1000, 6, 3, 3], [1000, 7, 3, 4],
    [100, 1, 1, 0], [100, 2, 1, 1], [100, 3, 1, 2], [100, 4, 1, 3], [100, 5, 1, 4],
    // Too narrow for a block beside "+N": a lone block still shows, an overlap is all behind "+N".
    [60, 1, 1, 0], [60, 2, 0, 2], [60, 5, 0, 5]
  ])("in a %i px column, %i overlapping blocks show %i and count only the other %i behind +N", (width, count, shown, hidden) => {
    const blocks = Array.from({ length: count }, (_, i) => timed(`b${i}`, at(10, i * 5), at(12)));
    const { placed, more } = fitLanes(blocks, lanesThatFit(width));
    expect(placed).toHaveLength(shown);
    expect(more.reduce((n, m) => n + m.hidden.length, 0)).toBe(hidden);
    expect(more).toHaveLength(hidden ? 1 : 0);
  });

  it("counts a scheduled task in an overlap of three events as the one hidden block", () => {
    const blocks = [timed("A", at(10), at(11)), timed("B", at(10, 30), at(11, 30)), timed("C", at(10, 30), at(12)), timed("task", at(10, 30), at(11))];
    expect(fitLanes(blocks, lanesThatFit(1000)).more.map((m) => m.hidden.map((b) => b.item))).toEqual([["task"]]);
    expect(fitLanes(blocks, lanesThatFit(100)).more.map((m) => m.hidden.map((b) => b.item))).toEqual([["B", "C", "task"]]);
  });

  it("places the current time only inside the rows shown", () => {
    const hours = [8, 9, 10];
    expect(offsetOf(at(9, 30), hours)).toBe(72);
    expect(offsetOf(at(10, 59), hours)).toBe(143);
    expect(offsetOf(at(11), hours)).toBeNull();
    expect(offsetOf(at(7, 59), hours)).toBeNull();
  });

  it("widens the visible hours to cover blocks outside the workday", () => {
    const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
    expect(visibleHours(hours, [])).toEqual(hours);
    expect(visibleHours(hours, [timed("x", at(6, 30), at(7)), timed("y", at(20), at(21, 15))])).toEqual([6, 7, ...hours, 19, 20, 21]);
    expect(visibleHours(hours, [timed("x", at(22), at(23, 59))])).toEqual([...hours, 19, 20, 21, 22, 23]);
  });

  it.each([
    ["late at night", at(23, 40), undefined, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]],
    ["early in the morning", at(2, 10), undefined, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]],
    ["inside the workday", at(12), undefined, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]],
    ["on the wall clock of the zone shown", new Date("2026-11-04T08:30:00Z"), "Pacific/Honolulu", [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]]
  ])("widens the visible hours to the current hour %s", (_name, now, tz, want) => {
    expect(visibleHours([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], [], tz, now)).toEqual(want);
  });

  it("turns a click in a column into a quarter-hour slot", () => {
    expect(slotAt("2026-11-04", 0, 8)).toEqual(at(8));
    expect(slotAt("2026-11-04", 48 * 1.5 + 10, 8)).toEqual(at(9, 30));
    expect(slotAt("2026-11-04", -5, 8)).toEqual(at(8));
  });

  it("turns a drag in a column into the quarter hours it covers, in either direction", () => {
    expect(slotRange("2026-11-04", 50, 130, 8)).toEqual({ start: at(9), end: at(10, 45) });
    expect(slotRange("2026-11-04", 130, 50, 8)).toEqual({ start: at(9), end: at(10, 45) });
    expect(slotRange("2026-11-04", 50, 52, 8)).toEqual({ start: at(9), end: at(9, 15) });
  });

  it("moves an event to the time, date and length a parsed title names", () => {
    const none = { scheduled_at: null, due_on: null, duration_minutes: null };
    expect(parsedEventTimes(none, at(9), at(10))).toBeNull();
    expect(parsedEventTimes({ ...none, scheduled_at: at(14).toISOString() }, at(9), at(9, 30))).toEqual({ start: at(14), end: at(14, 30) });
    expect(parsedEventTimes({ ...none, due_on: "2026-11-06" }, at(9), at(10))).toEqual({ start: new Date(2026, 10, 6, 9), end: new Date(2026, 10, 6, 10) });
    expect(parsedEventTimes({ ...none, scheduled_at: at(14).toISOString(), duration_minutes: 90 }, at(9), at(10))).toEqual({ start: at(14), end: at(15, 30) });
    expect(parsedEventTimes({ ...none, duration_minutes: 15 }, at(9), at(10))).toEqual({ start: at(9), end: at(9, 15) });
  });

  it("places clicks, blocks, the current time and a parsed date on the wall clock of the zone shown", () => {
    const tz = "Pacific/Honolulu";
    const utc = (iso: string) => new Date(iso);
    expect(slotAt("2026-11-04", 48 * 1.5 + 10, 8, 48, tz)).toEqual(utc("2026-11-04T19:30:00Z"));
    expect(slotRange("2026-11-04", 50, 52, 8, 48, tz)).toEqual({ start: utc("2026-11-04T19:00:00Z"), end: utc("2026-11-04T19:15:00Z") });
    const block = { item: "x", start: utc("2026-11-04T19:30:00Z"), end: utc("2026-11-04T20:30:00Z"), lane: 0, lanes: 1 };
    expect(blockStyle(block, 8, 48, tz).top).toBe("72px");
    expect(offsetOf(utc("2026-11-04T19:30:00Z"), [8, 9, 10], 48, tz)).toBe(72);
    expect(visibleHours([8, 9], [timed("x", utc("2026-11-04T16:00:00Z"), utc("2026-11-04T17:00:00Z"))], tz)).toEqual([6, 7, 8, 9]);
    const none = { scheduled_at: null, due_on: null, duration_minutes: null };
    expect(parsedEventTimes({ ...none, due_on: "2026-11-06" }, utc("2026-11-04T19:00:00Z"), utc("2026-11-04T20:00:00Z"), tz))
      .toEqual({ start: utc("2026-11-06T19:00:00Z"), end: utc("2026-11-06T20:00:00Z") });
  });

  it("finds the week start by the workspace's week start preference", () => {
    expect(weekStart("2026-11-04", false)).toBe("2026-11-02");
    expect(weekStart("2026-11-04", true)).toBe("2026-11-01");
    expect(weekStart("2026-11-01", true)).toBe("2026-11-01");
    expect(weekStart("2026-11-02", false)).toBe("2026-11-02");
    expect(addDays("2026-11-30", 7)).toBe("2026-12-07");
  });

  // Month ends as recurrence.rs steps them (its "month_end" case: Jan 31
  // repeats on Feb 28 and Mar 31).
  it.each([
    ["2026-11-30", 3, "day", "2026-12-03"],
    ["2026-12-29", 2, "week", "2027-01-12"],
    ["2026-01-31", 1, "month", "2026-02-28"],
    ["2026-01-31", 2, "month", "2026-03-31"],
    ["2028-01-31", 1, "month", "2028-02-29"],
    ["2026-08-31", 3, "month", "2026-11-30"],
    ["2026-11-15", 3, "month", "2027-02-15"],
    ["2028-02-29", 1, "year", "2029-02-28"],
    ["2026-03-10", 2, "year", "2028-03-10"]
  ] as const)("adds a cycle: %s + %i %s is %s", (from, every, unit, expected) => {
    expect(addCycle(from, { every, unit })).toBe(expected);
  });

  it.each([
    ["a Monday-start week", "2026-12-07", "2026-W50"],
    ["the same week starting on Sunday", "2026-12-06", "2026-W50"],
    ["a 53rd week", "2026-12-28", "2026-W53"],
    ["a week in December that belongs to the next year", "2024-12-30", "2025-W01"],
    ["a Sunday-start week across new year", "2020-12-27", "2020-W53"],
    ["a Saturday-start week", "2027-01-02", "2027-W01"]
  ])("titles the weekly note of %s", (_, start, title) => {
    expect(weekTitle(start)).toBe(title);
  });
});
