// The person's account key (the server calls it the identity key) and the
// collection keys wrapped to it, behind one interface with two backends.
// The desktop app keeps every private key in Rust (src-tauri/src/keys) and
// asks in native dialogs. The web app holds only the decrypting half,
// checks the same signatures with WebCrypto, and trusts only grants its
// own key signed; it cannot approve devices or change who holds keys.
import * as cc from "./collection_crypto";
import type { DeviceKey } from "./device_key";

export interface IdentityKey {
  id: string;
  identity_id: string;
  version: number;
  encryption_public_key: string;
  signing_public_key: string;
  recovery_public_key: string;
  self_signature: string;
  rotation_signature: string | null;
  recovery_check: string | null;
  retired_at: string | null;
}

export interface IdentityGrant {
  session_id?: string;
  ephemeral_public_key: string;
  wrapped_key: string;
  wrapped_signing_key?: string | null;
  certificate?: string | null;
}

export interface KeyDevice {
  id: string;
  name: string | null;
  kind: string;
  user_agent: string | null;
  public_key: string;
  current: boolean;
  approved: boolean;
  signing: boolean;
  certificate: string | null;
}

export interface Member {
  identity_id: string;
  name: string | null;
  email_address: string | null;
  keys: IdentityKey[];
  signatures: { signer_id: string; subject_id: string; signature: string }[];
}

export interface SignedGrant extends cc.Grant {
  id?: string;
  identity_key_id?: string | null;
  account_id?: string;
  signer_id?: string | null;
  signature?: string | null;
}

export interface IdentityIndex {
  identity_id: string;
  keys: IdentityKey[];
  grant: IdentityGrant | null;
  recovery_grant: IdentityGrant | null;
  devices: KeyDevice[];
  members: Member[];
  collection_keys: SignedGrant[];
}

export interface Held { account_id: string; extension_id: string; collection: string; key_version: number }

export type KeyState = "no_device_key" | "none" | "unapproved" | "confirm" | "reset" | "approved";

export interface KeyStatus {
  state: KeyState;
  full: boolean;
  device_public_key: string | null;
  pairing_code: string | null;
  held: Held[];
  skipped: number;
  members: { identity_id: string; identity_key_id: string | null; verified: boolean }[];
  countersign: { id: string; signature: string }[];
  no_keychain?: boolean;
}

export interface Sealed { id: string; extension_id: string; collection: string; key_version: number; ciphertext: string }

export interface RekeyArgs {
  accountId: string;
  extensionId: string;
  collection: string;
  currentVersion: number | null;
  records: { id: string; updated_at: string; data?: unknown; ciphertext?: string | undefined; key_version?: number | undefined }[];
  people: string[];
  // `id` is null for another member's token, which the server names by its public key.
  tokens: TokenHolder[];
}

// `certificate` is null for a token from before certificates.
export interface TokenHolder { id: string | null; public_key: string; certificate: string | null; signer_id: string | null }

export interface RekeyBody {
  key_version: number; records: { id: string; updated_at: string; ciphertext: string }[]; grants: SignedGrant[];
  uncertified_tokens: string[];
}
export interface CreateBody { key: IdentityKey; grant: IdentityGrant; recovery_grant: IdentityGrant }
export interface RotateBody {
  key: IdentityKey; grants: IdentityGrant[]; recovery_grant: IdentityGrant; collection_keys: SignedGrant[];
  signatures: { subject_id: string; signature: string }[]; revoke_session_ids: string[];
}
export interface KeyTokenBody { secret: string; secret_digest: string; public_key: string; encrypted_private_key: string; certificate: string; signer_id: string; grants: cc.Grant[] }

// What keys_workflow_key is asked for; see `Request` in
// src-tauri/src/keys/workflow_key.rs.
export interface WorkflowKeyRequest {
  // The server's origin: the app pins the holder key per server.
  server: string;
  account_id: string; workflow_id: string; workflow_name: string;
  collections: [string, string, number][];
  days: number; provider_host: string; holder_public_key: string;
  web_search: boolean; search_host: string | null; saves: boolean; shared: boolean;
  search_after_read: boolean; save_after_read: boolean;
}
// The grant for PUT /workflows/:id/key, or `key` on PATCH /workflows/:id,
// with the values the native dialog stated.
export interface WorkflowKeyGrant {
  collections: { extension_id: string; collection: string; key_version: number; ephemeral_public_key: string; wrapped_key: string }[];
  expires_at: string; provider_host: string; web_search: boolean; saves: boolean;
  search_after_read: boolean; save_after_read: boolean;
  // Present only when web search is allowed.
  search_host?: string;
}

