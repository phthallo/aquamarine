// The task editor's priority and repeat choices, as [value, label].
export const PRIORITIES = [["0", "No priority"], ["1", "Low priority"], ["2", "Medium priority"], ["3", "High priority"]];
export const REPEATS = [["", "Does not repeat"], ["daily", "Every day"], ["weekdays", "Every weekday"], ["weekly", "Every week"], ["monthly", "Every month"], ["yearly", "Every year"]];

// The preset lengths in minutes.
export const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

// The preset lengths, plus the task's own when it is none of them.
export function durationChoices(current: number): number[] {
  return current > 0 && !DURATIONS.includes(current) ? [...DURATIONS, current].sort((a, b) => a - b) : DURATIONS;
}

// The preset length nearest `minutes`; past the last preset, the nearest
// half hour.
export function nearestDuration(minutes: number): number {
  const last = DURATIONS[DURATIONS.length - 1]!;
  if (minutes > last) return Math.round(minutes / 30) * 30;
  return DURATIONS.reduce((best, m) => (Math.abs(m - minutes) < Math.abs(best - minutes) ? m : best));
}
