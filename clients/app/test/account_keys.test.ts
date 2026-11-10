import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import * as cc from "../src/collection_crypto";
import { messages, webBackend, type IdentityIndex, type IdentityKey, type SignedGrant } from "../src/account_keys";

// Made by the server's OpenSSL (see src-tauri/src/keys/tests.rs).
const RUBY = JSON.parse(readFileSync(resolve(fileURLToPath(import.meta.url), "../../src-tauri/src/keys/ruby_vectors.json"), "utf8"));
const subtle = globalThis.crypto.subtle;
const ACCOUNT = "acct";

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

async function person() {
  const signing = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const encryption = await cc.generateKeyPair(true);
  return {
    encryption,
    signingPublicKey: cc.encode(new Uint8Array(await subtle.exportKey("spki", signing.publicKey))),
    sign: async (message: string) =>
      cc.encode(der(new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signing.privateKey, new TextEncoder().encode(message)))))
  };
}
type Person = Awaited<ReturnType<typeof person>>;

async function identityKey(p: Person, version: number, previous?: Person): Promise<IdentityKey> {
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

async function index(owner: Person, key: IdentityKey, device: string, collectionKeys: SignedGrant[]): Promise<IdentityIndex> {
  const pkcs8 = await cc.exportPrivateKey(owner.encryption.privateKey);
  const wrapped = await wrapTo(device, pkcs8, messages.identityGrantAad(device, "me", key.version, "encryption"));
  return {
    identity_id: "me", keys: [key], recovery_grant: null, members: [], collection_keys: collectionKeys,
    grant: { ...wrapped, wrapped_signing_key: null, certificate: await owner.sign(messages.device("me", key.version, "s1", device, false)) },
    devices: [{ id: "s1", name: null, kind: "browser", user_agent: null, public_key: device, current: true, approved: true, signing: false, certificate: null }]
  };
}

async function grant(collection: string, key: Uint8Array, to: IdentityKey, signer: Person | null, signerId: string): Promise<SignedGrant> {
  const g = await cc.wrap(key, to.encryption_public_key, "notes", collection, 1);
  return { ...g, identity_key_id: to.id, account_id: ACCOUNT, signer_id: signerId, signature: signer ? await signer.sign(messages.collectionGrant(ACCOUNT, g, to.encryption_public_key)) : null };
}

function storage() {
  const map = new Map<string, string>();
  return { read: (k: string) => map.get(k) ?? null, write: (k: string, v: unknown) => { if (v == null) map.delete(k); else map.set(k, String(v)); } };
}

describe("account keys in the web app", () => {
  it("checks signatures the server wrote", async () => {
    expect(await cc.verify(RUBY.signing_public_key, RUBY.signature, RUBY.message)).toBe(true);
    expect(await cc.verify(RUBY.signing_public_key, RUBY.signature, `${RUBY.message}x`)).toBe(false);
  });

  it("shows the same pairing code as the desktop app", async () => {
    expect(await cc.digits(["pair", "a", "b"], 2)).toBe("72045 75211");
  });

  it("opens only collection keys its own account key signed, after the person confirms the approval", async () => {
    const [me, stranger] = [await person(), await person()];
    const pair = await cc.generateKeyPair();
    const device = { publicKey: pair.publicKey, derive: cc.deriveWith(pair.privateKey) };
    const key = await identityKey(me, 1);
    const collectionKey = cc.randomBytes(32);
    const grants = [
      await grant("signed", collectionKey, key, me, key.id),
      await grant("unsigned", collectionKey, key, null, key.id),
      await grant("stranger", collectionKey, key, stranger, "them-1")
    ];
    const backend = webBackend(storage(), async () => device);
    const served = await index(me, key, device.publicKey, grants);

    const first = await backend.load(ACCOUNT, served, { keys: grants });
    expect(first.state).toBe("confirm");
    expect(first.pairing_code).toBe(await cc.digits(["pair", key.signing_public_key, device.publicKey], 2));
    expect(first.held).toEqual([]);

    await backend.trustApproval();
    const second = await backend.load(ACCOUNT, served, { keys: grants });
    expect(second.state).toBe("approved");
    expect(second.held.map((h) => h.collection)).toEqual(["signed"]);
    expect(second.skipped).toBe(2);

    const sealed = await backend.seal(ACCOUNT, "notes", "signed", "r1", 1, '{"a":1}');
    expect(await backend.open(ACCOUNT, [{ id: "r1", extension_id: "notes", collection: "signed", key_version: 1, ciphertext: sealed }])).toEqual(['{"a":1}']);
    expect(await backend.open(ACCOUNT, [{ id: "r2", extension_id: "notes", collection: "signed", key_version: 1, ciphertext: sealed }])).toEqual([null]);
  });

  it("does not trust a key the server swapped in", async () => {
    const [me, server] = [await person(), await person()];
    const pair = await cc.generateKeyPair();
    const device = { publicKey: pair.publicKey, derive: cc.deriveWith(pair.privateKey) };
    const store = storage();
    const backend = webBackend(store, async () => device);
    const mine = await identityKey(me, 1);
    await backend.load(ACCOUNT, await index(me, mine, device.publicKey, []), { keys: [] });
    await backend.trustApproval();

    // A next version whose rotation the old key did not sign.
    const swapped = await identityKey(server, 2, server);
    const served = await index(server, swapped, device.publicKey, []);
    served.keys = [{ ...mine, retired_at: "2026-11-10" }, swapped];
    expect((await backend.load(ACCOUNT, served, { keys: [] })).state).toBe("reset");

    // A rotation the old key signed is followed.
    const rotated = await identityKey(server, 2, me);
    const next = await index(server, rotated, device.publicKey, []);
    next.keys = [{ ...mine, retired_at: "2026-11-10" }, rotated];
    expect((await backend.load(ACCOUNT, next, { keys: [] })).state).toBe("approved");
  });
});
