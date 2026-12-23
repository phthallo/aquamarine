// Writes latest.json, which the desktop and Android apps read to find an
// update, into the folder of release files:
//   node script/update-manifest.mjs <tag> <dist> <notes.md> <tauri.conf.json>
// The format of `platforms` is Tauri's updater's. It rejects the whole file if
// one entry has no signature, so the APK has a key of its own.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RELEASES = "https://github.com/phthallo/aquamarine/releases/download";

const [tag, dist, notesFile, configFile] = process.argv.slice(2);
if (!configFile) fail("usage: update-manifest.mjs <tag> <dist> <notes.md> <tauri.conf.json>");

const config = JSON.parse(readFileSync(configFile, "utf8"));
const named = tag.replace(/^v/, "");
const bundles = {
  "linux-x86_64-appimage": `Aquamarine_${named}_x86_64.AppImage`,
  "linux-x86_64-deb": `aquamarine_${named}_amd64.deb`,
  "linux-x86_64-rpm": `aquamarine-${named}.x86_64.rpm`,
};
const apk = `Aquamarine_${named}_arm64.apk`;

// v0.2.0-rc.1 builds an app that calls itself 0.2.0, so an app updated to it
// would never be offered the final 0.2.0.
if (named.includes("-")) skip(`${tag} has the same app version as its final release`);

const unsigned = Object.values(bundles).filter((file) => !existsSync(join(dist, `${file}.sig`)));
if (unsigned.length === Object.keys(bundles).length) skip("the desktop builds are not signed");
if (unsigned.length > 0) fail(`no signature for ${unsigned.join(", ")}`);

const publicKey = config.plugins?.updater?.pubkey;
if (!publicKey) fail(`${configFile} has no plugins.updater.pubkey to check the signatures with`);

const platforms = {};
for (const [target, file] of Object.entries(bundles)) {
  const signature = readFileSync(join(dist, `${file}.sig`), "utf8").trim();
  // `tauri build` only warns about this, and every installed app would refuse the update.
  if (keyId(signature) !== keyId(publicKey)) {
    fail(`${file} is signed with a different key from the one in ${configFile}`);
  }
  platforms[target] = { url: url(file), signature, size: statSync(join(dist, file)).size };
}

const manifest = {
  // The version inside the signatures, which the updater compares with this one.
  version: config.version,
  notes: readFileSync(notesFile, "utf8").trim(),
  pub_date: new Date().toISOString(),
  platforms,
  android: {
    url: url(apk),
    size: statSync(join(dist, apk)).size,
    sha256: createHash("sha256").update(readFileSync(join(dist, apk))).digest("hex"),
  },
};
writeFileSync(join(dist, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

function url(file) {
  return `${RELEASES}/${tag}/${file}`;
}

// A minisign key or signature is a comment line, then base64 of two bytes for
// the algorithm, eight for the key's id and the rest. Tauri encodes it again.
function keyId(encoded) {
  const line = Buffer.from(encoded, "base64").toString().split("\n")[1] ?? "";
  return Buffer.from(line, "base64").subarray(2, 10).toString("hex");
}

function skip(reason) {
  console.log(`::warning::no latest.json, so the apps won't offer this release: ${reason}`);
  process.exit(0);
}

function fail(reason) {
  console.log(`::error::${reason}`);
  process.exit(1);
}
