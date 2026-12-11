import { formatRule, parseRule, weekdayOf } from "./recurrence";

// Tasks repeat by one of four words (routes/tasks.rs RECURRENCES); events
// by a rule (recurrence.ts). These map one to the other where they mean the
// same occurrences.

export type TaskRepeat = "daily" | "weekdays" | "weekly" | "monthly";

const WORK_WEEK = [0, 1, 2, 3, 4];

// The event rule a task repeat means, or null for none.
export function taskRepeatToRule(repeat: string | null | undefined): string | null {
  const rule = repeat ? parseRule(repeat) : null;
  return rule && rule.freq !== "YEARLY" ? formatRule(rule) : null;
}

// The task repeat an event rule means, or null when it has none or one a
// task can't follow: yearly, every few days or weeks, other weekdays, or an
// end. `start` is the day the event starts on, which a weekly rule with no
// weekdays, or only that one, meets on.
export function ruleToTaskRepeat(text: string | null | undefined, start: string): TaskRepeat | null {
  const rule = parseRule(text);
  if (!rule || rule.interval !== 1 || rule.until || rule.count) return null;
  if (rule.freq === "DAILY") return "daily";
  if (rule.freq === "MONTHLY") return "monthly";
  if (rule.freq !== "WEEKLY") return null;
  if (!rule.days.length || (rule.days.length === 1 && rule.days[0] === weekdayOf(start))) return "weekly";
  return rule.days.join() === WORK_WEEK.join() ? "weekdays" : null;
}
