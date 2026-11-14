# Performance baseline

Phase 0 of the [Rust and Slint rewrite](../rust-slint-rewrite.md). This file
records how the current SolidJS + Tauri client and the Rails server perform,
and the target each measure has to meet before the rewrite is finished. The
targets are checked at the end of every later phase.

The earlier figure of about 780 MB for the client came from a debug build in
dev mode. It is not part of this baseline.

## Machine

| | |
|---|---|
| CPU | AMD Ryzen 5 7640U (6 cores, 12 threads, 3.5 GHz max), Radeon 760M graphics |
| RAM | 30 GiB |
| OS | Fedora 43, kernel 7.0.10-101.fc43.x86_64 |
| Desktop | Hyprland 0.55.2 (Wayland) |
| Display | 2256x1504 at 60 Hz, scale 1.33 |
| WebKitGTK | webkit2gtk4.1 2.54.2 |
| Ruby | 3.4.8, Puma 8.0.2, Solid Queue 1.7.0 |
| Postgres | `aquamarine-pg` container |

## Build

Client, from `clients/app` at commit `1d5026a`:

```
pnpm install --frozen-lockfile
CARGO_BUILD_JOBS=4 pnpm tauri build --no-bundle
```

This is the release profile in `src-tauri/Cargo.toml` (`opt-level = "s"`,
LTO, one codegen unit, stripped). The build took 6 min 1 s and produced
`src-tauri/target/release/aquamarine`, 8.2 MB. The frontend bundle in
`clients/app/dist` is 1.9 MB on disk, and its JavaScript and CSS come to
604 KiB gzipped.

## Method

`script/perf-baseline.sh` takes the client measurements. Run
`script/perf-baseline.sh help` for its commands.

**Memory.** The script sums memory over a process and all its descendants,
found by walking parent pids in `/proc`. For the client this covers the app
process plus the WebKit web, network and helper processes. It reports two
totals:

- RSS, which counts a shared page once in every process that maps it. Forked
  processes (Puma and Solid Queue, WebKit helpers) share many pages, so the
  RSS sum overstates real use.
- PSS (from `/proc/<pid>/smaps_rollup`), which splits each shared page
  between the processes sharing it. The PSS total is the memory the app adds
  to the machine. **Targets use PSS**, and RSS is recorded for comparison
  with the earlier figure.

The release client turns off `PR_SET_DUMPABLE` (`src-tauri/src/memory.rs`),
which makes the kernel refuse its `smaps_rollup` to the same user, so its PSS
cannot be read. The script starts the app with `LD_PRELOAD` set to
`script/perf-probe/keep-dumpable.c`, which ignores that one `prctl` call and
changes nothing else. A process whose PSS still cannot be read shows `n/a`,
not 0. The table also shows swapped-out memory and the kernel's memory
pressure (`/proc/pressure/memory`). Neither RSS nor PSS counts swapped or
reclaimed pages, so a run taken under memory pressure reads low and does not
count.

**Isolation.** The measured app never touches the owner's profile or
keyring. The script sets `HOME` and `XDG_DATA_HOME`, `XDG_CONFIG_HOME` and
`XDG_CACHE_HOME` to a separate profile directory (`PROFILE`, by default a
new empty one per run) and runs the app under `dbus-run-session` with
`script/perf-probe/private-bus.conf`. That bus has no service directories,
so no secret service can start on it, and the client keeps its device key
in a file inside the profile. `script/perf-baseline.sh profile` writes
a signed-in profile for a test server. `script/perf-baseline.sh headless`
creates a 60 Hz output with no screen at the laptop's resolution and scale,
so with `WORKSPACE` set the measured window renders normally without
covering the owner's screen.

**Nested compositor.** The client results from 2026-11-12 were taken in a
second Hyprland running as a window inside the owner's session, so no key
or frame of the measurement touched the owner's own seat. The nested
instance was started from the owner's Hyprland onto a headless output, with
its own private bus, and every script command was run with that instance's
`HYPRLAND_INSTANCE_SIGNATURE` and `WAYLAND_DISPLAY`:

