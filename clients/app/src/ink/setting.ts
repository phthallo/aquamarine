import { createSignal } from "solid-js";

// "Handwriting", kept on this device and off unless turned on: a pen writes
// on notes in read mode, a task's notes and an event's description
// (./surface.tsx), and on the calendar and extension views that opt in
// (./boxes.tsx, ../extensions/frame_ink.ts).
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
