#!/bin/sh
# Builds the web app into clients/web/dist (docs/web-build-plan.md):
#   cargo (profile `web`, wasm32) -> wasm-bindgen --target web -> wasm-opt -Oz,
# then puts the files under dist/app-assets/<content hash>/ with .gz and .br
# copies, writes dist/index.html pointing at them, and prints the sizes.
#
#   script/web-build.sh [cargo build args...]
#
# Run it through the rcheck web variant, which holds a build slot, unsets
# RUSTFLAGS (mold does not link wasm) and builds with one job.
#
# Environment:
#   WEB_TOOLS   where the wasm-bindgen and binaryen release archives were
#               extracted. Default: ~/.cache/aquamarine-web-tools
# Needs gzip, brotli and sha256sum.

set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
tools=${WEB_TOOLS:-$HOME/.cache/aquamarine-web-tools}
wasm_bindgen=$tools/wasm-bindgen-0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl/wasm-bindgen
wasm_opt=$tools/binaryen-133/binaryen-version_133/bin/wasm-opt
target_dir=${CARGO_TARGET_DIR:-$root/target}
dist=$root/clients/web/dist
name=aquamarine_web

for tool in "$wasm_bindgen" "$wasm_opt"; do
  if [ ! -x "$tool" ]; then
    echo "web-build: $tool is missing (see docs/web-build-plan.md, unit W0)" >&2
    exit 1
  fi
done

cd "$root"
cargo build --profile web --target wasm32-unknown-unknown -p aquamarine-web "$@"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
"$wasm_bindgen" --target web --no-typescript --out-dir "$stage" \
  "$target_dir/wasm32-unknown-unknown/web/$name.wasm"
unoptimized=$(wc -c <"$stage/${name}_bg.wasm")
# The features Rust 1.95 enables for wasm32-unknown-unknown by default.
"$wasm_opt" -Oz --strip-debug --strip-producers \
  --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
  --enable-mutable-globals --enable-reference-types --enable-multivalue \
  "$stage/${name}_bg.wasm" -o "$stage/${name}_bg.wasm"

hash=$(cat "$stage/${name}_bg.wasm" "$stage/$name.js" | sha256sum | cut -c1-16)
assets=$dist/app-assets/$hash
rm -rf "$dist"
mkdir -p "$assets"
cp "$stage/${name}_bg.wasm" "$stage/$name.js" "$assets/"
for file in "$assets/${name}_bg.wasm" "$assets/$name.js"; do
  gzip -9 -k -f "$file"
  brotli -q 11 -k -f "$file"
done
sed "s|@ASSETS@|/app-assets/$hash|g" clients/web/index.html >"$dist/index.html"

size() { wc -c <"$1"; }
kib() { awk -v b="$1" 'BEGIN { printf "%.1f KiB", b / 1024 }'; }
row() {
  printf '%-6s %14s %14s %14s\n' "$1" "$(kib "$2")" "$(kib "$3")" "$(kib "$4")"
}
wasm=$assets/${name}_bg.wasm
js=$assets/$name.js
echo "web-build: dist/app-assets/$hash"
printf '%-6s %14s %14s %14s\n' file raw gzip brotli
row wasm "$(size "$wasm")" "$(size "$wasm.gz")" "$(size "$wasm.br")"
row js "$(size "$js")" "$(size "$js.gz")" "$(size "$js.br")"
row total \
  "$(($(size "$wasm") + $(size "$js")))" \
  "$(($(size "$wasm.gz") + $(size "$js.gz")))" \
  "$(($(size "$wasm.br") + $(size "$js.br")))"
echo "wasm before wasm-opt: $(kib "$unoptimized")"
