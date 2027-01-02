// Where an extension's view or widget is shown: a sandboxed iframe with an
// opaque origin and no network, running frame.js. The cleaned HTML goes in
// as a message; clicks, form sends and key presses come back as messages,
// which connectFrame checks before the app acts on them. Nothing in the
// frame can reach the app's DOM, storage or native commands.
//
// The frame starts with relay.js, the same script the worker sandbox uses,
// so the app's policy allows both by the one hash.
import frameSource from "./frame.js?raw";
import fieldProblemSource from "./field_problem.js?raw";
import chartScaleSource from "./chart_scale.js?raw";
import tabRowSource from "../ui/tab_row.js?raw";
import cutRowsSource from "../ui/cut_rows.js?raw";
import repeatRowsSource from "../ui/repeat_rows.js?raw";
import suggestSource from "./frame_suggest.js?raw";
import suggestCss from "./frame_suggest.css?raw";
import factsCss from "../styles/facts.css?raw";
import { runFrame } from "./frame.js";
import { RELAY, type Port } from "./sandbox";
import { themeLook } from "../theme";
import { COLOR_MIX, withoutColorMix } from "../color_mix_fallback";
import { NARROW } from "../ui/responsive";
import { inFrameField } from "../keys";
import { scrollParent } from "../lib/glide";
import "../styles/later/extension.css";

// A "card" is a widget on a Today card, which has no height of its own and
// grows to its content like a view.
export type FrameKind = "view" | "widget" | "card";

export interface Frame extends Port {
  el: HTMLElement;
  destroy(): void;
}

// `ownCss` answers the extension's checked `ui.style` sheet, which only its
// own frames get.
export type FrameFactory = (kind: FrameKind, ownCss?: () => string) => Frame;

// Forms are allowed in the sandbox only so their submit event fires;
// form-action keeps them from navigating the frame. Images are only the
// data: URLs the app opened itself or a photo shrunk in the frame.
export const VIEW_POLICY = "default-src 'none'; script-src 'unsafe-inline' blob:; img-src data:; form-action 'none'";

// The classes the app's stylesheet gives extension HTML, around its root.
const WRAP: Record<FrameKind, string> = { view: "ext-view-body", widget: "widget-body ext", card: "widget-body ext" };

// The frame's document is the content's only box: a view grows to its
// content and the app sizes the frame to match; a widget fills its pane.
// flow-root keeps the first and last child's margins inside the body, where
// frame.js measures the height, instead of collapsing out past it. An open menu
// can hang below the body, so only html keeps base.css's clip !important.
const GROWS = "html, body { height: auto; min-height: 0; margin: 0; background: transparent; } body { display: flow-root; overflow: visible !important; }";
const FRAME_CSS: Record<FrameKind, string> = {
  // A side column with only a part that shows nothing takes no room.
  view: `${GROWS} button[data-action][aria-disabled="true"] { cursor: default; opacity: 0.6; } .ext-side:has(> .ext-part:only-child:is(:empty, [hidden])) { display: none; }`,
  widget: "html, body { height: 100%; overflow: hidden; margin: 0; background: transparent; } body > .widget-body { height: 100%; box-sizing: border-box; overflow: auto; }",
  card: `${GROWS} body > .widget-body { padding: 0; overflow: visible; }`
};

// Without the wait for a double tap, a tap's click comes at once.
const TAPS = "html { touch-action: manipulation; }";

// The size attributes of the tile holding `el` (see ui/responsive.ts), for
// the frame's stylesheet, which cannot see the app's elements.
// `phone` mirrors the root's data-phone, read from the query itself so that
// it never depends on whether the shell has updated the attribute yet.
// `screen`: the frame is in a screen widget, whose tab names the view.
const phoneQuery = typeof window.matchMedia === "function" ? window.matchMedia(NARROW) : null;
function tileOf(el: HTMLElement) {
  const tile = el.closest<HTMLElement>("[data-tile]");
  return { t: "tile", tile: tile?.dataset.tile ?? "full", short: tile?.dataset.tileShort != null, wide: tile?.dataset.tileWide != null, phone: !!phoneQuery?.matches, screen: !!el.closest(".widget-body.screen") };
}

