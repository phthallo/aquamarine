---
name: drive-app
description: Check a clients/app change by using the real app in headless Chromium against a local server, and keep a screenshot as proof. Use after any UI or behaviour change in clients/app, when asked to run, click through, screenshot or verify the app, or before saying a UI change works. Lists every screen and settings tab with its route in docs/feature-map.md.
---

# Drive the app

`clients/app/script/drive.mjs` signs in as a seeded user and runs steps in one
headless Chromium. `script/drive-server` runs the server on 127.0.0.1:3971 with
its own database, `aquamarine_drive`, so the development database is never touched.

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

## Performance

After a change that could slow loading, opening notes, typing or lists, run
`node script/drive.mjs perf` on a `seed --long` workspace, then add the row
it prints to `docs/performance-history.md`. Compare against the last row:
a number worse by more than about 20% is a regression to find before merging.

Stop the server you started when you're done.
