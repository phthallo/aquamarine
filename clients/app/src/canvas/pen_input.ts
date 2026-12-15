// Which pointers draw on a canvas, and the samples they give. It knows no DOM
// beyond the fields of a PointerEvent, so the ink layer owns capture and
// coordinates and this decides.
//
// - Mouse draws with the primary button; touch and pen draw on contact.
// - Palm rejection: once a pen has touched the canvas, touch only pans and
//   pinches, until the canvas closes.
// - A second finger while a finger draws cancels that stroke, so two fingers
//   pan and pinch instead.
// - A pen's eraser end (or its barrel button held as eraser) erases.
// - Pressure is the pen's own; mouse and touch strokes have none and are
//   drawn with simulated pressure.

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

export type Tool = "pen" | "eraser";
// What a pointerdown does: draw a stroke, erase, or nothing here, so the
// surface pans, selects or pinches with it.
export type Down = "draw" | "erase" | "pass";

// The eraser end of a pen sets this bit in `buttons`.
const ERASER_BUTTON = 32;

export class PenInput {
  private penSeen = false;
  private active: { id: number; type: string; erase: boolean } | null = null;
  private samples: Sample[] = [];
  private touches = new Set<number>();

  constructor(private toCanvas: (clientX: number, clientY: number) => { x: number; y: number }) {}

  get drawing() { return this.active !== null; }
  // Strokes have pressure when drawn with a pen.
  get pen() { return this.active?.type === "pen"; }

  down(e: PointerLike, tool: Tool): Down {
    if (e.pointerType === "touch") this.touches.add(e.pointerId);
    if (e.pointerType === "pen") this.penSeen = true;
    if (this.active) {
      // A second finger turns a one-finger stroke into a two-finger gesture.
      if (e.pointerType === "touch" && this.active.type === "touch") this.cancel();
      return "pass";
    }
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return "pass";
    if (e.pointerType === "mouse" && e.button !== 0) return "pass";
    const erase = tool === "eraser" || (e.pointerType === "pen" && (e.buttons & ERASER_BUTTON) !== 0);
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
    if (e.pointerType === "touch") this.touches.delete(e.pointerId);
    if (!this.active || e.pointerId !== this.active.id) return null;
    const done = { samples: this.samples, pen: this.active.type === "pen", erase: this.active.erase };
    this.active = null;
    this.samples = [];
    return done;
  }

  // pointercancel, or a gesture taking over: the stroke is dropped.
  cancel(e?: PointerLike) {
    if (e?.pointerType === "touch") this.touches.delete(e.pointerId);
    if (e && this.active && e.pointerId !== this.active.id) return;
    this.active = null;
    this.samples = [];
  }

  private sample(e: PointerLike): Sample {
    const { x, y } = this.toCanvas(e.clientX, e.clientY);
    // A pen that reports no pressure while pressed would draw nothing.
    return e.pointerType === "pen" ? { x, y, pressure: e.pressure > 0 ? e.pressure : 0.5 } : { x, y };
  }
}
