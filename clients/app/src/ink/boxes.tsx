// Handwriting over the boxes of a screen that has no text to tie it to: the
// calendar's event blocks and days. Mounted inside the element it covers
// (the calendar's grid), it measures every `[data-ink-key]` box there and
// draws the groups of ./box_session.ts over them. Loaded only once
// Handwriting is on and the screen shows.
//
// Unlike a note, nothing writes until the screen's Pen button is pressed:
// on the calendar a pen drag also makes, moves and resizes events. Then a
// pen or a mouse writes, the eraser tool or a pen's eraser end erases, and
// a finger still scrolls.
import { createEffect, createSignal, For, on, onCleanup, onMount, type Accessor } from "solid-js";
import { InkCapture } from "./capture";
import type { Ended, Tool } from "./pen_input";
import type { PenEnd } from "../canvas/pen_log";
import { LiveInk } from "../canvas/live_ink";
import { BoxInk, SIZE, type BoxInkHost, type KeyedBox } from "./box_session";
import type { Rect } from "./box";
import type { MouseTool } from "./surface";
import "../styles/ink.css";

export interface BoxLayerProps extends BoxInkHost {
  tool: Accessor<MouseTool>;
  // A keyed box's rect, from the measured one; the measured one by default.
  rectOf?: (el: HTMLElement, rect: Rect) => Rect;
  // Changes when the screen lays its boxes out again.
  version?: Accessor<unknown>;
  // Undo for the screen's own button.
  controls?: (c: { undo: () => void; canUndo: Accessor<boolean> }) => void;
}

const ems = new WeakMap<Element, number>();
function emOf(el: Element) {
  let em = ems.get(el);
  if (em === undefined) ems.set(el, (em = parseFloat(getComputedStyle(el).fontSize) || 16));
  return em;
}

export default function BoxLayer(props: BoxLayerProps) {
  let layer!: SVGSVGElement;
  let liveEl!: SVGPathElement;
  const root = () => layer.parentElement as HTMLElement;

  const [boxes, setBoxes] = createSignal(new Map<string, KeyedBox>(), { equals: false });
  let frame = 0;
  // Reads every keyed box once per frame after anything moved.
  const measure = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const el = root();
      if (!el) return;
      const at = el.getBoundingClientRect();
      const out = new Map<string, KeyedBox>();
      for (const box of el.querySelectorAll<HTMLElement>("[data-ink-key]")) {
        const r = box.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const rect = { left: r.left - at.left, top: r.top - at.top, width: r.width, height: r.height, em: emOf(box) };
        out.set(box.dataset.inkKey!, { key: box.dataset.inkKey!, rect: props.rectOf?.(box, rect) ?? rect, text: box.textContent ?? "" });
      }
      setBoxes(out);
    });
  };
  onCleanup(() => cancelAnimationFrame(frame));

  const session = new BoxInk(props, boxes);
  props.controls?.({ undo: () => session.undo(), canUndo: session.canUndo });

  let live: LiveInk | null = null;
  let inking = false;
  const capture = new InkCapture({
    get root() { return root(); },
    tool: (): Tool => props.tool() ?? "select",
    toPoint: (x, y, box) => {
      const b = box ?? root().getBoundingClientRect();
      return { x: x - b.left, y: y - b.top };
    },
    press: () => null,
    refuse: (e): PenEnd | null => {
      if (!props.tool() || e.pointerType === "touch") return "passed";
      return null;
    },
    where: () => ({}),
    setDrawing: (drawing) => root().classList.toggle("inking", drawing),
    start: (what, sofar) => {
      if (what === "erase") {
        for (const s of sofar) session.erase(s);
        return;
      }
      session.hold();
      inking = true;
      live ??= new LiveInk(liveEl);
      live.begin(sofar[0], { color: "var(--ink)", width: SIZE });
    },
    samples: (added) => {
      if (inking) live?.add(added);
      else for (const s of added) session.erase(s);
    },
    end: (done: Ended, end: PenEnd): PenEnd => {
      if (done.erase) {
        session.erased();
        return "erased";
      }
      inking = false;
      live?.clear();
      if (!done.samples.length) return "empty";
      session.stroke(done.samples, done.pen);
      return end;
    },
    dropped: () => { inking = false; live?.clear(); }
  });

  function key(e: KeyboardEvent) {
    if (!props.tool() || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.shiftKey) return;
    if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable=true]")) return;
    e.preventDefault();
    session.undo();
  }

  onMount(() => {
    const el = root();
    el.classList.add("ink-boxes-host");
    const detach = capture.attach();
    // A press that wrote or erased does not also open the event under it.
    const clicked = (e: MouseEvent) => {
      if (!capture.took) return;
      capture.took = false;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("click", clicked, true);
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    const changed = new MutationObserver((records) => { if (records.some((r) => !layer.contains(r.target))) measure(); });
    changed.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-ink-key"] });
    document.addEventListener("keydown", key);
    const hidden = () => { if (document.visibilityState === "hidden") session.finish(); };
    document.addEventListener("visibilitychange", hidden);
    void document.fonts?.ready.then(measure);
    measure();
    onCleanup(() => {
      detach();
      capture.drop();
      session.finish();
      el.removeEventListener("click", clicked, true);
      el.classList.remove("ink-boxes-host", "ink-tool", "inking");
      resized.disconnect();
      changed.disconnect();
      document.removeEventListener("keydown", key);
      document.removeEventListener("visibilitychange", hidden);
    });
  });
  createEffect(on(() => props.version?.(), measure, { defer: true }));
  createEffect(() => root()?.classList.toggle("ink-tool", !!props.tool()));

  return (
    <svg ref={layer} class="ink-surface-layer ink-boxes-layer" aria-hidden="true">
      <For each={session.drawn()}>{(g) => <path d={g.d} class="ink-group" classList={{ erasing: session.erasing().has(g.id) }} />}</For>
      <path d={session.pendingPath()} class="ink-group" />
      <path ref={liveEl} class="ink-live" />
    </svg>
  );
}
