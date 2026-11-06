# Status

Updated 2026-11-07.

## Done and verified

- Backend: Rails 8.1 as a JSON API under `/api/v1`, Postgres, multi-tenant
  by workspace (`X-Aquamarine-Account` header, or `/:account_id/app` on the
  web), UUID keys, every record scoped to a workspace. Rails renders only
  the sign-in, profile and workspace pages and the mails; no Hotwire,
  importmap or Action Cable. 219 tests, 1861 assertions, green. RuboCop
  clean; Brakeman reports two older warnings (`permit!` in the passkeys
  controller, a redirect in the GitHub integration).
- Client: one SolidJS and TypeScript app in `clients/app` (Kobalte and
  Tailwind 4 components in `src/ui`), built by Vite for the Tauri desktop
  app and served as the web app at `/:account/app` from the same `dist`.
  Store with an outbox: writes apply locally at once and flush in order;
  the server's newer record wins and a note that lost is kept as a
  "Conflict copy". Change-feed sync every 30 s. See `docs/rewrite.md`.
- Auth: sign in with GitHub (web OAuth, device flow, and the system browser
  handing a device token to a native client), emailed codes when SMTP is
  set, passkeys, browser sessions and device tokens.
  `GET /api/v1/server` lists the methods a server offers; a first sign-in
  from an app makes the profile and personal workspace over the API.
- Onboarding in the client: workday, look, first projects, optional
  starter content, through `/api/v1/onboarding`.
- Screens, all in the client: today (with the week report as a card),
  tasks with nine views and an inbox and project bar, calendar (day and
  week), pages with templates, routines with learned step durations and
  finish-by pacing, focus sessions, search, ask, settings. Notifications
  are a popover. Tasks, projects and routine steps can each link a page,
  and a page lists what links to it.
- Settings in the client: profile, appearance (theme, accent, font,
  density, start page, custom CSS), workday,
  notifications, passkeys, devices, webhooks, members and invitations,
  export, import, Ask key, tags, connections (OAuth starts in the browser
  from `/integrations/:provider/start` and returns to the app).
- Obsidian-compatible notes: Markdown rendered by the client
  (`src/markdown.ts`) with frontmatter properties, wikilinks (aliases,
  headings, embeds), nested tags, highlights, callouts of every type,
  tables, task lists, footnotes; HTML sanitised. Vault import (zip or .md
  files, folders as parent pages, frontmatter tags and aliases) and vault
  export zip. Daily note from a "Daily note" template under a "Daily
  notes" folder, tags that list the pages with that tag, heading outline.
- Ask (optional, off by default): per-workspace encrypted Anthropic key,
  full-text search picks the pages, one call per question through the
  official gem; tests run against a stubbed API.
- AI (per user, off by default; nothing is sent while off): each user adds
  their own models (Anthropic, or any OpenAI-compatible endpoint with its
  own base URL, model and key; keys encrypted and never returned) and their
  own remote MCP servers (streamable HTTP, static header or MCP OAuth 2.1
  with dynamic registration). Ctrl/Cmd+J opens the AI bar; Ctrl/Cmd+Shift+J
  also sends the selected text and the tasks, events and pages under the
  selection. Each request runs as a background job (the `ai` queue) that
  the bar polls. The agent uses the workspace MCP tools, plus AI-only event
  create/edit/move/delete and page move/archive that `/mcp` does not
  expose, plus the user's server tools. Every write, and every remote tool
  the user has not allowed in Settings > AI (all of them by default, read-only
  or not), comes back as a proposed action to accept or skip;
  accepted workspace changes can be undone unless the records were edited
  since. Outbound URLs are checked against private ranges in production,
  each connection goes to the address that was checked, and redirects from
  a model endpoint are refused. Tests stub the model APIs, an MCP server
  and an OAuth server.
- Integrations: Slack, Google Calendar and Todoist with per-workspace connect,
  disconnect and settings, pull and push, inbound webhooks with signature
  checks. Contract tests run against recorded provider responses.
- JSON API under `/api/v1` with a change feed for client sync, CORS for the
  extension origin.
- Browser extension (Firefox and Chrome, MV3): loaded unpacked in headless
  Chromium, signs in with GitHub or a device token, captured a task that the server
  parsed (duration and project), popup follows the workspace theme.
