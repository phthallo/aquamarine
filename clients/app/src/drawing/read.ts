import type { DiagramPart, DrawingPart, GraphPart, QuizPart } from "../types";
import { type Formula, readFormula } from "./formula";
import { HUGE } from "./lines";

// The parts this app can draw, checked once more before it does: a later
// version can have stored one with other fields. Any other shows its text.
export type Readable =
  | { kind: "diagram"; part: DiagramPart }
  | { kind: "graph"; part: GraphPart; formulas: (Formula | null)[] }
  | { kind: "quiz"; part: QuizPart };

const text = (v: unknown): v is string => typeof v === "string";
const number = (v: unknown): v is number => typeof v === "number" && Math.abs(v) < HUGE;
const list = (v: unknown, most: number): v is unknown[] => Array.isArray(v) && v.length <= most;
const span = (v: { min?: unknown; max?: unknown }) => number(v?.min) && number(v?.max) && v.min < v.max;

function diagram(part: DiagramPart) {
  const { items, arrows } = part;
  const place = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < items.length;
  if (!list(items, 60) || !items.length || !list(arrows, 60)) return false;
  if (!items.every((i) => text(i?.name) && (i.in === undefined || place(i.in)))) return false;
  // No item is inside itself.
  const ends = items.every((_, n) => {
    let up: number | undefined = n;
    for (let steps = 0; up !== undefined; steps++) { if (steps > items.length) return false; up = items[up]!.in; }
    return true;
  });
  return ends && arrows.every((a) => place(a?.from) && place(a.to) && a.from !== a.to && text(a.label));
}

function graph(part: GraphPart): (Formula | null)[] | null {
  const { x, y, curves, sliders } = part;
  if (![x, y].every((axis) => text(axis?.label) && text(axis.unit)) || !span(x)) return null;
  if (!list(sliders, 3) || !sliders.every((s) => [s?.name, s?.label, s?.unit].every(text) && span(s) && number(s.value) && number(s.step) && s.step > 0)) return null;
  if (!list(curves, 4) || !curves.length || !curves.every((c) => text(c?.name))) return null;
  const names = ["x", ...sliders.map((s) => s.name)];
  const formulas = curves.map((c) => (text(c.formula) ? readFormula(c.formula, names) : null));
  const whole = curves.every((c, n) => formulas[n] || (list(c.points, 400) && c.points.length > 1 && c.points.every((p) => Array.isArray(p) && number(p[0]) && number(p[1]))));
  return whole ? formulas : null;
}

const quiz = (part: QuizPart) => list(part.questions, 20) && part.questions.length > 0 && part.questions.every((q) => text(q?.question) && text(q.why)
  && (q.answers === undefined ? list(q.right, 10) && q.right.length > 0 && q.right.every(text)
    : list(q.answers, 6) && q.answers.every(text) && Number.isInteger(q.right) && text(q.answers[q.right])));

export function readPart(part: DrawingPart): Readable | null {
  if (part.kind === "diagram" && diagram(part as DiagramPart)) return { kind: "diagram", part: part as DiagramPart };
  if (part.kind === "graph") {
    const formulas = graph(part as GraphPart);
    return formulas && { kind: "graph", part: part as GraphPart, formulas };
  }
  if (part.kind === "quiz" && quiz(part as QuizPart)) return { kind: "quiz", part: part as QuizPart };
  return null;
}

// What a screen reader gets of a picture: the lines of the text version
// without the title, the sentence and the sources, which are on the screen
// (`part` in ai/drawing.rs).
export function pictureLines(part: DrawingPart): string[] {
  const lines = String(part.text ?? "").split("\n");
  const after = (part.notes?.length ? 1 : 0) + (part.differs ? 1 : 0) + (part.added || !part.notes?.length ? 1 : 0);
  return lines.slice(part.say ? 2 : 1, lines.length - after);
}