const SCRIPT = [
  fieldProblemSource.replace(/^export /gm, ""),
  chartScaleSource.replace(/^export /gm, ""),
  tabRowSource.replace(/^export /gm, ""),
  cutRowsSource.replace(/^export /gm, ""),
  repeatRowsSource.replace(/^export /gm, ""),
  suggestSource.replace(/^export /gm, ""),
  frameSource.replace(/^import .*$/gm, "").replace(/^export /gm, ""),
  "(function () {",
  "  var p = window.framePort;",
  "  delete window.framePort;",
  "  var port = { post: function (m) { p.postMessage(m); }, onMessage: function (fn) { p.onmessage = function (e) { fn(e.data); }; } };",
  "  runFrame(document.querySelector('.ext-html'), port, document, true);",
  "})();"
].join("\n");

// The look every frame gets: the app's own stylesheet, the theme's sheets
// and, when the person turned it on, their custom CSS.
let look: { dataset: Record<string, string>; sheets: string[] } | null = null;
const live = new Set<Frame>();
let appCss: { count: number; text: string } | null = null;

function appStylesheet() {
  const sheets = [...document.styleSheets];
  if (appCss?.count === sheets.length) return appCss.text;
  const text = sheets.map((s) => {
    try {
      return [...s.cssRules].map((r) => r.cssText).join("\n");
    } catch {
      return "";
    }
  }).join("\n");
  appCss = { count: sheets.length, text };
  return text;
}

// The extension's sheet comes before the theme's, so the person's custom CSS
// still wins. The app's sheet, read back from the page, already carries its
// color-mix() fallbacks; the others get them here.
function styleMessage(kind: FrameKind, ownCss: string) {
  if (!look) return null;
  const plain = typeof globalThis.CSS?.supports === "function" && !CSS.supports(COLOR_MIX) ? withoutColorMix : (css: string) => css;
  return { t: "style", dataset: look.dataset, sheets: [appStylesheet(), ...(ownCss ? [plain(ownCss)] : []), ...look.sheets.map(plain), TAPS + FRAME_CSS[kind]], own: !!ownCss, rows: plain(suggestCss + factsCss) };
}

// After an extension's `ui.style` sheet changes.
export function restyleFrames() {
  for (const frame of live) frame.post({ t: "restyle" });
}

let previewing: Record<string, unknown> | null = null;

export function setFrameLook(prefs: Record<string, unknown>) {
  previewing = null;
  const { dataset, sheets } = themeLook(prefs, prefs.custom_css_in_extensions === true);
  look = { dataset, sheets: sheets.map(([, text]) => text) };
  for (const frame of live) frame.post({ t: "restyle" });
}

// Unsaved preferences while the person drags a colour picker: one restyle
// per animation frame, since each carries the whole app stylesheet.
export function previewFrameLook(prefs: Record<string, unknown>) {
  const scheduled = previewing != null;
  previewing = prefs;
  if (scheduled) return;
  requestAnimationFrame(() => {
    const next = previewing;
    previewing = null;
    if (next) setFrameLook(next);
  });
}

// The frame is its own document, so it needs its own language for screen
// readers. It sits inside the app's main landmark, so it adds none.
function frameDocument(kind: FrameKind, lang: string) {
  return `<!doctype html><html lang="${/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(lang) ? lang : "en"}"><meta http-equiv="Content-Security-Policy" content="${VIEW_POLICY}"><script>${RELAY}</script><body><div class="${WRAP[kind]}"><div class="ext-html"></div></div></body></html>`;
}

