// The rule both note editors use for a trigger character such as `@` or
// `+`: it counts at the start of a line, or after a space or an opening
// bracket. Not in "a@b.com", "C++" or "x/@y". Where code is, each editor
// decides itself (slash.ts, source_trigger.ts).

// Whether `before`, the line's text up to the cursor, ends with one of
// `chars` typed on its own.
export function bareTrigger(before: string, chars: string): boolean {
  const last = before.at(-1);
  if (!last || !chars.includes(last)) return false;
  const prev = before.at(-2);
  return prev === undefined || /[\s(]/.test(prev);
}

// What to insert for `trigger` picked from a menu after `before`: a space
// first when the trigger would otherwise follow a letter and not count.
export function triggerInsert(before: string | null, trigger: string): string {
  const last = before?.at(-1);
  return last && !/[\s(]/.test(last) ? " " + trigger : trigger;
}
