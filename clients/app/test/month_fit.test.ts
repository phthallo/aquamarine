import { describe, expect, it } from "vitest";
import { monthLayout, type MonthRoom } from "../src/screens/month_fit";

const room = (width: number, height: number, more: Partial<MonthRoom> = {}): MonthRoom => ({ width, height, weeks: 5, items: 6, full: width > 610, touch: false, line: 16, ...more });
const shape = (r: MonthRoom) => { const l = monthLayout(r); return [l.shape, l.agenda]; };

// The weekday letters are 16 px high (24 px in a full tile) and the list
// under the month starts 8 px below it.
const monthHeight = (r: MonthRoom) => {
  const l = monthLayout(r);
  const weekdays = l.weekdays && l.shape === "month" ? (l.lines ? 24 : 16) + l.gap : 0;
  const rows = l.shape === "month" ? r.weeks : l.shape === "strip" ? 7 : 1;
  return weekdays + l.row * rows + (l.shape === "strip" ? 0 : l.gap * (rows - 1));
};

describe("monthLayout", () => {
  it("fits every room, with a whole row of the list where it lists items under the month", () => {
    for (const weeks of [4, 5, 6]) for (const items of [0, 1, 6, 30]) for (const touch of [false, true]) {
      for (let width = 110; width <= 1400; width += 30) for (let height = 60; height <= 900; height += 7) {
        const r = room(width, height, { weeks, items, touch });
        const list = monthLayout(r).agenda === "under" ? 8 + (touch ? 44 : 32) : 0;
        expect(monthHeight(r) + list, JSON.stringify(r)).toBeLessThanOrEqual(height);
      }
    }
  });

  it.each([
    ["a short tile", room(374, 110), ["month", "none"]],
    ["a tile too short for five readable weeks", room(374, 70), ["week", "none"]],
    ["a tall tile", room(374, 350), ["month", "under"]],
    ["a tall tile with nothing coming", room(374, 350, { items: 0 }), ["month", "none"]],
    ["a short, wide tile", room(574, 160), ["month", "beside"]],
    ["a narrow tile", room(112, 500), ["strip", "none"]]
  ])("in %s", (_, r, expected) => { expect(shape(r)).toEqual(expected); });

  // A day has 4 px of padding above and below, a number 24 px high with 2 px
  // under it, and 1 px between names.
  it.each([16, 20])("draws no more names than a day has room for at %i px a line", (line) => {
    for (let height = 160; height <= 900; height += 7) {
      const { lines, row } = monthLayout(room(976, height, { line }));
      if (lines) expect(4 + 24 + 2 + lines * line + (lines - 1) + 4, `${height}`).toBeLessThanOrEqual(row);
    }
  });

  it("names the items of each day in a full tile only while a day has room for one", () => {
    expect(monthLayout(room(976, 500)).lines).toBeGreaterThan(1);
    expect(monthLayout(room(676, 160))).toMatchObject({ lines: 0, agenda: "beside" });
  });
});