export interface KeyBackend {
  desktop: boolean;
  load(accountId: string, identity: IdentityIndex, collections: { keys: SignedGrant[] }): Promise<KeyStatus>;
  open(accountId: string, records: Sealed[]): Promise<(string | null)[]>;
  seal(accountId: string, extensionId: string, collection: string, id: string, version: number, json: string): Promise<string>;
  trustApproval(): Promise<void>;
  // `replace`: the server still has a current key that this device gives up.
  create(replace: boolean): Promise<CreateBody>;
  commit(key: IdentityKey): Promise<void>;
  approve(deviceId: string, full: boolean): Promise<IdentityGrant>;
  // `newRecoveryCode`: the new version gets a new recovery code, shown once natively.
  rotate(revoke: string[], newRecoveryCode: boolean): Promise<RotateBody>;
  verifyMember(identityId: string): Promise<{ subject_id: string; signature: string }>;
  safetyNumber(identityId: string): Promise<string>;
  // Asks for the recovery code in a window of its own.
  recover(): Promise<IdentityGrant>;
  rekey(args: RekeyArgs): Promise<RekeyBody>;
  share(accountId: string, identityKeyId: string): Promise<SignedGrant[]>;
  keyToken(accountId: string, collections: [string, string, number][]): Promise<KeyTokenBody>;
  // Asks in a native dialog, then wraps the keys to the server's holder key.
  workflowKey(request: WorkflowKeyRequest): Promise<WorkflowKeyGrant>;
  // The same for several workflows in one dialog; the requests differ only in the workflow and its Changes setting.
  workflowKeys(requests: WorkflowKeyRequest[]): Promise<WorkflowKeyGrant[]>;
  forget(): Promise<void>;
}

// What the Rust side reports; see `Error` in src-tauri/src/keys/store.rs.
// "declined" means the person cancelled a native dialog.
export class KeyError extends Error {
  constructor(readonly kind: string, message: string) { super(message); }
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { kind = "other", message = String(e) } = (e && typeof e === "object" ? e : {}) as { kind?: string; message?: string };
    throw new KeyError(kind, message);
  }
}

// Opens an edit kept sealed to the device key; see sealHeld in collection_crypto.ts.
export function openHeldOnDesktop(accountId: string, collection: string, id: string, held: cc.HeldSeal): Promise<string> {
  return invoke("keys_open_held", { accountId, collection, id, ephemeralPublicKey: held.ephemeral_public_key, ciphertext: held.ciphertext });
}

export function desktopBackend(): KeyBackend {
  return {
    desktop: true,
    load: (accountId, identity, collections) => invoke("keys_load", { accountId, identity, collections }),
    open: (accountId, records) => invoke("keys_open", { accountId, records }),
    seal: (accountId, extensionId, collection, id, keyVersion, json) => invoke("keys_seal", { accountId, extensionId, collection, id, keyVersion, json }),
    trustApproval: () => invoke("keys_trust_approval"),
    create: (replace) => invoke("keys_create", { replace }),
    commit: (key) => invoke("keys_commit", { key }),
    approve: (deviceId, full) => invoke("keys_approve", { deviceId, full }),
    rotate: (revoke, newRecoveryCode) => invoke("keys_rotate", { revoke, newRecoveryCode }),
    verifyMember: (identityId) => invoke("keys_verify_member", { identityId }),
    safetyNumber: (identityId) => invoke("keys_safety_number", { identityId }),
    recover: () => invoke("keys_recover"),
    rekey: (a) => invoke("keys_rekey", {
      accountId: a.accountId, extensionId: a.extensionId, collection: a.collection, currentVersion: a.currentVersion,
      records: a.records, people: a.people, tokens: a.tokens
    }),
    share: (accountId, identityKeyId) => invoke("keys_share", { accountId, identityKeyId }),
    keyToken: (accountId, collections) => invoke("keys_key_token", { accountId, collections }),
    workflowKey: (request) => invoke("keys_workflow_key", { request }),
    workflowKeys: (requests) => invoke("keys_workflow_keys", { requests }),
    forget: () => invoke("keys_forget")
  };
}

