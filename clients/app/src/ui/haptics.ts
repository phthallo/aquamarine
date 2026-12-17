// A light vibration when something is picked up, snaps or is dropped. The
// Android app uses the Tauri haptics plugin, a browser `navigator.vibrate`
// (Chrome on Android; iOS Safari has none); the desktop and the e-ink look
// stay still. "Vibrate when picking things up" turns it off on this device.
// No imports: vite.config.ts keeps this and press.ts in a chunk of their
// own, which would take in anything they import (platform.ts, eink.ts).

const KEY = "aquamarine.haptics";

const tauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// Whether this device can vibrate at all, which is when the setting shows.
export function hapticsExist() {
  if (typeof document === "undefined" || document.documentElement.dataset.eink === "on") return false;
  if (tauri()) return /Android/.test(navigator.userAgent);
  return "vibrate" in navigator && typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

export function hapticsOn() {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}

export function saveHaptics(on: boolean) {
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* storage unavailable */ }
}

function play(kind: "tick" | "bump") {
  if (!hapticsOn() || !hapticsExist()) return;
  if (tauri()) {
    void import("@tauri-apps/plugin-haptics")
      .then((h) => (kind === "tick" ? h.selectionFeedback() : h.impactFeedback("light")))
      .catch(() => {});
  } else navigator.vibrate?.(10);
}

// A lift or a snap.
export const tick = () => play("tick");
// A drop.
export const bump = () => play("bump");