```
hyprctl output create headless PERFNEST   # 2560x1600@60, workspace 6
hyprctl dispatch exec '[workspace 6 silent; float; size 2256 1504; move 0 0] \
  env -u HYPRLAND_INSTANCE_SIGNATURE HYPRLAND_NO_SD_VARS=1 HYPRLAND_NO_SD_NOTIFY=1 \
  dbus-run-session --config-file=script/perf-probe/private-bus.conf -- Hyprland -c nested.conf'
```

`nested.conf` sets `monitor = , 2256x1504@60, 0x0, 1.33` (the laptop's
resolution and scale), turns off Xwayland, animations, the logo and the
splash, and nothing else. The app's window was 1100x740 (1463x984 buffer
pixels), as before. Afterwards:
`hyprctl -i <nested signature> dispatch exit` and
`hyprctl output remove PERFNEST`.

**Cold start.** The script starts the app through `hyprctl dispatch exec`,
so window rules place it, and polls `hyprctl -j clients` every 10 ms until a
mapped window with the app's pid appears. The figure is the time from the
exec request to that window being mapped. That includes starting
`dbus-run-session`, about 10 ms. It does not include the web view loading
and painting the UI, so a blank window counts as started.

**Idle memory.** After the window maps, the script waits 30 s without input
and then reads memory, with the app signed in and showing Today.

**Typing latency.** `script/perf-baseline.sh type` runs
`script/perf-probe/perf-probe.c`. It sends keys with Hyprland's
`sendshortcut` dispatcher, which delivers the key to one window by address.
It moves keyboard focus to that window for the key and back, which a text
editor's caret survives (see Scrolling for where it does not). Since
2026-11-12 it runs against the nested compositor above, never the owner's
session. Frames come from
`hyprland-toplevel-export-v1`, captured back to back, so the compositor draws
at 60 Hz. Each press is sent at a random time in the refresh cycle, 300 to
600 ms after the previous change. The probe waits for the first frame whose
change in the editor area is at least 6 px wide, which a typed or deleted
glyph is and a blinking caret is not. It types `m` and BackSpace in turn, so
the note ends as it started. Two figures come out:

- key to frame received: the time until the probe has the changed frame.
- key to compositor stamp: the same, to the frame's own timestamp. This is
  3 to 7 ms less, the cost of copying the frame to the probe.

Error bar: frames arrive every 16.7 ms, so a single press can read up to one
frame later than the app finished; medians over many presses average this
out to about ±8 ms. The figure leaves out the keyboard scan and the display's
own latency, which a native app pays too. GNOME Text Editor, a native GTK 4
app, measured the same way, is the floor for this machine.

**Scrolling.** `script/perf-baseline.sh scroll` holds a key down in effect
(Down or Page_Down at a steady rate), captures every frame, and reports how
many frames changed against what a 60 Hz display could show, the longest gap
between changed frames, and the time from each press to the next changed
frame. With a frames directory it also saves every changed frame, which
were checked for blank rows by looking for a uniform 160x160 px block in the
list area. Keys go through `sendshortcut` by default, but `sendshortcut`
moves keyboard focus to the window and back for each key, and the client
then loses focus on the task row after every press, so the list never moves
past the first row. With `PERF_PROBE_KEYS=virtual` the probe sends keys
through a `zwp_virtual_keyboard_v1` on the compositor it connects to
instead. That keyboard types into whichever window has focus, so it is only
for the nested compositor above. The 2026-11-12 scroll runs used it, with
Down at 30 presses a second for 5 s, after Down had focused the first row.
Touchpad scrolling could not be automated:
on Hyprland 0.55.2, axis events from a `zwlr_virtual_pointer_v1` scrolled
neither the client nor GNOME Text Editor, and the virtual pointer moves the
owner's own cursor, so the owner's touchpad and clicks reached the measured
window during the tries.

**Fixtures.** `script/perf-baseline.sh fixtures <server url> <token>` creates
a note "Perf long note" (3000 lines, about 18 000 words of headings, lists,
quotes and code blocks), a five-line note "Perf short note" and a project
"Perf fixtures" with 500 tasks. If the
API refuses the note, for example in a workspace whose notes are end-to-end
encrypted, the script leaves the Markdown in a temporary file to paste by
hand.