export function sandboxedFrame(kind: FrameKind, ownCss: () => string = () => ""): Frame {
  const iframe = document.createElement("iframe");
  // Without allow-forms Chromium drops a form's submit event.
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.className = `ext-frame ${kind}`;
  const doc = frameDocument(kind, document.documentElement.lang);
  let toHost: ((m: any) => void) | null = null;
  let channel: MessageChannel | null = null;
  let lastRender: unknown = null;
  // Handwriting's state and paths, sent again after a reload like the render.
  let lastInk: unknown = null;
  let lastPaths: unknown = null;
  let lastRows: unknown = null;
  let lastParts: unknown = null;
  let lastMerge: unknown = null;
  let fresh = true;
  iframe.srcdoc = doc;
  const send = (m: unknown) => channel?.port1.postMessage(m);
  const retile = () => send(tileOf(iframe));
  // Moving the iframe in the DOM reloads it, so each load starts the frame
  // again and gets the last look and HTML back. A load the app did not
  // start by setting srcdoc (a move, or the frame navigating itself) gets
  // the frame's own document again first, so the port only goes to that.
  // A new frame paints a blank opaque page until its look and HTML arrive,
  // which flashes white on a dark theme, so it stays hidden until the frame
  // reports the keys of its first render.
  iframe.style.visibility = "hidden";
  iframe.addEventListener("load", () => {
    channel?.port1.close();
    channel = null;
    iframe.style.visibility = "hidden";
    if (!fresh) { fresh = true; iframe.srcdoc = doc; return; }
    fresh = false;
    channel = new MessageChannel();
    channel.port1.onmessage = (e) => {
      if (e.data?.t === "keys") iframe.style.visibility = "";
      toHost?.(e.data);
    };
    iframe.contentWindow?.postMessage({ t: "view", source: SCRIPT }, "*", [channel.port2]);
    const style = styleMessage(kind, ownCss());
    if (style) send(style);
    retile();
    if (lastRender) send(lastRender);
    if (lastInk) send(lastInk);
    if (lastPaths) send(lastPaths);
    if (lastRows) send(lastRows);
    if (lastParts) send(lastParts);
    if (lastMerge) send(lastMerge);
  });
  document.addEventListener("tilechange", retile);
  phoneQuery?.addEventListener("change", retile);
  const frame: Frame = {
    el: iframe,
    post: (m) => {
      const message = m as { t?: string };
      if (message.t === "restyle") { const style = styleMessage(kind, ownCss()); if (style) send(style); return; }
      if (message.t === "render") lastRender = m;
      else if (message.t === "ink") lastInk = m;
      else if (message.t === "ink-paths") lastPaths = m;
      else if (message.t === "suggested-rows") lastRows = m;
      else if (message.t === "parts") lastParts = m;
      else if (message.t === "merge-item") lastMerge = m;
      send(m);
    },
    onMessage: (fn) => { toHost = fn; },
    destroy: () => { live.delete(frame); document.removeEventListener("tilechange", retile); phoneQuery?.removeEventListener("change", retile); channel?.port1.close(); channel = null; toHost = null; iframe.remove(); }
  };
  live.add(frame);
  return frame;
}

// Runs frame.js in the app's own document. Only for tests: it is not a
// boundary, but it carries the same messages.
export function inlineFrame(kind: FrameKind): Frame {
  const el = document.createElement("div");
  el.className = WRAP[kind];
  const root = document.createElement("div");
  root.className = "ext-html";
  el.append(root);
  let toFrame: ((m: unknown) => void) | null = null;
  let toHost: ((m: unknown) => void) | null = null;
  const clone = (m: unknown) => JSON.parse(JSON.stringify(m));
  runFrame(root, {
    post: (m: unknown) => { const copy = clone(m); queueMicrotask(() => toHost?.(copy)); },
    onMessage: (fn: (m: unknown) => void) => { toFrame = fn; }
  }, el, false);
  return {
    el,
    post: (m) => { const copy = clone(m); queueMicrotask(() => toFrame?.(copy)); },
    onMessage: (fn) => { toHost = fn; },
    destroy: () => { toFrame = null; toHost = null; el.remove(); }
  };
}

export interface FrameConfirm { title: string; body: string | null; label: string | null; danger: boolean }

// How the frame sent an action.
export interface FrameAct {
  // The action's number, which "idle" or "done" for it carries back.
  n: number;
  // Sent by a form's submit, so a failure is told by its Save.
  form: boolean;
  // Sent by another control in the only form with unsaved changes, such as a
  // Kind picker, which needs that form drawn again.
  inside: boolean;
  // The control shows its own result, such as a field that saves as you type.
  quiet: boolean;
}

