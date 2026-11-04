# Aquamarine

A hosted workspace for tasks, pages, calendar and routines. One Rails backend
serves the web app, the Linux desktop app, the Android app and the browser
extension. Every workspace is its own tenant; people can belong to several.

## Run it locally

Requirements: Ruby 3.4, Postgres 16 or 17, Node 20 (clients only).

```
cp .env.example .env
bin/setup --skip-server
bin/rails server
```

`bin/setup` creates the database and seeds a demo workspace for
`sam@aquamarine.test` in development.

Sign in with GitHub once `AQUAMARINE_GITHUB_CLIENT_ID` and
`AQUAMARINE_GITHUB_CLIENT_SECRET` are set (an OAuth app with callback URL
`<origin>/session/github` and device flow enabled; see `.env.example`). The
GitHub account's primary verified email becomes the identity, so an existing
email identity is picked up, and GitHub can be connected or disconnected later
under Settings > Profile. Without GitHub credentials the sign-in page falls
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
```

The suite covers tenant isolation across two workspaces on one deployment,
sign-in by magic link and passkey, onboarding, every settings screen, every
page of the web app, the JSON API, and each provider integration against
recorded responses in `test/fixtures/files/providers`.

## Clients

| Client | Directory | Build |
|---|---|---|
| Web | `app/` | served by Rails |
| Linux desktop and Android | `clients/aquamarine` | Flutter. `flutter build linux` makes `build/linux/x64/release/bundle/aquamarine`; `flutter build apk` makes `build/app/outputs/flutter-apk/app-release.apk` (needs the Flutter SDK, clang and GTK 3 headers for Linux, JDK 17 or newer and SDK platform 36, NDK and cmake 3.22.1 for Android) |
| Firefox and Chrome extension | `clients/extension` | load the directory unpacked (`about:debugging` in Firefox, `chrome://extensions` in Chrome) |

The desktop and Android apps are one Flutter codebase compiled natively for
each platform. They sign in with GitHub's device flow (the app shows a code to
enter at github.com/login/device and polls `POST /api/v1/session/github/token`)
or with an emailed code (`POST /api/v1/session`). A first sign-in asks for a
name and makes a personal workspace (`POST /api/v1/profile`); more workspaces
come from `POST /api/v1/accounts`. The apps
keep a local copy of tasks, projects, pages and routines, and show Today,
Inbox, Routines with the step timer, Pages (read, create and edit the
Markdown source) and the appearance settings.
Appearance changes save to the workspace, so the web app follows. The Android
app registers as a share target so text from any app goes to Capture, and
opens `.md` files as new pages.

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

Pages are Markdown and render what Obsidian renders: YAML frontmatter shown
as properties (with `tags` and `aliases` applied), `[[wikilinks]]` with
aliases and headings, `![[embeds]]`, `#tags`, `==highlights==`,
`> [!type]` callouts, tables, task lists, footnotes and strikethrough.
Settings > Import takes a vault zip or loose `.md` files (folders become
parent pages) and Settings > Export writes the pages back out as a vault.
The Android app opens `.md` files from other apps as new pages.

A page shows an outline of its headings, downloads as a single `.md` file,
and its tag chips open the list of pages with that tag. "Daily note" on the
Pages and Today screens opens today's note (titled `YYYY-MM-DD` under a
"Daily notes" page), creating it from a template called "Daily note" when
one exists.

## AI

No core path calls a model. The optional Ask page uses a workspace's own
Anthropic key and is off by default. See `docs/no-ai.md`.
