import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import Surface, { type InkSlot } from "../src/canvas/surface";
import { InkLayer } from "../src/canvas/ink_layer";
import { HOLD_MS as PRESS_MS } from "../src/ui/press";
import { PEN_NEAR_MS } from "../src/canvas/touch";
import { readInk, writeInk } from "../src/canvas/ink";
import { parseCanvas, serializeCanvas, type Canvas, type CanvasNode } from "../src/canvas/model";
import { allArrows, freeArrows } from "../src/canvas/arrows";

const card = (id: string, x: number, y = 0, extra: Partial<CanvasNode> = {}): CanvasNode =>
  ({ id, type: "text", text: `Card ${id}`, x, y, width: 100, height: 100, ...extra }) as CanvasNode;

// jsdom lays nothing out: the surface is 800×600 at the top left of the window.
function mount(canvas: Canvas, ink?: (slot: InkSlot) => void, viewKey?: string, cardBody?: (node: CanvasNode) => JSX.Element, rect = new DOMRect(0, 0, 800, 600)) {
  const proto = HTMLElement.prototype as unknown as { getBoundingClientRect?: () => DOMRect };
  proto.getBoundingClientRect = () => rect;
  onTestFinished(() => { delete proto.getBoundingClientRect; });
  const bodies: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const [body, setBody] = createSignal(serializeCanvas(canvas));
  const dispose = render(() => <Surface body={body()} onBody={(b) => bodies.push(b)} ink={ink && ((slot) => { ink(slot); return null; })} viewKey={viewKey} card={cardBody} />, host);
  onTestFinished(() => { dispose(); host.remove(); });
  const surface = host.querySelector<HTMLElement>(".canvas-surface")!;
  const key = (key: string, opts: KeyboardEventInit = {}) => surface.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts }));
  const saved = () => parseCanvas(bodies.at(-1)!)!;
  const cards = () => [...host.querySelectorAll<HTMLElement>(".canvas-card")];
  // Cards in the page and not hidden.
  const shown = () => cards().filter((c) => c.style.display !== "none").map((c) => c.dataset.node);
  const mounted = () => cards().map((c) => c.dataset.node);
  // A body from sync or another tab.
  const remote = (next: Canvas) => setBody(serializeCanvas(next));
  return { surface, key, saved, shown, mounted, bodies, remote };
}

afterEach(() => document.getElementById("note")?.remove());

// The canvas menu's item with that label, once the menu has opened.
const menuItem = (label: string) =>
  vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((el) => el.textContent?.startsWith(label)) ?? Promise.reject(new Error(`no ${label}`)));
const choose = (item: HTMLElement) => {
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  item.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
};

// One finger on the surface: jsdom has no PointerEvent or layout, so the
// finger is a MouseEvent with touch fields, the clock is set by hand and the
// point under the finger is `under`.
function finger(surface: HTMLElement) {
  let now = 0;
  let under: Element = surface;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
  doc.elementFromPoint = () => under;
  onTestFinished(() => { vi.restoreAllMocks(); delete doc.elementFromPoint; });
  const send = (type: string, x: number, y: number) => {
    const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperties(e, { pointerType: { value: "touch" }, pointerId: { value: 7 } });
    // Later events go to the surface, which captures the pointer.
    (type === "pointerdown" ? under : surface).dispatchEvent(e);
  };
  return {
    on(id: string) { under = surface.querySelector(`[data-node="${id}"]`)!; },
    at(ms: number) { now = ms; },
    down: (x: number, y: number) => send("pointerdown", x, y),
    move: (x: number, y: number) => send("pointermove", x, y),
    up: (x: number, y: number) => send("pointerup", x, y)
  };
}

// The view, from the world's transform.
function view(surface: HTMLElement) {
  const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([\d.e-]+)\)/.exec(surface.querySelector<HTMLElement>(".canvas-world")!.style.transform)!;
  return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
}
const selectedIds = (surface: HTMLElement) => [...surface.querySelectorAll<HTMLElement>(".canvas-card.selected")].map((c) => c.dataset.node);

// A mouse or pen on empty space of the surface, as MouseEvents with pointer fields.
function pointer(surface: HTMLElement, type: "mouse" | "pen") {
  let button = 0;
  const send = (kind: string, x: number, y: number, opts: { button?: number; shiftKey?: boolean; on?: Element } = {}) => {
    const e = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: x, clientY: y, button, shiftKey: !!opts.shiftKey });
    Object.defineProperties(e, { pointerType: { value: type }, pointerId: { value: 3 } });
    (opts.on ?? surface).dispatchEvent(e);
  };
  return {
    down: (x: number, y: number, opts: { button?: number; shiftKey?: boolean; on?: Element } = {}) => { button = opts.button ?? 0; send("pointerdown", x, y, opts); },
    move: (x: number, y: number) => send("pointermove", x, y),
    up: (x: number, y: number) => send("pointerup", x, y)
  };
}

