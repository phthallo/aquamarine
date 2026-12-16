#!/usr/bin/env bash
# An Android 11 emulator shaped like a Supernote Nomad (1404 x 1872), with a
# chosen AOSP WebView, for testing the real APK and its Kotlin bridge.
#
#   script/eink/emulator.sh setup                 system image and AVD
#   script/eink/emulator.sh webviews              list the WebView versions on offer
#   script/eink/emulator.sh start [<webview>]     boot, e.g. start 109.0.5414.123
#   script/eink/emulator.sh install <apk>
#   script/eink/emulator.sh grey on|off           Android's own monochrome filter
#   script/eink/emulator.sh shot <png>
#   script/eink/emulator.sh ram                   memory of the emulator's unit
#   script/eink/emulator.sh open <url>            load a page in the WebView shell
#   script/eink/emulator.sh stop
#
# The emulator runs as a transient user unit capped at 4 GB (NOMAD_CAP).
# start refuses to run with less than 12 GB available. Always finish with stop.
set -euo pipefail

SDK=${ANDROID_HOME:-$HOME/.cache/android-sdk}
AVD=aquamarine-nomad
IMAGE='system-images;android-30;default;x86_64'
UNIT=aquamarine-nomad-emulator
CACHE=$HOME/.cache/aquamarine-eink
PREBUILTS=$CACHE/aosp-webview/repo
ADB=$SDK/platform-tools/adb
DENSITY=${NOMAD_DENSITY:-320}
# With -gpu swiftshader_indirect the emulator went over a 3 GB cap and was
# killed within a minute of boot, at 2048 and at 1536 MB of guest RAM.
# Rendering in the guest at 1536 MB was at 2.6 GB resident and still rising
# a minute after boot; longer runs are not measured.
GUEST_RAM=${NOMAD_RAM:-1536}
GPU=${NOMAD_GPU:-guest}
CAP=${NOMAD_CAP:-4G}

die() { echo "emulator.sh: $*" >&2; exit 1; }

wait_boot() {
  "$ADB" start-server > /dev/null 2>&1
  until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
    systemctl --user is-active -q "$UNIT" || die "the emulator stopped: journalctl --user -u $UNIT"
    sleep 2
  done
}

# AOSP's WebView prebuilts, one commit per version. Blobs are fetched only
# for the version asked for.
prebuilts() {
  if [ ! -d "$PREBUILTS" ]; then
    mkdir -p "$(dirname "$PREBUILTS")"
    git clone -q --filter=blob:none --no-checkout https://android.googlesource.com/platform/external/chromium-webview "$PREBUILTS"
  fi
}

webview_apk() {
  local version=$1 commit path out=$CACHE/aosp-webview/$1/webview.apk
  [ -f "$out" ] && { echo "$out"; return; }
  prebuilts
  commit=$(git -C "$PREBUILTS" log --all --no-merges --format='%h %s' | grep -E "Integration Request - ${version//./\\.}\$" | grep -v Revert | tail -1 | cut -d' ' -f1)
  [ -n "$commit" ] || die "no AOSP WebView $version; see: emulator.sh webviews"
  path=$(git -C "$PREBUILTS" ls-tree -r --name-only "$commit" | grep -E '(^|/)x86_64/webview\.apk$' | head -1)
  [ -n "$path" ] || die "WebView $version has no x86_64 build"
  mkdir -p "$(dirname "$out")"
  git -C "$PREBUILTS" show "$commit:$path" > "$out"
  echo "$out"
}

