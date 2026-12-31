// Collection keys on this device. The server stores only keys wrapped to
// the person's account key (or, from before account keys, to a device);
// the account key and the keys it opens stay with the backend in
// account_keys.ts: in Rust on the desktop, in WebCrypto in a browser.
import { ApiError, Superseded, type Api } from "./api";
import type { Device } from "./types";
import * as cc from "./collection_crypto";
import { deviceKeys, openFromDevice, sealToDevice, type DeviceKey, type HeldForm } from "./device_key";
import { desktopBackend, webBackend, type IdentityIndex, type IdentityKey, type KeyBackend, type KeyStatus, type SignedGrant, type TokenHolder, type WorkflowKeyRequest } from "./account_keys";
import { inTauri } from "./platform";
import { notice } from "./notify";
import { PAGES, PINNED, retryStored, storeHeld, unstoreWords } from "./note_words";

export interface StoredRecord {
  id: string;
  extension_id: string;
  collection: string;
  created_at: string;
  updated_at: string;
  // Workspace tag names, never sealed.
  tags?: string[];
  data?: Record<string, unknown>;
  // The fields of `data` whose links to a merged record were followed, as stored.
  stored?: Record<string, unknown>;
  ciphertext?: string;
  key_version?: number;
}
type SealedRecord = Pick<StoredRecord, "id" | "extension_id" | "collection" | "ciphertext" | "key_version">;

// A note's named version as a move to a new key reads it: plain text and
// name, or both sealed. `updated_at` is when it was named.
interface NamedVersion {
  id: string; page_id: string; updated_at: string;
  data?: { title: string; body: string }; name?: string;
  ciphertext?: string; name_ciphertext?: string; key_version?: number;
}

interface Install { extension_id: string; encrypted_collections: Record<string, number> }
interface Held { extension_id: string; collection: string; key_version: number }
interface Holder extends Device { public_key: string | null; token_certificate: string | null; token_signer_id: string | null }
interface Person { id: string; identity_id: string; collection_keys: Held[] }
interface MemberToken { public_key: string; certificate: string | null; signer_id: string | null; collection_keys: Held[] }
interface KeyIndex {
  public_key: string | null; keys: SignedGrant[]; holders: Holder[]; people: Person[]; member_tokens?: MemberToken[];
  collections_to_rekey?: ToRekey[];
}
// `reason` "sealed_fields": the collection seals more fields than its
// records were sealed with. Without one, a member left.
interface ToRekey { extension_id: string; collection: string; reason?: string }

// The store: its API client, its storage and the open workspace.
// `deviceCopy`: what this device's saved copy of the open workspace says
// about its encryption, for a workspace with no `encrypted_collections`
// entry yet: "sealed" when it holds sealed text, "plain" when it was
// synced and holds none, null when there is no copy.
// `personId`: the signed-in person, whose cached key answers are used.
// `online`: the server answered the last sync.
export interface KeyOwner {
  api: Api; accountId: string | null; read(key: string): string | null; write(key: string, value: unknown): void;
  deviceCopy?(): "sealed" | "plain" | null; personId?(): string | null; online?(): boolean;
}

// Where versions before the keychain kept the private key, as PKCS8.
const LEGACY_DEVICE_KEY = "collection_device_key";
const PAGE = 500;
// The app's own install: pages and calendar events encrypt under its keys.
export const CORE = "aquamarine";
const NAMED_VERSIONS = `/extensions/${CORE}/encryption/pages/named_versions`;

// A workflow key request as the screens make it; the server, workspace and key versions are filled in here.
export type WorkflowKeyAsk = Omit<WorkflowKeyRequest, "server" | "account_id" | "collections"> & { collections: [string, string][] };

export const LOST_DEVICE_KEY = "This session's key is not on this device. If you keep it in a password manager or keychain app, start or unlock it and reopen Aquamarine; otherwise sign in again to use encryption here.";
const NO_WORKSPACE = "No workspace is open. Open one, then try again.";

interface Loaded { installs: Map<string, Install>; status: KeyStatus | null; identity: IdentityIndex | null; lostDeviceKey: boolean; toRekey: ToRekey[]; cached: boolean }

// The server's answers a key load needs: wrapped keys, grants and public
// keys only. Nothing here opens without this device's key.
interface KeyAnswers { extensions: Install[]; collection_keys: KeyIndex; identity_key: IdentityIndex }
const KEY_ANSWERS = "key_answers";

function allAnswers(owner: Pick<KeyOwner, "read">): Record<string, KeyAnswers> {
  try {
    const all = JSON.parse(owner.read(KEY_ANSWERS) || "{}");
    return all && typeof all === "object" ? all : {};
  } catch {
    return {};
  }
}

function readAnswers(owner: KeyOwner, slot: string): KeyAnswers | null {
  const found = allAnswers(owner)[slot];
  return found && Array.isArray(found.extensions) && found.collection_keys && found.identity_key ? found : null;
}

