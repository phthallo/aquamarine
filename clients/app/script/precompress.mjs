#!/usr/bin/env node
// Writes a .br (quality 11) and a .gz (level 9) copy next to every
// compressible file in dist/assets and dist/demo-assets, for the server's
// /client/* handler to send. A copy that is not smaller than the file is not
// written. Run after `vite build`.
//
//   node script/precompress.mjs [dist]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

// The types compressible() in routes/web_app.rs sends compressed.
const COMPRESSIBLE = /\.(js|mjs|css|html|json|svg|wasm|txt|map)$/;

for (const folder of ["assets", "demo-assets"]) {
  const assets = join(process.argv[2] ?? "dist", folder);
  let raw = 0;
  let br = 0;
  for (const name of readdirSync(assets, { recursive: true })) {
    if (!COMPRESSIBLE.test(name)) continue;
    const path = join(assets, name);
    const bytes = readFileSync(path);
    const brotli = brotliCompressSync(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
        [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      },
    });
    const gzip = gzipSync(bytes, { level: 9 });
    if (brotli.length < bytes.length) writeFileSync(`${path}.br`, brotli);
    if (gzip.length < bytes.length) writeFileSync(`${path}.gz`, gzip);
    raw += bytes.length;
    br += Math.min(brotli.length, bytes.length);
  }
  console.log(`precompressed ${assets}: ${(raw / 1024).toFixed(0)} kB raw, ${(br / 1024).toFixed(0)} kB brotli`);
}
