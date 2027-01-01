# Workflow history, export and import

## Summary

A workflow keeps its earlier settings. Each save that changes a workflow's settings keeps the settings it replaced as a version, and the member can see each version against the workflow as it is now, then restore it. A workflow can be exported as a file, and a file of workflows can be imported into any workspace. The file uses the shape of an extension manifest's `workflows` list (see "Set up by extensions" in [workflows](workflows.md)), so a workflow exported here can be pasted into an extension, and an extension's workflows can be imported here.

Both are on the "Workflows and agents" screen ([workflows](workflows.md)). "History" and "Export" are in a workflow's menu, in its row and in its pane. "Import" is in the "More" menu of the screen's header. A workflow an extension set up and a proposal from an outside client have no History or Export: the extension owns the first one's settings, and the second one has no saved settings yet.

## The simple case

The user opens "Workflows and agents" and presses "Weekly review". They change the instructions from "List what I finished." to "List what I finished this week, by project." and press "Save". On Monday the summaries come out too long. They open the workflow's menu and press "History". A dialog "History of Weekly review" lists one version, "Today 14:05", the time the save replaced it. The right side says "Differs from now in instructions" and shows the instructions with the current words struck through and the earlier words highlighted. They press "Restore this version". The dialog closes, the workflow has its earlier instructions, and a toast says "Restored an earlier version" with "Undo".

## The interaction, event by event

**Saving.** A save from the member's own session (the form, a restore) compares the workflow's settings before and after. Settings are everything the form sets except the level: name, instructions or tool and its settings, starts, conditions, "Save after reading", fetching web pages, tool servers, where it runs, send rules and its agent. The level, run counts, failures, last and next run, key copies and the clients with full access are not settings, so a level change keeps no version, and neither does a save that changes nothing. When the settings changed, the settings from before the save are kept. A workflow keeps its newest 50 versions. Edits that an outside client makes to its own proposal keep none.

**History.** "History" opens a dialog with the versions down the left, newest first, each named by the day and time a save replaced it. The newest is chosen. The right side says which settings differ from the workflow now, or "The same as now", and shows the settings as lines ("Name: …", "Instructions: …", "When: every Friday at 16:00"), with what Restore would remove struck through and what it would bring back highlighted. A workflow with no versions shows "No earlier versions yet". At 600 px or narrower the list of versions is above the diff, and the dialog scrolls.

**Restore.** "Restore this version" first reads the workflow again. If its settings are not the ones the dialog compares with, as after an edit on another device, nothing is saved, the comparison is drawn again with the newer settings, and a notice says "Not restored: this workflow changed on another device. Check the comparison, then restore again." If it was deleted, a notice says "This workflow was deleted." If the server can't be reached, a notice says so. Each time the dialog stays open and the button works again. Otherwise it saves the version's settings as an ordinary save would, so the server checks them in the same way (a tool server deleted since is refused, as in the form) and keeps the settings it replaces as a new version. It is disabled when the version is the same as now. The toast's "Undo" saves the settings from before the restore, which keeps a version too. Undo and Redo first read the workflow again. If its settings were edited since, on this device or another, they change nothing and say so, and the message for Undo adds "The settings from before the restore are in History." If it was deleted, they say "This workflow was deleted." A run or a level change is not an edit. Restoring doesn't change a key copy, full access or the workflow's level.

**Export.** "Export" saves `<name>.workflow.json`: a save dialog on the desktop and Android apps, a download in a browser. The file is `{ "kind": "aquamarine.workflows", "version": 1, "workflows": [ … ] }`. Each entry has an `id` made from the name (lowercase letters, digits and underscores, starting with a letter, `_2` added for a repeat), `purpose`, and the first time or change start as `trigger` with its fields, so it passes the manifest's checks. Beside those it has every setting with all its starts and conditions. Tool servers and the agent are left out: their ids belong to the workspace they came from. Conditions that name a project, folder or member keep those ids.

**Import.** "Import" opens a file picker for a `.json` file. The file may be an exported file, an extension's `manifest.json` or a bare list of entries. A file that is not JSON, has no workflows, or has an entry with no name or with neither instructions nor a tool is refused with that reason, and nothing is added. Otherwise a dialog asks "Add Weekly review?" (or "Add 3 workflows?" with their names), saying they are added paused and ask before saving changes. "Add" saves each one paused, so that it asks once it is resumed, and without fetching web pages, whatever the file says: a file from somewhere else is treated like an outside client's proposal, which the member reads and then resumes. An entry with `starts` uses them all; an extension entry's `trigger` becomes its one start. The toast "Added Weekly review" has "Undo", which deletes the workflows it added, except those edited since. An entry the server refuses (a condition naming a project this workspace doesn't have, a tool that isn't here) is named with the server's reason in a second message, and the others are still added.

## Design choices

**One dialog like the note history.** Three layouts were weighed: a "History" section inside the runs pane, a separate tab in the pane, and a dialog. The pane is at most 420 px wide and already holds Try and the runs, so a diff there wraps every line and pushes the runs down. A tab would add a second navigation level to a pane that has none. The note history dialog already shows versions on the left and a diff against now on the right, with "Restore this version" and Undo, so the workflow history uses the same dialog, styles and words. Members learn one pattern.

**Versions are whole settings, not columns.** The server keeps the workflow as its API answers it, minus run state, in one JSON value. A setting added later (such as steps) is kept and restored with no change to versions.

**Restore goes through the normal save.** A restore is a PATCH of the version's settings, so it gets the same checks as the form and leaves its own version behind. Undo is a restore of the settings from before, so no separate undo record is needed.

**Imports ask first.** A file can come from anyone. Adding its workflows paused, on "Ask" once resumed, and with no web fetching, means nothing runs or saves until the member has read it, as with proposals from outside clients.

## Data

- `workflow_versions` (migration `20261219100000_create_workflow_versions.sql`): `workflow_id` (deleted with the workflow), `account_id`, `settings` (JSON), `created_at` (when a save replaced these settings).
- `GET /api/v1/workflows/:id/versions`: `[{ id, replaced_at, settings }]`, newest first, for the member's own workflow; another member gets 404. Code: `crates/aquamarine-server/src/routes/workflow_versions.rs`, called from `update_once` in `routes/workflows.rs`.
- Client: `clients/app/src/screens/settings/workflow_history.tsx` (loaded when a workflow's pane opens or Import is pressed), `clients/app/src/workflow_export.ts`.
- A version holds the same settings the workflow row holds, which the server already stores as plain text. Key copies are never part of a version.

## Proof

- Contract case `workflow_versions/save-pause-restore`.
- `cargo test -p aquamarine-server --lib workflow_versions`.
- `clients/app/test/workflow_export.test.ts`, and `clients/app/test/workflow_history.test.tsx` for a restore after an edit on another device, and Undo and Redo of a restore.
