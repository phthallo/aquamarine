import { describe, it, expect } from "vitest";
import { formatRule, occurrencesIn, parseRule, seriesChange, seriesDelete, withRule, writtenEvent } from "../src/recurrence";
import type { CalendarEvent } from "../src/types";
import { allDayDays, allDayRange } from "../src/zone";

// A lecture on Mondays and Wednesdays at 09:00 in Sydney, from Monday
// 2 March 2026. Sydney's clocks go back an hour on 5 April 2026.
const lecture = (extra: Partial<CalendarEvent> = {}) => ({
  id: "e1", title: "CS101", all_day: false, timezone: "Australia/Sydney",
  starts_at: "2026-03-01T22:00:00.000Z", ends_at: "2026-03-01T23:00:00.000Z",
  recurrence: "FREQ=WEEKLY;BYDAY=MO,WE", ...extra
}) as CalendarEvent;
const starts = (events: CalendarEvent[]) => events.map((e) => e.starts_at);

// Rules and the days they meet on are tested in
// crates/aquamarine-core/src/recurrence.rs; these test the clock and the
// writes built on them here.
describe("rules from the WebAssembly build", () => {
  it("round-trip through JSON with an absent end left out", () => {
    expect(parseRule("FREQ=WEEKLY;BYDAY=WE,MO;COUNT=4")).toEqual({ freq: "WEEKLY", interval: 1, days: [0, 2], count: 4 });
    expect(parseRule("sometimes")).toBeNull();
    expect(formatRule({ freq: "MONTHLY", interval: 2, days: [], until: "2026-12-12" })).toBe("FREQ=MONTHLY;INTERVAL=2;UNTIL=20261212");
  });
});

