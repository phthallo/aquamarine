import { formatRule, parseRule, weekdayOf } from "./recurrence";

// Tasks repeat by a word ("daily", "weekdays", "weekly", "monthly",
// "yearly") or by an event rule without COUNT (routes/tasks.rs
// valid_recurrence); events by a rule (recurrence.ts). These map one to the
// other where they mean the same occurrences.

const WORK_WEEK = [0, 1, 2, 3, 4];

// The event rule a task repeat means, or null for none.
export function taskRepeatToRule(repeat: string | null | undefined): string | null {
  const rule = repeat ? parseRule(repeat) : null;
  return rule ? formatRule(rule) : null;
}

// The task repeat an event rule means: one of the words where it matches
// one, else the rule itself. Null when there is none, or for a COUNT, which
// a task can't follow. `start` is the day the event starts on, which a
// weekly rule with no weekdays, or only that one, meets on.
export function ruleToTaskRepeat(text: string | null | undefined, start: string): string | null {
  const rule = parseRule(text);
  if (!rule || rule.count) return null;
  if (rule.interval === 1 && !rule.until) {
    if (rule.freq === "DAILY") return "daily";
    if (rule.freq === "MONTHLY") return "monthly";
    if (rule.freq === "YEARLY") return "yearly";
    if (!rule.days.length || (rule.days.length === 1 && rule.days[0] === weekdayOf(start))) return "weekly";
    if (rule.days.join() === WORK_WEEK.join()) return "weekdays";
  }
  return formatRule(rule);
}
