// The encryption shared with the server (app/models/collection_crypto.rb);
// both sides must produce and read the same bytes.
//
// Encrypted value: "v1.<iv>.<ciphertext+tag>", base64url without padding,
// AES-256-GCM with a 12-byte IV and a 16-byte tag, bound to associated data
// naming what it is. A collection key reaches a key holder wrapped to the
// holder's P-256 public key: ECDH with a one-time key pair, HKDF-SHA256 over
// the shared secret (salt: the one-time public key's SPKI bytes), then
// AES-GCM. A token's private key is stored encrypted under HKDF-SHA256 of
// the token's secret.

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const KEY_BYTES = 32;
const WRAP_INFO = "aquamarine collection key v1";
const TOKEN_INFO = "aquamarine token private key v1";
const EC = { name: "ECDH", namedCurve: "P-256" } as const;

const subtle = () => globalThis.crypto.subtle;
const text = new TextEncoder();
const bytes = (value: string | Uint8Array): Uint8Array<ArrayBuffer> =>
  typeof value === "string" ? text.encode(value) : new Uint8Array(value);

export function encode(data: Uint8Array): string {
  let s = "";
  for (const b of data) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decode(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("not base64url");
  const s = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

async function aesKey(raw: Uint8Array) {
  return subtle().importKey("raw", bytes(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(key: Uint8Array, plaintext: string | Uint8Array, aad: string): Promise<string> {
  const iv = randomBytes(IV_BYTES);
  const body = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: bytes(aad), tagLength: TAG_BYTES * 8 }, await aesKey(key), bytes(plaintext));
  return [VERSION, encode(iv), encode(new Uint8Array(body))].join(".");
}

export async function decryptBytes(key: Uint8Array, value: string, aad: string): Promise<Uint8Array> {
  const [version, iv, body, extra] = value.split(".");
  if (version !== VERSION || !iv || !body || extra !== undefined) throw new Error("unknown encryption format");
  const ivBytes = decode(iv);
  const bodyBytes = decode(body);
  if (ivBytes.length !== IV_BYTES || bodyBytes.length < TAG_BYTES) throw new Error("malformed ciphertext");
  try {
    return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: ivBytes, additionalData: bytes(aad), tagLength: TAG_BYTES * 8 }, await aesKey(key), bodyBytes));
  } catch {
    throw new Error("could not decrypt");
  }
}

export async function decrypt(key: Uint8Array, value: string, aad: string): Promise<string> {
  return new TextDecoder().decode(await decryptBytes(key, value, aad));
}

export async function hkdf(ikm: Uint8Array, salt: string | Uint8Array, info: string): Promise<Uint8Array> {
  const base = await subtle().importKey("raw", bytes(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: bytes(salt), info: bytes(info) }, base, KEY_BYTES * 8));
}

// A queued edit this device could not seal with its collection key is kept
// sealed to the device's own key instead. Its HKDF info is its own, so the
// desktop command that opens these cannot open a key wrapped to the device.
// Must match `held_aad` and `HELD_INFO` in src-tauri/src/keys.
const HELD_INFO = "aquamarine held edit v1";
export const heldAad = (accountId: string, collection: string, id: string, devicePublicKey: string) =>
  ["held", accountId, collection, id, devicePublicKey].join("|");

export interface HeldSeal { ephemeral_public_key: string; ciphertext: string }

export async function sealHeld(json: string, devicePublicKey: string, aad: string): Promise<HeldSeal> {
  const ephemeral = await generateKeyPair();
  const shared = await deriveWith(ephemeral.privateKey)(devicePublicKey);
  const key = await hkdf(shared, decode(ephemeral.publicKey), `${HELD_INFO}|${devicePublicKey}`);
  return { ephemeral_public_key: ephemeral.publicKey, ciphertext: await encrypt(key, json, aad) };
}

export async function openHeld(derive: Derive, devicePublicKey: string, held: HeldSeal, aad: string): Promise<string> {
  const key = await hkdf(await derive(held.ephemeral_public_key), decode(held.ephemeral_public_key), `${HELD_INFO}|${devicePublicKey}`);
  return decrypt(key, held.ciphertext, aad);
}

export const recordAad = (accountId: string, extensionId: string, collection: string, recordId: string, version: number) =>
  ["record", accountId, extensionId, collection, recordId, version].join("|");

export const grantAad = (publicKey: string, extensionId: string, collection: string, version: number) =>
  ["grant", publicKey, extensionId, collection, version].join("|");

export const tokenAad = (publicKey: string) => `token|${publicKey}`;

