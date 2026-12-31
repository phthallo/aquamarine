// What this device does for the one limit on what asks by itself
// (routes/asks.rs), after each time it read what waits: it asks for a place for
// an extension's own question, and where records are end-to-end encrypted it
// looks for moments (device_moments.ts).
import { ApiError } from "./api";
import { hostFor } from "./extensions/hosts";
import type { change } from "./needs";
import { asksItself, laterKey, todayOf } from "./needs_keys";
import type { Store } from "./store";

// `needs.ts` loads this file, so it hands its `change` over.
export type Change = typeof change;

const running = new WeakSet<Store>();
const watched = new WeakSet<Store>();
// The questions a place was last asked for, with the workspace and the day.
let asked = "";
// While the app starts.
const AGAIN_MS = 5_000;

const offers = (store: Store) => hostFor(store)?.trayRows(todayOf(store)).filter(asksItself).map(laterKey.offer) ?? [];
const nowOf = (store: Store) => [store.accountId, todayOf(store), ...offers(store)].join(" ");

async function places(store: Store, change: Change) {
  const moments = offers(store).map((key) => ({ kind: "other", key }));
  const now = nowOf(store), { generation } = store;
  if (!moments.length || asked === now) return;
  asked = now;
  let taken: string[];
  try {
    ({ taken } = await store.api.post<{ taken: string[] }>("/asks", { moments }));
  } catch (e) {
    // A server from before the limit counts none of them.
    if (!(e instanceof ApiError && e.status === 404)) { asked = ""; throw e; }
    taken = moments.map((m) => m.key);
  }
  if (store.stale(generation)) return;
  change((all) => ({ ...all, places: new Set([...(all.places ?? []), ...taken]) }));
  store.changed();
}

export async function askHere(store: Store, change: Change) {
  // An extension can offer its question after that.
  if (!watched.has(store)) {
    watched.add(store);
    store.subscribe(() => { if (offers(store).length && asked !== nowOf(store)) void places(store, change).catch(() => {}); });
  }
  if (running.has(store)) return;
  running.add(store);
  const { generation } = store;
  try {
    await places(store, change);
    const { keysFor } = await import("./collection_keys");
    const keys = keysFor(store);
    await keys.ready();
    // The server can't look once anything is encrypted.
    if (keys.encryptedCollections().length && !store.stale(generation) && !await (await import("./device_moments")).lookHere(store, change)) setTimeout(() => void askHere(store, change), AGAIN_MS);
  } catch {
    // Offline: tried again as what waits is read next.
  } finally {
    running.delete(store);
  }
}
