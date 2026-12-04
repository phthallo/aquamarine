# Status

Updated 2026-12-01.

The server is Rust and the only client is `clients/app`. Test counts below
come from grep over the source. Nothing was built or run to write this
update.

## Done and verified

- Server: Rust, in three crates under `crates/`. `aquamarine-server` is an
  axum and sqlx server on Postgres. `aquamarine-core` holds shared logic
  such as the Markdown renderer. `aquamarine-contract` holds contract cases
  that run against a live server. The API is JSON under `/api/v1`,
  multi-tenant by workspace, with UUID keys and every record scoped to a
  workspace. The server also serves the web app, published pages and the
  sign-in mail. Background jobs run from a `queue_jobs` table in the server
  process (`src/queue.rs`). The schema is created by the server at start
  from `crates/aquamarine-server/migrations`.
- Tests: 156 `#[test]` and `#[tokio::test]` functions (127 in the server
  crate, 29 in the core crate, none in the contract crate) and 246 contract
  cases registered with `case("...")` in
  `crates/aquamarine-contract/tests/cases`. The contract cases run in CI
  against a server on Postgres, with the Slack provider values set to fixed
  test strings. CI also runs `cargo fmt`, clippy with warnings denied,
  `cargo deny`, `cargo audit` and a pnpm audit. The client has about 510
  `it(` and `test(` calls in 57 files under `clients/app/test`.
- Deploy: `.github/workflows/image.yml` builds `docker/server.Dockerfile`
  with the web app inside, pushes it to ghcr, and posts to the Coolify
  deploy endpoint. The `latest` tag follows `main`. The steps for the switch
  from Rails are in `docs/rewrite/cutover.md`.
- Client: one SolidJS and TypeScript app in `clients/app` (Kobalte and
  Tailwind 4 components in `src/ui`), built by Vite for the Tauri 2 desktop
  app and served as the web app at `/:account/app` from the same `dist`.
  It is the only client for web and desktop. The Slint client stopped on
  2026-11-15 and its leftovers were removed on 2026-12-01. Store with an
  outbox: writes apply locally at once and flush in order. The server's
  newer record wins and a note that lost is kept as a "Conflict copy".
  Change-feed sync every 30 s. See `docs/rewrite.md`.
- Auth: sign in with GitHub (web OAuth, device flow, and the system browser
  handing a device token to a native client), emailed codes when SMTP is
  set, passkeys, browser sessions and device tokens. Session tokens are
  stored as SHA-256 digests. `GET /api/v1/server` lists the methods a
  server offers.
- Onboarding in the client: workday, look, first projects, optional
  starter content, through `/api/v1/onboarding`.
- Shell: the sidebar lists Today, Calendar, Lists and Notes in that order.
  Inbox, Focus and Search links are optional and hidden by default. The header
  holds the workspace switcher, search, notifications and capture.
  Command palette (Ctrl+K). Notifications are a popover.
- Today (2026-12-01): one timeline in `clients/app/src/today_timeline.ts`
  and `src/screens/today_timeline.tsx`. It lists tasks done today, a Now row
  for the task to do next (with its duration and done-by time), events,
  scheduled tasks, and the free time between them. A free gap lists
  unscheduled tasks that fit it as suggestions. A bottom tray holds the
  ask field and the status of the last capture. Tasks with no time outside
  work hours show "No time set". A notice shows when the workspace
  timezone differs from the device. The week report is the "This week"
  widget.
- Chat capture (2026-11-20): Ctrl+N on desktop opens a journal chat
  (`src/screens/capture_chat.tsx`, shown as a centred modal on desktop).
  Entries go to the daily note. A task can link to the journal entry it
  came from (`source_anchor` on tasks), and a task records which agent
  token created it (`created_by`). An end-of-day sweep suggests tasks from
  unlinked entries (`src/sweep.ts`).
