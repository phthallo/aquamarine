# Status

Updated 2026-12-04, checked against main at `0bae97d3`.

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
- Tests: 194 `#[test]` and `#[tokio::test]` functions (162 in the server
  crate, 30 in the core crate, 2 in the contract crate) and 260 contract
  cases registered with `case("...")` in
  `crates/aquamarine-contract/tests/cases`. The contract cases run in CI
  against a server on Postgres, with the Slack provider values set to fixed
  test strings. CI also runs `cargo fmt`, clippy with warnings denied,
  `cargo deny`, `cargo audit` and a pnpm audit. The client has 603
  `it(` and `test(` calls in 67 files under `clients/app/test`.
- Deploy: `.github/workflows/image.yml` builds `docker/server.Dockerfile`
  with the web app inside, pushes it to ghcr, and posts to the Coolify
  deploy endpoint. The `latest` tag follows `main`. The steps for the switch
  from Rails are in `docs/rewrite/cutover.md`.
- Client: one SolidJS and TypeScript app in `clients/app` (Kobalte and
  Tailwind 4 components in `src/ui`), built by Vite for the Tauri 2 desktop
  app and served as the web app at `/:account/app` from the same `dist`.
  It is the only client for web and desktop. The Slint client stopped on
  2026-11-15 and its leftovers were removed on 2026-12-01. Store with an
  outbox: writes apply locally at once and flush in order. The outbox is
  kept in IndexedDB and stays on the device across sign-out and workspace
  switches. A queued create carries a client-generated id, so a retry does
  not duplicate it. The server's newer record wins, and a note body that
  lost is kept as a "Conflict copy". Change-feed sync every 30 s. See
  `docs/rewrite.md`.
- Auth: sign in with GitHub (web OAuth, device flow, and the system browser
  handing a device token to a native client), emailed codes when SMTP is
  set, passkeys, browser sessions and device tokens. Session tokens are
  stored as SHA-256 digests. `GET /api/v1/server` lists the methods a
  server offers.
- Onboarding in the client: workday, look, first projects, optional
  starter content, through `/api/v1/onboarding`.
- Shell: the sidebar lists Today, Calendar, Lists and Notes in that order,
  with favourite notes above the note tree and an "Extensions" heading for
  links that extensions add. Unscheduled, Focus and Search links are optional and
  hidden by default. Their order, hidden links and the sidebar width are
  per-member preferences. The header holds the workspace switcher, search,
  notifications and capture. Command palette: Alt+K, or Cmd+K on macOS.
  Notifications are a popover, and each member has their own read state
  (`notification_reads`). The desktop app binds Mod+1 to 4 for the four
  screens, Mod+N, Mod+T, Mod+W, Mod+Tab and Mod+R. The web app binds Alt+1
  to 4 and Alt+N because a browser keeps those; both bind `?` for the
  shortcut list (`screens/shell.tsx`, `screens/workspace.tsx`,
  `platform.ts`).
- Today (2026-12-01): one timeline in `clients/app/src/today_timeline.ts`
  and `src/screens/today_timeline.tsx`. It lists tasks done today, a Now row
  for the task to do next (with its duration and done-by time), events,
  scheduled tasks, and the free time between them. A free gap lists
  unscheduled tasks that fit it as suggestions. A bottom tray holds the
  ask field and the status of the last capture. Tasks with no time outside
  work hours show "No time set". A notice shows when the workspace
  timezone differs from the device. The week report is the "This week"
  widget.
