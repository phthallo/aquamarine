// The Android app's side of MainActivity.kt: what the Back gesture does,
// and the shade of the system bars' icons.
import { onBackButtonPress } from "@tauri-apps/api/app";
import { activeScheme } from "./theme";

declare global {
  interface Window {
    aquamarineAndroid?: { setDarkBars(dark: boolean): void; leave(): void };
  }
}

// Dialogs, sheets, menus and the drawer all close on Escape. Kobalte marks
// a layer that is animating closed with data-closed.
const OPEN_LAYER = "dialog[open], [role=dialog], [role=alertdialog], [role=menu], [aria-expanded=true][aria-label='Open sidebar']";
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

// Registering the listener replaces Tauri's own Back handling, which goes
// back in the webview's history or closes the app. Without the activity's
// interface the listener steps aside, so the next Back closes the app.
export function watchAndroid(startRoute: () => string) {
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