- Desktop: a Tauri 2 shell around the client in `clients/app` (replaces
  the Flutter app, which replaced the Electron and Hotwire Native shells).
  Fixed sidebar with workspace switcher, search, notifications and capture
  icons in its header, page tree and sync state; command
  palette (Ctrl+K); capture (Ctrl+N). Asking the notes is the Search
  screen's submit; the week report opens from Today. Sign-in with GitHub's device flow,
  GitHub in the system browser, or an emailed code; first-run profile and
  workspace creation. Snapshot in local storage. Local vault (Settings, "Local
  vault"): a folder the app keeps level with the workspace after every
  sync, pages as Markdown with the server export's file names and
  frontmatter, tasks as Obsidian Tasks lines under `Tasks/`, and a
  `.aquamarine/` folder with `tasks.json`, `layout.json`, `theme.css` (the
  custom CSS) and `settings.json`; the folder opens as an Obsidian vault.
  A note edited in the folder is sent to the server, a new `.md` file
  becomes a page under the page its folder is named after, and an edit the
  server could not take is retried on the next run, so notes written while
  offline arrive once it is back. The server stays the record of truth.
  Tauri's fs and dialog plugins, with a scope of the home directory; the
  Rust side is not compiled here. 20 vitest tests against an
  in-memory server. Every screen screenshotted in headless Firefox at
  1200 wide in light and dark.
- Sync between clients: a task captured in the extension appeared on the
  earlier desktop build's Today, and one captured there appeared in the
  extension popup, through the shared backend.
- Click to add and the task editor: every task view has a "+" on each
  column, group, day and cell, and empty space there adds a task placed
  where the click was. The editor (web `/app` and desktop) has title,
  description, due date, scheduled time, minutes, priority, project,
  repeat, tags, category, location and subtasks. As the title is typed the
  server parses it through `POST /api/v1/parse` with the capture rules
  ("tomorrow at 5pm", "every monday", "@ the office", "#tag", "!high") and
  fills the fields the person has not set by hand; the title is saved
  without those fragments. Rails parser tests for each phrase, vitest
  editor tests, screenshots at 1200 and 1600 in light and dark.
- Task filters: every task view has a bar with search, status, tag,
  project, priority and a date range (`clients/app/src/views`). The main
  Tasks tab uses the workspace's
  global filter, saved as the `task_filter` preference, so web and desktop
  show the same filtered set. A view opened as a pane or another tab keeps
  a local filter of its own. Vitest covers the matching rules and both
  scopes; Rails tests cover the preference; screenshots on web and desktop.
- Panes and widgets (web `/app` and desktop): the content column is a
  tree of splits around the main view, every pane a stack of widget tabs:
  table of contents, links (out and linked from, following the open
  note), tags, calendar (a dot per day with open tasks, click to filter),
  task list (a task view with its own local filter), a single note, a
  single task, a routine, counts and recent pages. Layout is by drag and
  drop on pointer events (HTML5 drag is unreliable in WebKitGTK, and the
  Tauri window has its own drag and drop turned off): the pane under the
  pointer previews the drop as in VS Code, half the pane for a split on
  that edge, the whole pane for a new tab, a line on a pane too small to
  aim at; the tab row of a pane takes a drop at a position. A pane added
  from the tray by a click takes at most 30% of the row.
  A widget tab, a page in the sidebar, a task row, a main-view tab or an
  icon tile from the widget tray all drop the same way; a note or
  task-list widget dropped on the main view's tab strip or middle becomes
  a tab, any other widget dropped on its middle docks on the right; tabs
  drag to reorder. Shift+arrows on a widget tab dock it to an edge of the
  screen. Dividers drag to resize. Layouts saved with the earlier four
  fixed panes are read into the tree; panes hidden by an earlier version
  are dropped. Saved per workspace as the `layout` preference. Vitest covers the layout model and the workspace;
  screenshots of a note with panes on three sides and of a drag in
  progress at 1200 and 1600, light and dark.
- Shared fields: tags, category and a date come from one module
  (`clients/app/src/screens/shared_fields.tsx`) in both the task editor (the date
  is the due date) and the note editor, with the workspace's tags and
  categories as suggestions. On a note they are the `tags`, `category` and
  `date` frontmatter keys, so Obsidian sees the same values; typing
  frontmatter updates the fields and the fields rewrite the frontmatter.
  The API lists each page's category and date. Vitest covers the
  frontmatter round trip; a Rails test covers the page JSON; screenshots
  of both editors on web and desktop.
- Scoped API tokens (2026-11-04): a token carries a list of scopes,
  `read:` or `write:` for each of ten families (notes, tasks, routines,
  tags, projects, workspace, events, focus, search, settings). Existing
  device tokens have no list and keep full access. The devices endpoint
  mints tokens with a subset of the caller's scopes, with `kind:
  "extension"` and an `extension_id` for extensions. A scoped token is
  bound to the workspace it was minted in (`sessions.account_id`) and gets
  404 in any other; full tokens still reach every workspace of their
  user. Every API route checks
  its scope before the action and answers 403 with the scopes it wanted;
  search and the change feed show only the families the token can read.
  A Rails test walks every route with a token missing the scope and one
  holding it.
- Extensions (2026-11-04): an extension is a folder with `manifest.json`
  (id, name, version, minAppVersion, scopes, main) and a JavaScript entry.
  The app installs from `.aquamarine/extensions/` in the vault folder or
  from a community index (`community/index.json` in this repo, served at
  `/extensions/`, with a contributor guide). Extension code runs in a Web
  Worker started from a hidden sandboxed iframe (opaque origin) whose own
  policy is `default-src 'none'`, so the worker has no network even if a
  global survives; the worker also removes fetch, XMLHttpRequest,
  WebSocket, importScripts, IndexedDB and the other network and storage
  globals before loading the extension's code as a script (no eval), and
  talks to the app only through messages. The host answers
  each `aquamarine.<family>.<method>` call after checking the scope the
  manifest asked for, using a token minted for that extension that the
  worker never sees. Tokens and the enabled list are kept per workspace;
  disabling revokes the token and signing out revokes every workspace's
  tokens. An extension whose manifest later asks for a scope it was not
  granted stays stopped until it is enabled again. `workspace.view` and the
  open page in `view` events and widget renders need `read:workspace`;
  `workspace.open` works only while one of the extension's commands runs.
  Record ids must be UUIDs before they reach a request path. Widgets return HTML that
  DOMPurify strips to text markup and `data-command` buttons; commands
  appear in the palette; settings are per extension. Settings has an
  Extensions group to install, enable (showing the scopes), disable and
  uninstall. The sample `word-count` extension installs from the index,
  docks as a widget and counts the open note. 17 vitest tests cover the
  manifest, scope denial inside the client API, id validation, scope
  changes after enable, install, enable, disable, uninstall, per-workspace
  tokens, sign-out revocation, the view and open rules, the worker
  lockdown and the frame script's hash in the desktop policy. The widget
  rendered in headless Firefox through the frame and worker with the web
  app's policy applied.
- Content security policy (2026-11-04): the web app (`/:account_id/app`)
  sends `script-src 'self' blob:` plus the frame script's hash and a
  per-request nonce for its bootstrap script, `frame-ancestors 'none'`, and
  `connect-src 'self' https:` (https for a custom extension index). Styles
  allow inline for the custom CSS preference. The desktop policy in
  `tauri.conf.json` lists the same frame script hash; its `connect-src`
  stays `http: https:` because the user picks the server.
- MCP server (2026-11-04): `POST /mcp` is a streamable HTTP MCP endpoint
  (one JSON-RPC message per request, answered in full, no server stream)
  built on the `mcp` gem. It signs in with a bearer token only, never the
  browser cookie. Tools: notes list/get/create/update, tasks
  list/get/create/update/complete/reopen, routines list/get/start and
  search; resources `aquamarine://notes|tasks|routines/<id>` as JSON.
  Each tool names the scope it needs; a call without it is an HTTP 403
  with the same body as the REST API, and `tools/list` shows a token only
  the tools it can call and `resources/templates/list` only the resource
  families it can read. Rails tests walk every tool and resource family
  with and without the scope, refuse a browser session, and drive a real
  `MCP::Client::HTTP` session against the app through WebMock: connect,
  list tools, create a task, read a note, and get refused on a write
  without the scope.
- API reference (2026-11-04): `docs/extensions/api.md` lists every scope,
  every client API method with its scope, arguments and return value, the
  registrations, and every MCP tool and resource. `bin/rails
  extensions:docs` writes it from `spec.json`, `ApiScope` and
  `McpWorkspace`; a Rails test fails when the file is stale, when the spec's
  scopes differ from the server's, or when an MCP tool names an unknown
  scope. The client host refuses to load when the spec names a method it
  has no handler for.

## Feature inventory (2026-11-03)

Checked against obsidian.md, its most-installed community plugins
(Excalidraw, Templater, Dataview, Tasks, Git, Advanced Tables, Calendar,
Style Settings, Kanban, QuickAdd, Omnisearch, Outliner, Periodic Notes) and
dysperse.com (its nine collection views, templates gallery, labels and
collections, 32 Radix-based themes). "Everywhere" means web, desktop and
the extension where the feature makes sense there.

Done:
- Notes: reading view, edit view, wikilinks with aliases and headings,
  embeds, backlinks, outline, tags, properties, callouts, daily notes,
  page templates with date placeholders, vault import and export.
- Tasks: list with inbox and project filters, today, week calendar,
  per-project kanban, focus sessions, routines, weekly report on Today,
  search, command palette.
- Task views from one module (`clients/app/src/views`): list, kanban, grid,
  planner, skyline, stream, workload, matrix, calendar. Drag between
  columns, days and matrix cells; the chosen view is the `task_view`
  preference.
- Tasks drag across views: onto Today in the sidebar, onto the Inbox or
  a project chip on the Tasks bar, or onto a calendar column to schedule
  them at that quarter hour.
- Focus follows the calendar block, as in aftertone.io: a session on a
  block under way ends with the block, and extending or shortening it
  moves the block's end (the next occurrence of a recurring task keeps
  the length from before). Complete (E), Complete now (Mod+E, which ends
  the block at that moment), Extend (+5 min to +2 h, or + and - for 15
  min), Auto-extend (A, 15 min each time it runs out), an actions menu
  (/ or right-click), subtasks (Mod+S to add; checking the last one
  completes the task), Pause (Space) and Move to inbox.
