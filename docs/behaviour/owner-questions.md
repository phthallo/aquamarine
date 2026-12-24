# Owner questions

Product decisions the feature documents cannot settle from the code. Grouped by area, most important first. Defects with an obvious fix are in [bug triage](bug-triage.md), not here.

All questions were answered on 2026-11-11. Sync 1 and 2 are the owner's own answers; the rest are the coordinator's recommendations, which the owner accepted as a group. They decide how the Rust + Slint rewrite behaves. The current app is not changed by them.

## Sync and data safety

1. Switching workspace, deleting a workspace and signing out (including the gates' unconfirmed "Sign out" buttons) drop queued writes: keep and send them, or warn with the count first? ([bug 1](bug-triage.md#1-switching-workspace-discards-queued-writes))
   **Answered:** warn with the count of unsent writes first, then drop them if the user goes ahead.
2. Should a conflict copy be announced with a status note? Today it appears silently.
   **Answered:** yes.
3. Should the browser extension queue captures made offline? Today they are dropped.
   **Answered:** yes.

## Notes

1. Should renaming a note rewrite `[[Old title]]` links, add the old title as an alias, or leave links pointing at a missing page? ([bug 6](bug-triage.md#6-renaming-does-not-update-links-to-the-old-title))
   **Answered:** rewrite the links in other notes, as Obsidian does.
2. Should deleting or renaming a file in the workspace folder delete or rename the note?
   **Answered:** a rename renames the note. A delete archives the note; it is never erased.
3. Should renaming a task, person or record rewrite the saved reference labels in notes?
   **Answered:** no. References show the current name when displayed, except that a link to a task or event shows the words saved in it.
4. Should archived pages be erasable ("Delete forever"), and should the Archived list have a search?
   **Answered:** yes to both.
5. Should favorites get a list (for example in the sidebar), or stay a star on the Notes screen only?
   **Answered:** a favorites list in the sidebar.
6. Should pages inside a folder be orderable by hand, instead of always in title order?
   **Answered:** later, not part of the rewrite. Title order stays.
7. Should a newly made daily note open in edit mode, and should daily notes be per member rather than shared?
   **Answered:** it opens in edit mode. Daily notes stay shared.
8. Should import accept JSON and attachments, and preview before it overwrites existing notes?
   **Answered:** preview before overwriting, yes. JSON and attachments later.
9. Should MCP clients be able to archive notes, as the app's AI can?
   **Answered:** yes.

## Settings and roles

1. Should preferences (theme, layout, click settings) be per member instead of shared by the whole workspace?
   **Answered:** theme, layout and click settings become per member. Workday settings stay per workspace.
2. Should plain members manage webhooks, connections, API tokens, the Ask key and workspace preferences, and should the owner be able to give the admin role?
   **Answered:** owner and admins only, and the owner can give the admin role.
3. How should a passkey be added: in the client, or on a web settings page that does not exist yet?
   **Answered:** in the client.
4. Should tag rename and delete rewrite note bodies and task titles?
   **Answered:** yes.
5. Build or remove the settings that do nothing: "Break length", "Show the inbox count on Today until it is empty", and the routine "Halfway cue" and "Sound"?
   **Answered:** remove all four.
6. Rebuild routine reminders (the editor no longer sets "finish by"), or remove the setting and its job?
   **Answered:** remove the setting and the job.
7. Should the daily email send tomorrow's plan, as its label says, or should the label describe today's summary?
   **Answered:** change the label to describe today's summary.
8. Should members be able to opt out of the workspace's daily and weekly report emails?
   **Answered:** yes.
9. Should Settings, Devices offer a scope picker for new tokens, or should the API and MCP docs stop advising narrow scopes?
   **Answered:** add a scope picker.
10. Should the never-created notification kinds (`task_due`, `daily_report`, `weekly_report`) be built or removed?
    **Answered:** remove them.

## Tasks and calendar

1. Should Autoplan respect "Work days", the Tasks filter and due dates?
   **Answered:** yes.
2. Should a late completion of a repeating task count the next date from the completion day?
   **Answered:** only for repeats set to count from completion. Fixed schedules stay on schedule.
3. Should events be movable and resizable by drag on the calendar, like tasks?
   **Answered:** yes.
4. Which task views should support reordering by drag? (The rewrite plan's drag spike assumes task reordering.)
   **Answered:** list and project views, and Kanban columns.
5. Should deleting a parsed word from a title clear the field it filled?
   **Answered:** yes, while the editor is open.
6. Should subtasks show a done/total count on the parent, and be copied (reset to open) to the next occurrence?
   **Answered:** yes to both.
7. Should Delete on a calendar event ask first or offer Undo?
   **Answered:** offer Undo.
8. Should Stream show open tasks with no day, and should Kanban's Done column show its cards by default?
   **Answered:** Stream shows open tasks with no day. Kanban's Done column starts collapsed.

## Shell and navigation

1. Should closing the last tab open the start page instead of Today?
   **Answered:** no, it opens Today as now.
2. Should the earlier palette chords Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F stay alongside Alt+K (Cmd+K on macOS)?
   **Answered:** remove them. Alt+K (Cmd+K on macOS) stays.
3. Should opening `routines/<id>` (Start button, Today pill, widget, notification link) always start or resume a run with no prompt?
   **Answered:** only the Start button starts a run. Other links open the routine without starting it.
4. Should sidebar order and hidden items sync across devices? Today they are kept on each device.
   **Answered:** yes.

## Start and sign-in

1. Should email sign-in be offered alongside GitHub when both are available?
   **Answered:** yes.
2. Should a person who already has a profile be told when they are added to a workspace?
   **Answered:** yes.
3. Should the server address accept `http://` (for local servers), given the message asks for https?
   **Answered:** only for localhost and private network addresses.

## Focus and routines

1. Should auto-extend keep extending a focus session when the Focus screen is closed?
   **Answered:** yes.

## AI

1. Should accepted AI actions be undoable from AI history, not only in the live AI bar?
   **Answered:** yes.
2. Should AI models and MCP servers follow the user across workspaces?
   **Answered:** yes.
3. Should Ask refuse to answer when no page matches, instead of answering from the most recent pages?
   **Answered:** yes, it says nothing matched.

## Extensions and encryption

1. Is it intended that Undo after a `ui.crud` delete makes a record with a new id, breaking references to the old one?
   **Answered:** no, it is a bug. Undo restores the same id.
2. Should the recovery code be viewable again or regenerable after its window closes?
   **Answered:** regenerable, which makes the old code stop working.
3. Should enabled extensions sync between a person's devices?
   **Answered:** yes.

### Follow-ups, 2026-12-04

- Extensions 2, decided 2026-12-04: a key rotation may make a new recovery code, and the old code then stops working. This adds to the answer above, which covers regenerating the code in Settings. A build agent is implementing it on branch `feat/new-recovery-code`; the docs describe main until it merges. That branch's author owns the text for it in `encryption/account-key.md` and `privacy-model.md`.
- Extensions 3, decided 2026-12-04: a device turns on an extension by itself when the extension's code is installed on that device and the synced list of enabled extensions says it is enabled. The device mints its own extension token for it. A build agent is implementing it on branch `feat/ext-auto-enable`; until that merges, a device enables an extension by hand.
