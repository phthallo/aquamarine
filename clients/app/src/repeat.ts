import { fmtDay } from "./format";
import { formatRule, parseRule, weekdayOf, type Freq, type Rule } from "./recurrence";
import { REPEATS } from "./task_choices";
import { wasmLoaded } from "./wasm";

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

export const FREQS: [Freq, string, string][] = [["DAILY", "Daily", "day"], ["WEEKLY", "Weekly", "week"], ["MONTHLY", "Monthly", "month"], ["YEARLY", "Yearly", "year"]];
export const DAYS = [["M", "Monday"], ["T", "Tuesday"], ["W", "Wednesday"], ["T", "Thursday"], ["F", "Friday"], ["S", "Saturday"], ["S", "Sunday"]];

// A rule in the repeat field's words, for the middle of a phrase: "every 2
// weeks on Mon, Wed until 18 Dec".
export function repeatText(rule: Rule, today: string) {
  const [, name, unit] = FREQS.find(([f]) => f === rule.freq)!;
  const weekdays = rule.interval === 1 && rule.days.join() === WORK_WEEK.join();
  const often = weekdays ? "every weekday" : rule.interval > 1 ? `every ${rule.interval} ${unit}s` : name.toLowerCase();
  const on = rule.freq === "WEEKLY" && rule.days.length && !weekdays ? ` on ${rule.days.map((d) => DAYS[d][1].slice(0, 3)).join(", ")}` : "";
  const ends = rule.until ? ` until ${fmtDay(rule.until, today)}` : rule.count ? `, ${rule.count} ${rule.count === 1 ? "time" : "times"}` : "";
  return often + on + ends;
}

// A task's repeat: the editor's name for a preset, else its rule in words.
export function repeatLabel(repeat: string, today: string) {
  const preset = REPEATS.find(([value]) => value === repeat)?.[1];
  const rule = preset || !wasmLoaded() ? null : parseRule(repeat);
  if (!rule) return preset ?? "Repeats";
  const text = repeatText(rule, today);
  return text[0].toUpperCase() + text.slice(1);
}
