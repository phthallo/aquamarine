// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { InkLayer } from "../src/canvas/ink_layer";
import type { InkSlot } from "../src/canvas/surface";
import { readInk, type Stroke } from "../src/canvas/ink";
import { INK } from "../src/canvas/merge";
import { moveNodes } from "../src/canvas/edit";
import type { Canvas } from "../src/canvas/model";
import { OFF_DELAY_MS, REST_MS, saveFirmwareInk, saveFirmwareInkOnly, SETTLE_MS } from "../src/canvas/firmware_ink";
import { loadFreehand } from "../src/canvas/ink_path";
import { savePenCrosshair } from "../src/canvas/pen_crosshair";
import { clearPenLog, penLog, penSummary } from "../src/canvas/pen_log";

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

function mount(start: Canvas, size?: { width: number; height: number }) {
  // The surface root, with a card and empty space in it as the surface
  // draws them.
  const root = document.createElement("div");
  // jsdom lays nothing out; without a size every stroke is drawn.
  if (size) root.getBoundingClientRect = () => new DOMRect(0, 0, size.width, size.height);
  const [view, setView] = createSignal({ x: 0, y: 0, zoom: 2 });
  const card = document.createElement("div");
  card.dataset.node = "a";
  const empty = document.createElement("div");
  root.append(card, empty);
  document.body.append(root);
  const [canvas, setCanvas] = createSignal(start);
  const commits: Canvas[] = [];
  const drawing: boolean[] = [];
  // What the surface's own handlers see; Solid delegates them to the document.
  const surface: string[] = [];
  const keys: string[] = [];
  const dblclicks: number[] = [];
  const onDown = (e: Event) => surface.push((e as unknown as FakePointer).pointerType);
  const onKey = (e: KeyboardEvent) => keys.push(e.key);
  const onDbl = () => dblclicks.push(1);
  document.addEventListener("pointerdown", onDown);
  document.addEventListener("keydown", onKey);
  document.addEventListener("dblclick", onDbl);
  let added = 0;
  const host: InkSlot = {
    view,
    toCanvas: (x, y) => ({ x: x / 2, y: y / 2 }),
    root,
    get canvas() { return canvas(); },
    commit(next) { commits.push(next); setCanvas(next); },
    readOnly: false,
    setDrawing: (on) => drawing.push(on),
    addText() { added++; },
    addNew() {},
    openAdd: null
  };
  const dispose = render(() => <InkLayer slot={host} />, root);
  const send = (type: string, init: PointerEventInit, on: Element = empty) => on.dispatchEvent(new FakePointer(type, { bubbles: true, cancelable: true, ...init }));
  const press = (key: string) => empty.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const dblclick = () => empty.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  let disposed = false;
  const unmount = () => { if (!disposed) { disposed = true; dispose(); } };
  cleanups.push(() => {
    unmount();
    root.remove();
    document.removeEventListener("pointerdown", onDown);
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("dblclick", onDbl);
  });
  return { root, card, commits, drawing, surface, keys, dblclicks, send, press, dblclick, setView, setCanvas, unmount, added: () => added };
}

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

