import { noteStructure, sourceBlocks, SuggestionTracker, TASK_AT, taskAt, Vocabulary, type Known, type SuggestionRef } from "../src/suggestions";
import { contextAt, noteContext } from "../src/note_context";
import { todoLines } from "../src/todo_lines";
import { decide } from "../src/suggest_policy";
import { sentenceBounds, sentenceTitle } from "../src/suggest_card";

export interface Offer {
  // The line or, for a day in a longer paragraph, the sentence it is in.
  line: string;
  kind: "task" | "event";
  decision: "show" | "auto";
  title: string;
  // YYYY-MM-DD or YYYY-MM-DDTHH:MM; null for a task with no day.
  when: string | null;
}

export interface DevicePlan {
  kind: string | null;
  offers: Offer[];
  // Names of entries matched in each line, by line.
  entries: { line: string; names: string[] }[];
}

type DateRef = Extract<SuggestionRef, { kind: "date" }>;

// What the device offers for a whole note written line by line, with tasks
// on Auto and events on Suggest, the way note_suggestions.tsx layers it: a
// day in a line and a task for a line that reads as a to-do, both
// weighed by the note's context.
export function devicePlan(known: Known, today: string, title: string, body: string): DevicePlan {
  const blocks = sourceBlocks(body);
  const places = noteStructure(blocks);
  // A daily note's own day; a time alone is on it, or today.
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(title) ? title : null;
  const { visible } = new SuggestionTracker(() => new Vocabulary(known), { today: () => today, anchor: () => anchor }).update({ blocks, caret: null, changed: false });
  const context = noteContext({ title, body, people: known.records.filter((r) => r.person).map((r) => r.name), today });
  const todos = todoLines(blocks);
  const offers: Offer[] = [];
  const entries: DevicePlan["entries"] = [];
  blocks.forEach((b, i) => {
    const inside = visible.filter((v) => v.from >= b.from && v.to <= b.from + b.text.length);
    const names = inside.flatMap((v) => v.refs.flatMap((r) => (r.kind === "record" ? [r.name] : r.kind === "note" ? [r.title] : [])));
    if (names.length) entries.push({ line: b.text, names });
    const days = inside.filter((v) => v.kind === "date");
    const at = (ref: DateRef | undefined) => {
      const date = ref?.date ?? (ref?.time ? anchor ?? today : null);
      return date ? (ref!.time ? `${date}T${ref!.time}` : date) : null;
    };
    const ctx = contextAt(context, b.text);
    const todo = todos.get(i);
    if (todo != null && !days.length) {
      const decision = decide({ kind: "task", p: todo, autonomy: "auto", moment: "settle", context: ctx });
      const start = b.text.match(/^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|>\s*)?/)![0].length;
      const title = sentenceTitle(b.text, start, start);
      if (decision !== "hide" && title) offers.push({ line: b.text, kind: "task", decision, title, when: null });
      return;
    }
    for (const day of days) {
      const ref = day.refs[0] as DateRef;
      const t = taskAt(blocks, places[i], b, day.from, day.to, !!ref.time, days.map((d) => ({ from: d.from - b.from, to: d.to - b.from })));
      const kind = t >= TASK_AT ? "task" : "event";
      const p = kind === "task" ? Math.min(t, day.confidence + 0.15) : day.confidence;
      const decision = decide({ kind, p, autonomy: kind === "task" ? "auto" : "suggest", moment: "settle", context: ref.date && ref.date < today ? 0 : ctx });
      if (decision === "hide") continue;
      const [start, end] = sentenceBounds(b.text, day.from - b.from, day.to - b.from);
      // Auto makes a task from a day only on a to-do line and with a date.
      offers.push({ line: b.text.slice(start, end), kind, decision: decision === "auto" && todo != null && ref.date ? "auto" : "show", title: sentenceTitle(b.text, day.from - b.from, day.to - b.from), when: at(ref) });
    }
  });
  return { kind: context.kind, offers, entries };
}
