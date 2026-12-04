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

  // Shorthand people write in notes, read on Tuesday 3 Nov.
  it.each([
    ["call mum tmrw", "tmrw", "2026-11-04", null],
    ["gym tdy", "tdy", "2026-11-03", null],
    ["review fri", "fri", "2026-11-06", null],
    ["dentist thurs 3p", "thurs 3p", "2026-11-05", "15:00"],
    ["standup weds @ 9:30", "weds @ 9:30", "2026-11-04", "09:30"],
    ["brunch on sat", "on sat", "2026-11-07", null],
    ["call fri pm", "fri pm", "2026-11-06", null],
    ["ship it next wk", "next wk", "2026-11-09", null],
    ["send it by eod", "by eod", "2026-11-03", null],
    ["report eow", "eow", "2026-11-06", null],
    ["invoice end of month", "end of month", "2026-11-30", null],
    ["follow up in 2 days", "in 2 days", "2026-11-05", null],
    ["check back in 3 wks", "in 3 wks", "2026-11-24", null],
    ["lunch at noon", "at noon", null, "12:00"],
    ["deploy midnight", "midnight", null, "00:00"],
    ["call 3:30p", "3:30p", null, "15:30"],
    ["sync 15:00", "15:00", null, "15:00"],
    ["drinks @ 5", "@ 5", null, "17:00"],
    ["drinks fri @ 5", "fri @ 5", "2026-11-06", "17:00"],
    ["rent 11/20", "11/20", "2026-11-20", null],
    ["rent 20/11", "20/11", "2026-11-20", null],
    ["trip 3/1/2027", "3/1/2027", null, null]
  ])("%s", (line, text, date, time) => {
    expect(read(line)).toEqual(date || time ? [{ text, date, time }] : []);
  });

  it.each([
    ["workshop 2-4pm", "14:00", "16:00"],
    ["class 9–10:30", "09:00", "10:30"],
    ["lunch 11-1pm", "11:00", "13:00"],
    ["call 11am-12:30pm", "11:00", "12:30"]
  ])("%s is a time range", (line, time, end) => {
    expect(datePhrases(line, TUESDAY)).toEqual([expect.objectContaining({ time, end })]);
  });

  it.each([
    ["mdy", "4/5", "2027-04-05"],
    ["dmy", "4/5", "2027-05-04"],
    ["mdy", "12/24", "2026-12-24"],
    [null, "4/5", undefined]
  ] as const)("with %s, %s is read in that order, next year once passed", (order, text, date) => {
    expect(datePhrases(text, TUESDAY, order).map((p) => p.date)).toEqual(date ? [date] : []);
  });

  it("leaves words, fractions and number ranges alone", () => {
    expect(read("the sun was out, wed in may, mon ami, pages 2-4, 1/2 cup, flat 3a, a tom and jerry")).toEqual([]);
  });

  it("finds nothing in impossible dates and times or inside words", () => {
    expect(read("Pay 2026-02-30, late at 24:30, 13pm, Fridays-ish sundaymorning")).toEqual([]);
  });

  it.each(["Review tomorrow's plan", "Review tomorrow’s plan", "Fix today's build", "Prep Friday's standup", "Read next week's agenda", "Ask about tmrw's list"])("reads no day in a possessive: %s", (line) => {
    expect(read(line)).toEqual([]);
  });

  it.each([
    ["Call mum tomorrow.", "tomorrow"],
    ["Call mum (tomorrow)", "tomorrow"],
    ["'call mum tomorrow'", "tomorrow"],
    ["tomorrow, call mum", "tomorrow"]
  ])("still reads a day before punctuation: %s", (line, text) => {
    expect(read(line)).toEqual([{ text, date: "2026-11-04", time: null }]);
  });

  it("keeps a day and a time apart when other words sit between them", () => {
    expect(read("Friday we meet, 3pm")).toEqual([
      { text: "Friday", date: "2026-11-06", time: null },
      { text: "3pm", date: null, time: "15:00" }
    ]);
  });
});
