# Status

Updated 2026-12-18, checked against local `main` at `a951587a`.

The server is Rust. `clients/app` is the client for the web, the desktop and
Android. Test counts below come from grep over the source. Nothing was built
or run to write this update.

## Done

- Server: Rust, in six crates under `crates/`. `aquamarine-server` is an
  axum and sqlx server on Postgres. `aquamarine-core` holds shared logic
  such as the Markdown renderer and the date phrase parser.
  `aquamarine-wasm` builds core's date phrase parser and repeat rules as
  WebAssembly for the client. `aquamarine-runner` runs a member's device
  workflows on a machine they control. `aquamarine-contract` holds contract
  cases that run against a live server. `aquamarine-meaning` turns texts into
  vectors for search by meaning in a container of its own, for the server when
  an operator turns that on. The API is JSON under `/api/v1`,
  multi-tenant by workspace, with UUID keys and every record scoped to a
  workspace. The server also serves the web app, published pages, the
  sign-in pages and mail, the public homepage, `/download`, the docs under
  `/docs` (each page also as Markdown) and `/llms.txt`. Background jobs run
  from a `queue_jobs` table in the server process (`src/queue.rs`). The
  server creates the schema at start from
  `crates/aquamarine-server/migrations`. `docker/compose.yml` and the
  server's `init` subcommand set up a self-hosted server.
- Tests: 453 `#[test]` and `#[tokio::test]` functions (355 in the server
  crate, 92 in the core crate, 4 in the runner crate, 2 in the contract
  crate) and 390 contract cases registered with `case("...")` in
  `crates/aquamarine-contract/tests/cases`. The contract cases run in CI
  against a server on Postgres, with the Slack provider values set to fixed
  test strings. CI also runs `cargo fmt`, clippy on the whole workspace with
  warnings denied, `cargo deny`, `cargo audit` and a pnpm audit. Its client
  job builds the wasm parser, then runs `pnpm check`, `pnpm lint`,
  `pnpm test` and a startup bundle size check, and a click walk job clicks
  through the built client as the server serves it. The client has 1765
  `it(` and `test(` calls in 167 files under `clients/app/test`.
- Deploy: `.github/workflows/image.yml` builds the web app, the server and
  the runner, and pushes the server image (with the web app inside) and the
  runner image to ghcr. Once CI passes on the commit, its deploy job moves the
  `latest` tag, posts to the Coolify deploy endpoint and waits until
  production runs the commit. Deploys run one at a time, and a commit older
  than the one in production isn't deployed. The `latest` tag follows `main`.
  `.github/workflows/release.yml` builds the
  desktop app (deb, rpm and AppImage), a signed Android APK, the server, the
  runner and the web app for a release tag. When the repository has the
  `TAURI_SIGNING_PRIVATE_KEY` secret and `tauri.conf.json` has the matching
  public key, it also signs the desktop bundles and publishes `latest.json`
  (`script/update-manifest.mjs`), which `/download/latest.json` redirects to
  for in-app updates. The apps don't read it yet. The steps for the switch from
  Rails are in `docs/rewrite/cutover.md`.
- Client: one SolidJS and TypeScript app in `clients/app` (Kobalte and
  Tailwind 4 components in `src/ui`), built by Vite for the Tauri 2 desktop
  app and the Android app, and served as the web app at `/:account/app` from
  the same `dist`. A service worker lets the web app open offline. Store
  with an outbox: writes apply locally at once and flush in order. The
  outbox is kept in IndexedDB, one per browser tab, and stays on the device
  across sign-out and workspace switches. A queued create carries a
  client-generated id, so a retry does not duplicate it. When two devices
  change different lines of a note, the edits are merged line by line, and a
  canvas merges card by card. When both change the same lines, the server's
  body is saved as a "(conflict copy)" note and this device's body stays on
  the original. Change-feed sync every 5 s while the window is focused and
  every 30 s otherwise. See `docs/rewrite.md`.