- Chat capture (2026-11-20): Ctrl+N on desktop and Alt+N on the web open a
  journal chat (`src/screens/capture_chat.tsx`, shown as a centred modal on
  desktop). Entries go to the daily note. A task can link to the journal
  entry it came from (`source_anchor` on tasks), and a task records which
  agent token created it (`created_by`). An end-of-day sweep suggests tasks
  from unlinked entries (`src/sweep.ts`). In a workspace whose notes are
  encrypted, the chat asks once before it sends a message to the AI
  provider, naming the AI host (`src/screens/capture_consent.tsx`). Without
  that consent no AI run starts: the message still goes to the daily note,
  and only its task-marked lines become tasks. While the caret is on a
  `- [ ]` line in today's tray, a line under the box shows what the
  server's rule-based parser read from it (`src/quick_parse.ts`); not while
  notes are encrypted. With the AI on, a sent message's `- [ ]` lines become
  tasks through that parser before the run starts, with Undo, and the run
  gets their ids as `quick_task_ids`. The run's `tasks_create` for such a
  line becomes a `tasks_update` of the saved task for the fields it read
  differently, or nothing when they agree (`routes/ai/agent.rs`,
  `quick_task`). Not while notes are encrypted.
- Other screens: tasks with nine views, calendar (day and week, drag to
  move, drag the bottom edge to resize, timezone picker, per-event timezone,
  event descriptions in Markdown, delete with Undo), notes with a block
  editor (drag handles, columns, callouts), routines with
  learned step durations and finish-by pacing, focus sessions, search, ask,
  autoplan. Tasks, projects and routine steps can each link a note, and a
  note lists what links to it. Task cards reorder by drag in Kanban and in
  list groups, task rows show subtask progress, and a repeating task's next
  occurrence copies its subtasks. Unscheduled and Projects are chips on the Lists
  screen.
- Settings in the client, grouped under You (General, Appearance, Workday),
  AI (Behaviour, Models and tools), Workspace (Members and folder, Tags,
  Integrations, Extensions, Data) and Account (Sign-in and devices, Encryption,
  Developer, About). Look, layout, click and custom CSS preferences belong
  to each member, as do the daily and weekly report emails. The tabs cover
  theme, accent, font, density, start page and custom CSS, workday,
  passkeys, devices, webhooks, members and invitations, export, import, the
  search answers key, tags, connections (OAuth starts in the browser from
  `/integrations/:provider/start`), encryption keys and publishing domains.
  The server lets only an owner or admin change webhooks, connections, the
  search answers key, members and extensions. The client shows those
  read-only, or with disabled buttons, to other members.
- Obsidian-compatible notes: Markdown rendered by the client in read mode
  (`src/markdown.ts`, written to match the core renderer used for published
  pages) with frontmatter properties, wikilinks (aliases, headings,
  embeds), nested tags, highlights, `%%` comments removed, callouts of every
  type, tables, task lists, footnotes. Wikilinks, highlights and comments
  are read only outside code. HTML is sanitised and remote images are
  blocked. Typing `[[` in the editor opens a note title picker, and
  renaming a note from the editor title rewrites links to it. Edit mode
  reads callouts by the core's rule (`src/callout.ts`) and shows footnote
  references and definitions as footnotes. Import (zip or .md files, folders as parent
  pages, frontmatter tags and aliases) and an export zip. Files pasted or
  dropped into a note upload as attachments (25 MB each by default) and show
  inline for images; import and export carry them, and a published page shows
  attached images when the workspace is not encrypted. Archived notes
  can be deleted for good and are searchable. Daily note from a "Daily
  note" template under a "Daily notes" folder, tags that list the notes
  with that tag, heading outline.
- Added 2026-12-11 on `feat/core-gaps`, not yet merged or deployed:
  - Note history: the server keeps a note's replaced text at most once per
    10 minutes (50 per note; sealed notes keep their ciphertext; a re-key
    drops them all). "History" in the note menu compares and restores
    (`src/routes/pages/versions.rs`, `src/screens/note_history.tsx`).
  - Templates: "Use as template" in the note menu, palette and tree, and a
    "New note from template" picker (`src/screens/templates.tsx`).
  - Weekly notes titled by ISO week ("2026-W50") in "Weekly notes", from a
    "Weekly note" template; calendar day heads link to their daily note.
  - Task reminders: minutes before the scheduled time or 09:00 on the due
    date; a server job sends a `task_reminder` notification, and the app
    shows fresh ones as system notifications (`src/reminders.rs`,
    `src/reminder_alerts.ts`, `tauri-plugin-notification`).
  - The workspace folder's `.aquamarine/index.json` keeps hashes only, no
    note text.
