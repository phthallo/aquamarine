#!/bin/sh
# Downloads the wasm-bindgen and binaryen releases script/web-build.sh runs
# into a directory, its WEB_TOOLS:
#
#   script/web-tools.sh [dir]    (default: ~/.cache/aquamarine-web-tools)
#
# wasm-bindgen must equal the crate in Cargo.lock. The sums are the published
# SHA-256 of each release archive. Both are x86_64 Linux builds.

set -eu

dir=${1:-$HOME/.cache/aquamarine-web-tools}
mkdir -p "$dir"
cd "$dir"

curl -fsSLO https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz
curl -fsSLO https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-x86_64-linux.tar.gz
printf '%s  %s\n' \
  9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz \
  2dc9c7813f5375db93d96ead4b78222fcc3e2677bbb832297af4797782a37489 binaryen-version_133-x86_64-linux.tar.gz \
  | sha256sum -c -
mkdir -p wasm-bindgen-0.2.130 binaryen-133
tar -xzf wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz -C wasm-bindgen-0.2.130
tar -xzf binaryen-version_133-x86_64-linux.tar.gz -C binaryen-133
rm ./*.tar.gz
