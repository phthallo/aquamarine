// The pen layer of a canvas: the strokes as SVG in canvas units, drawn above
// the cards, and the pen tools. The surface renders it inside its
// transformed world through its `ink` prop.
//
// Pointers: a capture listener on the surface root takes a pen, or a mouse
// while the pen or eraser tool is on, before the surface sees it (see
// ./pen_input.ts); touch always goes on to the surface. One stroke is one
// undo step, and so is one eraser press, however many strokes it removes.
// While Ctrl (Cmd) is held, the Select tool is on and shown in the toolbar
// until the key lifts.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { Circle, Diamond, Eraser, Frame, Hand, MousePointer2, PenLine, Plus, Shapes, Square, StickyNote, Type } from "lucide-solid";
import type { JSX } from "solid-js";
import { SHAPE_NAMES, type NewKind } from "./edit";
import { ColorSwatches } from "~/ui/color-swatches";
import { IconButton } from "~/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { NARROW, useMedia } from "~/ui/responsive";
import { Segmented } from "~/ui/segmented";
import { presetVar } from "./model";
import { erasedBy, INK_SIZES, makeStroke, readInk, strokeBox, writeInk, type InkPoint, type Sample, type Stroke } from "./ink";
import { drawnRect, MARGIN, overlaps, toCanvas, type Box } from "./viewport";
import { loadFreehand, strokePath } from "./ink_path";
import { LiveInk } from "./live_ink";
import { FirmwareInk, firmwareInkExists, firmwareInkOnly, firmwareInkWanted, REST_MS, type Shade } from "./firmware_ink";
import { MASKED, watchMask } from "./firmware_mask";
import { PenInput, selectModifier, type Ended, type Tool } from "./pen_input";
import { logEnd, logPress, type PenEnd, type PenPress } from "./pen_log";
import { PenCrosshair, penCrosshairOn } from "./pen_crosshair";
import type { InkSlot } from "./surface";
import { activeScheme } from "../theme";
import "../styles/canvas_ink.css";


// The eraser's reach, in screen pixels.
const ERASER_RADIUS = 8;
const TOOLS = ".canvas-ink-tools";
// The surface's own floating controls, which the surface already leaves alone.
const CHROME = "[data-canvas-chrome]";
// What a pen with the select tool leaves to the surface.
const SURFACE_TARGETS = "[data-node], [data-handle], .canvas-edge, .canvas-edge-input, [data-canvas-live]";
// The drawn region is narrowed again once it is this many screens wide.
const REGION_SHRINK = 4;
const contains = (outer: Box, inner: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
// The colour picker's names for the stroke colours it sets: the ink colour,
// then the JSON Canvas presets.
const SWATCH: Record<string, string | undefined> = { ink: undefined, red: "1", orange: "2", yellow: "3", green: "4", cyan: "5", purple: "6" };
const SWATCHES = Object.keys(SWATCH);
const swatchOf = (color: string | undefined) => SWATCHES.find((k) => SWATCH[k] === color) ?? "ink";
const SIZE_NAMES = ["Thin", "Medium", "Thick"];
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);
const SHAPE_TOOLS: [NewKind, () => JSX.Element][] = [
  ["rectangle", () => <Square size={14} />],
  ["ellipse", () => <Circle size={14} />],
  ["diamond", () => <Diamond size={14} />],
  ["sticky", () => <StickyNote size={14} />],
  ["frame", () => <Frame size={14} />]
];

export const inkFill = (color: string | undefined) => {
  const preset = presetVar(color);
  return color === undefined ? "var(--ink)" : preset ? `var(${preset}-line)` : color;
};

// The firmware draws in greys only: the ink colour as black (white-ish when
// dark), any other colour a step lighter.
const shadeOf = (color: string | undefined): Shade => {
  const dark = activeScheme(document.documentElement.dataset.theme || "system") === "dark";
  return color === undefined ? (dark ? 3 : 0) : dark ? 2 : 1;
};

type Freehand = Awaited<ReturnType<typeof loadFreehand>>;

