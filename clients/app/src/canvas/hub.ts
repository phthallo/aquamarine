// The canvases open on screen, by page id, for what lives outside their
// lazy chunk: an AI answer placing itself on one. Kept small, since the AI
// bar loads it with the app. Reactive, so an answer shows its canvas
// controls only while a canvas is open.

import { createSignal } from "solid-js";
import type { CanvasSpot } from "../point_context";

export interface OpenCanvas {
  // Adds a text card holding `text` at `spot`, or in the middle of the view
  // without one, as one undo step. False when the canvas is read only.
  place(text: string, spot?: CanvasSpot): boolean;
}

const [open, setOpen] = createSignal<ReadonlyMap<string, OpenCanvas>>(new Map());

// Where an answer goes: the canvas its thread was started on, else the one
// the screen shows, else the only one open. Undefined when none fits.
export function canvasFor(spotPage: string | undefined, routePage: string | undefined): OpenCanvas | undefined {
  const all = open();
  return (spotPage && all.get(spotPage)) || (routePage && all.get(routePage)) || (all.size === 1 ? [...all.values()][0] : undefined);
}

// Records a canvas as open until the returned function is called.
export function canvasOpened(pageId: string, canvas: OpenCanvas) {
  setOpen((m) => new Map(m).set(pageId, canvas));
  return () => setOpen((m) => {
    if (m.get(pageId) !== canvas) return m;
    const next = new Map(m);
    next.delete(pageId);
    return next;
  });
}
