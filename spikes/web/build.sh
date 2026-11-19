#!/bin/sh
# Release build of the web spike into www/: cargo -> wasm-bindgen -> wasm-opt -Oz,
# then precompressed .gz and .br copies for serve.py.
# Needs the wasm32-unknown-unknown target, wasm-bindgen 0.2.130 and wasm-opt on PATH.
#   ./build.sh [cargo feature args...]   e.g. ./build.sh --no-default-features --features renderer-software
set -eu
cd "$(dirname "$0")"
cargo build --release --target wasm32-unknown-unknown "$@"
rm -rf www/pkg
mkdir -p www/pkg
wasm-bindgen --target web --no-typescript --out-dir www/pkg \
    "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/aquamarine_web_spike.wasm"
cp www/pkg/aquamarine_web_spike_bg.wasm www/pkg/unoptimized.wasm.keep
wasm-opt -Oz --strip-debug --strip-producers --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
    --enable-mutable-globals --enable-reference-types --enable-multivalue \
    www/pkg/aquamarine_web_spike_bg.wasm -o www/pkg/aquamarine_web_spike_bg.wasm
for f in www/pkg/aquamarine_web_spike_bg.wasm www/pkg/aquamarine_web_spike.js; do
    gzip -9 -k -f "$f"
    brotli -q 11 -f -k "$f"
done
