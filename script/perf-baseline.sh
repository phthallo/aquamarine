#!/usr/bin/env bash
# Performance baseline for the desktop client (docs/rewrite/performance-baseline.md).
#
#   script/perf-baseline.sh client [binary]     cold start and idle memory, RUNS times
#   script/perf-baseline.sh launch [binary]     start the app once and print its window address
#   script/perf-baseline.sh profile <dir> <server url> <token> <account id>
#                                               a signed-in throwaway profile for PROFILE
#   script/perf-baseline.sh headless            a 60 Hz output with no screen, holding WORKSPACE
#   script/perf-baseline.sh type <address> [presses] [keys] [x y w h]
#                                               key-to-screen latency (perf-probe type)
#   script/perf-baseline.sh scroll <address> [key] [presses_per_s] [seconds] [frames_dir]
#                                               frames shown while a key is held (perf-probe scroll)
#   script/perf-baseline.sh rss <pid>           memory of a process and all its descendants
#   script/perf-baseline.sh fixtures <url> <token> [account_id]
#                                               long note and long task list via the API
#
# Environment:
#   PROFILE     profile directory the app runs with (HOME and XDG data, config
#               and cache all point inside it). Default: a new empty one per
#               run, removed afterwards. The app also gets a private D-Bus with
#               no services, so it cannot reach the desktop keyring.
#   WORKSPACE   put the window on this workspace without switching to it
#               (see `headless`). Default: the current workspace.
#   RUNS (3), IDLE_SECONDS (30), POLL_MS (10)
# Needs Hyprland (hyprctl), jq, bc, curl, a C compiler, wayland-scanner,
# wayland-devel, hyprland-protocols and sqlite3.

if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEFAULT_BINARY="$ROOT/clients/app/src-tauri/target/release/aquamarine"
PROBE_SRC="$SCRIPT_DIR/perf-probe"
PROBE_DIR="$ROOT/tmp/perf-probe"
PROTOCOL="${HYPRLAND_PROTOCOLS:-/usr/share/hyprland-protocols/protocols}/hyprland-toplevel-export-v1.xml"
RUNS="${RUNS:-3}"
IDLE_SECONDS="${IDLE_SECONDS:-30}"
POLL_MS="${POLL_MS:-10}"
HEADLESS_NAME=PERF

die() { echo "error: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed"; }
need_hyprland() {
  need hyprctl; need jq
  [ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ] || die "run this inside the Hyprland session"
}

# Builds perf-probe and the keep-dumpable shim into tmp/perf-probe when their
# sources are newer.
build_probe() {
  [ -f "$PROTOCOL" ] || die "no $PROTOCOL (install hyprland-protocols, or set HYPRLAND_PROTOCOLS)"
  mkdir -p "$PROBE_DIR"
  if [ ! -x "$PROBE_DIR/perf-probe" ] || [ "$PROBE_SRC/perf-probe.c" -nt "$PROBE_DIR/perf-probe" ]; then
    need cc; need wayland-scanner
    local vkbd="$PROBE_SRC/virtual-keyboard-unstable-v1.xml"
    wayland-scanner client-header "$PROTOCOL" "$PROBE_DIR/hyprland-toplevel-export-v1-client-protocol.h"
    wayland-scanner private-code "$PROTOCOL" "$PROBE_DIR/hyprland-toplevel-export-v1-protocol.c"
    wayland-scanner client-header "$vkbd" "$PROBE_DIR/virtual-keyboard-unstable-v1-client-protocol.h"
    wayland-scanner private-code "$vkbd" "$PROBE_DIR/virtual-keyboard-unstable-v1-protocol.c"
    cc -O2 -Wall -Wextra -I"$PROBE_DIR" -o "$PROBE_DIR/perf-probe" "$PROBE_SRC/perf-probe.c" \
      "$PROBE_DIR/hyprland-toplevel-export-v1-protocol.c" "$PROBE_DIR/virtual-keyboard-unstable-v1-protocol.c" \
      -lwayland-client -lxkbcommon
  fi
  if [ ! -f "$PROBE_DIR/keep-dumpable.so" ] || [ "$PROBE_SRC/keep-dumpable.c" -nt "$PROBE_DIR/keep-dumpable.so" ]; then
    need cc
    cc -O2 -Wall -shared -fPIC -o "$PROBE_DIR/keep-dumpable.so" "$PROBE_SRC/keep-dumpable.c"
  fi
}

