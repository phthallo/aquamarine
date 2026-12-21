#!/usr/bin/env bash
# A review server that keeps running and serves whatever the merge worktree
# has checked out. See README.md beside this file.
#
#   review.sh start           start the server and Vite, seeding on the first run
#   review.sh stop
#   review.sh status          commits, whether the server needs a rebuild, ports, memory
#   review.sh rebuild-server  build the server (and the wasm when its crates changed), then restart
#   review.sh reseed          empty the database and seed the Review workspace again
#   review.sh url
#   review.sh code            the last sign-in code emailed to the Review account
#
# AQUAMARINE_REVIEW_TREE picks another worktree to serve.

set -euo pipefail

tree="${AQUAMARINE_REVIEW_TREE:-/home/phthallo/Documents/aquamarine-orch}"
here="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
state_home="$HOME/.cache/aquamarine-review"
# script/drive-server and drive.mjs keep their files here under XDG_STATE_HOME.
state="$state_home/aquamarine-drive"
target="$HOME/.cache/aquamarine-review-target"
database=aquamarine_review
server_bind=127.0.0.1:4401
url=http://localhost:4400
email=review@aquamarine.test
server_unit=aquamarine-review-server
vite_unit=aquamarine-review-vite
toolchain="$HOME/.rustup/toolchains/1.95.0-x86_64-unknown-linux-gnu/bin"
path="$toolchain:$HOME/.cargo/bin:$HOME/.local/share/pnpm/bin:/usr/local/bin:/usr/bin:/bin"
bin="$target/debug/aquamarine-server"
built_file="$state_home/server-commit"
wasm_file="$state_home/wasm-commit"
seeded_file="$state_home/seeded"

say() { echo "review: $*"; }
die() { echo "review: $*" >&2; exit 1; }

running() { systemctl --user is-active --quiet "$1"; }

wait_for_memory() {
  local free
  for (( ; ; )); do
    free=$(awk '/MemAvailable/ { print int($2 / 1048576) }' /proc/meminfo)
    (( free >= 6 )) && return
    say "${free} GB free, waiting for 6 GB before building"
    sleep 30
  done
}

# The given paths that changed since commit $1, the working tree included.
changed_since() {
  local commit=$1
  shift
  git -C "$tree" diff --name-only "$commit" -- "$@"
}

start_server() {
  running "$server_unit" && return
  [[ -x $bin ]] || die "$bin is missing: run review.sh rebuild-server first"
  systemctl --user reset-failed "$server_unit" 2>/dev/null || true
  systemd-run --user --unit="$server_unit" --collect -q \
    --slice=aquamarine-agents.slice -p MemoryMax=1G -p Nice=10 \
    -p Restart=on-failure -p RestartSec=5 \
    -p WorkingDirectory="$tree" \
    --setenv=PATH="$path" \
    --setenv=XDG_STATE_HOME="$state_home" \
    --setenv=CARGO_TARGET_DIR="$target" \
    --setenv=AQUAMARINE_DRIVE_DATABASE="$database" \
    --setenv=AQUAMARINE_DRIVE_BIND="$server_bind" \
    --setenv=AQUAMARINE_HOST=localhost \
    --setenv=AQUAMARINE_PORT=4400 \
    "$tree/script/drive-server"
  for _ in $(seq 120); do
    curl -fs "http://$server_bind/up" >/dev/null && return
    running "$server_unit" || break
    sleep 1
  done
  die "the server did not answer /up: journalctl --user -u $server_unit"
}