function writeAnswers(owner: KeyOwner, slot: string, answers: KeyAnswers | null) {
  const all = allAnswers(owner);
  if (answers) all[slot] = answers;
  else if (slot in all) delete all[slot];
  else return;
  try {
    owner.write(KEY_ANSWERS, Object.keys(all).length ? JSON.stringify(all) : null);
  } catch (e) {
    // A full storage: the next start with no network cannot open the keys.
    console.warn("The keys could not be kept for offline use", e);
  }
}

// Deletes the cached key answers whose `server|workspace|person` `drop`
// picks, or all of them with none.
export function forgetKeyAnswers(owner: Pick<KeyOwner, "read" | "write">, drop?: (slot: string) => boolean) {
  if (drop == null) return owner.write(KEY_ANSWERS, null);
  const all = allAnswers(owner);
  const left = Object.fromEntries(Object.entries(all).filter(([slot]) => !drop(slot)));
  if (Object.keys(left).length !== Object.keys(all).length) owner.write(KEY_ANSWERS, Object.keys(left).length ? JSON.stringify(left) : null);
}

export class CollectionKeys {
  private owner: KeyOwner;
  private deviceKeys = deviceKeys();
  private backend: KeyBackend;
  private held = new Set<string>();
  private installs: Map<string, Install> | null = null;
  // Null while this device has no record of the workspace's encryption.
  private pins: Record<string, number> | null = null;
  // The workspace `installs`, `pins`, `held` and `status` describe. They
  // are dropped the moment another one opens, before its load ends.
  private stateFor: string | null | undefined = undefined;
  private loading: Promise<void> | null = null;
  private loadedFor: string | null = null;
  private devicePair: Promise<DeviceKey | null> | null = null;
  private rekeying = false;
  // What the backend made of the account key; null until something needs it.
  status: KeyStatus | null = null;
  identity: IdentityIndex | null = null;
  // Set when the server has another public key for this session than the
  // one stored here, so what is wrapped to it cannot be opened.
  lostDeviceKey = false;
  // The keys were opened from the server's last answers, cached on this
  // device, because the server could not be reached.
  fromCache = false;
  // The last load that ended had the server's answer. Unlike `fromCache` it
  // stays false while cached answers are checked again.
  private answered = false;

  constructor(owner: KeyOwner) {
    this.owner = owner;
    this.backend = inTauri() ? desktopBackend() : webBackend(owner, async () => (await this.deviceKey(null))!);
  }

  private get api() { return this.owner.api; }
  get desktop() { return this.backend.desktop; }

  private accountId() {
    const account = this.owner.accountId;
    if (!account) throw new Error(NO_WORKSPACE);
    return account;
  }

  private id(extensionId: string, collection: string, version: number) { return `${extensionId}|${collection}|${version}`; }

  // Loads the encrypted collections and this device's keys once per
  // workspace; `reload` after another device may have changed them. The
  // device key pair is made and registered only once something needs it.
  ready(reload = false, needDevice = false) {
    this.current();
    const account = this.owner.accountId;
    // Keys opened from the cached answers are loaded again from the server
    // once it answers, so a revoked grant closes them.
    const recheck = this.fromCache && this.owner.online?.() === true;
    if (reload || needDevice || recheck || !this.loading || this.loadedFor !== account) {
      if (recheck) this.fromCache = false;
      this.loadedFor = account;
      const loading: Promise<void> = this.load(needDevice, account).then((state) => {
        // A later call started another load; its result wins.
        if (this.loading !== loading) return this.loading ?? undefined;
        // Another workspace opened meanwhile: this one's keys are not its.
        if (this.owner.accountId !== account) {
          this.loading = null;
          return;
        }
        this.stateFor = account;
        this.fromCache = state.cached;
        this.answered = !state.cached;
        this.installs = state.installs;
        this.pins = this.pin(account, state.installs);
        this.status = state.status;
        this.identity = state.identity;
        this.lostDeviceKey = state.lostDeviceKey;
        this.held = new Set((state.status?.held || []).map((k) => this.id(k.extension_id, k.collection, k.key_version)));
        if (state.toRekey.length) void this.rekeyAfterLeave(state.toRekey);
      }, (e) => {
        if (this.loading !== loading) return this.loading ?? undefined;
        this.loading = null;
        throw e;
      });
      this.loading = loading;
    }
    return this.loading;
  }

  // Drops what was loaded for another workspace the moment the open one
  // changes, and takes the open one's pinned collections from this device,
  // so they count as encrypted before its load ends or when it fails.
  private current() {
    const account = this.owner.accountId;
    if (account === this.stateFor) return;
    this.stateFor = account;
    this.installs = null;
    this.held = new Set();
    this.status = null;
    this.identity = null;
    this.lostDeviceKey = false;
    this.pins = this.storedPins(account);
  }

