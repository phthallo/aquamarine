# Aquamarine

A hosted workspace for tasks, pages, calendar and routines. A Rails JSON API
serves a SolidJS client, built once for the web app and the Tauri desktop app,
plus a browser extension. Each workspace is a tenant, and a person can belong
to several.

![Today](docs/images/today.png)

| Tasks | Calendar | Pages |
|---|---|---|
| ![Tasks](docs/images/tasks.png) | ![Calendar](docs/images/calendar.png) | ![A page](docs/images/page.png) |

Integrations: Slack, Google Calendar and Todoist. Pages import from and export
to Obsidian vaults. Ask, an optional AI page, is off by default (`docs/no-ai.md`).

## Run it locally

Needs Ruby 3.4, Postgres 16 or 17, Node 22 and pnpm.

```
cp .env.example .env
bin/setup --skip-server
bin/dev
```

`bin/setup` creates the database and, in development, seeds a demo workspace
for `sam@aquamarine.test`. `bin/dev` runs Rails and a Vite watcher that
rebuilds `clients/app/dist`. Reload the browser after a rebuild. The web app
at `/:account/app` returns 503 until the first build finishes.

Sign-in uses GitHub when `AQUAMARINE_GITHUB_CLIENT_ID` and
`AQUAMARINE_GITHUB_CLIENT_SECRET` are set, and emailed codes otherwise. In
development the code is printed in the server log. `.env.example` lists the
GitHub OAuth app settings.

## Configuration

Deploy-time settings are environment variables, listed in `.env.example`.
Slack, Google Calendar and Todoist credentials are read only from the
environment. Everything else a person chooses is per workspace, in Settings.

## Tests

```
bin/rails test
bin/rubocop
bin/brakeman
(cd clients/app && pnpm test && pnpm check)
```

## Clients

- App (`clients/app`, SolidJS on Vite): `pnpm install`, then `pnpm build` for
  the web app, or `pnpm tauri dev` / `pnpm tauri build` for the Tauri 2
  desktop app (deb, rpm and AppImage on Linux). Desktop builds need Rust and
  the [Tauri 2 system dependencies](https://v2.tauri.app/start/prerequisites/).
- Extension (`clients/extension`): load the directory unpacked from
  `about:debugging` in Firefox or `chrome://extensions` in Chrome.

## Deploying

Build the `Dockerfile` and set the variables from `.env.example` plus
`RAILS_MASTER_KEY`. Set `SOLID_QUEUE_IN_PUMA=1` to run background jobs inside
the web process, or run `bin/jobs` separately.
