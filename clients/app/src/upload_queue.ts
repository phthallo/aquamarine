// Files added to notes that the server doesn't have yet, kept in IndexedDB so
// that they go up after the app closes. `place` is
// `server|workspace|person`. In an encrypted workspace the name, the type and
// the bytes are sealed as they are for the server.
import { committed, database, request } from "./idb";
import { webLocks } from "./store/shared";

export type KeptDetails = {
  added: number;
  // The note, as in `Upload.page`.
  page: string | null;
  size: number;
} & ({ name: string; type: string } | { ciphertext: string; key_version: number });

const files = database("aquamarine_uploads", "files");

// The bytes have a key of their own, so that listing the files, or moving one
// to another note, doesn't read them.
const detailsKey = (place: string, id: string) => `${place}|${id}`;
const bytesKey = (place: string, id: string) => `${place}|${id}|bytes`;
const isBytes = (key: string) => key.endsWith("|bytes");

// `bytes` as a Blob go to the disk without being read into memory first.
export function keepFile(place: string, id: string, details: KeptDetails, bytes: Uint8Array | Blob) {
  return files.transaction("readwrite", (store, tx) => {
    store.put(details, detailsKey(place, id));
    store.put(bytes, bytesKey(place, id));
    return committed(tx);
  });
}

export function moveFile(place: string, id: string, page: string | null) {
  return files.transaction("readwrite", async (store, tx) => {
    const done = committed(tx);
    // Where the read fails first, nothing awaits it.
    done.catch(() => {});
    const details = (await request(store.get(detailsKey(place, id)))) as KeptDetails | undefined;
    if (details) store.put({ ...details, page }, detailsKey(place, id));
    await done;
  });
}

export function forgetFile(place: string, id: string) {
  return files.transaction("readwrite", (store, tx) => {
    store.delete(detailsKey(place, id));
    store.delete(bytesKey(place, id));
    return committed(tx);
  });
}

export function keptFile(place: string, id: string) {
  return files.transaction("readonly", (store) => request(store.get(detailsKey(place, id)) as IDBRequest<KeptDetails | undefined>));
}

// The details and the bytes as one write left them: a plain file can be written
// again sealed at any time.
export function keptWhole(place: string, id: string) {
  return files.transaction("readonly", (store) => Promise.all([
    request(store.get(detailsKey(place, id)) as IDBRequest<KeptDetails | undefined>),
    request(store.get(bytesKey(place, id)) as IDBRequest<Uint8Array | Blob | undefined>)
  ]));
}

const allKeys = async () => (typeof indexedDB === "undefined" ? [] : (await files.transaction("readonly", (store) => request(store.getAllKeys()))).map(String));

// The ids of the files kept for `place`.
export async function keptIds(place: string) {
  const prefix = `${place}|`;
  return (await allKeys()).filter((key) => key.startsWith(prefix) && !isBytes(key)).map((key) => key.slice(prefix.length));
}

// How many files are kept in each place that `matches`.
export async function keptCounts(matches: (server: string, account: string, user: string, id: string) => boolean) {
  const counts = new Map<string, number>();
  for (const key of await allKeys()) {
    const [server, account, user, id] = key.split("|");
    if (!isBytes(key) && matches(server, account, user, id)) counts.set(account, (counts.get(account) ?? 0) + 1);
  }
  return counts;
}

export async function dropFiles(matches: (server: string, account: string, user: string, id: string) => boolean) {
  if (typeof indexedDB === "undefined") return;
  await files.transaction("readwrite", async (store, tx) => {
    const done = committed(tx);
    done.catch(() => {});
    for (const key of (await request(store.getAllKeys())).map(String)) {
      const [server, account, user, id] = key.split("|");
      if (matches(server, account, user, id)) store.delete(key);
    }
    await done;
  });
}

export const uploadLock = (id: string) => `aquamarine:upload:${id}`;

// Takes the file for this window until the returned function is called, or
// answers null while another window has it.
export function claimFile(id: string): Promise<(() => void) | null> {
  const locks = webLocks();
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    locks.request(uploadLock(id), { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(null);
        return Promise.resolve();
      }
      return new Promise<void>((release) => resolve(release));
    }).catch(() => resolve(() => {}));
  });
}
