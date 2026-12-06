import { describe, it, expect } from "vitest";
import { fmtDay, fmtDayMonth, fmtFullDate, fmtMinutes, fmtRange, fmtSecondsShort, fmtShortRange, setDateFormat } from "../src/format";

describe("format", () => {
  it("names today, tomorrow and yesterday relative to the workspace date", () => {
    expect(fmtDay("2026-11-03", "2026-11-03")).toBe("today");
    expect(fmtDay("2026-11-04", "2026-11-03")).toBe("tomorrow");
    expect(fmtDay("2026-11-02", "2026-11-03")).toBe("yesterday");
    expect(fmtDay("2026-11-01", "2026-11-03")).toBe("1 Nov");
    expect(fmtDay("2027-01-09", "2026-11-03")).toBe("9 Jan");
  });

  it.each([
    ["day_month", 5, 7, "5–7 Dec"],
    ["dmy", 5, 7, "5–7 Dec"],
    ["iso", 5, 7, "5–7 Dec"],
    ["month_day", 5, 7, "Dec 5–7"],
    ["mdy", 5, 7, "Dec 5–7"],
    ["day_month", 29, 35, "29 Dec–4 Jan"],
    ["mdy", 29, 35, "Dec 29–Jan 4"]
  ])("shortens a range for a narrow calendar header in %s order: Dec %i to day %i", (format, from, to, shown) => {
    expect(fmtShortRange(new Date(2026, 11, from), new Date(2026, 11, to), format)).toBe(shown);
  });

  it("follows the workspace's date format", () => {
    const d = new Date(2026, 10, 4);
    const week = new Date(2026, 10, 2);
    expect(fmtDayMonth(d, "month_day")).toBe("Nov 4");
    expect(fmtDayMonth(d, "dmy")).toBe("04/11/2026");
    expect(fmtDayMonth(d, "mdy")).toBe("11/04/2026");
    expect(fmtDayMonth(d, "iso")).toBe("2026-11-04");
    expect(fmtFullDate(d, "day_month")).toBe("Wed 4 Nov 2026");
    expect(fmtFullDate(d, "dmy")).toBe("Wed 04/11/2026");
    expect(fmtRange(week, d, "month_day")).toBe("Nov 2 to Nov 4 2026");
    expect(fmtRange(week, d, "iso")).toBe("2026-11-02 to 2026-11-04");
    expect(fmtDay("2026-11-01", "2026-11-03", "mdy")).toBe("11/01/2026");

    setDateFormat("dmy");
    try {
      expect(fmtDay("2026-11-01", "2026-11-03")).toBe("01/11/2026");
    } finally {
      setDateFormat("day_month");
    }
  });

  it("formats durations", () => {
    expect(fmtMinutes(90)).toBe("1 h 30 min");
    expect(fmtMinutes(20)).toBe("20 min");
    expect(fmtSecondsShort(125)).toBe("2 min");
    expect(fmtSecondsShort(45)).toBe("45s");
  });
});
