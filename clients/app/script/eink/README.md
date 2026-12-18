# Testing for the Supernote without one

There is no Supernote emulator. Ratta publishes none, and Chauvet (Android 11 on a Rockchip RK3566) is an ARM firmware for one board: no community project boots it in QEMU or the Android emulator. The two setups here stand in for parts of the device. Neither replaces the Nomad for anything about the panel or the pen.

## Option 1: old Chromium at the Nomad's size

`old-chromium.mjs` loads a page in a desktop Chromium of a chosen major version, at 749 × 998 CSS px and a device pixel ratio of 1.875 (the Nomad's 1404 × 1872 panel at density 300, as adb reports it; `nomad.mjs` holds the size), with touch emulation, `prefers-reduced-motion` not set, and an Android WebView user agent. It prints the engine's version, `CSS.supports` and `matchMedia` results, page errors and the number of running animations, and saves `color.png` and `eink.png` (grey, 16 levels).

The pixel ratio is set with `--force-device-scale-factor`, so the page gets it as zoom, as in the Nomad's WebView (`getComputedStyle(document.documentElement).zoom` is 1.875 there). Emulating it over the DevTools protocol instead draws small SVGs differently. That hid the bug in which every canvas stroke drew 2/1.875 too large.

```sh
systemd-run --user --wait --collect --pipe --same-dir --slice=aquamarine-agents.slice \
  -p MemoryMax=2G -p MemorySwapMax=0 -p Nice=19 -E PATH=/usr/bin:/bin \
  node script/eink/old-chromium.mjs 111 --url https://is.underwhelm.ing/ --out /tmp/eink-111
```

The first run of a version downloads its Chromium snapshot (about 150 MB) into `~/.cache/aquamarine-eink/chromium/`. `--wait` prints the memory peak at the end.

To check the app signed in, use a state folder of your own so the shared drive session is left alone:

```sh
export XDG_STATE_HOME=$HOME/.cache/aquamarine-eink/drive-state AQUAMARINE_DRIVE_BIND=127.0.0.1:3975
../../script/drive-server &              # needs the server binary built, see that script
node script/drive.mjs seed --long
pnpm build                               # through the vitest flock
python3 -m http.server 47813 --bind 127.0.0.1 --directory dist &
node script/eink/old-chromium.mjs 111 --session --url 'http://127.0.0.1:47813/#/today'
```

Stop both servers afterwards. `--size` and `--dpr` change the viewport. At 749 CSS px the app uses its phone layout, with the bottom bar.

Measured on 2026-12-16 against a build of main at e68e9d32 (with `public/browser_check.js`):

| Version | Screen | Memory peak | Result |
|---|---|---|---|
| 108 | Signed out | 506 MB | The too-old screen: "This browser is too old for Aquamarine. It needs Chrome 111, Safari 16.4 or Firefox 128, or newer; this one is Chrome 108.", then the user agent and each check (`color-mix()`: no, `:has()`: yes). No page errors. |
| 111 | Signed out | 630 MB | Sign-in screen. `color-mix()`, `:has()`, `@container`, `dvh` supported; `field-sizing` not (the app has a fallback). `hover: none` and `pointer: coarse` match. No page errors. |
| 111 | Today, seeded workspace | 525 MB | Today renders with tasks, the time zone notice and the bottom bar. No page errors, no running animations after six seconds. |
| 111 | Long note | 311 MB | The note renders in the editor. No page errors. |

The peaks are the unit's, so they include page cache and are upper bounds. A cached run against the public home page peaked at 271 MB. The first run of a version also counts its download and unzip.

## The e-ink look in a check

The e-ink look, motion and bold text are settings of one device, kept in `localStorage` (`src/eink.ts`):

| Key | Value that turns it on |
|---|---|
| `aquamarine.eink-look` | `eink` |
| `aquamarine.motion` | `off` |
| `aquamarine.bold-text` | `on` |

Set them in the browser's console and reload, or let a script do it:

- `node script/drive.mjs --size 749x998 --dpr 1.875 --touch eink go today screenshot /tmp/eink-today.png`: the `eink` step sets the first two keys and reloads; from then on each screenshot is drawn in 16 greys, and each `go` and `screenshot` fails if an animation is still running a second later. Use 960x1280 for the Manta.
- `node script/widget-sweep.mjs screens --eink`: every screen in the e-ink look at both Supernote sizes and in a 1396 × 468 desktop window, failing on text that overflows or a box that scrolls sideways. `node script/widget-sweep.mjs --eink --kinds calendar-screen,today --shots <dir>` puts screens and widgets in tiles in the same look.

Inside a systemd scope with `MemoryMax`, set `TMPDIR` to a folder on disk (for example `TMPDIR=$HOME/.cache/eink-tmp`) for drive.mjs and widget-sweep.mjs. Chromium keeps its profile in `TMPDIR`, which is `/tmp` and so tmpfs by default; tmpfs pages count against the scope as shared memory, and a reload (as the `eink` step does) grew it past 4 GB, which got the whole scope killed.

- `node script/eink/old-chromium.mjs 111 --session --eink --url 'http://127.0.0.1:47813/#/today'`: the same look in Chromium 111, as in Option 1.

## Option 2: the Android emulator shaped like a Nomad

Use Option 1 for e-ink checks. The emulator needs four to ten times the memory and adds only Android's own WebView and, with an x86_64 build of the app, the Kotlin bridge.

`emulator.sh` runs the Android 11 AOSP image (API 30, x86_64, no Google APIs) at 1404 × 1872 and 320 dpi, with no window, no snapshot and no audio, under a transient user unit capped at 4 GB. It can replace the system WebView with any version AOSP published as a prebuilt (`emulator.sh webviews` lists them; 109.0.5414.123 is the last below 111 and 113.0.5672.136 the first above). Without a version the image keeps its own WebView, 83.0.4103.120, which is far below the app's minimum. Only the image's own WebView has been booted so far; the swap to another version (`start <version>`: root, remount, replace the APK on /system, reboot) has not been run to the end.

```sh
script/eink/emulator.sh setup
script/eink/emulator.sh start 113.0.5672.136
script/eink/emulator.sh open https://is.underwhelm.ing/
script/eink/emulator.sh shot /tmp/nomad.png
script/eink/emulator.sh ram
script/eink/emulator.sh stop
```

`open` loads a page in the image's WebView shell, which runs the system WebView. `start` refuses to run with less than 12 GB available. The image is x86_64, so the release APK (arm64 only) does not install on it. Testing the app and its Kotlin bridge here would need an x86_64 debug APK (`pnpm tauri android build --debug --apk --target x86_64`, `emulator.sh install`), which has not been built: the build is heavy, and the owner's Nomad covers the checks on the device. `grey on` turns on Android's monochrome filter for the screen, but `shot` captures the colours before that filter.

Memory, measured on 2026-12-16:

| Settings | Result |
|---|---|
| `-gpu swiftshader_indirect`, 2048 MB guest RAM, 3 GB cap | About 3.0 GB resident; killed for going over the cap within a minute of boot, twice |
| `-gpu swiftshader_indirect`, 1536 MB, 3 GB cap | About 3.0 GB resident; killed about 40 s after boot |
| `-gpu guest`, 1536 MB, 4 GB cap (the defaults) | 2.56 GB resident, then 2.61 GB about a minute after boot, with a page open in the WebView shell, then stopped. Longer runs are not measured, so the 4 GB cap may still be reached. |

`NOMAD_GPU`, `NOMAD_RAM` and `NOMAD_CAP` change these. With its own WebView (83), the image draws the public home page with gaps missing and an empty app preview, which matches what the minimum version predicts.

## What each option can and can't tell us

| Question | Old Chromium | Emulator | Needs the Nomad |
|---|---|---|---|
| Does the app's CSS and JS run on Chromium N? | Yes, desktop Chromium | Yes, an AOSP WebView of that version | Chauvet's own WebView |
| Layout at 1404 × 1872 | Yes, at an assumed DPR | Yes, at an assumed density | The real DPR and density |
| The too-old screen | Yes | Should, with WebView 109 (not run) | |
| Tauri, the Kotlin bridge, `deviceInfo()` | No | Only with an x86_64 debug build | Ratta's `Build` strings, the `eink` service |
| Grey levels | Approximation | Android's monochrome filter | The panel |
| Refresh, ghosting, latency | No | No | Yes |
| Pen pressure, eraser, side button | No | No | Yes |
| Handwriting keyboard, system sidebar gestures | No | No | Yes |
| Which WebView Chauvet ships | No | No | Yes |