- Other screens: tasks with nine views, calendar (day and week, drag to
  move, timezone picker, per-event timezone, event descriptions in
  Markdown), notes with a block editor (drag handles, columns, callouts)
  and templates, routines with learned step durations and finish-by pacing,
  focus sessions, search, ask, autoplan. Tasks, projects and routine steps
  can each link a note, and a note lists what links to it.
- Settings in the client, grouped under You (Appearance, Theme, General,
  Notifications, AI), Workspace (Workspace, Tags, Integrations, Data) and
  Account (Account, About). They cover theme, accent, font, density, start
  page and custom CSS, workday, passkeys, devices, webhooks, members and
  invitations, export, import, search answers key, tags, connections
  (OAuth starts in the browser from `/integrations/:provider/start`),
  encryption keys and publishing domains.
- Obsidian-compatible notes: Markdown rendered by the client
  (`src/markdown.ts`) with frontmatter properties, wikilinks (aliases,
  headings, embeds), nested tags, highlights, callouts of every type,
  tables, task lists, footnotes. HTML is sanitised and remote images are
  blocked. Import (zip or .md files, folders as parent pages, frontmatter
  tags and aliases) and an export zip. Daily note from a "Daily note"
  template under a "Daily notes" folder, tags that list the notes with that
  tag, heading outline.
- End-to-end encryption (`docs/privacy-model.md`): notes, calendar events
  and extension collections can be sealed on the device with AES-256-GCM
  (`src/collection_crypto.ts`, `src/routes/sealed.rs`). Collection keys are
  wrapped to each key holder's P-256 public key. Settings has an
  encryption tab and an account key view. The server stores ciphertext for
  sealed rows. A device pins encrypted collections so a server cannot turn
  encryption off.
- Inline note suggestions: while a note is typed or dictated, the client
  reads each paragraph on the device (`src/suggestions.ts`,
  `src/date_phrases.ts`, `src/note_context.ts`) and may call the server
  (`routes/ai/suggestions.rs`) for a model's reading. It underlines
  concepts, links records of any content collection, and proposes tasks,
  events, notes and people. Suggestions show as margin rows with a docked
  card, or as a grouped card for several items under one line. Obvious
  tasks can be added without asking, with Undo. A check can point out
  mistakes in a paragraph. Typos, shorthand and varied phrasing are read
  (`test/note_corpus.test.ts` runs a corpus of messy notes).
- Suggestion policy and history: `clients/app/src/suggest_policy.ts`
  decides per suggestion whether to hide it, show it or apply it. It
  weighs the model's probability, the gain from accepting, the cost of
  undoing and the cost of interrupting, adjusted by the accepted and
  skipped counts for that kind. The person's setting per kind (off,
  suggest, auto) always wins. Decisions are stored on the server
  (`/suggestion_decisions`, with counts per kind) and listed in the note
  menu as suggestion history. Answers to "ask about this" stay on the
  device.
- Decision model settings: Settings, AI lets each user add an optional
  decision model that answers fixed questions with probabilities
  (`routes/ai/decision.rs`). The format is System One or an
  OpenAI-compatible endpoint, with base URL, model and key (the key is
  encrypted and never returned). Without one, the main model's provider
  classifies paragraphs. The user can test and remove it.
- Content collections: extensions can define collections of records with
  a schema. `community/people` (People) and `community/recipes` (Recipes)
  are installable from the community index. Note suggestions can link to
  records of any content collection.
- Ask (optional, off by default): a per-workspace encrypted Anthropic key,
  full-text search picks the notes, one call per question. Settings calls
  this tab "Search answers".
- AI (per user, off by default, nothing is sent while off): each user adds
  their own models (Anthropic, or any OpenAI-compatible endpoint with its
  own base URL, model and key) and their own remote MCP servers (streamable
  HTTP, static header or MCP OAuth). Ctrl/Cmd+J opens the AI bar, and
  Ctrl/Cmd+Shift+J also sends the selection. Messages sent while a run is
  going are queued. Replies can be answer blocks with record lists and
  next-step buttons, and the bar has anchored, in-place and command-box
  layouts. Every write, and every remote tool the user has not allowed,
  comes back as a proposed action to accept or skip. Accepted workspace
  changes can be undone unless the records were edited since. Outbound
  URLs are checked against private ranges in production. Every saved model
  and server row has edit, test and remove.