  // With no entry, the device copy decides: one holding sealed text counts
  // both core collections as encrypted (as version 0 until a load finds the
  // real one, and kept by that load), a synced plain one as plain.
  private storedPins(account: string | null): Record<string, number> | null {
    if (!account) return null;
    const pins = this.recordedPins(account);
    if (pins) return pins;
    const copy = this.owner.deviceCopy?.() ?? null;
    if (copy === "plain") return {};
    if (copy !== "sealed") return null;
    unstoreWords(account);
    return { [`${CORE}|pages`]: 0, [`${CORE}|calendar_events`]: 0 };
  }

  private recordedPins(account: string): Record<string, number> | null {
    try {
      const pins = JSON.parse(this.owner.read(PINNED) || "{}")?.[account];
      return pins && typeof pins === "object" ? { ...pins } : null;
    } catch {
      return null;
    }
  }

  // Uses the workspace and API it started with, even if they change while
  // it runs; ready() then discards the result.
  private async load(needDevice: boolean, account: string | null): Promise<Loaded> {
    const api = this.api;
    // This tab opened `account` while the last workspace's Api is still in
    // use: what it answers must not be recorded as `account`'s.
    if (api.account !== account) throw new Superseded();
    const slot = this.answersSlot(account);
    let list: Install[];
    try {
      list = await api.get<Install[]>("/extensions");
    } catch (e) {
      // Only with no answer at all: a refusal or an error, like any other
      // answer, is the server's word and is not replaced by an older one.
      const cached = e instanceof ApiError && e.status === 0 && slot ? readAnswers(this.owner, slot) : null;
      if (!cached) throw e;
      const loaded = await this.loadCached(account!, cached);
      // Wrapped to a device key this device no longer holds: the load waits
      // for the server, as with nothing kept.
      if (!loaded) throw e;
      return loaded;
    }
    const installs = new Map(list.map((i) => [i.extension_id, i]));
    const none = { installs, status: null, identity: null, lostDeviceKey: false, toRekey: [], cached: false };
    const encrypts = list.some((i) => Object.keys(i.encrypted_collections || {}).length) || Object.keys(this.pin(account, installs)).length > 0;
    if (!needDevice && !encrypts && !(await this.hasDeviceKey())) {
      if (slot) writeAnswers(this.owner, slot, null);
      return none;
    }
    if (!account) throw new Error(NO_WORKSPACE);
    let index = await api.get<KeyIndex>("/collection_keys");
    const device = await this.deviceKey(index.public_key);
    if (!device) {
      await this.backend.forget();
      return { ...none, lostDeviceKey: true };
    }
    if (!index.public_key) {
      await api.put("/collection_keys/device", { public_key: device.publicKey });
      index = await api.get<KeyIndex>("/collection_keys");
    }
    if (index.public_key !== device.publicKey) {
      // Keys opened before stay closed too.
      await this.backend.forget();
      if (slot) writeAnswers(this.owner, slot, null);
      return { ...none, lostDeviceKey: true };
    }
    const identity = await api.get<IdentityIndex>("/identity_key");
    const status = await this.backend.load(account, identity, index);
    if (slot) writeAnswers(this.owner, slot, { extensions: list, collection_keys: index, identity_key: identity });
    // Best effort: the next load tries again.
    if (status.countersign.length) await api.post("/collection_keys/countersign", { signatures: status.countersign }).catch(() => {});
    return { installs, status, identity, lostDeviceKey: false, toRekey: index.collections_to_rekey ?? [], cached: false };
  }

  // The last answers the server gave, opened as a live answer is: the same
  // device key check, trust chain and pins. Nothing is written back to the
  // server and no re-key starts from them.
  private async loadCached(account: string, cached: KeyAnswers): Promise<Loaded | null> {
    const index = cached.collection_keys;
    const device = index.public_key ? await this.deviceKey(index.public_key) : null;
    if (!device || index.public_key !== device.publicKey) return null;
    const status = await this.backend.load(account, cached.identity_key, index);
    const installs = new Map(cached.extensions.map((i) => [i.extension_id, i]));
    return { installs, status, identity: cached.identity_key, lostDeviceKey: false, toRekey: [], cached: true };
  }

  // Where this server, workspace and person's answers are cached, or null
  // when the person is not known yet.
  private answersSlot(account: string | null) {
    const person = this.owner.personId?.();
    return account && person ? `${this.api.server}|${account}|${person}` : null;
  }

  // After a member leaves, or once a collection seals more fields, the first
  // desktop that holds the whole account key moves the collection to a new
  // key. Best effort: another desktop may get there first, and a failure is
  // retried on the next load.
  private async rekeyAfterLeave(entries: ToRekey[]) {
    if (this.rekeying || !this.backend.desktop || !this.status?.full) return;
    this.rekeying = true;
    const moved: string[] = [];
    const done = new Set<string>();
    try {
      for (const { extension_id: extensionId, collection } of entries) {
        const id = `${extensionId}/${collection}`;
        if (done.has(id) || !this.holds(extensionId, collection)) continue;
        done.add(id);
        try {
          await this.moveToNewKey(extensionId, collection);
          if (entries.some((e) => e.extension_id === extensionId && e.collection === collection && !e.reason)) moved.push(collection);
        } catch { /* retried on the next load */ }
      }
    } finally {
      this.rekeying = false;
    }
    if (moved.length) notice({ text: `A member left the workspace, so ${moved.join(", ")} moved to a new key they do not have.` });
  }

