import { createSignal } from "solid-js";

// How the AI shows itself, chosen per device:
// anchored: a small ask pill; answers float in cards beside what they changed.
// inplace: one line in the status bar; changes show only where they land.
// command: a Ctrl+J box over the screen; results come back as a short notice.
// docked: the conversation docked under the screen.
export type AiLayout = "anchored" | "inplace" | "command" | "docked";

export const AI_LAYOUTS: [AiLayout, string][] = [
  ["anchored", "Beside changes"],
  ["inplace", "Status bar"],
  ["command", "Command box"],
  ["docked", "Docked panel"]
];

export const AI_LAYOUT_KEY = "aquamarine.ai_layout";
const [version, setVersion] = createSignal(0);

const known = (value: unknown): value is AiLayout => AI_LAYOUTS.some(([v]) => v === value);

export function savedAiLayout(): AiLayout {
  version();
  try {
    const value = localStorage.getItem(AI_LAYOUT_KEY);
    if (known(value)) return value;
  } catch { /* storage unavailable */ }
  return "anchored";
}

export function saveAiLayout(layout: AiLayout) {
  try { localStorage.setItem(AI_LAYOUT_KEY, layout); } catch { /* storage unavailable */ }
  setVersion((v) => v + 1);
}

// Floating cards and a status-bar line need room; a narrow window gets the
// command box instead.
export function effectiveAiLayout(layout: AiLayout, narrow: boolean): AiLayout {
  return (layout === "anchored" || layout === "inplace") && narrow ? "command" : layout;
}