- Integrations: Slack, Google Calendar and Todoist with per-workspace
  connect, disconnect and settings, pull and push, inbound webhooks with
  signature checks. A sync that starts failing notifies once. Contract
  cases cover them against fixed provider answers.
- JSON API under `/api/v1` with a change feed for client sync, and CORS for
  the extension origin. Reference in `docs/server-routes.md`.
- Browser extension (`clients/extension`, Firefox and Chrome, MV3): signs
  in with GitHub or a device token and captures a task that the server
  parses. Last checked 2026-11-07 (not rechecked since).
- Desktop: a Tauri 2 shell around the client in `clients/app/src-tauri`.
  Workspace folder: a folder the app keeps level with the workspace after
  every sync (notes as Markdown with the server export's file names and
  frontmatter, tasks as Obsidian Tasks lines, and a `.aquamarine/` folder
  for settings and extensions). The folder opens as an Obsidian vault. The
  webview can read only folders picked in a dialog. The server address
  must be https except for localhost.
- Task editor and filters: every task view has a "+" on each column,
  group, day and cell. The editor has title, description, due date,
  scheduled time, minutes, priority, project, repeat, tags, category,
  location and subtasks. As the title is typed the server parses it
  (`POST /api/v1/parse`, for example "tomorrow at 5pm", "every monday",
  "#tag", "!high") and fills the fields the person has not set. Every task
  view has a filter bar. The Tasks tab uses the workspace's `task_filter`
  preference, and a view in a pane keeps its own.
- Panes and widgets: the content column is a tree of splits around the
  main view, every pane a stack of widget tabs (table of contents, links,
  tags, calendar, task list, a single note, a single task, a routine,
  counts, recent notes, This week). Layout is by drag and drop on pointer
  events, saved per workspace as the `layout` preference. A setting tiles
  widgets inside the main panel. Dividers drag to resize. Widgets adapt to
  the size of their tile.
- Shared fields: tags, category and date come from one module
  (`src/screens/shared_fields.tsx`) in the task editor and the note
  editor. On a note they are the `tags`, `category` and `date` frontmatter
  keys, and typing frontmatter updates the fields.
- Scoped API tokens: a token carries a list of scopes, `read:` or `write:`
  for each of ten families (notes, tasks, routines, tags, projects,
  workspace, events, focus, search, settings). Existing device tokens keep
  full access. A scoped token is bound to the workspace it was minted in.
  Every API route checks its scope and answers 403 with the scopes it
  wanted. A token that can read encrypted data cannot write plain copies.
  Settings writes need a manager.
- Extensions: an extension is a folder with `manifest.json` and a
  JavaScript entry. The app installs from `.aquamarine/extensions/` in the
  workspace folder or from the community index (`community/index.json`,
  served at `/extensions/`). Extension code runs in a Web Worker inside a
  sandboxed iframe with no network. The host answers each
  `aquamarine.<family>.<method>` call after checking the scope the
  manifest asked for, with a token minted for that extension. Widgets
  return HTML that DOMPurify reduces to text markup. Commands appear in
  the palette. The sample `word-count` extension installs from the index.
  Guide and API reference are in `docs/extensions`.
- Content security policy: the web app sends `script-src 'self' blob:`
  plus the frame script's hash and a per-request nonce, and
  `frame-ancestors 'none'`. Other pages get a default policy, and the
  server sends HSTS for an https origin. The desktop policy in
  `tauri.conf.json` lists the same frame script hash.
- MCP server: `POST /mcp` is a streamable HTTP MCP endpoint with a bearer
  token only, never the browser cookie. It offers tools for notes, tasks,
  routines and search, and resources under `aquamarine://`. A call without
  the needed scope is an HTTP 403, and `tools/list` shows only the tools a
  token can call. The cases are in
  `crates/aquamarine-contract/tests/cases/mcp.rs`.