describe("the canvas ink layer", () => {
  it("saves a pen stroke as one change, beside the cards, without the surface seeing the pen", () => {
    const card = { id: "a", type: "text" as const, text: "Hi", x: 0, y: 0, width: 10, height: 10 };
    const { commits, drawing, surface, send, press } = mount({ nodes: [card], edges: [] });
    press("p");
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

  it("shows the stroke under the pen as it moves, then only the saved stroke once it lifts", async () => {
    const { root, commits, send, press } = mount({ nodes: [], edges: [] });
    const live = () => root.querySelector(".canvas-ink-live")!.getAttribute("d");
    press("p");
    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.4, button: 0, buttons: 1 });
    send("pointermove", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10, pressure: 0.6, buttons: 1 });
    send("pointermove", { pointerType: "pen", pointerId: 7, clientX: 50, clientY: 20, pressure: 0.6, buttons: 1 });
    await vi.waitFor(() => expect(live()).toBe("M5,5L5,5L15,5L25,10"));
    expect(commits).toHaveLength(0);

    send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 50, clientY: 20 });
    await vi.waitFor(() => expect(root.querySelector(".canvas-ink path:not(.canvas-ink-live)")).not.toBeNull());
    expect(live()).toBeNull();
    expect(commits).toHaveLength(1);
  });

  it("drops a cancelled stroke that is not a pen's, and draws nothing with a finger", async () => {
    const { root, commits, send, press } = mount({ nodes: [], edges: [] });
    press("p");
    for (const pointerType of ["mouse", "touch"]) {
      send("pointerdown", { pointerType, pointerId: 3, clientX: 10, clientY: 10, button: 0, buttons: 1 });
      send("pointermove", { pointerType, pointerId: 3, clientX: 40, clientY: 10, buttons: 1 });
      send("pointercancel", { pointerType, pointerId: 3 });
    }
    await new Promise(requestAnimationFrame);
    expect(commits).toEqual([]);
    expect(root.querySelector(".canvas-ink-live")!.getAttribute("d")).toBeNull();
  });

  it("keeps a stroke the WebView cancels, ends one whose pointerup never came at the next press, and logs how each ended", () => {
    clearPenLog();
    const { root, commits, surface, send, press } = mount({ nodes: [], edges: [] });
    press("p");
    const stroke = (id: number, x: number) => {
      send("pointerdown", { pointerType: "pen", pointerId: id, clientX: x, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
      send("pointermove", { pointerType: "pen", pointerId: id, clientX: x + 20, clientY: 10, pressure: 0.5, buttons: 1 });
    };
    stroke(7, 10);
    send("pointercancel", { pointerType: "pen", pointerId: 7 });
    stroke(8, 100);
    stroke(9, 200);
    send("pointerup", { pointerType: "pen", pointerId: 9, clientX: 220, clientY: 10 });
    // A capture lost mid-stroke leaves it drawing.
    stroke(10, 300);
    root.dispatchEvent(new FakePointer("lostpointercapture", { pointerType: "pen", pointerId: 10 }));
    send("pointerup", { pointerType: "pen", pointerId: 10, clientX: 340, clientY: 10 });

    expect(surface).toEqual([]);
    expect(readInk(commits.at(-1)!).map((s) => s.points.map((p) => p[0]))).toEqual([[5, 15], [50, 60], [100, 110], [150, 160, 170]]);
    expect(penLog().map((p) => [p.end, p.samples])).toEqual([["cancelled", 2], ["no pointerup", 2], ["drawn", 2], ["drawn", 3]]);
  });

  it("keeps drawing under the pen after the view pans while the pen is down", () => {
    const { commits, send, press, setView } = mount({ nodes: [], edges: [] });
    press("p");
    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
    setView({ x: 0, y: -100, zoom: 2 });
    send("pointermove", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10, pressure: 0.5, buttons: 1 });
    send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10 });
    // Client (30, 10) is canvas (15, 55) once the view has panned 100 px up.
    expect(readInk(commits[0]!)[0]!.points.at(-1)!.slice(0, 2)).toEqual([15, 55]);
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

  it("leaves a pen to the surface with the select tool, on a card or not, and inks over a card with the pen tool", () => {
    const { card, commits, surface, send, press } = mount({ nodes: [], edges: [] });
    const tap = (on?: Element) => {
      send("pointerdown", { pointerType: "pen", pointerId: 4, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 }, on);
      send("pointerup", { pointerType: "pen", pointerId: 4, clientX: 10, clientY: 10 }, on);
    };
    tap(card);
    tap();
    expect(surface).toEqual(["pen", "pen"]);
    expect(commits).toHaveLength(0);

    press("p");
    tap(card);
    expect(surface).toEqual(["pen", "pen"]);
    expect(commits).toHaveLength(1);
  });

  it("leaves a mouse to the surface with the Hand tool from H, after the pen tool", () => {
    const { commits, surface, send, press } = mount({ nodes: [], edges: [] });
    press("p");
    press("h");
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
    send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10 });
    expect(surface).toEqual(["mouse"]);
    expect(commits).toHaveLength(0);
  });

  it("keeps a double-click that drew from the surface, so it starts no text card", () => {
    const { dblclicks, send, press, dblclick } = mount({ nodes: [], edges: [] });
    const click = (pointerType: string) => {
      send("pointerdown", { pointerType, pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
      send("pointerup", { pointerType, pointerId: 1, clientX: 10, clientY: 10 });
    };
    click("mouse");
    click("mouse");
    dblclick();
    expect(dblclicks).toHaveLength(1);

    press("p");
    click("pen");
    click("pen");
    dblclick();
    click("mouse");
    click("mouse");
    dblclick();
    expect(dblclicks).toHaveLength(1);
  });

  it("pans instead of drawing while Space is held, with the pen tool on", () => {
    const { root, commits, surface, send, press } = mount({ nodes: [], edges: [] });
    press("p");
    root.classList.add("panning");
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
    send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 30, clientY: 10 });
    expect(surface).toEqual(["mouse"]);
    expect(commits).toHaveLength(0);
  });

  it("takes Escape to leave the pen tool only, and lets it through to the surface with the select tool", () => {
    const { commits, surface, keys, send, press } = mount({ nodes: [], edges: [] });
    press("p");
    press("Escape");
    expect(keys).toEqual([]);
    // Back on Select: a mouse press is the surface's again.
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
    expect(surface).toEqual(["mouse"]);
    expect(commits).toHaveLength(0);
    press("Escape");
    expect(keys).toEqual(["Escape"]);
  });

  it("draws only the strokes on screen and in the margin around it, and follows a pan", async () => {
    // 400×300 at zoom 2 shows 200×150 of the canvas; the margin reaches to y 187.5.
    const { root, setView } = mount({ nodes: [], edges: [], [INK]: [line("near", 10), line("margin", 180), line("far", 5000)] }, { width: 400, height: 300 });
    const drawn = () => root.querySelectorAll(".canvas-ink path:not(.canvas-ink-live)").length;
    await vi.waitFor(() => expect(drawn()).toBe(2));
    setView({ x: 0, y: -9980, zoom: 2 });
    expect(drawn()).toBe(1);
  });

  it("draws a moved stroke where it now is, and redraws a stroke whose shape changed", async () => {
    const start: Canvas = { nodes: [], edges: [], [INK]: [line("a", 10)] };
    const { root, setCanvas } = mount(start);
    const path = () => root.querySelector(".canvas-ink path")!;
    await vi.waitFor(() => expect(root.querySelector(".canvas-ink path")).not.toBeNull());
    const d = path().getAttribute("d");
    setCanvas(moveNodes(start, ["a"], 30, 5));
    expect([path().getAttribute("d"), path().getAttribute("transform")]).toEqual([d, "translate(30 5)"]);
    setCanvas({ ...start, [INK]: [{ ...line("a", 10), points: [[0, 10], [50, 60]] }] });
    expect(path().getAttribute("d")).not.toBe(d);
    expect(path().getAttribute("transform")).toBeNull();
  });

  it("saves the next stroke in the colour picked from the toolbar's colour button", async () => {
    const { root, commits, send, press } = mount({ nodes: [], edges: [] });
    press("p");
    root.querySelector<HTMLElement>('[aria-label="Colour: Ink"]')?.click();
    await vi.waitFor(() => expect(document.querySelector('[role="radio"][aria-label="Red"]')).not.toBeNull());
    document.querySelector<HTMLElement>('[role="radio"][aria-label="Red"]')?.click();
    send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1 });
    send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10 });
    expect(readInk(commits.at(-1) ?? { nodes: [], edges: [] })).toEqual([{ id: expect.any(String), points: [[5, 5]], size: 4, color: "1" }]);
    expect(root.querySelector('[aria-label="Colour: Red"]')?.getAttribute("aria-expanded")).toBe("false");
  });

  it("acts as Select while Ctrl is held, in the toolbar and for the mouse, and goes back to the pen when it lifts or the window loses focus", () => {
    const { root, commits, surface, send, press } = mount({ nodes: [], edges: [] });
    const pressed = () => root.querySelector(".canvas-ink-tools [aria-pressed=true]")?.getAttribute("aria-label");
    // From the toolbar, which keeps its own keys from the surface.
    const ctrl = (type: "keydown" | "keyup") => root.querySelector('[aria-label="Pen"]')!.dispatchEvent(new KeyboardEvent(type, { key: "Control", ctrlKey: type === "keydown", bubbles: true }));
    const click = (init: PointerEventInit = {}) => {
      send("pointerdown", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, button: 0, buttons: 1, ...init });
      send("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 10, clientY: 10, ...init });
    };
    press("p");
    expect(pressed()).toBe("Pen");
    ctrl("keydown");
    expect(pressed()).toBe("Select");
    expect(root.dataset.inkTool).toBe("select");
    click({ ctrlKey: true });
    expect(surface).toEqual(["mouse"]);
    ctrl("keyup");
    expect(pressed()).toBe("Pen");
    ctrl("keydown");
    window.dispatchEvent(new Event("blur"));
    expect(pressed()).toBe("Pen");
    expect(commits).toHaveLength(0);
    click();
    expect(commits).toHaveLength(1);
  });

  it("asks the surface for a text card from the toolbar's Add text card button", () => {
    const { root, added } = mount({ nodes: [], edges: [] });
    root.querySelector<HTMLElement>('[aria-label="Add text card"]')?.click();
    expect(added()).toBe(1);
  });

  // What MainActivity.kt's Host hears, with Fast pen ink on or off in Settings.
  let areas: string[] = [];
  function supernote(record: (on: boolean, width: number, shade: number) => string, wanted = true) {
    const calls: string[] = [];
    areas = [];
    window.aquamarineAndroid = {
      setDarkBars() {}, leave() {},
      firmwareInk: () => true,
      setFirmwareInk: (on, width, shade) => calls.push(record(on, width, shade)),
      clearFirmwareInk: () => calls.push("clear"),
      setFirmwareInkAreas: (a) => areas.push(a)
    };
    saveFirmwareInk(wanted);
    cleanups.push(() => { delete window.aquamarineAndroid; saveFirmwareInk(true); });
    return calls;
  }

  it("leaves the Supernote's firmware ink off when it is turned off in Settings", () => {
    const calls = supernote((on) => (on ? "on" : "off"), false);
    const { send, press } = mount({ nodes: [], edges: [] });
    press("p");
    send("pointerover", { pointerType: "pen" });
    expect(calls).toEqual([]);
  });

  it("claims a Supernote's firmware ink once while the pen tool is out, masked off the toolbar rather than turned off over it", async () => {
    const calls = supernote((on, width, shade) => (on ? `on ${width} ${shade}` : "off"));
    const { root, commits, send, press, setView } = mount({ nodes: [], edges: [] }, { width: 400, height: 300 });
    const tools = root.querySelector(".canvas-ink-tools")!;
    send("pointerover", { pointerType: "pen" });
    expect(calls).toEqual([]);
    press("p");
    expect(calls).toEqual(["on 8 0"]);
    send("pointerover", { pointerType: "pen" }, tools);
    send("pointerover", { pointerType: "pen" });
    expect(calls).toEqual(["on 8 0"]);
    // The toolbar laid out, then moved: each time the firmware hears where it is.
    expect(areas).toEqual(["0,0,400,300"]);
    let at = 250;
    tools.getBoundingClientRect = () => new DOMRect(100, at, 200, 40);
    window.dispatchEvent(new Event("resize"));
    await new Promise(requestAnimationFrame);
    at = 200;
    window.dispatchEvent(new Event("resize"));
    await new Promise(requestAnimationFrame);
    expect(areas).toEqual(["0,0,400,300", "0,0,400,300,96,246,304,294", "0,0,400,300,96,196,304,244"]);

    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
    send("pointermove", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10, pressure: 0.5, buttons: 1 });
    await new Promise(requestAnimationFrame);
    // The page's live path is drawn under the firmware's, in case it draws nothing.
    expect(root.querySelector(".canvas-ink-live")!.getAttribute("d")).toBeTruthy();
    send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10 });
    expect(readInk(commits[0])).toHaveLength(1);
    expect(calls).toHaveLength(1);

    // The firmware's ink stays on the screen, so a pan clears it.
    setView({ x: 0, y: -100, zoom: 2 });
    expect(calls.slice(1)).toEqual(["clear"]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanups.push(() => vi.useRealTimers());
    press("p");
    vi.advanceTimersByTime(OFF_DELAY_MS);
    expect(calls.slice(2)).toEqual(["off"]);
  });

  it("turns the firmware's ink off a moment after the pen moves over something unmasked on the canvas, and says so for a press it missed", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanups.push(() => vi.useRealTimers());
    const calls = supernote((on) => (on ? "on" : "off"));
    const { send, press } = mount({ nodes: [], edges: [] }, { width: 400, height: 300 });
    // A panel over the canvas that marks itself as nothing the mask knows.
    const panel = document.createElement("aside");
    document.body.append(panel);
    cleanups.push(() => panel.remove());
    press("p");
    clearPenLog();
    // Over the panel and back within the delay: the claim holds.
    send("pointerover", { pointerType: "pen", clientX: 50, clientY: 50 }, panel);
    vi.advanceTimersByTime(OFF_DELAY_MS - 10);
    send("pointerover", { pointerType: "pen", clientX: 60, clientY: 50 });
    vi.advanceTimersByTime(OFF_DELAY_MS);
    expect(calls).toEqual(["on"]);
    // Off the canvas the mask covers it, so it stays on.
    send("pointerover", { pointerType: "pen", clientX: 500, clientY: 50 }, panel);
    vi.advanceTimersByTime(OFF_DELAY_MS);
    expect(calls).toEqual(["on"]);

    send("pointerover", { pointerType: "pen", clientX: 50, clientY: 50 }, panel);
    vi.advanceTimersByTime(OFF_DELAY_MS);
    expect(calls).toEqual(["on", "off"]);
    // A press on the canvas whose hover never came: on again, but too late for this stroke.
    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
    send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10 });
    expect(calls).toEqual(["on", "off", "on"]);
    expect(penSummary()).toContain("1 firmware off at press");
  });

  it("clears the firmware's marks from a pen tap on the toolbar once the pen rests", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanups.push(() => vi.useRealTimers());
    const calls = supernote((on) => (on ? "on" : "off"));
    const { root, send, press } = mount({ nodes: [], edges: [] });
    const tools = root.querySelector(".canvas-ink-tools")!;
    press("p");
    send("pointerover", { pointerType: "pen" });
    send("pointerdown", { pointerType: "pen", pointerId: 7, button: 0, buttons: 1 }, tools);
    send("pointerup", { pointerType: "pen", pointerId: 7 }, tools);
    expect(calls).toEqual(["on"]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(calls).toEqual(["on", "clear"]);
  });

  it("leaves the firmware's marks while strokes only arrive, and clears them when one is removed, not while the pen is down", () => {
    const calls = supernote((on) => (on ? "on" : "off"));
    const ink = (...strokes: Stroke[]): Canvas => ({ nodes: [], edges: [], [INK]: strokes });
    const { send, press, setCanvas } = mount(ink(line("a", 0)));
    press("p");
    send("pointerover", { pointerType: "pen" });
    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
    // The same strokes again, as a save or sync reads them, then one from another device.
    setCanvas(ink(line("a", 0)));
    setCanvas(ink(line("a", 0), line("b", 50)));
    // Undone elsewhere while the pen is down: the clear waits for the lift.
    setCanvas(ink(line("b", 50)));
    expect(calls).toEqual(["on"]);
    send("pointerup", { pointerType: "pen", pointerId: 7, clientX: 30, clientY: 10 });

    setCanvas(ink(line("a", 0)));
    expect(calls).toEqual(["on", "clear"]);
  });

  it("with Supernote ink only while writing, draws no live path and adds strokes once the pen has rested", async () => {
    await loadFreehand();
    const calls = supernote((on) => (on ? "on" : "off"));
    saveFirmwareInkOnly(true);
    cleanups.push(() => saveFirmwareInkOnly(false));
    const { root, commits, send, press } = mount({ nodes: [], edges: [] });
    const drawn = () => root.querySelectorAll(".canvas-ink path:not(.canvas-ink-live)").length;
    const stroke = async (id: number, y: number) => {
      send("pointerdown", { pointerType: "pen", pointerId: id, clientX: 10, clientY: y, pressure: 0.5, button: 0, buttons: 1 });
      send("pointermove", { pointerType: "pen", pointerId: id, clientX: 30, clientY: y, pressure: 0.5, buttons: 1 });
      await new Promise(requestAnimationFrame);
      expect(root.querySelector(".canvas-ink-live")!.getAttribute("d")).toBeNull();
      send("pointerup", { pointerType: "pen", pointerId: id, clientX: 30, clientY: y });
    };
    press("p");
    send("pointerover", { pointerType: "pen" });
    expect(calls).toEqual(["on"]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanups.push(() => vi.useRealTimers());
    await stroke(7, 10);
    vi.advanceTimersByTime(REST_MS - 100);
    await stroke(8, 40);
    vi.advanceTimersByTime(REST_MS - 100);
    expect(readInk(commits.at(-1)!)).toHaveLength(2);
    expect(drawn()).toBe(0);

    vi.advanceTimersByTime(100);
    await Promise.resolve();
    expect(drawn()).toBe(2);
  });

  it("keeps the firmware's ink on for the canvas still shown when another one closes", () => {
    const calls = supernote((on) => (on ? "on" : "off"));
    const first = mount({ nodes: [], edges: [] });
    const second = mount({ nodes: [], edges: [] });
    first.press("p");
    second.press("p");
    first.send("pointerover", { pointerType: "pen" });
    // A pen press on the second canvas, its hover never heard.
    second.send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
    expect(calls).toEqual(["on", "on"]);
    first.unmount();
    expect(calls).toEqual(["on", "on"]);
  });

  it("clears the firmware's ink before turning it off when the canvas closes mid-stroke", () => {
    const calls = supernote((on) => (on ? "on" : "off"));
    const { send, press, unmount } = mount({ nodes: [], edges: [] });
    press("p");
    send("pointerover", { pointerType: "pen" });
    send("pointerdown", { pointerType: "pen", pointerId: 7, clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
    unmount();
    expect(calls).toEqual(["on", "clear", "off"]);
  });

  it("draws a crosshair where the pen is, over the surface, once it is turned on in Settings", async () => {
    expect(mount({ nodes: [], edges: [] }).root.querySelector(".canvas-pen-crosshair")).toBeNull();

    savePenCrosshair(true);
    cleanups.push(() => savePenCrosshair(false));
    const { root, send } = mount({ nodes: [], edges: [] });
    root.getBoundingClientRect = () => new DOMRect(20, 30, 400, 300);
    const crosshair = root.querySelector<HTMLElement>(".canvas-pen-crosshair")!;
    expect(crosshair.dataset.shown).toBeUndefined();
    send("pointermove", { pointerType: "mouse", clientX: 300, clientY: 200 });
    send("pointermove", { pointerType: "pen", clientX: 120, clientY: 80 });
    await new Promise(requestAnimationFrame);
    expect(crosshair.dataset.shown).toBe("");
    expect([crosshair.style.getPropertyValue("--x"), crosshair.style.getPropertyValue("--y")]).toEqual(["100px", "50px"]);
  });
});
