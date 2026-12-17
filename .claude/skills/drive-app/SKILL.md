---
name: drive-app
description: Check a clients/app change by using the real app in headless Chromium against a local server, and keep a screenshot as proof. Use after any UI or behaviour change in clients/app, when asked to run, click through, screenshot or verify the app, or before saying a UI change works. Lists every screen and settings tab with its route in docs/feature-map.md.
---

# Drive the app

`clients/app/script/drive.mjs` signs in as a seeded user and runs steps in one
headless Chromium. `script/drive-server` runs the server on 127.0.0.1:3971 with
its own database, so the development database is never touched. The database is
named after the state folder (`aquamarine_drive_<hash>`), so agents with their
own `XDG_STATE_HOME` never claim each other's queued jobs.

## Start

1. Build the server inside the memory limit:
   `/home/phthallo/.cache/aquamarine-tools/rcheck-light.sh <worktree> cargo build --locked -p aquamarine-server --bin aquamarine-server`
2. Start it in the background:
   `CARGO_TARGET_DIR=/home/phthallo/.cache/aquamarine-targets/opt-pass <worktree>/script/drive-server`
   Wait for `curl -fsS http://127.0.0.1:3971/up`.
3. From `clients/app`, run `node script/drive.mjs seed` once. It keeps the session in `~/.local/state/aquamarine-drive/session.json`.
   - `seed --ai` turns AI on and adds a provider that answers from a stand-in model. The driver serves it on 127.0.0.1:3972 while it runs, so AI screens (Ctrl+J, the AI ask field) work without a real key.
   - `seed --long` adds a 150-section note and 300 tasks, for checking long lists and long notes.
4. `src/wasm` must exist. If it doesn't, run `pnpm build:wasm` or copy it from a worktree on the same commit.

## Steps

```
node script/drive.mjs [--size 390x844] go today click "Add a task" fill "Title" "Buy milk" press Enter screenshot /tmp/<scratchpad>/after.png
```

`go <route>`, `click <accessible name>`, `fill <label or placeholder> <text>`,
`press <key>`, `wait <ms>`, `snapshot` (accessibility tree), `screenshot <path>`.
Routes for every screen and settings tab are in `docs/feature-map.md`. Use
`snapshot` to find the exact names that `click` needs.

The driver prints page errors and API responses of 400 or above as they happen.
A failed step exits 1 and saves `~/.local/state/aquamarine-drive/failed.png`.

## Proof

For anything that moves (an animation, a flow over several screens), add
`--video <folder>` before the steps: the driver records the run as a WebM and
prints its path. Hand the user the video, not a description of it.

Read every screenshot you take before calling the change done. Name the route
and the steps you ran in the reply. When a new screen or settings tab is added,
add it to `docs/feature-map.md`. `test/feature_map.test.ts` fails until you do.

## Click walk before a Ready

Vite's dev page has no `<base href="/client/">`, so a `#/` link that no
handler takes still works there and breaks only on the served page. Before
sending a Ready for a clients/app change that touches links, clicks or
routing, run the click walk. It builds the client and server, serves the
build through the Rust server, seeds a workspace, installs People from the
server's copy of `community/` (no network) and clicks every sidebar link
(People's included), a tree note, Settings, a tag chip, Today's "Open
calendar" and a tab, with double-click-new-tab off and on. It needs no drive-server and uses its own port and database:

```
flock /home/phthallo/.cache/aquamarine-cargo.lock env PATH=/home/phthallo/.rustup/toolchains/1.95.0-x86_64-unknown-linux-gnu/bin:/home/phthallo/.cargo/bin:/home/phthallo/.local/share/pnpm/bin:/usr/bin:/bin CARGO_TARGET_DIR=<your target dir> CARGO_BUILD_JOBS=2 systemd-run --user --scope -q --slice=aquamarine-agents.slice -p MemoryMax=4G -p MemorySwapMax=0 nice -n 19 pnpm click-walk
```

`pnpm click-walk -- --no-build` reuses the last builds. It exits 1 on a click
that leaves `/<account>/app` or lands on the wrong route, and prints where
its screenshots and server log are.

## Touch walk

After a change to drags, the hold menu, the docked keyboard toolbar, the
canvas on touch or the calendar on touch, run the touch walk against the
same drive-server and a `seed --long` workspace:

```
node script/touch-walk.mjs [--size phone|tablet|eink|all] [--only <scene regex>] [--shots <dir>]
```

It sends real touch input (CDP `Input.dispatchTouchEvent`) at 390 × 844,
820 × 1180 and the Nomad's 749 × 998 in the e-ink look, prints `pass` or `FAIL` with
the reason for each scene, saves a screenshot of each, and exits 1 on any
failure. The scenes are listed at the top of the script. Run it under the
browser lock with a 3G scope, and set `TMPDIR` to a folder on disk.

## Performance

After a change that could slow loading, opening notes, typing or lists, run
`node script/drive.mjs perf` on a `seed --long` workspace, then add the row
it prints to `docs/performance-history.md`. Compare against the last row:
a number worse by more than about 20% is a regression to find before merging.

Stop the server you started when you're done.
