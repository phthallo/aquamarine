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
// What waits in the write boxes (kept_drafts.ts).
export const drafts = database("aquamarine_drafts", "drafts");

let asked = false;
// Asks the browser, once each time the app runs, not to clear what is kept here
// when it needs room. It may refuse, and some browsers can't be asked.
export function keepStored() {
  if (asked) return;
  asked = true;
  void navigator.storage?.persist?.().catch(() => {});
}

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

// The files kept in the places that `matches`.
export async function keptWhere(matches: (server: string, account: string, user: string, id: string) => boolean) {
  const kept: { account: string; id: string }[] = [];
  for (const key of await allKeys()) {
    const [server, account, user, id] = key.split("|");
    if (!isBytes(key) && matches(server, account, user, id)) kept.push({ account, id });
  }
  return kept;
}

export async function dropFiles(matches: (server: string, account: string, user: string, id: string) => boolean) {
  if (typeof indexedDB === "undefined") return;
  await Promise.all([files, drafts].map((db) => db.transaction("readwrite", async (store, tx) => {
    const done = committed(tx);
    done.catch(() => {});
    for (const key of (await request(store.getAllKeys())).map(String)) {
      const [server, account, user, id] = key.split("|");
      if (matches(server, account, user, id)) store.delete(key);
    }
    await done;
  })));
}

// The drafts kept in the places that `matches`: the ids of their files, the
// keys of those with words, and the workspace of each of both.
export async function keptDrafts(matches: (server: string, account: string, user: string, id: string) => boolean) {
  const kept = { files: [] as string[], words: [] as string[], accounts: [] as string[] };
  if (typeof indexedDB !== "undefined") await drafts.transaction("readonly", async (store) => {
    for (const key of (await request(store.getAllKeys())).map(String)) {
      const [server, account, user, box, id] = key.split("|");
      if (!matches(server, account, user, id)) continue;
      const isFile = box === "bytes";
      if (!isFile && !(await request(store.get(key))).words) continue;
      kept[isFile ? "files" : "words"].push(isFile ? id : key);
      kept.accounts.push(account);
    }
  });
  return kept;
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