- Auth: sign in with Google (OpenID Connect) or GitHub (web OAuth, GitHub's
  device flow, and the system browser handing a device token to a native
  client), emailed codes when SMTP is set, passkeys, browser sessions and
  device tokens. Session tokens are stored as SHA-256 digests.
  `GET /api/v1/server` lists the methods a server offers. An operator can
  close sign-ups (`src/signups.rs`): an address can then make an account
  only when it is an operator's, has an approved access request, or has a
  workspace invitation waiting.
- Operators (the addresses in `AQUAMARINE_OPERATOR_EMAILS`) get a Server
  stats page (`/admin`, from the palette and Settings, About) with nightly
  counts, scrubbed crash reports from people who agreed to send them,
  access requests, the homepage's "Notify me" list, and the server's
  recurring jobs. A notification tells them when one of those stops working
  and when it works again. Everyone else gets a 404 for those routes.
- Onboarding in the client, in three screens: what the workspace is for and
  the usual hours, what the person is working on (a project a line), and
  light or dark, through `/api/v1/onboarding`. A member who joins a workspace
  that has finished onboarding gets only light or dark. A workspace switched
  to in the same session gets every screen. The three questions only the AI
  uses are asked once, after the person connects their first model. Settings,
  Data adds the sample tasks and notes.
- Shell: on the desktop the sidebar is a column of icons with a Notes panel
  beside it. It lists Today, Calendar and Lists in that order, then one link
  per extension view under an "Extensions" heading, then the note actions,
  favourite notes and the note tree. Routines, Unscheduled, Notes, Focus
  and Search links are optional and hidden by default. Their order, hidden
  links and the sidebar width are per-member preferences. Mod+\ collapses
  the sidebar to its icon column. The sidebar header holds the workspace
  button, search and commands, notifications and capture. Command palette:
  Alt+K, or Cmd+K on macOS, with results grouped under Recent, Actions and
  Results. Notifications are a popover of compact rows, and each member has
  their own read state (`notification_reads`). The desktop app binds Mod+1
  to 4 for Today, Calendar, Lists and Notes, Mod+N, Mod+T, Mod+W,
  Mod+Shift+T, Mod+Tab and Mod+R. The web app binds Alt+1 to 4 and Alt+N
  because a browser keeps those. Both bind `?` for the shortcut list
  (`screens/shell.tsx`, `screens/workspace.tsx`, `platform.ts`). The desktop
  app also has a quick-search launcher window on a global shortcut (Alt+Space
  by default, `src-tauri/src/launcher.rs`). Back and Forward buttons show in
  the desktop, Android, e-ink and installed web app.
- Narrow windows and touch: under 768 px the sidebar is a drawer, a top bar
  and a bottom bar (Today, Lists, Capture, Calendar, Notes) appear, panes
  show one at a time, Settings opens as a list of sections and dialogs open
  as sheets. On touch screens rows are picked up by holding them, a 400 ms
  hold opens the record menu, and the editor docks a toolbar above the phone
  keyboard.
- Today: one timeline in `clients/app/src/today_timeline.ts` and
  `src/screens/today_timeline.tsx`. It lists tasks done today, a Now row for
  the task to do next (with its duration and done-by time, and Reschedule
  once it is missed), events, scheduled tasks, and the free time between
  them. A free gap lists tasks that fit it as suggestions, including tasks
  due in the next 3 days. A tray beside the timeline holds the day's note
  and a box to write to it. Tasks with no time outside work hours show "No
  time set". A notice shows when the workspace timezone differs from the
  device. The week figures are in the "Week report" widget, and "This week"
  is a seven-day agenda widget.
