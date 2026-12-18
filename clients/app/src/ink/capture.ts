// The pointer side of an inked surface: capture listeners on its root take a
// pen, or a mouse with the pen or eraser tool, before the surface sees it
// (./pen_input.ts decides), capture the pointer, and hand the samples to the
// surface. Every pen press goes in the press log (../canvas/pen_log.ts). A
// stroke whose pointerup never comes ends at the next press of that pointer
// type, and a pen's pointercancel keeps its stroke: a Supernote's firmware
// has drawn it already. A mouse's is dropped.

import { logEnd, logPress, type PenEnd, type PenPress } from "../canvas/pen_log";
import { PenInput, type Down, type Ended, type Tool } from "./pen_input";
import type { Sample } from "./stroke";

export interface CaptureHost {
  root: HTMLElement;
  tool(): Tool;
  // A sample's point from client pixels; `box` is the root's corner, read
  // once per press, or null between presses.
  toPoint(clientX: number, clientY: number, box: { left: number; top: number } | null): { x: number; y: number };
  // Every press, first. Returns whether a Supernote's firmware ink was off
  // for it, for the press log, or null where there is none.
  press(e: PointerEvent): boolean | null;
  // Why the press is not the ink's (toolbar, read-only), or null.
  refuse(e: PointerEvent): PenEnd | null;
  // The press is on something the select tool leaves to the surface, and
  // whether the surface pans.
  where(e: PointerEvent): { onCard?: boolean; panning?: boolean };
  setDrawing(on: boolean): void;
  start(what: Exclude<Down, "pass">, samples: readonly Sample[], e: PointerEvent): void;
  samples(added: Sample[]): void;
  // The stroke or eraser press ended and its pointer is released. Returns
  // what the press log says of it.
  end(done: Ended, end: PenEnd): PenEnd;
  // A mouse's stroke was cancelled.
  dropped(): void;
}

export class InkCapture {
  private readonly input: PenInput;
  // The last press drew or erased.
  took = false;
  private box: { left: number; top: number } | null = null;
  // The pointer drawing or erasing now, or last.
  private active: { id: number; type: string; press: PenPress | null } = { id: -1, type: "", press: null };

  constructor(private host: CaptureHost) {
    this.input = new PenInput((x, y) => host.toPoint(x, y, this.box));
  }

  get drawing() { return this.input.drawing; }

  attach(): () => void {
    const root = this.host.root;
    const listeners = [["pointerdown", this.down], ["pointermove", this.move], ["pointerup", this.up], ["pointercancel", this.cancel]] as const;
    for (const [type, f] of listeners) root.addEventListener(type, f, true);
    return () => { for (const [type, f] of listeners) root.removeEventListener(type, f, true); };
  }

  // The surface closing: a stroke under way is dropped.
  drop() {
    if (!this.input.drop()) return;
    this.host.setDrawing(false);
    logEnd(this.active.press, "canvas closed");
  }

  private down = (e: PointerEvent) => {
    const host = this.host;
    if (this.input.drawing && e.pointerType === this.active.type) this.complete(this.input.end()!, "no pointerup");
    const firmwareOff = host.press(e);
    const press = e.pointerType === "pen" ? logPress(firmwareOff) : null;
    this.took = false;
    const refused = host.refuse(e);
    if (refused) {
      logEnd(press, refused);
      return;
    }
    const box = host.root.getBoundingClientRect();
    this.box = { left: box.left, top: box.top };
    const what = this.input.down(e, host.tool(), host.where(e));
    this.took = what !== "pass";
    if (what === "pass") {
      this.box = null;
      logEnd(press, "passed");
      return;
    }
    this.active = { id: e.pointerId, type: e.pointerType, press };
    e.stopPropagation();
    e.preventDefault();
    host.root.setPointerCapture?.(e.pointerId);
    host.setDrawing(true);
    host.start(what, this.input.samplesSoFar, e);
  };

  private move = (e: PointerEvent) => {
    if (!this.input.drawing) return;
    const added = this.input.move(e);
    if (this.active.press && e.pointerId === this.active.id) this.active.press.moves++;
    if (!added.length) return;
    e.stopPropagation();
    this.host.samples(added);
  };

  private up = (e: PointerEvent) => {
    const done = this.input.up(e);
    if (!done) return;
    e.stopPropagation();
    this.complete(done, "drawn");
  };

  private cancel = (e: PointerEvent) => {
    const done = this.input.cancel(e);
    if (!done) return;
    e.stopPropagation();
    if (done.pen) return this.complete(done, "cancelled");
    this.release();
    this.host.dropped();
  };

  private release() {
    this.host.root.releasePointerCapture?.(this.active.id);
    this.host.setDrawing(false);
    this.box = null;
  }

  private complete(done: Ended, end: PenEnd) {
    this.release();
    logEnd(this.active.press, this.host.end(done, end), done.samples.length);
  }
}
