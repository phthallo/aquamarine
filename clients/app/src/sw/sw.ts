// The web app's service worker, served as /client/sw.js with scope "/". It
// keeps the app's files so the page opens with no network; the data comes
// from what the app keeps in the browser. The desktop and Android apps ship
// their files and never register it.
import { CACHE_PREFIX, asset, dropReplacedCaches, fillCache, keepPage, kindOf, page, takeOver, type Deps } from "./strategy";
import { openClicked, shownFor, type Windows } from "./notify";

declare const __APP_COMMIT__: string;
declare const __APP_BUILT_AT__: string;
// The build replaces this with the file list (vite.config.ts `serviceWorker`).
declare const __PRECACHE__: string[];

interface ExtendableEvent { waitUntil(p: Promise<unknown>): void }
interface FetchEvent extends ExtendableEvent { request: Request; respondWith(r: Promise<Response>): void }
interface MessageEvent extends ExtendableEvent { data: unknown }
interface PushEvent extends ExtendableEvent { data: { json(): unknown } | null }
interface NotificationEvent extends ExtendableEvent { notification: Notification }
interface Worker {
  location: Location;
  caches: CacheStorage;
  clients: Windows & { claim(): Promise<void> };
  registration: ServiceWorkerRegistration;
  skipWaiting(): Promise<void>;
  addEventListener(type: "push", fn: (e: PushEvent) => void): void;
  addEventListener(type: "notificationclick", fn: (e: NotificationEvent) => void): void;
  addEventListener(type: "install" | "activate" | "pushsubscriptionchange", fn: (e: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", fn: (e: FetchEvent) => void): void;
  addEventListener(type: "message", fn: (e: MessageEvent) => void): void;
}
const sw = self as unknown as Worker;

const CACHE = `${CACHE_PREFIX}${__APP_COMMIT__}-${__APP_BUILT_AT__}`;
const deps: Deps = { cache: () => sw.caches.open(CACHE), fetch: (r) => fetch(r) };

// A new build's worker waits: the page's "Reload to update" lets it take
// over (platform.ts `reloadApp`), so nothing reloads behind the person.
sw.addEventListener("install", (e) => {
  e.waitUntil(fillCache(sw.caches, CACHE, __PRECACHE__.map((f) => new URL(f, sw.location.href).href)));
});

sw.addEventListener("activate", (e) => {
  e.waitUntil(takeOver(sw.caches, CACHE).then(() => sw.clients.claim()));
});

sw.addEventListener("message", (e) => {
  const { type, path } = (e.data ?? {}) as { type?: unknown; path?: unknown };
  if (type === "skip-waiting") void sw.skipWaiting();
  else if (type === "keep-page" && typeof path === "string") e.waitUntil(keepPage(path, sw.location.origin, deps).catch(() => {}));
  else if (type === "drop-replaced") e.waitUntil(dropReplacedCaches(sw.caches, CACHE, sw.registration));
});

sw.addEventListener("push", (e) => {
  const { title, options } = shownFor(e.data);
  e.waitUntil(sw.registration.showNotification(title, options));
});

// Only a page has the session to give the server a new subscription (push.ts
// `watchDropped`). With none open, the app does so when it next starts.
sw.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil(sw.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then((windows) => { for (const w of windows) w.postMessage({ type: "push-changed" }); }));
});

sw.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(openClicked((e.notification.data as { path?: unknown } | null)?.path, sw.clients, sw.location.origin));
});

sw.addEventListener("fetch", (e) => {
  const kind = kindOf(e.request, sw.location.origin);
  if (kind === "page") e.respondWith(page(e.request, deps));
  else if (kind === "asset") e.respondWith(asset(e.request, deps, (stored) => e.waitUntil(stored)));
});
