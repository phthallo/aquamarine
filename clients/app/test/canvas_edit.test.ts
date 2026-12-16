import { describe, expect, it } from "vitest";
import { deleteNodes, duplicateNodes, extract, freeSpot, insert, moveNodes, newNode, recolour, setBackground, snap } from "../src/canvas/edit";
import { readInk, writeInk, type InkPoint, type Stroke } from "../src/canvas/ink";
import { INK } from "../src/canvas/merge";
import { backgroundOf, parseCanvas, serializeCanvas, shapeOf, type Canvas, type CanvasNode } from "../src/canvas/model";

const card = (id: string, x: number, y = 0, extra: Partial<CanvasNode> = {}): CanvasNode =>
  ({ id, type: "text", text: id, x, y, width: 100, height: 100, ...extra }) as CanvasNode;
const stroke = (id: string, points: InkPoint[], pen = false): Stroke => ({ id, points, size: 4, ...(pen && { pen }) });
const overlap = (a: CanvasNode, b: CanvasNode) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
// Through the file format, as a save and a reopen do.
const reread = (c: Canvas) => parseCanvas(serializeCanvas(c))!;

describe("canvas edits", () => {
  it("copies a frame with the cards inside it and only the arrows between copied cards, and pastes them with new ids", () => {
    const canvas: Canvas = {
      nodes: [{ id: "f", type: "group", label: "Frame", x: 0, y: 0, width: 400, height: 200 }, card("a", 20, 20), card("b", 200, 20), card("out", 900, 0)],
      edges: [{ id: "ab", fromNode: "a", toNode: "b" }, { id: "bo", fromNode: "b", toNode: "out" }]
    };
    const clip = parseCanvas(serializeCanvas(extract(canvas, ["f"])))!;
    expect(clip.nodes.map((n) => n.id)).toEqual(["f", "a", "b"]);
    expect(clip.edges.map((e) => e.id)).toEqual(["ab"]);

    const once = insert(canvas, clip, { x: 1000, y: 1000 });
    const twice = insert(once.canvas, clip, { x: 2000, y: 2000 });
    const ids = twice.canvas.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(twice.canvas.nodes).toHaveLength(10);
    const pasted = twice.canvas.nodes.filter((n) => once.ids.includes(n.id));
    // Centred where asked, the layout inside kept.
    expect(pasted.map((n) => [n.x, n.y])).toEqual([[800, 900], [820, 920], [1000, 920]]);
    const arrow = twice.canvas.edges.find((e) => once.ids.includes(e.fromNode))!;
    expect([arrow.fromNode, arrow.toNode]).toEqual([once.ids[1], once.ids[2]]);
    expect(twice.canvas.edges).toHaveLength(4);
  });

  it("pastes nothing from a clipboard canvas with no cards or strokes", () => {
    const canvas: Canvas = { nodes: [card("a", 0)], edges: [] };
    expect(insert(canvas, { nodes: [], edges: [] }, { x: 0, y: 0 })).toEqual({ canvas, ids: [] });
  });

  it("moves strokes by the cards' whole-pixel step, takes the strokes inside a moved frame along, and keeps the rest as they were", () => {
    const canvas = writeInk({ nodes: [{ id: "f", type: "group", x: 0, y: 0, width: 400, height: 200 }, card("a", 20, 20)], edges: [] }, [
      stroke("in", [[50, 150, 0.4], [100, 160, 0.6]], true),
      stroke("loose", [[500, 500], [520, 510.5]]),
      stroke("still", [[900, 900], [950, 950]])
    ]);
    const moved = reread(moveNodes(canvas, ["f", "loose"], 10.4, -5.6));
    expect(moved.nodes.map((n) => [n.id, n.x, n.y])).toEqual([["f", 10, -6], ["a", 30, 14]]);
    expect(readInk(moved).map((s) => [s.id, s.points])).toEqual([
      ["in", [[60, 144, 0.4], [110, 154, 0.6]]],
      ["loose", [[510, 494], [530, 504.5]]],
      ["still", [[900, 900], [950, 950]]]
    ]);
    // A stroke left alone is the same object, so the pen layer draws it as it was.
    expect(readInk(moveNodes(canvas, ["loose"], 5, 0))[2]).toBe(readInk(canvas)[2]);
  });

  it("copies, pastes, duplicates and deletes strokes by id beside the cards", () => {
    const canvas = writeInk({ nodes: [card("a", 0)], edges: [] }, [stroke("s", [[200, 0], [300, 100]]), stroke("t", [[0, 500], [10, 510]])]);
    const clip = reread(extract(canvas, ["a", "s"]));
    expect([clip.nodes.map((n) => n.id), readInk(clip).map((s) => s.id)]).toEqual([["a"], ["s"]]);

    // The piece spans x 0 to 302 and y -2 to 102, so its middle goes to (1000, 1000).
    const pasted = insert(canvas, clip, { x: 1000, y: 1000 });
    const added = readInk(pasted.canvas).filter((s) => pasted.ids.includes(s.id));
    expect(pasted.ids).toHaveLength(2);
    expect(added.map((s) => s.points)).toEqual([[[1049, 950], [1149, 1050]]]);
    expect(pasted.canvas.nodes.find((n) => pasted.ids.includes(n.id))).toMatchObject({ x: 849, y: 950 });
    expect(insert(canvas, { nodes: [], edges: [], [INK]: [stroke("only", [[0, 0], [4, 4]])] }, { x: 0, y: 0 }).ids).toHaveLength(1);

    const copy = duplicateNodes(canvas, ["t"]);
    expect(readInk(copy.canvas).map((s) => s.id)).toEqual(["s", "t", copy.ids[0]]);
    expect(readInk(copy.canvas)[2].points).toEqual([[24, 524], [34, 534]]);

    const gone = deleteNodes(canvas, ["s"]);
    expect(readInk(gone).map((s) => s.id)).toEqual(["t"]);
    expect(gone.nodes).toEqual(canvas.nodes);
  });

  it.each([
    ["sticky", { type: "text", color: "3" }],
    ["ellipse", { type: "text" }],
    ["diamond", { type: "text" }],
    ["frame", { type: "group", label: "Frame" }]
  ] as const)("keeps a new %s through a save, as a JSON Canvas node other apps can read", (kind, fields) => {
    const node = newNode(kind, { x: 0, y: 0 });
    const back = reread({ nodes: [node], edges: [] }).nodes[0];
    expect(back).toMatchObject(fields);
    expect(shapeOf(back)).toBe(kind === "frame" ? null : kind);
  });

  it("stores a background other than dots in the file, and dots as no field at all", () => {
    const grid = reread(setBackground({ nodes: [], edges: [] }, "grid"));
    expect(backgroundOf(grid)).toBe("grid");
    const dots = setBackground(grid, "dots");
    expect(serializeCanvas(dots)).not.toContain("x_aquamarine_background");
    expect(backgroundOf(dots)).toBe("dots");
  });

  it("colours the chosen cards and arrows and clears the colour with none, leaving the rest", () => {
    const canvas: Canvas = { nodes: [card("a", 0, 0, { color: "1" }), card("b", 200)], edges: [{ id: "ab", fromNode: "a", toNode: "b" }] };
    const red = recolour(canvas, ["b", "ab"], "1");
    expect([red.nodes[1].color, red.edges[0].color]).toEqual(["1", "1"]);
    const cleared = reread(recolour(red, ["a"], undefined));
    expect(cleared.nodes.map((n) => n.color)).toEqual([undefined, "1"]);
  });

  it("lines a moved card's edge or middle up with a card within reach, and leaves a move out of reach alone", () => {
    const moving = { x: 0, y: 0, width: 100, height: 50 };
    const other = { x: 300, y: 200, width: 100, height: 100 };
    // Left edges 4 apart: snapped. Middles 247 apart on y: not.
    expect(snap(moving, [other], 296, 0, 6)).toEqual({ dx: 300, dy: 0 });
    // Middle to middle: 225 + 25 = 250.
    expect(snap(moving, [other], 0, 222, 6)).toEqual({ dx: 0, dy: 225 });
    expect(snap(moving, [other], 290, 0, 6)).toEqual({ dx: 290, dy: 0 });
  });

  it("finds the nearest spot that overlaps no card, keeps a free spot as it is, and ignores frames", () => {
    const frame: CanvasNode = { id: "f", type: "group", x: -500, y: -500, width: 1000, height: 1000 };
    const free = card("new", 0, 0);
    expect(freeSpot(free, [frame])).toEqual({ x: 0, y: 0 });
    const nodes = [frame, card("a", 0, 0), card("b", 124, 0)];
    const spot = freeSpot(free, nodes);
    const placed = { ...free, ...spot };
    expect(nodes.filter((n) => n.type !== "group").some((n) => overlap(n, placed))).toBe(false);
    // One step away, not round the ring.
    expect(Math.hypot(spot.x, spot.y)).toBeLessThanOrEqual(124 * Math.SQRT2);
  });
});
