# Aquamarine

A hosted workspace for tasks, pages, calendar and routines. A Rails JSON API
serves one SolidJS client, built once for the web app at `/:account/app` and
the Tauri desktop app, plus the browser extension. Every workspace is its own
tenant; people can belong to several.

## Run it locally

Requirements: Ruby 3.4, Postgres 16 or 17, Node 22 and pnpm.

```
cp .env.example .env
bin/setup --skip-server
bin/dev
```

`bin/setup` creates the database and seeds a demo workspace for
`sam@aquamarine.test` in development. `bin/dev` runs the Rails server and a
Vite watcher that rebuilds `clients/app/dist` whenever the client source
changes; reload the browser to pick up a rebuild. `/:account/app` serves
`dist` through the `public/client` symlink and answers 503 until the first
build finishes. Without `bin/dev`, run `pnpm build` in `clients/app` after
each client change. Rails renders only the
sign-in, profile and workspace pages itself, with a plain stylesheet and
script under `app/assets` (no importmap or Hotwire).

Sign in with GitHub once `AQUAMARINE_GITHUB_CLIENT_ID` and
`AQUAMARINE_GITHUB_CLIENT_SECRET` are set (an OAuth app with callback URL
`<origin>/session/github` and device flow enabled; see `.env.example`). The
GitHub account's primary verified email becomes the identity, so an existing
email identity is picked up. Without GitHub credentials the sign-in page falls
back to emailed codes: in development that email is printed in the server
log, and production needs `AQUAMARINE_SMTP_*` set or the page offers no way to
make an account. `GET /api/v1/server` tells clients which methods are on.
Passkeys work either way, after a first sign-in. Passkeys need the site
to be served from the host named in `AQUAMARINE_HOST` (browsers refuse them on a
mismatched origin).

## Configuration

All deploy-time settings are environment variables listed in `.env.example`.
Nothing a person chooses lives in a file: themes, work hours, routines,
connected accounts, notification and sync preferences are per workspace and
edited in Settings at runtime.

Provider credentials (Slack, Google Calendar, Todoist) are read from the
environment only. Never commit them. A provider with no credentials is shown
in Settings as not set up on this server.

## Tests

```
bin/rails test
bin/rubocop
bin/brakeman
(cd clients/app && pnpm test && pnpm check)
```

The Rails suite covers sign-in by magic link, GitHub and passkey, the web
app route, the JSON API (including workspace scoping across two tenants,
onboarding and every settings endpoint), the models, and each provider
integration against recorded responses in `test/fixtures/files/providers`.
Vitest covers the client against an in-memory server.

## Clients

| Client | Directory | Build |
|---|---|---|
| Web and desktop (Linux, macOS, Windows) | `clients/app` | SolidJS and TypeScript on Vite. `pnpm install`, then `pnpm build` for the web app or `pnpm tauri dev` / `pnpm tauri build` for the Tauri 2 desktop app (deb, rpm and AppImage on Linux). Desktop builds need Rust and on Fedora `webkit2gtk4.1-devel libsoup3-devel javascriptcoregtk4.1-devel`. `pnpm test` runs vitest, `pnpm check` the type check |
| Firefox and Chrome extension | `clients/extension` | load the directory unpacked (`about:debugging` in Firefox, `chrome://extensions` in Chrome) |

The client talks to `/api/v1` only. On the web, `/:account/app` serves the
build with a device token for the browser session. On desktop it signs in
with GitHub's device flow (the app shows a code to enter at
github.com/login/device and polls `POST /api/v1/session/github/token`),
with GitHub in the system browser (`POST /api/v1/session/github/web` starts
it and `POST /api/v1/session/github/web/token` hands the token back), or with
an emailed code (`POST /api/v1/session`). A first sign-in
asks for a name and makes a personal workspace (`POST /api/v1/profile`);
more workspaces come from `POST /api/v1/accounts`. The app keeps a local
copy of tasks, projects, pages, routines, focus sessions and notifications
with an outbox for offline writes, so it works without the server apart
from Ask, Autoplan, the report, calendar events and routine runs; a focus
session run offline reaches the server with its own times. The app has
every screen: Today, Inbox, Tasks with nine views, Calendar,
Projects, Pages, Routines, Focus, Notifications, Search, Report, Ask and
Settings. OAuth for Slack, Google Calendar and Todoist starts in the browser
from `GET /integrations/:provider/start` and returns to the app. Ctrl+K opens
a command palette and Ctrl+N opens capture.

The extension signs in with GitHub's device flow, or with a device token from
Settings > Devices, and talks to `/api/v1` from its own origin. Its popup shows today's tasks and adds to
the inbox; the context menu and Alt+Shift+A save the current page.

Clients that keep a local copy fetch `GET /api/v1/changes?since=<cursor>` so
one that has been offline catches up from where it stopped.

## Integrations

Each provider has an OAuth class (connect, refresh, revoke) and a Sync class
(pull, push, events) under `app/models/integrations`. Notes on what each
provider's API allows, checked against the official docs, are in
`docs/research/providers.md`.

- Slack: react to a message with the chosen emoji or use `/aquamarine` to capture
  it as a task. Done tasks reply in the thread. The daily plan can post to a
  channel.
- Google Calendar: events appear on the calendar; scheduled tasks become
  events and move when moved in either place.
- Todoist: projects and tasks sync both ways.

Inbound webhooks are verified with each provider's signature scheme before
anything is queued.

## Deploying

The app ships as a Docker image (`Dockerfile`) and a Kamal config
(`config/deploy.yml`). Set the variables from `.env.example` plus
`RAILS_MASTER_KEY`. Background jobs run in Solid Queue inside the web
process by default.

## Notes and Obsidian

Pages are Markdown, stored as source and rendered by the client
(`clients/app/src/markdown.ts`) the way Obsidian renders them: YAML
frontmatter shown as properties (with `tags` and `aliases` applied),
`[[wikilinks]]` with aliases and headings, `![[embeds]]`, `#tags`,
`==highlights==`, `> [!type]` callouts, tables, task lists, footnotes and
strikethrough. Settings > Import takes a vault zip or loose `.md` files
(folders become parent pages) and Settings > Export writes the pages back
out as a vault.

A page shows an outline of its headings, and its tags open the list of pages
with that tag. "Daily note" opens today's note (titled `YYYY-MM-DD` under a
"Daily notes" page), creating it from a template called "Daily note" when
one exists.

## AI

No core path calls a model. The optional Ask page uses a workspace's own
Anthropic key and is off by default. See `docs/no-ai.md`.
