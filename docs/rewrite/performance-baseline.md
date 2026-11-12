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
`sendshortcut` dispatcher, which delivers the key to the window without
taking keyboard focus from whatever the owner is using. Frames come from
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
(Down or Page_Down at a steady rate through `sendshortcut`), captures every
frame, and reports how many frames changed against what a 60 Hz display
could show, the longest gap between changed frames, and the time from each
press to the next changed frame. Touchpad scrolling could not be automated:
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

### Client (measured 2026-11-11, incomplete)

The release build from the Build section ran against the server above (port
3999, the perf databases), signed in to a throwaway profile, with its window
at 1100x740 on a headless 60 Hz output at scale 1.33. The machine was in use
at the same time (browsers, an editor, other agents), with swap full for most
of the session. Measuring stopped early because the machine ran short of
memory, so some measures have one run or none.

Start and idle memory. Runs A1 to A3 ran under heavy memory pressure (the
kernel's "full" pressure averaged about 39% over 60 s, swap full); B1 ran
with pressure near 0 and no swap in use. A3 lost pages to reclaim and does
not count.

| Run | Start to window mapped | Idle RSS total | Idle PSS total | Counts |
|---|---|---|---|---|
| A1 | 382 ms | 595.0 MB | 400.7 MB | start only |
| A2 | 483 ms | 566.8 MB | 355.6 MB | start only |
| A3 | 468 ms | 261.1 MB | 224.0 MB | no |
| B1 | 409 ms | 658.4 MB | 468.0 MB | yes |
| B2 | 304 ms | stopped | stopped | start only |

- Start to window mapped: median 409 ms over the five runs (304 to 483 ms).
  Every run was warm (binary and profile in the page cache).
- Idle memory, B1, per process:

  | Process | RSS | PSS |
  |---|---|---|
  | aquamarine (Rust and GTK) | 188.3 MB | 110.8 MB |
  | WebKitWebProcess | 392.6 MB | 315.4 MB |
  | WebKitNetworkProcess | 77.4 MB | 41.9 MB |
  | Total | 658.4 MB | 468.0 MB |

  One clean run is not a median. Retake the three runs on a quiet machine
  before Phase 1 compares against this.

Typing, end of the long note (cursor at the end of the last paragraph above
the footer), 12 presses, after an exploratory warm-up. This run was not
taken under the heavy-job lock.

| Editor | n | Min | Median | p90 | Max |
|---|---|---|---|---|---|
| Client, key to frame received | 12 | 31.9 ms | 39.7 ms | 54.0 ms | 55.2 ms |
| Client, key to compositor stamp | 12 | 28.7 ms | 36.5 ms | 50.7 ms | 52.2 ms |
| GNOME Text Editor (floor), key to frame received | 12 | 10.1 ms | 26.5 ms | 65.1 ms | 69.3 ms |
| GNOME Text Editor (floor), key to compositor stamp | 12 | 4.1 ms | 20.7 ms | 54.2 ms | 60.2 ms |

The client is about 13 to 16 ms slower than the native floor at the median,
about one frame. With 12 presses the medians are good to about ±8 ms, so
take this as a first reading, not the baseline. The first keystroke after
opening the long note took 888 ms in an earlier exploratory run, while the
web process was still laying out the note.

Not measured:

- Typing at the start of the long note, and in the short note.
- Typing with 30 or more presses per case, which the baseline needs.
- Scrolling the 500-task list: repeated frames, longest gap, blank rows.
  `script/perf-baseline.sh scroll` is written but has not been run.
- Touchpad (finger) scrolling, which cannot be automated here (see Method).

## Proposed targets

These are proposals. The client numbers above support the memory, start
and typing targets (468 MB PSS idle, 409 ms to window mapped, about 13 ms
over the native floor at the median). They become final once the missing
client measures are taken.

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