# Prints the pid and every descendant pid, one per line.
descendants() {
  local root="$1"
  local -A children=()
  local stat pid ppid rest
  for stat in /proc/[0-9]*/stat; do
    { read -r rest < "$stat"; } 2>/dev/null || continue
    pid="${rest%% *}"
    # Field 2 (comm) can contain spaces, so parse after the last ")".
    rest="${rest##*) }"
    read -r _ ppid _ <<< "$rest"
    children[$ppid]+="$pid "
  done
  local queue=("$root") current child
  while [ "${#queue[@]}" -gt 0 ]; do
    current="${queue[0]}"
    queue=("${queue[@]:1}")
    [ -d "/proc/$current" ] || continue
    echo "$current"
    for child in ${children[$current]:-}; do queue+=("$child"); done
  done
}

# Per-process table plus totals. RSS counts shared pages once per process;
# PSS splits them between the processes that share them, so the PSS total is
# the better figure for "memory this app uses". A process whose smaps_rollup
# cannot be read (one that turned off PR_SET_DUMPABLE, such as a release
# build of the client started without the shim) shows PSS "n/a", and the PSS
# total is then n/a too rather than an undercount.
# SWAP_MB is memory swapped out, which neither RSS nor PSS counts; a run with
# swap in use, or with memory pressure in /proc/pressure/memory, undercounts.
tree_memory() {
  local root="$1" pid name rss pss swap total_rss=0 total_pss=0 total_swap=0 pss_ok=1
  printf '%-8s %-28s %10s %10s %10s\n' PID PROCESS RSS_MB PSS_MB SWAP_MB
  for pid in $(descendants "$root"); do
    name="$(cat "/proc/$pid/comm" 2>/dev/null)" || continue
    rss="$(awk '/^VmRSS:/ {print $2}' "/proc/$pid/status" 2>/dev/null || true)"
    swap="$(awk '/^VmSwap:/ {print $2}' "/proc/$pid/status" 2>/dev/null || true)"
    pss="$(awk '/^Pss:/ {print $2}' "/proc/$pid/smaps_rollup" 2>/dev/null || true)"
    rss="${rss:-0}"; swap="${swap:-0}"
    total_rss=$((total_rss + rss)); total_swap=$((total_swap + swap))
    if [ -n "$pss" ]; then
      total_pss=$((total_pss + pss))
      pss="$(printf '%.1f' "$(echo "$pss/1024" | bc -l)")"
    elif [ "$rss" -gt 0 ]; then
      pss_ok=0; pss=n/a
    else
      pss=0.0
    fi
    printf '%-8s %-28s %10.1f %10s %10.1f\n' "$pid" "$name" "$(echo "$rss/1024" | bc -l)" "$pss" "$(echo "$swap/1024" | bc -l)"
  done
  if [ "$pss_ok" = 1 ]; then pss="$(printf '%.1f' "$(echo "$total_pss/1024" | bc -l)")"; else pss=n/a; fi
  printf '%-37s %10.1f %10s %10.1f\n' TOTAL "$(echo "$total_rss/1024" | bc -l)" "$pss" "$(echo "$total_swap/1024" | bc -l)"
  if [ -r /proc/pressure/memory ]; then echo "memory pressure: $(grep '^full' /proc/pressure/memory)"; fi
}

