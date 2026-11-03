# Status

Updated 2026-11-02.

## Done and verified

- Backend: Rails 8.1, Postgres, multi-tenant by URL (`/:account_id/...`),
  UUID keys, every record scoped to a workspace. 122 tests, 631 assertions,
  green. RuboCop and Brakeman clean.
- Auth: magic link codes and passkeys, browser sessions and device tokens.
- Onboarding: profile, workday, look, first projects, optional starter content.
- Web app: today, inbox, calendar (day and week, overlapping blocks laid out
  in lanes), tasks, projects, pages with wikilinks and templates, routines with
  learned step durations and finish-by pacing, focus sessions, report, search,
  notifications. Screens reviewed at 1280 and 375 wide with headless
  screenshots.
- Settings: profile, appearance (theme, accent, font, density, start page,
  sidebar sections, custom CSS), workday, notifications, passkeys, devices,
  webhooks, members and invitations, export, tags, connections.
- Integrations: Slack, Google Calendar and Todoist with per-workspace connect,
  disconnect and settings, pull and push, inbound webhooks with signature
  checks. Contract tests run against recorded provider responses.
- JSON API under `/api/v1` with a change feed for client sync, CORS for the
  extension origin.
- Browser extension (Firefox and Chrome, MV3): loaded unpacked in headless
  Chromium, connected with a device token, captured a task that the server
  parsed (duration and project), popup follows the workspace theme.
- Linux desktop (Electron): built `Aquatic-0.1.0.AppImage` and launched it;
  walked setup, sign-in, quick capture from source with screenshots.
- Android (Hotwire Native): `app-debug.apk` built from source with AGP 9.5.
- Sync between clients: a task captured in the extension appeared on the
  desktop app's Today, and one captured on the desktop appeared in the
  extension popup, through the shared backend.

## Not done

- Android app run on an emulator with screenshots.
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have.
- Final design review of each screen against the design skills and the
  adversarial review rounds.
