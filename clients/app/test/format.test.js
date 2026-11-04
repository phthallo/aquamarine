import { describe, it, expect } from "vitest";
import { fmtDay, fmtMinutes, fmtSecondsShort } from "../src/format.js";

describe("format", () => {
  it("names today, tomorrow and yesterday relative to the workspace date", () => {
    expect(fmtDay("2026-11-03", "2026-11-03")).toBe("today");
    expect(fmtDay("2026-11-04", "2026-11-03")).toBe("tomorrow");
    expect(fmtDay("2026-11-02", "2026-11-03")).toBe("yesterday");
    expect(fmtDay("2026-11-01", "2026-11-03")).toBe("1 Nov");
    expect(fmtDay("2027-01-09", "2026-11-03")).toBe("9 Jan");
  });

  it("formats durations", () => {
    expect(fmtMinutes(90)).toBe("1 h 30 min");
    expect(fmtMinutes(20)).toBe("20 min");
    expect(fmtSecondsShort(125)).toBe("2 min");
    expect(fmtSecondsShort(45)).toBe("45s");
  });
});
