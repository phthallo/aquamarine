import { describe, it, expect } from "vitest";
import { clocksDiffer } from "../src/zone";

describe("clocksDiffer", () => {
  const at = new Date("2026-12-01T04:10:00Z");

  it("flags zones whose clocks read differently, but not zones that differ in name only", () => {
    expect(clocksDiffer(at, "America/Los_Angeles", "Australia/Sydney")).toBe(true);
    expect(clocksDiffer(at, "Australia/Sydney", "Australia/Melbourne")).toBe(false);
    expect(clocksDiffer(at, "UTC", "Etc/UTC")).toBe(false);
  });
});