# Vite with the app's own config, on 4400, passing the server's paths on to
# it so the app and the API share one origin. The cache stays out of the
# worktree's node_modules/.vite, which other runs of Vite there use.
# systemd expands $ in a unit's command line, so start_vite doubles each one.
# The client's commit is "dev": Vite would read it once at start, and the
# server compares it with the worktree's old dist/version.json, so every page
# would ask to reload.
# lucide-solid resolves to its JSX source, which vite-plugin-solid keeps out
# of pre-bundling, so each page load fetched about 1,700 icon modules one by
# one and froze a normal Chrome tab. It is bundled into one file here, with
# solid-js left to Vite so the app keeps one copy of it.
vite_script='
const { createRequire } = await import("node:module");
const { createServer } = await import("vite");
const app = createRequire(process.cwd() + "/package.json");
const esbuild = createRequire(app.resolve("vite"))("esbuild");
const lucide = process.env.REVIEW_STATE + "/lucide-solid.js";
await esbuild.build({
  entryPoints: [app.resolve("lucide-solid").replace(/cjs\/lucide-solid\.js$/, "esm/lucide-solid.mjs")],
  bundle: true, format: "esm", external: ["solid-js", "solid-js/*"], outfile: lucide, logLevel: "warning"
});
const target = "http://" + process.env.REVIEW_SERVER;
const paths = "api|version|up|session|accounts|profile|extensions|docs|download|mcp|oauth|integrations|client|p|__dev|llms\\.txt|\\.well-known";
const server = await createServer({
  cacheDir: process.env.REVIEW_STATE + "/vite-cache",
  resolve: { alias: [{ find: /^lucide-solid$/, replacement: lucide }] },
  server: {
    port: 4400, strictPort: true, host: "localhost",
    fs: { allow: [process.env.REVIEW_STATE] },
    proxy: { [`^/(${paths})(/|\\?|$)`]: { target } }
  }
});
await server.listen();
server.printUrls();
'

start_vite() {
  running "$vite_unit" && return
  systemctl --user reset-failed "$vite_unit" 2>/dev/null || true
  systemd-run --user --unit="$vite_unit" --collect -q \
    --slice=aquamarine-agents.slice -p MemoryMax=1G -p Nice=10 \
    -p Restart=on-failure -p RestartSec=5 \
    -p WorkingDirectory="$tree/clients/app" \
    --setenv=PATH="$path" \
    --setenv=NODE_OPTIONS=--max-old-space-size=768 \
    --setenv=VITE_DEFAULT_SERVER="$url" \
    --setenv=AQUAMARINE_GIT_SHA=dev \
    --setenv=REVIEW_SERVER="$server_bind" \
    --setenv=REVIEW_STATE="$state_home" \
    node --input-type=module -e "${vite_script//\$/\$\$}"
  for _ in $(seq 60); do
    curl -fs "$url/" >/dev/null && return
    running "$vite_unit" || break
    sleep 1
  done
  die "Vite did not answer on $url: journalctl --user -u $vite_unit"
}

check_client() {
  local app="$tree/clients/app"
  if ! cmp -s "$app/pnpm-lock.yaml" "$app/node_modules/.pnpm/lock.yaml"; then
    say "the lockfile changed since the last install: run (cd $app && pnpm install --frozen-lockfile), then review.sh stop and start"
  fi
  [[ -f $app/src/wasm/aquamarine_wasm.js ]] || say "$app/src/wasm is missing: run review.sh rebuild-server"
}

seed() {
  PATH="$path" XDG_STATE_HOME="$state_home" AQUAMARINE_DRIVE_DATABASE="$database" \
    AQUAMARINE_DRIVE_BIND="$server_bind" REVIEW_TREE="$tree" REVIEW_EMAIL="$email" \
    node "$here/seed.mjs"
  touch "$seeded_file"
}

# A seed that stopped halfway leaves no mark, so the next start begins again
# from an empty database.
reset_and_seed() {
  systemctl --user stop "$server_unit" 2>/dev/null || true
  podman exec aquamarine-pg dropdb -U aquamarine --if-exists --force "$database"
  rm -rf "$state/session.json" "$state/mail" "$seeded_file"
  start_server
  seed
}

cmd_start() {
  mkdir -p "$state_home"
  check_client
  start_server
  [[ -f $seeded_file ]] || reset_and_seed
  start_vite
  cmd_status
}

cmd_stop() {
  systemctl --user stop "$vite_unit" "$server_unit" 2>/dev/null || true
  say "stopped"
}

memory() {
  local bytes
  bytes=$(systemctl --user show -p MemoryCurrent --value "$1" 2>/dev/null || true)
  [[ $bytes =~ ^[0-9]+$ ]] && echo "$((bytes / 1048576)) MB" || echo "-"
}

