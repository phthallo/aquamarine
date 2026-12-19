// The web pages the signed-in member watches for changes, from
// `GET /web/watches`: fetched the first time something reads them and
// again after each change made here.
import { createSignal } from "solid-js";
import { Eye, EyeOff } from "lucide-solid";
import type { Store } from "./store";
import type { Page, WebWatch } from "./types";
import { properties } from "./markdown";
import { attempt, undoNote } from "./notify";

// With the store and generation they were fetched for, so another
// workspace's watches never show.
interface Fetched { store: Store; generation: number }
const [held, setHeld] = createSignal<Fetched & { items: WebWatch[] } | null>(null);
let loading: Fetched & { done?: Promise<void>; running: boolean } | null = null;

const current = (store: Store, f: Fetched | null): f is Fetched => !!f && f.store === store && !store.stale(f.generation);
const heldFor = (store: Store) => { const h = held(); return current(store, h) ? h : null; };

// The watches, or null until they have loaded. The first read starts the load.
export function webWatches(store: Store): WebWatch[] | null {
  const h = heldFor(store);
  if (h) return h.items;
  if (!current(store, loading)) void refreshWatches(store);
  return null;
}

export function failingWatches(store: Store): WebWatch[] {
  return webWatches(store)?.filter((w) => w.failing) ?? [];
}

// A failure keeps the last list, or an empty one when there was none. A
// load still running answers for this one.
export function refreshWatches(store: Store): Promise<void> {
  if (current(store, loading) && loading.running && loading.done) return loading.done;
  const load: NonNullable<typeof loading> = { store, generation: store.generation, running: true };
  loading = load;
  load.done = (async () => {
    try {
      const items = await store.api.webWatches();
      if (current(store, load)) setHeld({ store, generation: load.generation, items });
    } catch {
      if (current(store, load) && !heldFor(store)) setHeld({ store, generation: load.generation, items: [] });
    } finally {
      load.running = false;
    }
  })();
  return load.done;
}

// The https page a web clip was made from: its frontmatter's `source`.
export function clipSource(page: Pick<Page, "body">): string | null {
  const value = properties(page.body ?? "").source?.trim().replace(/^["']|["']$/g, "");
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

async function add(store: Store, url: string) {
  const watch = await store.api.watchWebPage(url);
  const h = heldFor(store);
  if (h) setHeld({ ...h, items: [...h.items.filter((w) => w.id !== watch.id), watch] });
  else void refreshWatches(store);
  return watch;
}

async function remove(store: Store, watch: WebWatch) {
  await store.api.unwatchWebPage(watch.id);
  const h = heldFor(store);
  if (h) setHeld({ ...h, items: h.items.filter((w) => w.id !== watch.id) });
}

// An undo or redo that watches the page again makes a new watch with a new id.
export function watchPage(store: Store, url: string) {
  return attempt(async () => {
    let watch = await add(store, url);
    undoNote(`Watching ${watch.site}`, () => remove(store, watch), async () => { watch = await add(store, url); });
  });
}

// The note list leaves bodies out, and the watch item reads a clip's source
// from its body: a menu opening on a listed note loads it.
export function loadForWatch(store: Store, page: Page | undefined) {
  if (page && mayBeClip(page)) store.loadPage(page.id).catch(() => {});
}

// The body of a listed note, fetched without putting it in the store: a row
// menu that loaded it there would redraw the row it opened on.
export async function listedBody(store: Store, page: Page): Promise<string | null> {
  if (!mayBeClip(page)) return page.body ?? null;
  return store.api.page(page.id).then((full) => full.body ?? null, () => null);
}

const mayBeClip = (page: Page) => page.body == null && !page.locked && (page.kind ?? "page") === "page";

// "Watch page" or "Stop watching" for a note menu, or null when the note is
// not a clip of an https page.
export function watchItem(store: Store, page: Pick<Page, "body">): { label: string; glyph: typeof Eye; run: () => void } | null {
  const source = clipSource(page);
  if (!source) return null;
  const watched = webWatches(store)?.find((w) => w.url === source);
  return watched
    ? { label: "Stop watching", glyph: EyeOff, run: () => void stopWatching(store, watched) }
    : { label: "Watch page", glyph: Eye, run: () => void watchPage(store, source) };
}

export function stopWatching(store: Store, stopped: WebWatch) {
  return attempt(async () => {
    let watch = stopped;
    await remove(store, watch);
    undoNote(`Stopped watching ${watch.site}`, async () => { watch = await add(store, stopped.url); }, () => remove(store, watch));
  });
}