- Capture: Ctrl+N on desktop, Alt+N on the web, the sidebar's Capture
  button or the phone's bottom bar open Today's tray docked at the bottom of
  the current page (`src/screens/today_tray.tsx`, `src/capture.ts`).
  Entries go word for word under a "Journal" heading in the daily note,
  with photos and files attached. A task can link to the journal entry it
  came from (`source_anchor` on tasks), and a task records who created it
  (`created_by`, `created_by_kind`). With the AI on, it reads each entry and
  saves events, tasks and people, each with Undo, and files entries into
  notes, folders, projects or recipes on the device (`src/filing.ts`), which
  says where each went with Undo and Move. An end-of-day sweep suggests tasks
  from unlinked entries (`src/sweep.ts`). In a workspace whose notes are
  encrypted, the tray asks once before it sends a message to the AI
  provider, naming the AI host (`src/screens/capture_consent.tsx`). Without
  that consent no AI run starts: the message still goes to the daily note,
  and only its task-marked lines become tasks. While the caret is on a
  `- [ ]` line, a line under the box shows what the rule-based parser read
  from it (`src/quick_parse.ts`), except while notes are encrypted. With
  the AI on, a sent message's `- [ ]` lines become tasks through that parser
  before the run starts, with Undo, and the run gets their ids as
  `quick_task_ids`, null for one removed before it was sent. The run's
  `tasks_create` names such a line by number, and becomes a `tasks_update`
  of the saved task for the fields it read differently, or nothing when they
  agree or the task was removed (`routes/ai/agent.rs`). Extensions can add a
  question row to the tray.
- Other screens: tasks with nine views (list, kanban, grid, planner,
  skyline, stream, workload, matrix, calendar), calendar (day and week, drag
  to move, drag the bottom edge to resize, timezone picker, per-event
  timezone, event descriptions in Markdown, repeating events edited as this
  one, following or all, delete with Undo), notes with a block editor (drag
  handles, columns, callouts, a slash menu, tables edited cell by cell,
  images resized and aligned), routines with learned step durations and
  finish-by pacing, focus sessions, search (title matches first, also
  events and extension records), ask, autoplan. Tasks, projects and routine
  steps can each link a note, and a note lists what links to it. Task cards
  reorder by drag in Kanban and in list groups, task rows show subtask
  progress, and a repeating task's next occurrence copies its subtasks.
  Unscheduled and Projects are chips on the Lists screen. Tasks have
  optional assignees, and reminders go to the assignee. A right-click menu
  covers tasks, notes, events, projects, days, subtasks, routines and
  extension records. Tasks, events and notes convert into one another and
  copy as each other.
- Settings in the client, grouped under You (General, Appearance, Workday),
  AI (Behaviour, Models and tools, Workflows, History), Workspace (Workspace,
  Tags, Integrations, Extensions, Data) and Account (Sign-in and devices,
  Encryption, About, with Developer and Diagnostics under About). Look,
  layout, click and custom CSS preferences belong to each member, as do the
  daily and weekly report emails. The e-ink look, motion and bold text belong
  to the device. The tabs cover theme presets and saved themes, accent,
  font, density, start page and custom CSS, workday, passkeys, devices and
  runners, webhooks, members and invitations, file storage, custom domains,
  export, import, tags, connections and calendar feeds (OAuth starts in the
  browser from `/integrations/:provider/start`), encryption keys, leaving a
  workspace and deleting the account. The server lets only an owner or admin
  change webhooks, connections, calendar feeds, members and extensions. The
  client shows those read-only, or with disabled buttons, to other members.
- Obsidian-compatible notes: Markdown rendered by the client in read mode
  (`src/markdown.ts`, written to match the core renderer used for published
  pages) with frontmatter properties, wikilinks (aliases, headings,
  embeds), nested tags, highlights, `%%` comments removed, callouts of every
  type, tables, task lists, footnotes, and Obsidian's image width and block
  alignment. Wikilinks, highlights and comments are read only outside code.
  HTML is sanitised and remote images are blocked. Typing `[[` in the editor
  opens a note title picker, and renaming a note from the editor title
  rewrites links to it. A Settings option writes Markdown links in place of
  wikilinks. Edit mode reads callouts by the core's rule (`src/callout.ts`)
  and shows footnote references and definitions as footnotes. Import (zip or
  .md files, folders as parent pages, frontmatter tags and aliases) and an
  export zip. Files pasted or dropped into a note upload as attachments (25
  MB each and 5 GB a workspace by default) and show inline for images;
  import and export carry them, and a published page shows attached images
  when the workspace is not encrypted. Archived notes can be deleted for good
  and are searchable. Daily notes from a "Daily note" template under a
  "Daily notes" folder, weekly notes titled by ISO week ("2026-W50") from a
  "Weekly note" template, tags that list the notes with that tag, heading
  outline, and a Gallery view of notes.
