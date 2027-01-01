# Feature map

Each feature below lists how a user reaches it and which checks prove it works. To check one in the browser, start `script/drive-server`, run `node script/drive.mjs seed` once, then from `clients/app` run `node script/drive.mjs go <route> screenshot /tmp/x.png` and read the PNG. Tests are in `clients/app/test/`; the route table is `src/screens/routes.ts`.

## Screens

### Today
- **Reach:** sidebar item Today; bottom nav Today; Mod+1 on desktop, Alt+1 on web.
- **Route:** `go today`
- **Proof:** `today.test.tsx`, `today_timeline.test.ts`, `today_tray_kept.test.tsx`, `today_tray_lines.test.tsx`; free time: `cargo test -p aquamarine-core plan`; `node script/drive.mjs go today screenshot /tmp/x.png`

### Needs you
- **Reach:** beside Today's timeline in a pane 760 px wide or more, with the arrow "Open Needs you" to the page, a list beside the open card; the "Needs you" tab in a narrower pane and on a phone; the count beside Today in the sidebar; the Needs you widget. Cards for proposed changes (one for each run), questions, extension questions, people to add, journal tasks and entries to file; keys J K A D E S T; "Why?".
- **Route:** `go today`, then the arrow "Open Needs you", or in a narrow pane the "Needs you" tab. No route of its own.
- **Behaviour:** [needs you](behaviour/today/needs-you.md). The card "Same person?" (organisation, place, project) shows with two records that share an email address, an account or a full name, and opens from "Merge with…" in the ⋯ menu of a person, an organisation, a place or a project. "Merged from <name>" on the kept record has Undo: [merge](behaviour/records/merge.md).
- **Proof:** `needs_you.test.tsx`; contract case `needs/proposals-and-questions`; `node script/drive.mjs go today screenshot /tmp/x.png`

### What Aquamarine asks by itself
- **Reach:** cards in Needs you before a birthday, term, exam, trip, renewal or holiday, after a quiet time, and in a new month or year. Switches in Settings, Behaviour, "Aquamarine asks about".
- **Route:** `go today`, `go settings/behaviour`. `GET` and `POST /api/v1/asks`, `POST /api/v1/asks/{id}/answer` and `/dismiss`, `DELETE /api/v1/asks/{id}/decision` and `/asks/pauses/{kind}`.
- **Behaviour:** [asks by itself](behaviour/today/asks-by-itself.md).
- **Proof:** contract cases `asks/*`; `cargo test -p aquamarine-core --features dates moments`; `node script/drive.mjs go settings/behaviour screenshot /tmp/x.png`

### Working now
- **Reach:** the Working now widget and its "+N more" and "Show all" sheet. "<writer> is on it" in a task's meta on Today's timeline and in the Now row.
- **Route:** no route of its own; `GET /api/v1/working`, `POST /api/v1/working/{id}/stop`.
- **Behaviour:** [working now](behaviour/today/working-now.md).
- **Proof:** `working_now.test.tsx`; contract cases `working/running-runs-with-steps-and-target` and `working/stop-ends-a-run-and-its-session`

### Presence
- **Reach:** Settings, Notifications, the "Away after" row (hint "Without using any of your devices, in work hours."). The app reports use in the background; there is no other screen.
- **Route:** `go settings`. `GET /api/v1/presence` (scope `read:workspace`); the app adds `active=1` to `GET /api/v1/changes`.
- **Behaviour:** [presence](behaviour/shell/presence.md).
- **Proof:** contract cases `presence/app-use-makes-a-member-active`, `presence/a-token-does-not-count-as-use`, `presence/focus-comes-first` and `presence/idle-minutes-is-a-members-own`; `clients/app/test/presence_heartbeat.test.ts`.

### Context now
- **Reach:** the `context_now` tool in every AI run; for MCP, Settings, Devices, the "Share context" switch on a token's row.
- **Route:** `go settings`, then Devices. The app adds `screen` and `record` to the `active=1` heartbeat; `PATCH /api/v1/settings/devices/{id}` with `share_context`.
- **Behaviour:** [context now](behaviour/ai/context-now.md).
- **Proof:** contract cases `context/now-in-a-workflow-run`, `context/mcp-needs-share-context` and `context/sealed-note-gives-no-title`; `clients/app/test/screen_report.test.ts`, `clients/app/test/presence_heartbeat.test.ts`, `clients/app/test/devices_screen.test.tsx`.

### Draft notes
- **Reach:** ask the AI bar to make something; the card under the answer ("Draft", "Keep", "Discard"); the "Draft" bar above an open draft note.
- **Route:** `go today`, then the AI bar. No route of its own; `PATCH /pages/:id` with `draft`.
- **Behaviour:** [draft notes](behaviour/ai/drafts.md).
- **Proof:** contract case `ai/make-note-saves-a-draft`.