export interface FrameHandlers {
  // `confirm` is set when leaving would drop a changed form. `replace`: an
  // arrow key chose a tab, so it takes the place of the current step in the
  // history.
  go?(path: string, confirm: FrameConfirm | null, replace: boolean): void;
  note(id: string): void;
  url(url: string): void;
  command(name: string): void;
  // Save one of the extension's collections as a CSV file.
  export?(collection: string): void;
  act?(action: string, data: Record<string, unknown>, confirm: FrameConfirm | null, sent: FrameAct): void;
  // `kinds`: the only kinds of record to offer, when the picker names some.
  suggest(kind: string, text: string, exclude: string[], kinds?: string[]): unknown[] | Promise<unknown[]>;
  ref?(extensionId: string, recordId: string): void;
  tag?(name: string): void;
  height?(px: number): void;
  // The frame's own record under the pointer or with focus, as
  // "<collection>/<id>", or null when there is none.
  point?(ref: string | null, label: string): void;
  ask?(ref: string, label: string): void;
  // A right-click on one of the frame's records, at a point in the frame,
  // with the record's own items; `pick` runs one in the frame.
  menu?(ref: string, label: string, x: number, y: number, items: FrameMenuItem[], pick: (index: number) => void): void;
  // Whether the frame shows a form with changes not yet saved, and whether
  // focus is in one.
  unsaved?(dirty: boolean, editing: boolean): void;
  // The frame has put a render on its page.
  drawn?(): void;
  // The render has opened a form, whose first field "focus-form" focuses.
  opened?(): void;
  // The frame dropped a render that would have undone a click.
  undrawn?(): void;
  // Handwriting in a view registered with `ink: true` (frame.js frameInk).
  ink?(m: FrameInk): void;
  // The AI's suggestions the frame shows (suggest.ts): as rows, or only as a
  // dot on a tab. `n` is the message that sent them.
  placed?(n: number, rows: string[], tabs: string[]): void;
  // A press on the buttons of one suggestion, or of all of them.
  decide?(ids: string[], verb: "apply" | "reject" | "undo"): void;
  // A button in a part that the app drew (app_parts.ts), by its name there,
  // with its right and lower edge in the frame.
  part?(press: string, x: number, y: number): void;
  // "Merge with…", which the app adds to the menus of the frame's records.
  merge?(ref: string): void;
}

export interface FrameInkBox { key: string; x: number; y: number; w: number; h: number; em: number; text: string }
export type FrameInk =
  | { t: "ink-boxes"; boxes: FrameInkBox[] }
  | { t: "ink-down" }
  | { t: "ink-stroke"; points: number[]; pen: boolean }
  | { t: "ink-erase"; points: number[] }
  | { t: "ink-erased" };

// A key as ui.* helpers write it: "<collection>/<record id>", then "/" and
// the part of the record when it has several.
export const INK_KEY = /^([a-z][a-z0-9_]{0,30})\/([\w-]{1,64})(?:\/([\w.:-]{1,64}))?$/;
// Points of one stroke, as x, y and pressure.
const MAX_INK_NUMBERS = 30_000;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const numbers = (v: unknown, max: number) => (Array.isArray(v) && v.length <= max && v.every(finite) ? v as number[] : null);
function inkBoxes(v: unknown): FrameInkBox[] {
  return (Array.isArray(v) ? v.slice(0, 500) : []).flatMap((b) => {
    const key = str(b?.key, 200);
    if (!key || !INK_KEY.test(key) || ![b.x, b.y, b.w, b.h, b.em].every(finite) || b.w <= 0 || b.h <= 0) return [];
    return [{ key, x: b.x, y: b.y, w: b.w, h: b.h, em: Math.min(Math.max(b.em, 4), 200), text: str(b.text, 64) ?? "" }];
  });
}

export interface FrameMenuItem { label: string; icon: string; danger: boolean }

// At most 12 items, each with a short label; the frame decides the order.
const menuItems = (v: unknown): FrameMenuItem[] => (Array.isArray(v) ? v.slice(0, 12) : []).flatMap((i) => {
  const label = str(i?.label, 80)?.trim();
  return label ? [{ label, icon: str(i.icon, 40) ?? "", danger: i.danger === true }] : [];
});

const REF = /^([a-z0-9][a-z0-9-]{1,63})\/([\w-]{1,64})$/;
const OWN_RECORD = /^[a-z][a-z0-9_]{0,30}\/[\w-]{1,64}$/;

const str = (v: unknown, max = 2000) => (typeof v === "string" && v.length <= max ? v : null);
const strings = (v: unknown, count: number, max: number) =>
  Array.isArray(v) ? v.slice(0, count).filter((x: unknown): x is string => typeof x === "string" && x.length <= max) : [];
