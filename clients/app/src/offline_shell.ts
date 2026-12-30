// The web app's side of its service worker (src/sw/sw.ts), which keeps the
// app's files so a reload or a new tab opens with no network. The desktop
// and Android apps load their files from the device and skip all of this.
import { inTauri, OPEN_NOTIFICATION } from "./platform";
import { pathAccount } from "./web_boot";

const SCRIPT = "/client/sw.js";
// The worker's cache names start with this (sw/strategy.ts CACHE_PREFIX).
const CACHE_PREFIX = "aquamarine-shell-";

const supported = () => !inTauri() && typeof navigator !== "undefined" && "serviceWorker" in navigator;

// Registers once the app has painted and the browser is idle: the app paints
// after the load event, and fetching the files to keep before that slowed
// its first paint by about half. Only the server's /<workspace>/app page
// registers: the scope "/" needs the server's Service-Worker-Allowed header.
export function registerOfflineShell() {
  if (!supported() || !import.meta.env.PROD || !pathAccount()) return;
  // The worker of an earlier visit may post before this page registers.
  navigator.serviceWorker.addEventListener("message", (e) => {
    const { type, path } = (e.data ?? {}) as { type?: unknown; path?: unknown };
    if (type === "open-notification" && typeof path === "string") window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION, { detail: path }));
  });
  // The page that is open came before the first worker, which therefore has
  // not kept it.
  if (!navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      navigator.serviceWorker.controller?.postMessage({ type: "keep-page", path: location.pathname });
    }, { once: true });
  }
  const register = () => { navigator.serviceWorker.register(SCRIPT, { scope: "/" }).then(dropReplacedCaches).catch(() => {}); };
  const whenIdle = () => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(register, { timeout: 10_000 });
    else setTimeout(register, 2000);
  };
  const painted = () => performance.getEntriesByName("first-contentful-paint").length > 0;
  if (painted()) return whenIdle();
  const watch = new PerformanceObserver(() => {
    if (!painted()) return;
    watch.disconnect();
    whenIdle();
  });
  watch.observe({ type: "paint", buffered: true });
}

// A build's worker that has just been installed replaces the one that was
// waiting. No event tells the worker so itself, hence the message.
function dropReplacedCaches(registration: ServiceWorkerRegistration) {
  const tell = (worker: ServiceWorker | null) => worker?.postMessage({ type: "drop-replaced" });
  const watch = () => {
    const worker = registration.installing;
    worker?.addEventListener("statechange", () => { if (worker.state === "installed") tell(worker); });
  };
  tell(registration.waiting);
  watch();
  registration.addEventListener("updatefound", watch);
}

// The server has a newer build: fetch its worker now rather than on the
// next page load, so it is installed by the time the person reloads.
export function checkOfflineShell() {
  if (!supported()) return;
  void navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
}

// Lets a new build's waiting worker take over before a reload, so the
// reloaded page and its files come from one build. Gives up after a few
// seconds; the reload then runs under the old worker, which fetches the
// new page from the network.
export async function takeOverWaitingWorker(waitMs = 3000) {
  if (!supported()) return;
  const waiting = (await navigator.serviceWorker.getRegistration().catch(() => undefined))?.waiting;
  if (!waiting) return;
  await new Promise<void>((resolve) => {
    navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
    setTimeout(resolve, waitMs);
    waiting.postMessage({ type: "skip-waiting" });
  });
}

// Signing out ends the session whose token the kept pages carry. Looks again
// until none is left, as the worker may be storing one (sw/strategy.ts
// `keepPage`).
export async function forgetOfflinePages() {
  if (typeof caches === "undefined") return;
  for (const name of await caches.keys()) {
    if (!name.startsWith(CACHE_PREFIX)) continue;
    const cache = await caches.open(name);
    const pages = async () => (await cache.keys()).filter((request) => pathAccount(new URL(request.url).pathname));
    for (let kept = await pages(); kept.length; kept = await pages()) for (const request of kept) await cache.delete(request);
  }
}
