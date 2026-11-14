#!/bin/sh
# Builds the rpm and the AppImage from an already-built release binary.
#
#   packaging/build.sh <release aquamarine-app binary> [output dir]
#
# The output dir defaults to ~/.cache/aquamarine-packages. Missing tools are
# fetched once, at pinned versions, into ~/.cache/aquamarine-tools.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
binary=${1:?usage: packaging/build.sh <release binary> [output dir]}
out=${2:-$HOME/.cache/aquamarine-packages}
tools=$HOME/.cache/aquamarine-tools
icons=$root/clients/app/src-tauri/icons

[ "$(uname -m)" = x86_64 ] || { echo "build.sh: only x86_64 is supported" >&2; exit 1; }
[ -x "$binary" ] || { echo "build.sh: $binary is not an executable" >&2; exit 1; }

version=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/crates/aquamarine-app/Cargo.toml" | head -n 1)

runtime_tag=20251108
runtime_sha256=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
runtime=$tools/type2-runtime-$runtime_tag/runtime-x86_64
generate_rpm_version=0.21.1
generate_rpm=$tools/cargo-generate-rpm-$generate_rpm_version/bin/cargo-generate-rpm

fetch_tools() {
  if [ ! -f "$runtime" ]; then
    mkdir -p "$(dirname "$runtime")"
    curl -fsSL -o "$runtime.part" \
      "https://github.com/AppImage/type2-runtime/releases/download/$runtime_tag/runtime-x86_64"
    echo "$runtime_sha256  $runtime.part" | sha256sum -c --quiet
    mv "$runtime.part" "$runtime"
  fi
  # cargo checks the crate and every locked dependency against the
  # crates.io index checksums.
  if [ ! -x "$generate_rpm" ]; then
    CARGO_TARGET_DIR=$tools/build cargo install --quiet --locked \
      --version "$generate_rpm_version" \
      --root "$tools/cargo-generate-rpm-$generate_rpm_version" cargo-generate-rpm
  fi
}

# Lays out the installed files under $1, as they land below /.
stage() {
  mkdir -p "$1/usr/bin" "$1/usr/share/applications"
  cp "$binary" "$1/usr/bin/aquamarine"
  strip --strip-all "$1/usr/bin/aquamarine"
  chmod 755 "$1/usr/bin/aquamarine"
  install -m 644 "$here/aquamarine.desktop" "$1/usr/share/applications/aquamarine.desktop"
  for pair in 32x32:32x32.png 64x64:64x64.png 128x128:128x128.png \
              256x256:128x128@2x.png 512x512:icon.png; do
    size=${pair%%:*}
    mkdir -p "$1/usr/share/icons/hicolor/$size/apps"
    install -m 644 "$icons/${pair#*:}" "$1/usr/share/icons/hicolor/$size/apps/aquamarine.png"
  done
}

build_rpm() {
  assets=""
  for file in $(cd "$1" && find usr -type f | sort); do
    mode=644
    [ "$file" = usr/bin/aquamarine ] && mode=755
    assets="$assets{ source = \"$1/$file\", dest = \"/$file\", mode = \"$mode\" },"
  done
  (cd "$root" && "$generate_rpm" generate-rpm -p crates/aquamarine-app -a x86_64 \
    -s "assets = [$assets]" \
    -o "$out/")
}

build_appimage() {
  appdir=$1
  rm -f "$out/Aquamarine-$version-x86_64.AppImage"
  ln -s usr/bin/aquamarine "$appdir/AppRun"
  cp "$appdir/usr/share/applications/aquamarine.desktop" "$appdir/aquamarine.desktop"
  cp "$appdir/usr/share/icons/hicolor/256x256/apps/aquamarine.png" "$appdir/aquamarine.png"
  ln -s aquamarine.png "$appdir/.DirIcon"
  squashfs=$work/aquamarine.squashfs
  mksquashfs "$appdir" "$squashfs" -quiet -no-progress -noappend -all-root -no-xattrs -comp zstd
  cat "$runtime" "$squashfs" > "$out/Aquamarine-$version-x86_64.AppImage"
  chmod 755 "$out/Aquamarine-$version-x86_64.AppImage"
}

fetch_tools
mkdir -p "$out"
work=$(mktemp -d "$out/work.XXXXXX")
trap 'rm -rf "$work"' EXIT
stage "$work/root"
build_rpm "$work/root"
mkdir "$work/AppDir"
cp -a "$work/root/usr" "$work/AppDir/"
build_appimage "$work/AppDir"
ls -l "$out/aquamarine-$version"-*.x86_64.rpm "$out/Aquamarine-$version-x86_64.AppImage"