- Graph view (2026-12-04, option B of `docs/rewrite/graph-view.md`): the
  Links widget draws the open note's link graph, with notes that link to
  it on the left and notes it links to on the right, one or two steps out
  (`src/link_graph.ts`, `src/screens/link_graph_widget.tsx`). It also
  opens as a sheet or dialog from the note menu and the palette. A tile too
  narrow to draw it shows link lists instead. Drawn nodes are
  keyboard-focusable and labelled, and a visually hidden text list of the
  same nodes follows them. The graph is built on the device, so it works in encrypted
  workspaces. The whole-workspace graph (phase 5) is not built and not
  planned.
- End-to-end encryption (`docs/privacy-model.md`): notes, calendar events
  and extension collections can be sealed on the device with AES-256-GCM
  (`src/collection_crypto.ts`, `src/routes/sealed.rs`). Collection keys are
  wrapped to each key holder's P-256 public key. Settings has an
  encryption tab and an account key view. The server stores ciphertext for
  sealed rows. A device pins encrypted collections so a server cannot turn
  encryption off.
- Inline note suggestions: while a note is typed, the client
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
  menu as suggestion history. Answers to "ask about this" are saved on
  the server beside the note (`page_ai_comments`, at most 100 per person
  and note). In a workspace whose notes are encrypted they are sealed, and
  the server clears the run's prompt and selected text when the run ends
  (`docs/privacy-model.md`).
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
  HTTP, static header or MCP OAuth). Ctrl/Cmd+J opens the AI bar (the
  shell handler does not tell Ctrl+Shift+J apart from it). Selected text
  goes with a question as a context chip the person can switch off.
  Messages sent while a run is
  going are queued. Replies can be answer blocks with record lists and
  next-step buttons, and the bar has anchored, in-place and command-box
  layouts. Every write, and every remote tool the user has not allowed,
  comes back as a proposed action to accept or skip. Accepted workspace
  changes can be undone unless the records were edited since, from the AI
  bar or from Settings, Behaviour, History; undoable actions load at app start, so
  Undo survives a reload. Accepting a note edit that went stale answers 409.
  Pending AI event moves, deletions, events and tasks are drawn on the
  Calendar and the Today timeline. Outbound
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
  parses. A capture made while the server is unreachable is queued and
  sent later. Last checked against a running browser 2026-11-07 (not
  rechecked since).
- Desktop: a Tauri 2 shell around the client in `clients/app/src-tauri`.
  Workspace folder: a folder the app keeps level with the workspace after
  every sync (notes as Markdown with the server export's file names and
  frontmatter, tasks as Obsidian Tasks lines, and a `.aquamarine/` folder
  for settings and extensions). The folder opens as an Obsidian vault. The
  webview can read only folders picked in a dialog. The server address
  must be https except for localhost, `.local` names and private network
  addresses (`secureAddress` in `src/api.ts`).
- Task editor and filters: most task view columns and groups have a "+"
  button. List's Overdue and Done and Stream's Missed and Completed have
  none, and Calendar days have no button (clicking a day adds a task). The
  editor has title, description, due date,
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
  for each of eleven families (notes, tasks, projects, routines, tags,
  calendar, focus, notifications, workspace, settings, extensions), plus
  `publish:notes` (`crates/aquamarine-server/src/auth.rs`). Existing device
  tokens keep full access. A scoped token is bound to the workspace it was minted in.
  Every API route checks its scope and answers 403 with the scopes it
  wanted. While notes are end-to-end encrypted, an extension token or key
  token with `read:notes` cannot write to plain stores through the REST
  routes. A key token on `/mcp` may write plain tasks and events (owner
  decision, 2026-11-17). Settings writes need a manager.