### Channels
- **Reach:** sidebar item Channels and bottom nav Channels, both once there is another member, an agent or a message; the palette; Lists, a project's tab, "Open channel". Not shown while notes are end-to-end encrypted.
- **Route:** `go channels`, `go channels/general`, `go channels/<project id>`, with `/board` `/thread/<message or task id>` and `/subagent/<its id>`
- **Behaviour:** [channels](behaviour/ai/channels.md).
- **Agents and the orchestrator:** the button "Agents" in a channel's head. The default is in Settings > Workspace, group Agents.
- **Connect an agent:** the palette, a channel's ⋯ menu, the button under "No messages yet", or the Agents panel while it has no agents.
- **For agents:** the MCP tool `channel_wait` with `command: true`, then `aq wait` ([aq command line](behaviour/cli.md#waiting-for-an-agent)), and `aq hook` for the hooks of Claude Code and Codex.
- **Proof:** contract cases `channels/*`; `node script/drive.mjs demo go channels screenshot /tmp/x.png`

### Lists
- **Reach:** sidebar item Lists; bottom nav Lists; Mod+3 / Alt+3. Its row of tabs has All, Unscheduled, the projects and the saved views of tasks. `tasks/<view>` opens one way of showing it; `inbox` (Unscheduled) is an optional sidebar item.
- **Route:** `go tasks`
- **Proof:** `task_screens.test.tsx`, `task_views.test.tsx`, `views_screen.test.tsx`, `task_filters.test.tsx`, `task_editor.test.tsx`; `node script/drive.mjs go tasks screenshot /tmp/x.png`
- **Multi-select:** Ctrl/Cmd+click or Shift+click rows, or "Select" in a row's record menu (right-click or hold); the bar at the foot has the bulk actions. Also in the note tree and search. Proof: `multi_select.test.tsx`.
- **Replan:** header menu ⋯ › "Replan" on Lists and Today. Proof: `multi_select.test.tsx` ("replan"); contract case `tasks/autoplan-replan`.
- **Autoplan:** header menu ⋯ › "Autoplan" on Lists and Today opens the plan as one set of changes; the Calendar draws it dashed on the grid. The scheduler is `aquamarine-core` `schedule`, called by `POST /tasks/autoplan`. Behaviour: [autoplan](behaviour/tasks/autoplan.md). Proof: `cargo test -p aquamarine-core schedule`; `autoplan.test.tsx`; contract cases `tasks/autoplan*`.

### Saved views
- **Reach:** palette "New view", "Saved views" and each view by name; the tabs of Lists, a collection and a tag's page, with "+" ("Add a view"); Lists ⋯ › "Saved views"; the Saved view widget; asking the AI for one, or to change the open one; an extension blueprint's change set ([templates from extensions](behaviour/notes/templates.md#templates-from-extensions)). Not in the sidebar.
- **Route:** `go view` (the list), `go view/<id>`, `go tasks/view/<id>`, `go collections/<extension>/<collection>/<id>`, `go tag/<name>/view/<id>`
- **Does:** tasks, notes, events or an extension collection as a table, board, gallery, timeline, calendar, chart or custom view (list, shelf or days, from chosen parts); per member; a secret calendar feed for tasks and events views. Extensions get the same table, board and gallery in `ui.crud` (`views`).
- **Behaviour:** [saved views](behaviour/tasks/saved-views.md)
- **Proof:** `saved_views.test.tsx`, `view_model.test.ts`, `extension_crud_views.test.ts`, `task_filters.test.tsx`, `importers.test.ts` (blueprint views); `cargo test -p aquamarine-core views ics`; `cargo test -p aquamarine-server view_feed`; contract cases `view_feeds/*`, `views/*`

### Snooze, blocked by and estimates
- **Reach:** the task editor's Add row, "Snooze" and "Blocked by"; the estimate shows as "About <length>" in the empty Duration choice. Blocked rows read "Blocked by <title>"; marking one done offers "Done anyway".
- **Behaviour:** [task editor](behaviour/tasks/task-editor.md#snooze), [autoplan](behaviour/tasks/autoplan.md).
- **Proof:** `cargo test -p aquamarine-core estimate`; `cargo test -p aquamarine-core schedule`; contract cases `tasks/snooze-and-blocked-by`, `tasks/complete-blocked`, `tasks/autoplan-skips-snoozed-and-blocked`, `tasks/autoplan-estimates`, `tasks/autoplan-after-blocker`, `tasks/autoplan-blocker-first`, `mcp/tasks-blocked-and-snoozed`; `vault.test.js` "writes snooze and blockers", `undo.test.ts` "finishing a blocked task".

### Calendar
- **Reach:** sidebar item Calendar; bottom nav Calendar; Mod+2 / Alt+2.
- **Route:** `go calendar`
- **Proof:** `calendar_screen.test.tsx`, `calendar.test.ts`; `node script/drive.mjs go calendar screenshot /tmp/x.png`

### Routines
- **Reach:** optional sidebar item Routines (hidden until shown in sidebar edit mode); palette. `routines/<id>` runs one routine, `routines/<id>/start` starts it.
- **Route:** `go routines`
- **Proof:** `routines.test.tsx`; `node script/drive.mjs go routines screenshot /tmp/x.png`

### Notes
- **Reach:** sidebar item Notes (optional); bottom nav Notes; Mod+4 / Alt+4; More sheet on phones.
- **Route:** `go pages`
- **Proof:** `pages.test.tsx`, `page_tree.test.tsx`, `page_editor_failed.test.tsx`; `node script/drive.mjs go pages screenshot /tmp/x.png`

### Settings
- **Reach:** sidebar header and palette; narrow screens show a section list first. Tabs are listed under Settings below.
- **Route:** `go settings`
- **Proof:** `settings.test.tsx`, `settings_sections.test.tsx`; `node script/drive.mjs go settings screenshot /tmp/x.png`

### Focus
- **Reach:** optional sidebar item Focus; More sheet on phones; the focus action on a task. `focus/<id>` focuses one task.
- **Route:** `go focus`
- **Proof:** `focus.test.tsx`; `node script/drive.mjs go focus screenshot /tmp/x.png`
- **Lengths:** the offer card's row of lengths (default, 15, 25, 50, 90 min, Auto-extend); L picks the next. Behaviour: `behaviour/focus/focus-sessions.md#lengths`.

### Activity log
- **Reach:** desktop app only. Settings › Workday › Activity log turns it on ("Apps" or "Apps and window titles") and clears it. Shows as the "On this computer" line at the top of Today's timeline and under a finished focus session's card.
- **Route:** `go settings/workday`
- **Proof:** `activity_log.test.ts`; `cargo test --lib activity` in `clients/app/src-tauri`; `AQUAMARINE_DRIVE_INIT=script/drive-desktop-stub.js node script/drive.mjs go focus wait 2000 nav today screenshot /tmp/x.png` (made-up log, web build). Behaviour: `behaviour/focus/activity-log.md`.

### Search
- **Reach:** palette (search and commands key); optional sidebar item Search; Mod+J when AI is off. `search/<query>` opens a query.
- **Route:** `go search`
- **Proof:** `search.test.tsx`, `search_filters.test.ts`, `palette.test.tsx`; `node script/drive.mjs go search screenshot /tmp/x.png`

### Collections
- **Reach:** once an extension with a listing is on, sidebar item Collections, More sheet on phones and palette (Collections); its address at any time. The fields of a collection made without an extension: its "⋯", "Edit fields" (`ext/own-…/fields`).
- **Route:** `go collections`; a collection made without an extension `go ext/own-<id>`, its record `go ext/own-<id>/<record>`, a new one `go ext/own-<id>/new`
- **Behaviour:** [collections](behaviour/extensions/collections.md).
- **Proof:** `collections.test.tsx`; `node script/drive.mjs go collections screenshot /tmp/x.png`

### Server stats
- **Reach:** operators only: the palette's Server stats command; Settings › About › Server stats.
- **Route:** `go server-stats`
- **Proof:** `palette.test.tsx`; `node script/drive.mjs go server-stats screenshot /tmp/x.png`

### Agents
- **Reach:** the Agents and Ready-made tabs of "Workflows and agents" (sidebar, palette).
- **Route:** `go 'workflows?tab=agents'` (the old `agents` opens it), `go 'workflows?tab=ready-made'`
- **Behaviour:** [workflows](behaviour/workflows.md#the-agents-tab), [notes agents](behaviour/ai/notes-agents.md).
- **Proof:** `workflows_and_agents.test.tsx`; contract cases `agents/workflow-levels`, `agents/runs-of-every-workflow`, `notifications/interruption-budget-quiets-the-rest`; `node script/drive.mjs go 'workflows?tab=agents' screenshot /tmp/x.png`

### Reviewer
- **Reach:** Today, the end of the Needs you list: "N held back" and Show; the Agents tab of "Workflows and agents".
- **Route:** `go today`
- **Behaviour:** [reviewer](behaviour/ai/reviewer.md).
- **Proof:** `needs_you.test.tsx`; contract case `reviewer/holds-repeated-and-stale-sets`; `node script/drive.mjs seed --agents-night`, then `go today click 'Needs you 5' click Show screenshot /tmp/x.png`

### Agent handoffs
- **Behaviour:** [agents working together](behaviour/ai/agents.md).

### Ask in place
- **Reach:** in a note, select text and type `@`, then pick an agent.
- **Behaviour:** [agents working together](behaviour/ai/agents.md#ask-in-place).
- **Proof:** `ask_in_place.test.ts`; contract case `agents/ask-in-place`.

### Agents from MCP and extensions
- **Reach:** MCP `agents_list` and `ask_agent`; the "Share what I'm working on" box on the OAuth consent page; `ui.marks(recordId)` in an extension view.
- **Behaviour:** [agents working together](behaviour/ai/agents.md#from-mcp-clients-and-extensions).
- **Proof:** `extensions.test.tsx`; contract cases `agents/asked-from-outside`, `mcp/oauth-sign-in`.

### Self-tuning
- **Reach:** Today, the Needs you tab: a card "<workflow>, dismissed N times in 14 days" with the instructions diff, from the Self-tuning agent (agents gallery, team).
- **Route:** `go today`
- **Behaviour:** [agents working together](behaviour/ai/agents.md#self-tuning).
- **Proof:** `instructions_diff.test.tsx`; contract case `agents/self-tuning`

### Offering Auto
- **Reach:** Today, the Needs you tab: "You accepted all of <workflow>'s changes N times in 2 weeks. Let it save without asking?" with "Turn on Auto"; the Waiting tab of the notifications popover, "Let <workflow> save without asking?" with the same buttons; "Auto since <day>" under Changes in the open workflow; "Back to Ask" on the notification of the workflow's first run on Auto.
- **Route:** `go today`, `go workflows`
- **Behaviour:** [standing agents](behaviour/agents/standing.md#offering-auto).
- **Proof:** `needs_you.test.tsx`, `notifications.test.tsx`; contract case `agents/auto-offer`

### People pages
- **Reach:** Today, the Needs you tab: a row "<person>, last talked about: <topic>, <day>" with Add and ✕, from the People pages agent (agents gallery, people). Add shows on the person's page under Last talked.
- **Route:** `go today`
- **Behaviour:** [people agents](behaviour/agents/people.md).
- **Proof:** `cargo test -p aquamarine-core --lib people::`; `cargo test -p aquamarine-server --lib people_pages`; contract cases `people-pages/proposes-once`, `people-pages/sealed-skipped`, `people-pages/logged-once`, `people-pages/waits-once`, `people-pages/corrected-once`; `needs_you.test.tsx` "shows each talk People pages found as its own row…"

### From your notes
- **Reach:** a person's Overview tab and the page of an organisation or place, under "About"; a project's dialog (double-click its tab in Lists), under the fold; Settings, Behaviour, under "About me". A row's "⋯" has "Open note" and "Not right".
- **Route:** `go ext/people/<id>`, `go tasks`, `go settings/behaviour`. `GET /api/v1/facts`, `PUT` and `DELETE /api/v1/facts/answers/{key}`. "Find facts in my notes" in `go settings/behaviour` has its number from `GET /api/v1/facts/estimate`.
- **Behaviour:** [facts](behaviour/ai/facts.md#the-list).
- **Proof:** contract cases `about/a-hidden-fact-stays-hidden`, `fact-look/sends-a-line-once`, `fact-tidy/only-proposes` and `fact-doubts/asked-once` (the card "Still true?" in Needs you).

### Corrections
- **Reach:** Settings, Behaviour, below "About me", once the member dismissed, undid or changed something the assistant proposed. Each row has "Remove".
- **Route:** `go settings/behaviour`. `GET /api/v1/corrections`, `DELETE /api/v1/corrections/{id}`.
- **Behaviour:** [corrections](behaviour/ai/corrections.md).
- **Proof:** contract cases `corrections/*`; `suggest_subject.test.ts`.

### Activity
- **Reach:** optional sidebar item Activity ("Show hidden"); palette "Go" row; the notifications popover's "All activity" link; the Activity widget's "Open Activity"; MCP `activity_list` and the resource `aquamarine://activity`. Receipts of every change by writer, with filter chips, a "While you were away" chip (with the Daily brief agent's line above the list, from `GET /api/v1/presence/away`), search, "Show more", Undo where it can work and a details sheet.
- **Route:** `go activity`
- **Behaviour:** [activity](behaviour/shell/activity.md).
- **Proof:** `activity.test.tsx`; contract cases `activity/writes-are-receipts-newest-first`, `activity/pages-by-cursor`, `activity/ai-changes-carry-their-actions`, `activity/filters-by-writer-and-record`, `activity/scoped-token-sees-what-it-reads`, `activity/mcp-writes-answer-their-receipt`, `deleted/*`; `node script/drive.mjs go activity screenshot /tmp/x.png`

### History
- **Reach:** "History" in a task's, note's, event's, project's, routine's or extension record's menu (right-click or hold); `ui.history(recordId)` in an extension view.
- **Route:** `go activity/<type>/<id>` with type task, page, event, project, routine or record.
- **Behaviour:** [activity](behaviour/shell/activity.md), "A record's History".
- **Proof:** `activity.test.tsx` ("shows one record's History from its route"); `extensions.test.tsx` ("shows a History button only for the extension's own records"); contract case `activity/filters-by-writer-and-record`.

## Other routes

### Note page
- **Reach:** a note row in Notes, a wikilink or reference, or New note; `page/new` starts an empty note.
- **Route:** `go page/<id>` (for example `go page/new`)
- **Proof:** `pages.test.tsx`, `note_history.test.tsx`, `publish.test.tsx`, `wikilink_rename.test.ts`; `node script/drive.mjs go page/new screenshot /tmp/x.png`
- **In the editor:** `@` then Tab (or a name) links a person, note or task, and `+` links a project (`reference_picker.tsx`; `editor.test.ts` "shows Tab to link after a record trigger …", `extensions.test.tsx` "lists people, notes and tasks after @ …"). Fenced code in a known language is coloured in edit mode, read mode and on published pages by core's `markdown/highlight.rs` (`cargo test -p aquamarine-core highlight`, `--test markdown fenced_code`; `editor.test.ts` "colours a code block …", `markdown.test.js` "colours fenced code …").
- **Smart paste:** paste text into a note in edit or source mode. A chip row under the caret offers "N tasks", "Event <day>" and "Link card" beside "Text"; Tab reaches it and Enter or a click acts. Code: `editor/paste.ts` (hook), `paste_detect.ts`, `paste_apply.ts`, `paste_offers.tsx` (loaded on the first paste), `suggest_policy.ts` `offerAfterPaste`. Behaviour: [page editor](behaviour/notes/page-editor.md) "Smart paste". Proof: `paste_detect.test.ts`, `paste_apply.test.ts`, `paste_offers.test.tsx`, `paste_editors.test.tsx`.

### Booking page
- **Reach:** the publish panel's "Publish as" › Booking page, on a note.
- **Route:** visitors open `/p/<slug>` (or `/<slug>` on a custom domain) and send to `<address>/book`.
- **Behaviour:** [booking pages](behaviour/external/booking-pages.md).
- **Proof:** contract cases `published/booking`, `published/booking-refusals`; `cargo test -p aquamarine-server --lib booking`.

### Gallery page
- **Reach:** the publish panel's "Publish as" › Gallery, on a note with embedded images.
- **Route:** visitors open `/p/<slug>` (or `/<slug>` on a custom domain); images load from `<address>/files/<name>`.
- **Behaviour:** [publishing](behaviour/notes/publishing.md), the "Publish as" Gallery row.
- **Proof:** contract case `published/gallery`.

### Public form
- **Reach:** the publish panel's "Publish as" › Form, on a note, with "Adds to" naming an extension's collection.
- **Route:** visitors open `/p/<slug>` (or `/<slug>` on a custom domain) and send to `<address>/form`.
- **Behaviour:** [public forms](behaviour/external/public-forms.md).
- **Proof:** contract cases `published/form`, `published/form-refusals`, `published/form-answers-read-by-ai`; `cargo test -p aquamarine-server --lib form::`.

### Handwriting
- **Reach:** Settings › AI › While writing › Handwriting, or Settings › Appearance › E-ink display › Handwriting (per device). Then a pen writes on a note in read mode and on a saved task's notes; the note toolbar's Pen button lets a mouse write. On the calendar, the header's Pen button lets a pen or mouse write on events and days, and a saved event's description takes ink as a task's notes do. An extension view registered with `ink: true` takes ink on its records (`data-ink-key`), from a pen or from a mouse with the view's Pen pressed.
- **Route:** `go page/<id>` in read mode; a task opened from Lists; `go calendar`; an extension view such as `go ext/people`, once its view opts in.
- **Behaviour:** [handwriting](behaviour/notes/handwriting.md).
- **Proof:** `cargo test -p aquamarine-core ink::`; contract cases `ink/groups`, `ink/invalid`, `ink/scopes`, `ink/changes`, `ink/follows-its-target`, `ink/sealed`, `ink/boxes`, `ink/box-fields`, `ink/box-scopes`, `ink/calendar-sealed`; `ink.test.ts`, `ink_boxes.test.ts`.

### File viewer, PDF highlights, video and sound, file history, image annotation
- **Reach:** a PDF, image, video or sound link or embed in a note (click in read mode, Ctrl+click in the editor), or a file card on a canvas. The viewer's header has New version, History, and Highlights (PDF) or Annotate (image).
- **Route:** none; a dialog over the note or canvas (`screens/file_view.tsx`, `screens/attachment_history.tsx`, `pdf/`, `canvas/annotate.ts`). Highlights are records of the Highlights extension (`community/highlights`), which no list of extensions shows. All of them are listed at `ext/saved/highlights` (`pdf/highlights_tab.tsx`).
- **Behaviour:** [files](behaviour/notes/files.md).
- **Proof:** contract cases `attachments/versions-keep-earlier-bytes`, `sealed/pdf-versions-and-highlights-stay-sealed`; `attachments.test.ts` "seals a new version of a sealed file …"; `pdf_highlights.test.ts`.

### Tag
- **Reach:** a tag chip on a task, note or card, or a tag in the sidebar or Settings Tags.
- **Route:** `go tag/<name>`, `go tag/<name>/view/<id>` for a saved view
- **Behaviour:** [tags](behaviour/settings/tags.md#the-tags-own-page)
- **Proof:** `task_screens.test.tsx`, `shell_routes.test.tsx`; `node script/drive.mjs go tag/home screenshot /tmp/x.png`

### Extension view
- **Reach:** the menu in the heading of Collections (People, Recipes, Subscriptions and others with a listing), whose "⋯" menu has "Show in sidebar"; a sidebar item for a view without one (Studio, Goals and others).
- **Route:** `go ext/<extension>` for the main view, `go ext/<extension>/<view>` for another (a path after either is optional)
- **Proof:** `extensions.test.tsx`, `ext_routes.test.ts`, `extensions/people.test.ts`, `extensions/subscriptions.test.ts`, `extensions/studio.test.ts`, `extensions/word_count.test.ts`; `node script/drive.mjs go ext/people screenshot /tmp/x.png`

### Study pack: Study, Flashcards, References
- **Reach:** sidebar item "Study", with the tabs Courses and Cards, and "References" in the menu of Collections once installed from Settings, Extensions; `^`/`course:`, `~`/`cite:` in a note; the "Coming up" and "Flashcards due" widgets; the "Review flashcards" command.
- **Route:** `go ext/study`, `go ext/flashcards` (Cards), `go ext/flashcards/review`, `go ext/citations/new`
- **Behaviour:** [study](behaviour/extensions/study.md), [flashcards](behaviour/extensions/flashcards.md), [references](behaviour/extensions/citations.md); options drawn in `docs/design/study-pack/`.
- **Proof:** `extensions/study.test.ts`, `extensions/flashcards.test.ts`, `extensions/citations.test.ts`; contract case `extensions/study-pack`.

### Trackers, Organisations and places, Goals, Meetings
- **Reach:** sidebar items "Trackers", "Goals" and "Time" and "Orgs and places" in the menu of Collections once installed from Settings, Extensions; `&`/`entity:` in a note; the "Trackers", "Goals" and "Time this week" widgets; the Today check-in for a tracker set to ask; the chip "Meeting notes" of a calendar event, the "Meeting notes" blueprint in "New note from template", and "Tasks from meeting notes" on the Ready-made tab.
- **Route:** `go ext/trackers`, `go ext/entities`, `go ext/goals`, `go ext/goals/time`; Meetings has none: `go calendar`, then an event (`meeting_notes.ts`, `screens/meeting_row.tsx`).
- **Behaviour:** [trackers](behaviour/extensions/trackers.md), [organisations and places](behaviour/extensions/entities.md), [goals and time](behaviour/extensions/goals.md), [meetings](behaviour/extensions/meetings.md); the report behind Time: [time report](behaviour/focus/time-report.md); options drawn in `docs/design/trackers-goals/`.
- **Proof:** `extensions/trackers.test.ts`, `extensions/entities.test.ts`, `extensions/goals.test.ts`; contract cases `reports/time-by-project-and-tag`, `reports/time-refused`, `reports/time-mcp-tool`, `meetings/tasks-from-action-items`, `meetings/tasks-from-the-event`, `meetings/tasks-sealed-refused`; the unit tests in `aquamarine-core` `meetings`.

### Demo
- **Reach:** `/demo` on the server, signed in or not; the whole app on sample data kept in the browser. Its bar's questions replay scripted AI answers.
- **Route:** `demo` (a driver step, then `go <route>` opens routes inside it; needs no seed or drive-server)
- **Proof:** `demo.test.ts`; contract cases "site/demo" and "workspace/onboarding-starter-sets"; `node script/drive.mjs demo click "Plan my hackathon week" wait 3000 screenshot /tmp/x.png`

### Loops
- **Reach:** not a screen: short videos of the app (MP4, WebM and a PNG poster) for the site and releases, from the step files in `script/demos/`. The Loops workflow records them for every release (release.yml dispatches it at the tag) or by hand. `docs/behaviour/showcase/loops.md`.
- **Route:** `loop <file>` (a driver command; seeds by the file's `@seed` line, needs drive-server)
- **Proof:** no kept test; `node script/drive.mjs loop script/demos/m4-line-to-task.loop --out /tmp/loops`, then watch `/tmp/loops/m4-line-to-task.mp4`. `m3-plan-week.loop` also writes `plan-hackathon-week.json`, which should have the seven changes of `src/demo/fixtures/plan-hackathon-week.json`.

## Across screens

### Page tabs
- **Reach:** Today, Lists, a collection, a tag's page, Workflows and agents, the launcher's Search and Write, and `aquamarine.ui.tabs` in an extension (Studio, a person's page); Settings > Appearance > Tabs picks Text or Tiles (`data-tab-look` on the page). One component: `clients/app/src/ui/tabs.tsx`, with `ui/tab_row.js` and `styles/app/tabs.css` shared with extension frames. Kit: `extensions/components.md#uitabs`.
- **Proof:** `tabs.test.tsx`, `extension_frame.test.ts` "ui.tabs in a frame"

### Keyboard drag
- **Reach:** M on any focused draggable item (rows, tabs, widgets, sidebar items, calendar events); listed under `?` Keyboard shortcuts. Behaviour: `behaviour/foundations/drag-and-drop.md#with-the-keyboard`.
- **Route:** any screen with drop targets, such as `go tasks` or `go calendar`
- **Proof:** `dnd_keys.test.ts`; `node script/drive.mjs go tasks` then focus a row, press M, ArrowDown and screenshot

### Reduced motion
- **Reach:** the system's reduced-motion setting, or Settings > Appearance > E-ink display > Motion on this device; both set `data-motion="off"` on the page (`src/theme.ts`).
- **Proof:** `eink.test.ts` "motion"

### Android share and widget
- **Reach:** Android share sheet > Aquamarine (text and links); the home-screen widgets "Today", "Next event", "Week", "Needs you", "Add to today's note", "Ask Aquamarine" and "Note and AI". Behaviour: `behaviour/shell/android-share-and-widget.md`.
- **Proof:** `android_widget.test.ts`, `android_needs.test.ts`, `widget_entries.test.tsx`; Android compile only; not run on a device here

## Settings

### General
- **Route:** `go settings/general`
- **Contains:** start page, task view, time zone, time and date formats, week start, double-click behaviour, start on login, quick search key, quick capture key, use of the browser's service for voice (web app, once agreed), the speech model's size and Remove (desktop app on Linux, once downloaded); subpage Keyboard shortcuts.
- **Proof:** `settings.test.tsx`, `launcher.test.tsx`, `shortcuts.test.tsx`; `node script/drive.mjs go settings/general screenshot /tmp/x.png`

### Appearance
- **Route:** `go settings/appearance`
- **Contains:** font, density, text size, panels, tabs, widget placement, theme presets; subpages Colours and shape, Saved themes, Custom CSS.
- **Proof:** `settings.test.tsx`, `theme.test.ts`; `node script/drive.mjs go settings/appearance screenshot /tmp/x.png`

### Workday
- **Route:** `go settings/workday`
- **Contains:** work hours and days, focus length, default task length, the hours in which AI schedules nothing (each member's own), focus time a week (Week defender's, each member's own), the activity log (desktop app only), notifications (event reminders, quiet hours, daily digest), email.
- **Proof:** `settings.test.tsx`, `reminder_alerts.test.ts`, contract `notifications/*`; `node script/drive.mjs go settings/workday screenshot /tmp/x.png`

### Behaviour
- **Route:** `go settings/behaviour`
- **Contains:** AI and notification behaviour options, including "Sending out": what a run may send out after reading outside text or encrypted notes; in an encrypted workspace, a switch for each AI host allowed to get entries or answers.
- **Proof:** `settings.test.tsx`, `consent_rows.test.tsx`, `notifications.test.tsx`; contract `ai/workflows-send-after-outside-text`, `ai/workflows-web-fetch`; `cargo test -p aquamarine-core labels untrusted`; `node script/drive.mjs go settings/behaviour screenshot /tmp/x.png`

### Asking the AI
- **Reach:** Ctrl/Cmd+J, the palette's "Ask AI" and the composer's "Ask AI" button. On a wide window Ctrl+J opens a card beside the record under the pointer or with focus, the pill at the bottom right takes other questions, and its crosshair drags onto any record (restored by the owner on 2026-12-19). On a narrow window or a phone the composer asks and the answer card shows above it. "Open in AI" on an answer, or "AI chat" in the widget tray, shows the whole conversation as a widget.
- **Route:** `go calendar`, point at an event and press Ctrl+J; at 390 px wide, `go today` and press Ctrl+J.
- **Proof:** `ai_anchored.test.tsx` (wide), `ai_answer.test.tsx` and `ai.test.tsx` (narrow), `ai_chat_widget.test.tsx` (the widget). Behaviour: [asking the AI](behaviour/ai/ai-bar.md).

### Earlier conversations in an answer
- **Reach:** ask the AI "what did we decide about the stall?"; the list under the answer links to each conversation it used, which opens in AI history. The `conversations_search` tool, only in a question or message sent from the app.
- **Route:** `go today`, then ask the AI. A press goes to `settings/history?run=<id>`.
- **Behaviour:** [asking the AI](behaviour/ai/ai-bar.md#earlier-conversations).
- **Proof:** contract cases `ai/another-members-conversation-is-never-found`, `services/earlier-conversation`, `ai/encrypting-removes-quotes-of-what-it-removes`.

### Change sets (AI answers)
- **Reach:** a run with two or more changes shows them as one set in its answer; over 10, "Review" opens the list in a sheet.
- **Route:** `go today`, then ask the AI for several changes.
- **Proof:** `ai_in_place.test.tsx` ("accepts only a set's ticked changes…", "heads a set of more than 10 changes…"); contract `ai/change-set-note-and-task`, `ai/action-batch`.

### Records an extension already has
- **Reach:** ask the AI to add a person, subscription, recipe or other extension record that is already there; it offers a change to that record, or none.
- **Route:** `go today`, then ask the AI to add a subscription that Subscriptions has.
- **Behaviour:** [proposed actions](behaviour/ai/proposed-actions.md#starting).
- **Proof:** `cargo test -p aquamarine-server --lib existing_records`; contract cases `existing/told-instead`, `existing/accepted-once`.

### Models and tools
- **Route:** `go settings/models-and-tools`
- **Contains:** subpages Models (with "Local model" in a model's form), Decision model, Web search, MCP servers, Search answers.
- **Proof:** `settings_sections.test.tsx`, `ai.test.tsx`, `live.test.ts` (a local model's run on the device); `node script/drive.mjs go settings/models-and-tools screenshot /tmp/x.png`

### Workflows
- **Route:** `go workflows` (its own screen; the old `settings/workflows` opens it). Also from the sidebar's optional links, the palette and "Automate…" in a task's or note's menu (`go workflows?automate=task:<id>`), and the composer's Workflow reading (`workflows?draft=<json>`).
- **Contains:** the tabs Workflows, Agents, Runs and Ready-made. The Workflows tab lists the member's workflows with what each runs with, its level (Suggest, Ask, Auto) and a switch that turns it on or off, and opens one in a pane beside the list, with "Try on last week" and "Try on this record" above its runs (`POST /workflows/:id/try`). The Runs tab lists the runs of every workflow (`GET /workflows/runs`). "History" and "Export" in a workflow's menu open the workflow's earlier settings with Restore (`GET /workflows/:id/versions`) and save it as a file; "Import" in the header's More menu adds workflows from a file, paused (`docs/behaviour/workflow-history.md`). A run may go on in a session of up to 8 runs that share a plan note in `System/Sessions` (no screen of its own). Up to 8 steps per workflow (`steps`, `{{step N}}`), relative starts (minutes, hours or days before or after an event or due date, with a "Before each event" shortcut), presence starts ("You come or go": back, away, quiet hours, focus start or end), the "Calendar is free" clock condition, `notify_me`, one retry after provider errors, tokens per run, a monthly token limit and a "Runs a day" limit with today's use under Settings > Models and tools > "Workflow usage", and "Pause all" in the header that stops everything but the member from starting a workflow; a paused workflow shows in Needs you with "Resume". On a runner with coding turned on, a device run that reads and changes tasks can use `code_change` to open a draft pull request for a task in an allowlisted GitHub repository (`aquamarine-runner coding`, no screen; `docs/behaviour/ai/coding-on-runners.md`). An extension's device workflow is sent the records of its end-to-end encrypted collections and may propose updates to them (`device_context.records`, no screen). An extension's workflow declared `runs_on: "auto"` runs on the member's devices while a collection it reaches is end-to-end encrypted, and on the server otherwise, with the line "Runs on your devices while Posts are encrypted" in its pane. A device or runner walks a workflow's steps, or its one tool, itself, and the server checks each tool step's call against the saved step (`steps` in the claim and offer, `step` and `outputs` on a tool call).
- **Proof:** `settings_sections.test.tsx`, `workflow_keys.test.tsx`, `workflow_steps.test.tsx`, `device_workflows.test.ts`; `workflow_export.test.ts`; contract cases `ai/workflows-session-resumes`, `ai/workflows-try`, `ai/workflows-steps`, `ai/workflows-relative-starts`, `ai/workflows-presence-starts`, `ai/workflows-token-cap`, `ai/workflows-daily-runs-and-pause`, `ai/workflows-pause-after-failures`, `workflow_versions/save-pause-restore`, `workflow_versions/steps-restore`, `device_records/sealed-collection`, `workflows/runs-on-auto`, `workflows/runs-on-auto-notes`, `device/steps-run-on-device`, `device/single-tool-on-device`, `runner/runs-a-steps-workflow`, `meetings/suggests-nothing-twice` and the others of `meetings/`; `device_run_text.test.ts` with `cargo test -p aquamarine-core --all-features --lib device_run_text` (one fixture); `cargo test -p aquamarine-core --all-features --lib workflow_steps`; `cargo test -p aquamarine-runner coding`; `node script/drive.mjs go workflows screenshot /tmp/x.png`

### History
- **Route:** `go settings/history`
- **Contains:** past AI conversations, with show, hide, delete and undo.
- **Proof:** `ai_history.test.tsx`; `node script/drive.mjs go settings/history screenshot /tmp/x.png`

### Workspace
- **Route:** `go settings/workspace`
- **Contains:** the workspace name, members and roles, agents (add, edit, delete with undo), file storage, custom domains, the local workspace folder (desktop app only) and deleting the workspace.
- **Proof:** `workspace.test.js`, `settings_sections.test.tsx`, `settings.test.tsx` (agents); contract cases `agents/*`; `node script/drive.mjs go settings/workspace screenshot /tmp/x.png`

### Tags
- **Route:** `go settings/tags`
- **Contains:** tag list with rename, colour and delete.
- **Proof:** `settings_sections.test.tsx`; `node script/drive.mjs go settings/tags screenshot /tmp/x.png`

### Integrations
- **Route:** `go settings/integrations`
- **Contains:** connections and calendar feeds (managers only); subpage Webhooks.
- **Proof:** `calendar_feeds.test.tsx`, `domains.test.tsx`; `node script/drive.mjs go settings/integrations screenshot /tmp/x.png`

### Extensions
- **Route:** `go settings/extensions`
- **Contains:** installed extensions and extension sources; an enabled extension's Details dialog lists its blueprints with "Add", whose change set can include saved views (Subscriptions' "Renewal views"). The permission prompt lists each scope, such as "Add saved themes" for `write:settings:theme` (`theme.save`).
- **Extension API reach:** `web.read`; `files.put` up to 10 MB, or with `attach` a workspace file a note can show; `ui.imageInput` with `original`; `theme.save` ([API](extensions/api.md)). `settings/extensions/<id>?install=<id>` (from the gallery's Install) asks to install that extension.
- **Proof:** `extensions.test.tsx` (including "saves a theme from a command…", "keeps an attached image as a workspace file…"), `settings_sections.test.tsx`; contract case `extensions/files`; `cargo test -p aquamarine-server --lib auth`; `node script/drive.mjs go settings/extensions screenshot /tmp/x.png`

### Data
- **Route:** `go settings/data`
- **Contains:** export, and import from Obsidian or Markdown, Notion, Logseq, Google Keep and Things as one change set, and sample tasks and notes.
- **Proof:** `importers.test.ts`, `markdown_export.test.ts`, `settings_sections.test.tsx`; contract case `pages/batch-plain`; `node script/drive.mjs go settings/data screenshot /tmp/x.png`

### Sign-in and devices
- **Route:** `go settings/sign-in-and-devices`
- **Contains:** sign out, passkeys, devices, agent instructions, runners, delete account; subpage MCP clients.
- **Proof:** `devices_screen.test.tsx`, `agent_instructions.test.tsx`, `settings_sections.test.tsx`; contract cases `agent-instructions/*`; `node script/drive.mjs go settings/sign-in-and-devices screenshot /tmp/x.png`

### Encryption
- **Route:** `go settings/encryption`
- **Contains:** account key and per-collection encryption.
- **Proof:** `account_keys.test.ts`, `collection_crypto.test.ts`, `ai_sealed_notes.test.tsx`; `node script/drive.mjs go settings/encryption screenshot /tmp/x.png`

### About
- **Route:** `go settings/about`
- **Contains:** version and app information; "What's new" opens the server's `/changelog` at this client's version; under "Developer", subpage Diagnostics.
- **Proof:** `diagnostics.test.ts`, `settings_sections.test.tsx`, `about_whats_new.test.tsx`; `node script/drive.mjs go settings/about screenshot /tmp/x.png`

## Public pages

### Extension gallery
- **Reach:** `/extensions` on the server (no account needed); "Extension gallery" on `/docs`; `/extensions.md` and the Extensions section of `/llms.txt`. Install goes through `/app/start?install=<id>`.
- **Behaviour:** [extension gallery](behaviour/extensions/gallery.md).
- **Proof:** `cargo test -p aquamarine-server --lib community::`; contract cases `site/extension-gallery` and `site/start-install`; `extensions.test.tsx` ("a gallery link's ?install="); with `script/drive-server` running, open `http://localhost:<port>/extensions`.

### Extension quickstart
- **Reach:** `/docs/extension-quickstart` (`docs/extensions/quickstart.md`); the code is `community/examples/reading-list/`.
- **Proof:** `cargo test -p aquamarine-server --lib docs::tests::the_quickstart_shows_the_example_extension_whole`; contract case `site/docs`.

## Parsers

### Title parsing and readings
- **Reach:** typing a title in the task editor or the event editor, the composer's reading chips (all read on the device), quick capture, and `POST /parse`, which answers the ranked `readings` (task, event, routine, workflow, filter, move) too.
- **Behaviour:** [title parsing](behaviour/tasks/title-parsing.md), section Readings; [composer](behaviour/shell/composer.md).
- **Proof:** `cargo test -p aquamarine-core --lib dates::`; `cargo test -p aquamarine-server --lib captures`; `intent_readings.test.ts` (the same case table on the WebAssembly build), `task_editor.test.tsx`, `today.test.tsx` "today tray readings"; contract case `tasks/parse`.

### Composer readings and the saved line
- **Reach:** the write box of Today's tray, wherever it shows (Today, Ctrl+N or Alt+N docked, the launcher's Write tab, phones, the Android share sheet and widget). Chips Task, Event, Journal and Ask AI; Tab and Shift+Tab pick; Enter makes the task or event and shows it in a line above the box with Undo.
- **Behaviour:** [composer](behaviour/shell/composer.md).
- **Proof:** `today.test.tsx` "today tray readings"; `undo.test.ts` (merged done notices).

### Workflows asked for in the capture box
- **Reach:** a message in Today's tray, wherever it shows, that asks for a workflow by name ("run my weekly review"), with the AI on. The line under the message says "Started <workflow>" with "Open run", or "<workflow> not started" with "Run".
- **Behaviour:** [quick capture](behaviour/shell/quick-capture.md), "Asking for a workflow".
- **Proof:** contract cases `capture_requests/`; `capture.test.ts` "capture chat messages that ask for a workflow"; `today.test.tsx` "shows under a message why the workflow…"; `needs_you.test.tsx` "sends an answer to the capture box's question…".

### Extension readings
- **Reach:** the composer, when the text starts with a keyword an extension declares in its manifest `readings` and registers with `aquamarine.readings.register`. The chip is named by the manifest; it is picked only when the extension's preview answers within 50 ms; Enter runs it. Recipes adds `recipe <address>`.
- **Behaviour:** [composer](behaviour/shell/composer.md); [extension API](extensions/api.md).
- **Proof:** `extensions.test.tsx` ("hands Today's text to a reading only after its keyword, waits 50 ms for the preview, and runs it as a command", "refuses a manifest reading the app cannot offer").

### Web page reading and clipping
- **Reach:** `POST /api/v1/web/read` with `as` article, metadata, jsonld, json or save (`Api.webRead` in `clients/app/src/api.ts`); the `web_fetch` with `as` of a workflow, or of a conversation in which the member sent a link; the extension API's `web.read`, which Recipes' "Import from a web page" uses with `jsonld`; the browser extension's "Save page" and "Send to Aquamarine" (`POST /web/clip`), which keep an item in Saved with its note and a line in today's note.
- **Behaviour:** [web page reading](behaviour/external/web-read.md); [capture from the browser](behaviour/browser-extension/capture-from-the-browser.md), "Save page".
- **Proof:** `cargo test -p aquamarine-server --lib web_read a_read_of_a_clip`; contract cases `web/read`, `web/read-refused`, `web/clip`, `web/clip-to-saved`, `ai/workflows-read-clip-is-outside-text`; `extension_popup.test.js` "saves the page of the active tab…"; `extensions.test.tsx` "fills the new recipe form from a web page…" and "…sending a web address out".

### Research agents and watched pages
- **Reach:** "Watch page" or "Stop watching" on a web clip's ⋯ menu, its row menu in the sidebar and the Notes list, and its record menu; Needs you's "Can't read <site>" line; a draft answer's Keep and Discard in the editor; the agent packs in `community/agents/research/`.
- **Behaviour:** [research agents](behaviour/agents/research.md).
- **Proof:** contract cases `research/watches`, `research/draft-answer-and-discard`, `research/reading-digest`, `research/kickoff-once`; `page_tree.test.tsx` "offers Watch page in a listed web clip's row menu…"; `pages.test.tsx` "offers Stop watching while…"; `actions.test.tsx` "watching a web clip"; `needs_you.test.tsx` "shows a quiet line for each watched page…"; `editor.test.ts` "a draft answer".

### Study agents
- **Reach:** the agent packs in `community/agents/study/`, added from the Ready-made tab: Lecture flashcards, Exam practice and Study sessions. Their changes wait in Needs you: cards in a lecture note's Flashcards section, a "Practice quiz: <exam>" task, and times for Study's session tasks.
- **Behaviour:** [study agents](behaviour/agents/study.md).
- **Proof:** `cargo test -p aquamarine-server --lib study_agents`; contract cases `audience-agents/study-lecture-cards`, `audience-agents/study-exam-practice`, `audience-agents/study-sessions`.

### Studio agents
- **Reach:** the agent packs in `community/agents/studio/`, added from the Ready-made tab: Image palettes and Moodboard offers. Their changes wait in Needs you: a palette tag on a library image or a new palette of its colours, and a file card for the image on a moodboard's canvas.
- **Behaviour:** [studio agents](behaviour/agents/studio.md).
- **Proof:** `cargo test -p aquamarine-server --lib studio_agents`; contract cases `audience-agents/studio-image-palettes`, `audience-agents/studio-moodboard-offers`.

### Dev agents
- **Reach:** the agent packs in `community/agents/dev/`, added from the Ready-made tab: Dev log, Pull requests and What I shipped, and three templates under "Dev" in "New note from template" for a member who has one of them. Their changes wait in Needs you: a Journal line in the daily note for a finished task with a pull request, a ticked task when its pull request merges, a "Fix CI on <branch>" task when checks fail, and the week's finished work in the weekly note. Pull requests runs only on a runner with coding on.
- **Behaviour:** [dev agents](behaviour/agents/dev.md); [code changes on a runner](behaviour/ai/coding-on-runners.md).
- **Proof:** `cargo test -p aquamarine-server --lib dev_agents`; `cargo test -p aquamarine-runner`; contract cases `audience-agents/dev-log`, `audience-agents/pull-requests`, `audience-agents/what-i-shipped`.

### Task agents
- **Reach:** the agent packs in `community/agents/tasks/` (Stuck detector, Close-out, Commitment catcher, Waiting-on, Best hours, Week defender); their changes in Needs you; the Best hours band on Today's timeline; Settings › Workday › "Focus time a week".
- **Behaviour:** [task agents](behaviour/agents/tasks.md).
- **Proof:** contract cases `task-agents/*`; `cargo test -p aquamarine-server --lib task_agents`; `today_preview.test.tsx` (the band); `node script/drive.mjs go today screenshot /tmp/x.png`

## Server commands

### Server check
- **Reach:** `aquamarine-server check` on the server, or `docker compose exec aquamarine aquamarine-server check`; step 6 of `/docs/self-hosting`.
- **Behaviour:** [server check](behaviour/external/server-check.md).
- **Proof:** `cargo test -p aquamarine-server --lib check::`; the CI contract job's "Self-hosting doc commands" step runs the doc's commands and the check.

### aq command line
- **Reach:** `aq` in a terminal (`crates/aquamarine-cli`): `login`, `add`, `today`, `log`, `focus`, `note append`, `search`, `undo`, `wait`, each with `--json`.
- **Behaviour:** [aq command line](behaviour/cli.md).
- **Proof:** `cargo test -p aquamarine-cli`; `cargo test -p aquamarine-cli --test server` against the contract server (CI contract job); `cargo test -p aquamarine-core --test note_write journal`.

## Public site pages

### Changelog
- **Reach:** `/changelog` on the server; site footer Changelog; "What's new" on `/download`; Settings › About › What's new. Feed at `/changelog.rss`.
- **Contains:** every published release, newest first, with `docs/changelog/<version>.md` above the git-cliff commit list. Behaviour: `docs/behaviour/external/changelog.md`.
- **Proof:** `cargo test -p aquamarine-server --lib changelog download`; contract cases `site/changelog-rss`.
