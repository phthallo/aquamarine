// Where extension code runs. In the app it is a Web Worker made from a
// blob, with the globals that reach the network or storage removed before
// the extension's code starts. The worker is started by a hidden sandboxed
// frame with an opaque origin and FRAME_POLICY, which the worker inherits,
// and it shares no cookies or storage with the app. It has no DOM and talks
// to the app only through a MessageChannel. Firefox doesn't apply the policy
// to every request a worker can make (fonts, EventSource), so both the
// policy and DENIED_GLOBALS are needed.
//
// The frame's script is relay.js. The app's own policy must allow it by
// hash: app_controller.rb computes it, tauri.conf.json lists it.
import guestSource from "./guest.js?raw";
import uiSource from "./ui.js?raw";
import viewModelSource from "../views/generic/model.js?raw";
import chartScaleSource from "./chart_scale.js?raw";
import relaySource from "./relay.js?raw";
import { createGuest, runExtension } from "./guest.js";

export const RELAY = relaySource.trim();
export const FRAME_POLICY = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:";
const START_TIMEOUT = 10_000;

export interface Port {
  post(message: unknown): void;
  onMessage(fn: (message: any) => void): void;
}

export interface Sandbox extends Port {
  terminate(): void;
}

export interface SandboxInit {
  // `collections` maps each declared collection to its schema, for ui.form and ui.crud.
  manifest: { id: string; name: string; version: string; collections: Record<string, Record<string, unknown>>; readings?: { keyword: string; name: string }[] };
  methods: string[];
  appVersion: string;
  apiVersion: number;
}

export type SandboxFactory = (code: string, init: SandboxInit) => Sandbox;

// Globals a worker starts with that would let an extension reach past the
// API: network, nested workers, storage, channels to other contexts.
export const DENIED_GLOBALS = [
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "SharedWorker",
  "indexedDB", "caches", "BroadcastChannel", "WebTransport", "RTCPeerConnection", "WebSocketStream",
  "FontFace", "fonts", "webkitRequestFileSystem", "webkitRequestFileSystemSync"
];

// The UI builders and the guest runtime as one classic script: the worker
// has no module loader, so their imports and exports are removed.
const RUNTIME = [viewModelSource, chartScaleSource, uiSource, guestSource].map((s) => s.replace(/^import .*$/gm, "").replace(/^export /gm, "")).join("\n");

// The whole worker script: the guest runtime, the lockdown, then the
// extension's code as a separate classic script. Loading it with a
// captured importScripts instead of eval needs no 'unsafe-eval', and its
// declarations cannot hoist above the lockdown. The runtime sits inside the
// function: at the top level its names would be globals, which the
// extension could reach and could not declare again.
export function workerSource(code: string, init: SandboxInit) {
  return [
    "(() => {",
    RUNTIME,
    "const load = self.importScripts.bind(self);",
    `const url = URL.createObjectURL(new Blob([${JSON.stringify(code)}], { type: "text/javascript" }));`,
    "const port = { post: (m) => postMessage(m), onMessage: (fn) => { self.onmessage = (e) => fn(e.data); } };",
    `for (const name of ${JSON.stringify(DENIED_GLOBALS)}) {`,
    // Most of them are defined on a prototype, where a deleted own property would leave them.
    "  for (let o = self; o; o = Object.getPrototypeOf(o)) { try { delete o[name]; } catch {} }",
    "  try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch {}",
    "}",
    `Object.defineProperty(self, "aquamarine", { value: createGuest(port, ${JSON.stringify(init)}), enumerable: true });`,
    "try { load(url); port.post({ t: \"ready\" }); } catch (e) { port.post({ t: \"error\", message: String((e && e.message) || e) }); }",
    "URL.revokeObjectURL(url);",
    "})();"
  ].join("\n");
}

export function workerSandbox(code: string, init: SandboxInit): Sandbox {
  if (typeof Worker !== "function" || typeof MessageChannel !== "function") throw new Error("this browser cannot run extensions");
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.style.display = "none";
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><script>${RELAY}</script>`;
  const channel = new MessageChannel();
  let toHost: ((m: unknown) => void) | null = null;
  const starting = setTimeout(() => toHost?.({ t: "error", message: "the extension did not start" }), START_TIMEOUT);
  channel.port1.onmessage = (e) => { clearTimeout(starting); toHost?.(e.data); };
  frame.addEventListener("load", () => {
    frame.contentWindow?.postMessage({ t: "boot", source: workerSource(code, init) }, "*", [channel.port2]);
  }, { once: true });
  document.body.append(frame);
  return {
    post: (m) => channel.port1.postMessage(m),
    onMessage: (fn) => { toHost = fn; },
    terminate: () => { clearTimeout(starting); channel.port1.close(); frame.remove(); }
  };
}

// Runs the guest in the host's own realm. Only for tests and for the demo's
// own extensions, which are part of its build: it is not a boundary, but it
// carries the same messages, so the host's checks are exercised the same way.
export function inlineSandbox(code: string | ((aquamarine: unknown) => void), init: SandboxInit): Sandbox {
  let toGuest: ((m: unknown) => void) | null = null;
  let toHost: ((m: unknown) => void) | null = null;
  // Structured clone, as postMessage would: functions and prototypes are lost.
  const clone = (m: unknown) => JSON.parse(JSON.stringify(m));
  const guestPort: Port = {
    post: (m) => { const copy = clone(m); queueMicrotask(() => toHost?.(copy)); },
    onMessage: (fn) => { toGuest = fn; }
  };
  const api = createGuest(guestPort, init);
  queueMicrotask(() => runExtension(api, code, guestPort));
  return {
    post: (m) => { const copy = clone(m); queueMicrotask(() => toGuest?.(copy)); },
    onMessage: (fn) => { toHost = fn; },
    terminate: () => { toGuest = null; toHost = null; }
  };
}
