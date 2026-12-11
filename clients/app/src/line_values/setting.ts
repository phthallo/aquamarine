import { createSignal } from "solid-js";

// "Work out sums", kept on this device; on unless turned off. It needs no
// AI and works in encrypted workspaces too.
const KEY = "aquamarine.work-out-sums";

function stored() {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}

const [on, setOn] = createSignal(stored());

export const sumsOn = on;

export function saveSums(next: boolean) {
  try { localStorage.setItem(KEY, next ? "on" : "off"); } catch { /* storage unavailable */ }
  setOn(next);
}