describe("occurrences", () => {
  it("keeps the clock time across a clock change and leaves out skipped days", () => {
    const found = occurrencesIn(lecture({ excluded_dates: ["2026-04-01"] }), "2026-03-30", "2026-04-08");
    // 09:00 is 22:00 UTC the day before until 5 April, 23:00 UTC after.
    expect(starts(found)).toEqual(["2026-03-29T22:00:00.000Z", "2026-04-05T23:00:00.000Z", "2026-04-07T23:00:00.000Z"]);
    expect(found.every((e) => e.id === "e1" && e.series_starts_at === "2026-03-01T22:00:00.000Z")).toBe(true);
    expect(new Date(found[1].ends_at).getTime() - new Date(found[1].starts_at).getTime()).toBe(3600000);
  });

  // `a_meeting_in_an_hour_the_clocks_skip_or_repeat_ends_after_it_starts` in
  // crates/aquamarine-server/src/recurrence.rs has the same meetings.
  it.each([
    ["skip", "2026-09-26T16:30", "2026-09-26T17:00", ["2026-10-04", "2026-10-11"], [["2026-10-03T16:30", "2026-10-03T17:00"], ["2026-10-10T15:30", "2026-10-10T16:00"]]],
    ["repeat", "2026-03-28T15:30", "2026-03-28T16:00", ["2026-04-05", "2026-04-12"], [["2026-04-04T15:30", "2026-04-04T17:00"], ["2026-04-11T16:30", "2026-04-11T17:00"]]]
  ])("ends each Sunday's 02:30 meeting after it starts when the clocks %s that hour", (_change, starts_at, ends_at, [from, to], times) => {
    const event = lecture({ recurrence: "weekly", starts_at: `${starts_at}:00.000Z`, ends_at: `${ends_at}:00.000Z` });
    expect(occurrencesIn(event, from, to).map((e) => [e.starts_at.slice(0, 16), e.ends_at.slice(0, 16)])).toEqual(times);
  });

  // Cairo's clocks skip the midnight that starts Friday 24 April 2026. The
  // server's cases are in `all_day_zones`, crates/aquamarine-contract/tests/cases/calendar.rs.
  it.each([
    ["a day", "2026-04-22", "2026-04-22", "FREQ=DAILY;COUNT=4", ["2026-04-23"], [["2026-04-22", "2026-04-22"], ["2026-04-24", "2026-04-24"], ["2026-04-25", "2026-04-25"]]],
    ["a day that ends at that midnight", "2026-04-23", "2026-04-23", "FREQ=WEEKLY;COUNT=2", [], [["2026-04-23", "2026-04-23"], ["2026-04-30", "2026-04-30"]]],
    ["two days", "2026-04-17", "2026-04-18", "FREQ=WEEKLY;COUNT=2", [], [["2026-04-17", "2026-04-18"], ["2026-04-24", "2026-04-25"]]]
  ])("keeps %s of a repeating all-day event whole when the clocks skip midnight", (_name, first, last, recurrence, excluded_dates, days) => {
    const tz = "Africa/Cairo";
    for (const timezone of [tz, null]) {
      const event = lecture({ all_day: true, timezone, recurrence, excluded_dates, ...allDayRange(first, last, tz) });
      const found = occurrencesIn(event, "2026-04-15", "2026-05-02", tz).map((e) => allDayDays(e.starts_at, e.ends_at, tz));
      expect(found.map((d) => [d.first, d.last])).toEqual(days);
    }
  });

  it("gives an all-day event saved with its end at its start its whole day", () => {
    const { starts_at } = allDayRange("2026-03-02", "2026-03-02", "Australia/Sydney");
    const found = occurrencesIn(lecture({ all_day: true, recurrence: "weekly", starts_at, ends_at: starts_at }), "2026-03-09", "2026-03-09");
    expect(found[0]).toMatchObject(allDayRange("2026-03-09", "2026-03-09", "Australia/Sydney"));
  });

  it.each([
    ["FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260309", ["2026-03-02", "2026-03-04", "2026-03-09"]],
    ["FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3", ["2026-03-02", "2026-03-04", "2026-03-09"]],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", ["2026-03-02", "2026-03-04", "2026-03-16", "2026-03-18", "2026-03-30"]],
    ["FREQ=DAILY;INTERVAL=10", ["2026-03-02", "2026-03-12", "2026-03-22"]],
    ["FREQ=MONTHLY", ["2026-03-02"]],
    ["weekly", ["2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23", "2026-03-30"]]
  ])("%s in March 2026 falls on %j", (recurrence, days) => {
    // The window takes in a day either side.
    const found = occurrencesIn(lecture({ recurrence }), "2026-03-01", "2026-03-30");
    expect(found.map((e) => new Date(e.starts_at).toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }))).toEqual(days);
  });

  it("reaches a month's last day from the 31st without drifting, far from the start", () => {
    const event = lecture({ recurrence: "FREQ=MONTHLY", timezone: "UTC", starts_at: "2020-01-31T09:00:00.000Z", ends_at: "2020-01-31T10:00:00.000Z" });
    expect(starts(occurrencesIn(event, "2026-02-05", "2026-03-30"))).toEqual(["2026-02-28T09:00:00.000Z", "2026-03-31T09:00:00.000Z"]);
  });

  it("gives an event without a rule, or with one it cannot read, as it is", () => {
    for (const recurrence of [null, "FREQ=HOURLY"]) {
      const event = lecture({ recurrence });
      expect(occurrencesIn(event, "2026-03-01", "2026-03-31")).toEqual([event]);
    }
  });
});

