import { describe, it, expect } from "vitest";
import { INK_KEY, MAX_POINTS, erasedBy, makeStroke, readInk, writeInk, type InkPoint, type Stroke } from "../src/canvas/ink";
import { PenInput, type PointerLike } from "../src/canvas/pen_input";

const stroke = (id: string, points: InkPoint[], size = 4): Stroke => ({ id, points, size });

describe("canvas ink storage", () => {
  it("keeps strokes in x_aquamarine_ink beside the canvas's other keys, and leaves out what it cannot draw", () => {
    const doc = { nodes: [{ id: "a", type: "text", text: "Hi", x: 0, y: 0, width: 10, height: 10 }], edges: [], x_other: 1 };
    const drawn = [stroke("s1", [[0, 0], [10, 5]]), { ...stroke("s2", [[1, 1, 0.4]], 8), color: "3", pen: true }];
    const saved = JSON.parse(JSON.stringify(writeInk(doc, drawn)));
    expect(saved.nodes).toEqual(doc.nodes);
    expect(saved.x_other).toBe(1);
    expect(readInk(saved)).toEqual(drawn);

    saved[INK_KEY].push(null, { id: "", points: [[0, 0]], size: 4 }, { id: "s3", points: [["a", 0]], size: 4 }, { id: "s4", points: [[0, 0]], size: -1 }, { id: "s5", points: [[2, 2], [3]], size: 2 });
    expect(readInk(saved).map((s) => [s.id, s.points])).toEqual([["s1", [[0, 0], [10, 5]]], ["s2", [[1, 1, 0.4]]], ["s5", [[2, 2]]]]);
    expect(INK_KEY in writeInk(saved, [])).toBe(false);
  });

  it("rounds points to half a pixel, drops repeats, keeps pen pressure and simplifies past 2,000 points", () => {
    const pen = makeStroke([{ x: 0.2, y: 0.3, pressure: 0.333 }, { x: 0.1, y: 0.4, pressure: 0.5 }, { x: 1.74, y: 2.26, pressure: 1.4 }], { size: 4, pen: true, id: "p" });
    expect(pen).toEqual({ id: "p", points: [[0, 0.5, 0.33], [1.5, 2.5, 1]], size: 4, pen: true });
    expect(makeStroke([{ x: 3, y: 3, pressure: 0.9 }], { size: 2, pen: false, color: "1", id: "m" })).toEqual({ id: "m", points: [[3, 3]], size: 2, color: "1" });
    expect(makeStroke([], { size: 2, pen: false })).toBeNull();

    // A wavy line of 6,000 samples.
    const samples = Array.from({ length: 6000 }, (_, i) => ({ x: i / 2, y: 40 * Math.sin(i / 300) }));
    const long = makeStroke(samples, { size: 4, pen: false })!;
    expect(long.points.length).toBeLessThanOrEqual(MAX_POINTS);
    expect(long.points[0]).toEqual([0, 0]);
    expect(long.points.at(-1)![0]).toBe(2999.5);
    // The simplified line stays within a pixel or so of every sample.
    const worst = Math.max(...samples.filter((_, i) => i % 97 === 0).map((s) => {
      const near = long.points.reduce((best, p, i) => {
        if (i + 1 >= long.points.length) return best;
        const q = long.points[i + 1];
        if (s.x < p[0] || s.x > q[0]) return best;
        const t = q[0] === p[0] ? 0 : (s.x - p[0]) / (q[0] - p[0]);
        return Math.min(best, Math.abs(p[1] + t * (q[1] - p[1]) - s.y));
      }, Infinity);
      return near;
    }));
    expect(worst).toBeLessThan(2);
  });
});

