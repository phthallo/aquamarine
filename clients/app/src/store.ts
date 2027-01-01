import { wasmLoaded, wasmReady } from "./wasm";
import { inTauri } from "./platform";
import { uploadFetch, type UploadInit } from "./lib/upload_fetch";
import { outboxDb } from "./outbox_db";
import { type Storage, memoryStorage, type StoreOptions, keychain } from "./store/shared";
import { StoreSearch } from "./store/search";

export { CONFLICT_COPY, QUIET_CHANGE, FOCUS_MINUTES, CRASH_NOTICE_ID, eventEnded, eventStarted, isRoutineNotification, needsAttention, notificationRow, blockMinutes, taskBlock, SYSTEM_FOLDER, COPY_FORGOTTEN, type CopyForgotten, type LinkEdges, type StoreOptions, SWITCHED, type ExtensionRecordWrite, type ExtensionRecordSender, ExtensionNotReady, isLocal, NOTE_READ_STALE, RECORD_READ_STALE, sameInstant } from "./store/shared";

// One store for the whole app: connection, the signed-in user, the
// workspace's records, and the change-feed sync that keeps them current.
//
// Records are fetched whole on sign-in and then patched from
// GET /changes?since=cursor. The last snapshot is kept in storage so the app
// opens with data before the first sync, and offline.
//
// Writes apply to the local records at once and queue in an outbox that
// flushes in order; a write the server could not be reached for waits for
// the next sync. The server's record wins once it answers.
export class Store extends StoreSearch {
  constructor(storage: Storage, { fetch: fetchFn, deviceName = "Desktop app", session = memoryStorage(), account, outbox }: StoreOptions = {}) {
    super();
    this.storage = storage;
    this._session = session;
    this._outboxDb = outbox ?? outboxDb(storage);
    // Extensions' requests go through it too, so every write is counted.
    this.fetchFn = ((input, init) => {
      if (init?.method && init.method !== "GET") this.writesSent++;
      if (!fetchFn && (init as UploadInit | undefined)?.progress) return uploadFetch(String(input), init!);
      return (fetchFn ?? globalThis.fetch)(input, init);
    }) as typeof globalThis.fetch;
    this.deviceName = deviceName;
    this._token = storage.getItem("token");
    this._account = account ?? session.getItem("account") ?? storage.getItem("account");
    if (account) this.remember("account", account);
    this._tab = this.tabStorage.getItem("tab") ?? this.newTab();
    // Repeating events waiting to be sent, and daily notes a search names
    // by date, show once the WebAssembly has loaded.
    if (!wasmLoaded()) void wasmReady.then(() => this.changed());
  }

  static load(storage: Storage, options?: StoreOptions) {
    const store = new Store(storage, options);
    store.begin();
    return store;
  }

  // As load, with the desktop app's session token read from the system
  // keychain first.
  static async open(storage: Storage, options?: StoreOptions) {
    const store = new Store(storage, { session: typeof sessionStorage === "undefined" ? undefined : sessionStorage, ...options });
    // Two copies of the app are separate processes, whose Web Locks don't
    // see each other's.
    if (options?.ownOutbox || (inTauri() && (await keychain<boolean>("first_instance").catch(() => true)) === false)) {
      store._tabKept = false;
      store._secondCopy = true;
      store._tab = store.newTab();
    }
    if (inTauri()) await store.takeKeychainToken();
    store.begin();
    if (typeof window !== "undefined") window.addEventListener("storage", (e) => store.tokenChanged(e));
    return store;
  }
}