**Server.** Rails in production mode against separate databases
(`aquamarine_perf`, `aquamarine_perf_cache`, `aquamarine_perf_queue`) in
`aquamarine-pg`, started with `SOLID_QUEUE_IN_PUMA=1`, which is how the
README describes a single-server deployment. Puma runs one process with 3
threads. Solid Queue forks a supervisor, a dispatcher, a worker (3 threads)
and a scheduler for the recurring jobs. Thruster was not running.
Memory was read with `script/perf-baseline.sh rss <puma pid>`.

The server's request load was, in order:

1. The fixtures above: 500 task creations, one project and one 3000-line note.
2. 120 rounds of 16 requests each, all answered 2xx: `me`, `today`, `tasks`,
   `projects`, `pages`, `changes`, `search`, `calendar`, `notifications`,
   `routines`, `pages/daily`, one page by id, then create, update and
   complete a task.

The worker ran the two recurring jobs that came due (`Integrations::SyncAllJob`
and `RoutineReminderJob`). No other jobs were enqueued by this load.

## Results

### Server (measured 2026-11-11)

| When | RSS total | PSS total |
|---|---|---|
| Idle, 108 s after boot | 1008 MB | 362 MB |
| After fixtures and 20 rounds | 1075 MB | 518 MB |
| After 100 more rounds | 1079 MB | 537 MB |
| 60 s idle after that | 1081 MB | 547 MB |

Per process, idle after the load:

| Process | RSS | PSS |
|---|---|---|
| Puma | 274 MB | 198 MB |
| Solid Queue supervisor | 200 MB | 73 MB |
| Solid Queue dispatcher | 202 MB | 96 MB |
| Solid Queue worker | 206 MB | 104 MB |
| Solid Queue scheduler | 199 MB | 76 MB |

Postgres is not included in these figures.

### Client (measured 2026-11-12)

The release build from the Build section ran in the nested compositor (see
Method) against the server above (port 3999, the perf databases), signed in
to a throwaway profile that opens on Today. Every measured step ran under
the heavy-job lock with at least 6 GB of memory available.

**Start and idle memory**, five runs in a row with the machine otherwise
quiet (load average about 1). No run had app memory in swap, and the
kernel's "full" memory pressure was 0.00% in every run, so all five count.
Every start was warm (binary and profile in the page cache).

| Run | Start to window mapped | Idle RSS total | Idle PSS total |
|---|---|---|---|
| 1 | 312 ms | 560.4 MB | 348.0 MB |
| 2 | 305 ms | 569.7 MB | 354.3 MB |
| 3 | 294 ms | 560.8 MB | 344.2 MB |
| 4 | 289 ms | 563.6 MB | 351.0 MB |
| 5 | 290 ms | 563.1 MB | 346.2 MB |
| **Median** | **294 ms** | **563.1 MB** | **348.0 MB** |

Per process, median of the five runs:

| Process | RSS | PSS |
|---|---|---|
| aquamarine (Rust and GTK) | 180.0 MB | 91.8 MB |
| WebKitWebProcess | 319.9 MB | 229.8 MB |
| WebKitNetworkProcess | 63.0 MB | 26.4 MB |

Five earlier runs the same day, with other agents' browsers and Ruby
processes keeping the load average at 8 to 11 and memory pressure above
zero, gave a median of 386 ms to window mapped and 283.3 MB PSS. They do not
count. The single clean run from 2026-11-11 (468 MB PSS, on the owner's
session with swap full earlier) is also superseded.

**Typing**, 40 presses per case, `m` and BackSpace in turn, in the client's
rich editor in edit mode. "Start" is the first heading of the long note,
"end" is the last quote of section 150 (Ctrl+End puts the caret behind the
footer), "short" is the end of the short note. The floor is GNOME Text
Editor with the same files. Load average is for the run.

