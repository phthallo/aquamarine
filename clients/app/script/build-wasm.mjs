// Builds crates/aquamarine-wasm, the date parser the app runs on the device,
// into src/wasm, and crates/aquamarine-wasm-runs, which only a run that the
// app drives loads, into src/wasm_runs. Needs the wasm32-unknown-unknown target (rust-toolchain.toml)
// and wasm-bindgen-cli at the version crates/aquamarine-wasm pins.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const manifest = readFileSync(join(repo, "crates/aquamarine-wasm/Cargo.toml"), "utf8");
const pinned = manifest.match(/^wasm-bindgen = "=([^"]+)"/m)?.[1];

let installed = "";
try {
  installed = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim().split(" ")[1];
} catch {
  // reported below
}
if (installed !== pinned) {
  console.error(`wasm-bindgen ${pinned} is needed (found ${installed || "none"}): cargo install wasm-bindgen-cli --version ${pinned} --locked`);
  process.exit(1);
}

// Together they would share features, and the first would hold the second's code.
for (const crate of ["aquamarine-wasm", "aquamarine-wasm-runs"]) {
  execFileSync("cargo", ["build", "--locked", "-p", crate, "--target", "wasm32-unknown-unknown", "--profile", "wasm"], { cwd: repo, stdio: "inherit" });
  const target = process.env.CARGO_TARGET_DIR || join(repo, "target");
  const wasm = join(target, `wasm32-unknown-unknown/wasm/${crate.replaceAll("-", "_")}.wasm`);
  const out = fileURLToPath(new URL(`../src/${crate === "aquamarine-wasm" ? "wasm" : "wasm_runs"}`, import.meta.url));
  execFileSync("wasm-bindgen", ["--target", "web", "--out-dir", out, wasm], { stdio: "inherit" });
}
