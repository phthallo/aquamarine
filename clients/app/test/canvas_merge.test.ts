import { describe, expect, it } from "vitest";
import { mergeCanvas } from "../src/canvas/merge";
import { canvasProblem, parseCanvas, serializeCanvas, type Canvas, type CanvasNode } from "../src/canvas/model";

const card = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "text", text: id, x: 0, y: 0, width: 200, height: 100, ...extra }) as CanvasNode;
const edge = (id: string, fromNode: string, toNode: string) => ({ id, fromNode, toNode });
const file = (c: Partial<Canvas>) => serializeCanvas({ nodes: [], edges: [], ...c } as Canvas);
const BASE = file({ nodes: [card("a"), card("b"), card("c")], edges: [edge("ab", "a", "b"), edge("bc", "b", "c")] });

const merged = (mine: Partial<Canvas>, theirs: Partial<Canvas>, base = BASE) => {
  const out = mergeCanvas(base, file(mine), file(theirs));
  expect(out == null ? "not merged" : canvasProblem(out)).toBeNull();
  return parseCanvas(out!)!;
};
const brief = (c: Canvas) => c.nodes.map((n) => `${n.id}@${n.x},${n.y}${n.type === "text" ? `:${n.text}` : ""}`);

describe("canvas merge", () => {
  it.each([
    ["moves of two cards", { nodes: [card("a", { x: 10 }), card("b"), card("c")] }, { nodes: [card("a"), card("b", { y: 20 }), card("c")] }, ["a@10,0:a", "b@0,20:b", "c@0,0:c"]],
    ["moves of one card on both, each in one direction", { nodes: [card("a", { x: 10 }), card("b"), card("c")] }, { nodes: [card("a", { y: 20 }), card("b"), card("c")] }, ["a@10,20:a", "b@0,0:b", "c@0,0:c"]],
    ["moves of one card to two places", { nodes: [card("a", { x: 10 }), card("b"), card("c")] }, { nodes: [card("a", { x: 99 }), card("b"), card("c")] }, ["a@10,0:a", "b@0,0:b", "c@0,0:c"]],
    ["a move here of a card deleted there", { nodes: [card("a", { x: 10 }), card("b"), card("c")] }, { nodes: [card("b"), card("c")] }, ["b@0,0:b", "c@0,0:c", "a@10,0:a"]],
    ["a delete here of a card moved there", { nodes: [card("b"), card("c")] }, { nodes: [card("a", { x: 10 }), card("b"), card("c")] }, ["a@10,0:a", "b@0,0:b", "c@0,0:c"]],
    ["a delete here of a card left alone there", { nodes: [card("b"), card("c")] }, { nodes: [card("a"), card("b"), card("c")] }, ["b@0,0:b", "c@0,0:c"]],
    ["a card added on each side", { nodes: [card("a"), card("b"), card("c"), card("m")] }, { nodes: [card("a"), card("b"), card("c"), card("t")] }, ["a@0,0:a", "b@0,0:b", "c@0,0:c", "t@0,0:t", "m@0,0:m"]],
    ["the text of one card on both", { nodes: [card("a", { text: "mine" }), card("b"), card("c")] }, { nodes: [card("a", { text: "theirs", x: 5 }), card("b"), card("c")] }, ["a@5,0:mine", "b@0,0:b", "c@0,0:c", "a-theirs@245,0:theirs"]],
    ["the text of one card on one side", { nodes: [card("a", { text: "mine" }), card("b"), card("c")] }, { nodes: [card("a", { x: 5 }), card("b"), card("c")] }, ["a@5,0:mine", "b@0,0:b", "c@0,0:c"]]
  ])("merges %s", (_, mine, theirs, nodes) => {
    expect(brief(merged(mine, theirs))).toEqual(nodes);
  });

  it("drops an edge whose card was deleted on the other side and keeps both sides' new edges", () => {
    const out = merged(
      { nodes: [card("a"), card("b"), card("c")], edges: [edge("ab", "a", "b"), edge("bc", "b", "c"), edge("ca", "c", "a")] },
      { nodes: [card("b"), card("c")], edges: [edge("bc", "b", "c"), edge("cb", "c", "b")] }
    );
    expect(brief(out)).toEqual(["b@0,0:b", "c@0,0:c"]);
    expect(out.edges.map((e) => e.id)).toEqual(["bc", "cb"]);
  });

  it("merges an arrow detached here with its label changed there, and drops a free arrow whose card was deleted there", () => {
    const out = merged(
      { nodes: [card("a"), card("b"), card("c")], edges: [edge("bc", "b", "c")], x_aquamarine_arrows: [{ id: "ab", fromNode: "a", to: [500, 40] }, { id: "cf", fromNode: "c", to: [9, 9] }] },
      { nodes: [card("a"), card("b")], edges: [{ ...edge("ab", "a", "b"), label: "then" }] }
    );
    expect(out.edges).toEqual([]);
    expect(out.x_aquamarine_arrows).toEqual([{ id: "ab", fromNode: "a", to: [500, 40], label: "then" }]);
  });

  it("keeps fields it does not know and merges ink stroke by stroke", () => {
    const base = file({ nodes: [card("a")], x_aquamarine_ink: [{ id: "s1", points: [0, 0] }], metadata: { v: 1 } });
    const out = merged(
      { nodes: [card("a", { x_plugin: "mine" })], x_aquamarine_ink: [{ id: "s1", points: [0, 0] }, { id: "s2", points: [1, 1] }], metadata: { v: 1 } },
      { nodes: [card("a")], x_aquamarine_ink: [{ id: "s3", points: [2, 2] }], metadata: { v: 2 } },
      base
    );
    expect(out.nodes[0].x_plugin).toBe("mine");
    expect(out.metadata).toEqual({ v: 2 });
    expect((out.x_aquamarine_ink as { id: string }[]).map((s) => s.id)).toEqual(["s3", "s2"]);
  });

  it("gives the same body when merged again against the same server body, as a resend after a 409 does", () => {
    const theirs = file({ nodes: [card("a", { text: "theirs" }), card("b"), card("c")], edges: [edge("ab", "a", "b"), edge("bc", "b", "c")] });
    const once = mergeCanvas(BASE, file({ nodes: [card("a", { text: "mine" }), card("b"), card("c", { x: 3 })], edges: [edge("bc", "b", "c")] }), theirs)!;
    expect(mergeCanvas(theirs, once, theirs)).toBe(once);
  });

  it("takes fields the server put in name order as unchanged", () => {
    const sorted = (c: Record<string, unknown>) => Object.fromEntries(Object.entries(c).sort(([a], [b]) => a.localeCompare(b)));
    const theirs = JSON.stringify({ edges: [edge("ab", "a", "b"), edge("bc", "b", "c")].map(sorted), nodes: [card("a"), card("b"), card("c")].map(sorted) });
    const out = parseCanvas(mergeCanvas(BASE, file({ nodes: [card("a", { x: 10 }), card("b")], edges: [edge("ab", "a", "b")] }), theirs)!)!;
    expect(brief(out)).toEqual(["a@10,0:a", "b@0,0:b"]);
  });

  it("does not merge when a side is not a canvas", () => {
    expect(mergeCanvas(BASE, "{", BASE)).toBeNull();
  });
});