now_ms() { local t="$EPOCHREALTIME"; echo $(( ${t%.*} * 1000 + 10#${t#*.} / 1000 )); }

APP_PID=""
TEMP_PROFILE=""
stop_app() {
  if [ -n "$APP_PID" ]; then
    local pids i
    pids="$(descendants "$APP_PID" | tr '\n' ' ')"
    kill -TERM "$APP_PID" 2>/dev/null || true
    for i in $(seq 1 50); do
      kill -0 "$APP_PID" 2>/dev/null || break
      sleep 0.1
    done
    # shellcheck disable=SC2086
    kill -KILL $pids 2>/dev/null || true
    APP_PID=""
  fi
  if [ -n "$TEMP_PROFILE" ]; then rm -rf "$TEMP_PROFILE"; TEMP_PROFILE=""; fi
}
trap stop_app EXIT
trap 'stop_app; exit 130' INT TERM

median() { sort -n | awk '{a[NR]=$1} END {if (NR==0) exit; print (NR%2) ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2}'; }

# Starts the app through Hyprland, so window rules can place it, with its own
# profile directory and a private D-Bus. Sets APP_PID (the aquamarine process)
# and prints nothing; the caller times the window.
start_app() {
  local binary="$1" log="$2" profile="${PROFILE:-}" rules="float; size 1100 740"
  if [ -z "$profile" ]; then
    TEMP_PROFILE="$(mktemp -d "${TMPDIR:-/tmp}/aquamarine-profile.XXXXXX")"
    profile="$TEMP_PROFILE"
  fi
  mkdir -p "$profile/home" "$profile/data" "$profile/config" "$profile/cache"
  [ -z "${WORKSPACE:-}" ] || rules="workspace $WORKSPACE silent; $rules"
  local command
  printf -v command 'env HOME=%q XDG_DATA_HOME=%q XDG_CONFIG_HOME=%q XDG_CACHE_HOME=%q LD_PRELOAD=%q dbus-run-session --config-file=%q -- %q >%q 2>&1' \
    "$profile/home" "$profile/data" "$profile/config" "$profile/cache" "$PROBE_DIR/keep-dumpable.so" \
    "$PROBE_SRC/private-bus.conf" "$binary" "$log"
  hyprctl dispatch exec "[$rules] bash -c $(printf %q "$command")" >/dev/null
  local i
  for i in $(seq 1 500); do
    APP_PID="$(pgrep -nx aquamarine || true)"
    [ -z "$APP_PID" ] || return 0
    sleep 0.01
  done
  die "the app did not start (see $log)"
}

window_address() {
  hyprctl -j clients 2>/dev/null | jq -r --argjson pid "$1" 'first(.[] | select(.pid == $pid and .mapped)) | .address // empty'
}

check_binary() {
  [ -x "$1" ] || die "no binary at $1 (build it: cd clients/app && pnpm tauri build --no-bundle)"
  if pgrep -x aquamarine >/dev/null; then
    die "an aquamarine process is already running (pid $(pgrep -x aquamarine | tr '\n' ' ')); quit it first"
  fi
}

cmd_client() {
  local binary="${1:-$DEFAULT_BINARY}"
  need_hyprland; need bc; need dbus-run-session
  check_binary "$binary"
  build_probe

  local log_dir
  log_dir="$(mktemp -d "${TMPDIR:-/tmp}/aquamarine-perf.XXXXXX")"
  echo "binary:  $binary"
  echo "profile: ${PROFILE:-a new empty one per run}"
  echo "runs:    $RUNS, idle ${IDLE_SECONDS}s each, window poll every ${POLL_MS}ms"
  echo "logs:    $log_dir"
  echo

  local run start mapped elapsed starts=() pss_totals=() rss_totals=() poll_s
  poll_s="$(echo "$POLL_MS/1000" | bc -l)"
  for run in $(seq 1 "$RUNS"); do
    start="$(now_ms)"
    start_app "$binary" "$log_dir/run$run.log"
    mapped=""
    while kill -0 "$APP_PID" 2>/dev/null; do
      if [ -n "$(window_address "$APP_PID")" ]; then mapped="$(now_ms)"; break; fi
      [ $(( $(now_ms) - start )) -lt 30000 ] || break
      sleep "$poll_s"
    done
    [ -n "$mapped" ] || { stop_app; die "run $run: no window within 30 s (see $log_dir/run$run.log)"; }
    elapsed=$((mapped - start))
    starts+=("$elapsed")
    echo "run $run: window mapped after ${elapsed} ms; idling ${IDLE_SECONDS}s"
    sleep "$IDLE_SECONDS"
    tree_memory "$APP_PID" | tee "$log_dir/run$run.mem"
    rss_totals+=("$(awk '/^TOTAL/ {print $2}' "$log_dir/run$run.mem")")
    pss_totals+=("$(awk '/^TOTAL/ {print $3}' "$log_dir/run$run.mem")")
    stop_app
    echo
    sleep 2
  done

  echo "Summary ($RUNS runs)"
  echo "  start to window mapped, ms:  ${starts[*]}  median $(printf '%s\n' "${starts[@]}" | median)"
  echo "  idle RSS total, MB:          ${rss_totals[*]}  median $(printf '%s\n' "${rss_totals[@]}" | median)"
  echo "  idle PSS total, MB:          ${pss_totals[*]}  median $(printf '%s\n' "${pss_totals[@]}" | grep -v n/a | median)"
  echo "  The first run is the closest to a cold start; later runs start with the binary in the page cache."
}

# Starts the app once with the same isolation as `client` and leaves it
# running for `type` and `scroll`.
cmd_launch() {
  local binary="${1:-$DEFAULT_BINARY}" address="" i
  need_hyprland; need dbus-run-session
  [ -n "${PROFILE:-}" ] || die "set PROFILE (see the profile command); a throwaway profile would be removed on exit"
  check_binary "$binary"
  build_probe
  start_app "$binary" "$PROFILE/app.log"
  for i in $(seq 1 300); do
    address="$(window_address "$APP_PID")"
    [ -z "$address" ] || break
    sleep 0.1
  done
  [ -n "$address" ] || die "no window within 30 s (see $PROFILE/app.log)"
  echo "pid $APP_PID, window $address"
  APP_PID=""
}

# Writes the sign-in the client keeps in WebKit local storage, so the app
# opens signed in to <server> without going through the sign-in screen.
# The workspace folder is <dir>/home/workspace.
cmd_profile() {
  local dir="${1:-}" server="${2:-}" token="${3:-}" account="${4:-}"
  [ -n "$dir" ] && [ -n "$server" ] && [ -n "$token" ] && [ -n "$account" ] ||
    die "usage: $0 profile <dir> <server url> <token> <account id>"
  need sqlite3; need iconv; need xxd
  mkdir -p "$dir/home/workspace" "$dir/data/app.aquamarine.desktop/localstorage" "$dir/config" "$dir/cache"
  dir="$(cd "$dir" && pwd)"
  local db="$dir/data/app.aquamarine.desktop/localstorage/tauri_localhost_0.localstorage" sql key value
  # WebKit stores local storage values as UTF-16LE blobs.
  utf16() { printf "X'%s'" "$(printf %s "$1" | iconv -f UTF-8 -t UTF-16LE | xxd -p | tr -d '\n')"; }
  sql="CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL);"
  while IFS='|' read -r key value; do
    sql+="INSERT INTO ItemTable VALUES ('$key', $(utf16 "$value"));"
  done <<EOF
server|${server%/}
token|$token
account|$account
needs_profile|false
vault_path:$account|$dir/home/workspace
EOF
  sqlite3 "$db" "$sql"
  echo "profile ready: PROFILE=$dir"
}

# A headless 60 Hz output that holds WORKSPACE, so measured windows render at
# the laptop's resolution and scale without covering the screen. Placed far
# up and left so the laptop screen keeps its position. Running it again
# re-applies the mode, which also wakes an output that stopped drawing.
cmd_headless() {
  need_hyprland
  [ -n "${WORKSPACE:-}" ] || die "set WORKSPACE to the workspace number to move there"
  hyprctl -j monitors all | jq -e --arg n "$HEADLESS_NAME" 'any(.[]; .name == $n)' >/dev/null ||
    hyprctl output create headless "$HEADLESS_NAME" >/dev/null
  hyprctl keyword monitor "$HEADLESS_NAME,2256x1504@60,-4000x-4000,1.33" >/dev/null
  hyprctl dispatch moveworkspacetomonitor "$WORKSPACE $HEADLESS_NAME" >/dev/null
  echo "workspace $WORKSPACE is on output $HEADLESS_NAME; remove it with: hyprctl output remove $HEADLESS_NAME"
}

cmd_type() {
  [ -n "${1:-}" ] || die "usage: $0 type <address> [presses] [keys] [x y w h]"
  need_hyprland; build_probe
  local address="$1" presses="${2:-30}" keys="${3:-m,BackSpace}"
  shift $(( $# < 3 ? $# : 3 ))
  "$PROBE_DIR/perf-probe" type "$address" "$presses" "$keys" "$@"
}

cmd_scroll() {
  [ -n "${1:-}" ] || die "usage: $0 scroll <address> [key] [presses_per_s] [seconds] [frames_dir]"
  need_hyprland; build_probe
  "$PROBE_DIR/perf-probe" scroll "$1" "${2:-Down}" "${3:-30}" "${4:-5}" ${5:+"$5"}
}

cmd_rss() {
  [ -n "${1:-}" ] || die "usage: $0 rss <pid>"
  need bc
  [ -d "/proc/$1" ] || die "no process $1"
  tree_memory "$1"
}

# A long note (3000 lines, about 18 000 words of mixed Markdown) and a long task list in
# its own project. The note is also written to a local file, to paste by
# hand into a workspace whose notes are end-to-end encrypted, and to open in
# a native editor for the typing floor.
cmd_fixtures() {
  local url="${1:-}" token="${2:-}" account="${3:-}"
  [ -n "$url" ] && [ -n "$token" ] || die "usage: $0 fixtures <server url> <token> [account id]"
  need curl; need jq
  url="${url%/}"
  local tasks="${TASKS:-500}" sections="${SECTIONS:-150}"
  local headers=(-H "Authorization: Bearer $token" -H "Content-Type: application/json" -H "Accept: application/json")
  [ -z "$account" ] || headers+=(-H "X-Aquamarine-Account: $account")
  curl -fsS "${headers[@]}" "$url/api/v1/me" -o /dev/null || die "$url refused the token or is not reachable"

  local note_file
  note_file="$(mktemp "${TMPDIR:-/tmp}/aquamarine-long-note.XXXXXX.md")"
  local i
  for i in $(seq 1 "$sections"); do
    printf '## Section %d\n\n' "$i"
    printf 'This is paragraph one of section %d. It has enough plain prose to wrap across several lines in the editor, with **bold**, *italic*, `inline code` and a [link](https://example.com/%d) mixed in so the editor has real formatting to lay out.\n\n' "$i" "$i"
    printf -- '- First item in list %d\n- Second item with more words to wrap the line\n  - A nested item\n- [ ] An open checkbox\n- [x] A done checkbox\n\n' "$i"
    printf '> A quote in section %d that runs on for a while so it wraps.\n\n' "$i"
    printf '```ruby\ndef section_%d\n  (1..10).sum\nend\n```\n\n' "$i"
    printf 'A closing paragraph for section %d, again long enough to wrap at the default window width, followed by a blank line before the next heading.\n\n' "$i"
  done > "$note_file"
  echo "long note: $(wc -l < "$note_file") lines, $(wc -w < "$note_file") words, written to $note_file"

  local body
  body="$(jq -Rs '{title: "Perf long note", body: .}' "$note_file")"
  if curl -fsS "${headers[@]}" -X POST "$url/api/v1/pages" -d "$body" -o /dev/null; then
    echo "created note \"Perf long note\""
  else
    echo "could not create the note through the API; paste $note_file into a new note by hand"
  fi
  if curl -fsS "${headers[@]}" -X POST "$url/api/v1/pages" -o /dev/null \
    -d '{"title":"Perf short note","body":"A short note.\n\nIt has a few lines of text so typing has somewhere to go.\n\nThe last line ends here.\n"}'; then
    echo "created note \"Perf short note\""
  fi

  local project
  project="$(curl -fsS "${headers[@]}" -X POST "$url/api/v1/projects" -d '{"name":"Perf fixtures","color":"blue"}' | jq -r .id)"
  echo "created project \"Perf fixtures\" ($project); adding $tasks tasks"
  for i in $(seq 1 "$tasks"); do
    jq -nc --arg t "Perf task $i: a task title of typical length" --arg p "$project" --argjson n "$i" \
      '{title: $t, project_id: $p, duration_minutes: (15 * (1 + $n % 4)), priority: ($n % 4)}' |
      curl -fsS "${headers[@]}" -X POST "$url/api/v1/tasks" -d @- -o /dev/null
    [ $((i % 100)) -ne 0 ] || echo "  $i"
  done
  echo "done. Delete the project and notes afterwards if this was a real workspace."
}

case "${1:-help}" in
  client) shift; cmd_client "$@" ;;
  launch) shift; cmd_launch "$@" ;;
  profile) shift; cmd_profile "$@" ;;
  headless) shift; cmd_headless "$@" ;;
  type) shift; cmd_type "$@" ;;
  scroll) shift; cmd_scroll "$@" ;;
  rss) shift; cmd_rss "$@" ;;
  fixtures) shift; cmd_fixtures "$@" ;;
  -h|--help|help) awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0" ;;
  *) die "unknown command $1 (run: $0 help)" ;;
esac
