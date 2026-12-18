// Plays the desktop app for `drive.mjs seal`, as clients/app/test/
// account_key_fixture.ts does for tests, but against the real server: makes
// the account key, encrypts the workspace's notes end to end, and approves
// the browser. Only the desktop app can do these (src-tauri/src/keys); a
// browser is given the key by one. `cc` and `messages` are the client's own
// src/collection_crypto.ts and src/account_keys.ts, loaded through Vite.

const subtle = () => globalThis.crypto.subtle;
const CORE = "aquamarine";

// WebCrypto signs r||s; the server and the Rust side read DER.
function der(raw) {
  const int = (b) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = b[i] & 0x80 ? [0, ...b.slice(i)] : [...b.slice(i)];
    return [0x02, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

// A value wrapped to `recipient`'s public key, as `unwrapValue` opens it.
async function wrapTo(cc, recipient, value, aad) {
  const eph = await cc.generateKeyPair();
  const kek = await cc.hkdf(await cc.deriveWith(eph.privateKey)(recipient), cc.decode(eph.publicKey), `aquamarine collection key v1|${recipient}`);
  return { ephemeral_public_key: eph.publicKey, wrapped_key: await cc.encrypt(kek, value, aad) };
}

// `call(token, method, path, body)` sends one API request and answers its JSON.
export async function desktop({ cc, messages, call, token, sessionId, identityId, accountId }) {
  const signing = await subtle().generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const sign = async (message) => cc.encode(der(new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, signing.privateKey, new TextEncoder().encode(message)))));
  const signingPkcs8 = new Uint8Array(await subtle().exportKey("pkcs8", signing.privateKey));
  const encryption = await cc.generateKeyPair(true);
  const encryptionPkcs8 = await cc.exportPrivateKey(encryption.privateKey);
  const recovery = await cc.generateKeyPair();
  const device = await cc.generateKeyPair();
  await call(token, "PUT", "/collection_keys/device", { public_key: device.publicKey });

  // The account key wrapped to a device and certified by it; `full` adds the signing half.
  const grantTo = async (key, session, publicKey, full) => ({
    session_id: session,
    ...(await wrapTo(cc, publicKey, encryptionPkcs8, messages.identityGrantAad(publicKey, identityId, key.version, "encryption"))),
    ...(full && { wrapped_signing_key: (await wrapTo(cc, publicKey, signingPkcs8, messages.identityGrantAad(publicKey, identityId, key.version, "signing"))).wrapped_key }),
    certificate: await sign(messages.device(identityId, key.version, session, publicKey, full))
  });

  const key = {
    identity_id: identityId, version: 1,
    encryption_public_key: encryption.publicKey,
    signing_public_key: cc.encode(new Uint8Array(await subtle().exportKey("spki", signing.publicKey))),
    recovery_public_key: recovery.publicKey
  };
  const params = {
    encryption_public_key: key.encryption_public_key, signing_public_key: key.signing_public_key, recovery_public_key: key.recovery_public_key,
    self_signature: await sign(messages.identityKey(key)),
    recovery_check: await cc.encrypt(cc.randomBytes(32), "recovery", "recovery"),
    rotation_signature: null
  };
  const recoveryGrant = await wrapTo(cc, recovery.publicKey, encryptionPkcs8, "recovery");
  const made = await call(token, "POST", "/identity_key", {
    key: params,
    grant: await grantTo(key, sessionId, device.publicKey, true),
    recovery_grant: { ...recoveryGrant, wrapped_signing_key: (await wrapTo(cc, recovery.publicKey, signingPkcs8, "recovery")).wrapped_key }
  });
  key.id = made.id;

  return {
    // Every note sealed under a new notes key, wrapped to the account key.
    async encryptNotes() {
      const notesKey = cc.randomBytes(32);
      const base = `/extensions/${CORE}/encryption/pages`;
      const seal = async (rows) => Promise.all(rows.map(async (r) => ({
        id: r.id, updated_at: r.updated_at,
        ciphertext: await cc.encrypt(notesKey, JSON.stringify(r.data ?? {}), cc.recordAad(accountId, CORE, "pages", r.id, 1))
      })));
      const g = await cc.wrap(notesKey, key.encryption_public_key, CORE, "pages", 1);
      const grant = { ...g, account_id: accountId, identity_key_id: key.id, signature: await sign(messages.collectionGrant(accountId, g, key.encryption_public_key)) };
      await call(token, "PUT", base, {
        key_version: 1,
        records: await seal(await call(token, "GET", `${base}/records`)),
        attached: await seal(await call(token, "GET", `${base}/attached`)),
        grants: [grant]
      });
    },
    // Gives the browser session the account key's decrypting half.
    approve: async (session, publicKey) => call(token, "POST", "/identity_key/grants", { grants: [await grantTo(key, session, publicKey, false)] })
  };
}
