// @vitest-environment node
// The release workflow runs script/update-manifest.mjs on the built files.
// Installed apps read its latest.json, so a wrong one can't be corrected from
// inside them.
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "./css_rules";

const base64 = (text: string) => Buffer.from(text).toString("base64");
/** A public key or signature as Tauri writes it, for a key with this 8-letter id. */
const minisign = (id: string, rest: string) => base64(`untrusted comment: test\n${base64(`ED${id}${rest}`)}\n`);

const APPIMAGE = "Aquamarine_0.2.0_x86_64.AppImage";
const DEB = "aquamarine_0.2.0_amd64.deb";
const RPM = "aquamarine-0.2.0.x86_64.rpm";

let dir: string;
const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
const run = (tag = "v0.2.0") => {
  const { status, stdout } = spawnSync(process.execPath, [
    join(repoRoot, "script/update-manifest.mjs"), tag, dir, join(dir, "notes.md"), join(dir, "tauri.conf.json"),
  ], { encoding: "utf8" });
  return { status, stdout, written: existsSync(join(dir, "latest.json")) };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "update-manifest-"));
  put(APPIMAGE, "appimage");
  put(DEB, "deb!");
  put(RPM, "rpm");
  put("Aquamarine_0.2.0_arm64.apk", "abc");
  put("notes.md", "### Fixes\n\n- One \"fix\"\n");
  put("tauri.conf.json", JSON.stringify({ version: "0.2.0", plugins: { updater: { pubkey: minisign("releases", "key") } } }));
  for (const file of [APPIMAGE, DEB, RPM]) put(`${file}.sig`, minisign("releases", file));
});
afterEach(() => rmSync(dir, { recursive: true }));

it("names the release's own files with their signatures, sizes and the APK's hash", () => {
  expect(run()).toMatchObject({ status: 0, written: true });
  const manifest = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8"));
  // The updater reads RFC 3339 only.
  expect(manifest.pub_date).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const base = "https://github.com/phthallo/aquamarine/releases/download/v0.2.0";
  expect(manifest).toEqual({
    version: "0.2.0",
    notes: "### Fixes\n\n- One \"fix\"",
    pub_date: manifest.pub_date,
    platforms: {
      "linux-x86_64-appimage": { url: `${base}/${APPIMAGE}`, signature: minisign("releases", APPIMAGE), size: 8 },
      "linux-x86_64-deb": { url: `${base}/${DEB}`, signature: minisign("releases", DEB), size: 4 },
      "linux-x86_64-rpm": { url: `${base}/${RPM}`, signature: minisign("releases", RPM), size: 3 },
    },
    android: {
      url: `${base}/Aquamarine_0.2.0_arm64.apk`,
      size: 3,
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    },
  });
});

it("stops the release when one bundle is unsigned or signed with another key", () => {
  put(`${DEB}.sig`, minisign("stranger", DEB));
  expect(run()).toMatchObject({ status: 1, written: false, stdout: expect.stringContaining(`${DEB} is signed with a different key`) });
  rmSync(join(dir, `${DEB}.sig`));
  expect(run()).toMatchObject({ status: 1, written: false, stdout: expect.stringContaining(`no signature for ${DEB}`) });
});

it("leaves the file out with a warning for an unsigned release and a release candidate", () => {
  expect(run("v0.2.0-rc.1")).toMatchObject({ status: 0, written: false, stdout: expect.stringContaining("::warning::") });
  for (const file of [APPIMAGE, DEB, RPM]) rmSync(join(dir, `${file}.sig`));
  expect(run()).toMatchObject({ status: 0, written: false, stdout: expect.stringContaining("not signed") });
});
