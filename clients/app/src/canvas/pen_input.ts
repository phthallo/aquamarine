// Which pointers draw on a canvas, and the samples they give. It knows no DOM
// beyond the fields of a PointerEvent, so the ink layer owns capture and
// coordinates and this decides.
//
// - A pen inks: it draws, or erases with the eraser tool or with its eraser
//   end (or its barrel button held as eraser). With the select tool, a pen
//   on a card, a handle, an arrow or a card's control is left to the
//   surface, so a stylus can select, move, resize and connect.
// - A mouse inks with the primary button while the pen or eraser tool is on;
//   with the select tool it is left to the surface.
// - While the surface pans (Space held), nothing inks.
// - Touch never inks. Fingers pan, pinch and select through the surface's
//   touch gestures (./touch.ts), which ignore them while a stroke is drawn.
// - Pressure is the pen's own; mouse strokes have none and are drawn with
//   simulated pressure.

import type { Sample } from "./ink";

export interface PointerLike {
  pointerId: number;
  pointerType: string;
  pressure: number;
  button: number;
  buttons: number;
  clientX: number;
  clientY: number;
  getCoalescedEvents?: () => PointerLike[];
}

export type Tool = "select" | "pen" | "eraser";
// What a pointerdown does: draw a stroke, erase, or nothing here, so the
// surface pans, selects or pinches with it.
export type Down = "draw" | "erase" | "pass";

// The eraser end of a pen sets this bit in `buttons`.
const ERASER_BUTTON = 32;

export class PenInput {
  private active: { id: number; type: string; erase: boolean } | null = null;
  private samples: Sample[] = [];

  constructor(private toCanvas: (clientX: number, clientY: number) => { x: number; y: number }) {}

  get drawing() { return this.active !== null; }
  // The samples of the stroke so far.
  get samplesSoFar(): readonly Sample[] { return this.samples; }

  // `onCard`: the press is on a card, handle, arrow or card control.
  down(e: PointerLike, tool: Tool, where: { onCard?: boolean; panning?: boolean } = {}): Down {
    if (this.active || where.panning) return "pass";
    const pen = e.pointerType === "pen";
    if (pen && tool === "select" && where.onCard) return "pass";
    if (!pen && !(e.pointerType === "mouse" && e.button === 0 && tool !== "select")) return "pass";
    const erase = tool === "eraser" || (pen && (e.buttons & ERASER_BUTTON) !== 0);
    this.active = { id: e.pointerId, type: e.pointerType, erase };
    this.samples = [this.sample(e)];
    return erase ? "erase" : "draw";
  }

  // The new samples of the active pointer, coalesced moves included.
  move(e: PointerLike): Sample[] {
    if (!this.active || e.pointerId !== this.active.id) return [];
    const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    const added = (coalesced.length ? coalesced : [e]).map((c) => this.sample(c));
    this.samples.push(...added);
    return added;
  }

  // The stroke's samples when the active pointer lifts; null for any other.
  up(e: PointerLike): { samples: Sample[]; pen: boolean; erase: boolean } | null {
    if (!this.active || e.pointerId !== this.active.id) return null;
    const done = { samples: this.samples, pen: this.active.type === "pen", erase: this.active.erase };
    this.active = null;
    this.samples = [];
    return done;
  }

  // pointercancel of the active pointer, or the canvas closing: the stroke
  // is dropped. Returns whether one was.
  cancel(e?: PointerLike) {
    if (!this.active || (e && e.pointerId !== this.active.id)) return false;
    this.active = null;
    this.samples = [];
    return true;
  }

  private sample(e: PointerLike): Sample {
    const { x, y } = this.toCanvas(e.clientX, e.clientY);
    // A pen that reports no pressure while pressed would draw nothing.
    return e.pointerType === "pen" ? { x, y, pressure: e.pressure > 0 ? e.pressure : 0.5 } : { x, y };
  }
}
