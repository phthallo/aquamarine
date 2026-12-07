# Aquamarine

<p align="center">
  <img src="docs/images/hero.png" width="100%" alt="Aquamarine: a second brain on your own server. The Today screen shows a timeline of the day, the task to do now and today's note.">
</p>

A hosted workspace for tasks, notes, calendar and routines. A Rust server
(axum and sqlx, on Postgres) serves a JSON API and a SolidJS client, built once
for the web app and the Tauri desktop app, plus a browser extension. Each
workspace is a tenant, and a person can belong to several.

<p align="center">
  <img src="docs/images/calendar.png" width="100%" alt="The week calendar in the dark theme, with events and scheduled tasks side by side">
</p>
<p align="center">
  <img src="docs/images/notes.png" width="49%" alt="A note with an outline, a checklist and a link to another note">
  <img src="docs/images/lists.png" width="49%" alt="Lists, with tasks grouped by day and tagged by project">
</p>

Integrations: Slack, Google Calendar and Todoist. Notes import from and export
to Obsidian vaults. Ask, an optional AI page, is off by default (`docs/no-ai.md`).

## Run it locally

Needs the Rust toolchain in `rust-toolchain.toml` (installed by rustup), Postgres
16 or 17, Node 22 and pnpm.

```
cp .env.example .env
(cd clients/app && pnpm install && pnpm build)
set -a && . ./.env && set +a
export AQUAMARINE_DATABASE_NAME=aquamarine_development AQUAMARINE_MAIL_DIR=/tmp/aquamarine-mail
createdb -h 127.0.0.1 -p 54329 -U aquamarine "$AQUAMARINE_DATABASE_NAME"
cargo run -p aquamarine-server
```

The server does not load `.env` itself, so export it as above. It does not
create the database, only the schema: it applies any migrations that have not
run every time it starts. It listens on `127.0.0.1:3000` (`AQUAMARINE_BIND`).
The web app at `/:account/app` is read from `clients/app/dist`
(`AQUAMARINE_WEB_DIST`), so run `pnpm build` again after changing the client.
With `pnpm dev` in `clients/app`, Vite serves the client on its own.

For work on the server, `script/dev-server` runs it under `cargo watch` (install
it with `cargo install cargo-watch`) and restarts it when Rust code changes. It
reads `.env`, defaults to the `aquamarine_development` database and links with
mold when mold is installed. Debug builds read the site assets
(`crates/aquamarine-server/assets/`) and the home page HTML
(`crates/aquamarine-server/src/routes/home/`) from disk on each request, and
open site pages reload when those files change or the server restarts, so CSS
and copy edits show without a rebuild. Release builds compile the files in and
serve no reload script.

Outside production the encryption keys and `SECRET_KEY_BASE` fall back to
fixed development values. Production refuses to start without them.

Sign-in uses GitHub when `AQUAMARINE_GITHUB_CLIENT_ID` and
`AQUAMARINE_GITHUB_CLIENT_SECRET` are set, and emailed codes otherwise. Outside
production nothing is sent. With `AQUAMARINE_MAIL_DIR` set, each message is
written to a file named after its recipient in that directory, so read the
sign-in code from there. Without it the log says only that a message was made.
`.env.example` lists the GitHub OAuth app settings.

## Configuration

Deploy-time settings are environment variables, listed in `.env.example`.
`AQUAMARINE_ENV` is `development` by default; the image sets it to `production`.
The server also reads `DATABASE_URL` (instead of the `AQUAMARINE_DATABASE_*`
parts), `AQUAMARINE_DB_POOL`, `AQUAMARINE_LOG`, `SECRET_KEY_BASE` and the
`AQUAMARINE_ENCRYPTION_*` keys, which production requires. Slack, Google
Calendar and Todoist credentials are read only from the environment. Note
attachments go to an S3-compatible bucket when `AQUAMARINE_S3_BUCKET` and the
other `AQUAMARINE_S3_*` variables are set, and otherwise to
`AQUAMARINE_FILES_DIR` (default `storage/files`); `AQUAMARINE_ATTACHMENT_MAX_MB`
caps each file (default 25). Everything
else a person chooses is per workspace, in Settings.

## Tests

```
cargo fmt --all --check
cargo clippy -p aquamarine-core -p aquamarine-server -p aquamarine-contract --all-targets -- -D warnings
cargo test -p aquamarine-core
cargo test -p aquamarine-server --lib
(cd clients/app && pnpm test && pnpm check)
```

The contract suite (`crates/aquamarine-contract`) sends HTTP requests to a
running server and checks the responses against the fixtures in
`crates/aquamarine-core/tests/api/`. It needs a throwaway database whose name
contains "contract", and skips without `CONTRACT_BASE_URL`. CI starts the
server against that database and runs it, with the steps in
`.github/workflows/ci.yml`; `docs/server-routes.md` has the setup.

## Clients

- App (`clients/app`, SolidJS on Vite): `pnpm install`, then `pnpm build` for
  the web app, or `pnpm tauri dev` / `pnpm tauri build` for the Tauri 2
  desktop app (deb, rpm and AppImage on Linux). Desktop builds need Rust and
  the [Tauri 2 system dependencies](https://v2.tauri.app/start/prerequisites/).
- Extension (`clients/extension`): load the directory unpacked from
  `about:debugging` in Firefox or `chrome://extensions` in Chrome.

## Deploying

`docker/server.Dockerfile` builds an image with the server binary, the client
build and `community/`. The Image workflow (`.github/workflows/image.yml`)
builds the server and the client outside Docker and pushes the image to
`ghcr.io/phthallo/aquamarine`, tagged with the commit sha. The host never
compiles: its Coolify app runs that image, and on main the workflow sets the
app's tag to the commit sha and starts the deploy.

The image listens on port 80 and answers `/up` for health checks. Set the
variables from `.env.example` on the host, plus `SECRET_KEY_BASE`,
`AQUAMARINE_ENCRYPTION_PRIMARY_KEY`, `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT`
and, to send sign-in email, `AQUAMARINE_SMTP_*`. The server applies migrations
when it starts and runs background jobs in the same process.