- Behaviour descriptions: `docs/behaviour` describes each feature from the
  user's side, and `docs/privacy-model.md` lists what the server sees.

## Feature inventory (2026-11-03, not rechecked since)

Checked against obsidian.md, its most-installed community plugins
(Excalidraw, Templater, Dataview, Tasks, Git, Advanced Tables, Calendar,
Style Settings, Kanban, QuickAdd, Omnisearch, Outliner, Periodic Notes) and
dysperse.com (its nine collection views, templates gallery, labels and
collections, 32 Radix-based themes). "Everywhere" means web, desktop and
the extension where the feature makes sense there.

Done:
- Notes: reading view, edit view, wikilinks with aliases and headings,
  embeds, backlinks, outline, tags, properties, callouts, daily notes,
  page templates with date placeholders, import and export.
- Tasks: list with inbox and project filters, today, week calendar,
  per-project kanban, focus sessions, routines, search, command palette.
- Task views from one module (`clients/app/src/views`): list, kanban, grid,
  planner, skyline, stream, workload, matrix, calendar. Drag between
  columns, days and matrix cells. The chosen view is the `task_view`
  preference.
- Tasks drag across views: onto Today in the sidebar, onto the Inbox or
  a project chip on the Tasks bar, or onto a calendar column to schedule
  them at that quarter hour.
- Focus follows the calendar block, as in aftertone.io: a session on a
  block under way ends with the block, and extending or shortening it
  moves the block's end. Complete, Complete now, Extend, Auto-extend, an
  actions menu, subtasks, Pause and Move to inbox.
- The API accepts every preference. Every preference is editable on web
  and desktop.
- Notes show words, characters and backlinks, with a "Linked from" list.

Planned for this goal (not rechecked since 2026-11-03):
- Collections (a saved filter with a default view) in the sidebar, like
  Dysperse's labels and collections.
- Templates for tasks, routines and collections, with page templates in
  the same gallery.
- Notes: wikilink autocomplete while typing, live preview beside the
  editor, weekly notes, daily-note marks on the calendar.
- Dysperse-style look: tinted 12-step palette per accent, 31 accents,
  larger radius, Jost for text.

Out of scope (reason):
- Canvas, Excalidraw drawings, Dataview queries, Templater scripts (no
  plugin runtime, notes stay plain Markdown).
- A graph of the whole workspace (planned as phase 5 of
  `docs/rewrite/graph-view.md`; only the graph around one note is built).
- Map view (a task's location is free text, not coordinates).
- Voice capture and email forwarding (no inbound mail).

## Not done

- Nothing in this update was built or run. The last recorded check of the
  Rust side of the desktop app is `cargo check` on 2026-11-04. It has not
  been launched here, and extensions in the desktop app under the Tauri
  CSP in WebKitGTK are untested (not rechecked since 2026-11-07).
- Cutover: `docs/rewrite/cutover.md` still lists steps that need the
  owner's OK, including removing the Rails files and the old queue tables.
  Whether they are done in production is not known here.
- `docs/rewrite/solid-port.md` lists Slint-only work to port to the Solid
  client. Its unticked items are still open.
- AI residuals (not rechecked since 2026-11-07): replies are not streamed
  (the bar polls until the run ends), a proposed create has no id yet so
  one run cannot chain edits onto it, a remote tool the user allowed runs
  without asking, so injected text can still send data out through it, and
  local models work only when the server can reach them.
- Android: not covered since the Flutter app was removed. Tauri 2 can
  target Android from the same code once the Android toolchain is set up
  (not rechecked since 2026-11-07).
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have (not rechecked since
  2026-11-07).
- Review residuals (not rechecked since 2026-11-07): the Scheduled field
  shows the device clock while parsing and the views use the workspace
  timezone, parsed fields stay set when their fragment is deleted from the
  title, the date-range filter is hidden in task-list panes, boards with
  fewer than six columns can scroll sideways in a narrow pane, and the
  Counts widget, the unlabeled date-range inputs and small control targets.