// The strings an account key signs; must match src-tauri/src/keys/messages.rs.
export const messages = {
  identityKey: (k: IdentityKey) =>
    ["identity-key", k.identity_id, k.version, k.encryption_public_key, k.signing_public_key, k.recovery_public_key].join("|"),
  rotation: (k: IdentityKey) => `rotate|${messages.identityKey(k)}`,
  device: (identityId: string, version: number, sessionId: string, publicKey: string, signing: boolean) =>
    ["device", identityId, version, sessionId, publicKey, signing ? "full" : "decrypt"].join("|"),
  collectionGrant: (accountId: string, g: cc.Grant, publicKey: string) =>
    ["collection-key", accountId, g.extension_id, g.collection, g.key_version, publicKey, g.ephemeral_public_key, g.wrapped_key].join("|"),
  identityGrantAad: (publicKey: string, identityId: string, version: number, part: string) => ["identity", publicKey, identityId, version, part].join("|")
};

// See `pairing_code` in src-tauri/src/keys/trust.rs for the length and the
// eight groups. Keys are base64, so the length in characters is the length
// in bytes.
export const pairingCode = (signingPublicKey: string, devicePublicKey: string) =>
  cc.digits(["pair", String(signingPublicKey.length), signingPublicKey, devicePublicKey], 8);

const selfSigned = (k: IdentityKey) => cc.verify(k.signing_public_key, k.self_signature, messages.identityKey(k));

// The keys from `start` forward along rotation signatures; see `chain` in
// src-tauri/src/keys/trust.rs.
export async function chain(keys: IdentityKey[], start: { version: number; signing_public_key: string; identity_id: string }): Promise<IdentityKey[]> {
  const sorted = keys.filter((k) => k.identity_id === start.identity_id).sort((a, b) => a.version - b.version);
  const first = sorted.find((k) => k.version === start.version && k.signing_public_key === start.signing_public_key);
  if (!first || !(await selfSigned(first))) return [];
  const out = [first];
  for (const next of sorted.filter((k) => k.version > start.version)) {
    const previous = out[out.length - 1];
    if (!next.rotation_signature || next.version !== previous.version + 1 || !(await selfSigned(next))) break;
    if (!(await cc.verify(previous.signing_public_key, next.rotation_signature, messages.rotation(next)))) break;
    out.push(next);
  }
  return out;
}

interface Pin { identity_id: string; version: number; signing_public_key: string }

const DESKTOP_ONLY = "Only the desktop app can do this: it holds the whole account key.";