- Note history: the server keeps a note's replaced text at most once per
  10 minutes (50 per note; sealed notes keep their ciphertext; a re-key
  drops them all). "History" in the note menu compares and restores
  (`src/routes/pages/versions.rs`, `src/screens/note_history.tsx`).
- Templates: "Use as template" in the note menu, palette and tree, and a
  "New note from template" picker (`src/screens/templates.tsx`).
- Note calculations: lines with values add up into section and note totals,
  with unit, currency, date and time zone conversions and countdowns such as
  "days until dec 25" (`src/line_values`).
- Task reminders: minutes before the scheduled time, or the workspace's
  work start on the due date; a server job sends a `task_reminder`
  notification, and the app shows fresh ones as system notifications
  (`src/reminders.rs`, `src/reminder_alerts.ts`,
  `tauri-plugin-notification`).
- Canvas: a note of kind "canvas" stored as a JSON Canvas 1.0 file, the
  `.canvas` format Obsidian opens (`clients/app/src/canvas`,
  `src/routes/pages/canvas.rs`). It has cards for notes, files, text,
  records, links and groups, arrows, pan and zoom, touch gestures, a pen
  layer whose strokes can be selected and moved, a list view for phones,
  export as SVG or PNG, and publishing as a public page. Ctrl+J asks the AI
  about picked cards, and MCP clients add and edit cards
  (`notes_add_card`, `notes_edit_canvas`).
- Android: the Tauri 2 app in `clients/app/src-tauri/gen/android`, built as
  a signed APK by `release.yml` and offered on `/download`. It handles the
  Back gesture, picks an optional workspace folder with the system folder
  picker, and encrypts its key files with an Android Keystore key.
- E-ink: a device-local e-ink look with 16 greys, outlines, larger targets
  and no motion, and page-at-a-time layouts. The Android app turns it on by
  itself on a Supernote. There, live canvas pen strokes are drawn with the
  Supernote firmware's ink (`src/canvas/firmware_ink.ts`). That path has a
  Pen check view, a pen crosshair debug switch and an "ink only while
  writing" trial setting, and is still being tuned on a device.
- Graph view (option B of `docs/rewrite/graph-view.md`): the Links widget
  draws the open note's link graph, with notes that link to it on the left
  and notes it links to on the right, one or two steps out
  (`src/link_graph.ts`, `src/screens/link_graph_widget.tsx`). It also opens
  as a sheet or dialog from the palette. A tile too narrow to draw it shows
  link lists instead. Drawn nodes are keyboard-focusable and labelled, and a
  visually hidden text list of the same nodes follows them. The graph is
  built on the device, so it works in encrypted workspaces. The
  whole-workspace graph (phase 5) is not built and not planned.
- End-to-end encryption (`docs/privacy-model.md`): notes, calendar events,
  attachments and extension collections can be sealed on the device with
  AES-256-GCM (`src/collection_crypto.ts`, `src/routes/sealed.rs`).
  Collection keys are wrapped to each key holder's P-256 public key.
  Settings has an encryption tab and an account key view. The server stores
  ciphertext for sealed rows. A device pins encrypted collections so a
  server cannot turn encryption off. A device keeps its last key answers, so
  encrypted notes open offline, and holds writes it cannot seal yet until
  its key loads.
- Inline note suggestions: while a note is typed, the client reads each
  paragraph on the device (`src/suggestions.ts`, `src/date_phrases.ts`,
  `src/note_context.ts`) and may call the server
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
  menu as suggestion history. Answers to "ask about this" are saved on
  the server beside the note (`page_ai_comments`, at most 100 per person
  and note). In a workspace whose notes are encrypted they are sealed, and
  the server clears the run's prompt and selected text when the run ends
  (`docs/privacy-model.md`).
- Decision model settings: Settings, AI lets each user add an optional
  decision model that answers fixed questions with probabilities
  (`routes/ai/decision.rs`). The format is TypeSafe's System One or
  Cloudflare's Clef on Workers AI, with base URL, model and key (the key is
  encrypted and never returned). Without one, the main model's provider
  classifies paragraphs. The user can test and remove it.
- Content collections: extensions can define collections of records with
  a schema. Note suggestions can link to records of any content collection.
