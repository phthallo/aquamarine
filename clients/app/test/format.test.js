import { describe, it, expect, vi } from "vitest";
import { dayLabel, fmtDay, fmtDayLabel, fmtDayMonth, fmtFullDate, fmtMinutes, fmtRange, fmtSecondsShort, fmtShortRange, fmtSpan, noteTitle, setDateFormat } from "../src/format";

describe("format", () => {
  // Today is Tue 3 Nov 2026 on the workspace's clock.
  it.each([
    ["2026-11-03", "Today", "today"],
    ["2026-11-04", "Tomorrow", "tomorrow"],
    ["2026-11-02", "Yesterday", "yesterday"],
    ["2026-11-09", "Mon 9", "Mon 9"],
    ["2026-10-28", "Wed 28", "Wed 28"],
    ["2026-11-10", "Tue 10 Nov", "Tue 10 Nov"],
    ["2026-10-27", "Tue 27 Oct", "Tue 27 Oct"],
    ["2027-01-09", "Sat 9 Jan 2027", "Sat 9 Jan 2027"]
  ])("labels %s as %s, and as %s inside a phrase", (ymd, label, inPhrase) => {
    expect(dayLabel(ymd, "2026-11-03")).toBe(label);
    expect(fmtDay(ymd, "2026-11-03")).toBe(inPhrase);
  });

  it.each([
    ["day_month", "14 Dec", "14 Dec 2025"],
    ["month_day", "Dec 14", "Dec 14 2025"],
    ["dmy", "14/12/2026", "14/12/2025"],
    ["mdy", "12/14/2026", "12/14/2025"],
    ["iso", "2026-12-14", "2025-12-14"]
  ])("labels a day in %s, with the year only when it isn't this year's", (format, thisYear, lastYear) => {
    expect(fmtDayLabel(new Date(2026, 11, 14), "2026-12-01", format)).toBe(thisYear);
    expect(fmtDayLabel(new Date(2025, 11, 14), "2026-12-01", format)).toBe(lastYear);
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

  it.each([
    ["day_month", "2026-12-21", "2026-12-27", "21 to 27 Dec"],
    ["month_day", "2026-12-21", "2026-12-27", "Dec 21 to 27"],
    ["day_month", "2026-11-30", "2026-12-06", "30 Nov to 6 Dec"],
    ["day_month", "2026-12-21", "2027-01-03", "21 Dec to 3 Jan 2027"],
    ["month_day", "2027-01-04", "2027-01-10", "Jan 4 to 10 2027"],
    ["dmy", "2026-12-21", "2026-12-27", "21/12/2026 to 27/12/2026"]
  ])("names the month of a span of days in %s: %s to %s", (format, from, to, shown) => {
    expect(fmtSpan(new Date(`${from}T00:00`), new Date(`${to}T00:00`), "2026-12-22", format)).toBe(shown);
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
    expect(fmtDay("2026-11-20", "2026-11-03", "mdy")).toBe("Fri 11/20/2026");

    setDateFormat("dmy");
    try {
      expect(fmtDay("2026-11-20", "2026-11-03")).toBe("Fri 20/11/2026");
    } finally {
      setDateFormat("day_month");
    }
  });

  // Rows show a daily note's ISO title as its date, the year only when it
  // isn't this year (2026 here).
  it.each([
    ["day_month", "21 Nov", "31 Dec 2025"],
    ["month_day", "Nov 21", "Dec 31 2025"],
    ["dmy", "21/11/2026", "31/12/2025"],
    ["mdy", "11/21/2026", "12/31/2025"],
    ["iso", "2026-11-21", "2025-12-31"]
  ])("titles a daily note by its date in the %s format", (format, thisYear, lastYear) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 12));
    setDateFormat(format);
    try {
      expect(noteTitle({ title: "2026-11-21" })).toBe(thisYear);
      expect(noteTitle({ title: "Plans" })).toBe("Plans");
      expect(noteTitle({ title: " 2025-12-31 " })).toBe(lastYear);
      expect(noteTitle({ title: "2026-02-30" })).toBe("2026-02-30");
      expect(noteTitle({ title: "Trip 2026-11-21" })).toBe("Trip 2026-11-21");
      expect(noteTitle({ title: "" })).toBe("Untitled");
      expect(noteTitle(undefined)).toBe("Untitled");
    } finally {
      setDateFormat("day_month");
      vi.useRealTimers();
    }
  });

  it("formats durations", () => {
    expect(fmtMinutes(90)).toBe("1 h 30 min");
    expect(fmtMinutes(20)).toBe("20 min");
    expect(fmtSecondsShort(125)).toBe("2 min");
    expect(fmtSecondsShort(45)).toBe("45s");
  });
});
