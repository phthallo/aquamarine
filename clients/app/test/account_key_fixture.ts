// Plays the desktop app's part for tests of the web side: makes account
// keys, approves a device and signs collection key grants, the way
// src-tauri/src/keys does.
import { expect, vi } from "vitest";
import * as cc from "../src/collection_crypto";
import { messages, type IdentityIndex, type IdentityKey, type SignedGrant } from "../src/account_keys";
import { CORE, keysFor } from "../src/collection_keys";
import { keepFile } from "../src/upload_queue";
import type { Store } from "../src/store";
import type { fakeServer } from "./fake_server.js";

const subtle = globalThis.crypto.subtle;

// WebCrypto signs r||s; the server and the Rust side write DER.
function der(raw: Uint8Array) {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = b[i] & 0x80 ? [0, ...b.slice(i)] : [...b.slice(i)];
    return [0x02, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

export async function person() {
  const signing = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const encryption = await cc.generateKeyPair(true);
  return {
    encryption,
    signingPublicKey: cc.encode(new Uint8Array(await subtle.exportKey("spki", signing.publicKey))),
    sign: async (message: string) =>
      cc.encode(der(new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signing.privateKey, new TextEncoder().encode(message)))))
  };
}
export type Person = Awaited<ReturnType<typeof person>>;

export async function identityKey(p: Person, version: number, previous?: Person): Promise<IdentityKey> {
  const k: IdentityKey = {
    id: `me-${version}`, identity_id: "me", version, encryption_public_key: p.encryption.publicKey, signing_public_key: p.signingPublicKey,
    recovery_public_key: p.encryption.publicKey, self_signature: "", rotation_signature: null, recovery_check: null, retired_at: null
  };
  k.self_signature = await p.sign(messages.identityKey(k));
  if (previous) k.rotation_signature = await previous.sign(messages.rotation(k));
  return k;
}

async function wrapTo(recipient: string, value: Uint8Array, aad: string) {
  const eph = await cc.generateKeyPair();
  const kek = await cc.hkdf(await cc.deriveWith(eph.privateKey)(recipient), cc.decode(eph.publicKey), `aquamarine collection key v1|${recipient}`);
  return { ephemeral_public_key: eph.publicKey, wrapped_key: await cc.encrypt(kek, value, aad) };
}

// GET /identity_key for session `session`, whose device key is `device`,
// approved to decrypt with `key`.
export async function identityIndex(owner: Person, key: IdentityKey, device: string, session: string, collectionKeys: SignedGrant[] = []): Promise<IdentityIndex> {
  const pkcs8 = await cc.exportPrivateKey(owner.encryption.privateKey);
  const wrapped = await wrapTo(device, pkcs8, messages.identityGrantAad(device, "me", key.version, "encryption"));
  return {
    identity_id: "me", keys: [key], recovery_grant: null, members: [], collection_keys: collectionKeys,
    grant: { ...wrapped, wrapped_signing_key: null, certificate: await owner.sign(messages.device("me", key.version, session, device, false)) },
    devices: [{ id: session, name: null, kind: "browser", user_agent: null, public_key: device, current: true, approved: true, signing: false, certificate: null }]
  };
}

// Collection key `key` wrapped to account key `to`; `signer` null leaves
// it unsigned.
export async function grant(accountId: string, extensionId: string, collection: string, key: Uint8Array, to: IdentityKey, signer: Person | null, signerId: string, version = 1): Promise<SignedGrant> {
  const g = await cc.wrap(key, to.encryption_public_key, extensionId, collection, version);
  return { ...g, identity_key_id: to.id, account_id: accountId, signer_id: signerId, signature: signer ? await signer.sign(messages.collectionGrant(accountId, g, to.encryption_public_key)) : null };
}

// Plays a desktop that set up the account key, approved this browser and
// encrypted an extension's collection, which holds `rows`. The person then
// confirms the approval here. Answers the records' ids.
export async function encryptRecords(server: ReturnType<typeof fakeServer>, store: Store, rows: Record<string, unknown>[], extension = "probe", collection = "notes") {
  const keys = keysFor(store);
  await keys.ready(true, true);
  const me = await person();
  const key = await identityKey(me, 1);
  const collectionKey = cc.randomBytes(32);
  server.state.identity = await identityIndex(me, key, server.state.devicePublicKey!, "d1");
  server.state.grants.push(await grant("a1", extension, collection, collectionKey, key, me, key.id));
  server.state.encrypted[extension] = { [collection]: 1 };
  const ids: string[] = [];
  for (const data of rows) {
    const id = crypto.randomUUID();
    const ciphertext = await cc.encrypt(collectionKey, JSON.stringify(data), cc.recordAad("a1", extension, collection, id, 1));
    server.state.records.push({ id, extension_id: extension, collection, ciphertext, key_version: 1 });
    ids.push(id);
  }
  await keys.ready(true);
  if (keys.status?.state !== "confirm") throw new Error(`the approval is ${keys.status?.state}, not waiting to be confirmed`);
  await keys.trustApproval();
  return ids;
}

// Plays a desktop that encrypted workspace a1's note bodies and approved
// this device. The server then holds the encrypted note "Diary" with
// `body`, and the plain note "Bob".
export async function encryptPages(server: ReturnType<typeof fakeServer>, store: Store, body: string) {
  const keys = keysFor(store);
  await keys.ready(true, true);
  const me = await person();
  const key = await identityKey(me, 1);
  const pagesKey = cc.randomBytes(32);
  server.state.identity = await identityIndex(me, key, server.state.devicePublicKey!, "d1");
  server.state.grants.push(await grant("a1", CORE, "pages", pagesKey, key, me, key.id));
  server.state.encrypted[CORE] = { pages: 1 };
  const id = crypto.randomUUID();
  const ciphertext = await cc.encrypt(pagesKey, JSON.stringify({ title: "Diary", body }), cc.recordAad("a1", CORE, "pages", id, 1));
  server.state.pages = [
    { id, title: null, ciphertext, key_version: 1, tags: ["friends"], links: [], updated_at: "2026-11-01T10:00:00Z" },
    { id: "bob", title: "Bob", body: "", kind: "page", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }
  ];
  await keys.ready(true);
  await keys.trustApproval();
  await store.refresh();
  return { id, pagesKey, me, key };
}

// Encrypts workspace a1 and leaves a file on this device that its key can't
// open, which the store then finds. For a test that ends with useRealTimers.
export async function keepDamaged(server: ReturnType<typeof fakeServer>, store: Store) {
  await encryptPages(server, store, "");
  await keepFile("https://s|a1|u1", "damaged", { added: 0, page: null, size: 4, ciphertext: "AAAA", key_version: 1 }, new Uint8Array(4));
  // Past the wait between two looks at the kept files.
  vi.setSystemTime(Date.now() + 60_000);
  await store.refresh();
  await vi.waitFor(async () => expect((await store.unsendable(true)).files).toEqual(["damaged"]));
}
