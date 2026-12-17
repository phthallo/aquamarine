// Two devices' edits to one canvas, put together on the device, so it works
// for sealed canvases the server cannot read. `base` is the body this
// device last read, `mine` its edit, `theirs` the body on the server now.
//
// Nodes, edges and ink strokes merge one by one, by id:
// - changed on one side only, that side's version is kept;
// - changed on both, each field takes mine, the write being sent last,
//   except a card's text: mine stays and theirs is added as a text card
//   beside it;
// - deleted on one side and changed on the other, the changed one is kept;
// - an edge or free arrow whose node is gone is dropped.
// Order (z order for nodes) is theirs, then what only mine has, in my order.
// Other fields of the file merge as one field each.
import { ARROWS, parseCanvas, serializeCanvas, type Canvas, type CanvasEdge, type CanvasNode } from "./model";
import { allArrows, settleArrows } from "./arrows";

// The array of pen strokes (the plan's ink option A); each stroke has an `id`.
export const INK = "x_aquamarine_ink";
const GAP = 40;

type Item = { id: string; [field: string]: unknown };

// The merged body, or null when a side is not a canvas this app can read.
export function mergeCanvas(base: string, mine: string, theirs: string): string | null {
  const [b, m, t] = [base, mine, theirs].map(parseCanvas);
  if (!b || !m || !t) return null;
  const merged: Canvas = { ...fields(b, m, t), nodes: [], edges: [] };
  merged.nodes = items(b.nodes, m.nodes, t.nodes, textCopy) as CanvasNode[];
  // Edges and free arrows merge as one list, as an arrow keeps its id when
  // one side detaches it and the other relabels it; settling then puts each
  // where its ends belong and drops one whose card is gone.
  merged.edges = items(allArrows(b), allArrows(m), allArrows(t)) as CanvasEdge[];
  const ink = [b, m, t].map((c) => (Array.isArray(c[INK]) ? (c[INK] as unknown[]).filter(hasId) : null));
  if (ink[1] || ink[2]) merged[INK] = items(ink[0] ?? [], ink[1] ?? [], ink[2] ?? []);
  return serializeCanvas(settleArrows(merged));
}

const hasId = (v: unknown): v is Item => typeof v === "object" && v !== null && typeof (v as Item).id === "string";
// The server sends a body it changed with each object's fields in name
// order, so field order is no change.
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && same(x[k], y[k]));
};

// The file's own fields other than the lists, each taken from the side
// that changed it, mine when both did.
function fields(b: Canvas, m: Canvas, t: Canvas): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = [...new Set([...Object.keys(t), ...Object.keys(m)])].filter((k) => k !== "nodes" && k !== "edges" && k !== INK && k !== ARROWS);
  for (const k of keys) {
    const value = !same(m[k], b[k]) ? m[k] : t[k];
    if (value !== undefined) out[k] = value;
  }
  return out;
}

// `extra` adds what a both-sides change cannot keep in one item.
function items(base: Item[], mine: Item[], theirs: Item[], extra?: (b: Item | undefined, m: Item, t: Item) => Item | null): Item[] {
  const b = new Map(base.map((i) => [i.id, i]));
  const m = new Map(mine.map((i) => [i.id, i]));
  const t = new Map(theirs.map((i) => [i.id, i]));
  const kept = new Map<string, Item>();
  const added: Item[] = [];
  for (const id of new Set([...t.keys(), ...m.keys()])) {
    const was = b.get(id), my = m.get(id), their = t.get(id);
    if (my && their) {
      kept.set(id, both(was, my, their));
      const more = extra?.(was, my, their);
      if (more) added.push(more);
    } else if (my) {
      // Gone from theirs: deleted there, unless mine changed it or made it.
      if (!was || !same(was, my)) kept.set(id, my);
    } else if (their) {
      if (!was || !same(was, their)) kept.set(id, their);
    }
  }
  const order = [...theirs.map((i) => i.id), ...mine.map((i) => i.id)];
  const out = [...new Set(order)].flatMap((id) => kept.get(id) ?? []);
  const taken = new Set([...out, ...base, ...mine, ...theirs].map((i) => i.id));
  for (const item of added) {
    let id = item.id;
    for (let n = 2; taken.has(id); n++) id = `${item.id}-${n}`;
    taken.add(id);
    out.push({ ...item, id });
  }
  return out;
}

function both(was: Item | undefined, my: Item, their: Item): Item {
  if (same(my, their) || (was && same(was, their))) return my;
  if (was && same(was, my)) return their;
  const out: Item = { ...their };
  for (const k of Object.keys(my)) if (!was || !same(my[k], was[k])) out[k] = my[k];
  for (const k of Object.keys(out)) if (!(k in my) && was && k in was && same(their[k], was[k])) delete out[k];
  return out;
}

// Their text, when both sides changed a card's text, as a card of its own
// to the right of it. Its id comes from the card's, so the same merge run
// again makes the same card once.
function textCopy(was: Item | undefined, my: Item, their: Item): Item | null {
  if (my.type !== "text" || their.type !== "text" || same(my.text, their.text)) return null;
  if (was && (same(was.text, my.text) || same(was.text, their.text))) return null;
  const n = their as unknown as CanvasNode;
  return { ...their, id: `${their.id}-theirs`, x: n.x + n.width + GAP };
}