- Search answers (optional, off by default): a question on the Search page
  is answered from the workspace's notes by the asking member's own model
  and key, picked under Settings, Models and tools, Search answers. A plain
  full-text search picks the notes (`routes/ai/ask.rs`).
- AI (per user, off by default, nothing is sent while off): each user adds
  their own models (Anthropic, or any OpenAI-compatible endpoint with its
  own base URL, model and key), a web search service (Brave, Tavily, Exa,
  Serper or SearXNG) and their own remote MCP servers (streamable HTTP,
  static header or MCP OAuth). Ctrl/Cmd+J opens the AI bar, or the search
  palette when the AI is off. The shell handler does not tell Ctrl+Shift+J
  apart from Ctrl+J. Ctrl+J on a record opens an AI thread about it, and
  Shift+click picks several records. Selected text goes with a question as a
  context chip the person can switch off. Messages sent while a run is going
  are queued. Replies can be answer blocks with record lists and next-step
  buttons. Every write, and every remote tool the user has not allowed,
  comes back as a proposed action to accept or skip. Accepted workspace
  changes can be undone unless the records were edited since, from the AI
  bar or from Settings, AI, History; undoable actions load at app start, so
  Undo survives a reload. Accepting a note edit that went stale answers 409.
  Pending AI event moves, deletions, events and tasks are drawn on the
  Calendar and the Today timeline. Outbound URLs are checked against private
  ranges in production. Every saved model and server row has edit, test and
  remove.
- Workflows (`docs/behaviour/workflows.md`): a member's own jobs, started by
  hand, on a schedule or interval, when a task, event, note or extension
  record changes, when a task is completed, or by an outside client. A run
  follows written instructions with the AI or runs one tool with no AI.
  Changes wait for the member by default ("Ask me first"). A workflow can
  read encrypted data with a key copy, or run on one of the member's devices
  (`src/device_loop.ts`) or on `aquamarine-runner`, which call the AI
  provider themselves. Extensions can declare their own workflows.
- Integrations: Slack, Google Calendar and Todoist with per-workspace
  connect, disconnect and settings, pull and push, inbound webhooks with
  signature checks. Calendar feeds subscribe to any ICS or webcal link
  (`routes/calendar_feeds.rs`). A sync that starts failing notifies once.
  Contract cases cover them against fixed provider answers. Outbound
  webhooks send a stable `X-Aquamarine-Delivery` id on retries.
- JSON API under `/api/v1` with a change feed for client sync, and CORS for
  the extension origin. Reference in `docs/server-routes.md`.
- Browser extension (`clients/extension`, Firefox and Chrome, MV3): signs
  in with GitHub or a device token and captures a task that the server
  parses. A capture made while the server is unreachable is queued and
  sent later. Last checked against a running browser 2026-11-07 (not
  rechecked since).
- Desktop: a Tauri 2 shell around the client in `clients/app/src-tauri`.
  Workspace folder: a folder the app keeps level with the workspace after
  every sync (notes as Markdown with the server export's file names and
  frontmatter, tasks as Obsidian Tasks lines, attachments, and a
  `.aquamarine/` folder for settings and extensions). Its
  `.aquamarine/index.json` keeps hashes only, no note text. The folder opens
  as an Obsidian vault. The webview can read only folders picked in a
  dialog. The server address must be https except for localhost, `.local`
  names and private network addresses (`secureAddress` in `src/api.ts`).
