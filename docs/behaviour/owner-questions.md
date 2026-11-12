# Owner questions

Product decisions the feature documents cannot settle from the code. Grouped by area, most important first. Defects with an obvious fix are in [bug triage](bug-triage.md), not here.

## Sync and data safety

1. Switching workspace, deleting a workspace and signing out (including the gates' unconfirmed "Sign out" buttons) drop queued writes: keep and send them, or warn with the count first? ([bug 1](bug-triage.md#1-switching-workspace-discards-queued-writes))
   **Answered 2026-11-11:** warn with the count of unsent writes first, then drop them if the user goes ahead.
2. Should a conflict copy be announced with a status note? Today it appears silently.
   **Answered 2026-11-11:** yes.
3. Should the browser extension queue captures made offline? Today they are dropped.

## Notes

1. Should renaming a note rewrite `[[Old title]]` links, add the old title as an alias, or leave links pointing at a missing page? ([bug 6](bug-triage.md#6-renaming-does-not-update-links-to-the-old-title))
2. Should deleting or renaming a file in the workspace folder delete or rename the note?
3. Should renaming a task, person or record rewrite the saved reference labels in notes?
4. Should archived pages be erasable ("Delete forever"), and should the Archived list have a search?
5. Should favorites get a list (for example in the sidebar), or stay a star on the Pages screen only?
6. Should pages inside a folder be orderable by hand, instead of always in title order?
7. Should a newly made daily note open in edit mode, and should daily notes be per member rather than shared?
8. Should import accept JSON and attachments, and preview before it overwrites existing notes?
9. Should MCP clients be able to archive notes, as the app's AI can?

## Settings and roles

1. Should preferences (theme, layout, click settings) be per member instead of shared by the whole workspace?
2. Should plain members manage webhooks, connections, API tokens, the Ask key and workspace preferences, and should the owner be able to give the admin role?
3. How should a passkey be added: in the client, or on a web settings page that does not exist yet?
4. Should tag rename and delete rewrite note bodies and task titles?
5. Build or remove the settings that do nothing: "Break length", "Show the inbox count on Today until it is empty", and the routine "Halfway cue" and "Sound"?
6. Rebuild routine reminders (the editor no longer sets "finish by"), or remove the setting and its job?
7. Should the daily email send tomorrow's plan, as its label says, or should the label describe today's summary?
8. Should members be able to opt out of the workspace's daily and weekly report emails?
9. Should Settings, Devices offer a scope picker for new tokens, or should the API and MCP docs stop advising narrow scopes?
10. Should the never-created notification kinds (`task_due`, `daily_report`, `weekly_report`) be built or removed?

## Tasks and calendar

1. Should Autoplan respect "Work days", the Tasks filter and due dates?
2. Should a late completion of a repeating task count the next date from the completion day?
3. Should events be movable and resizable by drag on the calendar, like tasks?
4. Which task views should support reordering by drag? (The rewrite plan's drag spike assumes task reordering.)
5. Should deleting a parsed word from a title clear the field it filled?
6. Should subtasks show a done/total count on the parent, and be copied (reset to open) to the next occurrence?
7. Should Delete on a calendar event ask first or offer Undo?
8. Should Stream show open tasks with no day, and should Kanban's Done column show its cards by default?

## Shell and navigation

1. Should closing the last tab open the start page instead of Today?
2. Should the earlier palette chords Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F stay alongside Alt+K (Cmd+K on macOS)?
3. Should opening `routines/<id>` (Start button, Today pill, widget, notification link) always start or resume a run with no prompt?
4. Should sidebar order and hidden items sync across devices? Today they are kept on each device.

## Start and sign-in

1. Should email sign-in be offered alongside GitHub when both are available?
2. Should a person who already has a profile be told when they are added to a workspace?
3. Should the server address accept `http://` (for local servers), given the message asks for https?

## Focus and routines

1. Should auto-extend keep extending a focus session when the Focus screen is closed?

## AI

1. Should accepted AI actions be undoable from AI history, not only in the live AI bar?
2. Should AI models and MCP servers follow the user across workspaces?
3. Should Ask refuse to answer when no page matches, instead of answering from the most recent pages?

## Extensions and encryption

1. Is it intended that Undo after a `ui.crud` delete makes a record with a new id, breaking references to the old one?
2. Should the recovery code be viewable again or regenerable after its window closes?
3. Should enabled extensions sync between a person's devices?
