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
- Desktop: a Tauri 2 app in `clients/app` (replaces the Flutter app, which
  replaced the Electron and Hotwire Native shells). Plain JavaScript on the
  shared web stylesheet: fixed sidebar with workspace switcher, page tree
  and sync state; command palette (Ctrl+K); capture (Ctrl+N); Today, Inbox,
  Routines with the step timer and finish-by pacing, Pages with read and
  edit modes, wikilinks, callouts, properties and an outline; appearance
  settings saved to the workspace. Sign-in with GitHub's device flow or an
  emailed code, first-run profile and workspace creation. Snapshot in local
  storage and change-feed sync every 30 s. 20 vitest tests against an
  in-memory server. Every screen screenshotted in headless Firefox at
  1200 wide in light and dark.
- Sync between clients: a task captured in the extension appeared on the
  earlier desktop build's Today, and one captured there appeared in the
  extension popup, through the shared backend.

## Not done

- The Rust side of the desktop app has not compiled here: the machine lacks
  `webkit2gtk4.1-devel`, `libsoup3-devel` and `javascriptcoregtk4.1-devel`.
  The JavaScript builds and tests pass. Running the app against a server is
  the owner's test.
- Android: not covered since the Flutter app was removed. Tauri 2 can
  target Android from the same code once the Android toolchain is set up.
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have.
- Final design review of each screen against the design skills and the
  adversarial review rounds.
