# Status

Updated 2026-11-03.

## Done and verified

- Backend: Rails 8.1, Postgres, multi-tenant by URL (`/:account_id/...`),
  UUID keys, every record scoped to a workspace. 157 tests, 861 assertions,
  green. RuboCop and Brakeman clean.
- Auth: sign in with GitHub (web OAuth and device flow for the apps and the
  extension, connect and disconnect in Settings > Profile), emailed codes
  when SMTP is set, passkeys, browser sessions and device tokens.
  `GET /api/v1/server` lists the methods a server offers; a first sign-in
  from an app makes the profile and personal workspace over the API.
- Onboarding: profile, workday, look, first projects, optional starter content.
- Web app: today, inbox, calendar (day and week, overlapping blocks laid out
  in lanes), tasks, projects, pages with templates, routines with
  learned step durations and finish-by pacing, focus sessions, report, search,
  notifications. Screens reviewed at 1280 and 375 wide with headless
  screenshots.
- Settings: profile, appearance (theme, accent, font, density, start page,
  sidebar sections, custom CSS), workday, notifications, passkeys, devices,
  webhooks, members and invitations, export, tags, connections.
- Obsidian-compatible notes: Commonmarker rendering with frontmatter
  properties, wikilinks (aliases, headings, embeds), nested tags,
  highlights, callouts of every type, tables, task lists, footnotes; raw
  HTML dropped. Vault import (zip or .md files, folders as parent pages,
  frontmatter tags and aliases) and vault export zip. Daily note from a
  "Daily note" template under a "Daily notes" folder, tag chips that list
  the pages with that tag, heading outline and a `.md` download on each
  page. Verified with headless screenshots at 1280 and 375.
- Ask (optional, off by default): per-workspace encrypted Anthropic key,
  full-text search picks the pages, one call per question through the
  official gem; tests run against a stubbed API.
- Integrations: Slack, Google Calendar and Todoist with per-workspace connect,
  disconnect and settings, pull and push, inbound webhooks with signature
  checks. Contract tests run against recorded provider responses.
- JSON API under `/api/v1` with a change feed for client sync, CORS for the
  extension origin.
- Browser extension (Firefox and Chrome, MV3): loaded unpacked in headless
  Chromium, signs in with GitHub or a device token, captured a task that the server
  parsed (duration and project), popup follows the workspace theme.
- Linux desktop and Android: one Flutter app in `clients/aquamarine` (replaces the
  earlier Electron and Hotwire Native shells). Sign-in with GitHub or an
  emailed code (whichever the server offers), first-run profile and
  workspace creation, workspace choice, Today, Inbox, Routines with the step timer, Pages,
  appearance settings saved to the workspace, share-to-capture on Android,
  snapshot on disk and change-feed sync, Markdown pages rendered with
  flutter_markdown_plus (wikilinks open pages, frontmatter shown as
  properties), pages created and edited in the app, .md files opened from
  other apps on Android become pages. 22 Dart tests against an in-memory
  server; analyzer clean. `flutter build linux --debug` and
  `flutter build apk --debug` both compile on this machine (SDK needs the
  NDK and cmake 3.22.1); the builds were not launched, per the owner.
- Sync between clients: a task captured in the extension appeared on the
  desktop app's Today, and one captured on the desktop appeared in the
  extension popup, through the shared backend.

## Not done

- Running the Linux and Android builds against a server (the owner tests
  these).
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have.
- Final design review of each screen against the design skills and the
  adversarial review rounds.
