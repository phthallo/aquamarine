import type { ComparisonPart, DiagramPart, DrawingPart, EntriesPart, GraphPart, QuizPart, SimulationPart } from "../types";
import { type Formula, readFormula } from "./formula";
import { HUGE } from "./lines";

// The parts this app can draw, checked once more before it does: a later
// version can have stored one with other fields. Any other shows its text.
export type Readable =
  | { kind: "diagram"; part: DiagramPart }
  | { kind: "graph"; part: GraphPart; formulas: (Formula | null)[] }
  | { kind: "quiz"; part: QuizPart }
  | { kind: "timeline"; part: EntriesPart }
  | { kind: "steps"; part: EntriesPart }
  | { kind: "comparison"; part: ComparisonPart }
  | { kind: "simulation"; part: SimulationPart };

// The longest that the server stores is 240 characters and "…".
const text = (v: unknown): v is string => typeof v === "string" && v.length <= 500;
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

const moves = (sliders: unknown): sliders is GraphPart["sliders"] => list(sliders, 3)
  && (sliders as GraphPart["sliders"]).every((s) => [s?.name, s?.label, s?.unit].every(text) && span(s) && number(s.value) && number(s.step) && s.step > 0);

function graph(part: GraphPart): (Formula | null)[] | null {
  const { x, y, curves, sliders } = part;
  if (![x, y].every((axis) => text(axis?.label) && text(axis.unit)) || !span(x)) return null;
  if (!moves(sliders)) return null;
  if (!list(curves, 4) || !curves.length || !curves.every((c) => text(c?.name))) return null;
  const names = ["x", ...sliders.map((s) => s.name)];
  const formulas = curves.map((c) => (text(c.formula) ? readFormula(c.formula, names) : null));
  const whole = curves.every((c, n) => formulas[n] || (list(c.points, 400) && c.points.length > 1 && c.points.every((p) => Array.isArray(p) && number(p[0]) && number(p[1]))));
  return whole ? formulas : null;
}

const quiz = (part: QuizPart) => list(part.questions, 20) && part.questions.length > 0 && part.questions.every((q) => text(q?.question) && text(q.why)
  && (q.answers === undefined ? list(q.right, 10) && q.right.length > 0 && q.right.every(text)
    : list(q.answers, 6) && q.answers.every(text) && Number.isInteger(q.right) && text(q.answers[q.right])));

const entries = ({ entries }: EntriesPart, dated: boolean) => list(entries, 60) && entries.length > 0
  && entries.every((e) => text(e?.text) && (dated ? text(e.label) : e.label === undefined));

const comparison = ({ columns, rows }: ComparisonPart) => list(columns, 12) && columns.length > 0 && columns.every(text)
  && list(rows, 60) && rows.length > 0 && rows.every((row) => list(row, 13) && row.length === columns.length + 1 && row.every(text));

// The limits of the server (ai/drawing.rs), as a note can hold one that it
// never saw.
function simulation({ x, y, sliders, switches, readings, code }: SimulationPart) {
  if (!span(x) || !span(y) || !moves(sliders) || !list(switches, 2) || !list(readings, 3)) return false;
  const high = (y.max - y.min) / (x.max - x.min);
  const names = [...sliders, ...switches].map((s) => s?.name);
  return high >= 0.25 && high <= 2 && switches.every((s) => text(s?.label) && typeof s.on === "boolean")
    && names.every((name, n) => /^[a-z]\w{0,15}$/i.test(name) && names.indexOf(name) === n)
    && readings.every((r) => text(r?.label) && text(r.unit)) && typeof code === "string" && code.length <= 12_000;
}

export function readPart(part: DrawingPart): Readable | null {
  if (![part.title, part.say ?? "", part.added ?? "", part.differs ?? ""].every(text)) return null;
  if (part.kind === "diagram" && diagram(part as DiagramPart)) return { kind: "diagram", part: part as DiagramPart };
  if (part.kind === "graph") {
    const formulas = graph(part as GraphPart);
    return formulas && { kind: "graph", part: part as GraphPart, formulas };
  }
  if (part.kind === "quiz" && quiz(part as QuizPart)) return { kind: "quiz", part: part as QuizPart };
  if ((part.kind === "timeline" || part.kind === "steps") && entries(part as EntriesPart, part.kind === "timeline")) return { kind: part.kind, part: part as EntriesPart };
  if (part.kind === "comparison" && comparison(part as ComparisonPart)) return { kind: "comparison", part: part as ComparisonPart };
  if (part.kind === "simulation" && simulation(part as SimulationPart)) return { kind: "simulation", part: part as SimulationPart };
  return null;
}

export const COLOURS = ["blue", "amber", "violet", "green", "ink", "grey"] as const;
type Colour = (typeof COLOURS)[number];
// One picture of a simulation, in a box of 1,000 by 1,000. `grips`: the middle
// of each shape that can be dragged, in the simulation's own units.
export interface SimulationPicture {
  paths: { d: string; colour: Colour; fill: boolean; width: number }[];
  texts: { x: number; y: number; text: string; grey: boolean }[];
  grips: { name: string; x: number; y: number; left: number; top: number }[];
  readings: (number | null)[];
}
const MOST = { answer: 64_000, shapes: 200, points: 2_000, texts: 20, text: 60, width: 8 };
// Control characters, and those that can't be seen or turn the text around.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\uffa0\ufe00-\ufe0e\u{e0100}-\u{e01ef}]/gu;
const seen = (v: unknown, most: number): string => {
  if (typeof v !== "string" || v.length > most) throw new TypeError("text");
  return v.replace(UNSEEN, "");
};

