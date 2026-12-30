// What the web app's service worker (sw.ts) answers, and how. Only files in
// sw/ import this one, so the worker builds to one script with no imports.

export const CACHE_PREFIX = "aquamarine-shell-";

// The web app's page: /<workspace id>/app and its deep links.
export const PAGE = /^\/([^/]+)\/app(?:\/|$)/;

export type Kind = "page" | "asset" | null;

// API calls, the worker script, version.json and the server's other pages
// are left to the network: the outbox and IndexedDB keep the app's data.
export function kindOf(request: { method: string; mode: string; url: string }, origin: string): Kind {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  if (url.origin !== origin) return null;
  if (request.mode === "navigate" && PAGE.test(url.pathname)) return "page";
  if (url.pathname.startsWith("/client/assets/")) return "asset";
  return null;
}

// One copy of the page per workspace, which its deep links open too: the
// client reads the route from the address.
export function pageKey(url: string) {
  const u = new URL(url);
  return `${u.origin}/${PAGE.exec(u.pathname)![1]}/app`;
}

export interface Deps {
  cache: () => Promise<Cache>;
  fetch: (request: Request) => Promise<Response>;
}

const isPage = (response: Response) => response.status === 200 && (response.headers.get("content-type") ?? "").includes("text/html");

// Network first, so an online load always gets a fresh device token and
// the current build. The cached copy answers when the network fails or the
// server errors. A redirect or a refusal means the session ended or the
// workspace is gone, and the copy holding that session's token goes too.
export async function page(request: Request, deps: Deps): Promise<Response> {
  const key = pageKey(request.url);
  const cache = await deps.cache();
  let response: Response;
  try {
    response = await deps.fetch(request);
  } catch (e) {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw e;
  }
  if (isPage(response)) {
    // Awaited, unlike a file's: signing out deletes the kept pages, and a
    // store that finished after that would bring the token back.
    await cache.put(key, response.clone()).catch(() => {});
    return response;
  }
  if (response.status >= 500) return (await cache.match(key)) ?? response;
  await cache.delete(key);
  return response;
}

// Keeps the page at `path`, which was loaded before this worker answered for
// it. The mark is under the page's address, so that signing out meanwhile
// (offline_shell.ts `forgetOfflinePages`) removes it, and then the page isn't
// kept.
export async function keepPage(path: string, origin: string, deps: Deps) {
  if (!PAGE.test(path)) return;
  const key = pageKey(origin + path);
  const cache = await deps.cache();
  if (await cache.match(key)) return;
  const mark = `${key}/keeping-${crypto.randomUUID()}`;
  await cache.put(mark, new Response());
  try {
    const response = await deps.fetch(new Request(key, { redirect: "manual" }));
    if (!isPage(response)) return;
    await cache.put(key, response);
    if (!(await cache.match(mark))) await cache.delete(key);
  } finally {
    await cache.delete(mark);
  }
}

// Files under assets/ are named by their content hash, so a kept copy is
// always right. A file the list missed is kept once fetched. A store ends
// only when the whole file is on disk, so `keep` (the event's waitUntil)
// holds the worker open for it and the page gets the file as it arrives.
export async function asset(request: Request, deps: Deps, keep: (stored: Promise<unknown>) => void): Promise<Response> {
  const cache = await deps.cache();
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (hit) return hit;
  const response = await deps.fetch(request);
  if (response.status === 200) keep(cache.put(request.url, response.clone()).catch(() => {}));
  return response;
}

// Kept in a build's cache from install until its worker takes over.
const WAITING = "/client/waiting";

// Fills this build's cache. One that exists already may be the active
// worker's, when a rollback installs its build again, so only a new cache
// is marked as waiting.
export async function fillCache(store: CacheStorage, name: string, files: string[]) {
  const existed = await store.has(name);
  const cache = await store.open(name);
  if (!existed) await cache.put(WAITING, new Response());
  await cache.addAll(files);
}

// The mark goes first: from here on open pages read this cache.
export async function takeOver(store: CacheStorage, name: string) {
  await (await store.open(name)).delete(WAITING);
  await dropOtherCaches(store, name);
}

// Run by the waiting worker: removes the caches of workers that it replaced
// before they took over. Only the worker that filled a waiting cache reads
// it, so no page loses files. The active worker's cache has no mark once
// that worker is activated, nor has any cache from a build without marks.
export async function dropReplacedCaches(store: CacheStorage, own: string, workers: Pick<ServiceWorkerRegistration, "installing" | "active">) {
  const waiting = (cacheName: string) => store.match(WAITING, { cacheName });
  if (!(await waiting(own))) return;
  const names = await store.keys();
  if (workers.installing || workers.active?.state !== "activated") return;
  for (const name of names) {
    if (name.startsWith(CACHE_PREFIX) && name !== own && (await waiting(name))) await store.delete(name);
  }
}

// Removes the caches of earlier builds, pages included: a page of an
// earlier build names files that are gone with them.
async function dropOtherCaches(store: CacheStorage, keep: string) {
  const names = await store.keys();
  await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== keep).map((n) => store.delete(n)));
}
