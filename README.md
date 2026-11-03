# Aquatic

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
`sam@aquatic.test` in development. Sign in by requesting a code for that
address; in development the email is printed in the server log.

Magic links and passkeys are the only sign-in methods. Passkeys need the site
to be served from the host named in `AQUATIC_HOST` (browsers refuse them on a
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
| Linux desktop | `clients/desktop` | `npm install && npm run build` makes `dist/Aquatic-<version>.AppImage`; `npm start` runs it from source |
| Android | `clients/android` | `ANDROID_HOME=<sdk> ./gradlew assembleDebug` makes `app/build/outputs/apk/debug/app-debug.apk` (needs JDK 17 or newer and SDK platform 36) |
| Firefox and Chrome extension | `clients/extension` | load the directory unpacked (`about:debugging` in Firefox, `chrome://extensions` in Chrome) |

The desktop and Android apps open the web app itself, so sign-in, workspaces
and settings are the same screens. On top of that the desktop app adds a tray
icon, a quick capture window (Ctrl+Shift+Space) and inbox notifications; the
Android app registers as a share target so text from any app goes to Capture.

The extension signs in with a device token from Settings > Devices and talks
to `/api/v1` from its own origin. Its popup shows today's tasks and adds to
the inbox; the context menu and Alt+Shift+A save the current page.

Clients that keep a local copy fetch `GET /api/v1/changes?since=<cursor>` so
one that has been offline catches up from where it stopped.

## Integrations

Each provider has an OAuth class (connect, refresh, revoke) and a Sync class
(pull, push, events) under `app/models/integrations`. Notes on what each
provider's API allows, checked against the official docs, are in
`docs/research/providers.md`.

- Slack: react to a message with the chosen emoji or use `/aquatic` to capture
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

## AI

No core path calls a model. See `docs/no-ai.md`.
