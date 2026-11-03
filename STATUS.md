# Status

Updated 2026-11-03.

## Done and verified

- Backend: Rails 8.1, Postgres, multi-tenant by URL (`/:account_id/...`),
  UUID keys, every record scoped to a workspace. 146 tests, 765 assertions,
  green. RuboCop and Brakeman clean.
- Auth: magic link codes and passkeys, browser sessions and device tokens.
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
  frontmatter tags and aliases) and vault export zip. Verified with
  headless screenshots at 1280 and 375.
- Ask (optional, off by default): per-workspace encrypted Anthropic key,
  full-text search picks the pages, one call per question through the
  official gem; tests run against a stubbed API.
- Integrations: Slack, Google Calendar and Todoist with per-workspace connect,
  disconnect and settings, pull and push, inbound webhooks with signature
  checks. Contract tests run against recorded provider responses.
- JSON API under `/api/v1` with a change feed for client sync, CORS for the
  extension origin.
- Browser extension (Firefox and Chrome, MV3): loaded unpacked in headless
  Chromium, connected with a device token, captured a task that the server
  parsed (duration and project), popup follows the workspace theme.
- Linux desktop and Android: one Flutter app in `clients/aquamarine` (replaces the
  earlier Electron and Hotwire Native shells). Sign-in with an emailed code,
  workspace choice, Today, Inbox, Routines with the step timer, Pages,
  appearance settings saved to the workspace, share-to-capture on Android,
  snapshot on disk and change-feed sync, Markdown pages rendered with
  flutter_markdown_plus (wikilinks open pages, frontmatter shown as
  properties), .md files opened from other apps on Android become pages.
  15 Dart tests against an in-memory server; analyzer clean.
- Sync between clients: a task captured in the extension appeared on the
  desktop app's Today, and one captured on the desktop appeared in the
  extension popup, through the shared backend.

## Not done

- Android APK built and run on the emulator with screenshots (in progress;
  the Gradle build needs the NDK installed in the SDK).
- Linux desktop build of the Flutter app: needs clang and GTK 3 headers on
  this machine (`sudo dnf install -y clang cmake ninja-build gtk3-devel`).
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have.
- Final design review of each screen against the design skills and the
  adversarial review rounds.