- The API accepts every preference, not only appearance.
- Every preference is editable on web, desktop and the extension; the
  controls come from one list in clients/app/src/preference_fields.js
  (copied into the extension, a test keeps the copies equal).
- The desktop client's build is the web app too: `/:account/app` serves
  `clients/app/dist` signed in with a device token for the browser session
  (assets through the `public/client` symlink). Every screen and setting
  is in the client; the Rails HTML screens, Hotwire and importmap were
  deleted on 2026-11-04 (`docs/rewrite.md`).
- Task board views fill the viewport width with equal columns on web and
  desktop, and scroll sideways only below 170px per column.
- Notes show words, characters and backlinks on both clients, with a
  "Linked from" list; the API lists each page's link targets.

Planned for this goal:
- Collections (a saved filter with a default view) in the sidebar, like
  Dysperse's labels and collections.
- Templates for tasks, routines and collections, with page templates in
  the same gallery; "Save as template" and "New from template" everywhere.
- Dashboard (Home) with today's plan, counts, the day's routine, recent
  pages and the week's completions.
- Notes: wikilink autocomplete while typing, live preview beside the
  editor, weekly notes, daily-note marks on the calendar.
- Dysperse-style look: tinted 12-step palette per accent, 31 accents,
  larger radius, Jost for text.

