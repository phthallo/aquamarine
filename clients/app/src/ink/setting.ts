import { createSignal } from "solid-js";

// "Handwriting", kept on this device and off unless turned on: a pen writes
// on notes in read mode and on a task's notes (./surface.tsx).
const KEY = "aquamarine.handwriting";

function stored() {
  try { return localStorage.getItem(KEY) === "on"; } catch { return false; }
}

const [on, setOn] = createSignal(stored());

export const handwritingOn = on;

export function saveHandwriting(next: boolean) {
  try {
    if (next) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
  } catch { /* storage unavailable */ }
  setOn(next);
}