describe("changes to a repeating event", () => {
  // The lecture of Wednesday 11 March, as the calendar draws it.
  const on11th = (event: CalendarEvent) => occurrencesIn(event, "2026-03-11", "2026-03-11").find((e) => e.starts_at === "2026-03-10T22:00:00.000Z")!;
  const wednesday = () => on11th(lecture({ excluded_dates: ["2026-03-04"] }));
  // Moved to 14:00 the same day (03:00 UTC).
  const moved = { starts_at: "2026-03-11T03:00:00.000Z", ends_at: "2026-03-11T04:00:00.000Z" };

  it("changes one occurrence by skipping its day and making an event in its place", () => {
    expect(seriesChange(wednesday(), { ...moved, location: "Room 9" }, "one")).toEqual({
      update: { excluded_dates: ["2026-03-04", "2026-03-11"] },
      create: {
        title: "CS101", all_day: false, timezone: "Australia/Sydney", location: "Room 9",
        ...moved, recurrence: null, series_id: "e1", original_date: "2026-03-11"
      }
    });
  });

  it("changes this and the following ones by ending the event the day before and starting a new one", () => {
    const writes = seriesChange(wednesday(), moved, "following");
    expect(writes.update).toEqual({ recurrence: "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260310" });
    expect(writes.create).toMatchObject({ title: "CS101", ...moved, recurrence: "FREQ=WEEKLY;BYDAY=MO,WE", excluded_dates: [] });
    expect(writes.create).not.toHaveProperty("series_id");
  });

  it("counts what is left of a counted event in the new one", () => {
    const counted = on11th(lecture({ recurrence: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10" }));
    const writes = seriesChange(counted, moved, "following");
    expect(writes.create?.recurrence).toBe("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=7");
  });

  it("changes all of them by moving the event's own start as far as the occurrence moved", () => {
    expect(seriesChange(wednesday(), moved, "all")).toEqual({
      // Monday 2 March at 14:00 Sydney time.
      update: { starts_at: "2026-03-02T03:00:00.000Z", ends_at: "2026-03-02T04:00:00.000Z", recurrence: "FREQ=WEEKLY;BYDAY=MO,WE" }
    });
  });

  it("moves all of an all-day event by days, past a midnight the clocks skip", () => {
    const tz = "Africa/Cairo";
    const event = lecture({ all_day: true, timezone: tz, recurrence: "FREQ=WEEKLY", ...allDayRange("2026-04-17", "2026-04-17", tz) });
    const skipping = occurrencesIn(event, "2026-04-24", "2026-04-24").find((e) => allDayDays(e.starts_at, e.ends_at, tz).first === "2026-04-24")!;
    expect(seriesChange(skipping, allDayRange("2026-04-25", "2026-04-25", tz), "all").update).toMatchObject(allDayRange("2026-04-18", "2026-04-18", tz));
    // The day before ends at the skipped midnight, an hour late on the clock.
    expect(seriesChange(skipping, allDayRange("2026-04-23", "2026-04-23", tz), "all").update).toMatchObject(allDayRange("2026-04-16", "2026-04-16", tz));
  });

  // The device is in UTC, a day behind Sydney's midnight.
  it("keeps an all-day event without a zone on the workspace's days", () => {
    const tz = "Australia/Sydney";
    const day = (ymd: string) => allDayRange(ymd, ymd, tz);
    const event = lecture({ all_day: true, timezone: null, recurrence: "FREQ=WEEKLY;BYDAY=WE", excluded_dates: ["2026-03-25"], ...day("2026-03-04") });
    const on11th = occurrencesIn(event, "2026-03-11", "2026-03-11", tz).find((e) => e.starts_at === day("2026-03-11").starts_at)!;
    const attrs = { title: "Bins", all_day: true, timezone: tz, ...day("2026-03-11") };
    expect(seriesChange(on11th, attrs, "all", tz).update).toEqual({ ...attrs, ...day("2026-03-04"), recurrence: "FREQ=WEEKLY;BYDAY=WE" });
    expect(seriesChange(on11th, attrs, "following", tz).create).toMatchObject({ ...day("2026-03-11"), recurrence: "FREQ=WEEKLY;BYDAY=WE", excluded_dates: ["2026-03-25"] });
    expect(seriesChange(on11th, day("2026-03-12"), "all", tz).update).toMatchObject({ ...day("2026-03-05"), recurrence: "FREQ=WEEKLY;BYDAY=TH", excluded_dates: ["2026-03-26"] });
    expect(seriesDelete(on11th, "one", tz)).toEqual({ update: { excluded_dates: ["2026-03-11", "2026-03-25"] } });
  });

  it("moves the rule's weekdays and the skipped days with a whole event dragged to the next day", () => {
    const writes = seriesChange(wednesday(), { starts_at: "2026-03-11T22:00:00.000Z", ends_at: "2026-03-11T23:00:00.000Z" }, "all");
    expect(writes.update).toEqual({ starts_at: "2026-03-02T22:00:00.000Z", ends_at: "2026-03-02T23:00:00.000Z", recurrence: "FREQ=WEEKLY;BYDAY=TU,TH", excluded_dates: ["2026-03-05"] });
  });

  it("moves the weekdays, last day and later skipped days with this and the following ones", () => {
    const ending = on11th(lecture({ recurrence: "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260325", excluded_dates: ["2026-03-04", "2026-03-18"] }));
    // Moved to Thursday 12 March at 09:00.
    const writes = seriesChange(ending, { starts_at: "2026-03-11T22:00:00.000Z", ends_at: "2026-03-11T23:00:00.000Z" }, "following");
    expect(writes.update).toEqual({ recurrence: "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260310" });
    expect(writes.create).toMatchObject({ starts_at: "2026-03-11T22:00:00.000Z", recurrence: "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260326", excluded_dates: ["2026-03-19"] });
  });

  it("changes the whole event from this one on when no occurrence comes before it", () => {
    // The event's own start is a Sunday, a day its rule does not meet on.
    const first = occurrencesIn(lecture({ starts_at: "2026-02-28T22:00:00.000Z", ends_at: "2026-02-28T23:00:00.000Z" }), "2026-03-02", "2026-03-02")
      .find((e) => e.starts_at === "2026-03-01T22:00:00.000Z")!;
    expect(seriesChange(first, { location: "Room 9" }, "following").create).toBeUndefined();
    expect(seriesDelete(first, "following")).toEqual({ remove: true });
  });

  it.each([
    ["one", { update: { excluded_dates: ["2026-03-04", "2026-03-11"] } }],
    ["following", { update: { recurrence: "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260310" } }],
    ["all", { remove: true }]
  ] as const)("deletes %s", (scope, writes) => {
    expect(seriesDelete(wednesday(), scope)).toEqual(writes);
  });

  it("deletes the whole event when the first occurrence and the following ones go", () => {
    const first = occurrencesIn(lecture(), "2026-03-02", "2026-03-02")[0];
    expect(seriesDelete(first, "following")).toEqual({ remove: true });
  });
});

describe("writes drawn before they are sent", () => {
  it("starts a new repeating event on the first day its rule meets on", () => {
    // Made on Tuesday 3 March at 09:00, repeating on Mondays and Wednesdays.
    const attrs = { timezone: "Australia/Sydney", starts_at: "2026-03-02T22:00:00.000Z", ends_at: "2026-03-02T23:00:00.000Z" };
    expect(withRule(attrs, parseRule("FREQ=WEEKLY;BYDAY=MO,WE"))).toEqual({
      ...attrs, starts_at: "2026-03-03T22:00:00.000Z", ends_at: "2026-03-03T23:00:00.000Z", recurrence: "FREQ=WEEKLY;BYDAY=MO,WE"
    });
    expect(withRule(attrs, null)).toEqual({ ...attrs, recurrence: null });
    // All day on Thursday 23 April in Cairo, whose clocks skip the midnight after.
    const day = { all_day: true, timezone: "Africa/Cairo", ...allDayRange("2026-04-23", "2026-04-23", "Africa/Cairo") };
    expect(withRule(day, parseRule("FREQ=WEEKLY;BYDAY=FR"))).toMatchObject(allDayRange("2026-04-24", "2026-04-24", "Africa/Cairo"));
  });

  it("applies a write that names no times to the event's own times, not the occurrence's", () => {
    const occurrence = occurrencesIn(lecture(), "2026-03-11", "2026-03-11")[1];
    const next = writtenEvent(occurrence, { excluded_dates: ["2026-03-11"] });
    expect(next).toMatchObject({ starts_at: "2026-03-01T22:00:00.000Z", ends_at: "2026-03-01T23:00:00.000Z", excluded_dates: ["2026-03-11"] });
    expect(next).not.toHaveProperty("series_starts_at");
  });
});