Out of scope (reason):
- Graph view, canvas, Excalidraw drawings, Dataview queries, Templater
  scripts (no plugin runtime; notes stay plain Markdown).
- Map view (a task's location is free text, not coordinates).
- Voice capture and email forwarding (no inbound mail).

## Not done

- The Rust side of the desktop app passes `cargo check` (2026-11-04); it
  has not been launched here. Running the app against a server is the
  owner's test. Extensions in the desktop app (a worker started from a
  sandboxed iframe under the Tauri CSP in WebKitGTK) are untested here.
- AI residuals: replies are not streamed (the bar polls until the run
  ends, and a run still going after 15 minutes is marked failed); a
  proposed create has no id yet, so one run cannot chain edits onto it;
  a remote tool the user allowed runs without asking, so injected text can
  still send data out through it (the permission is dropped when the
  server changes that tool's arguments or the server's URL changes); the
  Anthropic client pins its address by replacing the SDK's internal
  requester, which an SDK upgrade could break; there is no run history
  screen; the workspace Ask page still uses its own workspace key. Local
  models work only when the server can reach them.
- Android: not covered since the Flutter app was removed. Tauri 2 can
  target Android from the same code once the Android toolchain is set up.
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have.
- Review residuals (medium and low, left as is): the Scheduled field shows
  the device clock while parsing and the views use the workspace timezone;
  parsed fields stay set when their fragment is deleted from the title;
  nothing opens a link in a new tab directly (use Ctrl+T first); the
  date-range filter is hidden in task-list panes; boards with fewer than six
  columns can scroll sideways in a narrow pane; the Counts widget, the
  unlabeled date-range inputs and small control targets.
