import { isTodo, plainLine, unsure, type Block } from "./suggestions";

// Lines that read as something to do, with or without a day, and how
// likely each is wanted as a task. Lines with a time are left to the day
// and time underline, which offers an event.

// A line outside a list longer than this is prose, not a to-do.
const MAX_LINE = 80;
// A short item in a list of to-dos ("lab 4001 homework", "groceries").
const MAX_SIBLING_WORDS = 6;

export const TODO_P = { marked: 0.9, written: 0.8, sibling: 0.6 } as const;

export function todoLines(blocks: Block[]): Map<number, number> {
  const out = new Map<number, number>();
  blocks.forEach((b, i) => {
    if (b.done || b.heading != null) return;
    const plain = plainLine(b.text);
    if (!plain) return;
    const written = isTodo(b.text);
    // A ticked-off box is done; an open one in the rich editor reads as a
    // task without the words saying so.
    const marked = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[ \]\s|TODO\b|todo\b)/.test(b.text) || (!!b.task && !written);
    if (!marked && !written) return;
    if (!marked && b.level == null && plain.length > MAX_LINE) return;
    out.set(i, marked ? TODO_P.marked : TODO_P.written);
  });
  // A list where most items are to-dos: its other short items are too.
  for (const list of lists(blocks)) {
    // Ticked-off items count as to-dos.
    const todos = list.filter((i) => out.has(i) || blocks[i].done).length;
    if (list.length < 3 || todos * 2 <= list.length) continue;
    for (const i of list) {
      if (out.has(i) || blocks[i].done) continue;
      const line = plainLine(blocks[i].text);
      const words = line.match(/[\p{L}\p{N}]+/gu) ?? [];
      if (!words.length || words.length > MAX_SIBLING_WORDS || /:\s*$/.test(line) || unsure(line.toLowerCase().replace(/['’]/g, ""))) continue;
      out.set(i, TODO_P.sibling);
    }
  }
  return out;
}

// Appointments and occasions, which are events on their day even without a
// time. Meeting someone on a day is a task due that day.
const OCCASION = /\b(?:appts?|appointments?|dentist|doctors?|dr|gp|vet|physio|therapy|therapist|haircut|class|classes|lecture|seminar|lesson|tutorial|flight|exam|exams|midterm|quiz|party|bday|birthday|wedding|funeral|housewarming|reservation|dinner|concert|gig|conf|conference|offsite|retreat|interview|gym|yoga|rehearsal|standup|stand-up|webinar|visit|visiting|trip|holiday|vacation)\b/i;

// Whether a line with a day is an event or a task due that day.
export function planKind(text: string, time: boolean): "task" | "event" {
  return time || OCCASION.test(text) ? "event" : "task";
}

// Runs of list items at one level, broken by any other line.
function lists(blocks: Block[]): number[][] {
  const out: number[][] = [];
  let run: number[] = [];
  let level: number | null = null;
  blocks.forEach((b, i) => {
    if (b.level != null && b.level === level) { run.push(i); return; }
    if (run.length) out.push(run);
    run = b.level != null ? [i] : [];
    level = b.level ?? null;
  });
  if (run.length) out.push(run);
  return out;
}
