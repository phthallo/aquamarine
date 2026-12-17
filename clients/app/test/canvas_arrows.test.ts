import { describe, expect, it } from "vitest";
import { moveEnd, putArrow } from "../src/canvas/arrows";
import { deleteNodes, duplicateNodes } from "../src/canvas/edit";
import { snapEnd } from "../src/canvas/edges";
import type { Canvas, CanvasNode, FreeArrow } from "../src/canvas/model";

const card = (id: string, x: number, y = 0, extra: Partial<CanvasNode> = {}): CanvasNode =>
  ({ id, type: "text", text: id, x, y, width: 100, height: 100, ...extra }) as CanvasNode;

describe("canvas arrows", () => {
  // A at 0..100, B at 300..400, both 0..100 high; reach 16.
  const nodes = [card("A", 0), card("B", 300), card("G", 150, -50, { type: "group", width: 400, height: 300 })];
  it.each([
    ["inside a card, leaving the side to the routing", { x: 380, y: 50 }, undefined, { node: "B" }],
    ["10 outside a card's left side", { x: 290, y: 50 }, undefined, { node: "B", side: "left" }],
    ["just past reach", { x: 283, y: 50 }, undefined, null],
    ["inside a group only", { x: 200, y: 200 }, undefined, null],
    ["near the card at the other end", { x: 110, y: 50 }, "A", null],
    ["inside the card at the other end", { x: 50, y: 10 }, "A", { node: "A" }]
  ])("snaps an end dropped %s", (_, p, skip, expected) => {
    expect(snapEnd(nodes, p, 16, skip)).toEqual(expected);
  });

  it("snaps to the card drawn on top where cards overlap", () => {
    expect(snapEnd([card("A", 0), card("B", 50)], { x: 75, y: 50 }, 16)?.node).toBe("B");
  });

  it("moves a detached edge to the free list and back, keeping its id and label", () => {
    const canvas: Canvas = { nodes: [card("A", 0), card("B", 300)], edges: [{ id: "e1", fromNode: "A", toNode: "B", label: "then" }, { id: "e2", fromNode: "B", toNode: "A" }] };
    const freed = putArrow(canvas, moveEnd(canvas.edges[0]!, "to", { point: [200.4, 49.6] })!);
    expect(freed.edges.map((e) => e.id)).toEqual(["e2"]);
    expect(freed.x_aquamarine_arrows).toEqual([{ id: "e1", fromNode: "A", label: "then", to: [200, 50] }]);
    const back = putArrow(freed, moveEnd((freed.x_aquamarine_arrows as FreeArrow[])[0]!, "to", { node: "B", side: "left" })!);
    expect(back.x_aquamarine_arrows).toBeUndefined();
    expect(back.edges).toEqual([{ id: "e2", fromNode: "B", toNode: "A" }, { id: "e1", fromNode: "A", label: "then", toNode: "B", toSide: "left" }]);
    expect(moveEnd(back.edges[0]!, "to", { node: "B" })).toBeNull();
  });

  it("duplicates a card with its free arrows moved alongside, and deletes them with the card", () => {
    const canvas: Canvas = { nodes: [card("A", 0)], edges: [], x_aquamarine_arrows: [{ id: "f", fromNode: "A", to: [200, 50] }] };
    const copy = duplicateNodes(canvas, ["A"]);
    const arrows = copy.canvas.x_aquamarine_arrows as FreeArrow[];
    const twin = copy.canvas.nodes.find((n) => n.id !== "A")!;
    expect(arrows).toHaveLength(2);
    expect(arrows[1]).toMatchObject({ fromNode: twin.id, to: [200 + twin.x, 50 + twin.y] });
    expect(arrows[1]!.id).not.toBe("f");
    expect(deleteNodes(canvas, ["A"]).x_aquamarine_arrows).toBeUndefined();
  });
});