export function InkLayer(props: { slot: InkSlot }) {
  const slot = props.slot;
  const [chosenTool, setTool] = createSignal<Tool>("select");
  // Ctrl or Cmd held: Select stands in for the chosen tool until it lifts.
  const [held, setHeld] = createSignal(false);
  // The Hand tool is desktop only, so a narrow canvas falls back to Select.
  const tool = (): Tool => (held() || (narrow() && chosenTool() === "hand") ? "select" : chosenTool());
  const [size, setSize] = createSignal<number>(INK_SIZES[1]);
  const [color, setColor] = createSignal<string | undefined>(undefined);
  const [colorsOpen, setColorsOpen] = createSignal(false);
  const [shapesOpen, setShapesOpen] = createSignal(false);
  let picked: NewKind | null = null;
  const narrow = useMedia(NARROW);
  const sizes = () => (
    <Segmented
      class="icon-segment"
      label="Size"
      value={String(size())}
      onChange={(v) => setSize(Number(v))}
      options={INK_SIZES.map((s, i) => [String(s), <Circle size={(s + 2) * 1.2} fill="currentColor" stroke="none" />, SIZE_NAMES[i]] as const)}
    />
  );
  const [freehand, setFreehand] = createSignal<Freehand | null>(null);
  // The stroke being drawn goes straight to the DOM, not through a signal
  // (./live_ink.ts).
  let liveEl!: SVGPathElement;
  let live: LiveInk | null = null;
  let inking = false;
  // Strokes the eraser has touched in this press, shown faded until it lifts.
  const [erasing, setErasing] = createSignal<ReadonlySet<string>>(new Set());
  const [mounted, setMounted] = createSignal(false);
  const crosshair = penCrosshairOn();
  const strokes = createMemo(() => readInk(slot.canvas));
  // The surface's box is read once per press, as reading it forces a
  // layout; the view is read for every sample, so a pan while the pen is
  // down still leaves the rest of the stroke under the pen.
  let pressed: { left: number; top: number } | null = null;
  const input = new PenInput((x, y) => (pressed ? toCanvas(slot.view(), x - pressed.left, y - pressed.top) : slot.toCanvas(x, y)));
  let last: Sample | null = null;
  // The last pointerdown drew or erased.
  let took = false;
  // The pointer drawing or erasing now, or last.
  let active: { id: number; type: string; press: PenPress | null } = { id: -1, type: "", press: null };

  // On a Supernote the firmware draws the live stroke (./firmware_ink.ts).
  // It is claimed once while the pen tool is out, and masked off the
  // controls, menus and dialogs over the canvas (./firmware_mask.ts). A pen
  // over anything else that covers the canvas turns it off, a moment later.
  const bridge = typeof window === "undefined" ? undefined : window.aquamarineAndroid;
  const firmware = bridge && !slot.readOnly && firmwareInkWanted() && firmwareInkExists(bridge) ? new FirmwareInk(bridge) : null;
  const [exposed, setExposed] = createSignal(false);
  // The firmware's ink drew this stroke too.
  let fast = false;
  // The firmware alone draws this stroke while it is written (firmwareInkOnly).
  const inkOnly = !!firmware && firmwareInkOnly();
  let quiet = false;
  const [resting, setResting] = createSignal(true);
  let rest: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(rest));
  if (firmware) {
    createEffect(() => {
      const on = mounted() && tool() === "pen" && !exposed();
      firmware.set(on, size() * slot.view().zoom * devicePixelRatio, shadeOf(color()));
    });
    // The firmware's marks stay right while every stroke is where it was:
    // a stroke added, here or by sync, leaves them be. One removed or moved
    // (undo, another device) clears them. Never while the pen is down, as a
    // clear then wipes the stroke being written; the lift clears them anyway.
    const keyOf = (s: Stroke) => `${s.id} ${s.points.length} ${s.points[0]} ${s.points.at(-1)}`;
    let had = new Set(untrack(strokes).map(keyOf));
    createEffect(on(strokes, (all) => {
      const now = new Set(all.map(keyOf));
      const changed = [...had].some((k) => !now.has(k));
      had = now;
      if (changed && !input.drawing) firmware.clear();
    }, { defer: true }));
    createEffect(on(slot.view, () => { if (!input.drawing) firmware.clear(); }, { defer: true }));
  }
  const hover = (e: PointerEvent) => {
    if (e.pointerType !== "pen" || input.drawing) return;
    const t = e.target;
    if (!(t instanceof Element) || slot.root.contains(t) || t.closest(MASKED)) return setExposed(false);
    // Outside the canvas, the mask's bands cover it already.
    const r = slot.root.getBoundingClientRect();
    setExposed(e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom);
  };
  // On the document, so a pen press anywhere while the firmware draws, the
  // controls included, has its marks cleared.
  const penPressed = (e: PointerEvent) => { if (e.pointerType === "pen") firmware?.pressed(); };
  const penLifted = (e: PointerEvent) => { if (e.pointerType === "pen") firmware?.lifted(); };
  const PEN_EVENTS = [["pointerover", hover], ["pointerdown", penPressed], ["pointerup", penLifted], ["pointercancel", penLifted]] as const;

  const load = () => { if (!freehand()) void loadFreehand().then(setFreehand); };
  createEffect(() => { if (strokes().length) load(); });

  // A stroke's path and box, kept by id. A stroke's shape never changes once
  // drawn, and a move shifts every point alike, so a moved stroke is drawn
  // from its kept path, shifted by (dx, dy).
  type Kept = { first: InkPoint; last: InkPoint; count: number; box: Box; d?: string };
  const kept = new Map<string, Kept>();
  const keptOf = (s: Stroke) => {
    const first = s.points[0], last = s.points[s.points.length - 1];
    let k = kept.get(s.id);
    const dx = k ? first[0] - k.first[0] : 0, dy = k ? first[1] - k.first[1] : 0;
    if (k && k.count === s.points.length && last[0] - k.last[0] === dx && last[1] - k.last[1] === dy) return { k, dx, dy };
    kept.set(s.id, (k = { first, last, count: s.points.length, box: strokeBox(s) }));
    return { k, dx: 0, dy: 0 };
  };
  const pathOf = (fh: Freehand, s: Stroke) => {
    const { k, dx, dy } = keptOf(s);
    k.d ??= strokePath(fh, s);
    return { d: k.d, shift: dx || dy ? `translate(${dx} ${dy})` : undefined };
  };
  const boxOf = (s: Stroke): Box => {
    const { k, dx, dy } = keptOf(s);
    return { ...k.box, x: k.box.x + dx, y: k.box.y + dy };
  };
  const byId = createMemo(() => new Map(strokes().map((s) => [s.id, s])));
  createEffect(() => {
    const ids = byId();
    for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id);
  });

  // Only strokes in `region` are in the DOM: the screen and a margin
  // around it. It moves only when the screen leaves it or zooms well inside
  // it, so panning within the margin changes nothing.
  const [screen, setScreen] = createSignal({ width: 0, height: 0 });
  const [region, setRegion] = createSignal<Box | null>(null);
  createEffect(() => {
    const v = slot.view();
    const { width, height } = screen();
    if (!width || !height) return;
    const seen = drawnRect(v, width, height, 0);
    const r = untrack(region);
    if (!r || !contains(r, seen) || r.width > seen.width * REGION_SHRINK) setRegion(drawnRect(v, width, height, MARGIN));
  });
  // With firmwareInkOnly, the paths drawn stay as they are while the pen
  // writes, and new strokes appear once it has rested.
  const shown = createMemo<string[]>((before) => {
    if (!resting() && before) return before;
    const r = region();
    const all = strokes();
    return (r ? all.filter((s) => overlaps(boxOf(s), r)) : all).map((s) => s.id);
  });

  const inTools = (e: Event) => e.target instanceof Element && !!e.target.closest(TOOLS);
  const inChrome = (e: Event) => e.target instanceof Element && !!e.target.closest(CHROME);

  function finish(pointerId: number) {
    slot.root.releasePointerCapture?.(pointerId);
    slot.setDrawing(false);
    inking = false;
    pressed = null;
    setErasing(new Set<string>());
    last = null;
  }

  function erase(to: Sample) {
    const from = last ?? to;
    last = to;
    const hit = erasedBy(strokes(), from, to, ERASER_RADIUS / slot.view().zoom).filter((id) => !erasing().has(id));
    if (hit.length) setErasing(new Set([...erasing(), ...hit]));
  }

  function down(e: PointerEvent) {
    // The last stroke's pointerup never came: it ends here, kept.
    if (input.drawing && e.pointerType === active.type) complete(input.end()!, "no pointerup");
    // Read before setExposed, which may turn it on: the firmware draws only
    // presses that begin while it is on.
    const firmwareOn = !!firmware?.on;
    const press = e.pointerType === "pen" ? logPress(firmware && tool() === "pen" ? !firmwareOn : null) : null;
    took = false;
    setHeld(selectModifier(e));
    // A press also says where the pen is, in case its hover never arrived;
    // such a press still gets the page's live path.
    if (firmware && e.pointerType === "pen") setExposed(false);
    if (inTools(e)) {
      // The tools' own buttons; the surface must not pan or select from them.
      e.stopPropagation();
      logEnd(press, "toolbar");
      return;
    }
    if (slot.readOnly || inChrome(e)) {
      logEnd(press, slot.readOnly ? "read-only" : "toolbar");
      return;
    }
    const onCard = e.target instanceof Element && !!e.target.closest(SURFACE_TARGETS);
    const box = slot.root.getBoundingClientRect();
    pressed = { left: box.left, top: box.top };
    const what = input.down(e, tool(), { onCard, panning: slot.root.classList.contains("panning") });
    took = what !== "pass";
    if (!took) {
      pressed = null;
      logEnd(press, "passed");
      return;
    }
    active = { id: e.pointerId, type: e.pointerType, press };
    e.stopPropagation();
    e.preventDefault();
    slot.root.setPointerCapture?.(e.pointerId);
    slot.setDrawing(true);
    // The eraser end may leave the firmware's ink too; it is cleared at the lift.
    fast = firmwareOn && e.pointerType === "pen";
    if (what === "erase") {
      last = null;
      for (const s of input.samplesSoFar) erase(s);
    } else {
      load();
      inking = true;
      quiet = inkOnly && fast;
      if (quiet) {
        clearTimeout(rest);
        setResting(false);
        return;
      }
      // Drawn under the firmware's ink too, in case the firmware draws nothing.
      live ??= new LiveInk(liveEl);
      live.begin(input.samplesSoFar[0], { color: inkFill(color()), width: size() });
    }
  }

  function move(e: PointerEvent) {
    if (!input.drawing) return;
    const added = input.move(e);
    if (active.press && e.pointerId === active.id) active.press.moves++;
    if (!added.length) return;
    e.stopPropagation();
    if (inking) { if (!quiet) live?.add(added); }
    else for (const s of added) erase(s);
  }

  // The drawn stroke stays until its smoothed outline is drawn, which waits
  // for perfect-freehand on a first stroke, so the line never blinks out.
  let shownAs = 0;
  function clearLive() {
    const mine = ++shownAs;
    if (freehand()) live?.clear();
    else void loadFreehand().then(() => queueMicrotask(() => { if (mine === shownAs && !inking) live?.clear(); }));
  }

  // Saves a stroke or an eraser press however it ended: a pointercancel or a
  // lost pointerup keeps what was drawn, as the firmware has drawn it already.
  function complete(done: Ended, end: PenEnd) {
    const gone = erasing();
    const drew = inking;
    const wasFast = fast;
    finish(active.id);
    if (done.erase) {
      if (gone.size) slot.commit(writeInk(slot.canvas, strokes().filter((s) => !gone.has(s.id))));
      if (wasFast) firmware?.clear();
      logEnd(active.press, "erased", done.samples.length);
      return;
    }
    const stroke = makeStroke(done.samples, { size: size(), color: color(), pen: done.pen });
    if (stroke) slot.commit(writeInk(slot.canvas, [...strokes(), stroke]));
    logEnd(active.press, stroke ? end : "empty", done.samples.length);
    if (quiet) {
      quiet = false;
      rest = setTimeout(() => setResting(true), REST_MS);
    } else if (drew) clearLive();
  }

  function up(e: PointerEvent) {
    const done = input.up(e);
    if (!done) return;
    e.stopPropagation();
    complete(done, "drawn");
  }

  function cancel(e: PointerEvent) {
    const done = input.cancel(e);
    if (!done) return;
    e.stopPropagation();
    // Only a pen's: the firmware has drawn it. A mouse's is dropped.
    if (done.pen) return complete(done, "cancelled");
    finish(active.id);
    live?.clear();
  }

  function key(e: KeyboardEvent) {
    if (inTools(e)) {
      e.stopPropagation();
      return;
    }
    if (slot.readOnly || inChrome(e) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable=true], [contenteditable=''], [data-canvas-live]")) return;
    const k = e.key.toLowerCase();
    if (k === "p" || k === "e" || (k === "h" && !narrow())) {
      e.preventDefault();
      e.stopPropagation();
      const next: Tool = k === "p" ? "pen" : k === "e" ? "eraser" : "hand";
      setTool(tool() === next ? "select" : next);
    } else if (k === "escape" && tool() !== "select") {
      // Only the tool goes; the selection and any editing stay.
      e.preventDefault();
      e.stopPropagation();
      setTool("select");
    }
  }

  // A double-click whose presses drew or erased is not the surface's: on
  // empty space it would start a text card.
  function dblclick(e: MouseEvent) {
    if (!took) return;
    e.stopPropagation();
    e.preventDefault();
  }

  // On window and capturing, so the toolbar follows Ctrl wherever focus is,
  // the toolbar's own key handler cannot hide it, and a release outside the
  // canvas or a switch away still ends it.
  const modifier = (e: KeyboardEvent) => { if (e.key === "Control" || e.key === "Meta") setHeld(e.type === "keydown"); };
  const release = () => setHeld(false);

  onMount(() => {
    const root = slot.root;
    window.addEventListener("keydown", modifier, true);
    window.addEventListener("keyup", modifier, true);
    window.addEventListener("blur", release);
    root.addEventListener("pointerdown", down, true);
    root.addEventListener("pointermove", move, true);
    root.addEventListener("pointerup", up, true);
    root.addEventListener("pointercancel", cancel, true);
    root.addEventListener("keydown", key, true);
    root.addEventListener("dblclick", dblclick, true);
    if (firmware) for (const [type, f] of PEN_EVENTS) document.addEventListener(type, f, true);
    const measure = () => { const r = root.getBoundingClientRect(); setScreen({ width: r.width, height: r.height }); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    const unmask = firmware ? watchMask(root, (m) => firmware.mask(m.area, m.controls)) : undefined;
    setMounted(true);
    onCleanup(() => {
      ro.disconnect();
      unmask?.();
      window.removeEventListener("keydown", modifier, true);
      window.removeEventListener("keyup", modifier, true);
      window.removeEventListener("blur", release);
      root.removeEventListener("pointerdown", down, true);
      root.removeEventListener("pointermove", move, true);
      root.removeEventListener("pointerup", up, true);
      root.removeEventListener("pointercancel", cancel, true);
      root.removeEventListener("keydown", key, true);
      root.removeEventListener("dblclick", dblclick, true);
      for (const [type, f] of PEN_EVENTS) document.removeEventListener(type, f, true);
      firmware?.dispose();
      if (input.drop()) {
        slot.setDrawing(false);
        logEnd(active.press, "canvas closed");
      }
      live?.clear();
      delete root.dataset.inkTool;
    });
  });
  createEffect(() => { if (mounted()) slot.root.dataset.inkTool = tool(); });

  return (
    <>
      <svg class="canvas-ink" aria-hidden="true">
        <Show when={freehand()}>
          {(fh) => (
            <>
              {/* By id, so a change elsewhere in the canvas keeps the paths' elements. */}
              <For each={shown()}>
                {(id) => (
                  <Show when={byId().get(id)}>
                    {(s) => {
                      const p = createMemo(() => pathOf(fh(), s()));
                      return <path d={p().d} transform={p().shift} fill={inkFill(s().color)} class={erasing().has(id) ? "erasing" : undefined} />;
                    }}
                  </Show>
                )}
              </For>
            </>
          )}
        </Show>
      </svg>
      {/* Its own SVG, so a change to it leaves the strokes' layout alone. */}
      <svg class="canvas-ink" aria-hidden="true"><path class="canvas-ink-live" ref={liveEl} /></svg>
      <Show when={mounted() && crosshair}>
        <Portal mount={slot.root}><PenCrosshair root={slot.root} /></Portal>
      </Show>
      <Show when={mounted() && !slot.readOnly}>
        <Portal mount={slot.root}>
          <div class="canvas-ink-tools" role="toolbar" aria-label="Pen" data-bottom-chrome>
            <Segmented<Tool>
              class="icon-segment"
              label="Tool"
              value={tool()}
              onChange={setTool}
              options={[
                ["select", <MousePointer2 size={14} />, "Select"],
                // A phone's finger pans already, and its bar has no room.
                ...(narrow() ? [] : [["hand", <Hand size={14} />, "Hand", "Hand (H)"] as const]),
                ["pen", <PenLine size={14} />, "Pen", "Pen (P)"],
                ["eraser", <Eraser size={14} />, "Eraser", "Eraser (E)"]
              ]}
            />
            <IconButton size="sm" label="Add text card" title="Add text card (double-click)" onClick={() => slot.addText()}><Type size={14} /></IconButton>
            <Popover open={shapesOpen()} onOpenChange={setShapesOpen} placement="top">
              <PopoverTrigger as={IconButton} size="sm" label="Add shape"><Shapes size={14} /></PopoverTrigger>
              {/* A picked shape is being edited, so focus stays with it, not the trigger. */}
              <PopoverContent class="canvas-shape-picker flex w-auto gap-1 p-1" arrowKeys data-canvas-chrome onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                onCloseAutoFocus={(e: Event) => { if (picked) { picked = null; e.preventDefault(); } }}>
                <For each={SHAPE_TOOLS}>{([kind, icon]) => (
                  <IconButton size="sm" label={SHAPE_NAMES[kind]} onClick={() => { picked = kind; setShapesOpen(false); slot.addNew(kind); }}>{icon()}</IconButton>
                )}</For>
              </PopoverContent>
            </Popover>
            <Show when={slot.openAdd}>{(go) => <IconButton size="sm" label="Add note or record" title="Add note or record ([[)" onClick={() => go()()}><Plus size={14} /></IconButton>}</Show>
            {/* The chosen tool's, so holding Ctrl does not shift the toolbar. */}
            <Show when={chosenTool() === "pen"}>
              <Show when={!narrow()}>{sizes()}</Show>
              <Popover open={colorsOpen()} onOpenChange={setColorsOpen} placement="top">
                <PopoverTrigger as={IconButton} size="sm" label={narrow() ? "Size and colour" : `Colour: ${capital(swatchOf(color()))}`}>
                  <Circle size={14} fill={inkFill(color())} stroke="none" />
                </PopoverTrigger>
                {/* Solid hands a portal's events on to the surface, which would take the press. */}
                <PopoverContent class="flex w-auto flex-col items-start gap-2 p-2" data-canvas-chrome onPointerDown={(e: PointerEvent) => e.stopPropagation()}>
                  {/* A phone's bar has no room for the sizes. */}
                  <Show when={narrow()}>{sizes()}</Show>
                  {/* A click or tap picks and closes; arrow keys move the choice and leave it open. */}
                  <div onClick={() => setColorsOpen(false)}>
                    <ColorSwatches label="Colour" colors={SWATCHES} value={swatchOf(color())} onChange={(n) => setColor(SWATCH[n])} fill={(n) => inkFill(SWATCH[n])} />
                  </div>
                </PopoverContent>
              </Popover>
            </Show>
          </div>
        </Portal>
      </Show>
    </>
  );
}
