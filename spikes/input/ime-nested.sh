#!/bin/bash
# IME run inside a nested Hyprland with its own seat: the spike window and the
# scripted input method (im-client) both connect to the nested socket, so
# nothing typed can reach the windows of the running session.
# Usage: ime-nested.sh <cargo-target-dir> <out-dir>
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
BIN=$1/debug
OUT=$2
mkdir -p "$OUT"

OWNER_SIG=$HYPRLAND_INSTANCE_SIGNATURE
PREV=$(hyprctl activewindow -j | python3 -c 'import json,sys; print(json.load(sys.stdin).get("address",""))')
NSIG=""
NPID=""
cleanup() {
  [ -n "$NSIG" ] && hyprctl -i "$NSIG" dispatch exit >/dev/null 2>&1
  sleep 0.5
  [ -n "$NPID" ] && kill "$NPID" 2>/dev/null
  [ -n "$PREV" ] && HYPRLAND_INSTANCE_SIGNATURE=$OWNER_SIG hyprctl dispatch focuswindow "address:$PREV" >/dev/null
}
trap cleanup EXIT

env -u HYPRLAND_INSTANCE_SIGNATURE Hyprland -c "$HERE/nested.conf" > "$OUT/hyprland.log" 2>&1 &
NPID=$!
NINFO=""
for _ in $(seq 1 50); do
  NINFO=$(hyprctl instances -j | python3 -c '
import json, sys
for i in json.load(sys.stdin):
    if i["instance"] != sys.argv[1]:
        print(i["instance"], i["wl_socket"]); break' "$OWNER_SIG")
  [ -n "$NINFO" ] && break
  sleep 0.2
done
[ -z "$NINFO" ] && { echo "nested Hyprland did not start"; exit 1; }
NSIG=$(echo "$NINFO" | cut -d' ' -f1)
export HYPRLAND_INSTANCE_SIGNATURE=$NSIG
export WAYLAND_DISPLAY=$(echo "$NINFO" | cut -d' ' -f2)
sleep 1

SLINT_BACKEND=winit-femtovg "$BIN/input-spike" ime > "$OUT/app.log" 2>&1 &
INFO=""
for _ in $(seq 1 50); do
  INFO=$(hyprctl clients -j | python3 -c '
import json, sys
for c in json.load(sys.stdin):
    if c["title"] == "Aquamarine input spike":
        print(c["address"], "%d,%d %dx%d" % (c["at"][0], c["at"][1], c["size"][0], c["size"][1])); break')
  [ -n "$INFO" ] && break
  sleep 0.2
done
[ -z "$INFO" ] && { echo "spike window did not appear"; exit 1; }
ADDR=$(echo "$INFO" | cut -d' ' -f1)
sleep 0.5
timeout 25 "$BIN/im-client" "$OUT" "$(echo "$INFO" | cut -d' ' -f2-3)" "$ADDR" > "$OUT/im.log" 2>&1
echo "im-client exit $?"
hyprctl dispatch closewindow "address:$ADDR" >/dev/null
sleep 0.5
grep -v 'content_type\|text_change_cause' "$OUT/im.log"
cat "$OUT/app.log"
