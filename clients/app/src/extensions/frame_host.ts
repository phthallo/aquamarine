// Where an extension's view or widget is shown: a sandboxed iframe with an
// opaque origin and no network, running frame.js. The cleaned HTML goes in
// as a message; clicks, form sends and key presses come back as messages,
// which connectFrame checks before the app acts on them. Nothing in the
// frame can reach the app's DOM, storage or native commands.
//
// The frame starts with relay.js, the same script the worker sandbox uses,
// so the app's policy allows both by the one hash.
import frameSource from "./frame.js?raw";
import { runFrame } from "./frame.js";
import { RELAY, type Port } from "./sandbox";
import { themeLook } from "../theme";

export type FrameKind = "view" | "widget";

export interface Frame extends Port {
  el: HTMLElement;
  destroy(): void;
}

export type FrameFactory = (kind: FrameKind) => Frame;

export const VIEW_POLICY = "default-src 'none'; script-src 'unsafe-inline' blob:";

// The classes the app's stylesheet gives extension HTML, around its root.
const WRAP: Record<FrameKind, string> = { view: "ext-view-body", widget: "widget-body ext" };

// The frame's document is the content's only box: a view grows to its
// content and the app sizes the frame to match; a widget fills its pane.
const FRAME_CSS: Record<FrameKind, string> = {
  view: "html, body { height: auto; min-height: 0; overflow: hidden; margin: 0; background: transparent; }",
  widget: "html, body { height: 100%; overflow: hidden; margin: 0; background: transparent; } body > .widget-body { height: 100%; box-sizing: border-box; overflow: auto; }"
};

const SCRIPT = [
  frameSource.replace(/^export /gm, ""),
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

function styleMessage(kind: FrameKind) {
  if (!look) return null;
  return { t: "style", dataset: look.dataset, sheets: [appStylesheet(), ...look.sheets, FRAME_CSS[kind]] };
}

export function setFrameLook(prefs: Record<string, unknown>) {
  const { dataset, sheets } = themeLook(prefs, prefs.custom_css_in_extensions === true);
  look = { dataset, sheets: sheets.map(([, text]) => text) };
  for (const frame of live) frame.post({ t: "restyle" });
}

export function sandboxedFrame(kind: FrameKind): Frame {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.className = `ext-frame ${kind}`;
  iframe.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${VIEW_POLICY}"><script>${RELAY}</script><body><div class="${WRAP[kind]}"><div class="ext-html"></div></div></body>`;
  let toHost: ((m: any) => void) | null = null;
  let channel: MessageChannel | null = null;
  let lastRender: unknown = null;
  // Moving the iframe in the DOM reloads it, so each load starts the frame
  // again and gets the last look and HTML back.
  const send = (m: unknown) => channel?.port1.postMessage(m);
  iframe.addEventListener("load", () => {
    channel?.port1.close();
    channel = new MessageChannel();
    channel.port1.onmessage = (e) => toHost?.(e.data);
    iframe.contentWindow?.postMessage({ t: "view", source: SCRIPT }, "*", [channel.port2]);
    const style = styleMessage(kind);
    if (style) send(style);
    if (lastRender) send(lastRender);
  });
  const frame: Frame = {
    el: iframe,
    post: (m) => {
      const message = m as { t?: string };
      if (message.t === "restyle") { const style = styleMessage(kind); if (style) send(style); return; }
      if (message.t === "render") lastRender = m;
      send(m);
    },
    onMessage: (fn) => { toHost = fn; },
    destroy: () => { live.delete(frame); channel?.port1.close(); channel = null; toHost = null; iframe.remove(); }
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

export interface FrameHandlers {
  go?(path: string): void;
  note(id: string): void;
  url(url: string): void;
  command(name: string): void;
  act?(action: string, data: Record<string, unknown>, confirm: FrameConfirm | null): void;
  suggest(kind: string, text: string, exclude: string[]): unknown[];
  height?(px: number): void;
}

const str = (v: unknown, max = 2000) => (typeof v === "string" && v.length <= max ? v : null);

// Outside tests, the app acts on a frame's request to open a link, run a
// command or send an action only right after the person pressed something:
// activation in a frame counts for the app's window too. Content that found
// a way to run script in the frame still could not send what the pickers
// showed it off by itself.
function activated() {
  const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return !ua || ua.isActive;
}

function confirmOf(v: unknown): FrameConfirm | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const title = str(c.title, 200);
  if (!title) return null;
  return { title, body: str(c.body, 1000), label: str(c.label, 60), danger: c.danger === true };
}

// Answers the frame's messages, after checking each one's shape.
export function connectFrame(frame: Frame, handlers: FrameHandlers) {
  let keys: string[] = [];
  frame.onMessage((m: any) => {
    if (!m || typeof m !== "object") return;
    switch (m.t) {
      case "go": { const path = str(m.path); if (path != null) handlers.go?.(path); break; }
      case "note": { const id = str(m.id, 200); if (id) handlers.note(id); break; }
      case "url": { const url = str(m.url); if (url && /^https?:\/\//.test(url) && activated()) handlers.url(url); break; }
      case "command": { const name = str(m.name, 200); if (name && activated()) handlers.command(name); break; }
      case "act": {
        const action = str(m.action, 200);
        const data = m.data && typeof m.data === "object" && !Array.isArray(m.data) ? m.data as Record<string, unknown> : null;
        if (action && data && activated()) handlers.act?.(action, data, confirmOf(m.confirm));
        break;
      }
      case "suggest": {
        const exclude = Array.isArray(m.exclude) ? m.exclude.filter((x: unknown) => typeof x === "string") : [];
        const options = handlers.suggest(String(m.kind), str(m.text, 200) ?? "", exclude);
        frame.post({ t: "suggested", id: m.id, options });
        break;
      }
      case "keys": keys = Array.isArray(m.keys) ? m.keys.filter((k: unknown): k is string => typeof k === "string") : []; break;
      // Never 0: browsers skip rendering for a cross-origin frame with no
      // visible area, which holds back the resize observer that grows it.
      case "height": if (Number.isFinite(m.px)) handlers.height?.(Math.max(1, Math.min(m.px, 100_000))); break;
      case "keydown":
        // Only shortcuts the app could act on: with a modifier, or Escape.
        if (typeof m.key === "string" && (m.ctrl || m.meta || m.alt || m.key === "Escape")) {
          frame.el.dispatchEvent(new KeyboardEvent("keydown", {
            key: m.key, code: String(m.code || ""), ctrlKey: !!m.ctrl, metaKey: !!m.meta, altKey: !!m.alt, shiftKey: !!m.shift, bubbles: true, cancelable: true
          }));
        }
        break;
    }
  });
  return {
    // The key a bare key press outside the frame stands for, if the frame
    // has an element marked with it.
    shortcut(e: KeyboardEvent) {
      const hit = keys.some((k) => k === e.key || (e.key.length === 1 && k === e.key.toLowerCase() && !e.shiftKey));
      return hit ? { t: "key", key: e.key, shift: e.shiftKey } : null;
    }
  };
}
