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

**Cold start.** The script starts the binary and polls `hyprctl -j clients`
every 10 ms until a mapped window with the app's pid appears. The figure is
the time from launching the process to that window being mapped. It does not
include the web view loading and painting the UI, so a blank window counts
as started. The script runs three times; the first run is the closest to a
cold start, and later runs find the binary in the page cache.

**Idle memory.** After the window maps, the script waits 30 s without input
and then reads memory.

**Typing latency.** Measured by hand with a slow-motion phone video (240 fps)
of the keyboard and screen: frames from the key bottoming out to the letter
appearing, at the end of a 3000-line note. The video includes keyboard scan
and display latency, which no app can remove, so the same measurement is
taken in GNOME Text Editor (a native GTK app) as the floor for this machine.

**Scrolling.** Measured by hand: `script/perf-baseline.sh record <file.mp4>`
records the app window with `wf-recorder` at 60 fps while the owner scrolls a
500-task project with the touchpad, then
`script/perf-baseline.sh frames <video>` counts frames that did not change
while the list was moving, and the longest gap between changed frames.

**Fixtures.** `script/perf-baseline.sh fixtures <server url> <token>` creates
a note "Perf long note" (3000 lines, about 18 000 words of headings, lists,
quotes and code blocks) and a project "Perf fixtures" with 500 tasks. If the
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

### Client (to be measured by the owner)

Run `script/perf-baseline.sh` from the repo root in the Hyprland session,
signed in to a workspace that has the fixtures, with the app on its default
view.

| Measure | Run 1 | Run 2 | Run 3 | Median |
|---|---|---|---|---|
| Start to window mapped (ms) | | | | |
| Idle RSS total, 30 s (MB) | | | | |
| Idle PSS total, 30 s (MB) | | | | |

| Measure | Median | Worst |
|---|---|---|
| Typing latency, end of long note (ms) | | |
| Typing latency, start of long note (ms) | | |
| Typing latency, short note (ms) | | |
| Typing latency, native GTK editor floor (ms) | | |

| Measure | Value |
|---|---|
| Scrolling 500 tasks: repeated frames (median of 3) | |
| Scrolling 500 tasks: longest gap between changed frames | |
| Blank rows or late content while scrolling (yes/no) | |

## Proposed targets

These are proposals. They are finalised once the client numbers are in.

| Measure | Proposed target |
|---|---|
| Client idle PSS | At most a third of the Tauri baseline, and under 150 MB |
| Client start to window mapped | No slower than the Tauri baseline, and under 300 ms on a warm start |
| Client start to first painted screen | Under 500 ms on a warm start (Slint draws the first frame itself, so this can be measured from the app in Phase 1) |
| Typing latency | Median within 8 ms (half a frame at 60 Hz) of the native editor floor, at any position in the long note |
| Scrolling 500 tasks | Under 1% repeated frames, no gap over 50 ms, no blank rows |
| Server idle PSS, with the job runner | Under 60 MB for the axum process including its job runner, against 362 MB idle for Rails and Solid Queue |
| Server PSS after the request load above | Under 100 MB, against 547 MB for Rails |

The Slint web app's wasm download size gets its own target in Phase 1, once
the first wasm spike shows what Slint, the kit and `aquamarine-core` cost. For
reference, the current frontend's JavaScript and CSS are 604 KiB gzipped.
