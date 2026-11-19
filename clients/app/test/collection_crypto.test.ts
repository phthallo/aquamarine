import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import * as cc from "../src/collection_crypto";

// The server encrypts with OpenSSL (app/models/collection_crypto.rb); the
// "ruby" vector was made there. test/models/collection_crypto_test.rb reads
// the "javascript" one.
const VECTOR = JSON.parse(readFileSync(resolve(fileURLToPath(import.meta.url), "../../../../crates/aquamarine-core/tests/fixtures/collection_crypto_vectors.json"), "utf8")).ruby;

describe("collection crypto", () => {
  it("opens a token, its grant and a record made by the server", async () => {
    const secret = cc.decode(VECTOR.secret);
    expect(await cc.digest(secret)).toBe(VECTOR.secret_digest);

    const pkcs8 = await cc.decryptBytes(await cc.tokenKey(secret, VECTOR.public_key), VECTOR.encrypted_private_key, cc.tokenAad(VECTOR.public_key));
    const key = await cc.unwrap(cc.deriveWith(await cc.importPrivateKey(pkcs8)), VECTOR.public_key, VECTOR.grant);
    expect(cc.encode(key)).toBe(VECTOR.key);
    expect(await cc.decrypt(key, VECTOR.record, VECTOR.record_aad)).toBe(VECTOR.plaintext);

    await expect(cc.decrypt(key, VECTOR.record, VECTOR.record_aad.replace("|r1|", "|r2|"))).rejects.toThrow(/could not decrypt/);
  });
});
