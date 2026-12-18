// Handwriting over any container of text: a note in read mode, a task's
// notes. Loaded only once Handwriting is on and a surface shows.
//
// - A pen draws whenever it is over the surface; touch still scrolls; a
//   mouse draws only with the pen tool the host turns on (`tool`).
// - Strokes within GROUP_MS of each other form a group, anchored when the
//   pen has rested (./group.ts) and saved (./cache.ts).
// - Groups are drawn where their words are laid out now, again whenever the
//   width, the text, a font or an image changes; one whose words are gone
//   is listed under Loose ink and never deleted.
// - A pen's eraser end, or the eraser tool, erases whole groups, with Undo.
// - On a Supernote the firmware draws the live stroke (../canvas/firmware_ink.ts).
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js";
import { Eraser, PenTool, Undo2 } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
import type { Store } from "../store";
import { undoNote } from "../notify";
import { InkCapture } from "./capture";
import { loadFreehand, strokePath } from "./path";
import { erasedBy, type InkPoint, type Sample, type Stroke } from "./stroke";
import type { Ended, Tool } from "./pen_input";
import type { PenEnd } from "../canvas/pen_log";
import { LiveInk } from "../canvas/live_ink";
import { FirmwareInk, firmwareInkExists, firmwareInkWanted, type Shade } from "../canvas/firmware_ink";
import { MASKED, maskOf } from "../canvas/firmware_mask";
import { activeScheme } from "../theme";
import { inkCache, type InkGroup, type Target } from "./cache";
import { encodeGroup, looseGroup, placeGroup, ready, type InkData, type Placed } from "./group";
import { readText, type TextModel } from "./text";
import "../styles/ink.css";

// Strokes closer together in time than this are one group.
export const GROUP_MS = 600;
// Pen width in CSS pixels.
const SIZE = 2.5;
// The eraser's reach in CSS pixels.
const ERASER_RADIUS = 8;

export type MouseTool = "pen" | "eraser" | null;

export interface InkSurfaceProps {
  store: Store;
  // Null while the note or task is not saved yet: nothing is drawn.
  target: Target | null;
  // What a mouse does; a pen always draws.
  tool?: Accessor<MouseTool>;
  setTool?: (tool: MouseTool) => void;
  // A textarea whose value is the text, measured through a copy laid out
  // the same way; otherwise the surface's own text.
  field?: Accessor<HTMLTextAreaElement | undefined>;
  // Changes when the content is rendered again.
  version?: Accessor<unknown>;
  class?: string;
  children: JSX.Element;
}

type Freehand = Awaited<ReturnType<typeof loadFreehand>>;
interface Drawn { id: string; d: string; loose?: Placed }

const shade = (): Shade => (activeScheme(document.documentElement.dataset.theme || "system") === "dark" ? 3 : 0);