  // With nothing encrypted, a keychain that cannot be read only means there
  // is no key to load.
  private async hasDeviceKey() {
    if (this.owner.read(LEGACY_DEVICE_KEY) != null) return true;
    try { return (await this.deviceKeys.keys()).length > 0; } catch { return false; }
  }

  // The device's key, made on first use. `serverKey` is the public key the
  // server has for this session: of the keys the device holds, that one is
  // used. Shared so two loads at once cannot each make a key and register
  // the losing one.
  private deviceKey(serverKey: string | null): Promise<DeviceKey | null> {
    this.devicePair ??= this.readOrMakeDeviceKey(serverKey).finally(() => { this.devicePair = null; });
    return this.devicePair;
  }

  // Null when the server has a key for this session and the device holds
  // none: a key store that cannot be reached right now reads as empty, and
  // a new key would sit beside the real one.
  private async readOrMakeDeviceKey(serverKey: string | null): Promise<DeviceKey | null> {
    const legacy = this.owner.read(LEGACY_DEVICE_KEY);
    if (legacy) return this.migrate(legacy);
    const held = await this.deviceKeys.keys();
    if (!held.length && serverKey) return null;
    return held.find((k) => k.publicKey === serverKey) ?? held[0] ?? this.deviceKeys.create();
  }

  // Moves a key that versions before the keychain kept in localStorage.
  private async migrate(legacy: string): Promise<DeviceKey> {
    const { publicKey, privateKey } = JSON.parse(legacy);
    const pkcs8 = cc.decode(privateKey);
    try {
      const { key, durable } = await this.deviceKeys.import(pkcs8);
      if (key.publicKey !== publicKey) throw new Error("the stored device key does not match its public key");
      if (durable) this.owner.write(LEGACY_DEVICE_KEY, null);
      return key;
    } finally {
      pkcs8.fill(0);
    }
  }

  // Whether the encrypted collections are known yet; until then version()
  // is null for every collection.
  get loaded() {
    this.current();
    return this.installs != null;
  }

  // The server said which keys this device has, so one that isn't held is
  // missing and not still loading.
  get confirmed() { return this.loaded && this.answered; }

  // Neither loaded nor seen before on this device: which collections are
  // encrypted is not known.
  get stateUnknown() {
    this.current();
    // A load that wrote the entry and then failed, or another tab in the same workspace, may have recorded it since.
    if (this.installs == null && this.pins == null) this.pins = this.storedPins(this.stateFor ?? null);
    return this.installs == null && this.pins == null;
  }

  // Encryption cannot be turned off, so a collection this device once saw
  // encrypted stays encrypted here even when the server stops saying so:
  // otherwise a compromised server could have the app send plain text.
  // Kept per workspace as { "extension|collection": newest key version }.
  private pin(account: string | null, installs: Map<string, Install>): Record<string, number> {
    if (!account) return {};
    let all: Record<string, Record<string, number>> = {};
    try { all = JSON.parse(this.owner.read(PINNED) || "{}") || {}; } catch { /* starts over */ }
    // With no entry yet, what the device copy showed sealed stays sealed.
    const pins = { ...(all[account] ?? (account === this.stateFor ? this.pins : null) ?? {}) };
    // Never dropped: uninstalling keeps the records, encrypted, on the server.
    let changed = false;
    for (const install of installs.values()) {
      for (const [collection, version] of Object.entries(install.encrypted_collections || {})) {
        const key = `${install.extension_id}|${collection}`;
        if (!(pins[key] >= version)) { pins[key] = version; changed = true; }
      }
    }
    // Written even with nothing encrypted: the workspace's state is then known here.
    if (changed || !all[account]) {
      try {
        this.owner.write(PINNED, JSON.stringify({ ...all, [account]: pins }));
      } catch (e) {
        // A full storage: kept for this session, written again by the next load.
        console.warn("The encrypted collections could not be saved", e);
      }
    }
    if (account === this.stateFor) this.pins = { ...pins };
    if (PAGES in pins) unstoreWords(account);
    else storeHeld(account);
    retryStored();
    return pins;
  }

  version(extensionId: string, collection: string): number | null {
    this.current();
    return versionIn(this.installs, this.pins, extensionId, collection);
  }

  // Whether the workspace has the extension, as of the last load.
  registered(extensionId: string) { return !!this.installs?.has(extensionId); }

  encrypted(extensionId: string, collection: string) { return this.version(extensionId, collection) != null; }

  // Takes the encrypted collections another window recorded since this one's
  // load. True when one is new here, whose key a load has yet to bring.
  takeRecorded() {
    this.current();
    const recorded = this.pins && this.recordedPins(this.owner.accountId ?? "");
    if (!recorded || Object.keys(recorded).every((k) => k in this.pins!)) return false;
    this.pins = { ...recorded, ...this.pins };
    return true;
  }