| Case | Editor | Load | Min | Median | p90 | Max | Median, compositor stamp |
|---|---|---|---|---|---|---|---|
| Long note, start | Client | 0.9 | 31.1 ms | 44.9 ms | 50.5 ms | 56.3 ms | 41.5 ms |
| Long note, start | Floor | 1.0 | 13.2 ms | 25.9 ms | 35.7 ms | 37.7 ms | 21.0 ms |
| Long note, end | Client | 1.5 | 22.2 ms | 40.9 ms | 55.1 ms | 61.8 ms | 36.3 ms |
| Long note, end | Floor | 9 to 11 | 16.4 ms | 29.6 ms | 36.8 ms | 43.0 ms | 23.9 ms |
| Short note | Client | 10 | 16.2 ms | 38.9 ms | 52.9 ms | 59.8 ms | 34.9 ms |
| Short note | Floor | 9 to 11 | 16.3 ms | 27.2 ms | 34.3 ms | 55.9 ms | 21.6 ms |

Min, median, p90 and max are key to frame received. The client is 19 ms
(start), 11 ms (end) and 12 ms (short) slower than the floor at the median,
about one frame. The start of the long note is the slowest case. Taken
earlier under load 2.6, it gave a median of 47.1 ms, so load moves these
figures by a few milliseconds at most.

**Scrolling the 500-task list by keyboard**, three runs of Down held at 30
presses a second for 5 s (150 presses), with the virtual keyboard.

| Run | Changed frames | Gaps over 25 ms | Longest gap | Press to next changed frame: median | p90 | max |
|---|---|---|---|---|---|---|
| 1 | 128 in 5583 ms | 96 | 666.6 ms | 21.0 ms | 68.6 ms | 196.3 ms |
| 2 | 143 in 5650 ms | 121 | 666.6 ms | 7.7 ms | 40.1 ms | 125.4 ms |
| 3 | 146 in 5284 ms | 117 | 166.5 ms | 32.2 ms | 49.8 ms | 166.3 ms |

- At 30 presses a second a moving focus ring can change at most every
  other 60 Hz frame, so most gaps of 33 ms are the key rate, not the app.
  The figures that matter are the longest gap and the press-to-frame p90.
- Blank rows: run 1 saved its 129 changed frames, and none had a uniform
  160x160 px block in the list area. A synthetic all-white frame confirmed
  the check finds one.
- The run did not reach the end of the list. In saved frames the focus ring
  went down 10 to 20 rows, then the list jumped back to the top with the
  first row focused, several times per run. The client has no handler that
  moves focus there, and pausing the perf server did not stop it. It may be
  an effect of the nested window never having focus in the owner's session,
  or a real client bug; it has not been checked on a normal desktop. The
  longest gaps may come from these jumps.
- PageDown does nothing in the task list: `listKey` in `src/keys.ts` handles
  only arrows, `j`/`k`, Home and End, and the scroll container does not take
  focus, so there is no PageDown baseline.

**Not measured:**

- Scrolling the whole 500-task list in one run, because of the focus jumps
  above.
- Touchpad (finger) scrolling, which cannot be automated here (see Method).
- Cold start from an empty page cache. Dropping caches needs root and
  affects the whole machine.
- The server was not measured again; the 2026-11-11 table above stands.

### Web build (measured 2026-11-13)

Unit W2 of `docs/web-build-plan.md`: the whole `aquamarine-app` built for
wasm32 by `script/web-build.sh` (profile `web`: `opt-level = "z"`, no LTO,
16 codegen units, one cargo job), then wasm-bindgen 0.2.130 and binaryen
133 `wasm-opt -Oz`. Slint master 85791422 (1.20.0), Rust 1.95.0. Built
once with FemtoVG (WebGL) and once with the software renderer (2D canvas);
everything else the same. The web backends are still stubs (W3 to W7), so
the page shows the gate's "Connect to your server" step. No start fonts are
loaded yet (W7). KiB = 1024 bytes, gzip `-9`, brotli `-q 11`.

