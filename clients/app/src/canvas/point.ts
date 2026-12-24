// What Ctrl+J points at on a canvas. The surface keeps its own selection,
// so the canvas answers for itself (pointSource in point_context.ts):
//
// - Over a selected card while several are selected: all of them.
// - Over one card: that card, unless it shows a note, task, event or
//   project, which is left to the usual record path.
// - Text read from the cards, a record link's words included, is marked as
//   a note's (`noteText`), so it follows the encrypted-notes rule.
// - Over an empty spot, or with the canvas itself focused: the whole canvas
//   (the open page, which the server reads as its cards), remembering the
//   spot so "Place on canvas" puts the answer there.

import { mergeContext } from "../ai_session";
import { attrIs, type CanvasSpot, type Pointed } from "../point_context";
import { collectContext, parseRef } from "../ai_refs";
import { cardsContext } from "./ai";
import type { Canvas } from "./model";

interface CanvasPointing {
  root: HTMLElement;
  canvas: Canvas;
  selected: ReadonlySet<string>;
  route: string;
  // The canvas's page, for the spot; null before a new canvas is saved.
  pageId: string | null;
  title: string;
  // The canvas point Ctrl+J was pressed at: the pointer, or the middle of the view.
  spotAt(): { x: number; y: number };
  pageIdFor?: (path: string) => string | null;
  collectionOf?: (extensionId: string, label: string) => string | null;
}

export function canvasPointed(el: Element, o: CanvasPointing): Pointed[] | null {
  if (!o.root.contains(el)) return null;
  const card = el.closest<HTMLElement>("[data-node]");
  const base = collectContext(o.route, false);
  if (card && o.root.contains(card)) {
    const id = card.dataset.node!;
    const nodes = new Set(o.canvas.nodes.map((n) => n.id));
    const several = o.selected.has(id) && [...o.selected].filter((s) => nodes.has(s)).length > 1;
    if (!several && parseRef(card.querySelector<HTMLElement>("[data-ref]")?.dataset.ref)) return null;
    const ids = several ? o.canvas.nodes.filter((n) => o.selected.has(n.id)).map((n) => n.id) : [id];
    const { context, label } = cardsContext(o.canvas, ids, o);
    return [{ context: mergeContext(context, base), label, kind: "Canvas", el: card, anchor: attrIs("data-node", id), route: o.route, ...((context.selection || context.labels) && { noteText: true }) }];
  }
  const at = o.spotAt();
  const spot: CanvasSpot | undefined = o.pageId ? { page: o.pageId, x: Math.round(at.x), y: Math.round(at.y) } : undefined;
  return [{ context: base, label: o.title.trim() || "Canvas", kind: "Canvas", el: o.root, route: o.route, ...(spot && { spot }) }];
}
