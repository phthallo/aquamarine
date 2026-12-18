// What became of each pen press on a canvas, for Pen check and the canvas's
// debug readout: every press the page saw, and whether it drew a stroke or
// why not. Kept in memory only, for the last presses.

export type PenEnd =
  | "drawn"
  | "erased"
  // Taken by the surface: the select or hand tool, a card, a pan.
  | "passed"
  | "toolbar"
  | "read-only"
  // The WebView cancelled the pointer; the samples so far were kept.
  | "cancelled"
  // A new press came before this one's pointerup.
  | "no pointerup"
  | "canvas closed"
  // A stroke with no usable point.
  | "empty";

export interface PenPress {
  at: number;
  end: PenEnd | null;
  // Pointer events and the samples kept from them.
  moves: number;
  samples: number;
  ms: number;
  // On a Supernote: the firmware's ink was off when the pen went down, so it
  // drew none of this stroke. Null where there is no firmware ink.
  firmwareOff: boolean | null;
}

const KEEP = 60;
const presses: PenPress[] = [];
const listeners = new Set<() => void>();

export function logPress(firmwareOff: boolean | null = null): PenPress {
  const p: PenPress = { at: performance.now(), end: null, moves: 0, samples: 0, ms: 0, firmwareOff };
  presses.push(p);
  if (presses.length > KEEP) presses.shift();
  changed();
  return p;
}

export function logEnd(p: PenPress | null, end: PenEnd, samples?: number) {
  if (!p || p.end) return;
  p.end = end;
  if (samples !== undefined) p.samples = samples;
  p.ms = Math.round(performance.now() - p.at);
  changed();
}

export function penLog(): readonly PenPress[] {
  return presses;
}

export function onPenLog(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function clearPenLog() {
  presses.length = 0;
  changed();
}

// "12 presses, 10 drawn, 1 cancelled, 1 passed, 2 firmware off at press".
export function penSummary(list: readonly PenPress[] = presses): string {
  const counts = new Map<string, number>();
  for (const p of list) counts.set(p.end ?? "drawing", (counts.get(p.end ?? "drawing") ?? 0) + 1);
  const off = list.filter((p) => p.firmwareOff).length;
  if (off) counts.set("firmware off at press", off);
  return [`${list.length} presses`, ...[...counts].map(([k, n]) => `${n} ${k}`)].join(", ");
}

function changed() {
  for (const f of listeners) f();
}
