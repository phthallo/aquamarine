// Collection keys on this device. The server stores only keys wrapped to a
// holder's public key; this device's key pair stays here, and the keys it
// unwraps live in memory only.
import type { Api } from "./api";
import type { Device } from "./types";
import * as cc from "./collection_crypto";

export interface StoredRecord {
  id: string;
  extension_id: string;
  collection: string;
  created_at: string;
  updated_at: string;
  data?: Record<string, unknown>;
  ciphertext?: string;
  key_version?: number;
}

interface Install { extension_id: string; encrypted_collections: Record<string, number> }
interface Holder extends Device { public_key: string | null }
interface KeyIndex { public_key: string | null; keys: cc.Grant[]; holders: Holder[] }

// The store: its API client, its storage and the open workspace.
export interface KeyOwner { api: Api; accountId: string | null; read(key: string): string | null; write(key: string, value: unknown): void }

const DEVICE_KEY = "collection_device_key";
const PAGE = 500;

export class CollectionKeys {
  private owner: KeyOwner;
  private keys = new Map<string, Uint8Array>();
  private installs: Map<string, Install> | null = null;
  private loading: Promise<void> | null = null;
  private loadedFor: string | null = null;
  private devicePair: Promise<cc.KeyPair> | null = null;
  // Set when the server has another public key for this session than the
  // one stored here, so the keys wrapped to it cannot be opened.
  lostDeviceKey = false;

  constructor(owner: KeyOwner) {
    this.owner = owner;
  }

  private get api() { return this.owner.api; }
  private get storage() { return this.owner; }
  private accountId() { return this.owner.accountId; }

  private id(extensionId: string, collection: string, version: number) { return `${extensionId}|${collection}|${version}`; }

  // Loads the encrypted collections and this device's keys once per
  // workspace; `reload` after another device may have changed them. The
  // device key pair is made and registered only once something needs it.
  ready(reload = false, needDevice = false) {
    const account = this.accountId();
    if (reload || needDevice || !this.loading || this.loadedFor !== account) {
      this.loadedFor = account;
      const loading: Promise<void> = this.load(needDevice).then((state) => {
        // A later call started another load; its result wins.
        if (this.loading !== loading) return this.loading ?? undefined;
        this.installs = state.installs;
        this.keys = state.keys;
        this.lostDeviceKey = state.lostDeviceKey;
      }, (e) => {
        if (this.loading !== loading) return this.loading ?? undefined;
        this.loading = null;
        throw e;
      });
      this.loading = loading;
    }
    return this.loading;
  }

  private async load(needDevice: boolean) {
    const list = await this.api.get<Install[]>("/extensions");
    const installs = new Map(list.map((i) => [i.extension_id, i]));
    const keys = new Map<string, Uint8Array>();
    if (!needDevice && !list.some((i) => Object.keys(i.encrypted_collections || {}).length) && this.storage.read(DEVICE_KEY) == null) {
      return { installs, keys, lostDeviceKey: false };
    }
    const device = await this.deviceKey();
    let index = await this.api.get<KeyIndex>("/collection_keys");
    if (!index.public_key) {
      await this.api.put("/collection_keys/device", { public_key: device.publicKey });
      index = await this.api.get<KeyIndex>("/collection_keys");
    }
    const lostDeviceKey = index.public_key !== device.publicKey;
    if (lostDeviceKey) return { installs, keys, lostDeviceKey };
    // A grant this device cannot open is skipped.
    const opened = await Promise.allSettled(index.keys.map((grant) => cc.unwrap(device.privateKey, device.publicKey, grant)));
    opened.forEach((result, i) => {
      const grant = index.keys[i];
      if (result.status === "fulfilled") keys.set(this.id(grant.extension_id, grant.collection, grant.key_version), result.value);
    });
    return { installs, keys, lostDeviceKey };
  }

  // The device's P-256 key pair. WebCrypto cannot store a CryptoKey in
  // localStorage, so the private key is kept there as PKCS8. Shared so two
  // loads at once cannot each make a pair and register the losing one.
  private deviceKey(): Promise<cc.KeyPair> {
    this.devicePair ??= this.readOrMakeDeviceKey().finally(() => { this.devicePair = null; });
    return this.devicePair;
  }