case ${1:-} in
  setup)
    { yes || true; } | "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" "$IMAGE" emulator platform-tools > /dev/null 2>&1
    echo no | "$SDK/cmdline-tools/latest/bin/avdmanager" create avd -f -n "$AVD" -k "$IMAGE" > /dev/null
    config=$HOME/.android/avd/$AVD.avd/config.ini
    sed -i '/^hw\.lcd\.\(width\|height\|density\)=/d;/^hw\.ramSize=/d;/^hw\.keyboard=/d;/^disk\.dataPartition\.size=/d' "$config"
    printf 'hw.lcd.width=1404\nhw.lcd.height=1872\nhw.lcd.density=%s\nhw.ramSize=%s\nhw.keyboard=yes\ndisk.dataPartition.size=4G\n' "$DENSITY" "$GUEST_RAM" >> "$config"
    echo "AVD $AVD ready"
    ;;
  webviews)
    prebuilts
    git -C "$PREBUILTS" log --all --no-merges --format='%s' | grep -v Revert | grep -oE 'Integration Request - [0-9.]+$' | cut -d' ' -f4 | sort -uV
    ;;
  start)
    avail=$(awk '/^MemAvailable:/ {print int($2 / 1048576)}' /proc/meminfo)
    [ "$avail" -ge 12 ] || die "only ${avail} GB available; the emulator needs 12"
    systemctl --user is-active -q "$UNIT" && die "already running; stop it first"
    writable=()
    [ -n "${2:-}" ] && { apk=$(webview_apk "$2"); writable=(-writable-system); }
    systemd-run --user -q --unit="$UNIT" --slice=aquamarine-agents.slice -p MemoryMax="$CAP" -p MemorySwapMax=0 \
      "$SDK/emulator/emulator" -avd "$AVD" -no-window -no-snapshot -no-audio -no-boot-anim \
      -gpu "$GPU" -memory "$GUEST_RAM" "${writable[@]}"
    wait_boot
    if [ -n "${2:-}" ]; then
      # The image's WebView is a system app, so the new one replaces it on
      # /system rather than installing over it (the signing keys differ).
      "$ADB" root > /dev/null; sleep 2; "$ADB" wait-for-device
      "$ADB" remount > /dev/null 2>&1 || { "$ADB" disable-verity > /dev/null; "$ADB" reboot; wait_boot; "$ADB" root > /dev/null; sleep 2; "$ADB" wait-for-device; "$ADB" remount > /dev/null; }
      target=$("$ADB" shell pm path com.android.webview | tr -d '\r' | sed -n 's/^package://p' | head -1)
      [ -n "$target" ] || die "the image has no com.android.webview"
      "$ADB" push "$apk" "$target" > /dev/null
      "$ADB" shell rm -rf /data/app/*com.android.webview* /data/dalvik-cache/x86_64/*webview* 2>/dev/null || true
      "$ADB" reboot; wait_boot
    fi
    "$ADB" shell dumpsys webviewupdate | grep -m1 'Current WebView package' | tr -d '\r'
    ;;
  install)
    [ -f "${2:-}" ] || die "usage: emulator.sh install <apk>"
    "$ADB" install -r "$2"
    ;;
  grey)
    on=$([ "${2:-on}" = on ] && echo 1 || echo 0)
    "$ADB" shell settings put secure accessibility_display_daltonizer 0
    "$ADB" shell settings put secure accessibility_display_daltonizer_enabled "$on"
    ;;
  open)
    [ -n "${2:-}" ] || die "usage: emulator.sh open <url>"
    "$ADB" shell am start -n org.chromium.webview_shell/.WebViewBrowserActivity -d "$2" > /dev/null
    ;;
  shot)
    [ -n "${2:-}" ] || die "usage: emulator.sh shot <png>"
    "$ADB" exec-out screencap -p > "$2"
    ;;
  ram)
    # The unit's MemoryCurrent counts page cache, which fills up to the cap,
    # so this prints the process's resident memory and the unit's anon and
    # shmem instead.
    systemctl --user is-active -q "$UNIT" || die "not running"
    group=/sys/fs/cgroup$(systemctl --user show "$UNIT" -p ControlGroup --value)
    for pid in $(cat "$group/cgroup.procs"); do
      ps -o rss=,comm= -p "$pid" | awk '{ printf "%s RSS %.0f MB\n", $2, $1 / 1024 }'
    done
    awk '$1 == "anon" || $1 == "shmem" || $1 == "file" { printf "unit %s %.0f MB\n", $1, $2 / 1048576 }' "$group/memory.stat"
    ;;
  stop)
    "$ADB" emu kill > /dev/null 2>&1 || true
    sleep 3
    systemctl --user stop "$UNIT" 2>/dev/null || true
    systemctl --user reset-failed "$UNIT" 2>/dev/null || true
    ;;
  *)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
