// Touch gestures on a canvas, from the touch pointers PenInput passes on. It
// knows no DOM and keeps no timers, so the surface owns capture and the one
// timeout a long press needs, and this decides:
//
// - One finger: a tap, or a pan once it moves past SLOP.
// - One finger held HOLD_MS within SLOP: a press, which selects; moving it
//   then drags the selection until it lifts.
// - Two fingers: pinch to zoom about their midpoint, and pan with it. A
//   second finger ends a pending press, a pan or a drag.
// - When one of two fingers lifts, the other pans again from where it is,
//   so the canvas does not jump.
// - A pen coming down ends the gesture, and the fingers already down are
//   palms until they lift. The surface feeds no touches while a stroke is
//   drawn.
// - The surface also feeds no finger that lands while a pen is near (see
//   `palm`), so a resting hand neither pans nor zooms.
//
// Positions are client pixels; the surface turns them into canvas units.

import type { PointerLike } from "./pen_input";
import { HOLD_MS, SLOP } from "../ui/press";

export type Gesture =
  | { type: "tap"; x: number; y: number }
  | { type: "pan"; dx: number; dy: number }
  // `scale` is relative to the previous pinch event.
  | { type: "pinch"; scale: number; cx: number; cy: number; dx: number; dy: number }
  | { type: "press"; x: number; y: number }
  | { type: "drag"; dx: number; dy: number }
  // The pressed finger lifted after a press or a drag.
  | { type: "release" }
  // A drag that a second finger ended; the surface puts the cards back.
  | { type: "cancel" };

type Touch = Pick<PointerLike, "pointerId" | "clientX" | "clientY">;
interface Point { x: number; y: number }

type State =
  | { kind: "idle" }
  | { kind: "down"; id: number; start: Point; last: Point; at: number }
  | { kind: "pan"; id: number; last: Point }
  | { kind: "press"; id: number; last: Point }
  | { kind: "pinch"; distance: number; mid: Point }
  // A finger left over from a pinch or a cancelled press, until it lifts.
  | { kind: "rest" };

// A pen is near for this long after its last event: hovering pens send
// moves all the time, and a missed pointerout must not lock out fingers.
export const PEN_NEAR_MS = 500;
// A contact wider or taller than this, in CSS pixels, is a palm.
export const PALM_PX = 40;

// Whether a finger landing now is a palm: a pen is near (`penAt` is the
// time of its last event, -Infinity before any, `penDown` whether one is
// pressed), or, once a pen has been used, the contact is too big for a
// fingertip. Without a pen, a flat thumb panning on a phone is no palm.
// Rejecting touch near a hovering or just-lifted pen is the rule
// philips/inkread's PalmFilter uses.
export function palm(e: { width?: number; height?: number }, now: number, penAt: number, penDown: boolean) {
  if (penDown || now - penAt < PEN_NEAR_MS) return true;
  return penAt > -Infinity && ((e.width ?? 0) > PALM_PX || (e.height ?? 0) > PALM_PX);
}

const pointOf = (e: Touch): Point => ({ x: e.clientX, y: e.clientY });
const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) > SLOP;

export class TouchGestures {
  private fingers = new Map<number, Point>();
  private state: State = { kind: "idle" };

  // When the surface should call `tick`, or null when no press is pending.
  deadline(): number | null {
    return this.state.kind === "down" ? this.state.at + HOLD_MS : null;
  }

  down(e: Touch, now: number): Gesture[] {
    this.fingers.set(e.pointerId, pointOf(e));
    const out: Gesture[] = [];
    if (this.fingers.size === 1) {
      this.state = { kind: "down", id: e.pointerId, start: pointOf(e), last: pointOf(e), at: now };
      return out;
    }
    if (this.state.kind === "press") out.push({ type: "cancel" });
    if (this.fingers.size === 2) this.state = this.pinchState();
    else this.state = { kind: "rest" };
    return out;
  }

  // A press fires once its finger has been still for HOLD_MS.
  tick(now: number): Gesture[] {
    const s = this.state;
    if (s.kind !== "down" || now < s.at + HOLD_MS) return [];
    this.state = { kind: "press", id: s.id, last: s.last };
    return [{ type: "press", x: s.start.x, y: s.start.y }];
  }

  move(e: Touch, now: number): Gesture[] {
    if (!this.fingers.has(e.pointerId)) return [];
    this.fingers.set(e.pointerId, pointOf(e));
    const at = pointOf(e);
    const s = this.state;
    if (s.kind === "down" && s.id === e.pointerId) {
      // A press whose time came before this move counts first.
      const pressed = this.tick(now);
      if (pressed.length) return [...pressed, ...this.move(e, now)];
      if (!far(s.start, at)) {
        s.last = at;
        return [];
      }
      this.state = { kind: "pan", id: s.id, last: at };
      return [{ type: "pan", dx: at.x - s.start.x, dy: at.y - s.start.y }];
    }
    if ((s.kind === "pan" || s.kind === "press") && s.id === e.pointerId) {
      const step = { dx: at.x - s.last.x, dy: at.y - s.last.y };
      s.last = at;
      if (!step.dx && !step.dy) return [];
      return [{ type: s.kind === "pan" ? "pan" : "drag", ...step }];
    }
    if (s.kind === "pinch" && this.fingers.size === 2) {
      const next = this.pinchState();
      const scale = s.distance > 0 && next.distance > 0 ? next.distance / s.distance : 1;
      this.state = next;
      return [{ type: "pinch", scale, cx: next.mid.x, cy: next.mid.y, dx: next.mid.x - s.mid.x, dy: next.mid.y - s.mid.y }];
    }
    return [];
  }

  up(e: Touch, now: number): Gesture[] {
    if (!this.fingers.delete(e.pointerId)) return [];
    const s = this.state;
    if (this.fingers.size === 0) {
      this.state = { kind: "idle" };
      if (s.kind === "down" && s.id === e.pointerId) {
        // Lifted after the press time with no move between: still a press.
        if (now >= s.at + HOLD_MS) return [{ type: "press", x: s.start.x, y: s.start.y }, { type: "release" }];
        return [{ type: "tap", x: s.start.x, y: s.start.y }];
      }
      return s.kind === "press" ? [{ type: "release" }] : [];
    }
    if (this.fingers.size === 1) {
      const [[id, last]] = [...this.fingers];
      if (s.kind === "pinch") this.state = { kind: "pan", id, last };
    } else if (this.fingers.size === 2) {
      this.state = this.pinchState();
    }
    return [];
  }

  // A pointer the browser took back, such as for a system gesture.
  cancel(e: Touch): Gesture[] {
    const pressed = this.state.kind === "press" && this.state.id === e.pointerId;
    if (!this.fingers.delete(e.pointerId)) return [];
    if (this.fingers.size === 0) this.state = { kind: "idle" };
    else if (this.fingers.size === 1 && this.state.kind === "pinch") {
      const [[id, last]] = [...this.fingers];
      this.state = { kind: "pan", id, last };
    } else if (pressed) this.state = { kind: "rest" };
    return pressed ? [{ type: "cancel" }] : [];
  }

  // A pen came down: every finger on the canvas is a palm from now until it
  // lifts, so the gesture in progress ends and those fingers do nothing more.
  penDown(): Gesture[] {
    const pressed = this.state.kind === "press";
    this.fingers.clear();
    this.state = { kind: "idle" };
    return pressed ? [{ type: "cancel" }] : [];
  }

  private pinchState(): State & { kind: "pinch" } {
    const [a, b] = [...this.fingers.values()];
    return { kind: "pinch", distance: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }
}
