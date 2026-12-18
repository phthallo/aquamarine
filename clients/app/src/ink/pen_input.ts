// Which pointers draw on an inked surface, and the samples they give. It
// knows no DOM beyond the fields of a PointerEvent, so ./capture.ts owns
// capture and coordinates and this decides.
//
// - A pen inks with the pen or eraser tool: it draws, or erases with the
//   eraser tool or with its eraser end (or its barrel button held as
//   eraser). With the select tool a pen is left to the surface, so on a
//   canvas a stylus selects with a box, moves, resizes and connects like a
//   mouse; only its eraser end still erases off the cards.
// - A mouse inks with the primary button while the pen or eraser tool is on;
//   with the select tool it is left to the surface.
// - While the surface pans (Space held, or the Hand tool), nothing inks.
// - Shift or Ctrl (Cmd) held at the press makes it a select tool press in
//   every tool (pressTool), so a modifier click selects and a modifier drag
//   moves or draws a selection box instead of inking or panning.
// - Touch never inks. Fingers pan, pinch and select through the surface's
//   touch gestures (../canvas/touch.ts), which ignore them while a stroke is
//   drawn.
// - Pressure is the pen's own; mouse strokes have none and are drawn with
//   simulated pressure.

import type { Sample } from "./stroke";

export interface PointerLike {
  pointerId: number;
  pointerType: string;
  pressure: number;
  button: number;
  buttons: number;
  clientX: number;
  clientY: number;
  getCoalescedEvents?: () => PointerLike[];
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export type Tool = "select" | "hand" | "pen" | "eraser";

export const selectModifier = (e: { ctrlKey?: boolean; metaKey?: boolean }) => !!(e.ctrlKey || e.metaKey);

// The tool a press acts with: the chosen one, or Select while Shift, Ctrl or
// Cmd is held.
export function pressTool(tool: Tool, e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): Tool {
  return e.shiftKey || selectModifier(e) ? "select" : tool;
}
// What a pointerdown does: draw a stroke, erase, or nothing here, so the
// surface pans, selects or pinches with it.
export type Down = "draw" | "erase" | "pass";
export interface Ended { samples: Sample[]; pen: boolean; erase: boolean }

// The eraser end of a pen sets this bit in `buttons`.
const ERASER_BUTTON = 32;
// A move less than this many screen pixels from the last sample kept is
// dropped: a slow EMR pen reports several per pixel, and each would grow the
// live path and the stroke. tldraw's draw tool skips points under a pixel too.
const MIN_STEP = 1;

export class PenInput {
  private active: { id: number; type: string; erase: boolean } | null = null;
  private samples: Sample[] = [];
  // Where the last kept sample was, in client pixels.
  private at = { x: 0, y: 0 };

  constructor(private toCanvas: (clientX: number, clientY: number) => { x: number; y: number }) {}

  get drawing() { return this.active !== null; }
  // The samples of the stroke so far.
  get samplesSoFar(): readonly Sample[] { return this.samples; }

  // `onCard`: the press is on a card, handle, arrow or card control.
  down(e: PointerLike, chosen: Tool, where: { onCard?: boolean; panning?: boolean } = {}): Down {
    const tool = pressTool(chosen, e);
    if (this.active || where.panning || tool === "hand") return "pass";
    const pen = e.pointerType === "pen";
    const eraserEnd = pen && (e.buttons & ERASER_BUTTON) !== 0;
    if (pen && tool === "select" && (where.onCard || !eraserEnd)) return "pass";
    if (!pen && !(e.pointerType === "mouse" && e.button === 0 && tool !== "select")) return "pass";
    const erase = tool === "eraser" || eraserEnd;
    this.active = { id: e.pointerId, type: e.pointerType, erase };
    this.samples = [this.sample(e)];
    this.at = { x: e.clientX, y: e.clientY };
    return erase ? "erase" : "draw";
  }

  // The new samples of the active pointer, coalesced moves included, less
  // those within MIN_STEP of the last one kept.
  move(e: PointerLike): Sample[] {
    if (!this.active || e.pointerId !== this.active.id) return [];
    const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    return this.add(coalesced.length ? coalesced : [e]);
  }

  private add(events: readonly PointerLike[]): Sample[] {
    const added: Sample[] = [];
    for (const c of events) {
      if (Math.hypot(c.clientX - this.at.x, c.clientY - this.at.y) < MIN_STEP) continue;
      this.at = { x: c.clientX, y: c.clientY };
      added.push(this.sample(c));
    }
    this.samples.push(...added);
    return added;
  }

  // The stroke's samples when the active pointer lifts, ending where it
  // lifted; null for any other pointer.
  up(e: PointerLike): Ended | null {
    if (!this.active || e.pointerId !== this.active.id) return null;
    this.add([e]);
    return this.end();
  }

  // The active stroke as it is now, ended whichever pointer it is: its
  // pointerup never came, or the WebView cancelled it. A Supernote's
  // firmware has already drawn such a stroke on the screen, so it is kept.
  end(): Ended | null {
    if (!this.active) return null;
    const done = { samples: this.samples, pen: this.active.type === "pen", erase: this.active.erase };
    this.active = null;
    this.samples = [];
    return done;
  }

  // The active stroke, for pointercancel of its pointer; null for another.
  cancel(e: PointerLike): Ended | null {
    return this.active && e.pointerId === this.active.id ? this.end() : null;
  }

  // The surface closing: the stroke is dropped. Returns whether one was.
  drop() {
    if (!this.active) return false;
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