  // Whether this device, in any window, recorded the workspace's notes or
  // events as encrypted.
  recordedSealed(account: string | null) {
    const pins = this.recordedPins(account ?? "") ?? {};
    return PAGES in pins || `${CORE}|calendar_events` in pins;
  }

  // Whether notes may be kept in plain text right now. Reads storage, where
  // another window may have recorded the encryption since this one's load.
  get notesPlain() {
    return !this.stateUnknown && !this.encrypted(CORE, "pages") && !(PAGES in (this.storedPins(this.owner.accountId) ?? {}));
  }

  // The same for any workspace: one that isn't open is known by its entry alone.
  notesPlainIn(account: string) {
    if (account === (this.owner.accountId ?? "")) return this.notesPlain;
    const pins = this.recordedPins(account);
    return !!pins && !(PAGES in pins);
  }

  holds(extensionId: string, collection: string, version = this.version(extensionId, collection)) {
    this.current();
    return version != null && this.held.has(this.id(extensionId, collection, version));
  }

  sealHeld(account: string, collection: string, id: string, json: string) { return sealToDevice(this.deviceKeys, account, collection, id, json); }
  openHeld(account: string, collection: string, id: string, form: HeldForm) { return openFromDevice(this.deviceKeys, account, collection, id, form); }

  private missing(extensionId: string, collection: string) {
    return new Error(`This device has no key for ${extensionId}'s ${collection}. Approve this device from one that has the key, or ask a member who holds it to share it.`);
  }

  private openSealed(sealed: SealedRecord[]) {
    return this.backend.open(this.accountId(), sealed.map((r) => ({ id: r.id, extension_id: r.extension_id, collection: r.collection, key_version: r.key_version!, ciphertext: r.ciphertext! })));
  }

  // Whether this device can't open a sealed record it keeps, as the record is
  // damaged or the server has no key for this device. Throws while the server
  // can't be asked.
  async cantOpenKept(row: SealedRecord): Promise<boolean> {
    try {
      return (await this.openKept(row)) == null;
    } catch (e) {
      await this.ready(true);
      if (!this.confirmed || this.holds(row.extension_id, row.collection, row.key_version)) throw e;
      return true;
    }
  }

  // The data of a sealed record kept on this device, or null when it is
  // damaged: this device has its key and still can't open it. Throws while
  // the key isn't here, as before the keys load or the device is approved.
  async openKept(row: SealedRecord): Promise<Record<string, unknown> | null> {
    const { extension_id: extensionId, collection, key_version: version } = row;
    const held = () => this.holds(extensionId, collection, version);
    await this.ready();
    if (!held() && version! > (this.version(extensionId, collection) ?? 0)) await this.ready(true);
    if (!held()) throw this.missing(extensionId, collection);
    const [json] = await this.openSealed([row]);
    if (json != null) return JSON.parse(json);
    // The key can be gone since it loaded: the desktop app's windows share one
    // key store, which any of them empties. Something sealed now and opened in
    // the same call shows that the key was there and the row is at fault.
    const probe = await this.backend.seal(this.accountId(), extensionId, collection, row.id, version!, "{}");
    const [again, proof] = await this.openSealed([row, { ...row, ciphertext: probe }]);
    if (again != null) return JSON.parse(again);
    if (proof == null) throw this.missing(extensionId, collection);
    return null;
  }

  // Records as the server sent them, with `data` in place of `ciphertext`.
  async openAll(rows: StoredRecord[]): Promise<StoredRecord[]> {
    const sealed = rows.filter((r) => r.ciphertext != null);
    // Another device moved a collection to a newer key since the last load.
    if (sealed.some((r) => !this.holds(r.extension_id, r.collection, r.key_version) && r.key_version! > (this.version(r.extension_id, r.collection) ?? 0))) {
      await this.ready(true);
    }
    const plain = sealed.length ? await this.openSealed(sealed) : [];
    const opened = new Map(sealed.map((r, i) => [r, plain[i]]));
    return rows.map((row) => {
      if (row.ciphertext == null) return row;
      const json = opened.get(row);
      if (json == null) throw this.missing(row.extension_id, row.collection);
      const { ciphertext: _c, key_version: _v, ...rest } = row;
      return { ...rest, data: JSON.parse(json) };
    });
  }

  async open(row: StoredRecord): Promise<StoredRecord> {
    return (await this.openAll([row]))[0];
  }

  // The body that creates or replaces record `id` in an encrypted collection.
  async seal(extensionId: string, collection: string, id: string, data: Record<string, unknown>) {
    return this.sealer().seal(extensionId, collection, id, data);
  }

