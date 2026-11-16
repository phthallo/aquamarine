import { describe, it, expect } from "vitest";
import { datePhrases } from "../src/date_phrases";

// Tuesday, the day the server's capture parser tests run on
// (crates/aquamarine-server/src/routes/captures.rs), so both read a phrase
// the same way.
const TUESDAY = "2026-11-03";
const read = (text: string) => datePhrases(text, TUESDAY).map(({ from, to, date, time }) => ({ text: text.slice(from, to), date, time }));

describe("date phrases", () => {
  it.each([
    ["Write the notes tomorrow", "tomorrow", "2026-11-04", null],
    ["Gym on friday", "on friday", "2026-11-06", null],
    ["Gym on tuesday", "on tuesday", "2026-11-10", null],
    ["Call mum tomorrow at 5pm", "tomorrow at 5pm", "2026-11-04", "17:00"],
    ["Standup at 9:30", "at 9:30", null, "09:30"],
    ["Lunch 12am", "12am", null, "00:00"],
    ["Pay 2026-12-01", "2026-12-01", "2026-12-01", null],
    ["Rent due 1st", "due 1st", "2026-12-01", null],
    ["Rent by 31", "by 31", "2026-11-28", null],
    ["Plan next week", "next week", "2026-11-09", null],
    ["Review next Tuesday", "next Tuesday", "2026-11-10", null],
    ["Dinner Friday 3pm", "Friday 3pm", "2026-11-06", "15:00"],
    ["Dinner 3:30 pm on Friday", "3:30 pm on Friday", "2026-11-06", "15:30"]
  ])("%s", (line, text, date, time) => {
    expect(read(line)).toEqual([{ text, date, time }]);
  });

  it("finds nothing in impossible dates and times or inside words", () => {
    expect(read("Pay 2026-02-30, late at 24:30, 13pm, Fridays-ish sundaymorning")).toEqual([]);
  });

  it("keeps a day and a time apart when other words sit between them", () => {
    expect(read("Friday we meet, 3pm")).toEqual([
      { text: "Friday", date: "2026-11-06", time: null },
      { text: "3pm", date: null, time: "15:00" }
    ]);
  });
});
