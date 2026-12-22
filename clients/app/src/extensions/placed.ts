// Which of the AI's waiting changes an extension's view on screen shows
// among its own entries (suggest.ts), so the list above the view and the
// answer card leave them out.
import { createSignal } from "solid-js";
import type { Store } from "../store";

export interface PlacedView {
  frame: Element;
  // Shown as rows, and shown only as a dot on the tab that has the row.
  rows: ReadonlySet<string>;
  tabs: ReadonlySet<string>;
  // Goes to the row, opening its tab first.
  show(id: string): void;
}

const signals = new WeakMap<Store, ReturnType<typeof createSignal<PlacedView[]>>>();
function signalOf(store: Store) {
  let s = signals.get(store);
  if (!s) signals.set(store, s = createSignal<PlacedView[]>([]));
  return s;
}

export const placedViews = (store: Store) => signalOf(store)[0]();

// Replaces what one view shows; null when it goes.
export function setPlaced(store: Store, frame: Element, view: Omit<PlacedView, "frame"> | null) {
  signalOf(store)[1]((all) => {
    const rest = all.filter((v) => v.frame !== frame);
    return view ? [...rest, { frame, ...view }] : rest;
  });
}
