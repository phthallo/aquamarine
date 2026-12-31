# Aquamarine behaviour spec

This folder describes, feature by feature and from the user's point of view, what Aquamarine shows, what the user can do, and what happens when they do it, including when they stop halfway or something else interrupts them. It is the acceptance checklist for the Rust server and the Tauri/Solid client: a feature is done when it behaves as its document says, or when the document records a deliberate change.

The documents are drafted from the code and tests at the commit named in [goal.md](goal.md) and are then checked against the running product ([verification](verification/README.md)). Suspected defects are collected in [bug-triage.md](bug-triage.md), and product decisions the code cannot settle in [owner-questions.md](owner-questions.md).

Start with [goal.md](goal.md), then [glossary.md](glossary.md), then the [pilot](notes/rename-a-page.md) and the three [foundations](#foundations).

## Scope

**Product.** Aquamarine as it is today:

- the client in `clients/app` (SolidJS), in two builds: the desktop app (Tauri 2) and the web app served by the server at `/:account/app`;
- the Rust server in `crates/aquamarine-server`, including its public pages (site, docs, published pages, sign-in screens) and email;
- the extensions in `clients/app/src/extensions` (built in) and `community/` (word count, people, recipes);
- the browser extension in `clients/extension`.

**Surface.** A signed-in member of one workspace, on the desktop app with default preferences, is the default case. The web app, the browser extension, other roles, encrypted workspaces and changed preferences are variants, described where they change an outcome.

**Out of scope.**

- The server's internal jobs and admin tooling, except where the user sees their effect (email, sync with providers, re-keying).
- The REST API, MCP server and webhooks as protocols. Their contract tests stay with the server ([test purge](../rewrite/test-purge.md), groups 1 to 12); the [external](#external) documents describe them only as far as a person setting them up meets them.
- Visual design (spacing, colours, motion) beyond what changes meaning. The component kit owns that ([kit spec](../rewrite/kit-spec.md)).

## Decisions that shape every document

### The unit of interaction

The unit is **an action**: one thing the user sets out to do, from the input that begins it to the moment its result is settled. Every action has five phases, and every feature document names them in its own terms:

| Phase | A pointer gesture | An edit (form, field, page) | A command (menu item, shortcut, palette entry) |
|---|---|---|---|
| Starting | press | open the field or editor | invoke |
| Ending at once | release without moving past the drag threshold | leave without changing anything | the command finishes immediately |
| Becoming extended | the pointer moves past the drag threshold | the first change (the field becomes dirty) | the command waits for the user or the server |
| While extended | dragging | editing while dirty | waiting |
| Finishing | drop | commit | the answer arrives |

For any action that writes data, finishing has its own steps, owned by [records and sync](foundations/records-and-sync.md): the write is applied on this device, queued, sent, and then accepted, refused, or answered with a conflict.

### The variant axis

What can change the outcome of the same action, checked in every document:

1. Modifier keys and pointer button (Shift, Ctrl or Cmd, Alt; middle click; right click).
2. Single or double click, and the "Double-click opens in a new tab" preference.
3. Platform: desktop app, web app, browser extension; and a narrow window.
4. Workspace encryption: plain, or end-to-end encrypted; and whether this device holds the key.
5. Role and token scope: owner or member; the scopes of the token in use.
6. Record state: archived, locked, published, a template, a daily note, a record still queued on this device.
7. Other preferences the feature reads.

### The interrupt rows

Every Cancel and interrupt table has these rows, in this order. A row that cannot happen still appears, with "Cannot happen." and the reason.

1. **Escape** (or the feature's own Cancel button).
2. **Click outside** (or focus moves to another control).
3. **Navigate away** (another screen, tab, or palette entry; the sidebar).
4. **Switch workspace.**
5. **Window hidden or closed** (the page is hidden, the app quits, the tab closes).
6. **Server unreachable** (offline, or the request fails to connect).
7. **Signed out** (sign-out, or the server answers 401).
8. **Key unavailable** (an encrypted record this device cannot open).
9. **Changed elsewhere** (the same record arrives changed from the change feed or the workspace folder).
10. **Deleted elsewhere** (the record is archived or removed by another device, member, or API client).
11. **Input changes** (the pointer is cancelled, a key is pressed during a drag, touch replaces mouse).

### The cross-cutting concerns

Every "Interactions with other systems" section has one bold-led paragraph for each concern, in this order. "No interaction." still gets its line.

1. **Permissions** (role, token scope).
2. **Encryption.**
3. **Offline and sync.**
4. **Other devices and members.**
5. **History and undo.**
6. **Containers** (workspace, section and folder, project).
7. **Archived and locked state.**
8. **Workspace folder.**
9. **Publishing.**
10. **Extensions.**
11. **AI and MCP.**
12. **Notifications and webhooks.**
13. **Preferences.**

## The skeleton

Every feature document has these eight sections in this order. Foundations may drop a section that does not apply, but still cover interrupts wherever an interaction exists.

```markdown
# <Feature, sentence case>

## Summary
One paragraph, then where it lives, how it is reached, what shows it is active, whether it works in restricted states.

## The simple case
The common path in prose, no variants. Where the user lands afterwards.

## The interaction, event by event
A Mermaid stateDiagram-v2; transitions labelled with the trigger and (commit) or (discard).
### Starting
### Ending at once
### Becoming extended
### While extended
### Finishing

## Modifiers
| Variant | Set at the start | Changed while extended |

## Cancel and interrupt
| Event | Before extended | While extended |
The eleven rows above, then the state the user is left in.

## Interactions with other systems
The thirteen concerns above, one bold-led paragraph each.

## Edge cases

## Open questions and verification
Unconfirmed reads, suspected bugs (each also in bug-triage.md), the kept tests that cover this behaviour.
Verified against Aquamarine commit `<sha>`.
```

## Where things live in the source

| What | Where |
|---|---|
| Client state, writes, outbox, change feed | `clients/app/src/store.ts`, `clients/app/src/api.ts`, `clients/app/src/sealing.ts` |
| Screens and their interaction state | `clients/app/src/screens/` |
| Input rules: clicks, drags, keys, notes | `clients/app/src/click_open.ts`, `dnd.ts`, `keys.ts`, `notify.ts`, `ui/menu-defer.ts` |
| Layout of tabs and panes | `clients/app/src/layout.ts`, `screens/workspace.tsx`, `screens/widgets.tsx` |
| Editor and Markdown | `clients/app/src/editor/`, `screens/rich_editor.tsx`, `screens/source_editor.tsx`, `screens/pages.tsx` |
| Workspace folder | `clients/app/src/vault.ts` |
| Preferences and their defaults | `clients/app/src/preference_fields.js`, `crates/aquamarine-server/src/preferences.rs` |
| Shortcuts | `clients/app/src/shortcuts.ts` |
| Server rules | `crates/aquamarine-server/src/routes/`, `crates/aquamarine-contract/tests/cases/` |
| Encryption | [privacy model](../privacy-model.md), `clients/app/src/collection_crypto.ts`, `clients/app/src-tauri/src/keys/` |
| Extension API | [api](../extensions/api.md), [components](../extensions/components.md), [guide](../extensions/guide.md) |
| Behaviour tests | `clients/app/test/`, `crates/aquamarine-contract/tests/cases/`; kept tests listed in the [test purge](../rewrite/test-purge.md) |
| Feature inventory | [STATUS.md](../../STATUS.md) |

## Structure

Documents are grouped by how the user meets them. Each line is one planned document.

### Foundations

- [foundations/actions-and-input.md](foundations/actions-and-input.md): clicks, double clicks, drags, keys, menus, confirmations and status notes; owns every input threshold and timing.
- [foundations/drag-and-drop.md](foundations/drag-and-drop.md): press, hold and drag with a mouse, a finger or a pen; the hold menu, edge scrolling, spring-loaded folders and tabs, haptics.
- [foundations/records-and-sync.md](foundations/records-and-sync.md): what a record is, how a write travels from this device to the server, the change feed, refusals, conflict copies, offline and sign-out.
- [foundations/navigation.md](foundations/navigation.md): the start-up gates, screens and routes, tabs and panes as places, what "navigate away" means.

### Start

- start/choose-a-server.md: entering a server address and how the client checks it.
- start/sign-in.md: email code and GitHub (web and device) in the client; email code, GitHub and passkey on the web sign-in screens. The client has no passkey sign-in.
- start/profile-and-onboarding.md: the profile step for a new identity and the onboarding steps.
- start/workspaces.md: creating, choosing, switching, joining by invitation and deleting a workspace.
- start/choose-a-workspace-folder.md: the desktop step that picks a folder for each workspace.
- start/sign-out.md: signing out and what is kept or forgotten on this device.
- start/demo.md: `/demo`, the app on sample data in the browser with scripted AI answers; the sample sets onboarding and the driver share.

### Showcase

- showcase/loops.md: the recorded loops (`script/demos/*.loop`), the driver steps that record them, writing demo fixtures from AI runs, and the Loops workflow.

### Shell

- shell/sidebar.md: navigation entries, the page tree in the sidebar, the workspace switcher, collapse.
- shell/command-palette.md: opening it, matching, server results, running an entry.
- shell/quick-capture.md: capture (Ctrl+N on the desktop, Alt+N on the web), which docks Today's tray under the current page and writes to the daily note's journal.
- shell/composer.md: the tray's write box, its reading chips (task, event, journal, Ask AI, workflow) and the sheet a new task or event opens in.
- shell/sync-status.md: the sync label, offline and back-online notes, manual refresh.
- shell/presence.md: a member's state (active, idle, away, asleep, in focus, in a meeting), how use of a device is reported, the "Away after" setting.
- shell/notifications.md: the notifications popover, read and read all, and its "Changes" tab.
- shell/activity.md: Activity, receipts of every change, a record's History, filters, search, Undo, the Activity widget and the MCP tool `activity_list`.
- shell/tabs.md: opening, switching, closing, reordering and restoring tabs.
- shell/panes-and-widgets.md: splitting, resizing and docking panes; the widget tray and each built-in widget.
- shell/narrow-window.md: the layout below 768 px wide and the drawer.

### Tasks

- tasks/task-views.md: the nine views (list, kanban, grid, planner, skyline, stream, workload, matrix, calendar).
- tasks/task-filters.md: filters, text search and saved view settings.
- tasks/task-editor.md: the task sheet and its fields.
- tasks/title-parsing.md: dates, lengths, tags and projects read from a typed title.
- tasks/complete-pause-and-reopen.md: completing, pausing, resuming, reopening and deleting a task.
- tasks/drag-tasks.md: moving tasks by drag between views, days, projects, panes and onto the calendar. Reordering by drag has no UI.
- tasks/subtasks.md: subtasks and their place in lists.
- tasks/recurrence.md: repeating tasks.
- tasks/inbox.md: the status `inbox`, the Unscheduled count and the Unscheduled filter of Lists.
- tasks/projects.md: creating, ordering, archiving and restoring projects in the project row of Lists.
- tasks/autoplan.md: planning the day's tasks into the calendar, and "Replan".
- tasks/multi-select.md: selecting several tasks or notes and acting on them at once.

### Calendar

- calendar/calendar-views.md: day and week views, navigation, the connected calendars shown.
- calendar/calendar-events.md: creating, editing and deleting events. An event made in Aquamarine can be dragged to another time or day, and resized by dragging its bottom edge.
- calendar/feeds.md: subscribing to read-only calendars by ICS or webcal link.

### Records

- records/convert.md: converting or copying a task, event or note as one of the other kinds, what carries over, repeating events and Undo.
- records/merge.md: merging two records of one person, organisation, place or project, the card "Same person?" in Needs you, Undo and "not the same".

### Today

- today/today-dashboard.md: the Today cards and arranging them, and the Timeline and Needs you tabs.
- today/needs-you.md: Today's Needs you tab, what counts as waiting, each card, its keys, and where the count shows.
- today/working-now.md: the widget that lists running AI runs and waiting workflow sessions, with "Stop", and the last runs that ended.
- today/week-report.md: the report view and the report email's content.

### Routines and focus

- routines/routines.md: creating and editing routines and their steps.
- routines/routine-runs.md: running a routine: advance, defer, abandon, cues.
- focus/focus-sessions.md: starting, pausing and finishing a focus session.
- focus/activity-log.md: the desktop app's opt-in log of the active window, kept on the computer, shown on Today and after a focus session.

### Notes

- notes/page-tree.md: the tree of sections, folders and notes; opening, expanding, the context menu.
- notes/rename-a-page.md: renaming a note, folder or section in the tree. **Pilot.**
- notes/create-a-page.md: new note, folder and section; blank pages.
- notes/move-a-page.md: moving by drag and by "Move to"; the nesting rules.
- notes/delete-and-restore-a-page.md: delete (archive), the Archived list, restore.
- notes/page-actions.md: icon, favorite, duplicate, open in new tab.
- notes/note-history.md: earlier versions of a note, comparing and restoring.- notes/page-editor.md: read, edit and source modes; autosave; save states; leaving a page.
- notes/page-properties.md: frontmatter fields shown above the editor.
- notes/links-and-backlinks.md: wikilinks, aliases, backlinks, missing pages.
- notes/references-and-mentions.md: references to tasks, people and extension records inside a note.
- notes/daily-note.md: opening today's note and the "Daily notes" folder.
- notes/templates.md: templates and their placeholders.
- notes/conflict-copies.md: what the user sees when the same note was edited in two places.
- notes/publishing.md: publishing, settings, unpublishing, the "Changes not published" state.
- notes/custom-domains.md: adding and checking a publishing domain.
- notes/import-and-export.md: importing an Obsidian vault or zip; exporting the workspace.
- notes/live-lists.md: lists of tasks, notes or records in a note that follow the workspace.
- notes/sums.md: the calculator in note lines, the answer after "=", and totals per section.
- notes/handwriting.md: writing with a pen on a note in read mode and on a task's notes; how the ink follows the words.
- notes/files.md: opening a PDF or an image from a note or a canvas; PDF highlights; new versions of a file and its history; annotating an image on a canvas.

### Search and AI

- search/search.md: searching pages, tasks and records.
- search/ask.md: asking a question about the workspace's notes.
- ai/ai-bar.md: asking the AI (Ctrl+J), cards beside what they are about on wide windows, the answer card above the composer on narrow ones, a conversation.
- ai/proposed-actions.md: actions the AI proposes, applying and undoing them.
- ai/change-marks.md: marks beside notes' blocks that the member's agents, workflows and MCP clients changed, the popover with "Undo", the "Changes" button and sheet, the Notes tree dot, and edit etiquette for writes to records in use.
- ai/notes-agents.md: the link gardener, contradiction check, distiller, template spotting, merge finder, and homes and tags, which run rule passes over notes with no model and propose links, line updates, gathered daily-note lines, templates, merges of notes, tasks and tags, and folders for notes with no home.
- ai/drafts.md: notes the assistant makes on request, saved at once as drafts with "Keep" and "Discard".
- ai/about.md: the `about` tool and `GET /about`: what is connected to one record, for the assistant, workflows, MCP clients and the app's lists.
- ai/channels.md: a channel for each project and General, messages by members and agents, mentions, waiting, the Channels screen, and agents claiming tasks.
- ai/agent-access.md: an outside agent asks for more access, and the member answers for one project, for an hour or always.
- ai/context-now.md: the `context_now` tool (presence, the screen on show, Now and next, focus, what changed since the member was last around, the Needs-you count) and the "Share context" switch for MCP tokens.
- ai/models-and-servers.md: choosing a provider and model, adding MCP servers for the AI.
- today/asks-by-itself.md: the cards before a date, after a quiet time and in a new month or year, the one limit on what asks by itself, and its switches.
- ai/questions-about-you.md: the one question a day at most that the AI asks about the member, and where the answer is saved.
- ai/memory-tidy-ups.md: the changes the AI suggests to the "Memory" note: repeated lines, and lines that a newer note contradicts.
- ai/contradicting-notes.md: the change the AI suggests to a line of any other note that a newer note contradicts.
- ai/corrections.md: what the member refused of the assistant's proposals, checked before the next one on every surface, and the rules made of it.
- ai/facts.md: what lines in notes say about the member, a person or a project, found by rules, given by `about` always as unsure, and listed as "From your notes".
- ai/ai-history.md: past conversations and their records.
- ai/note-suggestions.md: records the AI proposes from note paragraphs, with blanks for what the text does not say.
- ai/coding-on-runners.md: a runner making the code change a task asks for in an allowlisted GitHub repository, as a pull request.
- workflows.md: jobs a member sets up to start at a time, every few hours or when a record changes, with instructions for the AI or one tool; their runs, waiting changes, failures and encrypted notes.
- workflow-history.md: a workflow's earlier settings with Restore, and workflows exported to and imported from files.

### Settings

- settings/preferences.md: the Appearance, Preferences, Workday, Notifications and Ask groups, field by field.
- settings/theme.md: the theme editor and custom CSS.
- settings/members.md: inviting, roles, removing members.
- settings/tags.md: renaming and deleting tags.
- settings/passkeys-and-devices.md: passkeys, signed-in devices.
- settings/webhooks.md: adding, disabling, enabling and removing webhooks. There is no test delivery.
- settings/connections.md: connecting Slack, Todoist and Google Calendar.
- settings/search-answers.md: which of the member's own models answers on the Search page.
- settings/export.md: exporting one note, a selection of notes or tasks, a task list, the calendar's days or an extension's records as files, made on this device.

### Encryption

- encryption/account-key.md: creating, rotating and recovering the account key.
- encryption/approve-a-device.md: pairing and approving a new device.
- encryption/encrypt-a-collection.md: turning on encryption for pages or an extension collection.
- encryption/locked-records.md: what every screen shows for a record this device cannot open.

### Extensions

- extensions/manage-extensions.md: installing, enabling, updating and removing extensions.
- extensions/extension-views-and-widgets.md: an extension's tabs and widgets and how they run.
- extensions/extension-records.md: records an extension stores, their scopes, the generic record editor.
- extensions/reference-picker.md: picking an extension record to reference from a note.
- extensions/community-extensions.md: word count, people and recipes.
- extensions/collections.md: the Collections screen: a tab for each collection, recent records, one search with filters.

### Workspace folder

- workspace-folder/workspace-folder.md: the Markdown mirror on disk, edits made there, adoption of an existing folder.

### Browser extension

- browser-extension/capture-from-the-browser.md: the popup, Alt+Shift+A, what is captured.
- browser-extension/extension-sign-in-and-options.md: connecting it to a server and its options page.
- browser-extension/browser-tasks.md: a task the AI does in the member's own browser: starting, watching, stopping, results.

### External

- external/api-tokens.md: creating scoped tokens and what a client can do with each scope.
- external/mcp-server.md: connecting an MCP client and what it may do.
- external/integrations.md: Slack, Todoist and Google Calendar as the user meets them after connecting.
- external/published-pages-for-visitors.md: what a visitor sees at a published page, password pages, missing pages.
- external/public-site-and-docs.md: the home page and `/docs`.
- external/changelog.md: `/changelog`, its RSS feed, and About's "What's new".
- external/email.md: sign-in links, invitations, daily and weekly report emails.
- cli.md: the `aq` command line: signing in, adding tasks, the daily journal, focus, search and undo from a terminal.

## Kept tests and the documents that own them

Each kept test in the [test purge](../rewrite/test-purge.md) is linked from the document that owns its behaviour. The groups map as follows; a group spread over several documents is split by test when that document is drafted.

| Group | Owning documents |
|---|---|
| 1 Authentication and sessions | start/sign-in, start/sign-out, start/profile-and-onboarding |
| 2 Token scopes and tenant isolation | external/api-tokens, start/workspaces, settings/members |
| 3 End-to-end encryption | encryption/* |
| 4 Tasks, projects, routines, focus, calendar, today | tasks/*, calendar/*, today/*, routines/*, focus/*, settings/preferences |
| 5 Pages, workspace folder, publishing | notes/*, workspace-folder/workspace-folder |
| 6 Settings | settings/*, foundations/records-and-sync (change feed) |
| 7 AI | ai/*, search/ask |
| 8 MCP | external/mcp-server |
| 9 Extensions | extensions/* |
| 10 Provider integrations | external/integrations, settings/webhooks |
| 11 API reference | external/api-tokens |
| 12 Public site | external/public-site-and-docs |
| 13 Sign-in, onboarding, probe | start/* |
| 14 Sync, offline outbox, conflicts | foundations/records-and-sync, notes/conflict-copies |
| 15 Device keys, encrypted collections | encryption/* |
| 16 Extensions host and sandbox | extensions/* |
| 17 Editor and Markdown round trip | notes/page-editor, notes/page-properties, notes/links-and-backlinks |
| 18 Workspace layout, tabs, tiles | shell/tabs, shell/panes-and-widgets, shell/narrow-window |
| 19 Task, calendar, today, routine, focus screens | tasks/*, calendar/*, today/*, routines/*, focus/* |
| 20 Workspace folder mirror | workspace-folder/workspace-folder |
| 21 Settings, theme, palette, AI panel, notifications | settings/*, shell/command-palette, shell/notifications, shell/activity, ai/ai-bar |

## Coverage

`not started`, `drafted` (written from code and tests), `verified` (a person has run its P1 and P2 rows).

| Document | State |
|---|---|
| foundations/actions-and-input | drafted |
| foundations/drag-and-drop | drafted |
| foundations/records-and-sync | drafted |
| foundations/navigation | drafted |
| start/choose-a-server | drafted |
| start/sign-in | drafted |
| start/profile-and-onboarding | drafted |
| start/workspaces | drafted |
| start/choose-a-workspace-folder | drafted |
| start/sign-out | drafted |
| shell/sidebar | drafted |
| shell/command-palette | drafted |
| shell/quick-capture | drafted |
| shell/composer | drafted |
| shell/sync-status | drafted |
| shell/presence | drafted |
| shell/notifications | drafted |
| shell/activity | drafted |
| shell/tabs | drafted |
| shell/panes-and-widgets | drafted |
| shell/narrow-window | drafted |
| tasks/task-views | drafted |
| tasks/task-filters | drafted |
| tasks/task-editor | drafted |
| tasks/title-parsing | drafted |
| tasks/complete-pause-and-reopen | drafted |
| tasks/drag-tasks | drafted |
| tasks/subtasks | drafted |
| tasks/recurrence | drafted |
| tasks/inbox | drafted |
| tasks/projects | drafted |
| tasks/autoplan | drafted |
| tasks/multi-select | drafted |
| calendar/calendar-views | drafted |
| calendar/calendar-events | drafted |
| calendar/feeds | drafted |
| today/today-dashboard | drafted |
| today/needs-you | drafted |
| today/working-now | drafted |
| today/week-report | drafted |
| routines/routines | drafted |
| routines/routine-runs | drafted |
| focus/focus-sessions | drafted |
| focus/activity-log | drafted |
| notes/page-tree | drafted |
| notes/rename-a-page | drafted |
| notes/create-a-page | drafted |
| notes/move-a-page | drafted |
| notes/delete-and-restore-a-page | drafted |
| notes/page-actions | drafted |
| notes/note-history | drafted |
| notes/files | drafted |
| notes/page-editor | drafted |
| notes/page-properties | drafted |
| notes/links-and-backlinks | drafted |
| notes/references-and-mentions | drafted |
| notes/daily-note | drafted |
| notes/templates | drafted |
| notes/conflict-copies | drafted |
| notes/publishing | drafted |
| notes/custom-domains | drafted |
| notes/import-and-export | drafted |
| search/search | drafted |
| search/ask | drafted |
| ai/ai-bar | drafted |
| ai/proposed-actions | drafted |
| ai/change-marks | drafted |
| ai/reviewer | drafted |
| ai/notes-agents | drafted |
| ai/drafts | drafted |
| ai/about | drafted |
| ai/context-now | drafted |
| ai/models-and-servers | drafted |
| today/asks-by-itself | drafted |
| ai/questions-about-you | drafted |
| ai/memory-tidy-ups | drafted |
| ai/corrections | drafted |
| ai/contradicting-notes | drafted |
| ai/facts | drafted |
| ai/ai-history | drafted |
| ai/coding-on-runners | drafted |
| workflows | drafted |
| workflow-history | drafted |
| settings/preferences | drafted |
| settings/theme | drafted |
| settings/members | drafted |
| settings/tags | drafted |
| settings/passkeys-and-devices | drafted |
| settings/webhooks | drafted |
| settings/connections | drafted |
| settings/search-answers | drafted |
| settings/export | drafted |
| encryption/account-key | drafted |
| encryption/approve-a-device | drafted |
| encryption/encrypt-a-collection | drafted |
| encryption/locked-records | drafted |
| records/merge | drafted |
| extensions/manage-extensions | drafted |
| extensions/extension-views-and-widgets | drafted |
| extensions/extension-records | drafted |
| extensions/reference-picker | drafted |
| extensions/community-extensions | drafted |
| extensions/collections | drafted |
| workspace-folder/workspace-folder | drafted |
| browser-extension/capture-from-the-browser | drafted |
| browser-extension/extension-sign-in-and-options | drafted |
| browser-extension/browser-tasks | drafted |
| external/api-tokens | drafted |
| external/mcp-server | drafted |
| external/integrations | drafted |
| external/published-pages-for-visitors | drafted |
| external/public-site-and-docs | drafted |
| external/changelog | drafted |
| external/email | drafted |
| cli | drafted |