  // Seals with the open workspace's keys as they are now, also after the
  // device moves to another workspace. Fails once the keys are forgotten.
  sealer(): Sealer {
    this.current();
    const account = this.accountId();
    const { installs, pins, held, backend } = this;
    const version = (extensionId: string, collection: string) => versionIn(installs, pins, extensionId, collection);
    return {
      version,
      encrypted: (extensionId, collection) => version(extensionId, collection) != null,
      seal: async (extensionId, collection, id, data) => {
        const v = version(extensionId, collection);
        if (v == null) throw new Error(`${extensionId}'s ${collection} are not end-to-end encrypted`);
        if (!held.has(this.id(extensionId, collection, v))) throw this.missing(extensionId, collection);
        const ciphertext = await backend.seal(account, extensionId, collection, id, v, JSON.stringify(data));
        return { id, ciphertext, key_version: v };
      }
    };
  }

  // Every record of a collection as `api` sees it, newest first. Those that
  // were merged into another one are left out unless `merged`.
  async readAll(api: Api, extensionId: string, collection: string, merged = false): Promise<StoredRecord[]> {
    const path = extensionId === CORE ? `/extensions/${CORE}/encryption/${collection}/records` : `/extensions/${extensionId}/records/${collection}`;
    return (await this.readPages<StoredRecord>(api, path, merged ? { merged: "1" } : {})).map((r) => ({ ...r, extension_id: extensionId, collection }));
  }

