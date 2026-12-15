// The smoothed outline of a stroke as SVG path data. perfect-freehand (2 kB)
// loads on first use, so it stays out of the startup bundle.

import type { Stroke } from "./ink";

type Freehand = typeof import("perfect-freehand");
let loading: Promise<Freehand> | null = null;

export function loadFreehand(): Promise<Freehand> {
  return (loading ??= import("perfect-freehand"));
}

export function strokePath(freehand: Freehand, stroke: Stroke): string {
  const outline = freehand.getStroke(stroke.points, {
    size: stroke.size,
    thinning: stroke.pen ? 0.6 : 0.5,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure: !stroke.pen,
    last: true
  });
  return svgPath(outline);
}

// A closed path through the outline's points, with quadratic curves through
// the midpoints between them.
export function svgPath(outline: number[][]): string {
  const n = outline.length;
  if (n < 2) return "";
  const r = (v: number) => Math.round(v * 100) / 100;
  const mid = (i: number) => {
    const a = outline[i % n], b = outline[(i + 1) % n];
    return `${r((a[0] + b[0]) / 2)},${r((a[1] + b[1]) / 2)}`;
  };
  let d = `M${mid(0)}Q`;
  for (let i = 1; i <= n; i++) d += `${r(outline[i % n][0])},${r(outline[i % n][1])} ${mid(i)} `;
  return `${d.trimEnd()}Z`;
}
