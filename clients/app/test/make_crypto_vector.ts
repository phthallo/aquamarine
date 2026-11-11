// Prints a vector made with WebCrypto for test/models/collection_crypto_test.rb:
//   node --experimental-strip-types test/make_crypto_vector.ts
// @ts-expect-error Node's type stripping needs the extension; tsc refuses it.
import * as cc from "../src/collection_crypto.ts";

const key = cc.randomBytes(32);
const parts = await cc.keyTokenParts();
const aad = cc.recordAad("a1", "recipes", "recipes", "r1", 2);
const plaintext = JSON.stringify({ name: "Banana nut bread" });
const { session_id: _, ...grant } = await cc.wrap(key, parts.public_key, "recipes", "recipes", 2);
console.log(JSON.stringify({
  key: cc.encode(key), plaintext, record_aad: aad, record: await cc.encrypt(key, plaintext, aad),
  secret: parts.secret, secret_digest: parts.secret_digest, public_key: parts.public_key,
  encrypted_private_key: parts.encrypted_private_key, grant
}, null, 2));
