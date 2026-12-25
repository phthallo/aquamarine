// Where this device keeps the P-256 key its account key is wrapped to. No
// store hands out the private key: the desktop app keeps it in the OS
// keychain and opens what is wrapped to it in Rust (src-tauri/src/keys), so
// a keychain key has no `derive` here; a browser keeps a non-extractable
// CryptoKey in IndexedDB.
import * as cc from "./collection_crypto";
import { openHeldOnDesktop } from "./account_keys";
import { inTauri } from "./platform";
import { request } from "./idb";

// `durable`: the key outlives this run of the app; one kept only in memory does not.
export interface DeviceKey { publicKey: string; derive?: cc.Derive; durable?: boolean }

// "memory" keys are gone once the app closes.
type Where = "keychain" | "app" | "memory";

interface KeyStore {
  where: Where;
  keys(): Promise<DeviceKey[]>;
  create(): Promise<DeviceKey>;
  import(pkcs8: Uint8Array): Promise<DeviceKey>;
}

interface Saved { publicKey: string; privateKey: CryptoKey }

// Non-extractable WebCrypto keys over `persist`.
function webCryptoStore(where: Where, persist: { read(): Promise<Saved | undefined>; write(saved: Saved): Promise<void> }): KeyStore {
  const key = (saved: Saved): DeviceKey => ({ publicKey: saved.publicKey, derive: cc.deriveWith(saved.privateKey), durable: where !== "memory" });
  const save = async (saved: Saved) => { await persist.write(saved); return key(saved); };
  return {
    where,
    async keys() {
      const saved = await persist.read();
      return saved ? [key(saved)] : [];
    },
    async create() { return save(await cc.generateKeyPair()); },
    async import(pkcs8) {
      const privateKey = await cc.importPrivateKey(pkcs8);
      const exportable = await cc.importPrivateKey(pkcs8, true);
      return save({ publicKey: await cc.publicKeyOf(exportable), privateKey });
    }
  };
}

function memoryStore(): KeyStore {
  let saved: Saved | undefined;
  return webCryptoStore("memory", { read: async () => saved, write: async (s) => { saved = s; } });
}

const DB = "aquamarine_device_key";
const STORE = "keys";
const NAME = "collection_device_key";

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  const db = await request(open);
  try {
    const tx = db.transaction(STORE, mode);
    const result = await request(fn(tx.objectStore(STORE)));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    return result;
  } finally {
    db.close();
  }
}

// IndexedDB stores the CryptoKey itself, so it never has to be exported.
function indexedDbStore(): KeyStore {
  return webCryptoStore("app", {
    read: () => withStore("readonly", (s) => s.get(NAME) as IDBRequest<Saved | undefined>),
    write: async (saved) => { await withStore("readwrite", (s) => s.put(saved, NAME)); }
  });
}

// What the Rust side reports; see `Error` in src-tauri/src/device_key.rs.
class KeychainError extends Error {
  constructor(readonly kind: string, message: string) { super(message); }
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { kind = "other", message = String(e) } = (e && typeof e === "object" ? e : {}) as { kind?: string; message?: string };
    throw new KeychainError(kind, message);
  }
}

function keychainStore(): KeyStore {
  const key = (publicKey: string): DeviceKey => ({ publicKey, durable: true });
  return {
    where: "keychain",
    async keys() {
      const publicKey = await invoke<string | null>("device_key_public");
      return publicKey ? [key(publicKey)] : [];
    },
    async create() { return key(await invoke<string>("device_key_create")); },
    async import(pkcs8) { return key(await invoke<string>("device_key_import", { pkcs8: cc.encode(pkcs8) })); }
  };
}

const LOCKED = "The system keychain did not give access to this device's key. Unlock it and try again.";

// The stores in order of preference. A store moves aside only when it says
// it cannot work on this system ("unavailable"); a locked keychain is an
// error, so a dismissed prompt never moves the key somewhere weaker.
export class DeviceKeys {
  private stores: KeyStore[];
  // Set once the keychain reported that this system has none.
  keychainUnavailable = false;

  constructor(stores: KeyStore[]) {
    this.stores = stores;
  }

  // Runs `fn` on each usable store in turn, until one answers or `all`
  // asks for every answer. Moves past a store that reported a kind in
  // `pass`, and past a keychain this system lacks.
  private async run<T>(fn: (store: KeyStore) => Promise<T>, all: boolean, pass: string[] = []): Promise<[T, KeyStore][]> {
    const answers: [T, KeyStore][] = [];
    for (const store of this.stores) {
      if (store.where === "keychain" && this.keychainUnavailable) continue;
      try {
        answers.push([await fn(store), store]);
        if (!all) break;
      } catch (e) {
        if (!(e instanceof KeychainError)) throw e;
        if (e.kind === "locked") throw new Error(e.message || LOCKED);
        if (e.kind === "unavailable") this.keychainUnavailable = true;
        else if (!pass.includes(e.kind)) throw e;
      }
    }
    return answers;
  }

  private async first<T>(fn: (store: KeyStore) => Promise<T>, pass?: string[]): Promise<[T, KeyStore]> {
    const [answer] = await this.run(fn, false, pass);
    if (!answer) throw new Error("This device has nowhere to keep its encryption key. Set up the system keychain, or allow site storage in the browser, then try again.");
    return answer;
  }

  // Every key the device holds, keychain first.
  async keys(): Promise<DeviceKey[]> {
    return (await this.run((s) => s.keys(), true)).flatMap(([keys]) => keys);
  }

  async create(): Promise<DeviceKey> {
    return (await this.first((s) => s.create()))[0];
  }

  // A key that the keychain cannot take because it holds another goes to
  // the next store; the server's public key decides which one is used.
  async import(pkcs8: Uint8Array): Promise<{ key: DeviceKey; durable: boolean }> {
    const [key, store] = await this.first((s) => s.import(pkcs8), ["conflict"]);
    return { key, durable: store.where !== "memory" };
  }
}

// The demo, on the same origin as the web app, must never read or add to
// the browser's real device key.
let memoryOnly = false;
export function keepDeviceKeysInMemory() { memoryOnly = true; }

export function deviceKeys(): DeviceKeys {
  const browser = memoryOnly || typeof indexedDB === "undefined" ? memoryStore() : indexedDbStore();
  // The desktop's Rust side falls back to a file itself when the system has
  // no keychain, so the key never moves into the webview.
  return new DeviceKeys(inTauri() ? [keychainStore()] : [browser]);
}

// Text sealed to the device key; `device` is that key's public key.
export interface HeldForm extends cc.HeldSeal { device: string }

// Seals text kept on this device to the device's own key: a queued edit it
// has no collection key to seal, or what stored_text.ts keeps. See heldAad.
// Never makes a device key.
export async function sealToDevice(devices: DeviceKeys, account: string, collection: string, id: string, json: string): Promise<HeldForm> {
  // A key kept only in memory would be gone before the text could be opened.
  const device = (await devices.keys()).find((k) => k.durable);
  if (!device) throw new Error("this device has no lasting key");
  const held = await cc.sealHeld(json, device.publicKey, cc.heldAad(account, collection, id, device.publicKey));
  return { ...held, device: device.publicKey };
}

export async function openFromDevice(devices: DeviceKeys, account: string, collection: string, id: string, form: HeldForm): Promise<string> {
  if (inTauri()) return openHeldOnDesktop(account, collection, id, form);
  const device = (await devices.keys()).find((k) => k.publicKey === form.device);
  if (!device?.derive) throw new Error("this device no longer has the key this edit was kept for");
  return cc.openHeld(device.derive, form.device, form, cc.heldAad(account, collection, id, form.device));
}