  private async readOrMakeDeviceKey(): Promise<cc.KeyPair> {
    const stored = this.storage.read(DEVICE_KEY);
    if (stored) {
      const { publicKey, privateKey } = JSON.parse(stored);
      return { publicKey, privateKey: await cc.importPrivateKey(cc.decode(privateKey)) };
    }
    const pair = await cc.generateKeyPair(true);
    const pkcs8 = await cc.exportPrivateKey(pair.privateKey);
    this.storage.write(DEVICE_KEY, JSON.stringify({ publicKey: pair.publicKey, privateKey: cc.encode(pkcs8) }));
    return { publicKey: pair.publicKey, privateKey: await cc.importPrivateKey(pkcs8) };
  }

  version(extensionId: string, collection: string): number | null {
    return this.installs?.get(extensionId)?.encrypted_collections?.[collection] ?? null;
  }

  encrypted(extensionId: string, collection: string) { return this.version(extensionId, collection) != null; }

  holds(extensionId: string, collection: string, version = this.version(extensionId, collection)) {
    return version != null && this.keys.has(this.id(extensionId, collection, version));
  }

  private key(extensionId: string, collection: string, version: number) {
    const key = this.keys.get(this.id(extensionId, collection, version));
    if (!key) throw new Error(`this device has no key for ${extensionId}'s ${collection}; open it on a device that does and send the keys here`);
    return key;
  }

  private aad(extensionId: string, collection: string, id: string, version: number) {
    const account = this.accountId();
    if (!account) throw new Error("no workspace is open");
    return cc.recordAad(account, extensionId, collection, id, version);
  }

  // A record as the server sent it, with `data` in place of `ciphertext`.
  async open(row: StoredRecord): Promise<StoredRecord> {
    if (row.ciphertext == null) return row;
    const { ciphertext, key_version, ...rest } = row;
    const version = key_version!;
    const json = await cc.decrypt(this.key(row.extension_id, row.collection, version), ciphertext, this.aad(row.extension_id, row.collection, row.id, version));
    return { ...rest, data: JSON.parse(json) };
  }

  // The body that creates or replaces record `id` in an encrypted collection.
  async seal(extensionId: string, collection: string, id: string, data: Record<string, unknown>) {
    const version = this.version(extensionId, collection);
    if (version == null) throw new Error(`${extensionId}'s ${collection} are not end-to-end encrypted`);
    const ciphertext = await cc.encrypt(this.key(extensionId, collection, version), JSON.stringify(data), this.aad(extensionId, collection, id, version));
    return { id, ciphertext, key_version: version };
  }

