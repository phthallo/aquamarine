// Where extension code runs. In the app it is a Web Worker made from a
// blob, with the globals that reach the network or storage removed before
// the extension's code starts; the content security policy is the second
// line. The worker has no DOM, no localStorage and no cookies, and it
// talks to the app only through postMessage.
import guestSource from "./guest.js?raw";
import { createGuest, runExtension } from "./guest.js";

export interface Port {
  post(message: unknown): void;
  onMessage(fn: (message: any) => void): void;
}

export interface Sandbox extends Port {
  terminate(): void;
}

export interface SandboxInit {
  manifest: { id: string; name: string; version: string };
  methods: string[];
  appVersion: string;
  apiVersion: number;
}

export type SandboxFactory = (code: string, init: SandboxInit) => Sandbox;

// Globals a worker starts with that would let an extension reach past the
// API: network, nested workers, storage, channels to other contexts.
export const DENIED_GLOBALS = [
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "SharedWorker",
  "indexedDB", "caches", "BroadcastChannel", "WebTransport", "RTCPeerConnection"
];

// The whole worker script: the guest runtime, the lockdown, then the
// extension's code.
export function workerSource(code: string, init: SandboxInit) {
  return [
    guestSource.replace(/^export /gm, ""),
    "const port = { post: (m) => postMessage(m), onMessage: (fn) => { self.onmessage = (e) => fn(e.data); } };",
    `for (const name of ${JSON.stringify(DENIED_GLOBALS)}) {`,
    "  try { delete self[name]; } catch {}",
    "  try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch {}",
    "}",
    `const api = createGuest(port, ${JSON.stringify(init)});`,
    `runExtension(api, ${JSON.stringify(code)}, port);`
  ].join("\n");
}

export function workerSandbox(code: string, init: SandboxInit): Sandbox {
  if (typeof Worker !== "function") throw new Error("this browser cannot run extensions");
  const url = URL.createObjectURL(new Blob([workerSource(code, init)], { type: "text/javascript" }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  return {
    post: (m) => worker.postMessage(m),
    onMessage: (fn) => {
      worker.onmessage = (e) => fn(e.data);
      worker.onerror = (e) => fn({ t: "error", message: e.message || "the extension crashed" });
    },
    terminate: () => worker.terminate()
  };
}

// Runs the guest in the host's own realm. Only for tests: it is not a
// boundary, but it carries the same messages, so the host's checks are
// exercised the same way.
export function inlineSandbox(code: string, init: SandboxInit): Sandbox {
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
