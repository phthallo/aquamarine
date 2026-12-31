# Glossary

One paragraph per term. Every document uses these words with these meanings. A word a document needs that is not here is added here first; a second word for the same thing is not allowed. Terms are grouped, then alphabetical within a group.

## Interaction

**Action.** One thing the user sets out to do, from the input that begins it to the moment its result is settled: renaming a page, dragging a task, running a palette entry. Every action has the five phases below. See [actions and input](foundations/actions-and-input.md).

**Starting, ending at once, becoming extended, while extended, finishing.** The five phases of an action. *Starting* is the input that begins it. *Ending at once* is the short path where the user stops before anything is changed (a click without a drag, leaving a field untouched). *Becoming extended* is the moment the action crosses from a click or a look into a change in progress (the pointer passes the drag threshold, the first keystroke makes a field dirty). *While extended* is everything between that and the end. *Finishing* is the end that settles the result: a drop, a commit, a confirmation, a server answer.

**Reading.** How the [composer](shell/composer.md) will treat the words in it: a task, an event, a journal entry or a question for the AI, shown as chips above the box, one of them picked. An extension can add a reading of its own: its manifest names a keyword and a chip, and its code registers a preview (the line above the chips, answered within 50 ms) and what Enter does. The chip shows only when the text starts with the keyword. See [composer](shell/composer.md) and the [extension API](../extensions/api.md).

**Commit.** To make the result of an action stick on this device, so it is then written to the server (see *queued*). In a field: Enter, or leaving the field when leaving commits.

**Discard.** To end an action so that nothing it changed stays. Opposite of commit.

**Drag threshold.** The distance the pointer has to move with the button held before a press becomes a drag: 5 px.

**Double-click window.** How long a single click on something that opens waits for a second click before it opens in the current tab: the "Double-click speed" preference, 225 ms by default, 150 to 800 ms.

