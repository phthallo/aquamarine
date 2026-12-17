import { describe, expect, it } from "vitest";
import { TouchGestures, type Gesture } from "../src/canvas/touch";
import { HOLD_MS as PRESS_MS } from "../src/ui/press";

const t = (pointerId: number, clientX: number, clientY: number) => ({ pointerId, clientX, clientY });

describe("touch gestures on a canvas", () => {
  it("taps when a finger lifts before the press time without moving past the slop", () => {
    const g = new TouchGestures();
    expect(g.down(t(1, 100, 100), 0)).toEqual([]);
    expect(g.move(t(1, 105, 103), 50)).toEqual([]);
    expect(g.up(t(1, 105, 103), 120)).toEqual([{ type: "tap", x: 100, y: 100 }]);
    expect(g.deadline()).toBeNull();
  });

  it("pans with one finger past the slop, from where it went down, then by each step", () => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    expect(g.move(t(1, 112, 100), 40)).toEqual([{ type: "pan", dx: 12, dy: 0 }]);
    expect(g.move(t(1, 112, 90), 60)).toEqual([{ type: "pan", dx: 0, dy: -10 }]);
    // A pan never turns into a press, however long the finger stays.
    expect(g.tick(PRESS_MS * 3)).toEqual([]);
    expect(g.up(t(1, 112, 90), PRESS_MS * 3)).toEqual([]);
  });

  it("presses a finger held still, then drags with it and releases", () => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 1000);
    expect(g.deadline()).toBe(1000 + PRESS_MS);
    expect(g.tick(1000 + PRESS_MS - 1)).toEqual([]);
    expect(g.tick(1000 + PRESS_MS)).toEqual([{ type: "press", x: 100, y: 100 }]);
    expect(g.deadline()).toBeNull();
    // The first step after a press drags, even inside the slop.
    expect(g.move(t(1, 103, 100), 1600)).toEqual([{ type: "drag", dx: 3, dy: 0 }]);
    expect(g.up(t(1, 103, 100), 1700)).toEqual([{ type: "release" }]);
  });

  it.each([
    ["a move", (g: TouchGestures) => g.move(t(1, 120, 100), PRESS_MS + 10), [{ type: "press", x: 100, y: 100 }, { type: "drag", dx: 20, dy: 0 }]],
    ["a lift", (g: TouchGestures) => g.up(t(1, 100, 100), PRESS_MS + 10), [{ type: "press", x: 100, y: 100 }, { type: "release" }]]
  ] as const)("presses before %s that comes after the press time when the timer was late", (_name, act, out) => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    expect(act(g)).toEqual(out);
  });

  it("pinches about the two fingers' midpoint, and a second finger ends a pending press", () => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    expect(g.down(t(2, 200, 100), 100)).toEqual([]);
    expect(g.deadline()).toBeNull();
    expect(g.tick(PRESS_MS * 2)).toEqual([]);
    expect(g.move(t(2, 300, 100), 150)).toEqual([{ type: "pinch", scale: 2, cx: 200, cy: 100, dx: 50, dy: 0 }]);
    expect(g.move(t(1, 100, 120), 160)).toEqual([{ type: "pinch", scale: 1, cx: 200, cy: 110, dx: 0, dy: 10 }].map((p) => ({ ...p, scale: expect.closeTo(Math.hypot(200, 20) / 200, 6) })));
  });

  it("pans on with the finger left after a pinch, from where it is, with no jump", () => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    g.down(t(2, 200, 100), 10);
    g.move(t(2, 260, 100), 20);
    expect(g.up(t(2, 260, 100), 30)).toEqual([]);
    expect(g.move(t(1, 104, 100), 40)).toEqual([{ type: "pan", dx: 4, dy: 0 }]);
    expect(g.up(t(1, 104, 100), 50)).toEqual([]);
  });

  it("cancels a drag when a second finger lands, and the rest is a pinch, not a tap or release", () => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    g.tick(PRESS_MS);
    g.move(t(1, 110, 100), PRESS_MS + 10);
    expect(g.down(t(2, 210, 100), PRESS_MS + 20)).toEqual([{ type: "cancel" }]);
    const rest: Gesture[] = [...g.move(t(2, 310, 100), PRESS_MS + 30), ...g.up(t(2, 310, 100), PRESS_MS + 40), ...g.up(t(1, 110, 100), PRESS_MS + 50)];
    expect(rest.map((e) => e.type)).toEqual(["pinch"]);
  });

  it("cancels a drag whose finger the browser takes back", () => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    g.tick(PRESS_MS);
    expect(g.cancel(t(1, 100, 100))).toEqual([{ type: "cancel" }]);
    expect(g.up(t(1, 100, 100), PRESS_MS + 10)).toEqual([]);
  });

  it.each([
    ["a drag, which is put back", true, [{ type: "cancel" }]],
    ["a pending press, quietly", false, []]
  ] as const)("ends %s when a pen comes down, and the fingers on the canvas then do nothing", (_name, pressed, out) => {
    const g = new TouchGestures();
    g.down(t(1, 100, 100), 0);
    if (pressed) g.tick(PRESS_MS);
    expect(g.penDown()).toEqual(out);
    expect(g.deadline()).toBeNull();
    const after: Gesture[] = [...g.tick(PRESS_MS * 3), ...g.move(t(1, 160, 100), PRESS_MS * 3), ...g.up(t(1, 160, 100), PRESS_MS * 3)];
    expect(after).toEqual([]);
    // A finger that lands after the pen is a gesture again.
    g.down(t(2, 10, 10), PRESS_MS * 4);
    expect(g.up(t(2, 10, 10), PRESS_MS * 4 + 50)).toEqual([{ type: "tap", x: 10, y: 10 }]);
  });

  it("ignores pointers it never saw go down", () => {
    const g = new TouchGestures();
    expect(g.move(t(9, 10, 10), 0)).toEqual([]);
    expect(g.up(t(9, 10, 10), 0)).toEqual([]);
    expect(g.cancel(t(9, 10, 10))).toEqual([]);
  });
});
