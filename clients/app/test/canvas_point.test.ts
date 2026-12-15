// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { pointSource, pointTargets } from "../src/point_context";
import { canvasPointed } from "../src/canvas/point";
import type { Canvas } from "../src/canvas/model";

const canvas: Canvas = {
  nodes: [
    { id: "a", type: "text", text: "Ship the beta", x: 0, y: 0, width: 200, height: 100 },
    { id: "b", type: "text", text: "[Buy milk](aquamarine:aquamarine/task-t1)", x: 300, y: 0, width: 200, height: 60 },
    { id: "c", type: "text", text: "Call the venue", x: 0, y: 200, width: 200, height: 100 }
  ],
  edges: []
};

// A canvas page as the shell holds it: a pane with its route, the surface,
// and its cards, the task card drawn as a record.
function mount(selected: string[]) {
  document.body.innerHTML = `
    <div data-route="page/c1"><div class="canvas-surface">
      <div class="canvas-card" data-node="a">Ship the beta</div>
      <div class="canvas-card" data-node="b"><div class="card-record" data-ref="task:t1"><span class="title">Buy milk</span></div></div>
      <div class="canvas-card" data-node="c">Call the venue</div>
    </div></div>`;
  const root = document.querySelector<HTMLElement>(".canvas-surface")!;
  onTestFinished(pointSource(root, (el) => canvasPointed(el, {
    root, canvas, selected: new Set(selected), route: "page/c1", pageId: "c1", title: "Launch board", spotAt: () => ({ x: 120.4, y: -40 })
  })));
  const card = (id: string) => root.querySelector<HTMLElement>(`[data-node="${id}"]`)!;
  const ask = (under: Element | null, focused: Element | null = null) => pointTargets({ picked: [], under, focused, route: "today" });
  return { root, card, ask };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("Ctrl+J on a canvas", () => {
  it("asks about every selected card when pressed over one of them, records by id and the rest as text", () => {
    const { card, ask } = mount(["c", "b", "a"]);
    const [pointed, ...more] = ask(card("c"));
    expect(more).toEqual([]);
    expect(pointed).toMatchObject({ label: "Ship the beta and 2 more", kind: "Canvas", anchor: '[data-node="c"]', route: "page/c1" });
    expect(pointed.context).toMatchObject({ screen: "page", page_id: "c1", task_ids: ["t1"], selection: "Ship the beta\nCall the venue" });
  });

  it("asks about one text card when it is not part of a larger selection", () => {
    const { card, ask } = mount(["b"]);
    const [pointed] = ask(card("a"));
    expect(pointed).toMatchObject({ label: "Ship the beta", anchor: '[data-node="a"]' });
    expect(pointed.context.selection).toBe("Ship the beta");
  });

  it("leaves a lone record card to the record it shows", () => {
    const { card, ask } = mount([]);
    const [pointed] = ask(card("b").querySelector(".title"));
    expect(pointed).toMatchObject({ label: "Buy milk", anchor: '[data-ref="task:t1"]' });
    expect(pointed.context).toMatchObject({ task_ids: ["t1"] });
    expect(pointed.context.selection).toBeUndefined();
  });

  it("asks about the whole canvas from an empty spot or the focused canvas, keeping the spot for the answer", () => {
    const { root, ask } = mount(["a", "c"]);
    for (const [under, focused] of [[root, null], [null, root]] as const) {
      const [pointed] = ask(under, focused);
      expect(pointed).toMatchObject({ label: "Launch board", kind: "Canvas", spot: { page: "c1", x: 120, y: -40 } });
      expect(pointed.context).toEqual({ screen: "page", page_id: "c1" });
    }
  });
});
