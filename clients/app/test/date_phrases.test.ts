import { describe, it, expect } from "vitest";
import { datePhrases } from "../src/date_phrases";

// The rules are tested where they live, in
// crates/aquamarine-core/src/dates/phrases.rs. These check what crosses
// from the WebAssembly build into JavaScript.
const TUESDAY = "2026-11-03";

describe("date phrases", () => {
  it.each(["call mum tomorrow at 5pm", "café ☕ call mum tomorrow at 5pm", "😀 Zoë’s 🎉 call mum tomorrow at 5pm"])("gives offsets as JavaScript counts them: %s", (line) => {
    const phrases = datePhrases(line, TUESDAY);
    expect(phrases).toEqual([{ from: line.indexOf("tomorrow"), to: line.length, date: "2026-11-04", time: "17:00", day: "relative" }]);
  });

  it("gives a range's end", () => {
    expect(datePhrases("workshop fri 2-4pm", TUESDAY)).toEqual([{ from: 9, to: 18, date: "2026-11-06", time: "14:00", end: "16:00", day: "weekday" }]);
  });

  it.each([
    ["mdy", "2027-04-05"],
    ["dmy", "2027-05-04"]
  ] as const)("reads 4/5 in the user's order, %s", (order, date) => {
    expect(datePhrases("rent 4/5", TUESDAY, order).map((p) => p.date)).toEqual([date]);
    expect(datePhrases("rent 4/5", TUESDAY)).toEqual([]);
  });
});