- Task editor and filters: most task view columns and groups have a "+"
  button. List's Overdue and Done and Stream's Missed and Completed have
  none, and Calendar days have no button (clicking a day adds a task). The
  editor has title, description, due date, scheduled time, minutes,
  priority, project, assignee, repeat, reminder, tags, category, location
  and subtasks. Assignees show only in a shared workspace. As the title is
  typed the server parses it (`POST /api/v1/parse`, for example "tomorrow at
  5pm", "every monday", "#tag", "!high") and fills the fields the person has
  not set. Every task view has a filter bar. The Lists tab uses the
  workspace's `task_filter` preference, and a view in a pane keeps its own.
- Panes and widgets: the content column is a tree of splits around the
  main view, every pane a stack of widget tabs (table of contents, links,
  tags, calendar, This week, Week report, task list, a single note, a single
  task, a routine, counts, recent notes, projects, and extension widgets).
  Layout is by drag and drop on pointer events, saved per workspace as the
  `layout` preference. A setting tiles widgets inside the main panel.
  Dividers drag to resize. Widgets adapt to the size of their tile.
- Shared fields: tags, category and date come from one module
  (`src/screens/shared_fields.tsx`) in the task editor and the note
  editor. On a note they are the `tags`, `category` and `date` frontmatter
  keys, and typing frontmatter updates the fields.
- Scoped API tokens: a token carries a list of scopes, `read:` or `write:`
  for each of eleven families (notes, tasks, projects, routines, tags,
  calendar, focus, notifications, workspace, settings, extensions), plus
  `publish:notes`, `run:workflows` and `propose:workflows`
  (`crates/aquamarine-server/src/auth.rs`). The extension scopes can be
  narrowed to one extension as `read:extensions:<id>`. Existing device
  tokens keep full access. A scoped token is bound to the workspace it was
  minted in. Every API route checks its scope and answers 403 with the
  scopes it wanted. While notes are end-to-end encrypted, an extension token
  or key token with `read:notes` cannot write to plain stores through the
  REST routes. A key token on `/mcp` may write plain tasks and events (owner
  decision, 2026-11-17). Settings writes need a manager.
- Extensions: an extension is a folder with `manifest.json` and a
  JavaScript entry. The app installs from `.aquamarine/extensions/` in the
  workspace folder or from the community index (`community/index.json`,
  served at `/extensions/`). Extension code runs in a Web Worker inside a
  sandboxed iframe with no network. The host answers each
  `aquamarine.<family>.<method>` call after checking the scope the
  manifest asked for, with a token minted for that extension. Widgets
  return HTML that DOMPurify reduces to text markup, and a UI kit gives
  extensions shared forms, record headers, toasts and Undo. Commands appear
  in the palette. Disabling an extension removes its MCP tools, and an
  update the server refuses leaves the installed version in place. Settings
  are stored per workspace, and which extensions are on syncs across a
  member's devices. First-party extensions update by themselves. The
  community index lists `word-count`, `people`, `recipes`, `personal` and
  `subscriptions`. The Personal extension lists the notes tagged `personal`
  by theme, year and project and updates them from a daily extension
  workflow. Guide and API reference are in `docs/extensions`.
- Content security policy: the web app sends `script-src 'self'
  'wasm-unsafe-eval' blob:` plus the frame script's hash and a per-request
  nonce, and `frame-ancestors 'none'`. Other pages get a default policy, and
  the server sends HSTS for an https origin. The desktop policy in
  `tauri.conf.json` lists the same frame script hash.
- MCP server: `POST /mcp` is a streamable HTTP MCP endpoint with a bearer
  token only, never the browser cookie. It offers 40 tools: notes (list,
  get, create, update, append, upsert, replace section, archive, move,
  restore, publish, unpublish, publication get, add card, edit canvas),
  tasks (list, get, create, update, complete, reopen), projects (list,
  create, update), routines (list, get, start), calendar events (list,
  create, update, delete), tags list, members list, notifications (list,
  read), workflows (list, run, propose), `today` and `search`. It adds the
  tools of enabled extensions and serves resources under `aquamarine://`.
  A call without the needed scope is an HTTP 403, and `tools/list` shows
  only the tools a token can call. The cases are in
  `crates/aquamarine-contract/tests/cases/mcp.rs`.
- Behaviour descriptions: `docs/behaviour` describes each feature from the
  user's side, `docs/feature-map.md` lists how to reach each screen and
  which tests cover it, and `docs/privacy-model.md` lists what the server
  sees.

## Compared with Obsidian and Dysperse

Checked on 2026-11-03 against obsidian.md, its most-installed community
plugins (Excalidraw, Templater, Dataview, Tasks, Git, Advanced Tables,
Calendar, Style Settings, Kanban, QuickAdd, Omnisearch, Outliner, Periodic
Notes) and dysperse.com (its nine collection views, templates gallery,
labels and collections, 32 Radix-based themes). Rechecked against the code
on 2026-12-18.

Done:
- Notes: reading view, edit view, wikilinks with aliases and headings,
  embeds, backlinks, outline, tags, properties, callouts, daily and weekly
  notes, note templates, import and export.
- Canvas in Obsidian's JSON Canvas format, with pen ink. Excalidraw files
  are not read.
- Tasks: list with unscheduled and project filters, today, week calendar,
  per-project kanban, focus sessions, routines, search, command palette.
- Task views from one module (`clients/app/src/views`): list, kanban, grid,
  planner, skyline, stream, workload, matrix, calendar. Drag between
  columns, days and matrix cells. The chosen view is the `task_view`
  preference.
- Tasks drag across views: onto Today or Unscheduled in the sidebar, onto a
  project chip on the Lists bar, or onto a calendar column to schedule them
  at that quarter hour.
- Focus follows the calendar block, as in aftertone.io: a session on a
  block under way ends with the block, and extending or shortening it
  moves the block's end. Complete, Complete now, Extend, Auto-extend, an
  actions menu, subtasks, Pause and Remove time.
- The API accepts every preference. Every preference is editable on web
  and desktop.
- Notes show words, characters and backlinks, with a "Linked from" list.

Planned:
- Handwriting anywhere (H1 in the expansion plan): ink anchored to what it
  marks in notes, task notes, calendar events and days, extension records
  and image attachments, behind a setting.
- Templates for tasks and routines, and saved views, as blueprints (F9 in
  the expansion plan).

Not built, and not in the expansion plan:
- Notes: live preview beside the editor (the editor renders in place).
- Dysperse-style look: tinted 12-step palette per accent, 31 accents,
  larger radius, Jost for text. The app has its own theme presets.

Out of scope (reason):
- Dataview queries: Aquamarine has its own task views, search and widgets.
- Templater scripts: Aquamarine has its own note templates and workflows.
- Map view: Aquamarine has its own views, and a task's location is free
  text, not coordinates.
- Email forwarding: no mail intake is planned.
- Transcription of recorded voice: not planned. Keyboard dictation works.

## Not done

- Dictation is not built. The composer has a Talk button slot, and no
  screen uses it yet. Keyboard dictation works.
- Calendar events have no reminders; only tasks do.
- Nothing in this update was built or run. The desktop app has not been
  launched by an agent here, and extensions in the desktop app under the
  Tauri CSP in WebKitGTK are untested (not rechecked since 2026-11-07).
- Cutover: the Rails files are gone from the repository. Dropping the old
  `solid_queue_*` tables is the one step in `docs/rewrite/cutover.md` still
  waiting for the owner's OK. Whether it is done in production is not
  known here.
- `docs/rewrite/solid-port.md`: every item is ticked. The tick for sending
  unsent writes holds for the sign-in gate's sign-out buttons, and a 401
  keeps the outbox on the device (`ed60b93b`).
- AI residuals: the server streams the provider's answer
  (`routes/ai/stream.rs`) and stores the reply so far every 250 ms, and the
  AI bar polls the run every 300 ms. The AI bar's runs go through the
  server, so a local model works there only when the server can reach it;
  device workflows and the runner call the provider themselves. Not
  rechecked since 2026-11-07: a proposed create has no id yet, so one run
  cannot chain edits onto it, and a remote tool the user allowed runs
  without asking, so injected text can still send data out through it.
- Live round trips with Slack, Google and Todoist need provider app
  credentials, which this environment does not have (not rechecked since
  2026-11-07).
- Review residuals (not rechecked since 2026-11-07): the Scheduled field
  shows the device clock while parsing and the views use the workspace
  timezone, the date-range filter is hidden in task-list panes, boards with
  fewer than six columns can scroll sideways in a narrow pane.
- [x] Accessibility residuals rechecked 2026-12-18 with axe (WCAG 2.2 AA) on
  Today, Lists and Calendar at 1280 and 390, light and dark. The Counts
  widget is buttons, the date-range inputs are labelled From and To, done
  calendar chips no longer fall below 4.5:1, and every drag has a keyboard
  alternative (M). Calendar task chips get a 24px hit area for the check
  through `::before`; axe still flags them because it measures the
  button's own box.
