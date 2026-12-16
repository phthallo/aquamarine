# Review server

A local copy of the app that keeps running, for reviewing merged branches before anything goes to main. It serves whatever `/home/phthallo/Documents/aquamarine-orch` has checked out (`AQUAMARINE_REVIEW_TREE` picks another worktree). Open http://localhost:4400.

```
review.sh start            start the server and Vite, and seed on the first run
review.sh stop
review.sh status           which commit is checked out and which one the server was built from
review.sh rebuild-server   build the server, and the wasm if its crates changed, then restart the server
review.sh reseed           drop the database and seed the Review workspace again
review.sh url
review.sh code             the last sign-in code emailed to the Review account
```

## Units

Two systemd user units, started with `systemd-run` so nothing is written to `~/.config`. Both are in `aquamarine-agents.slice` with `MemoryMax=1G` and nice 10, and restart on failure. They stop at logout or reboot; `review.sh start` brings them back.

- `aquamarine-review-server` runs the worktree's `script/drive-server` on 127.0.0.1:4401, with the database `aquamarine_review` in the `aquamarine-pg` container. Its keys, mail and session live in `~/.cache/aquamarine-review/aquamarine-drive`, which is where drive-server and `drive.mjs` keep them when `XDG_STATE_HOME` is `~/.cache/aquamarine-review`.
- `aquamarine-review-vite` runs Vite from the worktree's `clients/app` with the app's own config on port 4400. Requests for the server's paths (`/api`, `/version`, `/session`, `/extensions` and the rest listed in `review.sh`) go through to 4401, so the app and the API share one origin. Client changes show up through HMR without a restart.

## After a merge

- Client code only: nothing to do.
- Anything under `crates/`, `community/` or `docs/extensions/`, `Cargo.toml`, `Cargo.lock` or `clients/app/src/extensions/relay.js` (the server compiles these in): `status` says "server rebuild needed". Run `rebuild-server`. It builds into `~/.cache/aquamarine-review-target` under the shared cargo lock with a 4G cap, and waits until 6 GB are free. `start` never builds; it reuses the last binary.
- `crates/aquamarine-wasm` or `crates/aquamarine-core`: `status` says "wasm rebuild needed", and `rebuild-server` rebuilds `clients/app/src/wasm` in the worktree as well.
- `pnpm-lock.yaml`: `start` warns when the lockfile differs from the installed one. Run `pnpm install --frozen-lockfile` in the worktree's `clients/app`, then `stop` and `start`.

## Signing in

The seed makes the member Robin, `review@aquamarine.test`, in a workspace named Review. There is no password: the server signs people in with an emailed code, and on this server the email is written to a file.

- In a browser: open http://localhost:4400, press Continue with the offered server selected, enter `review@aquamarine.test`, then run `review.sh code` and type the code it prints.
- From a script: `~/.cache/aquamarine-review/aquamarine-drive/session.json` (mode 600) holds a device token and the workspace id, as `drive.mjs seed` writes it. Set `localStorage` `server` to `http://localhost:4400`, and `token` and `account` from that file, before the app loads.

`reseed` replaces the token, so sign in again after it.

## The seed

`seed.mjs` runs `drive.mjs seed` for the member and the session, then adds, with dates counted from the day it runs in the machine's time zone: three projects with tasks due before, on and after today, two tasks scheduled today, events today and later in the week, notes in a folder with tags and links, today's daily note and four earlier ones, a canvas, a morning routine, and People and Recipes with a few records each. The two extensions are registered and approved on the server, so the app installs and turns them on from the server's own index the first time it opens.