// What the code of a simulation answered, read as a stranger's: throws at
// anything that isn't a picture within the limits. Fields that it doesn't know
// are never looked at.
export function readPicture(answer: unknown, { x: across, y: up, readings }: Pick<SimulationPart, "x" | "y" | "readings">): SimulationPicture {
  if (typeof answer !== "string" || answer.length > MOST.answer) throw new TypeError("answer");
  const own = (of: unknown, key: string): unknown => (typeof of === "object" && of !== null && Object.hasOwn(of, key) ? (of as Record<string, unknown>)[key] : undefined);
  const given = JSON.parse(answer) as unknown;
  const shapes = own(given, "shapes"), reads = own(given, "readings") ?? [];
  if (!list(shapes, MOST.shapes) || !list(reads, readings.length)) throw new TypeError("picture");
  const picture: SimulationPicture = { paths: [], texts: [], grips: [], readings: readings.map((_, n) => {
    const value = reads[n] ?? null;
    if (value !== null && !number(value)) throw new TypeError("reading");
    return value;
  }) };
  // Far outside the frame it makes no difference where.
  const at = (value: number, { min, max }: { min: number; max: number }) => Math.min(20, Math.max(-20, (value - min) / (max - min)));
  const left = (x: number) => Math.round(at(x, across) * 1e4) / 10, top = (y: number) => Math.round((1 - at(y, up)) * 1e4) / 10;
  let points = 0;
  for (const shape of shapes) {
    const need = (value: unknown) => { if (!number(value)) throw new TypeError("number"); return value; };
    const of = (key: string) => need(own(shape, key));
    const size = (key: string) => { const value = of(key); if (value < 0) throw new TypeError(key); return value; };
    const flag = (key: string, other: boolean) => { const value = own(shape, key) ?? other; if (typeof value !== "boolean") throw new TypeError(key); return value; };
    const type = own(shape, "type"), colour = own(shape, "color") ?? "ink", width = own(shape, "width") ?? 2, drag = own(shape, "drag");
    if (!COLOURS.includes(colour as Colour) || !number(width) || width <= 0 || width > MOST.width) throw new TypeError("look");
    let d = "", corners: [number, number][];
    if (type === "circle") {
      const x = of("x"), y = of("y"), r = size("r");
      const wide = left(across.min + r) , high = 1000 - top(up.min + r);
      d = `M${left(x) - wide} ${top(y)}a${wide} ${high} 0 1 0 ${2 * wide} 0a${wide} ${high} 0 1 0 ${-2 * wide} 0z`;
      corners = [[x, y]];
    } else if (type === "rect") {
      const x = of("x"), y = of("y"), w = size("w"), h = size("h");
      d = `M${left(x)} ${top(y)}H${left(x + w)}V${top(y + h)}H${left(x)}z`;
      corners = [[x, y], [x + w, y + h]];
    } else if (type === "line" || type === "path") {
      const ends = type === "line" ? [[of("x1"), of("y1")], [of("x2"), of("y2")]] : own(shape, "points");
      if (!list(ends, MOST.points - points) || ends.length < 2) throw new TypeError("points");
      corners = ends.map((p) => { if (!Array.isArray(p) || p.length !== 2) throw new TypeError("point"); return [need(p[0]), need(p[1])]; });
      points += corners.length;
      d = `M${corners.map(([x, y]) => `${left(x)} ${top(y)}`).join("L")}${type === "path" && flag("closed", false) ? "z" : ""}`;
    } else if (type === "text") {
      const x = of("x"), y = of("y");
      if (picture.texts.length >= MOST.texts) throw new TypeError("texts");
      picture.texts.push({ x: left(x) / 10, y: top(y) / 10, text: seen(own(shape, "text"), MOST.text), grey: colour === "grey" });
      corners = [[x, y]];
    } else throw new TypeError("shape");
    if (d) picture.paths.push({ d, colour: colour as Colour, width, fill: type !== "line" && flag("fill", type !== "path") });
    if (drag === undefined || drag === null || drag === false) continue;
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
    picture.grips.push({ name: seen(drag, MOST.text), x, y, left: left(x) / 10, top: top(y) / 10 });
  }
  return picture;
}

// What a screen reader gets of a picture: the lines of the text version
// without the title, the sentence and the sources, which are on the screen
// (`part` in ai/drawing.rs).
export function pictureLines(part: DrawingPart): string[] {
  const lines = String(part.text ?? "").split("\n");
  const after = (part.notes?.length ? 1 : 0) + (part.differs ? 1 : 0) + (part.added || !part.notes?.length ? 1 : 0);
  return lines.slice(part.say ? 2 : 1, lines.length - after).filter((line) => part.kind !== "simulation" || !/^code:/.test(line));
}