- Extensions: an extension is a folder with `manifest.json` and a
  JavaScript entry. The app installs from `.aquamarine/extensions/` in the
  workspace folder or from the community index (`community/index.json`,
  served at `/extensions/`). Extension code runs in a Web Worker inside a
  sandboxed iframe with no network. The host answers each
  `aquamarine.<family>.<method>` call after checking the scope the
  manifest asked for, with a token minted for that extension. Widgets
  return HTML that DOMPurify reduces to text markup. Commands appear in
  the palette. Disabling an extension removes its MCP tools, and an update
  the server refuses leaves the installed version in place. Settings are
  stored per workspace. The community index lists `word-count`, `people`,
  `recipes` and `personal`. The Personal extension lists the notes tagged
  `personal` by theme, year and project, and sets up the "Update Personal
  pages" workflow, which runs on a device. Guide and API reference are in
  `docs/extensions`.
- Content security policy: the web app sends `script-src 'self' blob:`
  plus the frame script's hash and a per-request nonce, and
  `frame-ancestors 'none'`. Other pages get a default policy, and the
  server sends HSTS for an https origin. The desktop policy in
  `tauri.conf.json` lists the same frame script hash.
- MCP server: `POST /mcp` is a streamable HTTP MCP endpoint with a bearer
  token only, never the browser cookie. It offers 24 tools for notes
  (list, get, create, update, append, replace section, archive, publish,
  unpublish, publication get), tasks (list, get, create, update, complete,
  reopen), routines (list, get, start), calendar events (list, create,
  update, delete) and search, plus the tools of enabled extensions, and
  resources under `aquamarine://`. A call without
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
  import and export.
- Tasks: list with unscheduled and project filters, today, week calendar,
  per-project kanban, focus sessions, routines, search, command palette.
- Task views from one module (`clients/app/src/views`): list, kanban, grid,
  planner, skyline, stream, workload, matrix, calendar. Drag between
  columns, days and matrix cells. The chosen view is the `task_view`
  preference.
- Tasks drag across views: onto Today in the sidebar, onto the Unscheduled or
  a project chip on the Tasks bar, or onto a calendar column to schedule
  them at that quarter hour.
- Focus follows the calendar block, as in aftertone.io: a session on a
  block under way ends with the block, and extending or shortening it
  moves the block's end. Complete, Complete now, Extend, Auto-extend, an
  actions menu, subtasks, Pause and Remove time.
- The API accepts every preference. Every preference is editable on web
  and desktop.
- Notes show words, characters and backlinks, with a "Linked from" list.

Planned for this goal (not rechecked since 2026-11-03):
- Collections (a saved filter with a default view) in the sidebar, like
  Dysperse's labels and collections.
- Templates for tasks, routines and collections (note templates are
  built, see above).
- Notes: live preview beside the editor (the editor renders in place
  instead).
- Dysperse-style look: tinted 12-step palette per accent, 31 accents,
  larger radius, Jost for text.

Out of scope (reason):
- Canvas, Excalidraw drawings, Dataview queries, Templater scripts (no
  plugin runtime, notes stay plain Markdown).
- Map view (a task's location is free text, not coordinates).
- Voice capture and email forwarding (no inbound mail).

## Not done

- Dictation is not built (keyboard dictation works).
- Calendar events have no reminders; only tasks do.
- Nothing in this update was built or run. The last recorded check of the
  Rust side of the desktop app is `cargo check` on 2026-11-04. It has not
  been launched here, and extensions in the desktop app under the Tauri
  CSP in WebKitGTK are untested (not rechecked since 2026-11-07).
- Cutover: the Rails files are gone from the repository. Dropping the old
  `solid_queue_*` tables is the one step in `docs/rewrite/cutover.md` still
  waiting for the owner's OK. Whether it is done in production is not
  known here.
- `docs/rewrite/solid-port.md`: every item is ticked. The tick for sending
  unsent writes holds for the sign-in gate's sign-out buttons, and a 401
  keeps the outbox on the device (`ed60b93b`).
- AI residuals: replies stream by polling (the server stores the reply
  every 250 ms and the bar polls every 300 ms; rechecked 2026-12-11). Not
  rechecked since 2026-11-07: a proposed create has no id yet so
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
  timezone, the date-range filter is hidden in task-list panes, boards with
  fewer than six columns can scroll sideways in a narrow pane, and the
  Counts widget, the unlabeled date-range inputs and small control targets.
