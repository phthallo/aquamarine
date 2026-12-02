import { describe, it, expect } from "vitest";
import { clocksDiffer, zoneCity } from "../src/zone";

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
