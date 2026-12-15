// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { InkLayer, type InkHost } from "../src/canvas/ink_layer";
import { readInk, type Stroke } from "../src/canvas/ink";
import { INK } from "../src/canvas/merge";
import type { Canvas } from "../src/canvas/model";

// jsdom has no PointerEvent; without it the events lose their pointer fields.
class FakePointer extends MouseEvent {
  pointerId: number; pointerType: string; pressure: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "mouse";
    this.pressure = init.pressure ?? 0;
  }
}

const line = (id: string, y: number): Stroke => ({ id, points: [[0, y], [100, y]], size: 4 });

function mount(start: Canvas) {
  const root = document.createElement("div");
  document.body.append(root);
  const [canvas, setCanvas] = createSignal(start);
  const commits: Canvas[] = [];
  const drawing: boolean[] = [];
  // What the surface's own pointer handling sees.
  const surface: string[] = [];
  root.addEventListener("pointerdown", (e) => surface.push((e as unknown as FakePointer).pointerType));
  root.addEventListener("dblclick", () => surface.push("dblclick"));
  const host: InkHost = {
    view: () => ({ x: 0, y: 0, zoom: 2 }),
    toCanvas: (x, y) => ({ x: x / 2, y: y / 2 }),
    root,
    get canvas() { return canvas(); },
    commit(next) { commits.push(next); setCanvas(next); },
    readOnly: false,
    setDrawing: (on) => drawing.push(on)
  };
  const dispose = render(() => <InkLayer slot={host} />, root);
  const send = (type: string, init: PointerEventInit) => root.dispatchEvent(new FakePointer(type, { bubbles: true, cancelable: true, ...init }));
  const press = (key: string) => root.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  cleanups.push(() => { dispose(); root.remove(); });
  const card = root.appendChild(document.createElement("div"));
  const dblclick = () => card.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  return { commits, drawing, surface, send, press, dblclick };
}

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

describe("the canvas ink layer", () => {
  it("keeps a double-click from the surface while the pen or eraser is on, so it opens or adds no card", () => {
    const { surface, press, dblclick } = mount({ nodes: [], edges: [] });
    dblclick();
    expect(surface).toEqual(["dblclick"]);
    press("p");
    dblclick();
    press("e");
    dblclick();
    expect(surface).toEqual(["dblclick"]);
    press("Escape");
    dblclick();
    expect(surface).toEqual(["dblclick", "dblclick"]);
  });

  it("saves a pen stroke as one change, beside the cards, without the surface seeing the pen", () => {
    const card = { id: "a", type: "text" as const, text: "Hi", x: 0, y: 0, width: 10, height: 10 };
    const { commits, drawing, surface, send } = mount({ nodes: [card], edges: [] });
    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.4, button: 0, buttons: 1 });
    send("pointermove", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10, pressure: 0.6, buttons: 1 });
    send("pointermove", { pointerType: "pen", pointerId: 7, clientX: 50, clientY: 20, pressure: 0.6, buttons: 1 });
    expect(commits).toHaveLength(0);
    send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 50, clientY: 20 });

    expect(surface).toEqual([]);
    expect(drawing).toEqual([true, false]);
    expect(commits).toHaveLength(1);
    expect(commits[0].nodes).toEqual([card]);
    expect(readInk(commits[0])).toEqual([{ id: expect.any(String), points: [[5, 5, 0.4], [15, 5, 0.6], [25, 10, 0.6]], size: 4, pen: true }]);
  });

  it("leaves touch to the surface, and a mouse too until P or E picks a tool", () => {
    const { commits, surface, send, press } = mount({ nodes: [], edges: [] });
    send("pointerdown", { pointerType: "touch", pointerId: 2, clientX: 10, clientY: 10 });
    send("pointerup", { pointerType: "touch", pointerId: 2, clientX: 10, clientY: 10 });
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
    send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10 });
    expect(surface).toEqual(["touch", "mouse"]);
    expect(commits).toHaveLength(0);

    press("p");
    send("pointerdown", { pointerType: "touch", pointerId: 3, clientX: 10, clientY: 10 });
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
    send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10 });
    expect(surface).toEqual(["touch", "mouse", "touch"]);
    expect(readInk(commits.at(-1)!)).toEqual([{ id: expect.any(String), points: [[5, 5]], size: 4 }]);
  });

  it("removes every stroke one eraser press crosses in one change, and keeps the rest", () => {
    const { commits, send, press } = mount({ nodes: [], edges: [], [INK]: [line("top", 0), line("middle", 50), line("bottom", 100)] });
    press("e");
    // Down through the top and middle lines, in screen pixels at zoom 2.
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 100, clientY: -10, button: 0, buttons: 1 });
    send("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 60, buttons: 1 });
    send("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 120, buttons: 1 });
    expect(commits).toHaveLength(0);
    send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 120 });

    expect(commits).toHaveLength(1);
    expect(readInk(commits[0]).map((s) => s.id)).toEqual(["bottom"]);
  });
});
