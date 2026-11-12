// Prints tests/sealed_records.json: records sealed the way the web client
// does (clients/app/src/sealing.ts through account_keys.ts webBackend.seal).
//   node --experimental-strip-types crates/aquamarine-core/tests/make_sealed_records.ts
// @ts-expect-error Node's type stripping needs the extension; tsc refuses it.
import * as cc from "../../../clients/app/src/collection_crypto.ts";

const account = "a1";
const pagesKey = cc.randomBytes(32);
const eventsKey = cc.randomBytes(32);

async function seal(key: Uint8Array, collection: string, id: string, version: number, data: Record<string, string>) {
  const ciphertext = await cc.encrypt(key, JSON.stringify(data), cc.recordAad(account, "aquamarine", collection, id, version));
  return { id, ciphertext, key_version: version };
}

console.log(JSON.stringify({
  account_id: account,
  pages_key: cc.encode(pagesKey),
  calendar_events_key: cc.encode(eventsKey),
  page: await seal(pagesKey, "pages", "p1", 3, { title: "Café <notes> \"q\"", body: "# Hi\n\n[[Other]] 🦋" }),
  untitled_page: await seal(pagesKey, "pages", "p2", 3, { body: "sealed before titles were" }),
  event: await seal(eventsKey, "calendar_events", "e1", 1, { title: "Lunch", location: "Main St", meeting_url: "", record_refs: "people/abc,recipes/r1" })
}, null, 2));
