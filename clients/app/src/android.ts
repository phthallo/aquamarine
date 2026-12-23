// The Android app's side of MainActivity.kt: what the Back gesture does,
// and the shade of the system bars' icons.
import { onBackButtonPress } from "@tauri-apps/api/app";
import { activeScheme } from "./theme";
import { startEink } from "./eink_auto";
import { canGoBack, replaceHash } from "./history_nav";
import { closeLayer, holdUnsaved } from "./ui/history-buttons";
import { compose } from "./ui/composer";
import { runEntry } from "./android_entry";
import { watchWidgetDays } from "./android_widget";
import { watchNeeds } from "./android_needs";
import { watchDevicePush } from "./android_push";
import { watchCapture } from "./android_capture";
import type { Store } from "./store";

// MainActivity.kt `SHARED_EVENT`.
export const SHARED_EVENT = "aquamarine-shared";

declare global {
  interface Window {
    // deviceInfo returns JSON: MainActivity.kt `Host.deviceInfo`. The
    // firmware ink calls are src/canvas/firmware_ink.ts's.
    aquamarineAndroid?: {
      setDarkBars(dark: boolean): void;
      leave(): void;
      deviceInfo?(): string;
      // The edges the system's bars cover, as JSON: android_insets.ts.
      insets?(): string;
      firmwareInk?(): boolean;
      setFirmwareInk?(on: boolean, width: number, shade: number): void;
      clearFirmwareInk?(): void;
      setFirmwareInkAreas?(areas: string): void;
      // JSON for src/canvas/pen_check.tsx: MainActivity.kt `Host.penDiagnostics`.
      penDiagnostics?(): string;
      // Text shared to the app from another app, once; null when nothing waits.
      takeShared?(): string | null;
      // What a widget asked to open, once, as JSON: android_entry.ts.
      takeEntry?(): string | null;
      // The home-screen widgets' days: android_widget.ts.
      setWidgetDays?(json: string): void;
      clearWidgetDays?(): void;
      // Whether a Needs you widget is on the home screen: android_needs.ts.
      needsPlaced?(): boolean;
    };
    // MainActivity.kt `onWebViewCreate`.
    aquamarineNeeds?: { postMessage(json: string): void };
    // DevicePush.kt: android_push.ts and platform.ts `systemNotify`.
    aquamarinePush?: { postMessage(json: string): void; onmessage: ((event: { data: string }) => void) | null };
    // Captures.kt: android_capture.ts.
    aquamarineCapture?: { postMessage(json: string): void; onmessage: ((event: { data: string }) => void) | null };
    // SignInTab.kt: screens/gate.tsx sends the page to open and hears when it closed.
    aquamarineSignIn?: { postMessage(url: string): void; onmessage: (() => void) | null };
  }
}

// Back closes what is open on top, then goes back through this visit's
// routes, then to the start page, and only there leaves the app. Returns
// false when the app should leave. `webviewBack` is Tauri's canGoBack.
export function back(startRoute: string, webviewBack: boolean): boolean {
  if (closeLayer()) return true;
  if (holdUnsaved(() => { if (!back(startRoute, webviewBack)) window.aquamarineAndroid?.leave(); })) return true;
  if (webviewBack && canGoBack()) {
    history.back();
    return true;
  }
  const route = location.hash.replace(/^#\/?/, "");
  if (route && route.split("/")[0] !== startRoute.split("/")[0]) {
    replaceHash(startRoute);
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
export function watchAndroid(startRoute: () => string, store: Store) {
  startEink(einkReader(window.aquamarineAndroid?.deviceInfo?.()));
  // Shared text waits in the activity until the page asks: at start, and on
  // the event the activity sends when a share reaches the running app.
  const shared = () => {
    const text = window.aquamarineAndroid?.takeShared?.();
    if (text != null) compose(text);
    const entry = window.aquamarineAndroid?.takeEntry?.();
    if (entry != null) runEntry(store, entry);
  };
  shared();
  window.addEventListener(SHARED_EVENT, shared);
  watchWidgetDays(store);
  watchNeeds(store);
  watchDevicePush(store);
  watchCapture(store);
  // A reload drops the canvas that turned the firmware's ink on.
  window.aquamarineAndroid?.setFirmwareInk?.(false, 0, 0);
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
