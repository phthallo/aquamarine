import { describe, it, expect } from "vitest";
import { clocksDiffer, instant, zoneCity } from "../src/zone";

describe("instant", () => {
  // The server's `time::local` reads times by the same rules.
  it.each([
    ["Australia/Sydney", "2026-10-03 19:00", "2026-10-03T09:00", "hours before the clock goes forward"],
    ["Australia/Sydney", "2026-10-04 01:30", "2026-10-03T15:30", "just before it goes forward"],
    ["Australia/Sydney", "2026-10-04 02:30", "2026-10-03T16:30", "a skipped time, an hour later"],
    ["Australia/Sydney", "2026-10-04 03:30", "2026-10-03T16:30", "just after it goes forward"],
    ["Australia/Sydney", "2026-04-05 01:30", "2026-04-04T14:30", "just before it goes back"],
    ["Australia/Sydney", "2026-04-05 02:30", "2026-04-04T15:30", "a repeated time, its first"],
    ["Australia/Sydney", "2026-04-05 03:30", "2026-04-04T17:30", "just after it goes back"],
    ["America/New_York", "2026-03-08 01:30", "2026-03-08T06:30", "just before it goes forward"],
    ["America/New_York", "2026-03-08 02:30", "2026-03-08T07:30", "a skipped time, an hour later"],
    ["America/New_York", "2026-03-08 03:30", "2026-03-08T07:30", "just after it goes forward"],
    ["America/New_York", "2026-11-01 00:30", "2026-11-01T04:30", "just before it goes back"],
    ["America/New_York", "2026-11-01 01:30", "2026-11-01T05:30", "a repeated time, its first"],
    ["America/New_York", "2026-11-01 02:30", "2026-11-01T07:30", "just after it goes back"]
  ])("reads in %s %s as %s UTC: %s", (zone, wall, utc) => {
    const [day, hour, minute] = wall.split(/[ :]/);
    expect(instant(day, Number(hour), Number(minute), zone).toISOString()).toBe(`${utc}:00.000Z`);
  });
});

describe("zoneCity", () => {
  it("names Etc offsets by their real direction from UTC", () => {
    expect(zoneCity("Etc/GMT+12")).toBe("UTC-12");
    expect(zoneCity("Etc/GMT-10")).toBe("UTC+10");
    expect(zoneCity("Etc/UTC")).toBe("UTC");
    expect(zoneCity("America/Los_Angeles")).toBe("Los Angeles");
  });
});

describe("clocksDiffer", () => {
  const at = new Date("2026-12-01T04:10:00Z");

  it("flags zones whose clocks read differently, but not zones that differ in name only", () => {
    expect(clocksDiffer(at, "America/Los_Angeles", "Australia/Sydney")).toBe(true);
    expect(clocksDiffer(at, "Australia/Sydney", "Australia/Melbourne")).toBe(false);
    expect(clocksDiffer(at, "UTC", "Etc/UTC")).toBe(false);
  });
});