const SUGGEST_LIMIT = 20;
const SUGGEST_WINDOW_MS = 5000;
// A form's fields: what a person could type, not an unbounded object. A
// photo chosen with `ui.imageInput`'s `original` may be larger: up to
// MAX_PHOTOS top-level fields that are each one image `data:` URL are left
// out of the count, 25 MB (the attachment limit) between them.
const MAX_ACT_BYTES = 256 * 1024;
const MAX_PHOTOS = 4;
const MAX_PHOTO_CHARS = Math.ceil((25 * 1024 * 1024) / 3) * 4 + 64;
// One pattern over the whole URL keeps a step for each character it may have
// to go back to, and a photo of some 20 MB runs out of stack.
export function imageUrl(v: unknown) {
  if (typeof v !== "string") return null;
  const head = /^data:(image\/(?:png|jpeg|webp|gif));base64,/.exec(v);
  if (!head) return null;
  const base64 = v.slice(head[0].length);
  const end = base64.search(/[^A-Za-z0-9+/]/);
  return base64 && (end < 0 || (end > 0 && /^={1,2}$/.test(base64.slice(end)))) ? { type: head[1], base64 } : null;
}
function actData(v: unknown) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const photos = Object.entries(v).filter(([, f]) => typeof f === "string" && f.length > MAX_ACT_BYTES && f.length <= MAX_PHOTO_CHARS && imageUrl(f));
  if (photos.length > MAX_PHOTOS || photos.reduce((n, [, f]) => n + (f as string).length, 0) > MAX_PHOTO_CHARS) return null;
  const rest = photos.length ? { ...v, ...Object.fromEntries(photos.map(([k]) => [k, ""])) } : v;
  try { return JSON.stringify(rest).length <= MAX_ACT_BYTES ? v as Record<string, unknown> : null; } catch { return null; }
}

// The app acts on a frame's request to navigate, open a link, run a command,
// send an action or press a shortcut only right after the person pressed
// something: activation in a frame counts for the app's window too. Content
// that found a way to run script in the frame still could not act by
// itself. A webview without the API (Safari before 16.4) refuses them all.
export function activated() {
  return !!(navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive;
}

function confirmOf(v: unknown): FrameConfirm | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const title = str(c.title, 200);
  if (!title) return null;
  return { title, body: str(c.body, 1000), label: str(c.label, 60), danger: c.danger === true };
}

// Frames with a menu or list of suggestions open. Escape pressed outside
// them, or sent by Android's Back, closes that first; the frame cannot see
// key presses in the app's window.
const layered = new Set<Frame>();
function closeFrameLayer(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  for (const frame of layered) {
    if (!frame.el.isConnected) { layered.delete(frame); continue; }
    layered.delete(frame);
    frame.el.removeAttribute("data-open-layer");
    frame.post({ t: "escape" });
    e.preventDefault();
    e.stopPropagation();
    return;
  }
}
if (typeof window !== "undefined") window.addEventListener("keydown", closeFrameLayer, true);

// The on-screen keyboard opening shrinks the viewport but leaves the page
// where it was, which can put the field being typed in under the keyboard.
// The frame with focus says where that field is, and the page scrolls by
// only as much as brings it into view.
const REVEAL_MARGIN = 16;
function visibleArea(el: HTMLElement) {
  const view = window.visualViewport;
  const parent = scrollParent(el);
  const area = parent?.getBoundingClientRect();
  return {
    parent,
    visibleTop: Math.max(view ? view.offsetTop : 0, area ? area.top : 0),
    visibleBottom: Math.min(view ? view.offsetTop + view.height : window.innerHeight, area ? area.bottom : Infinity)
  };
}
// How much of a field is out of view past one edge, or Infinity when none of
// it is in view.
function hiddenPart(el: HTMLElement, top: number, bottom: number, height: number) {
  const { visibleTop, visibleBottom } = visibleArea(el);
  const at = el.getBoundingClientRect().top;
  const hidden = Math.max(0, visibleTop - at - top, at + bottom - visibleBottom);
  return hidden < height ? hidden : Infinity;
}
// `still`: what is in view already doesn't move, however near the edge it is.
// `label`: how far above `top` the field's label starts. It comes along only
// when the view has room for both.
function reveal(el: HTMLElement, top: number, bottom: number, label: number, still: boolean) {
  const box = el.getBoundingClientRect();
  const { parent, visibleTop, visibleBottom } = visibleArea(el);
  const room = visibleBottom - visibleTop - (bottom - top);
  const extra = label <= room ? label : 0;
  const fieldTop = box.top + top - extra;
  const fieldBottom = box.top + bottom;
  const spare = room - extra;
  const above = fieldTop < visibleTop - 1;
  // All in view, or it fills the view.
  if (still && above === fieldBottom > visibleBottom + 1) return;
  const margin = Math.max(0, Math.min(REVEAL_MARGIN, spare / 2));
  let by = 0;
  if (fieldBottom > visibleBottom - margin) by = fieldBottom - visibleBottom + margin;
  if (fieldTop - by < visibleTop + margin) by = fieldTop - visibleTop - margin;
  // One too tall for the view keeps its end, where the person may be typing.
  if (still && above && spare < 0) by = fieldBottom - visibleBottom;
  if (Math.abs(by) < 1) return;
  if (parent) parent.scrollTop += by;
  else window.scrollBy(0, by);
}
if (typeof window !== "undefined") {
  // A form page keeps its Save in view (later/extension.css .ext-form-head).
  window.addEventListener("scroll", (e) => {
    const scroller = e.target instanceof HTMLElement ? e.target : null;
    for (const frame of live) {
      if (!e.target || !(e.target as Node).contains(frame.el)) continue;
      const top = Math.max(0, (scroller?.getBoundingClientRect().top ?? 0) - frame.el.getBoundingClientRect().top);
      frame.post({ t: "scrolled", top });
    }
  }, { capture: true, passive: true });
  window.visualViewport?.addEventListener("resize", () => {
    for (const frame of live) if (frame.el === document.activeElement) frame.post({ t: "reveal" });
  });
}

