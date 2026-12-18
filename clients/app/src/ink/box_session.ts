// Handwriting over boxes (./box.ts), as one surface draws it: the groups of
// its scopes, placed on the boxes laid out now, and the strokes, erasing and
// Undo of the person writing. The pointer side is the surface's own: the
// calendar captures it itself (./boxes.tsx), and an extension's frame sends
// its strokes and boxes as messages (../extensions/frame_ink.ts).
//
// - Strokes within GROUP_MS of each other form a group, saved to the box
//   under its middle (the smallest one, so an event's block rather than its
//   day).
// - A group whose box is not laid out is not drawn. A group whose key is
//   gone is drawn on a box of the same target whose text starts as the
//   group's box did, so ink on a recipe step follows the step.
import { createMemo, createSignal, type Accessor } from "solid-js";
import { undoNote } from "../notify";
import type { Store } from "../store";
import { encodeBox, placeBox, type Rect } from "./box";
import { inkCache, type InkGroup, type Scope, type Target } from "./cache";
import { ready, type InkData, type Placed } from "./group";
import { loadFreehand, strokePath } from "./path";
import { erasedBy, type InkPoint, type Sample, type Stroke } from "./stroke";

// Strokes closer together in time than this are one group.
export const GROUP_MS = 600;
// Pen width in CSS pixels.
export const SIZE = 2.5;
// The eraser's reach in CSS pixels.
const ERASER_RADIUS = 8;

// A box a group can be written on: its key, where it is from the surface's
// corner, and the start of its text.
export interface KeyedBox { key: string; rect: Rect; text: string }

export interface BoxInkHost {
  store: Store;
  scopes: Scope[];
  // The key of the box a stored group is on, or null to leave it out.
  keyOf(g: InkGroup): string | null;
  // Where a group written on the box with this key is saved, and the scope
  // it shows in; null when ink cannot go there.
  targetOf(key: string): { target: Target; scope: Scope } | null;
}

type Freehand = Awaited<ReturnType<typeof loadFreehand>>;
export interface Drawn { id: string; d: string }

function pathOf(fh: Freehand, id: string, p: Placed, pen: boolean) {
  return p.segments.map((points, i) => strokePath(fh, { id: `${id}-${i}`, points: points.map(([x, y, pr]) => (pen && pr >= 0 ? [x, y, pr] : [x, y]) as InkPoint), size: p.width, ...(pen && { pen: true }) })).join("");
}

// The smallest box holding the point, else the nearest.
function boxAt(boxes: Iterable<KeyedBox>, x: number, y: number): KeyedBox | null {
  let best: KeyedBox | null = null;
  let score = Infinity;
  for (const b of boxes) {
    const { left, top, width, height } = b.rect;
    const dx = x < left ? left - x : x > left + width ? x - left - width : 0;
    const dy = y < top ? top - y : y > top + height ? y - top - height : 0;
    // Outside every box counts its distance far above any area.
    const s = dx || dy ? 1e12 + Math.hypot(dx, dy) : width * height;
    if (s < score) { best = b; score = s; }
  }
  return best;
}

export class BoxInk {
  private readonly cache;
  readonly groups: Accessor<InkGroup[]>;
  readonly placed: Accessor<Map<string, Placed>>;
  readonly drawn: Accessor<Drawn[]>;
  readonly pendingPath: Accessor<string>;
  readonly erasing: Accessor<ReadonlySet<string>>;
  readonly canUndo: Accessor<boolean>;
  private readonly setErasing: (s: ReadonlySet<string>) => void;
  private readonly pending: Accessor<Sample[][]>;
  private readonly setPending: (f: (s: Sample[][]) => Sample[][]) => void;
  private readonly drawnHere: Accessor<{ target: Target; scope: Scope; id: string; data: InkData }[]>;
  private readonly setDrawnHere: (f: (l: { target: Target; scope: Scope; id: string; data: InkData }[]) => { target: Target; scope: Scope; id: string; data: InkData }[]) => void;
  private pendingPen = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastErase: Sample | null = null;

  constructor(private host: BoxInkHost, private boxes: Accessor<Map<string, KeyedBox>>) {
    this.cache = inkCache(host.store);
    const lists = host.scopes.map((s) => this.cache.groups(s));
    this.groups = createMemo(() => lists.flatMap((l) => l()));
    const [fh, setFh] = createSignal<Freehand | null>(null);
    void loadFreehand().then(setFh);
    const [wasm, setWasm] = createSignal(false);
    void ready.then(() => setWasm(true));
    const [pending, setPending] = createSignal<Sample[][]>([]);
    this.pending = pending;
    this.setPending = setPending;
    const [erasing, setErasing] = createSignal<ReadonlySet<string>>(new Set());
    this.erasing = erasing;
    this.setErasing = setErasing;
    const [drawnHere, setDrawnHere] = createSignal<{ target: Target; scope: Scope; id: string; data: InkData }[]>([]);
    this.drawnHere = drawnHere;
    this.setDrawnHere = setDrawnHere;
    this.canUndo = () => drawnHere().length > 0 || pending().length > 0;

    this.placed = createMemo(() => {
      const out = new Map<string, Placed>();
      if (!wasm()) return out;
      const boxes = this.boxes();
      for (const g of this.groups()) {
        if (g.data?.mode !== "box") continue;
        const box = this.boxOf(g, boxes);
        const p = box && placeBox(g.data, box.rect);
        if (p) out.set(g.id, p);
      }
      return out;
    });
    // Path data by group and where it lands, so a re-layout that moved
    // nothing does not run perfect-freehand again.
    const kept = new Map<string, { key: string; d: string }>();
    this.drawn = createMemo(() => {
      const f = fh();
      if (!f) return [];
      const out: Drawn[] = [];
      for (const g of this.groups()) {
        const p = this.placed().get(g.id);
        if (!p || !g.data) continue;
        const key = `${p.width}:${JSON.stringify(p.segments)}`;
        let k = kept.get(g.id);
        if (k?.key !== key) kept.set(g.id, (k = { key, d: pathOf(f, g.id, p, g.data.pen) }));
        out.push({ id: g.id, d: k.d });
      }
      return out;
    });
    this.pendingPath = createMemo(() => {
      const f = fh();
      if (!f) return "";
      return pending().map((s, i) => strokePath(f, { id: `p${i}`, points: s.map((p) => (this.pendingPen ? [p.x, p.y, p.pressure ?? 0.5] : [p.x, p.y]) as InkPoint), size: SIZE, ...(this.pendingPen && { pen: true }) })).join("");
    });
  }

