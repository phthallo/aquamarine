import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import * as cc from "../src/collection_crypto";
import { messages, pairingCode, webBackend, type IdentityKey } from "../src/account_keys";
import { person, identityKey, identityIndex, grant as signedGrant, type Person } from "./account_key_fixture";

// Made by the server's OpenSSL (see src-tauri/src/keys/tests.rs).
const RUBY = JSON.parse(readFileSync(resolve(fileURLToPath(import.meta.url), "../../src-tauri/src/keys/ruby_vectors.json"), "utf8"));
const ACCOUNT = "acct";

const index = (owner: Person, key: IdentityKey, device: string, collectionKeys = [] as Awaited<ReturnType<typeof signedGrant>>[]) =>
  identityIndex(owner, key, device, "s1", collectionKeys);
const grant = (collection: string, key: Uint8Array, to: IdentityKey, signer: Person | null, signerId: string) =>
  signedGrant(ACCOUNT, "notes", collection, key, to, signer, signerId);

function storage() {
  const map = new Map<string, string>();
  return { read: (k: string) => map.get(k) ?? null, write: (k: string, v: unknown) => { if (v == null) map.delete(k); else map.set(k, String(v)); } };
}

describe("account keys in the web app", () => {
  it("signs the same device message as the server and checks its signatures", async () => {
    expect(messages.device("id-1", 3, "s-1", RUBY.holder_public_key, true)).toBe(RUBY.message);
    expect(await cc.verify(RUBY.signing_public_key, RUBY.signature, RUBY.message)).toBe(true);
    expect(await cc.verify(RUBY.signing_public_key, RUBY.signature, `${RUBY.message}x`)).toBe(false);
  });

  it("shows the same pairing code as the desktop app", async () => {
    expect(await cc.digits(["pair", "a", "b"], 2)).toBe("72045 75211");
    expect(await pairingCode("a", "b")).toBe("18465 09117 58296 50813 08143 14387 96654 56635");
    expect(await pairingCode("a|x", "b")).not.toBe(await pairingCode("a", "x|b"));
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
    expect(first.pairing_code).toBe(await pairingCode(key.signing_public_key, device.publicKey));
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

  it("takes no unsigned key wrapped to this browser once it trusted an account key", async () => {
    const me = await person();
    const pair = await cc.generateKeyPair();
    const device = { publicKey: pair.publicKey, derive: cc.deriveWith(pair.privateKey) };
    const backend = webBackend(storage(), async () => device);
    const key = await identityKey(me, 1);
    await backend.load(ACCOUNT, await index(me, key, device.publicKey), { keys: [] });
    await backend.trustApproval();

    // The server drops the account key and wraps a key it chose to this browser.
    const planted = { ...(await cc.wrap(cc.randomBytes(32), device.publicKey, "notes", "planted", 1)), session_id: "s1" };
    const dropped = { ...(await index(me, key, device.publicKey)), keys: [], grant: null };
    expect((await backend.load(ACCOUNT, dropped, { keys: [planted] })).held).toEqual([]);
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

    // A rotation the old key signed is followed, also when it sets a new
    // recovery code.
    const rotated = { ...(await identityKey(server, 2, me)), recovery_check: "check" };
    expect(rotated.recovery_public_key).not.toBe(mine.recovery_public_key);
    const next = await index(server, rotated, device.publicKey, []);
    next.keys = [{ ...mine, retired_at: "2026-11-10" }, rotated];
    expect((await backend.load(ACCOUNT, next, { keys: [] })).state).toBe("approved");
  });
});