cmd_status() {
  local head built
  head=$(git -C "$tree" rev-parse --short HEAD)
  echo "worktree  $tree at $head ($(git -C "$tree" log -1 --format=%s))"
  if [[ -f $built_file ]]; then
    built=$(cat "$built_file")
    echo "server    built from ${built:0:8}"
    # The server compiles in the last three, as script/dev-server's watch list shows.
    if [[ -n $(changed_since "$built" crates Cargo.toml Cargo.lock community docs/extensions clients/app/src/extensions/relay.js) ]]; then
      echo "          server rebuild needed: run review.sh rebuild-server"
    fi
  else
    echo "server    no build recorded: run review.sh rebuild-server"
  fi
  local wasm_base
  wasm_base=$(cat "$wasm_file" 2>/dev/null || cat "$built_file" 2>/dev/null || true)
  if [[ -n $wasm_base && -n $(changed_since "$wasm_base" crates/aquamarine-wasm crates/aquamarine-core) ]]; then
    echo "          wasm rebuild needed: run review.sh rebuild-server"
  fi
  for unit in "$server_unit" "$vite_unit"; do
    printf '%-28s %-9s %s\n' "$unit" "$(systemctl --user is-active "$unit" 2>/dev/null || true)" "$(memory "$unit")"
  done
  echo "app       $url (Vite, HMR)"
  echo "api       http://$server_bind (proxied under $url)"
  echo "sign in   $email, code from review.sh code; token in $state/session.json"
}

cmd_rebuild_server() {
  local head wasm_base build_wasm=
  head=$(git -C "$tree" rev-parse HEAD)
  wasm_base=$(cat "$wasm_file" 2>/dev/null || cat "$built_file" 2>/dev/null || true)
  if [[ ! -f $tree/clients/app/src/wasm/aquamarine_wasm.js ]] ||
    [[ -n $wasm_base && -n $(changed_since "$wasm_base" crates/aquamarine-wasm crates/aquamarine-core) ]]; then
    build_wasm=1
  fi
  mkdir -p "$state_home"
  # Free memory is checked once the lock is held: another build may have
  # held it for a long time.
  exec 9>/home/phthallo/.cache/aquamarine-cargo.lock
  say "waiting for the cargo lock"
  flock 9
  wait_for_memory
  say "building the server from ${head:0:8}"
  # Two jobs under 4G ran out of memory on the server crate.
  (cd "$tree" && systemd-run --user --scope -q --slice=aquamarine-agents.slice -p MemoryMax=5G -p MemorySwapMax=0 \
    nice -n 19 env PATH="$path" CARGO_TARGET_DIR="$target" CARGO_INCREMENTAL=0 \
    cargo build -j1 -p aquamarine-server --bin aquamarine-server)
  echo "$head" >"$built_file"
  if [[ -n $build_wasm ]]; then
    wait_for_memory
    say "building the wasm"
    (cd "$tree/clients/app" && systemd-run --user --scope -q --slice=aquamarine-agents.slice -p MemoryMax=5G -p MemorySwapMax=0 \
      nice -n 19 env PATH="$path" CARGO_TARGET_DIR="$target" CARGO_BUILD_JOBS=1 \
      node script/build-wasm.mjs)
    echo "$head" >"$wasm_file"
  fi
  flock -u 9
  exec 9>&-
  if running "$server_unit"; then
    systemctl --user stop "$server_unit"
    start_server
    say "server restarted"
  fi
}

cmd_reseed() {
  local vite_was=
  running "$vite_unit" && vite_was=1
  reset_and_seed
  [[ -n $vite_was ]] || say "Vite is not running: review.sh start"
}

cmd_code() {
  local file="$state/mail/$email"
  [[ -f $file ]] || die "no mail to $email yet: ask for a code on $url first"
  grep -oE 'sign-in code: [A-Za-z0-9]+' "$file" | tail -1 | cut -d' ' -f3
}

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  rebuild-server) cmd_rebuild_server ;;
  reseed) cmd_reseed ;;
  url) echo "$url" ;;
  code) cmd_code ;;
  *) die "usage: review.sh start|stop|status|rebuild-server|reseed|url|code" ;;
esac