  private async readPages<T>(api: Api, path: string, query: Record<string, string> = {}): Promise<T[]> {
    const rows: T[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await api.get<T[]>(path, { ...query, limit: String(PAGE), offset: String(offset) });
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }

  // What moving the workspace's notes to a new key does to the earlier
  // versions of them and of files, as sentences for the question that asks
  // for it.
  async versionsMoved(): Promise<string> {
    const count = await this.api.get<{ named: number; unnamed: number; files: number }>(NAMED_VERSIONS, { counts: "1" }).catch(() => null);
    if (!count) return "Unnamed versions of notes are deleted. Named versions are kept. Earlier versions of files are deleted. ";
    const versions = (n: number, kind: string, of: string, end: string) => (n ? `${n} ${kind} ${n === 1 ? "version" : "versions"}${of} ${n === 1 ? "is" : "are"} ${end}. ` : "");
    return versions(count.unnamed, "unnamed", " of notes", "deleted")
      + versions(count.named, "named", count.unnamed ? "" : " of notes", "kept")
      + versions(count.files, "earlier", " of files", "deleted");
  }

  // The same for a new account key, which moves every collection this
  // device holds.
  async versionsReplaced() {
    return this.encrypted(CORE, "pages") && this.holds(CORE, "pages") ? this.versionsMoved() : "";
  }

  private async index() { return this.api.get<KeyIndex>("/collection_keys"); }

  private async ensureApproved() {
    await this.ready(true, true);
    if (this.lostDeviceKey) throw new Error(LOST_DEVICE_KEY);
    if (this.status?.state !== "approved") throw new Error("Set up or approve your account key in Settings > Encryption, then try again.");
  }

  // Turns on end-to-end encryption for a collection, or moves it to a new
  // key, signing out the key tokens in `revoke`. Turning it on gives every
  // member's account key the key; a re-key keeps everyone who held the old
  // one. The server refuses the change if a record changed while it ran.
  // `first`: the members to give the first key of a new own collection
  // (extensions/own_sealed.ts), which is empty and has version 0.
  async moveToNewKey(extensionId: string, collection: string, revoke: string[] = [], first?: string[]) {
    await this.ensureApproved();
    const current = first ? null : this.version(extensionId, collection);
    if (current != null && !this.holds(extensionId, collection, current)) throw new Error("this device has no key for the collection, so it cannot re-encrypt it");
    const index = await this.index();
    const holds = (keys: Held[] = []) => current != null && keys.some((k) => k.extension_id === extensionId && k.collection === collection && k.key_version === current);
    const people = first ?? (current == null ? index.people.map((p) => p.id) : index.people.filter((p) => holds(p.collection_keys)).map((p) => p.id));
    const tokens: TokenHolder[] = [
      ...index.holders.filter((h) => h.carries_keys && h.public_key && !revoke.includes(h.id) && holds(h.collection_keys))
        .map((h) => ({ id: h.id, public_key: h.public_key!, certificate: h.token_certificate, signer_id: h.token_signer_id })),
      ...(index.member_tokens ?? []).filter((t) => holds(t.collection_keys))
        .map((t) => ({ id: null, public_key: t.public_key, certificate: t.certificate, signer_id: t.signer_id }))
    ];
    const row = (r: StoredRecord) => ({ id: r.id, updated_at: r.updated_at, data: r.stored ? { ...r.data, ...r.stored } : r.data, ciphertext: r.ciphertext, key_version: r.key_version });
    const records = (await this.readAll(this.api, extensionId, collection, true)).map(row);
    // Rows sealed under the collection's key beside its records move with
    // it: suggestion decisions and note answers with the pages, and ink
    // with whatever it is on.
    const pages = extensionId === CORE && collection === "pages";
    const attached = (await this.readPages<StoredRecord>(this.api, `/extensions/${extensionId}/encryption/${collection}/attached`)).map(row);
    // So are the names and file keys of attachments; the bytes stay under
    // each file's own key.
    const files = pages
      ? (await this.api.attachments()).filter((a) => a.sealed).map((a) => ({ id: a.id, updated_at: a.created_at, data: null, ciphertext: a.ciphertext, key_version: a.key_version }))
      : [];
    // And the named versions of notes: the text is sealed for its note's
    // id, the name for the version's.
    const named = pages ? await this.readPages<NamedVersion>(this.api, NAMED_VERSIONS) : [];
    const texts = named.map((v) => ({ id: v.page_id, updated_at: v.updated_at, data: v.data, ciphertext: v.ciphertext, key_version: v.key_version }));
    const names = named.map((v) => ({ id: v.id, updated_at: v.updated_at, data: v.ciphertext == null ? { name: v.name } : undefined, ciphertext: v.name_ciphertext, key_version: v.key_version }));
    const { uncertified_tokens: left, ...body } = await this.backend.rekey({ accountId: this.accountId(), extensionId, collection, currentVersion: current, records: [...records, ...attached, ...files, ...texts, ...names], people, tokens });
    // They come back in the order they went; a note and its versions share an id.
    let at = 0;
    const next = (rows: unknown[]) => body.records.slice(at, (at += rows.length));
    const [newRecords, newAttached, newFiles, newTexts, newNames] = [records, attached, files, texts, names].map(next);
    const sealed = {
      ...body,
      records: newRecords,
      ...(attached.length ? { attached: newAttached } : {}),
      ...(files.length ? { attachments: newFiles.map((r) => ({ id: r.id, ciphertext: r.ciphertext })) } : {}),
      ...(named.length ? { named_versions: newNames.map((r, i) => ({ id: r.id, updated_at: r.updated_at, ciphertext: newTexts[i].ciphertext, name_ciphertext: r.ciphertext })) } : {})
    };
    await this.api.put(`/extensions/${extensionId}/encryption/${collection}`, { ...sealed, revoke_session_ids: revoke });
    await this.ready(true);
    if (left.length) notice({ text: `${left.length === 1 ? "A token" : `${left.length} tokens`} made before token signatures did not get the new key for ${collection}. Make ${left.length === 1 ? "it" : "them"} again in Settings to keep using ${collection} there.` });
  }

  // Makes a token that carries the keys of `collections` and answers it as
  // aqm_<id>.<secret>. The secret never leaves this device except in the
  // token itself.
  async createKeyToken(name: string, collections: [string, string][], scopes: string[], expiresAt: Date) {
    await this.ensureApproved();
    const versions = collections.map(([extensionId, collection]): [string, string, number] => {
      const version = this.version(extensionId, collection);
      if (version == null) throw new Error(`${extensionId}'s ${collection} are not end-to-end encrypted`);
      return [extensionId, collection, version];
    });
    const parts = await this.backend.keyToken(this.accountId(), versions);
    const device = await this.api.post<Device>("/settings/devices", {
      name, scopes, key_token: {
        secret_digest: parts.secret_digest, public_key: parts.public_key, encrypted_private_key: parts.encrypted_private_key,
        expires_at: expiresAt.toISOString(), certificate: parts.certificate, signer_id: parts.signer_id, grants: parts.grants
      }
    });
    return { device, token: cc.keyToken(device.id, parts.secret) };
  }

  // This is the desktop app and it holds the whole account key: the only
  // device that can give the server a key for a workflow.
  get grantsWorkflowKeys() { return this.backend.desktop && this.status?.state === "approved" && !!this.status.full; }

  // Asks in a native dialog, then answers the grant for a workflow, with the
  // collections' current key versions.
  async workflowKey(request: WorkflowKeyAsk) {
    return this.backend.workflowKey(this.workflowKeyRequest(request));
  }

  // As workflowKey for several workflows, asked in one dialog.
  async workflowKeys(requests: WorkflowKeyAsk[]) {
    return this.backend.workflowKeys(requests.map((r) => this.workflowKeyRequest(r)));
  }

  private workflowKeyRequest(request: WorkflowKeyAsk): WorkflowKeyRequest {
    const collections = request.collections.map(([extensionId, collection]): [string, string, number] => {
      const version = this.version(extensionId, collection);
      if (version == null) throw new Error(`${extensionId}'s ${collection} are not end-to-end encrypted`);
      return [extensionId, collection, version];
    });
    return { ...request, server: new URL(this.api.server).origin, account_id: this.accountId(), collections };
  }

  encryptedCollections(): [string, string][] {
    this.current();
    return [...(this.installs?.values() || [])].flatMap((i) => Object.keys(i.encrypted_collections || {}).map((c) => [i.extension_id, c] as [string, string]));
  }

  // The account key ------------------------------------------------------

  // Makes the first account key on this device, or replaces one no device
  // here can open; the Rust side warns in a native dialog that everything
  // wrapped to the old key is lost. The recovery code is shown natively too.
  async setUpAccountKey() {
    await this.ready(true, true);
    const replace = !!this.identity?.keys.some((k) => !k.retired_at);
    const body = await this.backend.create(replace);
    if (replace) await this.api.delete("/identity_key");
    await this.backend.commit(await this.api.post<IdentityKey>("/identity_key", body));
    await this.ready(true);
  }

  // `full` also lets the device approve others and change who holds keys;
  // only a desktop should get it.
  async approveDevice(deviceId: string, full: boolean) {
    const grant = await this.backend.approve(deviceId, full);
    await this.api.post("/identity_key/grants", { grants: [grant] });
    await this.ready(true);
  }

  // Signs the device out and replaces the account key, then moves every
  // encrypted collection this device holds to a new key, so the keys the
  // revoked device kept open nothing written later.
  revokeDevice(deviceId: string, newRecoveryCode = false) {
    return this.replaceAccountKey([deviceId], newRecoveryCode);
  }

  // The same for a recovery code that may have leaked: once the old code's
  // key version is replaced, it opens nothing written later.
  newRecoveryCode() {
    return this.replaceAccountKey([], true);
  }

  private async replaceAccountKey(revoke: string[], newRecoveryCode: boolean) {
    await this.ensureApproved();
    const body = await this.backend.rotate(revoke, newRecoveryCode);
    await this.backend.commit(await this.api.put<IdentityKey>("/identity_key/rotate", body));
    await this.ready(true);
    for (const [extensionId, collection] of this.encryptedCollections()) {
      if (this.holds(extensionId, collection)) await this.moveToNewKey(extensionId, collection);
    }
  }

  async trustApproval() {
    await this.backend.trustApproval();
    await this.ready(true);
  }

  async recover() {
    await this.ready(true, true);
    const grant = await this.backend.recover();
    await this.api.post("/identity_key/grants", { grants: [grant] });
    await this.ready(true);
  }

  safetyNumber(identityId: string) { return this.backend.safetyNumber(identityId); }

  // After the safety numbers match, trusts the member's key and gives it
  // every key this device holds in the workspace.
  async verifyMember(identityId: string) {
    const signature = await this.backend.verifyMember(identityId);
    await this.api.post("/identity_key/signatures", { signatures: [signature] });
    await this.ready(true);
    await this.shareWith(signature.subject_id);
  }

  async shareWith(identityKeyId: string) {
    const grants = await this.backend.share(this.accountId(), identityKeyId);
    if (grants.length) await this.api.post("/collection_keys", { grants });
    return grants.length;
  }

  // Drops every key and what was loaded, on sign-out.
  async forget() {
    this.loading = null;
    this.loadedFor = null;
    this.stateFor = undefined;
    this.pins = null;
    this.held = new Set();
    this.installs = null;
    this.status = null;
    this.identity = null;
    this.lostDeviceKey = false;
    this.fromCache = false;
    await this.backend.forget();
  }
}

// Record search for a collection the server cannot read, matching
// ExtensionRecord.search: `query` matches any text or tag case-insensitively,
// `filter` keeps records whose data contains it, `tag` those with that tag.
export function search(rows: StoredRecord[], { query, filter, tag, limit, offset }: { query?: string | undefined; filter?: unknown; tag?: string | undefined; limit?: number | undefined; offset?: number | undefined }) {
  const needle = query?.trim().toLowerCase();
  const wanted = tag == null ? "" : tagName(tag);
  let out = rows;
  if (wanted) out = out.filter((r) => (r.tags ?? []).includes(wanted));
  if (filter != null) out = out.filter((r) => contains(r.data, filter));
  if (needle) out = out.filter((r) => [...(r.tags ?? []), ...values(r.data)].some((v) => v.toLowerCase().includes(needle)));
  const skip = Math.min(Math.max(Math.trunc(offset || 0), 0), 5000);
  return out.slice(skip, skip + Math.min(Math.max(Math.trunc(limit ?? 500), 1), 500));
}

// Tag's `normalizes :name`.
export function tagName(name: string) {
  return name.trim().toLowerCase().replace(/ /g, "-");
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

export interface Sealer {
  version(extensionId: string, collection: string): number | null;
  encrypted(extensionId: string, collection: string): boolean;
  seal(extensionId: string, collection: string, id: string, data: Record<string, unknown>): Promise<{ id: string; ciphertext: string; key_version: number }>;
}

// The newest key version of a collection, from the server's list or the
// version pinned on this device, whichever is higher.
function versionIn(installs: Map<string, Install> | null, pins: Record<string, number> | null, extensionId: string, collection: string): number | null {
  const server = installs?.get(extensionId)?.encrypted_collections?.[collection] ?? null;
  const pinned = pins?.[`${extensionId}|${collection}`] ?? null;
  return server == null ? pinned : pinned == null ? server : Math.max(server, pinned);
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

// The owner's keys if anything has asked for them yet; none means none are loaded.
export function loadedKeys(owner: object) {
  return KEYCHAINS.get(owner);
}

export function forgetKeys(owner: object) {
  return KEYCHAINS.get(owner)?.forget();
}
