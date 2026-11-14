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
# Fonts: the page loads clients/web/fonts before the first frame. They are
# TrueType because Slint cannot read WOFF2. geist-mono-latin.ttf is
# app/assets/fonts/geist-mono-latin.woff2 unpacked by fontTools;
# inter-italic-latin.ttf is crates/aquamarine-kit/fonts/Inter-Italic.ttf cut
# down with `pyftsubset --no-hinting --name-IDs='*' --name-languages='*'`
# and Google Fonts' "latin" ranges (U+0000-00FF, U+0131, U+0152-0153,
# U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F,
# U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD).
# Noto Color Emoji is copied from this machine when installed and loaded
# after the app opens; without it the web app shows no emoji.
#
# Environment:
#   WEB_TOOLS   where the wasm-bindgen and binaryen release archives were
#               extracted. Default: ~/.cache/aquamarine-web-tools
#   EMOJI_FONT  the Noto Color Emoji file to ship; empty ships none.
#               Default: the Fedora or Debian path that exists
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

fonts="geist-mono-latin.ttf inter-italic-latin.ttf"
for font in $fonts; do
  cp "clients/web/fonts/$font" "$stage/"
done
if [ -z "${EMOJI_FONT+set}" ]; then
  EMOJI_FONT=
  for path in /usr/share/fonts/google-noto-color-emoji-fonts/NotoColorEmoji.ttf \
    /usr/share/fonts/truetype/noto/NotoColorEmoji.ttf; do
    if [ -f "$path" ]; then
      EMOJI_FONT=$path
      break
    fi
  done
fi
emoji_link=
if [ -n "$EMOJI_FONT" ]; then
  cp "$EMOJI_FONT" "$stage/noto-color-emoji.ttf"
  emoji_link='<link rel="preload" href="@ASSETS@/noto-color-emoji.ttf" as="fetch" type="font/ttf" crossorigin fetchpriority="low" data-font="emoji">'
else
  echo "web-build: no Noto Color Emoji found; the web app will show no emoji" >&2
fi

hash=$(cat "$stage"/* | sha256sum | cut -c1-16)
assets=$dist/app-assets/$hash
rm -rf "$dist"
mkdir -p "$assets"
cp "$stage"/* "$assets/"
for file in "$assets"/*; do
  gzip -9 -k -f "$file"
  brotli -q 11 -k -f "$file"
done
sed -e "s|@EMOJI_FONT@|$emoji_link|" -e "s|@ASSETS@|/app-assets/$hash|g" \
  clients/web/index.html >"$dist/index.html"

size() { wc -c <"$1"; }
kib() { awk -v b="$1" 'BEGIN { printf "%.1f KiB", b / 1024 }'; }
row() {
  printf '%-24s %14s %14s %14s\n' "$1" "$(kib "$2")" "$(kib "$3")" "$(kib "$4")"
}
echo "web-build: dist/app-assets/$hash"
printf '%-24s %14s %14s %14s\n' file raw gzip brotli
# The first screen waits for the wasm, its JS glue and the start fonts.
raw=0 gz=0 br=0
for file in "${name}_bg.wasm" "$name.js" $fonts; do
  path=$assets/$file
  row "$file" "$(size "$path")" "$(size "$path.gz")" "$(size "$path.br")"
  raw=$((raw + $(size "$path")))
  gz=$((gz + $(size "$path.gz")))
  br=$((br + $(size "$path.br")))
done
row "first screen" "$raw" "$gz" "$br"
emoji=$assets/noto-color-emoji.ttf
if [ -f "$emoji" ]; then
  row "noto-color-emoji.ttf" "$(size "$emoji")" "$(size "$emoji.gz")" "$(size "$emoji.br")"
fi
echo "wasm before wasm-opt: $(kib "$unoptimized")"