// Answers the frame's messages, after checking each one's shape.
export function connectFrame(frame: Frame, handlers: FrameHandlers) {
  let keys: string[] = [];
  let told = 0;
  let asked: number[] = [];
  // Of the field with the focus, just before the frame's last redraw.
  let hiddenBefore = 0;
  frame.onMessage((m: any) => {
    if (!m || typeof m !== "object") return;
    if (Number.isSafeInteger(m.told)) told = m.told;
    switch (m.t) {
      case "go": { const path = str(m.path); if (path != null && activated()) handlers.go?.(path, confirmOf(m.confirm), m.replace === true); break; }
      case "note": { const id = str(m.id, 200); if (id && activated()) handlers.note(id); break; }
      case "url": { const url = str(m.url); if (url && /^(https?:\/\/|mailto:|tel:)/.test(url) && activated()) handlers.url(url); break; }
      case "command": { const name = str(m.name, 200); if (name && activated()) handlers.command(name); break; }
      case "export": { const collection = str(m.collection, 40); if (collection && activated()) handlers.export?.(collection); break; }
      case "act": {
        const action = str(m.action, 200);
        const data = actData(m.data);
        if (action && data && activated()) handlers.act?.(action, data, confirmOf(m.confirm), { n: Number.isSafeInteger(m.n) ? m.n : 0, form: m.form === true, inside: m.inside === true, quiet: m.quiet === true });
        break;
      }
      case "suggest": {
        const kind = str(m.kind, 40);
        if (!kind || !Number.isSafeInteger(m.id)) break;
        // Page titles and tags go only to a picker the person is using, and
        // a frame cannot page through them quickly.
        const now = Date.now();
        asked = asked.filter((t) => now - t < SUGGEST_WINDOW_MS);
        const allowed = activated() && asked.length < SUGGEST_LIMIT;
        if (allowed) asked.push(now);
        const options = allowed ? handlers.suggest(kind, str(m.text, 200) ?? "", strings(m.exclude, 500, 200), Array.isArray(m.kinds) ? strings(m.kinds, 20, 100) : undefined) : [];
        Promise.resolve(options).catch(() => []).then((found) => frame.post({ t: "suggested", id: m.id, options: found }));
        break;
      }
      case "ref": { const ref = REF.exec(str(m.ref, 200) ?? ""); if (ref && activated()) handlers.ref?.(ref[1], ref[2]); break; }
      case "tag": { const name = str(m.name, 40)?.trim(); if (name && activated()) handlers.tag?.(name); break; }
      case "point": {
        const ref = str(m.ref, 100) ?? "";
        if (!ref || OWN_RECORD.test(ref)) handlers.point?.(ref || null, str(m.label, 200) ?? "");
        break;
      }
      case "ask": {
        const ref = str(m.ref, 100) ?? "";
        if (OWN_RECORD.test(ref) && activated()) handlers.ask?.(ref, str(m.label, 200) ?? "");
        break;
      }
      case "menu": {
        const ref = str(m.ref, 100) ?? "";
        if (OWN_RECORD.test(ref) && Number.isFinite(m.x) && Number.isFinite(m.y) && activated()) {
          handlers.menu?.(ref, str(m.label, 200) ?? "", m.x, m.y, menuItems(m.items), (index) => frame.post({ t: "pick", index }));
        }
        break;
      }
      case "ink-boxes": handlers.ink?.({ t: "ink-boxes", boxes: inkBoxes(m.boxes) }); break;
      case "ink-down": case "ink-erased": handlers.ink?.({ t: m.t }); break;
      case "ink-stroke": {
        const points = numbers(m.points, MAX_INK_NUMBERS);
        if (points && points.length >= 3 && points.length % 3 === 0) handlers.ink?.({ t: "ink-stroke", points, pen: m.pen === true });
        break;
      }
      case "ink-erase": {
        const points = numbers(m.points, MAX_INK_NUMBERS);
        if (points && points.length % 2 === 0) handlers.ink?.({ t: "ink-erase", points });
        break;
      }
      case "placed": if (Number.isSafeInteger(m.n)) handlers.placed?.(m.n, strings(m.rows, 500, 64), strings(m.tabs, 500, 64)); break;
      case "decide": {
        const ids = strings(m.ids, 500, 64);
        if (ids.length && (m.verb === "apply" || m.verb === "reject" || m.verb === "undo") && activated()) handlers.decide?.(ids, m.verb);
        else frame.post({ t: "decided" });
        break;
      }
      case "part": {
        const press = str(m.press, 100);
        if (press && activated()) handlers.part?.(press, finite(m.x) ? m.x : 0, finite(m.y) ? m.y : 0);
        break;
      }
      case "merge": {
        const ref = str(m.ref, 100) ?? "";
        if (OWN_RECORD.test(ref) && activated()) handlers.merge?.(ref);
        break;
      }
      case "keys": keys = strings(m.keys, 200, 20); break;
      case "drawn": handlers.drawn?.(); break;
      case "opened": handlers.opened?.(); break;
      case "undrawn": handlers.undrawn?.(); break;
      case "redraw": hiddenBefore = hiddenPart(frame.el, m.top, m.bottom, m.height); break;
      // A field being typed in, or a field or message the frame wants seen.
      // `kept`: a redraw gave the field back the focus it had, so the page
      // moves only if that left less of the field in view.
      case "typing":
      case "show":
        if (m.kept && hiddenPart(frame.el, m.top, m.bottom, m.height) <= hiddenBefore + 1) break;
        if (Number.isFinite(m.top) && Number.isFinite(m.bottom)) reveal(frame.el, m.top, m.bottom, Number.isFinite(m.label) ? m.label : 0, m.t === "show");
        break;
      // Read by Android's Back (android.ts): an open menu closes first, and
      // a changed form asks before it is left.
      case "state":
        frame.el.toggleAttribute("data-open-layer", m.open === true);
        frame.el.toggleAttribute("data-unsaved", m.dirty === true);
        handlers.unsaved?.(m.dirty === true, m.editing === true);
        if (m.open === true) layered.add(frame);
        else layered.delete(frame);
        break;
      // Never 0: browsers skip rendering for a cross-origin frame with no
      // visible area, which holds back the resize observer that grows it.
      case "height": if (Number.isFinite(m.px)) handlers.height?.(Math.max(1, Math.min(m.px, 100_000))); break;
      case "keydown":
        // Only shortcuts the app could act on: with a modifier, or Escape,
        // which does not count as activation and only closes things.
        if (str(m.key, 40) && (m.key === "Escape" || ((m.ctrl || m.meta || m.alt) && activated()))) {
          const pressed = new KeyboardEvent("keydown", {
            key: m.key, code: str(m.code, 40) ?? "", ctrlKey: !!m.ctrl, metaKey: !!m.meta, altKey: !!m.alt, shiftKey: !!m.shift, repeat: !!m.repeat, bubbles: true, cancelable: true
          });
          if (m.field) inFrameField.add(pressed);
          frame.el.dispatchEvent(pressed);
        }
        break;
    }
  });
  return {
    // The number of the frame's last message that a render has to follow.
    told: () => told,
    // The key a bare key press outside the frame stands for, if the frame
    // has an element marked with it.
    shortcut(e: KeyboardEvent) {
      const hit = keys.some((k) => k === (e.key === " " ? "Space" : e.key) || (e.key.length === 1 && k === e.key.toLowerCase() && !e.shiftKey));
      return hit ? { t: "key", key: e.key, shift: e.shiftKey } : null;
    }
  };
}