describe("the eraser", () => {
  const strokes = [stroke("across", [[0, 50], [100, 50]]), stroke("far", [[0, 200], [100, 200]], 8), stroke("dot", [[300, 300]])];

  it.each([
    ["crosses a segment between its points", { x: 50, y: 0 }, { x: 50, y: 100 }, 2, ["across"]],
    ["touches the stroke's edge within its width", { x: 50, y: 46.5 }, { x: 60, y: 46.5 }, 2, ["across"]],
    ["passes just outside the reach", { x: 50, y: 45.5 }, { x: 60, y: 45.5 }, 2, []],
    ["reaches a thick stroke by its half width", { x: 120, y: 200 }, { x: 130, y: 200 }, 16.5, ["far"]],
    ["rubs a one-point stroke", { x: 303, y: 300 }, { x: 303, y: 300 }, 2, ["dot"]],
    ["sweeps across two strokes", { x: 20, y: 0 }, { x: 20, y: 260 }, 1, ["across", "far"]]
  ] as const)("%s", (_name, from, to, radius, ids) => {
    expect(erasedBy(strokes, from, to, radius)).toEqual(ids);
  });
});

describe("pen input", () => {
  let next = 0;
  const ev = (pointerType: string, over: Partial<PointerLike> = {}): PointerLike => ({ pointerId: ++next, pointerType, pressure: 0.5, button: 0, buttons: 1, clientX: 10, clientY: 20, ...over });
  const input = () => new PenInput((x, y) => ({ x: x / 2, y: y / 2 }));

  it("draws with a finger until a pen touches the canvas, then leaves fingers to pan", () => {
    const pen = input();
    const finger = ev("touch");
    expect(pen.down(finger, "pen")).toBe("draw");
    expect(pen.up(finger)?.samples).toEqual([{ x: 5, y: 10 }]);

    const stylus = ev("pen", { pressure: 0.8 });
    expect(pen.down(stylus, "pen")).toBe("draw");
    expect(pen.down(ev("touch"), "pen")).toBe("pass");
    expect(pen.up(stylus)).toEqual({ samples: [{ x: 5, y: 10, pressure: 0.8 }], pen: true, erase: false });
    // The palm resting after the pen lifted still does not draw.
    expect(pen.down(ev("touch"), "pen")).toBe("pass");
  });

  it("drops a finger stroke when a second finger lands, so two fingers pinch", () => {
    const pen = input();
    const one = ev("touch"), two = ev("touch");
    expect(pen.down(one, "pen")).toBe("draw");
    pen.move({ ...one, clientX: 40 });
    expect(pen.down(two, "pen")).toBe("pass");
    expect(pen.drawing).toBe(false);
    expect(pen.up(one)).toBeNull();
    expect(pen.up(two)).toBeNull();
    // With both lifted, one finger draws again.
    expect(pen.down(ev("touch"), "pen")).toBe("draw");
  });

  it.each([
    ["mouse, primary button", ev("mouse"), "pen", "draw"],
    ["mouse, right button", ev("mouse", { button: 2, buttons: 2 }), "pen", "pass"],
    ["pen with the eraser tool", ev("pen"), "eraser", "erase"],
    ["pen's eraser end", ev("pen", { buttons: 32 }), "pen", "erase"],
    ["finger with the eraser tool", ev("touch"), "eraser", "erase"]
  ] as const)("%s", (_name, e, tool, wanted) => {
    expect(input().down(e, tool)).toBe(wanted);
  });

  it("takes every coalesced move, only from the drawing pointer, and gives a pressureless pen a middle pressure", () => {
    const pen = input();
    const stylus = ev("pen", { pressure: 0 });
    pen.down(stylus, "pen");
    const merged = [{ ...stylus, clientX: 12, pressure: 0.2 }, { ...stylus, clientX: 14, pressure: 0.3 }];
    expect(pen.move({ ...stylus, clientX: 14, getCoalescedEvents: () => merged })).toEqual([{ x: 6, y: 10, pressure: 0.2 }, { x: 7, y: 10, pressure: 0.3 }]);
    expect(pen.move({ ...stylus, clientX: 16, getCoalescedEvents: () => [] })).toEqual([{ x: 8, y: 10, pressure: 0.5 }]);
    expect(pen.move(ev("mouse", { clientX: 99 }))).toEqual([]);
    expect(pen.up(stylus)!.samples).toHaveLength(4);
    expect(pen.up(stylus)).toBeNull();
  });
});
