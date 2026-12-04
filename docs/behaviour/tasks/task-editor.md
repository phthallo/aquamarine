# Task editor

## Summary

The task editor is a dialog over the current screen that creates one task or edits an existing one. It has a title field at the top and, below it, the task's other fields: scheduled time, length, repeat, due date, priority, project, category, page, tags, location, linked records, notes and subtasks. For an existing task it also has buttons to finish, focus, pause, unschedule and delete the task. Saving closes it.

The title field also reads dates, lengths, tags and similar from what is typed and fills the other fields for the user ([title parsing](title-parsing.md)). This document covers the dialog itself: how it opens, what it saves and what happens when it is dismissed. The buttons' effects are in [complete, pause and reopen](complete-pause-and-reopen.md); the subtask list is in [subtasks](subtasks.md); the repeat field is in [recurrence](recurrence.md).

## The simple case

The user clicks a task. The dialog opens with the title focused. They change the due date to next Friday and press Enter. The dialog closes, the card moves to its new place at once, and the change is sent to the server in the background ([records and sync](../foundations/records-and-sync.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Open: click a task, "New task", an add control, or a palette entry
    Open --> Closed: Escape, click outside, or close (discard, nothing saved)
    Open --> Dirty: first change to any field
    Dirty --> Closed: Escape or click outside (discard, typed text lost)
    Dirty --> Saving: Enter in a single-line field, Ctrl+Enter or Cmd+Enter, or "Save"
    Open --> Saving: same
    Saving --> Dirty: title blank (title focused, nothing sent)
    Saving --> Closed: saved locally and queued
    Open --> Closed: "Done", "Reopen", "Pause", "Resume", "Unschedule" or "Delete"
    Open --> Closed: "Focus" (also opens Focus)
```

### Starting

The dialog opens when the user:

- clicks a task row or card, or presses Enter on a focused one;
- chooses "New task" from the Tasks header menu or the palette, or uses an add control in a task view ([task views](task-views.md#starting)); the control gives the new task its starting fields, for example a due date;
- opens a task from Focus, from a link to a task, or from a task widget.

Ctrl+N (Cmd+N) does not open this dialog. It opens the capture dialog ([quick capture](../shell/quick-capture.md), [inbox](inbox.md)).

The dialog shows the task's saved values. For a new task the fields are empty except those the starting control gave. The title field has the keyboard. If the task is not on this device when the dialog opens, it shows "This task was deleted." instead of fields.

### Ending at once

Escape, a click on the dimmed area outside the dialog, or the dialog's close button closes it with nothing saved and nothing sent. A new task is not created. There is no confirmation, even when the user has typed.

Pressing "Save" with a blank title, or only spaces, does nothing except put the cursor back in the title field. No message shows.

### Becoming extended

The first change to any field makes the dialog dirty. Typing in the title also starts the parse: 300 ms after the last keystroke the title is sent to the server, and fields the user has not touched are filled from the answer ([title parsing](title-parsing.md)). The title field then shows "Saved as “<title>”" under it if the saved title will differ from what was typed. While the title is empty it shows the hint "Try “call mum tomorrow 5pm @ home #family”".

### While extended

The fields, in order:

| Field | Control | Notes |
|---|---|---|
| Title | Text, placeholder "Add title" | Up to 300 characters. Required. |
| Scheduled | Date and time picker | The task's planned start. Clearing it unschedules the task. |
| Duration | Drop-down | "No duration", 15 min, 30 min, 45 min, 1 hr, 1 hr 30 min, 2 hr, 3 hr, 4 hr; a task's own length is added to the list when it is none of these. |
| Repeat | Drop-down | "Does not repeat", "Every day", "Every weekday", "Every week", "Every month". |
| Due | Date picker | The task's due date. |
| Priority | Drop-down | "No priority", "Low priority", "Medium priority", "High priority". |
| Project | Drop-down | "No project" and each active project ([projects](projects.md)). |
| Category | Text with suggestions | Placeholder "Add category". |
| Page | Page picker | Links a note page; the "New" choice makes a page with the task's title. |
| Tags | Text with suggestions | Placeholder "Add tags"; comma separated. |
| Location | Text with suggestions | Placeholder "Add location". |
| Linked | Record picker | Links to other records; "Linked from" lists records that link here. |
| Notes | Text area, placeholder "Add notes" | Grows with its text. |
| Subtasks | List and "Add a subtask" field | [Subtasks](subtasks.md). |

- A field changed by hand is remembered as set by hand. Later parsing never overwrites it.
- Deleting a fragment from the title (for example "tomorrow") puts the field it filled back to what it held before the parse, unless that field was set by hand.
- Enter in a single-line field saves the task, except in the subtask field, where it adds the subtask. Enter in "Notes" starts a new line. Ctrl+Enter or Cmd+Enter saves from anywhere, including "Notes".
- Choosing "New" in the page picker only remembers that a page is wanted. The page is made when the task is saved ([references and mentions](../notes/references-and-mentions.md)).
- Opening the linked page or a linked record from the dialog saves the task first, then opens it.
- The dialog does not follow changes made elsewhere. It keeps the values it opened with.

### Finishing

**Save** (Enter, Ctrl+Enter, Cmd+Enter or the "Save" button) first finishes any parse still due, then:

1. Links or creates the page chosen with "New".
2. For a new task, creates it with the starting fields and everything typed; for an existing task, updates it. Every field is sent, not only the changed ones.
3. Creates any subtasks typed for a new task.
4. Closes the dialog.

While this runs the footer reads "Saving". The task is changed on this device at once; the write is queued ([records and sync](../foundations/records-and-sync.md)). If the server refuses it later, the task goes back to the server's version and an error note shows.

The server fills in what the user did not: a task with a scheduled time is "planned", one without is in the inbox, and a done task stays done ([inbox](inbox.md)). The tag field is saved as a list of names.

The buttons for an existing task act at once and close the dialog; they do not save the other fields:

| Button | Shown when | Effect |
|---|---|---|
| "Done" or "Reopen" | Always ("Reopen" for a finished task) | [Complete, pause and reopen](complete-pause-and-reopen.md) |
| "Focus" | Task is not done and the server has it | Starts a focus session on the task and opens Focus ([focus sessions](../focus/focus-sessions.md)) |
| "Pause" or "Resume" | Task is not done | [Complete, pause and reopen](complete-pause-and-reopen.md) |
| "Unschedule" | Task has a scheduled time | Clears the scheduled time and returns the task to the inbox; the due date stays |
| "Delete" | Always | Asks "Delete “<title>”?" with "Its subtasks are deleted too.", then deletes ([complete, pause and reopen](complete-pause-and-reopen.md)) |

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New task from a view's add control | Starting fields (due date, board column, project, length, priority) are set and count as set by hand. | Parsing does not overwrite them; the user can change them. |
| New task from the menu or palette | Empty. | Parsing fills fields as the title is typed. |
| Existing task | Fields are the saved ones and do not count as set by hand. | A title that parses to a date, length, tag or similar replaces that field's value unless the user has changed that field. |
| Ctrl+Enter or Cmd+Enter | Saves from any field. | Same. |
| Task not yet on the server (created offline) | Same, but "Focus" is hidden. | Same. |
| Offline | Saves locally; the parse is skipped if the server cannot be reached. | Same. |
| Narrow window | The dialog fits the width. | No effect. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the dialog; nothing sent. | Closes the dialog; typed values are lost with no confirmation; nothing sent. |
| Click outside | Closes the dialog; nothing sent. | Closes the dialog and discards the typed values, unlike the page tree's fields, which commit. |
| Navigate away | The dialog is modal; sidebar and keyboard navigation are blocked while it is open. | Same. |
| Switch workspace | The dialog stays on screen over the new workspace. Not confirmed. | Same. Saving would write to the new workspace. Not confirmed. |
| Window hidden or closed | Nothing to keep. | Typed values are lost. Values already saved are kept ([records and sync](../foundations/records-and-sync.md)). |
| Server unreachable | The task is read from this device's copy. | Save works and is queued. Parsing silently stops, leaving fields to fill by hand. The subtask list of an existing task stays empty. |
| Signed out | The app returns to sign-in. | The typed values are lost; a save still queued is lost. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The dialog shows the values it opened with. | A later save overwrites all fields with the dialog's, including ones changed elsewhere (last write wins). |
| Deleted elsewhere | If the task is gone before the dialog opens: "This task was deleted." | If it is deleted while open, the dialog stays. A save is then refused by the server; the user sees an error note and the task is not recreated. Not confirmed. |
| Input changes | No effect. | No effect. |

After any of these the user is back on the screen they were on, with the task as it was before the dialog opened, or as the last button or save left it.

## Interactions with other systems

**Permissions.** Any member can create, edit and delete any task. An API token needs a scope that writes tasks to change tasks and one that reads them to parse a title.

**Encryption.** No interaction. Tasks are plaintext on the server ([privacy model](../../privacy-model.md)).

**Offline and sync.** Saves are queued. A task created offline appears at once with a local id and gets its server id when accepted ([records and sync](../foundations/records-and-sync.md)). The parse and the subtask list of an existing task need the server.

**Other devices and members.** They see the saved task within 30 seconds. Concurrent edits of different fields still overwrite each other because every save sends all fields.

**History and undo.** No undo. A saved change is reverted by editing again. Delete cannot be undone.

**Containers.** The Project field moves the task into a project. The Page field links a note page.

**Archived and locked state.** Archived projects are not offered in the Project field. A task already in one keeps it until changed.

**Workspace folder.** On the desktop app the task's line in `Tasks/Inbox.md`, `Tasks/Planned.md` or `Tasks/Done.md` follows the saved values after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Linked records can point at extension records ([reference picker](../extensions/reference-picker.md)).

**AI and MCP.** The AI and MCP clients read and change the same fields.

**Notifications and webhooks.** A new task fires `task.created`, an edit `task.updated`, and finishing a task `task.completed`, once the server accepts the write. Connected Google Calendar, Todoist and Slack accounts are updated from the saved task ([integrations](../external/integrations.md)).

**Preferences.** Default task length ("Default task length") is used wherever a task without a length needs one, such as a focus session or the planner. The Duration field itself stays on "No duration".

## Edge cases

- **Scheduled time and time zone.** The Scheduled picker uses this device's clock, while views show clock times in the workspace time zone. If they differ, the same task can show different times in the picker and on a card. Not confirmed.
- **A task with a scheduled time cannot be left in the inbox.** Setting Scheduled makes the task planned; clearing it returns it to the inbox.
- **Duration** must be 1 to 1440 minutes on the server. The picker only offers valid lengths.
- **Priority** values outside none, low, medium and high are not possible from this dialog.
- **Long titles** are stopped at 300 characters by the field.
- **Tags** typed with commas are split; empty parts are dropped.
- **The dialog stays on "Saving"** until the title parse has answered. If the server is slow to refuse a connection, the user waits. Not confirmed how long.

## Open questions and verification

- **Looks like a bug: a task edited on two devices loses one side's changes to other fields.** Save sends every field, so editing the due date on one device undoes a priority change made on another since the dialog opened.
- **Looks like a bug (low): the dialog gives no warning when it is dismissed with typed text.** Escape and a click outside discard everything.
- **Looks like a bug (low): Scheduled uses the device's time zone** while views use the workspace's. Not confirmed.
- **Switching workspace with the dialog open** is not confirmed.
- Kept tests: `clients/app/test/task_editor.test.tsx` "makes the page picked with New only when the task saves". `clients/app/test/store.test.js` "creates, edits and deletes tasks, keeping subtasks out of the list". `test/models/task_test.rb` "effective duration falls back to the workspace default". `test/integration/api_test.rb` "tasks round trip and every write shows in the change feed". No kept test covers Ctrl+Enter, the blank-title case, "Unschedule" or the "Focus" button.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