| | FemtoVG | Software |
|---|---|---|
| wasm, raw / gzip / brotli | 15481.8 / 5220.6 / 3534.4 KiB | 15542.6 / 5206.0 / 3503.9 KiB |
| JS glue, raw / gzip / brotli | 98.5 / 14.1 / 11.9 KiB | 67.4 / 10.5 / 8.9 KiB |
| **Total, raw / gzip / brotli** | **15580.3 / 5234.7 / 3546.4 KiB** | **15610.0 / 5216.5 / 3512.8 KiB** |
| wasm before `wasm-opt` | 34304.8 KiB | 34319.2 KiB |
| Build wall time | 17 min 48 s (every dependency built for the profile, then 1 min 18 s of wasm-bindgen, wasm-opt and compression) | 11 min 49 s (Slint crates and the app rebuilt; dependencies reused) |
| Build peak RSS (`/usr/bin/time -v`, largest process) | 6.45 GiB | 6.35 GiB |
| First frame, median of 5 (ms from navigation start) | 493 (runs: 640, 734, 433, 459, 493) | 322 (runs: 324, 329, 320, 322, 318) |
| wasm fetched, median | 110 ms | 106 ms |
| Rust `start()` entered, median | 248 ms | 257 ms |
| App window created, median | 273 ms | 262 ms |
| wasm fetched to first frame | 383 ms | 216 ms |

First frame: five fresh headless Firefox 151 launches each (empty profile,
1280 x 800 viewport), served from 127.0.0.1 with brotli, with a fake boot
JSON and a dummy token. FemtoVG's frame is Slint's `AfterRendering`
notifier; the software renderer has no notifier, so the page marks the
first `putImageData` on the canvas, which is when that frame is drawn. Both
renders were checked by screenshot. FemtoVG's extra time is the WebGL
context and its first frame's setup; the spike saw the same (its first frame
came 85 ms after `start()`, here 245 ms).

- The size target (1.5 MiB brotli, 2 MiB gzip) is missed by 2.3x brotli
  and 2.6x gzip, inside the plan's estimate (2.5 to 4.5 MiB brotli). The
  renderer barely matters: FemtoVG adds 33 KiB brotli. The app's own
  generated code is most of the module (the spike's floor with Slint,
  FemtoVG and Inter was 1002 KiB brotli).
- Build memory fits: 6.45 GiB against rcheck's 10 GB cap, so thin LTO can
  be tried as the next size lever.
- First frame from wasm download: software 216 ms meets the spike's
  300 ms target; FemtoVG 383 ms misses it.

### Web build: owner decisions and size levers (2026-11-14)

The owner chose the software renderer, and a size target of about 3 MiB
brotli for now, to be set from the LTO measurement below: the measured
result rounded up to the next 0.25 MiB. FemtoVG is no longer built for the
web. Each build below is the software renderer through the rcheck web
variant, one cargo job, on top of `feat/rust-slint` at 5395b7f.

| `[profile.web]` | Total raw / gzip / brotli | wasm before `wasm-opt` | Wall time | Peak RSS |
|---|---|---|---|---|
| No LTO (2026-11-13, above) | 15610.0 / 5216.5 / 3512.8 KiB | 34319.2 KiB | 11 min 49 s | 6.35 GiB |
| `lto = "thin"` | 15047.8 / 5028.3 / 3442.7 KiB | 31879.6 KiB | 17 min 24 s | 6.35 GiB |
| thin + `panic = "abort"` | 15049.3 / 5028.6 / 3445.4 KiB | 31881.8 KiB | 14 min 57 s | 6.36 GiB |
| **`lto = "fat"`** | **14007.5 / 4813.1 / 3251.4 KiB** | 22353.1 KiB | 17 min 8 s | 6.35 GiB |

- `panic = "abort"` changes nothing: wasm32-unknown-unknown already aborts
  on panic (`rustc --print cfg`). The 2.7 KiB difference is the scale
  factor fix below, which landed in that build. The profile does not set it.
- Fat LTO saves 261 KiB brotli (7.4%) against no LTO, and its peak memory
  is the same as without LTO, so the web profile now uses it. The peak is
  the largest single process, from `/usr/bin/time -v`.
