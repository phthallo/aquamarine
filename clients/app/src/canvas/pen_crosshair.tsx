// Lines through the point where the page sees the pen, across a canvas, so
// the owner can check on the device that ink lands under the nib. Turned on
// in Settings › E-ink display, next to Pen check.

import { createSignal, onCleanup, onMount } from "solid-js";
import { onPenLog, penSummary } from "./pen_log";

const PREF = "aquamarine.pen-crosshair";

export function penCrosshairOn(): boolean {
  try { return localStorage.getItem(PREF) === "on"; } catch { return false; }
}

export function savePenCrosshair(on: boolean) {
  try {
    if (on) localStorage.setItem(PREF, "on");
    else localStorage.removeItem(PREF);
  } catch { /* storage unavailable */ }
}

// In screen space inside `root`, outside the transformed world.
export function PenCrosshair(props: { root: HTMLElement }) {
  let el!: HTMLDivElement;
  let frame = 0;
  let at: [number, number] | null = null;
  const place = () => {
    frame = 0;
    if (!at) return;
    const box = props.root.getBoundingClientRect();
    el.style.setProperty("--x", `${at[0] - box.left}px`);
    el.style.setProperty("--y", `${at[1] - box.top}px`);
    el.dataset.shown = "";
  };
  const track = (e: PointerEvent) => {
    if (e.pointerType !== "pen") return;
    at = [e.clientX, e.clientY];
    frame ||= requestAnimationFrame(place);
  };
  onMount(() => {
    for (const t of ["pointerdown", "pointermove"] as const) props.root.addEventListener(t, track, { capture: true, passive: true });
  });
  const [summary, setSummary] = createSignal(penSummary());
  const stop = onPenLog(() => setSummary(penSummary()));
  onCleanup(() => {
    for (const t of ["pointerdown", "pointermove"] as const) props.root.removeEventListener(t, track, { capture: true });
    cancelAnimationFrame(frame);
    stop();
  });
  return (
    <>
      <div ref={el} class="canvas-pen-crosshair" aria-hidden="true">
        <div class="across" />
        <div class="down" />
      </div>
      {/* What became of each pen press (./pen_log.ts); the list is in Pen check. */}
      <p class="canvas-pen-log" role="status">{summary()}</p>
    </>
  );
}
