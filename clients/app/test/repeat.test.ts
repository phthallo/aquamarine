import { describe, it, expect } from "vitest";
import { repeatLabel, ruleToTaskRepeat, taskRepeatToRule } from "../src/repeat";

// 2026-12-09 is a Wednesday.
const WEDNESDAY = "2026-12-09";

describe("task and event repeats", () => {
  it.each([
    ["daily", "FREQ=DAILY"],
    ["weekdays", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
    ["weekly", "FREQ=WEEKLY"],
    ["monthly", "FREQ=MONTHLY"],
    ["yearly", "FREQ=YEARLY"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH"],
    ["", null],
    [null, null]
  ])("a task repeating %j is an event rule %j", (repeat, rule) => {
    expect(taskRepeatToRule(repeat)).toBe(rule);
  });

  it.each([
    ["FREQ=DAILY", "daily"],
    ["daily", "daily"],
    ["FREQ=MONTHLY", "monthly"],
    ["FREQ=WEEKLY", "weekly"],
    // The event sheet names the start's weekday on a plain weekly event.
    ["FREQ=WEEKLY;BYDAY=WE", "weekly"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "weekdays"],
    ["weekdays", "weekdays"],
    ["FREQ=WEEKLY;BYDAY=TH", "FREQ=WEEKLY;BYDAY=TH"],
    ["FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=WEEKLY;BYDAY=MO,WE"],
    ["FREQ=YEARLY", "yearly"],
    ["FREQ=WEEKLY;INTERVAL=2", "FREQ=WEEKLY;INTERVAL=2"],
    ["FREQ=DAILY;COUNT=5", null],
    ["FREQ=MONTHLY;UNTIL=20270101", "FREQ=MONTHLY;UNTIL=20270101"],
    ["FREQ=MONTHLY;BYMONTHDAY=15", null],
    [null, null]
  ])("an event rule %j is a task repeat %j", (rule, repeat) => {
    expect(ruleToTaskRepeat(rule, WEDNESDAY)).toBe(repeat);
  });

  it.each([
    ["weekly", "Every week"],
    ["FREQ=WEEKLY;BYDAY=MO,WE", "Weekly on Mon, Wed"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261218", "Every weekday until Fri 18 Dec"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR", "Every 2 weeks on Mon, Tue, Wed, Thu, Fri"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=TH;UNTIL=20261218", "Every 2 weeks on Thu until Fri 18 Dec"]
  ])("a task repeating %j is shown as %j", (repeat, words) => {
    expect(repeatLabel(repeat, WEDNESDAY)).toBe(words);
  });
});