**Interrupt.** Anything that happens in the middle of an action that the action did not ask for. Each feature document lists the same eleven interrupts in the same order ([README](README.md#the-interrupt-rows)). The individual rows use these words:

- **Escape**: the Escape key, or the action's own Cancel button.
- **Click outside**: a click on anything outside the control the action is in, or focus moving to another control by any means.
- **Navigate away**: the tab shows another screen, another tab becomes active, or a palette entry or sidebar entry is run.
- **Switch workspace**: the user picks another workspace in the switcher, in Settings, or in the palette.
- **Window hidden or closed**: the app window or browser tab is hidden, closed or reloaded.
- **Server unreachable**: a request cannot reach the server (no network, server down, timeout).
- **Signed out**: the user signs out, or the server answers that the session is no longer valid (401), which signs this device out.
- **Key unavailable**: the record is end-to-end encrypted and this device has no key to open it.
- **Changed elsewhere**: the same record arrives changed by another device, member, API client, AI action, or the workspace folder.
- **Deleted elsewhere**: the same record is archived or removed elsewhere.
- **Input changes**: the pointer is cancelled by the system, a key is pressed during a drag, or a different input device takes over.

**Note (status note).** The short message at the bottom of the window (along the top edge on a phone) that reports what just happened ("Saved", an error). It disappears by itself. Not to be confused with a *note* page, which is always written "note page" where the two could be confused.

**Confirmation.** A dialog that asks before something that cannot be undone, with the action's own button and Cancel. Escape, a click outside or Cancel all mean no.

**Context menu.** The menu a right click (or the context-menu key) opens on a row.

**Palette.** The command palette: a searchable list of commands, screens and records.

## Records and sync

**Record.** One stored thing the user owns: a task, project, page, routine, routine run, focus session, calendar event, notification, preference set, or extension record. See [records and sync](foundations/records-and-sync.md).

**Write.** One change to one record that has to reach the server: a create, an update, an archive, a reorder.

**Dirty.** A field or editor whose content differs from what was last committed. The page editor calls this state "Editing".

**Saved locally.** A committed write that has been applied to this device's copy of the record. The user sees the change at once.

**Queued.** A write that is saved locally and waiting in this device's outbox to be sent. Shown in the sync status as "N changes waiting".

**Outbox.** The ordered list of queued writes on this device. It is kept on this device (in IndexedDB) across restarts, sign-out and a workspace switch, for the same person and workspace. Writes are sent one at a time, oldest first.

**Sent.** A queued write the client is sending to the server right now.

**Accepted.** The server applied the write. The record on this device takes the server's version, unless a later write to the same record is still queued.

**Refused.** The server answered the write with an error other than "unreachable" or "signed out" (for example invalid, forbidden, not found). The write is dropped, the record on this device goes back to the server's version, and an error note says why. A refused create of a note, task or capture is kept on this device as a draft instead ([records and sync](foundations/records-and-sync.md)).

**Conflict copy.** A new note page titled "<title> (conflict copy)" that holds the server's version of a note's body when this device's queued body edit would otherwise overwrite a body changed elsewhere since this device last saw it. This device's version stays on the original page.

**Change feed.** The server's list of records changed since this device last looked. The client reads it every 30 seconds and when the window becomes visible.

**Change mark.** A small mark in a note's right margin beside a block that the member's own agents, workflows or MCP clients changed, or that holds a suggestion from one. A hollow diamond is a suggestion and always shows. A filled dot is a change already made and shows only while the note's "Changes" button is pressed. A mark opens a popover with "Undo", or "Add" and "Dismiss". On a note too narrow for marks, a list takes its place. See [change marks](ai/change-marks.md).

**Edit etiquette.** The server's rule that a write saved at once by an unattended run waits while the member has the record open, edited it in the last 5 minutes, or another run holds it. A waiting write is saved later and then gets a change mark, or becomes a proposal if the record changed meanwhile or 24 hours passed. See [change marks](ai/change-marks.md) and [proposed actions](ai/proposed-actions.md#edit-etiquette).

**Level (workflow level).** How much one of the member's workflows may do without asking: Off (it starts only on "Run now"), Suggest (it runs but does not save, and its proposals show only as suggestion marks where they apply), Ask (it does not save, and proposals wait in Needs you) or Auto (it saves each change with Undo). The member sets it under "Changes", and turns a workflow off and on with its switch. An agent has no level of its own; each of its workflows has one. Undoing a change a workflow saved without asking moves that workflow to Ask; only the member moves it up. See [workflows](workflows.md#what-moves-a-level).

**Interruption budget.** How many times a day background work may interrupt the member with a system notification: the "Interruptions a day" preference, 0 to 20, 3 by default, counted from midnight to midnight in the member's time zone. Three kinds count: a workflow run's changes waiting in Needs you, a "Notify me", and a workflow paused after failures. Over budget, a notification is still listed but is marked quiet, and no device shows it as a system notification. See [workflows](workflows.md#the-interruption-budget).

**Weekly agent report.** A draft note "Week to <date>" in System/Agents/Weekly, written on Sunday from 18:00 in the workspace's time zone, with each agent's week in counts and tokens and the agents whose changes were kept under half. A notification "Agents this week" opens it. It needs no AI. See [workflows](workflows.md#the-weekly-agent-report).

**Handoff.** One agent giving a task to another of the same member's agents, with a written plan. Only a run of an agent's workflow can do it, with the tool `tasks_hand_off`. The task is reassigned, the plan goes into a shared note in System/Handoffs, and the receiving agent's assigned-tasks workflow starts at once. A chain has at most 2 handoffs. See [agents](ai/agents.md).

**Receipt.** One line of [Activity](shell/activity.md): the changes one writer made in one save of the change log, or one AI run's or MCP call's changes. It names the writer, the time and the records touched, and carries Undo where that can work. A write made through MCP answers the id of its receipt as `receipt_id`.

**Agent instructions.** The text of one note that a member chose and approved for the outside agents they connect ([passkeys and devices](settings/passkeys-and-devices.md#agent-instructions)).

**Reviewer.** A standing agent that looks at another agent's set of changes when its run ends. On Auto it holds back a set that is stale or already waiting, and shows a set inside an older one when both change the same records. It never accepts or dismisses a change, and each hold has an Undo in Activity. See [reviewer](ai/reviewer.md).

**Sync.** Sending the outbox, then reading the change feed. *Refresh* is a full fetch of every record instead of the change feed.

**Offline.** The client's state after a request could not reach the server, or after the system reports no network. Writes keep being saved locally and queued.

**Local id.** The temporary id of a record created on this device that the server has not accepted yet. Replaced by the server's id when the create is accepted.

## Places

**Workspace.** One account's data: its pages, tasks, projects, routines, preferences, members and extensions. A person can belong to several and works in one at a time. Called an account in the server's code.

**Member, owner.** A person in a workspace. The owner created it and is the only one who can delete it.

**Screen.** What one tab shows: Today, Calendar, Lists, Notes, Routines, Focus, Search, Settings, a page, a tag, an extension view.

**Tab.** One entry in the tab strip above the main view. Each tab shows one screen and keeps its own route.

**Pane.** A region of the window beside or below the main view that holds widgets. The main view and panes are split by draggable dividers.

**Needs you.** A part of Today, beside the timeline or in a narrow pane its second tab: one card for each thing that waits for the member to decide (proposed changes, questions, people to add, tasks found in the journal, entries to file). Its count shows on the tab, beside "Today" in the sidebar, in the tray's link and in the widget. See [needs you](today/needs-you.md).

**Working now.** A widget with the member's running AI runs and waiting workflow sessions, each with its latest step and a "Stop" button, and the last runs that ended. See [working now](today/working-now.md).

**Widget.** A small view placed in a pane or on the Today dashboard: table of contents, links, tags, calendar, task list, a note, a task, a routine, counts, recent pages, or an extension's widget.

**Sidebar.** The column at the left with the navigation entries, the workspace switcher and the page tree.

**Footer bar.** The bar along the bottom of the window, below the sidebar and the main view, that holds the sync status. It stays visible in a narrow window.

**Sync status.** The button at the left of the footer bar that shows where sync stands ("Synced 2 min ago, 3 changes waiting", "Offline, 3 changes waiting", "Syncing", "Sync failed"). See [sync status](shell/sync-status.md).

**Route.** The address of a screen inside the app, shown after `#/` in the web app's URL (for example `page/<id>`, `tasks/kanban`).

## Pages

**Page.** Any item in the page tree. There are four kinds: note, canvas, folder and section. A canvas is a note whose body is a JSON Canvas file of cards and connections; it holds no other pages.

**Note.** A page with a Markdown body that opens in the page editor.

**Folder.** A page that holds notes and other folders. It has no body the user edits. It cannot sit inside a note.

**Section.** A page that groups folders and notes at the top of the tree. It is never inside another page.

**Page tree.** The nested list of sections, folders and notes, shown in the sidebar and on the Notes screen.

**Title.** The name of a page, task, project or routine. A page title is at most 200 characters.

**Archived.** A record moved out of the active lists. For pages the user-facing word is "Delete" and the list is "Archived"; archived pages can be restored.

**Locked.** A record in an encrypted workspace that this device cannot decrypt because it has no key. Its title and body are not readable here.

**Published.** A note that is live at a public address. A published note that changed since it was last published shows "Changes not published".

**Wikilink.** A link written `[[Title]]` or `[[Title|text]]` in a note body, resolved by page title or alias.

**Backlink.** A note that links to the current one.

**Daily note.** The note for a date, titled with the ISO date. A new one is made in the "Daily notes" folder; an existing one is found by its title wherever it sits in the tree.

**Favorite.** A mark on a page, set with "Add to favorites". It shows as a star on the tree rows, and favorite notes are listed in a "Favorite notes" group above the note tree in the sidebar. Spelled "favorite", as the UI spells it.

**Draft note.** A new note the assistant made when asked to make something. It is saved at once with a `draft` flag, shows a "Draft" mark, and waits for "Keep" or "Discard". See [draft notes](ai/drafts.md).

**Template.** A note whose body is copied into new notes, with `{{date}}` and `{{title}}` filled in.

## Tasks and time

**Autoplan.** The command that places open tasks into free time on the calendar. See [autoplan](tasks/autoplan.md).

**Calendar event.** A record with a start and an end shown on the calendar, made in the app or read from a connected calendar. Distinct from a task placed on the calendar.

**Capture.** Text typed or sent quickly (Today's tray, docked on Ctrl+N or Alt+N, the browser extension, an integration) that the server turns into one or more tasks, reading dates, lengths, tags and projects from each line. See [quick capture](shell/quick-capture.md) and [title parsing](tasks/title-parsing.md).

**Focus session.** A timed period of work, usually on one task, that can be paused, extended and finished. See [focus sessions](focus/focus-sessions.md).

**Presence.** A member's state in a workspace: active, idle, away, asleep, in focus or in a meeting. The server works it out when asked from the member's last use of a device, their running focus session, the calendar, and work hours and quiet hours. See [presence](shell/presence.md).

**Unscheduled.** The status of a task that is not scheduled, stored as `inbox`. The Unscheduled count is the number of such tasks. See [unscheduled tasks](tasks/inbox.md).

**Project.** A named group of tasks with a colour, other names and an optional capture keyword. See [projects](tasks/projects.md).

**Recurring job.** Work the server does by itself at fixed times, such as the daily clean-up. The people who run the server are told when one stops ([notices for operators](shell/notifications.md#notices-for-operators)).

**Routine, routine run.** A routine is an ordered list of steps for a recurring part of the day; a run is one pass through its steps. See [routines](routines/routines.md) and [routine runs](routines/routine-runs.md).

**Workflow, workflow run.** A workflow is a job a member sets up for themselves on the "Workflows and agents" screen. It starts only when the member runs it, at a time on chosen days, every few hours, or when a record changes, and it either follows written instructions with the AI or runs one tool with no AI. A workflow run is one pass of it. Runs happen on the server with nobody watching. See [workflows](workflows.md).

**Task.** A record for one thing to do, with a title, status and optional dates, length, priority, project, tags, subtasks and recurrence.

## Extensions

**Extension.** A package that adds views, widgets, palette commands and records to a workspace. Built-in extensions ship with the client; community extensions are installed. See [manage extensions](extensions/manage-extensions.md).

**Extension record.** A record an extension stores in one of its collections. Not queued: extensions call the server directly. See [extension records](extensions/extension-records.md).

**Merge, hidden record, kept record.** A merge joins two records of one person, organisation, place or project: the hidden record leaves every list and stays whole, and the kept record gets what it lacked. See [merge](records/merge.md).

## Devices and security

**Encrypted workspace.** A workspace where page titles and bodies (and chosen extension collections) are end-to-end encrypted: the server stores only ciphertext. See the [privacy model](../privacy-model.md).

**Account key.** The key that lets this person's devices open an encrypted workspace's records. A device must be approved before it holds it.

**Key copy.** A copy of an encrypted collection's key that a member gives the server for one workflow, from the desktop app, so that the workflow's runs can read that collection while no device is on. It ends on a date the member chooses (7, 30 or 90 days) and on other events. While it exists, the server can read the whole collection. See [workflows](workflows.md#key-copies).

**Workspace folder.** The folder on disk where the desktop app keeps a Markdown copy of the workspace's notes and task lists, which the user may also edit with other tools. Desktop only. Never called a vault in these documents.

**Token scope.** What an API token may do (for example read pages, write tasks). Tokens for the API, MCP clients and the browser extension carry scopes.

## Platforms

**Desktop app.** The Tauri build of the client, for Linux, macOS and Windows.

**Web app.** The same client served by the server at `/:workspace/app` in a browser. It has no workspace folder and no device key store.

**Browser extension.** The separate extension in `clients/extension` that captures the current web page as a task or note.

**Narrow window.** A window less than 768 px wide, where the sidebar becomes a drawer and panes are shown one at a time.
