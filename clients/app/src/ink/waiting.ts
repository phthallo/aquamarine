// Finds the ink that waits in the device copy (./cache.ts), without loading
// the code that reads and sends it.
import { database, request } from "../idb";
import type { Store } from "../store";

export const targets = database("aquamarine-ink", "targets");

// The keys under `prefix` whose copy has writes to send.
export async function waitingKeys(prefix: string): Promise<string[]> {
  return targets.transaction("readonly", async (store) => {
    const [keys, copies] = await Promise.all([request(store.getAllKeys()), request(store.getAll() as IDBRequest<{ pending: { refused?: string }[] }[]>)]);
    return keys.map(String).filter((key, i) => key.startsWith(prefix) && copies[i].pending.some((op) => !op.refused));
  });
}

// Sends the handwriting that an earlier session could not. Other workspaces'
// count too: the cache sends theirs when the person switches to them.
export async function sendWaiting(store: Store) {
  if ((await waitingKeys("")).length) (await import("./cache")).inkCache(store);
}