export async function digest(secret: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await subtle().digest("SHA-256", bytes(secret)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function tokenKey(secret: Uint8Array, publicKey: string) {
  return hkdf(secret, publicKey, TOKEN_INFO);
}

export interface KeyPair { publicKey: string; privateKey: CryptoKey }

// `extractable` only for a token's key pair, whose private key is stored
// encrypted under the token's secret.
export async function generateKeyPair(extractable = false): Promise<KeyPair> {
  const pair = await subtle().generateKey(EC, extractable, ["deriveBits"]);
  return { publicKey: encode(new Uint8Array(await subtle().exportKey("spki", pair.publicKey))), privateKey: pair.privateKey };
}

export async function exportPrivateKey(key: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await subtle().exportKey("pkcs8", key));
}

export function importPrivateKey(pkcs8: Uint8Array, extractable = false): Promise<CryptoKey> {
  return subtle().importKey("pkcs8", bytes(pkcs8), EC, extractable, ["deriveBits"]);
}

// The SPKI public key (base64url) of an extractable private key.
export async function publicKeyOf(privateKey: CryptoKey): Promise<string> {
  const { kty, crv, x, y } = await subtle().exportKey("jwk", privateKey);
  const jwk: JsonWebKey = {
    ...(kty !== undefined && { kty }), ...(crv !== undefined && { crv }), ...(x !== undefined && { x }), ...(y !== undefined && { y })
  };
  const pub = await subtle().importKey("jwk", jwk, EC, true, []);
  return encode(new Uint8Array(await subtle().exportKey("spki", pub)));
}

function importPublicKey(spki: string) {
  return subtle().importKey("spki", decode(spki), EC, false, []);
}

// The ECDH shared secret with `peer`: the 32-byte x-coordinate. A device key
// held in the OS keychain does this outside the webview instead.
export type Derive = (peer: string) => Promise<Uint8Array>;

export const deriveWith = (privateKey: CryptoKey): Derive => async (peer) =>
  new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: await importPublicKey(peer) }, privateKey, 256));

function wrapKey(shared: Uint8Array, recipient: string, salt: Uint8Array) {
  return hkdf(shared, salt, `${WRAP_INFO}|${recipient}`);
}

export interface Grant {
  session_id?: string;
  extension_id: string;
  collection: string;
  key_version: number;
  ephemeral_public_key: string;
  wrapped_key: string;
}

// Wraps a collection key to a key holder's public key.
export async function wrap(collectionKey: Uint8Array, recipient: string, extensionId: string, collection: string, version: number): Promise<Grant> {
  const ephemeral = await generateKeyPair();
  const kek = await wrapKey(await deriveWith(ephemeral.privateKey)(recipient), recipient, decode(ephemeral.publicKey));
  return {
    extension_id: extensionId, collection, key_version: version, ephemeral_public_key: ephemeral.publicKey,
    wrapped_key: await encrypt(kek, collectionKey, grantAad(recipient, extensionId, collection, version))
  };
}

// Opens any value wrapped to `recipient` under associated data `aad`.
export async function unwrapValue(derive: Derive, recipient: string, ephemeral: string, wrapped: string, aad: string): Promise<Uint8Array> {
  const kek = await wrapKey(await derive(ephemeral), recipient, decode(ephemeral));
  return decryptBytes(kek, wrapped, aad);
}

export async function unwrap(derive: Derive, recipient: string, grant: Grant): Promise<Uint8Array> {
  const key = await unwrapValue(derive, recipient, grant.ephemeral_public_key, grant.wrapped_key, grantAad(recipient, grant.extension_id, grant.collection, grant.key_version));
  if (key.length !== KEY_BYTES) throw new Error("a collection key must be 32 bytes");
  return key;
}

// ECDSA P-256 SHA-256 signatures arrive DER encoded (OpenSSL and the desktop
// app's Rust both write DER); WebCrypto takes r and s as 32 bytes each.
export function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> {
  let i = 0;
  const byte = () => {
    if (i >= der.length) throw new Error("malformed signature");
    return der[i++];
  };
  if (byte() !== 0x30) throw new Error("malformed signature");
  const length = byte();
  if (length & 0x80) i += length & 0x7f;
  const integer = () => {
    if (byte() !== 0x02) throw new Error("malformed signature");
    const n = byte();
    let value = der.slice(i, i + n);
    i += n;
    while (value.length > 32 && value[0] === 0) value = value.slice(1);
    if (value.length > 32 || value.length === 0) throw new Error("malformed signature");
    const out = new Uint8Array(32);
    out.set(value, 32 - value.length);
    return out;
  };
  const raw = new Uint8Array(64);
  raw.set(integer(), 0);
  raw.set(integer(), 32);
  return raw;
}

export async function verify(publicKey: string, signature: string | null | undefined, message: string): Promise<boolean> {
  if (!signature) return false;
  try {
    const key = await subtle().importKey("spki", decode(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await subtle().verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(decode(signature)), bytes(message));
  } catch {
    return false;
  }
}

// Digits from a hash of `parts` for people to compare, in groups of five.
// Matches `digits` in src-tauri/src/keys/crypto.rs.
export async function digits(parts: string[], groups: number): Promise<string> {
  const hash = new Uint8Array(await subtle().digest("SHA-256", bytes(parts.map((p) => `${p}|`).join(""))));
  const view = new DataView(hash.buffer);
  return Array.from({ length: Math.min(groups, 8) }, (_, i) => String(view.getUint32(i * 4) % 100_000).padStart(5, "0")).join(" ");
}

// What the server keeps for a token that carries keys, and the secret only
// the token's holder gets.
export interface KeyTokenParts {
  secret: string;
  secret_digest: string;
  public_key: string;
  encrypted_private_key: string;
}

export async function keyTokenParts(): Promise<KeyTokenParts & { pair: KeyPair }> {
  const secret = randomBytes(32);
  const pair = await generateKeyPair(true);
  const pkcs8 = await exportPrivateKey(pair.privateKey);
  const encrypted = await encrypt(await tokenKey(secret, pair.publicKey), pkcs8, tokenAad(pair.publicKey));
  pkcs8.fill(0);
  return { secret: encode(secret), secret_digest: await digest(secret), public_key: pair.publicKey, encrypted_private_key: encrypted, pair };
}

export const keyToken = (sessionId: string, secret: string) => `aqm_${sessionId}.${secret}`;
