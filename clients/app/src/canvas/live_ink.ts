// The stroke being drawn, in canvas units: one path whose data grows by the
// segments since the last frame. It skips perfect-freehand and signals, and
// no element is added while the pen moves: an added element made Chromium
// 109 restyle the whole page, as the app's :has() rules hear it. The
// smoothed outline replaces it when the pen lifts.

import type { Sample } from "./ink";

const r = (v: number) => Math.round(v * 100) / 100;

export class LiveInk {
  private pending: Sample[] = [];
  private d = "";
  private frame = 0;

  constructor(private path: SVGPathElement) {}

  // Starts a stroke at `first`, `width` wide; `color` is a CSS colour, var() included.
  begin(first: Sample, o: { color: string; width: number }) {
    this.clear();
    this.path.style.stroke = o.color;
    this.path.setAttribute("stroke-width", String(o.width));
    this.d = `M${r(first.x)},${r(first.y)}`;
    this.add([first]);
  }

  add(samples: readonly Sample[]) {
    this.pending.push(...samples);
    this.frame ||= requestAnimationFrame(() => this.flush());
  }

  // Draws what is pending now rather than at the next frame.
  flush() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.pending.length) return;
    for (const s of this.pending) this.d += `L${r(s.x)},${r(s.y)}`;
    this.pending = [];
    this.path.setAttribute("d", this.d);
  }

  clear() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.pending = [];
    this.d = "";
    this.path.removeAttribute("d");
  }
}