// The browser's backend: reads and writes records with keys it was given.
export function webBackend(storage: { read(key: string): string | null; write(key: string, value: unknown): void }, device: () => Promise<DeviceKey>): KeyBackend {
  let keys = new Map<string, Uint8Array>();
  // Opened from unsigned grants wrapped to this browser, from before account
  // keys. The server may have chosen them, so nothing new is sealed with them.
  let legacy = new Set<string>();
  let awaiting: IdentityKey | null = null;
  const slot = (accountId: string, extensionId: string, collection: string, version: number) => `${accountId}|${extensionId}|${collection}|${version}`;
  const pinName = (identityId: string) => `identity_pin:${identityId}`;
  const readPin = (identityId: string): Pin | null => {
    try { return JSON.parse(storage.read(pinName(identityId)) || "null"); } catch { return null; }
  };
  const writePin = (k: IdentityKey) => storage.write(pinName(k.identity_id), JSON.stringify({ identity_id: k.identity_id, version: k.version, signing_public_key: k.signing_public_key }));
  const key = (accountId: string, extensionId: string, collection: string, version: number) => {
    const found = keys.get(slot(accountId, extensionId, collection, version));
    if (!found) throw new Error(`this device has no key for ${extensionId}'s ${collection}`);
    return found;
  };
  const refuse = async (): Promise<never> => { throw new KeyError("other", DESKTOP_ONLY); };

  return {
    desktop: false,
    async load(accountId, identity, collections) {
      const dev = await device();
      const status: KeyStatus = { state: "none", full: false, device_public_key: dev.publicKey, pairing_code: null, held: [], skipped: 0, members: [], countersign: [] };
      awaiting = null;
      // Filled apart and swapped in at the end, so reads during a load and a
      // load that fails keep the keys from before.
      const next = new Map<string, Uint8Array>();
      const nextLegacy = new Set<string>();
      const current = identity.keys.find((k) => !k.retired_at);
      let encryption: cc.Derive | null = null;
      if (current) {
        const pin = readPin(identity.identity_id);
        const own = pin && pin.identity_id === identity.identity_id ? await chain(identity.keys, pin) : [];
        const session = identity.devices.find((d) => d.current)?.id ?? "";
        const grant = identity.grant;
        const certified = !!grant && await cc.verify(current.signing_public_key, grant.certificate, messages.device(current.identity_id, current.version, session, dev.publicKey, !!grant.wrapped_signing_key));
        if (!certified) {
          status.state = "unapproved";
        } else if (own[own.length - 1]?.id !== current.id) {
          awaiting = current;
          status.state = pin ? "reset" : "confirm";
        } else {
          const pkcs8 = await cc.unwrapValue(dev.derive!, dev.publicKey, grant!.ephemeral_public_key, grant!.wrapped_key,
            messages.identityGrantAad(dev.publicKey, current.identity_id, current.version, "encryption"));
          try {
            if (await cc.publicKeyOf(await cc.importPrivateKey(pkcs8, true)) !== current.encryption_public_key) throw new KeyError("untrusted", "the account key sent to this device does not match its public key");
            encryption = cc.deriveWith(await cc.importPrivateKey(pkcs8));
          } finally {
            pkcs8.fill(0);
          }
          if (pin!.version !== current.version) writePin(current);
          status.state = "approved";
        }
        if (status.state !== "approved") status.pairing_code = await pairingCode(current.signing_public_key, dev.publicKey);
        for (const g of collections.keys) {
          try {
            let opened: Uint8Array | null = null;
            if (encryption && g.identity_key_id === current.id) {
              // Only grants this person's own key signed: a desktop
              // countersigns the ones verified members made.
              const signer = own.find((k) => k.id === g.signer_id);
              if (signer && await cc.verify(signer.signing_public_key, g.signature, messages.collectionGrant(accountId, g, current.encryption_public_key))) {
                opened = await cc.unwrap(encryption, current.encryption_public_key, g);
              }
            }
            if (opened) next.set(slot(accountId, g.extension_id, g.collection, g.key_version), opened);
            else status.skipped++;
          } catch {
            status.skipped++;
          }
        }
      } else if (!readPin(identity.identity_id)) {
        // No account key yet: keys wrapped to this browser itself still open.
        // Once this browser trusted an account key, the server dropping it
        // does not bring back unsigned keys.
        for (const g of collections.keys) {
          try {
            if (g.session_id) {
              const id = slot(accountId, g.extension_id, g.collection, g.key_version);
              next.set(id, await cc.unwrap(dev.derive!, dev.publicKey, g));
              nextLegacy.add(id);
            }
          } catch {
            status.skipped++;
          }
        }
      }
      for (const [id, k] of keys) {
        if (id.startsWith(`${accountId}|`)) k.fill(0);
        else next.set(id, k);
      }
      for (const id of legacy) if (!id.startsWith(`${accountId}|`)) nextLegacy.add(id);
      keys = next;
      legacy = nextLegacy;
      status.held = [...keys.keys()].filter((id) => id.startsWith(`${accountId}|`)).map((id) => {
        const [account_id, extension_id, collection, version] = id.split("|");
        return { account_id, extension_id, collection, key_version: Number(version) };
      });
      status.members = identity.members.map((m) => ({ identity_id: m.identity_id, identity_key_id: m.keys.find((k) => !k.retired_at)?.id ?? null, verified: false }));
      return status;
    },
    async open(accountId, records) {
      return Promise.all(records.map(async (r) => {
        try {
          return await cc.decrypt(key(accountId, r.extension_id, r.collection, r.key_version), r.ciphertext, cc.recordAad(accountId, r.extension_id, r.collection, r.id, r.key_version));
        } catch {
          return null;
        }
      }));
    },
    async seal(accountId, extensionId, collection, id, version, json) {
      if (legacy.has(slot(accountId, extensionId, collection, version))) {
        throw new KeyError("untrusted", `${extensionId}'s ${collection} still uses a key from before account keys; move it to a new key on a desktop first`);
      }
      return cc.encrypt(key(accountId, extensionId, collection, version), json, cc.recordAad(accountId, extensionId, collection, id, version));
    },
    async trustApproval() {
      if (!awaiting) throw new Error("no approval is waiting");
      writePin(awaiting);
    },
    create: refuse,
    commit: refuse,
    approve: refuse,
    rotate: refuse,
    verifyMember: refuse,
    safetyNumber: refuse,
    recover: refuse,
    rekey: refuse,
    share: refuse,
    keyToken: refuse,
    workflowKey: refuse,
    workflowKeys: refuse,
    async forget() {
      for (const k of keys.values()) k.fill(0);
      keys.clear();
      legacy.clear();
      awaiting = null;
    }
  };
}
