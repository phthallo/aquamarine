#!/usr/bin/env node
// Fails when the scripts and styles index.html loads before the first screen
// grow past BUDGET_KB, gzipped. Run after `vite build`.
//
//   node script/bundle-size.mjs [dist]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// 467 kB on 2026-12-16.
const BUDGET_KB = 475;

const dist = process.argv[2] ?? "dist";
const html = readFileSync(join(dist, "index.html"), "utf8");
const files = [...new Set([...html.matchAll(/(?:src|href)="(?:\.?\/)?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];
if (!files.length) throw new Error(`${dist}/index.html loads no scripts or styles from assets/`);

let raw = 0;
let gzip = 0;
for (const file of files) {
  const bytes = readFileSync(join(dist, file));
  const zipped = gzipSync(bytes).length;
  raw += bytes.length;
  gzip += zipped;
  console.log(`${(zipped / 1024).toFixed(1).padStart(8)} kB gzip  ${(bytes.length / 1024).toFixed(1).padStart(8)} kB  ${file}`);
}
const kb = gzip / 1024;
console.log(`${kb.toFixed(1).padStart(8)} kB gzip  ${(raw / 1024).toFixed(1).padStart(8)} kB  loaded at startup (budget ${BUDGET_KB} kB gzip)`);
if (kb > BUDGET_KB) {
  console.error(`Startup scripts and styles are ${kb.toFixed(1)} kB gzipped, over the ${BUDGET_KB} kB budget. Load the new code with import() or raise BUDGET_KB on purpose.`);
  process.exit(1);
}
