// Ink changes from the change feed, handed to the ink cache (./cache.ts),
// which loads only once a surface needs it. Kept out of the cache so the
// sync stays in the startup bundle without it.
import type { Change } from "../types";

export const INK_TYPES = new Set(["PageInk", "TaskInk", "EventInk", "DayInk", "RecordInk"]);

type Listener = (change: Change | null) => void;
const listeners = new Set<Listener>();

// `null`: a full refresh passed over changes, and any ink may be among them.
export function inkChanged(change: Change | null) {
  for (const f of listeners) f(change);
}

export function onInkChange(f: Listener): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