  private boxOf(g: InkGroup, boxes: Map<string, KeyedBox>): KeyedBox | null {
    const key = this.host.keyOf(g);
    if (!key) return null;
    const own = boxes.get(key);
    if (own) return own;
    const quote = g.data?.anchor.quote;
    if (!quote) return null;
    for (const b of boxes.values()) {
      if (b.text.trim().startsWith(quote) && this.host.targetOf(b.key)?.target.id === g.target_id) return b;
    }
    return null;
  }

  // A stroke ended; it joins the group being written.
  stroke(samples: Sample[], pen: boolean) {
    clearTimeout(this.timer);
    if (!samples.length) return;
    // A group is drawn with one kind of pointer.
    if (this.pending().length && this.pendingPen !== pen) this.finish();
    this.pendingPen = pen;
    this.setPending((s) => [...s, samples]);
    this.timer = setTimeout(() => this.finish(), GROUP_MS);
  }

  // A stroke started, so the group waits for it.
  hold() { clearTimeout(this.timer); }

  // Saves the group being written on the box under its middle.
  finish() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const strokes = this.pending();
    if (!strokes.length) return;
    this.setPending(() => []);
    const points = strokes.flat();
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const box = boxAt(this.boxes().values(), (Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
    const to = box && this.host.targetOf(box.key);
    if (!box || !to) return;
    const data = encodeBox(strokes, box.rect, box.text, { size: SIZE, color: null, pen: this.pendingPen });
    if (!data) return;
    const id = crypto.randomUUID();
    this.setDrawnHere((l) => [...l, { ...to, id, data }]);
    void this.cache.add(to.target, id, data, to.scope);
  }

  undo() {
    if (this.pending().length) { this.setPending((s) => s.slice(0, -1)); return; }
    const last = this.drawnHere().at(-1);
    if (!last) return;
    this.setDrawnHere((l) => l.slice(0, -1));
    void this.cache.remove(last.scope, last.id);
  }

  // The eraser moved to `to`: groups it passes fade until it lifts.
  erase(to: Sample) {
    const from = this.lastErase ?? to;
    this.lastErase = to;
    const strokes: Stroke[] = [];
    for (const [id, p] of this.placed()) p.segments.forEach((s, i) => strokes.push({ id: `${id}|${i}`, points: s.map(([x, y]) => [x, y] as InkPoint), size: p.width }));
    const hit = new Set(erasedBy(strokes, from, to, ERASER_RADIUS).map((s) => s.split("|")[0]));
    if (this.pending().some((s) => erasedBy([{ id: "p", points: s.map((p) => [p.x, p.y] as InkPoint), size: SIZE }], from, to, ERASER_RADIUS).length)) this.setPending(() => []);
    const now = this.erasing();
    if ([...hit].some((id) => !now.has(id))) this.setErasing(new Set([...now, ...hit]));
  }

  // The eraser lifted: the groups it passed go, with Undo.
  erased() {
    const ids = [...this.erasing()];
    this.setErasing(new Set());
    this.lastErase = null;
    const gone = this.groups().filter((g) => ids.includes(g.id) && g.data);
    if (!gone.length) return;
    const scopeOf = (g: InkGroup) => this.host.scopes.find((s) => s.kind === g.target_kind && (!s.id || s.id === g.target_id)) ?? { kind: g.target_kind, id: g.target_id };
    const targetOf = (g: InkGroup): Target => ({ kind: g.target_kind, id: g.target_id, ...(g.field && { field: g.field }), ...(g.extension_id && { extension: g.extension_id, collection: g.collection }) });
    for (const g of gone) void this.cache.remove(scopeOf(g), g.id);
    this.setDrawnHere((l) => l.filter((d) => !ids.includes(d.id)));
    undoNote(gone.length === 1 ? "Erased ink" : `Erased ${gone.length} groups of ink`, async () => {
      for (const g of gone) await this.cache.add(targetOf(g), g.id, g.data!, scopeOf(g));
    }, async () => {
      for (const g of gone) await this.cache.remove(scopeOf(g), g.id);
    });
  }
}