describe("canvas surface", () => {
  it("shows only the cards in view and a quarter screen around it, in full once zoomed in, keeping the others mounted but hidden", () => {
    const { key, shown, mounted, surface } = mount({ nodes: [card("L", 0), card("M", 1000), card("R", 2000)], edges: [] });
    // Fitted: all three, as titles at about a third.
    expect(shown()).toEqual(["L", "M", "R"]);
    expect(surface.querySelector(".canvas-card-text")).toBeNull();
    const elements = [...surface.querySelectorAll(".canvas-card")];
    for (let i = 0; i < 4; i++) key("+");
    expect(shown()).toEqual(["M"]);
    expect(surface.querySelector('[data-node="M"] .canvas-card-text')?.textContent).toBe("Card M");
    // Zooming back out shows the same elements again, not new ones.
    for (let i = 0; i < 4; i++) key("-");
    expect(mounted()).toEqual(["L", "M", "R"]);
    expect([...surface.querySelectorAll(".canvas-card")]).toEqual(elements);
  });

  it("never hides the selected card, and hides an arrow only when both its cards are hidden", () => {
    const { key, shown, surface } = mount({ nodes: [card("L", 0), card("M", 1000), card("R", 2000)], edges: [{ id: "e1", fromNode: "L", toNode: "M" }, { id: "e2", fromNode: "L", toNode: "R" }] });
    const l = surface.querySelector('[data-node="L"]')!;
    for (const type of ["pointerdown", "pointerup"]) l.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    for (let i = 0; i < 4; i++) key("+");
    expect(shown()).toEqual(["L", "M"]);
    const hidden = (id: string) => surface.querySelector<SVGElement>(`[data-edge="${id}"]`)!.style.display === "none";
    expect([hidden("e1"), hidden("e2")]).toEqual([false, false]);
    key("Escape");
    expect(shown()).toEqual(["M"]);
    expect([hidden("e1"), hidden("e2")]).toEqual([false, true]);
  });

  it("opens a canvas again at its last view, as after the list view, and fits one opened for the first time", () => {
    const board: Canvas = { nodes: [card("L", 0), card("R", 2000)], edges: [] };
    const world = (surface: HTMLElement) => surface.querySelector<HTMLElement>(".canvas-world")?.style.transform;
    const first = mount(board, undefined, "board");
    const fitted = world(first.surface);
    first.key("+");
    first.key("+");
    const zoomed = world(first.surface);
    expect(zoomed).not.toBe(fitted);
    expect(world(mount(board, undefined, "board").surface)).toBe(zoomed);
    expect(world(mount(board, undefined, "another board").surface)).toBe(fitted);
  });

  it("keeps a zoom made before the surface had a size instead of fitting the canvas once the size arrives", () => {
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { resized = cb; }
      observe() {}
      disconnect() {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const board: Canvas = { nodes: [card("L", 0), card("R", 2000)], edges: [] };
    const rect = new DOMRect(0, 0, 0, 0);
    const { surface, key } = mount(board, undefined, undefined, undefined, rect);
    const world = () => surface.querySelector<HTMLElement>(".canvas-world")?.style.transform;
    key("+");
    const zoomed = world();
    rect.width = 800;
    rect.height = 600;
    resized();
    expect(world()).toBe(zoomed);
  });

  it("adds an empty text card in the middle of an empty canvas from its Add button, being edited, and Escape stops editing", () => {
    const { surface, saved, shown } = mount({ nodes: [], edges: [] });
    const button = [...surface.querySelectorAll<HTMLButtonElement>(".canvas-empty button")].find((b) => b.textContent === "Add text card")!;
    button.focus();
    button.click();
    expect(saved().nodes).toMatchObject([{ type: "text", text: "", x: -120, y: -60, width: 240, height: 120 }]);
    expect(shown()).toHaveLength(1);
    expect(surface.querySelector(".canvas-card.editing")).not.toBeNull();
    expect(surface.querySelector(".canvas-empty")).toBeNull();
    // The button is gone, so Escape goes wherever focus was left.
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(surface.querySelector(".canvas-card.editing")).toBeNull();
  });

  it("puts each new card from the toolbar's Add in the middle, or beside the cards already there", () => {
    let slot!: InkSlot;
    const { saved } = mount({ nodes: [], edges: [] }, (s) => { slot = s; });
    slot.addText(); slot.addNew("sticky"); slot.addNew("ellipse");
    const nodes = saved().nodes;
    expect([nodes[0].x, nodes[0].y]).toEqual([-120, -60]);
    const apart = nodes.every((a, i) => nodes.every((b, j) => i === j || a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height));
    expect(apart).toBe(true);
  });

  it("opens the card menu on a right-click, and deletes the card from it", async () => {
    const { surface, saved } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    surface.querySelector('[data-node="A"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }));
    const item = await menuItem("Delete");
    choose(item);
    await vi.waitFor(() => expect(saved().nodes.map((n) => n.id)).toEqual(["B"]));
  });

  it("opens the menu when a finger holds still on a card and lifts, but not after the held card was dragged", async () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    const f = finger(surface);
    f.on("A");
    f.down(400, 300);
    f.at(PRESS_MS + 10);
    f.move(400, 300);
    f.up(400, 300);
    expect((await menuItem("Duplicate")).textContent).toContain("Duplicate");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    document.querySelectorAll('[role="menu"]').forEach((m) => m.remove());
    f.at(5000);
    f.down(400, 300);
    f.at(5000 + PRESS_MS + 10);
    f.move(460, 330);
    f.up(460, 330);
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("stops editing a card that a body from elsewhere deletes", () => {
    let slot!: InkSlot;
    const { surface, remote, key } = mount({ nodes: [card("A", 400)], edges: [] }, (s) => { slot = s; });
    slot.addText();
    expect(surface.querySelector(".canvas-card.editing")).not.toBeNull();
    remote({ nodes: [card("A", 400, 0, { text: "Renamed elsewhere" } as Partial<CanvasNode>)], edges: [] });
    expect(surface.querySelectorAll(".canvas-card")).toHaveLength(1);
    // With nothing being edited, Escape clears the selection at once.
    key("Tab");
    key("Escape");
    expect(surface.querySelector(".canvas-card.selected")).toBeNull();
  });

  it("tints a card with a hex colour from that colour", () => {
    const { surface } = mount({ nodes: [card("A", 0, 0, { color: "#3366ff" })], edges: [] });
    expect(surface.querySelector<HTMLElement>('[data-node="A"]')!.style.getPropertyValue("--canvas-tint")).toBe("#3366ff");
  });

  it("opens an arrow's label field on its bend", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300, 200)], edges: [{ id: "e1", fromNode: "A", fromSide: "right", toNode: "B" }] });
    surface.querySelector(".canvas-edge polyline.hit")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const field = surface.querySelector<HTMLInputElement>('input[aria-label="Arrow label"]')!;
    expect([field.style.left, field.style.top]).toEqual(["350px", "50px"]);
  });

  it("leaves an arrow dropped on empty space with a free end, and snaps an end dropped just outside a card to it, keeping the arrow's id", () => {
    const { surface, saved } = mount({ nodes: [card("A", 0), card("B", 400)], edges: [] });
    const v = view(surface);
    const screen = (x: number, y: number) => [v.x + x * v.zoom, v.y + y * v.zoom] as const;
    const send = (on: Element, type: string, [x, y]: readonly [number, number]) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerType: { value: "mouse" }, pointerId: { value: 1 } });
      on.dispatchEvent(e);
    };
    const a = surface.querySelector('[data-node="A"]')!;
    send(a, "pointerdown", screen(50, 50));
    send(surface, "pointerup", screen(50, 50));
    send(a.querySelector('[data-handle="right"]')!, "pointerdown", screen(100, 50));
    send(surface, "pointermove", screen(250, 300));
    send(surface, "pointerup", screen(250, 300));
    const [free] = saved().x_aquamarine_arrows as { id: string }[];
    expect(saved().edges).toEqual([]);
    expect(free).toEqual({ id: free!.id, fromNode: "A", fromSide: "right", to: [250, 300] });

    // The arrow is selected after the drop, so its far end has a handle.
    const end = surface.querySelector(`[data-arrow="${free!.id}"][data-handle="to"]`)!;
    send(end, "pointerdown", screen(250, 300));
    send(surface, "pointermove", screen(390, 50));
    send(surface, "pointerup", screen(390, 50));
    expect(saved().x_aquamarine_arrows).toBeUndefined();
    expect(saved().edges).toEqual([{ id: free!.id, fromNode: "A", fromSide: "right", toNode: "B", toSide: "left" }]);
  });

  it("selects a free arrow whose point a box covers, and moves its point with the cards", () => {
    const { surface, saved } = mount({ nodes: [card("A", 0), card("B", 600)], edges: [], x_aquamarine_arrows: [{ id: "f", fromNode: "B", to: [200, 50] }] });
    const v = view(surface);
    const screen = (x: number, y: number) => [v.x + x * v.zoom, v.y + y * v.zoom] as const;
    const m = pointer(surface, "mouse");
    m.down(...screen(-20, -20));
    m.move(...screen(250, 120));
    m.up(...screen(250, 120));
    for (const _ of [0, 1]) surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(saved().nodes.map((n) => [n.id, n.x])).toEqual([["A", 16], ["B", 600]]);
    expect(saved().x_aquamarine_arrows).toEqual([{ id: "f", fromNode: "B", to: [216, 50] }]);
  });

  it("takes Tab from a focused card to the next card", async () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    const at = (id: string) => surface.querySelector<HTMLElement>(`[data-node="${id}"]`)!;
    at("A").focus();
    at("A").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    at("A").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(document.activeElement).toBe(at("B"));
  });

  it("leaves Escape in the Add shape picker to the picker, keeping the selection and the focus off the surface", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => <Surface body={serializeCanvas({ nodes: [card("A", 0)], edges: [] })} onBody={() => {}} ink={(slot) => <InkLayer slot={slot} />} />, host);
    onTestFinished(() => { dispose(); host.remove(); });
    const surface = host.querySelector<HTMLElement>(".canvas-surface")!;
    surface.focus();
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    await Promise.resolve();
    const selected = () => surface.querySelector('[data-node="A"]')!.classList.contains("selected");
    expect(selected()).toBe(true);
    host.querySelector<HTMLElement>('[aria-label="Add shape"]')!.click();
    await new Promise((r) => setTimeout(r, 0));
    const rectangle = document.querySelector<HTMLElement>('[aria-label="Rectangle"]')!;
    rectangle.focus();
    rectangle.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(document.activeElement).not.toBe(surface);
    expect(selected()).toBe(true);
  });

  it("lets Shift+Tab leave the canvas before the first card", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    const tab = (shiftKey = false) => {
      const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      surface.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect([tab(), tab()]).toEqual([true, true]);
    expect([tab(true), tab(true)]).toEqual([true, false]);
  });

  it("takes Tab past the last card to the canvas's zoom controls, and the browser's Tab on from there", () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    for (let i = 0; i < 2; i++) surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Zoom out");
    // The surface leaves Tab on its own controls to the browser.
    const e = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it("takes Tab on an empty canvas to its Add text card, and the browser's Tab on from there", () => {
    const { surface } = mount({ nodes: [], edges: [] });
    surface.focus();
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement?.textContent).toBe("Add text card");
    const e = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it("reaches a group with Tab before the cards inside it", () => {
    const group = card("G", -24, -24, { type: "group", label: "Trip", width: 448, height: 148 } as Partial<CanvasNode>);
    const { surface } = mount({ nodes: [group, card("A", 0), card("B", 300)], edges: [] });
    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      order.push([...surface.querySelectorAll<HTMLElement>(".canvas-card.selected")].map((el) => el.dataset.node).join());
    }
    expect(order).toEqual(["G", "A", "B"]);
  });

  it("connects two cards from the keyboard with C, picking the target with Tab, and names the arrow on both cards", () => {
    const { key, saved, surface } = mount({ nodes: [card("A", 0), card("B", 300), card("C", 600)], edges: [] });
    const describedBy = (id: string) => surface.querySelector(`[data-node="${id}"]`)!.getAttribute("aria-description");
    key("Tab");
    key("c");
    key("Escape");
    expect(surface.querySelector(".canvas-card.target")).toBeNull();
    key("c");
    key("Tab");
    expect(surface.querySelector<HTMLElement>(".canvas-card.target")!.dataset.node).toBe("C");
    key("Enter");
    expect(saved().edges.map((e) => [e.fromNode, e.toNode])).toEqual([["A", "C"]]);
    expect(describedBy("A")).toBe("Arrow to Card C.");
    expect(describedBy("C")).toBe("Arrow from Card A.");
    // The new arrow is selected, and Enter starts its label.
    key("Enter");
    const field = surface.querySelector<HTMLInputElement>(".canvas-edge-input")!;
    field.value = "next";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(saved().edges.map((e) => e.label)).toEqual(["next"]);
    expect(document.activeElement).toBe(surface);
  });

  it("paints the rectangles of a canvas that opens fitted below the title zoom", () => {
    const filled: number[][] = [];
    const ctx = { setTransform() {}, clearRect() {}, strokeRect() {}, setLineDash() {}, fillRect: (...r: number[]) => filled.push(r), fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1 };
    const proto = HTMLCanvasElement.prototype as unknown as { getContext: () => unknown };
    const own = proto.getContext;
    proto.getContext = () => ctx;
    onTestFinished(() => { proto.getContext = own; });
    mount({ nodes: [card("A", 0), card("B", 10000)], edges: [] });
    expect(filled).toEqual([[0, 0, 100, 100], [10000, 0, 100, 100]]);
  });

  it("draws every card as a rectangle in one 2D canvas when zoomed far out, with none in the page", () => {
    const { key, shown, surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    for (let i = 0; i < 12; i++) key("-");
    expect(shown()).toEqual([]);
    expect(surface.querySelector("canvas.canvas-rects")).not.toBeNull();
  });

  it("selects cards with Tab in reading order and moves them with the arrows, by 64 with Shift", () => {
    const { key, saved } = mount({ nodes: [card("B", 300), card("A", 0)], edges: [] });
    key("Tab");
    key("ArrowRight");
    key("ArrowDown", { shiftKey: true });
    expect(saved().nodes.map((n) => [n.id, n.x, n.y])).toEqual([["B", 300, 0], ["A", 8, 64]]);
    // A now reads after B.
    key("Tab", { shiftKey: true });
    key("ArrowLeft");
    expect(saved().nodes.map((n) => [n.id, n.x])).toEqual([["B", 292], ["A", 8]]);
  });

  it("deletes a card with its arrows, and Undo puts both back in place without undoing later changes", () => {
    const { key, saved } = mount({
      nodes: [card("A", 0), card("B", 300), card("C", 600)],
      edges: [{ id: "e1", fromNode: "A", toNode: "B" }, { id: "e2", fromNode: "B", toNode: "C" }]
    });
    key("Tab");
    key("Tab");
    key("Delete");
    expect(saved().nodes.map((n) => n.id)).toEqual(["A", "C"]);
    expect(saved().edges).toEqual([]);
    // A later move of another card stays after Undo.
    key("Tab");
    key("ArrowDown");
    const undo = [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!;
    undo.click();
    expect(saved().nodes.map((n) => [n.id, n.y])).toEqual([["A", 8], ["B", 0], ["C", 0]]);
    expect(saved().edges.map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  it("duplicates the selection with the arrows between its cards, and Ctrl+Z takes the copies away", () => {
    const start: Canvas = { nodes: [card("A", 0), card("B", 300)], edges: [{ id: "e1", fromNode: "A", toNode: "B" }] };
    const { key, saved, bodies, surface } = mount(start);
    const click = (id: string, shiftKey = false) => {
      const el = surface.querySelector(`[data-node="${id}"]`)!;
      for (const type of ["pointerdown", "pointerup"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, shiftKey, button: 0 }));
    };
    click("A");
    click("B", true);
    key("d", { ctrlKey: true });
    const copy = saved();
    expect(copy.nodes.map((n) => [(n as { text: string }).text, n.x, n.y])).toEqual([["Card A", 0, 0], ["Card B", 300, 0], ["Card A", 24, 24], ["Card B", 324, 24]]);
    const ids = copy.nodes.map((n) => n.id);
    expect(copy.edges.map((e) => [ids.indexOf(e.fromNode), ids.indexOf(e.toNode)])).toEqual([[0, 1], [2, 3]]);
    key("z", { ctrlKey: true });
    expect(bodies.at(-1)).toBe(serializeCanvas(start));
  });

  it("starts an empty text card where empty space is double-clicked, editing it, and Escape stops editing", () => {
    const { surface, saved } = mount({ nodes: [card("A", 0)], edges: [] });
    // Fitted at zoom 1 with A's centre in the middle: (400, 300) on screen is (50, 50) on the canvas.
    surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 400, clientY: 400 }));
    const made = saved().nodes[1];
    expect(made).toMatchObject({ type: "text", text: "", x: -70, y: 90, width: 240, height: 120 });
    const el = surface.querySelector<HTMLElement>(`[data-node="${made.id}"]`)!;
    expect(el.classList.contains("editing")).toBe(true);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(el.classList.contains("editing")).toBe(false);
  });

  it("edits the card under a double-click that pointer capture aimed at the surface, adding no card", () => {
    const { surface, saved, bodies } = mount({ nodes: [card("A", 0)], edges: [] });
    const el = surface.querySelector<HTMLElement>('[data-node="A"]')!;
    // jsdom has no hit testing; a browser finds the card under the pointer.
    const doc = document as { elementFromPoint?: (x: number, y: number) => Element | null };
    doc.elementFromPoint = () => el;
    onTestFinished(() => { delete doc.elementFromPoint; });
    surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 400, clientY: 300 }));
    expect(el.classList.contains("editing")).toBe(true);
    expect(bodies.length ? saved().nodes.length : 1).toBe(1);
  });

  it("starts no text card when empty space is double-tapped", () => {
    const { surface, bodies } = mount({ nodes: [card("A", 0)], edges: [] });
    const f = finger(surface);
    for (const ms of [0, 150]) {
      f.at(ms);
      f.down(400, 400);
      f.up(400, 400);
    }
    surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 400, clientY: 400 }));
    expect(bodies).toEqual([]);
  });

  it("selects a card with a tap and starts editing it with a second tap", () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    const f = finger(surface);
    f.on("A");
    f.down(400, 300);
    f.up(400, 300);
    const el = () => surface.querySelector<HTMLElement>('[data-node="A"]')!;
    expect([el().classList.contains("selected"), el().classList.contains("editing")]).toEqual([true, false]);
    f.at(1000);
    f.down(400, 300);
    f.up(400, 300);
    expect(el().classList.contains("editing")).toBe(true);
  });

  it("moves a card pressed on its title link once the pointer moves, keeps a still press a click, and stops the browser's own drag", () => {
    const title = (n: CanvasNode) => <a href={`#/task/${n.id}`} data-canvas-live>{`Task ${n.id}`}</a>;
    const { surface, key, saved, bodies } = mount({ nodes: [card("A", 0), card("B", 0, 200)], edges: [] }, undefined, undefined, title);
    for (let i = 0; i < 3; i++) key("+");
    const zoom = Number(/scale\(([\d.]+)\)/.exec(surface.querySelector<HTMLElement>(".canvas-world")!.style.transform)![1]);
    const link = surface.querySelector<HTMLElement>('[data-node="A"] a')!;
    const send = (on: Element, type: string, x: number, y: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerType: { value: "mouse" }, pointerId: { value: 1 } });
      on.dispatchEvent(e);
    };
    send(link, "pointerdown", 400, 300);
    send(link, "pointerup", 400, 300);
    expect(bodies).toEqual([]);

    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    link.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
    send(link, "pointerdown", 400, 300);
    send(surface, "pointermove", 400 + 40 * zoom, 300 + 20 * zoom);
    send(surface, "pointerup", 400 + 40 * zoom, 300 + 20 * zoom);
    expect(saved().nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)])).toEqual([["A", 40, 20], ["B", 0, 200]]);
  });

  it("selects the cards a mouse drag on empty space covers, Shift adding to them, and a click there clears them", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300), card("C", 0, 300)], edges: [] });
    const v = view(surface);
    const screen = (x: number, y: number) => [v.x + x * v.zoom, v.y + y * v.zoom] as const;
    const m = pointer(surface, "mouse");
    const box = (from: readonly [number, number], to: readonly [number, number], opts: { shiftKey?: boolean } = {}) => {
      m.down(...from, opts);
      m.move(...to);
      m.up(...to);
    };
    // Around A and B, not C.
    box(screen(-10, -10), screen(420, 110));
    expect(selectedIds(surface)).toEqual(["A", "B"]);
    box(screen(-10, 290), screen(110, 410));
    expect(selectedIds(surface)).toEqual(["C"]);
    box(screen(-10, -10), screen(110, 110), { shiftKey: true });
    expect(selectedIds(surface)).toEqual(["A", "C"]);
    expect(view(surface)).toEqual(v);
    box(screen(200, 200), screen(200, 200));
    expect(selectedIds(surface)).toEqual([]);
  });

  it("selects pen strokes like cards: click, Shift, a box, Ctrl+A and Tab, and moves, nudges and deletes them as undoable changes", async () => {
    const start = writeInk({ nodes: [card("A", 0)], edges: [] }, [{ id: "s", points: [[300, 50], [400, 50]], size: 4 }, { id: "t", points: [[300, 300], [400, 300]], size: 4 }]);
    const { surface, key, saved } = mount(start);
    const v = view(surface);
    const screen = (x: number, y: number) => [v.x + x * v.zoom, v.y + y * v.zoom] as const;
    const m = pointer(surface, "mouse");
    const click = (x: number, y: number, opts: { shiftKey?: boolean } = {}) => { m.down(...screen(x, y), opts); m.up(...screen(x, y)); };
    const strokesSelected = () => [...surface.querySelectorAll<HTMLElement>(".canvas-stroke-box")].map((b) => b.dataset.stroke);
    const lines = () => readInk(saved()).map((s) => [s.id, s.points[0][0], s.points[0][1]]);

    // Within a few pixels of the line, not only on it.
    click(350, 52);
    expect(strokesSelected()).toEqual(["s"]);
    expect(surface.querySelector(".canvas-stroke-box")?.getAttribute("aria-label")).toBe("Pen stroke");
    click(350, 300, { shiftKey: true });
    expect(strokesSelected()).toEqual(["s", "t"]);

    m.down(...screen(350, 50));
    m.move(...screen(390, 60));
    m.up(...screen(390, 60));
    expect(lines()).toEqual([["s", 340, 60], ["t", 340, 310]]);
    key("z", { ctrlKey: true });
    expect(lines()).toEqual([["s", 300, 50], ["t", 300, 300]]);
    expect(strokesSelected()).toEqual(["s", "t"]);
    key("ArrowRight");
    expect(lines()).toEqual([["s", 308, 50], ["t", 308, 300]]);

    key("Escape");
    m.down(...screen(250, 250));
    m.move(...screen(450, 350));
    m.up(...screen(450, 350));
    expect(strokesSelected()).toEqual(["t"]);
    key("Delete");
    expect(lines()).toEqual([["s", 308, 50]]);
    key("z", { ctrlKey: true });
    expect(lines()).toEqual([["s", 308, 50], ["t", 308, 300]]);

    key("a", { ctrlKey: true });
    expect([selectedIds(surface), strokesSelected()]).toEqual([["A"], ["s", "t"]]);

    // Tab goes through the cards, then the strokes, focusing each.
    key("Escape");
    key("Tab");
    key("Tab");
    await Promise.resolve();
    expect(strokesSelected()).toEqual(["s"]);
    expect(document.activeElement?.getAttribute("data-stroke")).toBe("s");
  });

  it("selects with Shift or Ctrl held under the Hand tool, and a click without a drag narrows a selection to the card clicked", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    surface.dataset.inkTool = "hand";
    const before = view(surface);
    const click = (id: string, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}) => {
      const el = surface.querySelector(`[data-node="${id}"]`)!;
      for (const type of ["pointerdown", "pointerup"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...mods }));
    };
    click("A", { ctrlKey: true });
    expect(selectedIds(surface)).toEqual(["A"]);
    click("B", { shiftKey: true });
    expect(selectedIds(surface)).toEqual(["A", "B"]);
    click("A", { ctrlKey: true });
    expect(selectedIds(surface)).toEqual(["A"]);
    click("B", { ctrlKey: true, shiftKey: true });
    expect(selectedIds(surface)).toEqual(["A", "B"]);
    click("B", { shiftKey: true });
    expect(selectedIds(surface)).toEqual(["A"]);
    expect(view(surface)).toEqual(before);
  });

  it.each(["empty space", "a card's link"])("pans with a drag from %s while Space is held, with the middle button and with the Hand tool, selecting and moving nothing", (from) => {
    const text = () => <div class="prose card-prose"><a href="#">Plan</a></div>;
    const { surface, key, bodies } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] }, undefined, undefined, text);
    const link = surface.querySelector(".card-prose a")!;
    const on = from === "empty space" ? surface : link;
    const m = pointer(surface, "mouse");
    const drag = (dx: number, opts: { button?: number } = {}) => {
      const before = view(surface);
      m.down(700, 500, { ...opts, on });
      m.move(700 + dx, 500);
      m.up(700 + dx, 500);
      expect(view(surface).x).toBeCloseTo(before.x + dx);
      expect([selectedIds(surface), bodies]).toEqual([[], []]);
    };
    key(" ");
    expect(surface.classList.contains("panning")).toBe(true);
    drag(-50);
    // Nor does a click with Space held open the link.
    if (on === link) expect(link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }))).toBe(false);
    surface.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    drag(-40, { button: 1 });
    surface.dataset.inkTool = "hand";
    drag(30);
  });

  // The canvas point under the screen point (sx, sy) of the surface.
  const under = (surface: HTMLElement, sx: number, sy: number) => {
    const v = view(surface);
    return { x: (sx - v.x) / v.zoom, y: (sy - v.y) / v.zoom };
  };

  it("zooms about the pointer on Ctrl+wheel, as a touchpad pinch comes in Chromium and Firefox, and pans on a plain wheel, keeping the page still", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    const wheel = (init: WheelEventInit) => {
      const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 200, clientY: 150, ...init });
      surface.dispatchEvent(e);
      return e;
    };
    const before = view(surface);
    const point = under(surface, 200, 150);
    expect(wheel({ deltaY: -40, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(view(surface).zoom).toBeGreaterThan(before.zoom);
    expect(under(surface, 200, 150).x).toBeCloseTo(point.x);
    expect(under(surface, 200, 150).y).toBeCloseTo(point.y);

    const zoomed = view(surface);
    expect(wheel({ deltaY: 30, deltaX: 10 }).defaultPrevented).toBe(true);
    expect(view(surface)).toEqual({ x: zoomed.x - 10, y: zoomed.y - 30, zoom: zoomed.zoom });
  });

  it("zooms about the pinch on a pinch the desktop app passes on over the canvas, and ignores one elsewhere", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
    let target: Element = surface;
    doc.elementFromPoint = () => target;
    onTestFinished(() => { delete doc.elementFromPoint; });
    const pinch = (factor: number) => window.dispatchEvent(new CustomEvent("aquamarine-pinch", { detail: { factor, x: 300, y: 200 } }));

    const before = view(surface);
    const point = under(surface, 300, 200);
    pinch(1.5);
    expect(view(surface).zoom).toBeCloseTo(before.zoom * 1.5);
    expect(under(surface, 300, 200).x).toBeCloseTo(point.x);
    expect(under(surface, 300, 200).y).toBeCloseTo(point.y);

    const zoomed = view(surface);
    target = document.body;
    pinch(1.5);
    expect(view(surface)).toEqual(zoomed);
  });

  it("pans with one finger on empty space, and draws a box with a finger after a long press there", () => {
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    const v = view(surface);
    const f = finger(surface);
    f.down(700, 500);
    f.move(650, 500);
    f.up(650, 500);
    expect(view(surface).x).toBeCloseTo(v.x - 50);
    expect(selectedIds(surface)).toEqual([]);

    const w = view(surface);
    const screen = (x: number, y: number) => [w.x + x * w.zoom, w.y + y * w.zoom] as const;
    const [x0, y0] = screen(-10, -10);
    const [x1, y1] = screen(110, 110);
    f.at(1000);
    f.down(x0, y0);
    f.at(1000 + PRESS_MS + 10);
    f.move(x0 + 10, y0 + 10);
    f.move(x1, y1);
    f.up(x1, y1);
    expect(selectedIds(surface)).toEqual(["A"]);
    expect(view(surface)).toEqual(w);
  });

  it("pans when a finger drags a card at once, and moves a long-pressed card in canvas units as one undo step", () => {
    const { surface, key, saved, bodies } = mount({ nodes: [card("A", 0), card("B", 0, 200)], edges: [] });
    for (let i = 0; i < 3; i++) key("+");
    const zoom = Number(/scale\(([\d.]+)\)/.exec(surface.querySelector<HTMLElement>(".canvas-world")!.style.transform)![1]);
    expect(zoom).not.toBe(1);
    const f = finger(surface);
    f.on("B");
    f.down(400, 300);
    f.move(400, 340);
    f.up(400, 340);
    expect(bodies).toEqual([]);
    f.on("A");
    f.at(1000);
    f.down(400, 300);
    f.at(1000 + PRESS_MS + 10);
    f.move(400 + 40 * zoom, 300 + 20 * zoom);
    f.move(400 + 60 * zoom, 300 + 30 * zoom);
    f.up(400 + 60 * zoom, 300 + 30 * zoom);
    expect(saved().nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)])).toEqual([["A", 60, 30], ["B", 0, 200]]);
    const count = bodies.length;
    key("z", { ctrlKey: true });
    expect(bodies.length).toBe(count + 1);
    expect(saved().nodes.map((n) => [n.id, n.x, n.y])).toEqual([["A", 0, 0], ["B", 0, 200]]);
  });

  it("hides the selection bar while a finger drags a long-pressed card, and shows it again on release", () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    const bar = () => surface.querySelector('[role="toolbar"][aria-label="Selection"]');
    const f = finger(surface);
    f.on("A");
    f.at(1000);
    f.down(50, 50);
    f.at(1000 + PRESS_MS + 10);
    f.move(60, 50);
    expect(selectedIds(surface)).toEqual(["A"]);
    expect(bar()).toBeNull();
    f.up(60, 50);
    expect(bar()).not.toBeNull();
  });

  it("puts a held card back when a pen comes down, and ignores fingers while the pen draws", () => {
    let slot!: InkSlot;
    const { surface, bodies } = mount({ nodes: [card("A", 0)], edges: [] }, (s) => (slot = s));
    const f = finger(surface);
    f.on("A");
    f.down(400, 300);
    f.at(PRESS_MS + 10);
    f.move(450, 320);
    slot.setDrawing(true);
    f.move(500, 340);
    f.up(500, 340);
    const left = () => surface.querySelector<HTMLElement>('[data-node="A"]')!.style.left;
    expect([left(), bodies.length]).toEqual(["0px", 0]);
    // A palm that lands mid-stroke and moves pans nothing.
    const world = surface.querySelector<HTMLElement>(".canvas-world")!.style.transform;
    f.at(5000);
    f.down(100, 100);
    f.move(200, 200);
    f.up(200, 200);
    expect(surface.querySelector<HTMLElement>(".canvas-world")!.style.transform).toBe(world);
    slot.setDrawing(false);
    f.at(9000);
    f.down(100, 100);
    f.move(200, 200);
    expect(surface.querySelector<HTMLElement>(".canvas-world")!.style.transform).not.toBe(world);
  });

  it("connects by tap after Connect: a tap on a card connects to it, one on empty space leaves a free end there, and Cancel ends the mode", () => {
    const { saved, surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] });
    const f = finger(surface);
    const v = view(surface);
    const screen = (x: number, y: number) => [x * v.zoom + v.x, y * v.zoom + v.y] as const;
    let now = 0;
    const tap = (id: string | null, x: number, y: number) => {
      if (id) f.on(id);
      now += 1000;
      f.at(now);
      f.down(...screen(x, y));
      f.up(...screen(x, y));
    };
    const connect = () => surface.querySelector<HTMLElement>('button[aria-label="Connect"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    const hint = () => surface.querySelector('[role=toolbar][aria-label="Connect"]');

    tap("A", 50, 50);
    connect();
    expect(hint()?.textContent).toContain("a card or a spot");
    // No card is picked for the keyboard until Tab.
    expect(surface.querySelector(".canvas-card.target")).toBeNull();
    // A tap on the card it starts from leaves the mode on.
    tap("A", 50, 50);
    expect(hint()).not.toBeNull();
    tap("B", 350, 50);
    expect(saved().edges.map((e) => [e.fromNode, e.toNode])).toEqual([["A", "B"]]);
    expect(hint()).toBeNull();

    tap("A", 50, 50);
    connect();
    tap(null, 150, 400);
    expect(freeArrows(saved()).map((a) => [a.fromNode, a.to])).toEqual([["A", [150, 400]]]);

    tap("A", 50, 50);
    connect();
    [...hint()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
    expect(hint()).toBeNull();
    const arrows = allArrows(saved()).length;
    tap("B", 350, 50);
    expect([allArrows(saved()).length, selectedIds(surface)]).toEqual([arrows, ["B"]]);
  });

  it("connects to a card when the tap in connect mode lands on a link in it, without following the link", () => {
    const followed = vi.fn();
    const body = (n: CanvasNode) => <a href="#/elsewhere" data-canvas-live onClick={(e) => { e.preventDefault(); followed(n.id); }}>{n.id} link</a>;
    const { saved, surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [] }, undefined, undefined, body);
    const f = finger(surface);
    const v = view(surface);
    const screen = (x: number, y: number) => [x * v.zoom + v.x, y * v.zoom + v.y] as const;
    f.on("A");
    f.down(...screen(50, 50));
    f.up(...screen(50, 50));
    surface.querySelector<HTMLElement>('button[aria-label="Connect"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    const link = surface.querySelector<HTMLElement>('[data-node="B"] a')!;
    const tapLink = () => {
      const e = new MouseEvent("pointerdown", { bubbles: true, clientX: screen(350, 50)[0], clientY: screen(350, 50)[1], button: 0 });
      Object.defineProperties(e, { pointerType: { value: "touch" }, pointerId: { value: 7 } });
      f.at(5000);
      link.dispatchEvent(e);
      f.up(...screen(350, 50));
      return link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    };
    expect(tapLink()).toBe(false);
    expect([saved().edges.map((e) => [e.fromNode, e.toNode]), followed.mock.calls]).toEqual([[["A", "B"]], []]);
    // Out of connect mode the same link works again.
    tapLink();
    expect(followed.mock.calls).toEqual([["B"]]);
  });

  it("puts the bar of a selected arrow over the arrow, or under it when the page's title and actions take the room above", () => {
    const head = document.createElement("div");
    head.className = "canvas-head";
    head.getBoundingClientRect = () => new DOMRect(0, 0, 800, 120);
    document.body.append(head);
    onTestFinished(() => head.remove());
    const { surface } = mount({ nodes: [card("A", 0), card("B", 300)], edges: [{ id: "e1", fromNode: "A", toNode: "B", fromSide: "right", toSide: "left" }] });
    const arrowY = () => { const v = view(surface); return 50 * v.zoom + v.y; };
    surface.querySelector('[data-edge="e1"] polyline.hit')!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    const bar = () => surface.querySelector<HTMLElement>('[role=toolbar][aria-label="Selection"]')!;
    expect([parseFloat(bar().style.top), bar().classList.contains("below")]).toEqual([arrowY() - 12, false]);
    // Panned up to just under the head: no room above, so the bar goes under the arrow.
    surface.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: arrowY() - 140 }));
    expect(arrowY()).toBeCloseTo(140);
    expect([parseFloat(bar().style.top), bar().classList.contains("below")]).toEqual([arrowY() + 12, true]);
    // Panned under the head itself: the bar stays clear of it.
    surface.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 60 }));
    expect([parseFloat(bar().style.top), bar().classList.contains("below")]).toEqual([128, true]);
  });

  it("gives a finger the nearest handle where a small card's handles overlap at a far zoom: the right handle connects, the corner resizes, and a tap on a side handle starts connecting from that side", () => {
    // A far card makes the fit zoom about a quarter, so W is about 50×20 px on screen.
    const { saved, surface } = mount({ nodes: [card("W", 0, 0, { width: 200, height: 80 }), card("Far", 3000, 1500)], edges: [] });
    const f = finger(surface);
    f.on("W");
    const v = view(surface);
    expect(v.zoom).toBeLessThan(0.3);
    const screen = (x: number, y: number) => [x * v.zoom + v.x, y * v.zoom + v.y] as const;
    f.down(...screen(100, 40));
    f.up(...screen(100, 40));
    const corner = () => surface.querySelector<HTMLElement>('[data-node="W"] [data-handle="resize"]')!;
    let id = 20;
    // Every touch lands on the corner's area, which covers the right handle here.
    const touch = (type: string, [x, y]: readonly [number, number]) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerType: { value: "touch" }, pointerId: { value: id } });
      (type === "pointerdown" ? corner() : surface).dispatchEvent(e);
    };
    const drag = (from: readonly [number, number], to: readonly [number, number]) => {
      id++;
      touch("pointerdown", from);
      touch("pointermove", to);
      touch("pointerup", to);
    };

    drag(screen(200, 40), screen(400, 300));
    expect(freeArrows(saved()).map((a) => [a.fromNode, a.fromSide])).toEqual([["W", "right"]]);

    f.down(...screen(100, 40));
    f.up(...screen(100, 40));
    drag(screen(200, 80), screen(300, 160));
    expect(saved().nodes.find((n) => n.id === "W")).toMatchObject({ width: 300, height: 160 });

    // Tapped, not dragged: connect mode from the right side, then a tap on a spot.
    const arrows = freeArrows(saved()).length;
    drag(screen(300, 80), screen(300, 80));
    f.at(7000);
    f.down(...screen(600, 400));
    f.up(...screen(600, 400));
    expect(freeArrows(saved()).slice(arrows).map((a) => [a.fromNode, a.fromSide, a.to])).toEqual([["W", "right", [600, 400]]]);
  });

  it("keeps the view still when the keyboard opens over the card being written in while a pen draws", () => {
    const vv = Object.assign(new EventTarget(), { offsetTop: 0, height: 600 });
    Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
    onTestFinished(() => { delete (window as { visualViewport?: unknown }).visualViewport; });
    let slot!: InkSlot;
    const { surface, key } = mount({ nodes: [card("A", 0), card("B", 0, 500)], edges: [] }, (s) => (slot = s));
    key("Tab");
    key("Tab");
    key("Enter");
    expect(surface.querySelector('[data-node="B"]')!.classList.contains("editing")).toBe(true);
    const world = () => surface.querySelector<HTMLElement>(".canvas-world")!.style.transform;
    const before = world();
    const keyboard = (height: number) => { vv.height = height; vv.dispatchEvent(new Event("resize")); };
    slot.setDrawing(true);
    keyboard(250);
    expect(world()).toBe(before);
    slot.setDrawing(false);
    keyboard(240);
    expect(world()).not.toBe(before);
  });

  it("ignores a finger on a handle while a pen is down, and puts back a resize a finger started once a pen comes down", () => {
    let slot!: InkSlot;
    const { surface, bodies } = mount({ nodes: [card("A", 0)], edges: [] }, (s) => (slot = s));
    const f = finger(surface);
    f.on("A");
    f.down(400, 300);
    f.up(400, 300);
    const corner = surface.querySelector<HTMLElement>('[data-handle="resize"]')!;
    const width = () => surface.querySelector<HTMLElement>('[data-node="A"]')!.style.width;
    const palm = (type: string, x: number, y: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerType: { value: "touch" }, pointerId: { value: 9 } });
      (type === "pointerdown" ? corner : surface).dispatchEvent(e);
    };
    const pen = pointer(surface, "pen");
    // With Shift, so the pen's box keeps A selected.
    pen.down(700, 500, { shiftKey: true });
    palm("pointerdown", 500, 400);
    palm("pointermove", 600, 500);
    palm("pointerup", 600, 500);
    pen.up(700, 500);
    expect([width(), bodies.length]).toEqual(["100px", 0]);
    // The same finger resizes once the pen has gone; a stroke starting puts it back.
    f.at(PEN_NEAR_MS + 100);
    palm("pointerdown", 500, 400);
    palm("pointermove", 600, 500);
    expect(width()).not.toBe("100px");
    slot.setDrawing(true);
    palm("pointerup", 600, 500);
    expect([width(), bodies.length]).toEqual(["100px", 0]);
  });

  it("ignores a finger while a pen hovers and until a moment after it leaves, then pans with it", () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    const f = finger(surface);
    const hover = (type: string) => {
      const e = new MouseEvent(type, { bubbles: true, clientX: 700, clientY: 500 });
      Object.defineProperties(e, { pointerType: { value: "pen" }, pointerId: { value: 3 } });
      surface.dispatchEvent(e);
    };
    const world = () => surface.querySelector<HTMLElement>(".canvas-world")!.style.transform;
    const before = world();
    hover("pointerover");
    f.at(200);
    hover("pointermove");
    f.down(100, 100);
    f.move(200, 200);
    f.up(200, 200);
    hover("pointerout");
    f.at(200 + PEN_NEAR_MS - 100);
    f.down(100, 100);
    f.move(200, 200);
    f.up(200, 200);
    expect(world()).toBe(before);
    f.at(200 + 600);
    f.down(100, 100);
    f.move(200, 200);
    expect(world()).not.toBe(before);
  });

  it("pans with a contact too big for a fingertip until a pen has been used, then ignores it", () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    const f = finger(surface);
    const world = () => surface.querySelector<HTMLElement>(".canvas-world")!.style.transform;
    const send = (type: string, x: number, y: number) => {
      const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerType: { value: "touch" }, pointerId: { value: 8 }, width: { value: 60 }, height: { value: 30 } });
      surface.dispatchEvent(e);
    };
    const drag = () => {
      send("pointerdown", 100, 100);
      send("pointermove", 200, 200);
      send("pointerup", 200, 200);
    };
    // A flat thumb on a phone with no pen.
    const start = world();
    drag();
    expect(world()).not.toBe(start);
    const pen = new MouseEvent("pointermove", { bubbles: true, clientX: 700, clientY: 500 });
    Object.defineProperties(pen, { pointerType: { value: "pen" }, pointerId: { value: 3 } });
    surface.dispatchEvent(pen);
    f.at(PEN_NEAR_MS + 100);
    const after = world();
    drag();
    expect(world()).toBe(after);
  });

  it("lets a finger use the zoom controls while a pen hovers", () => {
    const { surface } = mount({ nodes: [card("A", 0)], edges: [] });
    finger(surface);
    const e = new MouseEvent("pointermove", { bubbles: true, clientX: 700, clientY: 500 });
    Object.defineProperties(e, { pointerType: { value: "pen" }, pointerId: { value: 3 } });
    surface.dispatchEvent(e);
    const zoom = view(surface).zoom;
    const button = surface.querySelector<HTMLElement>('[aria-label="Zoom in"]')!;
    const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperties(down, { pointerType: { value: "touch" }, pointerId: { value: 7 } });
    button.dispatchEvent(down);
    button.click();
    expect(view(surface).zoom).toBeGreaterThan(zoom);
  });

  it("pans towards the edge a dragged card is held near, every frame, keeping the card under the pointer", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { saved, surface } = mount({ nodes: [card("A", 0), card("B", 200, 400)], edges: [] });
    const v = view(surface);
    const a = surface.querySelector<HTMLElement>('[data-node="A"]')!;
    const mouse = (type: string, x: number, y: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerType: { value: "mouse" }, pointerId: { value: 1 } });
      (type === "pointerdown" ? a : surface).dispatchEvent(e);
    };
    const start = [50 * v.zoom + v.x, 50 * v.zoom + v.y] as const;
    mouse("pointerdown", ...start);
    mouse("pointermove", 795, start[1]);
    for (let i = 0; i < 3 && frames.length; i++) frames.shift()!(0);
    const panned = v.x - view(surface).x;
    expect(panned).toBe(45);
    mouse("pointerup", 795, start[1]);
    expect(saved().nodes.find((n) => n.id === "A")!.x).toBeCloseTo((795 - start[0] + panned) / v.zoom, 0);
    // A still pointer in the middle pans nothing.
    frames.length = 0;
    mouse("pointerdown", 400, 300);
    mouse("pointermove", 420, 300);
    frames.shift()?.(0);
    expect(frames).toEqual([]);
  });

  it("draws a group around the selection with Ctrl+G, and moving the group moves the cards inside it", () => {
    const { key, saved } = mount({ nodes: [card("A", 0), card("B", 400)], edges: [] });
    key("Tab");
    key("g", { ctrlKey: true });
    const grouped = saved();
    expect(grouped.nodes.map((n) => [n.id === "A" || n.id === "B" ? n.id : n.type, n.x, n.y, n.width])).toEqual([["group", -24, -24, 148], ["A", 0, 0, 100], ["B", 400, 0, 100]]);
    key("ArrowDown", { shiftKey: true });
    expect(saved().nodes.map((n) => n.y)).toEqual([40, 64, 0]);
  });

  it("selects every card with Ctrl+A, so the keyboard can group several", () => {
    const { key, saved } = mount({ nodes: [card("A", 0), card("B", 400)], edges: [] });
    key("a", { ctrlKey: true });
    key("g", { ctrlKey: true });
    expect(saved().nodes.map((n) => [n.type, n.x, n.width])).toEqual([["group", -24, 548], ["text", 0, 100], ["text", 400, 100]]);
  });
});
