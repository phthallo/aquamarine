// The Android app's side of MainActivity.kt: what the Back gesture does,
// and the shade of the system bars' icons.
import { onBackButtonPress } from "@tauri-apps/api/app";
import { activeScheme } from "./theme";
import { confirm } from "./screens/confirm";
import { startEink } from "./eink_auto";

declare global {
  interface Window {
    // deviceInfo returns JSON: MainActivity.kt `Host.deviceInfo`.
    aquamarineAndroid?: { setDarkBars(dark: boolean): void; leave(): void; deviceInfo?(): string };
  }
}

// Dialogs, sheets, menus and the drawer all close on Escape. Kobalte marks
// a layer that is animating closed with data-closed. An extension frame
// with a menu open carries data-open-layer (frame_host.ts).
const OPEN_LAYER = "dialog[open], [role=dialog], [role=alertdialog], [role=menu], [aria-expanded=true][aria-label='Open sidebar'], [data-open-layer]";
const openLayers = () => [...document.querySelectorAll(OPEN_LAYER)].filter((el) => !el.hasAttribute("data-closed")).length;

function pressEscape() {
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
}

// Back closes what is open on top, then goes back through the routes, then
// to the start page, and only there leaves the app. A layer that ignores
// Escape does not hold Back. Returns false when the app should leave.
export function back(startRoute: string, canGoBack: boolean): boolean {
  const open = openLayers();
  if (open > 0) {
    pressEscape();
    if (openLayers() < open) return true;
  }
  // An extension form with changes asks before Back drops them, as its own
  // Cancel does.
  const unsaved = [...document.querySelectorAll<HTMLElement>("[data-unsaved]")].find((el) => typeof el.checkVisibility !== "function" || el.checkVisibility());
  if (unsaved) {
    void confirm("Discard changes?", { action: "Discard", danger: true }).then((ok) => {
      if (!ok) return;
      unsaved.removeAttribute("data-unsaved");
      if (!back(startRoute, canGoBack)) window.aquamarineAndroid?.leave();
    });
    return true;
  }
  if (canGoBack) {
    history.back();
    return true;
  }
  const route = location.hash.replace(/^#\/?/, "");
  if (route && route.split("/")[0] !== startRoute.split("/")[0]) {
    location.replace(`#/${startRoute}`);
    return true;
  }
  return false;
}

// Matched, ignoring case, against Build.MANUFACTURER and Build.BRAND. Still
// a guess: the Phase 0 probe on the owner's Nomad gives the exact strings.
export const EINK_READERS = ["ratta", "supernote"];

// Whether `deviceInfo` (Host.deviceInfo's JSON) names a known e-ink reader.
export function einkReader(deviceInfo: string | undefined): boolean {
  if (!deviceInfo) return false;
  try {
    const { manufacturer, brand } = JSON.parse(deviceInfo) as Record<string, unknown>;
    const names = [manufacturer, brand].map((n) => String(n ?? "").toLowerCase());
    return EINK_READERS.some((r) => names.some((n) => n.includes(r)));
  } catch {
    return false;
  }
}

// Registering the listener replaces Tauri's own Back handling, which goes
// back in the webview's history or closes the app. Without the activity's
// interface the listener steps aside, so the next Back closes the app.
export function watchAndroid(startRoute: () => string) {
  startEink(einkReader(window.aquamarineAndroid?.deviceInfo?.()));
  const listener = onBackButtonPress(({ canGoBack }) => {
    if (back(startRoute(), canGoBack)) return;
    if (window.aquamarineAndroid) window.aquamarineAndroid.leave();
    else void listener.then((l) => l.unregister());
  });
  const root = document.documentElement;
  const shade = () => window.aquamarineAndroid?.setDarkBars(activeScheme(root.dataset.theme || "system") === "dark");
  shade();
  new MutationObserver(shade).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", shade);
}
