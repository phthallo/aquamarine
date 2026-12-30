// What a dismissed suggestion was about, and whether another one is about
// the same thing, so a dismissal outlives edits to its sentence.
import type { Store } from "./store";
import { sentenceBounds } from "./suggest_card";
import { dismissedElsewhere, noteDecisions, removeDecisions } from "./suggest_decisions";
import type { SuggestionDecision, SuggestionSubject } from "./types";
import { correction_refused, names_differ } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded } from "./wasm";

// A suggestion as the note shows it: its dismissal key, its kind, the words
// it covers and what it proposes.
// `fields` and `of`: the values a change would set, as its refusal has them.
export interface Proposed { key: string; kind: string; text: string; about: SuggestionSubject; fields?: Record<string, unknown>; of?: string }

// Whether two texts are about different people or numbers, such as "call tim
// about the lease" and "call sam about the lease"
// (aquamarine_core::corrections).
export const namesDiffer = (a: string, b: string) => wasmLoaded() && names_differ(a, b);

// The rows as the matcher reads them, for as long as the list is the same.
const texts = new WeakMap<SuggestionDecision[], string>();
function textOf(rows: SuggestionDecision[]) {
  let text = texts.get(rows);
  if (text === undefined) texts.set(rows, text = JSON.stringify(rows.filter((d) => d.decision === "dismissed" && d.data).map(({ kind, data }) => ({ kind, data }))));
  return text;
}

// The layer asks about every suggestion on each keystroke, and few of them
// change between two.
const answers = new Map<string, boolean>();
let answered = "";
function refused(note: string, elsewhere: string, p: string) {
  if (answered !== note + elsewhere || answers.size >= 2000) { answers.clear(); answered = note + elsewhere; }
  let out = answers.get(p);
  if (out === undefined) answers.set(p, out = correction_refused(note, elsewhere, p, "[]"));
  return out;
}

// Whether a change was refused, once the matcher has loaded.
export const isRefused = (note: SuggestionDecision[], elsewhere: SuggestionDecision[], p: Proposed) => correction_refused(textOf(note), textOf(elsewhere), JSON.stringify(p), "[]");

// Whether `p` was dismissed in this note or, as `elsewhere` has it, for the
// whole workspace. `others`: the note's text without the suggestion's own
// sentence, which only ever makes it a plan of its own. Until the matcher has
// loaded, nothing is offered beside a dismissal.
export function isDismissed(note: SuggestionDecision[], elsewhere: SuggestionDecision[], p: Proposed, others: () => string[]): boolean {
  const [rows, wide] = [textOf(note), textOf(elsewhere)];
  if (rows === "[]" && wide === "[]") return false;
  if (!wasmLoaded()) return true;
  const { key, kind, text, about } = p;
  const proposed = JSON.stringify({ key, kind, text, about });
  if (!refused(rows, wide, proposed)) return false;
  const beside = others();
  return beside.length === 0 || correction_refused(rows, wide, proposed, JSON.stringify(beside));
}

// The dismissals that also hide what `row` dismissed.
function hiding(note: SuggestionDecision[], elsewhere: SuggestionDecision[], row: SuggestionDecision): SuggestionDecision[] {
  // Until the matcher has loaded, every row would seem to hide it.
  if (!row.data || !wasmLoaded()) return [];
  const p: Proposed = { key: row.data.key, kind: row.kind, text: row.data.text, about: row.data.about ?? { names: [row.data.text] } };
  return [...note.filter((d) => isDismissed([d], [], p, () => [])), ...elsewhere.filter((d) => isDismissed([], [d], p, () => []))];
}

// Takes a dismissal back, with every other one that would still hide the
// same suggestion in the note; it shows again. Here and not in
// suggest_decisions.ts, which loads at startup and needs no matching.
export function forgetDecision(store: Store, pageId: string, row: SuggestionDecision) {
  removeDecisions(store, pageId, [row, ...hiding(noteDecisions(store, pageId)(), dismissedElsewhere(store)(), row)]);
}

// The subject of a task or event with these fields, read from [from, to)
// of `text`.
export function planSubject(fields: Record<string, string>, text: string, from: number, to: number): SuggestionSubject {
  const [day = "", time = ""] = (fields.starts_at || fields.scheduled_at || fields.due_on || "").split("T");
  return { title: fields.title ?? "", day: day || null, time: time.slice(0, 5) || null, said: text.slice(...sentenceBounds(text, from, to)).trim().slice(0, 500) };
}
