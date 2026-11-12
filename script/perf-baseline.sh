#!/usr/bin/env bash
# Performance baseline for the desktop client (docs/rewrite/performance-baseline.md).
#
#   script/perf-baseline.sh client [binary]     cold start and idle memory, then manual steps
#   script/perf-baseline.sh rss <pid>           memory of a process and all its descendants
#   script/perf-baseline.sh fixtures <url> <token> [account_id]
#                                               long note and long task list via the API
#   script/perf-baseline.sh record <file.mp4>   record the app window at 60 fps (wf-recorder)
#   script/perf-baseline.sh frames <video>      repeated frames in a scroll recording
#   script/perf-baseline.sh manual              print the typing and scrolling steps
#
# Environment: RUNS (default 3), IDLE_SECONDS (default 30), POLL_MS (default 10).
# Needs Hyprland (hyprctl), jq and curl.

if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEFAULT_BINARY="$ROOT/clients/app/src-tauri/target/release/aquamarine"
RUNS="${RUNS:-3}"
IDLE_SECONDS="${IDLE_SECONDS:-30}"
POLL_MS="${POLL_MS:-10}"

die() { echo "error: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed"; }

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
# the better figure for "memory this app uses".
tree_memory() {
  local root="$1" pid name rss pss total_rss=0 total_pss=0
  printf '%-8s %-28s %10s %10s\n' PID PROCESS RSS_MB PSS_MB
  for pid in $(descendants "$root"); do
    name="$(cat "/proc/$pid/comm" 2>/dev/null)" || continue
    rss="$(awk '/^VmRSS:/ {print $2}' "/proc/$pid/status" 2>/dev/null || true)"
    pss="$(awk '/^Pss:/ {print $2}' "/proc/$pid/smaps_rollup" 2>/dev/null || true)"
    rss="${rss:-0}"; pss="${pss:-0}"
    total_rss=$((total_rss + rss)); total_pss=$((total_pss + pss))
    printf '%-8s %-28s %10.1f %10.1f\n' "$pid" "$name" "$(echo "$rss/1024" | bc -l)" "$(echo "$pss/1024" | bc -l)"
  done
  printf '%-37s %10.1f %10.1f\n' TOTAL "$(echo "$total_rss/1024" | bc -l)" "$(echo "$total_pss/1024" | bc -l)"
}

now_ms() { local t="$EPOCHREALTIME"; echo $(( ${t%.*} * 1000 + 10#${t#*.} / 1000 )); }

window_mapped() {
  hyprctl -j clients 2>/dev/null | jq -e --argjson pid "$1" 'any(.[]; .pid == $pid and .mapped)' >/dev/null
}

APP_PID=""
APP_PIDS=""
stop_app() {
  [ -n "$APP_PID" ] || return 0
  APP_PIDS="$(descendants "$APP_PID" | tr '\n' ' ')"
  kill -TERM "$APP_PID" 2>/dev/null || true
  local i
  for i in $(seq 1 50); do
    kill -0 "$APP_PID" 2>/dev/null || break
    sleep 0.1
  done
  # shellcheck disable=SC2086
  kill -KILL $APP_PIDS 2>/dev/null || true
  wait "$APP_PID" 2>/dev/null || true
  APP_PID=""
}
trap stop_app EXIT
trap 'stop_app; exit 130' INT TERM

median() { sort -n | awk '{a[NR]=$1} END {if (NR==0) exit; print (NR%2) ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2}'; }

cmd_client() {
  local binary="${1:-$DEFAULT_BINARY}"
  need hyprctl; need jq; need bc
  [ -x "$binary" ] || die "no binary at $binary (build it: cd clients/app && pnpm tauri build --no-bundle)"
  [ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ] || die "run this inside the Hyprland session"
  if pgrep -x aquamarine >/dev/null; then
    die "an aquamarine process is already running (pid $(pgrep -x aquamarine | tr '\n' ' ')); quit it first"
  fi

  local log_dir
  log_dir="$(mktemp -d "${TMPDIR:-/tmp}/aquamarine-perf.XXXXXX")"
  echo "binary:  $binary"
  echo "runs:    $RUNS, idle ${IDLE_SECONDS}s each, window poll every ${POLL_MS}ms"
  echo "logs:    $log_dir"
  echo "Leave the mouse and keyboard alone until the runs finish."
  echo

  local run start mapped elapsed starts=() pss_totals=() rss_totals=() poll_s
  poll_s="$(echo "$POLL_MS/1000" | bc -l)"
  for run in $(seq 1 "$RUNS"); do
    start="$(now_ms)"
    "$binary" >"$log_dir/run$run.log" 2>&1 &
    APP_PID=$!
    mapped=""
    while kill -0 "$APP_PID" 2>/dev/null; do
      if window_mapped "$APP_PID"; then mapped="$(now_ms)"; break; fi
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
  echo "  idle PSS total, MB:          ${pss_totals[*]}  median $(printf '%s\n' "${pss_totals[@]}" | median)"
  echo "  The first run is the closest to a cold start; later runs start with the binary in the page cache."
  echo
  cmd_manual "$binary"
}

cmd_rss() {
  [ -n "${1:-}" ] || die "usage: $0 rss <pid>"
  need bc
  [ -d "/proc/$1" ] || die "no process $1"
  tree_memory "$1"
}

# A long note (3000 lines, about 18 000 words of mixed Markdown) and a long task list in
# its own project. The note is also written to a local file, to paste by
# hand into a workspace whose notes are end-to-end encrypted.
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

  local project
  project="$(curl -fsS "${headers[@]}" -X POST "$url/api/v1/projects" -d '{"name":"Perf fixtures","color":"blue"}' | jq -r .id)"
  echo "created project \"Perf fixtures\" ($project); adding $tasks tasks"
  for i in $(seq 1 "$tasks"); do
    jq -nc --arg t "Perf task $i: a task title of typical length" --arg p "$project" --argjson n "$i" \
      '{title: $t, project_id: $p, duration_minutes: (15 * (1 + $n % 4)), priority: ($n % 4)}' |
      curl -fsS "${headers[@]}" -X POST "$url/api/v1/tasks" -d @- -o /dev/null
    [ $((i % 100)) -ne 0 ] || echo "  $i"
  done
  echo "done. Delete the project and note afterwards if this was a real workspace."
}

# Records the running app's window at 60 fps until Ctrl+C.
cmd_record() {
  local out="${1:-}" pid geometry
  [ -n "$out" ] || die "usage: $0 record <output.mp4>"
  need wf-recorder; need hyprctl; need jq
  pid="$(pgrep -x aquamarine | head -n1)" || die "the app is not running"
  geometry="$(hyprctl -j clients | jq -r --argjson pid "$pid" \
    'first(.[] | select(.pid == $pid and .mapped)) | "\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])"')"
  [ -n "$geometry" ] || die "no window for pid $pid"
  echo "recording $geometry to $out; Ctrl+C to stop"
  wf-recorder -r 60 -g "$geometry" -f "$out" || true
}