export default function InkSurface(props: InkSurfaceProps) {
  let root!: HTMLDivElement;
  let mirror: HTMLDivElement | undefined;
  let liveEl!: SVGPathElement;
  const cache = inkCache(props.store);
  // A target with a field (an event's description) shows that field's groups only.
  const groups = createMemo(() => {
    const target = props.target;
    if (!target) return [];
    return cache.groups(target)().filter((g) => !target.field || g.field === target.field);
  });
  const mouseTool = () => props.tool?.() ?? null;

  const [freehand, setFreehand] = createSignal<Freehand | null>(null);
  void loadFreehand().then(setFreehand);
  const [wasm, setWasm] = createSignal(false);
  void ready.then(() => setWasm(true));

  // Layout: bumped once per frame after anything that moves the text.
  const [tick, setTick] = createSignal(0);
  let frame = 0;
  let visible = true;
  let dirty = false;
  const schedule = () => {
    if (!visible) { dirty = true; return; }
    frame ||= requestAnimationFrame(() => { frame = 0; setTick((t) => t + 1); });
  };
  onCleanup(() => cancelAnimationFrame(frame));

  const textRoot = (): Node => (props.field?.() && mirror ? mirror : root);

  // The textarea's copy: same box and type, hidden, holding its value.
  function syncMirror() {
    const field = props.field?.();
    if (!field || !mirror) return;
    const s = getComputedStyle(field);
    // Longhands: Chromium answers "" for the `font` shorthand when the
    // field sets a font feature it can't express.
    for (const k of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "fontVariant", "fontFeatureSettings", "fontKerning", "letterSpacing", "wordSpacing", "lineHeight", "textTransform", "whiteSpace", "wordBreak", "overflowWrap", "padding", "borderWidth", "borderStyle", "boxSizing", "textIndent", "tabSize", "direction"] as const) mirror.style[k] = s[k];
    mirror.style.width = `${field.offsetWidth}px`;
    mirror.style.left = `${field.offsetLeft}px`;
    mirror.style.top = `${field.offsetTop}px`;
    mirror.textContent = field.value;
  }

  // Where every group is drawn now.
  const layout = createMemo(() => {
    tick();
    const all = groups();
    if (!wasm() || !root) return { model: null as TextModel | null, placed: new Map<string, Placed | null>(), content: 0 };
    syncMirror();
    const model = readText(textRoot());
    const box = root.getBoundingClientRect();
    const placed = new Map<string, Placed | null>();
    for (const g of all) if (g.data) placed.set(g.id, placeGroup(model, g.data, box, box.width));
    // The height without the room this surface added below the text.
    const content = box.height - (parseFloat(root.style.paddingBottom) || 0);
    return { model, placed, content };
  });

  // A group's path data, kept by group, width and text, as a re-layout
  // that moved nothing should not run perfect-freehand again.
  const paths = new Map<string, { key: string; d: string }>();
  function pathOf(fh: Freehand, id: string, p: Placed, pen: boolean, key: string): string {
    const kept = paths.get(id);
    if (kept?.key === key) return kept.d;
    const d = p.segments.map((points, i) => strokePath(fh, { id: `${id}-${i}`, points: points.map(([x, y, pr]) => (pen && pr >= 0 ? [x, y, pr] : [x, y]) as InkPoint), size: p.width, ...(pen && { pen: true }) })).join("");
    paths.set(id, { key, d });
    return d;
  }

  const drawn = createMemo<Drawn[]>(() => {
    const fh = freehand();
    const { placed } = layout();
    if (!fh) return [];
    const out: Drawn[] = [];
    for (const g of groups()) {
      if (!g.data) continue;
      const p = placed.get(g.id);
      if (!p) continue;
      const key = `${p.width}:${JSON.stringify(p.segments)}`;
      out.push({ id: g.id, d: pathOf(fh, g.id, p, g.data.pen, key) });
    }
    return out;
  });

  const loose = createMemo(() => {
    const fh = freehand();
    const { placed, model } = layout();
    if (!fh || !model) return [];
    return groups()
      .filter((g) => g.data && placed.get(g.id) === null)
      .map((g) => {
        const p = looseGroup(g.data!);
        return { id: g.id, d: pathOf(fh, `${g.id}:loose`, p, g.data!.pen, "loose"), loose: p };
      });
  });
  const locked = () => groups().filter((g) => g.locked).length;

  // Room below the text for groups drawn past its end.
  const below = createMemo(() => {
    const { placed, content } = layout();
    let bottom = 0;
    for (const p of placed.values()) if (p) for (const s of p.segments) for (const pt of s) bottom = Math.max(bottom, pt[1] + p.width);
    return Math.max(0, Math.ceil(bottom - content + 8));
  });

  // Strokes of the group being written, in pixels from the surface's corner.
  const [pending, setPending] = createSignal<Sample[][]>([]);
  let pendingPen = false;
  let pendingTarget: Target | null = null;
  let groupTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingPath = createMemo(() => {
    const fh = freehand();
    if (!fh) return "";
    return pending().map((s, i) => strokePath(fh, { id: `p${i}`, points: s.map((p) => (pendingPen ? [p.x, p.y, p.pressure ?? 0.5] : [p.x, p.y]) as InkPoint), size: SIZE, ...(pendingPen && { pen: true }) })).join("");
  });

  // Groups drawn here this session, newest last, for Undo.
  const [drawnHere, setDrawnHere] = createSignal<{ target: Target; id: string; data: InkData }[]>([]);

  function finishGroup() {
    clearTimeout(groupTimer);
    groupTimer = undefined;
    const strokes = pending();
    const target = props.target;
    if (!strokes.length || !target || !wasm()) return;
    // Another note or task now shows here: the strokes' words are gone.
    if (target.kind !== pendingTarget?.kind || target.id !== pendingTarget.id) {
      setPending([]);
      return;
    }
    syncMirror();
    const data = encodeGroup(readText(textRoot()), strokes, root.getBoundingClientRect(), { size: SIZE, color: null, pen: pendingPen });
    setPending([]);
    firmware?.clear();
    if (!data) return;
    const id = crypto.randomUUID();
    setDrawnHere((list) => [...list, { target, id, data }]);
    void cache.add(target, id, data);
  }

  function undo() {
    if (pending().length) { setPending((s) => s.slice(0, -1)); return; }
    const last = drawnHere().at(-1);
    if (!last) return;
    setDrawnHere((list) => list.slice(0, -1));
    void cache.remove(last.target, last.id);
  }

  // Erasing: the groups the eraser has touched in this press, faded until it lifts.
  const [erasing, setErasing] = createSignal<ReadonlySet<string>>(new Set());
  let lastErase: Sample | null = null;
  function erase(to: Sample) {
    const from = lastErase ?? to;
    lastErase = to;
    const { placed } = layout();
    const strokes: Stroke[] = [];
    for (const [id, p] of placed) if (p) p.segments.forEach((s, i) => strokes.push({ id: `${id}|${i}`, points: s.map(([x, y]) => [x, y] as InkPoint), size: p.width }));
    const hit = new Set(erasedBy(strokes, from, to, ERASER_RADIUS).map((s) => s.split("|")[0]));
    // A stroke of the group still being written goes with the group.
    if (pending().some((s) => erasedBy([{ id: "p", points: s.map((p) => [p.x, p.y] as InkPoint), size: SIZE }], from, to, ERASER_RADIUS).length)) setPending([]);
    if ([...hit].some((id) => !erasing().has(id))) setErasing(new Set([...erasing(), ...hit]));
  }

  function eraseGroups(ids: string[]) {
    const target = props.target;
    if (!target || !ids.length) return;
    const gone = groups().filter((g) => ids.includes(g.id) && g.data);
    for (const g of gone) void cache.remove(target, g.id);
    setDrawnHere((list) => list.filter((d) => !ids.includes(d.id)));
    undoNote(gone.length === 1 ? "Erased ink" : `Erased ${gone.length} groups of ink`, async () => {
      for (const g of gone) await cache.add(target, g.id, g.data!);
    }, async () => {
      for (const g of gone) await cache.remove(target, g.id);
    });
  }

  // On a Supernote the firmware draws under the nib while the pen is over
  // the surface; it is cleared once the page has drawn the group, and when
  // the page scrolls, as its layer stays where it was drawn on the screen.
  const bridge = typeof window === "undefined" ? undefined : window.aquamarineAndroid;
  const firmware = bridge && firmwareInkWanted() && firmwareInkExists(bridge) ? new FirmwareInk(bridge) : null;
  let firmwareOn = false;
  onCleanup(() => firmware?.dispose());

  let inking = false;
  let live: LiveInk | null = null;
  const capture = new InkCapture({
    get root() { return root; },
    tool: (): Tool => mouseTool() ?? "pen",
    toPoint: (x, y, box) => {
      const b = box ?? root.getBoundingClientRect();
      return { x: x - b.left, y: y - b.top };
    },
    press: (e) => {
      firmwareOn = !!firmware?.on;
      return firmware && e.pointerType === "pen" ? !firmwareOn : null;
    },
    refuse: (e): PenEnd | null => {
      if (!props.target) return "read-only";
      if (e.target instanceof Element && e.target.closest(".ink-tools, a, button, input, textarea:not([data-ink-field]), select")) return e.pointerType === "pen" ? "toolbar" : "passed";
      // A mouse draws only with a tool chosen; touch never does.
      if (e.pointerType !== "pen" && !mouseTool()) return "passed";
      return null;
    },
    where: () => ({}),
    setDrawing: (drawing) => root.classList.toggle("inking", drawing),
    start: (what, sofar, e) => {
      if (what === "erase") {
        lastErase = null;
        for (const s of sofar) erase(s);
        return;
      }
      clearTimeout(groupTimer);
      // A group is drawn with one kind of pointer.
      if (pending().length && pendingPen !== (e.pointerType === "pen")) finishGroup();
      pendingPen = e.pointerType === "pen";
      if (!pending().length) pendingTarget = props.target;
      inking = true;
      live ??= new LiveInk(liveEl);
      live.begin(sofar[0], { color: "var(--ink)", width: SIZE });
    },
    samples: (added) => {
      if (inking) live?.add(added);
      else for (const s of added) erase(s);
    },
    end: (done: Ended, end: PenEnd): PenEnd => {
      if (done.erase) {
        const ids = [...erasing()];
        setErasing(new Set<string>());
        lastErase = null;
        eraseGroups(ids);
        if (firmwareOn) firmware?.clear();
        return "erased";
      }
      inking = false;
      live?.clear();
      if (!done.samples.length) return "empty";
      setPending((s) => [...s, done.samples]);
      groupTimer = setTimeout(finishGroup, GROUP_MS);
      return end;
    },
    dropped: () => { inking = false; live?.clear(); }
  });

  // A pen near the surface stops the page scrolling under it, so its
  // strokes are not cancelled; touch scrolls as before.
  const penNear = (e: PointerEvent) => {
    if (e.pointerType !== "pen") return;
    root.dataset.penNear = "";
    if (firmware && props.target) {
      const m = maskOf(root);
      firmware.mask(m.area, m.controls);
      firmware.set(!(e.target instanceof Element && e.target.closest(MASKED)), SIZE * devicePixelRatio, shade());
    }
  };
  const penAway = (e: PointerEvent) => {
    if (e.pointerType !== "pen") return;
    delete root.dataset.penNear;
    firmware?.set(false);
  };
  const penPressed = (e: PointerEvent) => { if (e.pointerType === "pen") firmware?.pressed(); };
  const penLifted = (e: PointerEvent) => { if (e.pointerType === "pen") firmware?.lifted(); };
  const scrolled = () => { if (!capture.drawing) firmware?.clear(); schedule(); };

  function key(e: KeyboardEvent) {
    if (!mouseTool() || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.shiftKey) return;
    if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable=true]")) return;
    e.preventDefault();
    undo();
  }

  onMount(() => {
    const detach = capture.attach();
    root.addEventListener("pointerover", penNear);
    root.addEventListener("pointerleave", penAway);
    document.addEventListener("pointerdown", penPressed, true);
    document.addEventListener("pointerup", penLifted, true);
    document.addEventListener("pointercancel", penLifted, true);
    document.addEventListener("scroll", scrolled, true);
    document.addEventListener("keydown", key);
    // Fonts and images move the text once they load.
    root.addEventListener("load", schedule, true);
    void document.fonts?.ready.then(schedule);
    const resized = new ResizeObserver(schedule);
    resized.observe(root);
    const changed = new MutationObserver((records) => {
      if (records.some((r) => !(r.target instanceof Element && r.target.closest(".ink-surface-layer, .ink-mirror")) && !(r.target.parentElement?.closest(".ink-surface-layer, .ink-mirror")))) schedule();
    });
    changed.observe(root, { subtree: true, childList: true, characterData: true });
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && dirty) { dirty = false; schedule(); }
    });
    seen.observe(root);
    const field = props.field?.();
    field?.addEventListener("input", schedule);
    // A group still being written when the surface goes is saved.
    const hidden = () => { if (document.visibilityState === "hidden") finishGroup(); };
    document.addEventListener("visibilitychange", hidden);
    onCleanup(() => {
      detach();
      capture.drop();
      finishGroup();
      root.removeEventListener("pointerover", penNear);
      root.removeEventListener("pointerleave", penAway);
      document.removeEventListener("pointerdown", penPressed, true);
      document.removeEventListener("pointerup", penLifted, true);
      document.removeEventListener("pointercancel", penLifted, true);
      document.removeEventListener("scroll", scrolled, true);
      document.removeEventListener("keydown", key);
      document.removeEventListener("visibilitychange", hidden);
      root.removeEventListener("load", schedule, true);
      field?.removeEventListener("input", schedule);
      resized.disconnect();
      changed.disconnect();
      seen.disconnect();
    });
  });
  createEffect(on(() => props.version?.(), schedule, { defer: true }));
  // The firmware's marks are right until the page draws the strokes itself.
  createEffect(on(drawn, () => { if (!capture.drawing && !pending().length) firmware?.clear(); }, { defer: true }));

  return (
    <div
      ref={root}
      class={`ink-surface${props.class ? ` ${props.class}` : ""}`}
      classList={{ "ink-tool": !!mouseTool() }}
      style={{ "padding-bottom": below() > 8 ? `${below()}px` : undefined }}
    >
      <Show when={mouseTool() && props.setTool}>
        <div class="ink-tools" role="toolbar" aria-label="Handwriting">
          <IconButton size="sm" label="Pen" pressed={mouseTool() === "pen"} onClick={() => props.setTool!("pen")}><PenTool size={14} /></IconButton>
          <IconButton size="sm" label="Eraser" pressed={mouseTool() === "eraser"} onClick={() => props.setTool!("eraser")}><Eraser size={14} /></IconButton>
          <IconButton size="sm" label="Undo" disabled={!drawnHere().length && !pending().length} onClick={undo}><Undo2 size={14} /></IconButton>
        </div>
      </Show>
      {props.children}
      <Show when={props.field}>
        <div ref={mirror} class="ink-mirror" aria-hidden="true" />
      </Show>
      <svg class="ink-surface-layer" aria-hidden="true">
        <For each={drawn()}>{(g) => <path d={g.d} class="ink-group" classList={{ erasing: erasing().has(g.id) }} />}</For>
        <path d={pendingPath()} class="ink-group" />
        <path ref={liveEl} class="ink-live" />
      </svg>
      <Show when={loose().length || locked()}>
        <section class="ink-loose" aria-label="Loose ink">
          <h3>Loose ink<span class="ink-loose-count">{loose().length + locked()}</span></h3>
          <ul>
            <For each={loose()}>{(g) => {
              const xs = () => g.loose!.segments.flat().map((p) => p[0]);
              const ys = () => g.loose!.segments.flat().map((p) => p[1]);
              const box = () => {
                const pad = g.loose!.width + 2;
                const [x0, y0] = [Math.min(...xs()) - pad, Math.min(...ys()) - pad];
                return `${x0} ${y0} ${Math.max(...xs()) + pad - x0} ${Math.max(...ys()) + pad - y0}`;
              };
              return (
                <li>
                  <svg viewBox={box()} class="ink-loose-group" role="img" aria-label="Ink whose words were removed"><path d={g.d} class="ink-group" /></svg>
                  <IconButton size="sm" label="Erase" onClick={() => eraseGroups([g.id])}><Eraser size={14} /></IconButton>
                </li>
              );
            }}</For>
            <Show when={locked()}>{(n) => <li class="muted">{n() === 1 ? "1 group can't be opened on this device" : `${n()} groups can't be opened on this device`}</li>}</Show>
          </ul>
        </section>
      </Show>
    </div>
  );
}

export type { InkGroup };
