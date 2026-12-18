import { describe, it, expect } from "vitest";
import { moveNodes } from "../src/canvas/edit";
import { MAX_POINTS, erasedBy, makeStroke, readInk, strokeAt, writeInk, type InkPoint, type Stroke } from "../src/canvas/ink";
import { INK } from "../src/canvas/merge";
import { PenInput, pressTool, type PointerLike } from "../src/canvas/pen_input";

const stroke = (id: string, points: InkPoint[], size = 4): Stroke => ({ id, points, size });

describe("canvas ink storage", () => {
  it("keeps strokes in x_aquamarine_ink beside the canvas's other keys, and leaves out what it cannot draw", () => {
    const doc = { nodes: [{ id: "a", type: "text" as const, text: "Hi", x: 0, y: 0, width: 10, height: 10 }], edges: [], x_other: 1 };
    const drawn = [stroke("s1", [[0, 0], [10, 5]]), { ...stroke("s2", [[1, 1, 0.4]], 8), color: "3", pen: true }];
    const saved = JSON.parse(JSON.stringify(writeInk(doc, drawn)));
    expect(saved.nodes).toEqual(doc.nodes);
    expect(saved.x_other).toBe(1);
    expect(readInk(saved)).toEqual(drawn);

    saved[INK].push(null, { id: "", points: [[0, 0]], size: 4 }, { id: "s3", points: [["a", 0]], size: 4 }, { id: "s4", points: [[0, 0]], size: -1 }, { id: "s5", points: [[2, 2], [3]], size: 2 });
    expect(readInk(saved).map((s) => [s.id, s.points])).toEqual([["s1", [[0, 0], [10, 5]]], ["s2", [[1, 1, 0.4]]], ["s5", [[2, 2]]]]);
    expect(INK in writeInk(saved, [])).toBe(false);
  });

  it("gives the same strokes for a canvas whose ink a card move left alone, so the ink layer does not draw them again", () => {
    const doc = writeInk({ nodes: [{ id: "a", type: "text", text: "Hi", x: 0, y: 0, width: 10, height: 10 }], edges: [] }, [stroke("s1", [[0, 0], [10, 5]])]);
    const moved = moveNodes(doc, ["a"], 40, 0);
    expect(moved.nodes[0]!.x).toBe(40);
    expect(readInk(moved)).toBe(readInk(doc));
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

describe("the eraser and a click reaching strokes", () => {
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

  it("picks the topmost stroke within reach of a click, and none past it", () => {
    const over = [...strokes, stroke("top", [[50, 0], [50, 100]])];
    expect(strokeAt(over, { x: 50, y: 50 }, 3)).toBe("top");
    expect(strokeAt(over, { x: 10, y: 54 }, 3)).toBe("across");
    expect(strokeAt(over, { x: 10, y: 56 }, 3)).toBeNull();
  });
});

describe("pen input", () => {
  let next = 0;
  const ev = (pointerType: string, over: Partial<PointerLike> = {}): PointerLike => ({ pointerId: ++next, pointerType, pressure: 0.5, button: 0, buttons: 1, clientX: 10, clientY: 20, ...over });
  const input = () => new PenInput((x, y) => ({ x: x / 2, y: y / 2 }));

  it("draws one stroke at a time with a pen, and ignores a finger landing during it", () => {
    const pen = input();
    const stylus = ev("pen", { pressure: 0.8 });
    expect(pen.down(stylus, "pen")).toBe("draw");
    expect(pen.down(ev("touch"), "pen")).toBe("pass");
    expect(pen.down(ev("pen"), "pen")).toBe("pass");
    expect(pen.up(stylus)).toEqual({ samples: [{ x: 5, y: 10, pressure: 0.8 }], pen: true, erase: false });
  });

  it.each([
    ["pen with the select tool", ev("pen"), "select", "pass"],
    ["pen's eraser end with the select tool", ev("pen", { buttons: 32 }), "select", "erase"],
    ["pen with the hand tool", ev("pen"), "hand", "pass"],
    ["mouse with the hand tool", ev("mouse"), "hand", "pass"],
    ["mouse, primary button, pen tool", ev("mouse"), "pen", "draw"],
    ["mouse, primary button, select tool", ev("mouse"), "select", "pass"],
    ["mouse, right button, pen tool", ev("mouse", { button: 2, buttons: 2 }), "pen", "pass"],
    ["pen with the eraser tool", ev("pen"), "eraser", "erase"],
    ["pen's eraser end", ev("pen", { buttons: 32 }), "pen", "erase"],
    ["mouse with the eraser tool", ev("mouse"), "eraser", "erase"],
    ["finger with the pen tool", ev("touch"), "pen", "pass"],
    ["finger with the eraser tool", ev("touch"), "eraser", "pass"],
    ["mouse with Shift, pen tool", ev("mouse", { shiftKey: true }), "pen", "pass"],
    ["pen with Ctrl, eraser tool", ev("pen", { ctrlKey: true }), "eraser", "pass"]
  ] as const)("%s", (_name, e, tool, wanted) => {
    expect(input().down(e, tool)).toBe(wanted);
  });

  it.each(["select", "hand", "pen", "eraser"] as const)("presses with Shift, Ctrl or Cmd act as Select with the %s tool", (tool) => {
    expect([{}, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { ctrlKey: true, shiftKey: true }].map((mods) => pressTool(tool, mods)))
      .toEqual([tool, "select", "select", "select", "select"]);
  });

  it("takes every coalesced move, only from the drawing pointer, and gives a pressureless pen a middle pressure", () => {
    const pen = input();
    const stylus = ev("pen", { pressure: 0 });
    pen.down(stylus, "pen");
    const merged = [{ ...stylus, clientX: 12, pressure: 0.2 }, { ...stylus, clientX: 14, pressure: 0.3 }];
    expect(pen.move({ ...stylus, clientX: 14, getCoalescedEvents: () => merged })).toEqual([{ x: 6, y: 10, pressure: 0.2 }, { x: 7, y: 10, pressure: 0.3 }]);
    expect(pen.move({ ...stylus, clientX: 16, getCoalescedEvents: () => [] })).toEqual([{ x: 8, y: 10, pressure: 0.5 }]);
    expect(pen.move(ev("mouse", { clientX: 99 }))).toEqual([]);
    const lift = { ...stylus, clientX: 16 };
    expect(pen.up(lift)!.samples).toHaveLength(4);
    expect(pen.up(lift)).toBeNull();
  });

  it("drops moves less than a screen pixel from the last sample kept, so a slow pen's dense samples don't pile up", () => {
    const pen = input();
    const stylus = ev("pen");
    pen.down(stylus, "pen");
    const at = (clientX: number) => ({ ...stylus, clientX });
    expect(pen.move({ ...at(12), getCoalescedEvents: () => [10.4, 10.8, 11.2, 11.6, 12].map(at) }).map((s) => s.x)).toEqual([5.6]);
    expect(pen.move(at(12.1))).toEqual([]);
    expect(pen.move(at(12.4)).map((s) => s.x)).toEqual([6.2]);
    expect(pen.up(at(12.5))!.samples.map((s) => s.x)).toEqual([5, 5.6, 6.2]);
  });

  it("ends a stroke where the pen lifted when the last moves never came", () => {
    const pen = input();
    const stylus = ev("pen");
    pen.down(stylus, "pen");
    pen.move({ ...stylus, clientX: 20 });
    expect(pen.up({ ...stylus, clientX: 40, clientY: 30 })!.samples.map((s) => [s.x, s.y])).toEqual([[5, 10], [10, 10], [20, 15]]);
  });
});