# Repeated frames in a screen recording, counted only between the first and
# last frame that changed, so the still frames before and after a scroll do
# not count. mpdecimate with these thresholds drops only frames with no
# visible change from the previous one.
cmd_frames() {
  local video="${1:-}"
  [ -f "$video" ] || die "usage: $0 frames <video>"
  need ffmpeg
  ffmpeg -nostdin -i "$video" -vf mpdecimate=hi=64:lo=64:frac=0 -loglevel debug -f null - 2>&1 |
    awk '
      / keep pts:/ || / drop pts:/ {
        match($0, /pts_time:[0-9.]+/); t = substr($0, RSTART + 9, RLENGTH - 9) + 0
        n++; kind[n] = ($0 ~ / keep pts:/) ? "keep" : "drop"; time[n] = t
      }
      END {
        first = 0; last = 0
        for (i = 2; i <= n; i++) if (kind[i] == "keep") { if (!first) first = i; last = i }
        if (!first) { print "no movement found"; exit 1 }
        frames = last - first + 1; drops = 0; stall = 0; prev = time[first]
        for (i = first; i <= last; i++) {
          if (kind[i] == "drop") drops++
          else { if (time[i] - prev > stall) stall = time[i] - prev; prev = time[i] }
        }
        printf "moving from %.2fs to %.2fs: %d frames, %d repeated (%.1f%%), longest gap between changed frames %.0f ms\n",
          time[first], time[last], frames, drops, 100 * drops / frames, stall * 1000
      }'
}

cmd_manual() {
  local binary="${1:-$DEFAULT_BINARY}"
  cat <<EOF
Manual measures
===============

Setup: sign in to a workspace that has the fixtures from
  $0 fixtures <server url> <token>
(a token comes from Settings > Devices). Keep the window at its default
size (1100x740) on the laptop screen. Start the app with:
  $binary

1. Typing latency in a long note
   Open "Perf long note" and put the cursor at the very end.
   a) Per-key latency: film the keyboard and screen together with a phone in
      slow motion (240 fps if it has it). Press one letter key 10 times, about
      a second apart. Step through the video frame by frame; for each press,
      count the frames from the key reaching the bottom to the letter
      appearing. Latency = frames / fps (at 240 fps one frame is 4.2 ms).
      Record the median and the worst of the 10.
   b) Repeat with the cursor at the start of the note, and in a short note,
      to see whether note length matters.
   c) Repeat once in gnome-text-editor, opening the Markdown file that the
      fixtures command wrote, with the cursor at the end. That is
      the keyboard and display latency of this machine, which no app can
      go below.

2. Scrolling a long task list
   Open the "Perf fixtures" project (500 tasks).
   a) Install a recorder once: sudo dnf install wf-recorder
   b) Record the app window while scrolling:
        $0 record /tmp/scroll.mp4
      Scroll from top to bottom with the touchpad at a steady speed for
      about 5 seconds, then stop the recorder with Ctrl+C in the terminal.
   c) Count the frames that did not change while the list was moving:
        $0 frames /tmp/scroll.mp4
      Record the repeated-frame share and the longest stall. Do three
      recordings and keep the median. Note whether blank rows or
      late-loading content show during the scroll.

3. Write the numbers into docs/rewrite/performance-baseline.md.
EOF
}

case "${1:-client}" in
  client) shift || true; cmd_client "$@" ;;
  rss) shift; cmd_rss "$@" ;;
  fixtures) shift; cmd_fixtures "$@" ;;
  record) shift; cmd_record "$@" ;;
  frames) shift; cmd_frames "$@" ;;
  manual) shift; cmd_manual "$@" ;;
  -h|--help|help) sed -n '2,14p' "$0" ;;
  *) die "unknown command $1 (client, rss, fixtures, record, frames, manual)" ;;
esac
