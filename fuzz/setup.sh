#!/bin/bash
# setup.sh <this repository with claude/own-links checked out> <an empty folder>
# Makes a worktree of the start commit, builds both filters into one program
# and bundles the app's own renderers. clients/app needs its node_modules and
# src/wasm (pnpm install, pnpm build:wasm) first. Then: ./run.sh 10000 130000
set -e
repo=$(realpath "$1"); base=$2; cd "$(dirname "$0")"
git -C "$repo" worktree add --detach "$base" bde35ba8b3f46248ba4f684906a913bafb64c198
base=$(realpath "$base")
# Two packages of one name need two versions.
sed -i 's/^version = "0.1.12"/version = "0.1.11"/' "$base/Cargo.toml"
sed -i "s|@REPO@|$repo|g; s|@BASE@|$base|g" Cargo.toml src/*.rs js/*.mjs js/entry.ts run.sh
cargo build --release
node js/bundle-it.mjs