- Size target: 3251.4 KiB is 3.18 MiB brotli, so the target is **3.25 MiB
  brotli** for the first screen (wasm and JS glue; W7 adds the start fonts
  to the same budget). gzip, for clients without brotli, is 4.70 MiB.

First frame and frame cost on the fat LTO build, same method as above
(five fresh headless Firefox 151 launches, medians). The 2x case sets
Firefox's `layout.css.devPixelsPerPx` to 2, so the canvas really is
2560 x 1600 device pixels; Puppeteer's `deviceScaleFactor` emulation was
not used, because Firefox then reports devicePixelRatio 2 but sizes the
canvas at 1x. "Frame CPU" is the main-thread time of one animation frame
callback (layout, rasterization and `putImageData`), measured by wrapping
`requestAnimationFrame`. "Full redraw" is the median of ten viewport
resizes by one pixel, each of which repaints the whole window.

| Viewport | Device pixels | First frame | wasm fetched to first frame | First frame CPU | Full redraw CPU |
|---|---|---|---|---|---|
| 1280 x 800, 1x | 1.0 M | 329 ms | 212 ms | 32 ms | 31 ms |
| 1280 x 800, 2x | 4.1 M | 484 ms | 371 ms | 112 ms | 114 ms |
| 2560 x 1440, 1x | 3.7 M | 421 ms | 311 ms | 102 ms | 101 ms |

- A full repaint costs about 28 ms per million device pixels, so on a 2x
  laptop or a 1440p screen it takes 100 to 115 ms, under 10 frames per
  second for anything that repaints the whole window (resizing, switching
  screens). Small changes repaint only their region: the caret blink
  covers 379 x 41 pixels at 1x.
- The 300 ms first-frame target (from wasm downloaded) holds at 1x only.
- Slint's winit backend did not resize the window after the scale factor
  changed at creation, so at devicePixelRatio 2 the software renderer got a
  buffer half the window's size and panicked on the first frame.
  `crates/aquamarine-web` now sets the scale factor before sizing the
  window, and installs a panic hook that logs the message to the console.

## Targets

The targets are checked at the end of every later phase, against the
baselines in this table.

| Measure | Baseline | Target |
|---|---|---|
| Client idle PSS | 348 MB | Under 115 MB, a third of the baseline |
| Client start to window mapped, warm | 294 ms | Under 250 ms |
| Client start to first painted screen, warm | not measured (the web view paints after the window maps) | Under 500 ms; Slint draws the first frame itself, so the app can report this from Phase 1 |
| Typing latency, median | 11 to 19 ms over the floor | Within 8 ms (half a frame at 60 Hz) of GNOME Text Editor, in all three cases above |
| Scrolling 500 tasks, Down held at 30 per second | p90 40 to 69 ms press to frame, longest gap 166 to 667 ms, no blank rows seen | Focus reaches row 500; press to next changed frame p90 under 33 ms; no gap between changed frames over 50 ms; no blank rows |
| Server idle PSS, with the job runner | 362 MB | Under 60 MB for the axum process including its job runner |
| Server PSS after the request load above | 547 MB | Under 100 MB |
| Web app, download for the first screen | 604 KiB gzipped (SolidJS) | At most 3.25 MiB brotli: wasm, JS glue and any font the first screen needs (owner, 2026-11-14, from the fat LTO build above; was 1.5 MiB brotli and 2 MiB gzip from `docs/rewrite/spikes/web.md`). The CI build reports the brotli size and fails over the target. |

Rust server, measured 2026-11-14: the release build of
`crates/aquamarine-server` (one process, 13 threads, job runner in process)
against the contract database with `AQUAMARINE_ENV=test`, under
`systemd-run --user --scope -p MemoryMax=1G`, read from
`/proc/<pid>/smaps_rollup`. Idle 60 s after boot: RSS 16.2 MB, PSS 13.7 MB.
Right after one full contract run (216 cases) and again 60 s later: RSS
33.9 MB, PSS 30.9 MB. The contract run is not the Rails request load above,
and Postgres is not included. Both server targets are met.
