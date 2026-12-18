// The Supernote firmware's live pen ink (MainActivity.kt, FirmwareInk.kt). The
// firmware paints under the nib in its own layer above the app, well before
// the WebView could draw the stroke. The page still takes the pen's events,
// draws its own live path underneath (./live_ink.ts), in case the firmware
// draws nothing, and commits the stroke. That layer stays where it was drawn,
// on the screen and not on the canvas, and clears only as a whole, so it is
// cleared once the page has drawn the strokes, and at once when the view or
// the strokes change under it.
//
// The firmware's protocol comes from plateaukao/supernote_draw
// (SupernoteInk.kt) and philips/inkread (eink/SupernoteInk.kt); this code is
// written from the protocol only.

const PREF = "aquamarine.firmware-ink";
// How long the pen rests before the firmware's ink gives way to the page's.
export const SETTLE_MS = 1500;

export interface FirmwareBridge {
  firmwareInk?(): boolean;
  setFirmwareInk?(on: boolean, width: number, shade: number): void;
  clearFirmwareInk?(): void;
}

// 0 black, 1 dark grey, 2 grey, 3 light grey.
export type Shade = 0 | 1 | 2 | 3;

const bridge = (): FirmwareBridge | undefined => (typeof window === "undefined" ? undefined : window.aquamarineAndroid);

// Whether this device has the firmware's ink, asked once.
let exists: boolean | undefined;
export function firmwareInkExists(b = bridge()): boolean {
  if (exists === undefined) {
    try { exists = !!b?.firmwareInk?.(); } catch { exists = false; }
  }
  return exists;
}

export function firmwareInkWanted(): boolean {
  try { return localStorage.getItem(PREF) !== "off"; } catch { return true; }
}

export function saveFirmwareInk(on: boolean) {
  try {
    if (on) localStorage.removeItem(PREF);
    else localStorage.setItem(PREF, "off");
  } catch { /* storage unavailable */ }
}

// A trial setting, under Pen check's unlock: while the firmware draws, the
// page draws no live path and adds new strokes only once the pen rests
// (REST_MS), as KOReader's Supernote build does. Each WebView redraw
// refreshes the panel from the app's frame, which lacks the firmware's ink,
// so redraws while writing can wipe the line under the nib.
const ONLY_PREF = "aquamarine.firmware-ink-only";
export const REST_MS = 600;

export function firmwareInkOnly(): boolean {
  try { return localStorage.getItem(ONLY_PREF) === "on"; } catch { return false; }
}

export function saveFirmwareInkOnly(on: boolean) {
  try {
    if (on) localStorage.setItem(ONLY_PREF, "on");
    else localStorage.removeItem(ONLY_PREF);
  } catch { /* storage unavailable */ }
}

// The firmware has one on/off state for the whole app: the canvas that last
// turned it on owns it, so another canvas turning off or unmounting leaves it be.
let owner: FirmwareInk | null = null;

export class FirmwareInk {
  // The last state sent, so a call is made only when it changes.
  private sent = "off";
  // The firmware's layer may hold ink.
  private inked = false;
  private settle: ReturnType<typeof setTimeout> | undefined;

  constructor(private b: FirmwareBridge) {}

  // Whether the firmware draws a pen pressed now.
  get on() { return this.sent !== "off" && owner === this; }

  // `width` is the line's width in device pixels.
  set(on: boolean, width = 0, shade: Shade = 0) {
    const next = on ? `${Math.round(width * 2) / 2}:${shade}` : "off";
    if (next === this.sent && (!on || owner === this)) return;
    // A press already under way when it turns on may be drawn from here on.
    if (on && this.sent === "off") this.inked = true;
    this.sent = next;
    if (on) owner = this;
    else if (owner === this) owner = null;
    else return;
    try { this.b.setFirmwareInk?.(on, Math.round(width * 2) / 2, shade); } catch { /* the page's live path stays */ }
  }

  // A pen pressed anywhere on the page while the firmware draws.
  pressed() {
    if (!this.on) return;
    this.inked = true;
    clearTimeout(this.settle);
  }

  // The pen lifted: clear once it has rested.
  lifted() {
    if (!this.inked) return;
    clearTimeout(this.settle);
    this.settle = setTimeout(() => this.clear(), SETTLE_MS);
  }

  clear() {
    clearTimeout(this.settle);
    if (!this.inked) return;
    this.inked = false;
    // The layer is shared: what is there now is the owner's.
    if (owner && owner !== this) return;
    try { this.b.clearFirmwareInk?.(); } catch { /* nothing to clear */ }
  }

  // Cleared first: the firmware clears its layer only while its ink is on.
  dispose() {
    this.clear();
    this.set(false);
  }
}
