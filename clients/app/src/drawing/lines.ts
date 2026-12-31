import type { GraphPart } from "../types";
import type { Formula, Vars } from "./formula";

// Points for each curve that is given by a formula.
const SAMPLES = 160;
// Beyond this many times the height of the graph a line is only going up.
const FAR = 5;
// Past this the ends of an axis are too far apart for a double.
export const HUGE = 1e300;

// The part of the graph's height from which a step in a line is a jump.
const JUMP = 20;

type At = (x: number) => number;

// A curve of points between two of them on the straight line, and with no
// value outside them.
function along(points: [number, number][]): At {
  return (x) => {
    const next = points.findIndex(([px]) => px >= x);
    if (next < 0) return NaN;
    const [bx, by] = points[next]!;
    if (bx === x) return by;
    if (!next) return NaN;
    const [ax, ay] = points[next - 1]!;
    return ay + ((by - ay) * (x - ax)) / (bx - ax);
  };
}

export function curvesAt(part: GraphPart, formulas: (Formula | null)[], vars: Vars): At[] {
  return part.curves.map((c, n) => {
    const formula = formulas[n];
    return formula ? (x) => formula({ ...vars, x }) : along(c.points!);
  });
}

// Room on both sides of one value, which 1 isn't beside a very large one.
const around = (value: number): [number, number] => { const by = Math.max(1, Math.abs(value) / 1000); return [value - by, value + by]; };

const tidy = (span: number) => {
  const ten = 10 ** Math.floor(Math.log10(span));
  return ten * ([1, 2, 5, 10].find((n) => n * ten >= span) ?? 10);
};

// The ends of the y axis and its ticks. They hold for every place of the
// sliders, so a curve moves and not the axis. Without ends from the model,
// they follow the values, but not a few that shoot up beside a gap.
export function heightOf(part: GraphPart, formulas: (Formula | null)[]): { min: number; max: number; ticks: number[] } {
  const { x, y, sliders } = part;
  let places: Vars[] = [{}];
  for (const s of sliders) if (s.name !== "x") places = places.flatMap((v) => [s.min, s.value, s.max].map((value) => ({ ...v, [s.name]: value })));
  const values = places.flatMap((vars) => curvesAt(part, formulas, vars).flatMap((at, n) => (formulas[n]
    ? Array.from({ length: 61 }, (_, i) => at(x.min + ((x.max - x.min) * i) / 60))
    : part.curves[n]!.points!.map((p) => p[1])))).filter((value) => Math.abs(value) < HUGE).sort((a, b) => a - b);
  let min = values[0] ?? 0, max = values.at(-1) ?? 1;
  if (typeof y.min === "number" && typeof y.max === "number" && y.min < y.max && y.min <= max && y.max >= min) [min, max] = [y.min, y.max];
  else {
    const low = values[Math.floor(values.length * 0.05)] ?? min, high = values[Math.ceil(values.length * 0.95) - 1] ?? max;
    if (max - min > 4 * (high - low) && high > low) [min, max] = [Math.max(min, low - (high - low)), Math.min(max, high + (high - low))];
    if (min === max) [min, max] = around(min);
  }
  const step = tidy((max - min) / 4);
  min = step * Math.floor(min / step + 1e-9);
  max = step * Math.ceil(max / step - 1e-9);
  // Past this a double can't tell one tick from the next.
  if (!(max > min) || !Number.isFinite(max - min)) { const [low, high] = around(min); return { min: low, max: high, ticks: [min] }; }
  return { min, max, ticks: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step) };
}

// Whether a formula jumps between two places: halved again and again, the
// step between them stays.
function jumps(at: At, from: number, to: number, least: number) {
  let a = at(from), b = at(to);
  for (let i = 0; i < 24 && Math.abs(b - a) > least; i++) {
    const half = (from + to) / 2, value = at(half);
    if (!Number.isFinite(value)) return true;
    if (Math.abs(value - a) > Math.abs(b - value)) { to = half; b = value; } else { from = half; a = value; }
  }
  return Math.abs(b - a) > least;
}

// A curve as a path in a box of 100 by 100. A value that isn't finite leaves a
// gap, and so does a jump.
export function pathOf(at: At, part: GraphPart, n: number, height: { min: number; max: number }): string {
  const { min, max } = part.x;
  const points = part.curves[n]!.points;
  const xs = points ? points.map((p) => p[0]) : Array.from({ length: SAMPLES + 1 }, (_, i) => min + ((max - min) * i) / SAMPLES);
  let path = "", drawing = false, before = 0;
  xs.forEach((x, i) => {
    const value = points ? points[i]![1] : at(x);
    if (!Number.isFinite(value)) { drawing = false; return; }
    const up = Math.min(FAR, Math.max(-FAR, (value - height.min) / (height.max - height.min)));
    const whole = drawing && (points || Math.abs(up - before) < 1 / JUMP || !jumps(at, xs[i - 1]!, x, (height.max - height.min) / JUMP));
    path += `${whole ? "L" : "M"}${(((x - min) / (max - min)) * 100).toFixed(2)} ${(100 - up * 100).toFixed(2)}`;
    drawing = true;
    before = up;
  });
  return path;
}

export function sayNumber(value: number): string {
  if (!Number.isFinite(value)) return "–";
  const size = Math.abs(value);
  const text = size && (size >= 1e6 || size < 1e-3) ? value.toExponential(2).replace(/\.?0+e/, "e").replace("e+", "e") : String(Number(value.toPrecision(size >= 1000 ? 6 : 3)));
  return text.replaceAll("-", "−");
}