  // Every record of a collection as `api` sees it, newest first.
  async readAll(api: Api, extensionId: string, collection: string): Promise<StoredRecord[]> {
    const rows: StoredRecord[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await api.get<StoredRecord[]>(`/extensions/${extensionId}/records/${collection}`, { limit: String(PAGE), offset: String(offset) });
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }

  private async index() { return this.api.get<KeyIndex>("/collection_keys"); }

  // Turns on end-to-end encryption for a collection, or moves it to a new
  // key, signing out `revoke`. Every remaining holder of the current key
  // gets the new one; the server refuses the change if a record changed
  // while it ran.
  async moveToNewKey(extensionId: string, collection: string, revoke: string[] = []) {
    await this.ready(true, true);
    if (this.lostDeviceKey) throw new Error("this session's registered key is not on this device; sign in again to use encryption here");
    const current = this.version(extensionId, collection);
    if (current != null && !this.holds(extensionId, collection, current)) throw new Error("this device has no key for the collection, so it cannot re-encrypt it");
    const index = await this.index();
    const version = (current ?? 0) + 1;
    const key = cc.randomBytes(cc.KEY_BYTES);
    const rows = await Promise.all((await this.readAll(this.api, extensionId, collection)).map((r) => this.open(r)));
    const records = await Promise.all(rows.map(async (r) => ({
      id: r.id, updated_at: r.updated_at,
      ciphertext: await cc.encrypt(key, JSON.stringify(r.data || {}), this.aad(extensionId, collection, r.id, version))
    })));
    const keeping = index.holders.filter((h) => h.public_key && !revoke.includes(h.id) &&
      (h.current || (current != null && (h.collection_keys || []).some((k) => k.extension_id === extensionId && k.collection === collection && k.key_version === current))));
    const grants = await Promise.all(keeping.map(async (h) => ({ ...(await cc.wrap(key, h.public_key!, extensionId, collection, version)), session_id: h.id })));
    await this.api.put(`/extensions/${extensionId}/encryption/${collection}`, { key_version: version, records, grants, revoke_session_ids: revoke });
    key.fill(0);
    await this.ready(true);
  }

  // Wraps every key this device holds for a device that lacks them.
  async sendKeys(holder: Holder) {
    if (!holder.public_key) throw new Error("that device has not opened the app since keys were turned on");
    await this.ready(true);
    const has = new Set((holder.collection_keys || []).map((k) => this.id(k.extension_id, k.collection, k.key_version)));
    const grants = [];
    for (const [extensionId, install] of this.installs || []) {
      for (const [collection, version] of Object.entries(install.encrypted_collections || {})) {
        if (has.has(this.id(extensionId, collection, version)) || !this.holds(extensionId, collection, version)) continue;
        grants.push({ ...(await cc.wrap(this.key(extensionId, collection, version), holder.public_key, extensionId, collection, version)), session_id: holder.id });
      }
    }
    if (grants.length) await this.api.post("/collection_keys", { grants });
    return grants.length;
  }

  // Makes a token that carries the keys of `collections` and answers it as
  // aqm_<id>.<secret>. The secret never leaves this device except in the
  // token itself.
  async createKeyToken(name: string, collections: [string, string][], scopes: string[], expiresAt: Date) {
    await this.ready(true);
    const parts = await cc.keyTokenParts();
    const grants = await Promise.all(collections.map(([extensionId, collection]) => {
      const version = this.version(extensionId, collection);
      if (version == null) throw new Error(`${extensionId}'s ${collection} are not end-to-end encrypted`);
      return cc.wrap(this.key(extensionId, collection, version), parts.public_key, extensionId, collection, version);
    }));
    const device = await this.api.post<Device>("/settings/devices", {
      name, scopes, key_token: {
        secret_digest: parts.secret_digest, public_key: parts.public_key, encrypted_private_key: parts.encrypted_private_key,
        expires_at: expiresAt.toISOString(), grants
      }
    });
    return { device, token: cc.keyToken(device.id, parts.secret) };
  }

  encryptedCollections(): [string, string][] {
    return [...(this.installs?.values() || [])].flatMap((i) => Object.keys(i.encrypted_collections || {}).map((c) => [i.extension_id, c] as [string, string]));
  }
}

// Record search for a collection the server cannot read, matching
// ExtensionRecord.search: `query` matches any text case-insensitively,
// `filter` keeps records whose data contains it.
export function search(rows: StoredRecord[], { query, filter, limit, offset }: { query?: string; filter?: unknown; limit?: number; offset?: number }) {
  const needle = query?.trim().toLowerCase();
  let out = rows;
  if (filter != null) out = out.filter((r) => contains(r.data, filter));
  if (needle) out = out.filter((r) => values(r.data).some((v) => v.toLowerCase().includes(needle)));
  const skip = Math.min(Math.max(Math.trunc(offset || 0), 0), 5000);
  return out.slice(skip, skip + Math.min(Math.max(Math.trunc(limit ?? 500), 1), 500));
}

function values(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(values);
  if (node && typeof node === "object") return Object.values(node).flatMap(values);
  return typeof node === "string" ? [node] : [];
}

export function contains(value: unknown, wanted: unknown): boolean {
  if (Array.isArray(wanted)) return Array.isArray(value) && wanted.every((w) => value.some((v) => contains(v, w)));
  if (wanted && typeof wanted === "object") {
    return !!value && typeof value === "object" && !Array.isArray(value) &&
      Object.entries(wanted).every(([k, v]) => Object.hasOwn(value, k) && contains((value as Record<string, unknown>)[k], v));
  }
  return value === wanted;
}

const KEYCHAINS = new WeakMap<object, CollectionKeys>();
export function keysFor(owner: KeyOwner) {
  let keys = KEYCHAINS.get(owner);
  if (!keys) {
    keys = new CollectionKeys(owner);
    KEYCHAINS.set(owner, keys);
  }
  return keys;
}
