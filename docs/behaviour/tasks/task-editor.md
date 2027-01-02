# Task editor

## Summary

The task editor is a dialog over the current screen that creates one task or edits an existing one. It has the same layout as the [event's](../calendar/calendar-events.md): the title, the notes and the subtasks on the left and the task's other fields in rows on the right. Where the form itself is narrower than 640 px, the rows are under the text. For an existing task it also has buttons to finish, focus, pause, unschedule and delete the task. Saving closes it.

The title field also reads dates, lengths, tags and similar from what is typed and fills the other fields for the user ([title parsing](title-parsing.md)). This document covers the dialog itself: how it opens, what it saves and what happens when it is dismissed. The buttons' effects are in [complete, pause and reopen](complete-pause-and-reopen.md); the subtask list is in [subtasks](subtasks.md); the repeat field is in [recurrence](recurrence.md).

## The simple case

The user clicks a task. The dialog opens. They change the due date to next Friday and press Enter. The dialog closes, the card moves to its new place at once, and the change is sent to the server in the background ([records and sync](../foundations/records-and-sync.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Open: click a task, "New task", an add control, or a palette entry
    Open --> Closed: Escape, click outside, or "Cancel" (nothing touched)
    Open --> Dirty: first change to any field
    Dirty --> Closed: Escape, click outside or "Cancel", then "Discard" (typed text lost)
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
- chooses "New task" from the Lists header (its menu, when the pane is narrow) or the palette, or uses an add control in a task view ([task views](task-views.md#starting)); the control gives the new task its starting fields, for example a due date, and in a project's tab, or with a project in the filter, that project;
- opens a task from Focus, from a link to a task, or from a task widget.

Ctrl+N (Cmd+N, desktop app) does not open this dialog. It docks Today's tray for capture ([quick capture](../shell/quick-capture.md), [unscheduled tasks](inbox.md)).

The dialog shows the task's saved values. For a new task the fields are empty except those the starting control gave. The title field of a new task has the keyboard. An existing task opens with the focus on the dialog itself, so a second Enter changes nothing and Tab goes to its first control. A subtask opened from a search result, an answer's sources or a link shows the dialog of the task it is under. If the task is not on this device yet, such as one that another device just made, the app gets it from the server before the dialog opens. If the server doesn't have it either, the dialog shows "This task was deleted." instead of fields. If the server can't be reached, it shows that error.

### Ending at once

Escape, a click on the dimmed area outside the dialog, or "Cancel" closes it with nothing saved and nothing sent when no field was touched. A new task is not created. Once any field has been edited, including typing in the subtask field or ticking a subtask, closing asks "Discard changes?" with "Discard" and "Keep editing".

Pressing "Save" with a blank title, or only spaces, does nothing except put the cursor back in the title field. No message shows.

### Becoming extended

The first change to any field makes the dialog dirty. Typing in the title also starts the parse: 300 ms after the last keystroke the title is sent to the server, and fields the user has not touched are filled from the answer ([title parsing](title-parsing.md)). An existing task's title is not parsed again unless it was edited. When it is, fields the task already holds are not changed: the new value is offered as a chip under the title with "Use", and fields that were empty fill and show as chips with ×. The title field then shows "Saved as “<title>”" under it if the saved title will differ from what was typed. While the title is empty it shows the hint "Try “call mum tomorrow 5pm @ home #family”".

### While extended

The fields, in order:

| Field | Control | Notes |
|---|---|---|
| Title | Text that wraps and grows, placeholder "Add title" | Up to 300 characters, on one line: Enter saves and a pasted line break becomes a space. Required. On an existing task, a check box before it marks the task done. |
| Notes | Text area, placeholder "Notes" | Grows with its text. |
| Scheduled | A date as text ("No time" while unset) that opens the browser's date picker, then a typed time and a "Clear" button once a date is set | The task's planned start. Picking a day schedules the task at 09:00 until a time is typed; times are typed as in the event sheet ([calendar events](../calendar/calendar-events.md)). Clearing it unschedules the task. |
| Duration | Drop-down | "No duration", 15 min, 30 min, 45 min, 1 hr, 1 hr 30 min, 2 hr, 3 hr, 4 hr; a task's own length is added to the list when it is none of these. The empty choice always reads "No duration"; suggestions show outside the field (see [Estimates](#estimates)). |
| Took | Drop-down, only on a done task | "Not recorded" and the same lengths as Duration, with the task's own value added when it is none of them. How long the task really took; estimates read it first. |
| Due | A date as text ("No date" while unset) that opens the browser's date picker, with a "Clear" button once set. A date can also be typed. Leaving the field, saving or pressing Escape with part of it missing, or with a year before 1000, keeps the old date, except that the years 21 to 99 are read as 2021 to 2099. Deleting every part clears the date. Chromium reads a day typed as "0" as 01 | The task's due date. On a task linked to a Study assessment (a `study/` record link), a muted line "Due date from Study" with the link "Change it in Study", which saves and opens the assessment. Study keeps syncing the date. |
| Priority | Drop-down on a row of its own | "No priority", "Low priority", "Medium priority", "High priority". |
| Project | Drop-down | "No project" and each active project ([projects](projects.md)). |

These fields show only once they hold a value or are picked from the "Add" row under the fields:

| Field | Control | Notes |
|---|---|---|
| Subtasks | List and "Subtask" field | Not offered for a subtask. [Subtasks](subtasks.md). |
| Repeat | Drop-down on a row of its own | "Does not repeat", "Every day", "Every weekday", "Every week", "Every month", "Every year", "Custom…" (which shows the repeat form); with a rule, a "Count from completion" check box ([recurrence](recurrence.md)). |
| Category | Text with suggestions | Placeholder "Category". |
| Location | Text with suggestions | Placeholder "Location". |
| Tags | Text with suggestions | Placeholder "Tags"; comma separated. |
| Links | One picker with chips, placeholder "Link a record" | Searches notes, tasks, events, projects, routines and extension records. The first note picked is the task's own note; later ones are linked records. "New note", while the task has no note of its own, makes one with the task's title. Under the rows, "Linked from" lists records that link here. |
| Blocked by | Task picker, label "Blocked by" | Searches open tasks, leaving out this task, its subtasks and tasks already picked; up to 8 choices. Each picked task is a chip that opens it; a done one reads "<title> (done)" and a deleted one "Deleted task". At most 20. See [Blocked by](#blocked-by). |
| Snooze | A date as text ("Not snoozed" while unset), label "Snoozed until", with a "Clear" button once set | The day the task comes back. See [Snooze](#snooze). |

Once shown, a field stays for the life of the dialog even if it is cleared.

- A field changed by hand is remembered as set by hand. Later parsing never overwrites it.
- Deleting a fragment from the title (for example "tomorrow") puts the field it filled back to what it held before the parse, unless that field was set by hand.
- Enter in a single-line field saves the task, except in the subtask field, where it adds the subtask. Enter in "Notes" starts a new line. Ctrl+Enter or Cmd+Enter saves from anywhere, including "Notes".
- Choosing "New note" in Links only remembers that a note is wanted, and its chip reads "New: <title>". The note is made when the task is saved ([references and mentions](../notes/references-and-mentions.md)).
- Opening the linked page or a linked record from the dialog saves the task first, then opens it.
- The dialog does not follow changes made elsewhere. It keeps the values it opened with.

### Finishing

**Save** (Enter, Ctrl+Enter, Cmd+Enter or the "Save" button) first finishes any parse still due, then:

1. Links the note, or creates the one chosen with "New note".
2. For a new task, creates it with the starting fields and everything typed; for an existing task, updates it with only the fields that changed. If nothing changed, no write is made.
3. Creates any subtasks typed for a new task.
4. Closes the dialog.

While this runs the footer reads "Saving". The task is changed on this device at once; the write is queued ([records and sync](../foundations/records-and-sync.md)). If the server refuses it later, the task goes back to the server's version and an error note shows. If the dialog is still open then (a blocker stopped the "Done" that saved it), it keeps the typed values: they count as unsaved, and Save sends them again.

The server fills in what the user did not: a task with a scheduled time is "planned", one without is unscheduled (status `inbox`), and a done task stays done ([unscheduled tasks](inbox.md)). The tag field is saved as a list of names.

The controls for an existing task act at once and close the dialog. "Done" or "Reopen" is the round check box before the title, as on task rows; it saves the other fields first when any changed. The others do not save the other fields. At the bottom, the "More actions" menu ("…") and the icon button "Focus" are at the left end, and "Cancel" and "Save" at the right end; on a phone "Cancel" and "Save" are at the top. The rest are in the menu:

| Control | Shown when | Effect |
|---|---|---|
| "Done" or "Reopen" | Always ("Reopen" for a done or won't-do task, whose box shows a muted cross) | Saves changed fields, then [complete, pause and reopen](complete-pause-and-reopen.md) |
| "Won't do" | Task is open | Saves changed fields, then closes the task as won't do ([complete, pause and reopen](complete-pause-and-reopen.md)) |
| "Focus" | Task is open and the server has it | Starts a focus session on the task and opens Focus ([focus sessions](../focus/focus-sessions.md)) |
| "Pause" or "Resume" | Task is open | [Complete, pause and reopen](complete-pause-and-reopen.md) |
| "Unschedule" | Task is open and has one scheduled time | Clears the scheduled time and makes the task unscheduled; the due date stays |
| "History" | The server has the task | Opens the task's History in [Activity](../shell/activity.md) |
| "Delete" | Always | Deletes with Undo ([complete, pause and reopen](complete-pause-and-reopen.md)) |

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New task from a view's add control | Starting fields (due date, board column, project, length, priority) are set and count as set by hand. | Parsing does not overwrite them; the user can change them. |
| New task from the menu or palette | Empty. | Parsing fills fields as the title is typed. |
| Existing task | Fields are the saved ones and do not count as set by hand. | A title that parses to a date, length, tag or similar replaces that field's value unless the user has changed that field. |
| Ctrl+Enter or Cmd+Enter | Saves from any field. | Same. |
| Task not yet on the server (created offline) | Same, but "Focus" is hidden. | Same. |
| Offline | Saves locally; the parse is skipped if the server cannot be reached. | Same. |
| Narrow form | The rows are under the text. | Follows the width of the form, not of the window. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the dialog; nothing sent. | Asks "Discard changes?"; "Discard" closes it, drops the typed values and sends nothing. |
| Click outside | Closes the dialog; nothing sent. | Same, unlike the page tree's fields, which commit. |
| Navigate away | The dialog is modal; sidebar and keyboard navigation are blocked while it is open. | Same. |
| Switch workspace | The dialog stays on screen over the new workspace. Not confirmed. | Same. Saving would write to the new workspace. Not confirmed. |
| Window hidden or closed | Nothing to keep. | Typed values are lost. Values already saved are kept ([records and sync](../foundations/records-and-sync.md)). |
| Server unreachable | The task is read from this device's copy. | Save works and is queued. Parsing silently stops, leaving fields to fill by hand. The subtask list of an existing task stays empty. |
| Signed out | The app returns to sign-in. | The typed values are lost; a save still queued is kept on this device and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The dialog shows the values it opened with. When the task goes under another one, the dialog stays and no longer offers "Subtasks"; what is typed there stays until it is added or cleared. | A later save sends only the fields changed in the dialog, so a field changed elsewhere stays unless the same field was edited here (last write wins per field). Notes edited in both places are merged. Where both changed the same words, the task keeps both versions, this dialog's first. |
| Deleted elsewhere | If the task is gone before the dialog opens: "This task was deleted." | If it is deleted while open, the dialog stays. A save is then refused by the server; the user sees an error note and the task is not recreated. Not confirmed. |
| Input changes | No effect. | No effect. |

After any of these the user is back on the screen they were on, with the task as it was before the dialog opened, or as the last button or save left it.

## Interactions with other systems

**Permissions.** Any member can create, edit and delete any task. An API token needs a scope that writes tasks to change tasks and one that reads them to parse a title.

**Encryption.** No interaction. Tasks are plaintext on the server, including Snoozed until and Blocked by, so encrypted collections need nothing extra for them ([privacy model](../../privacy-model.md)).

**Offline and sync.** Saves are queued. A task created offline appears at once with a local id and gets its server id when accepted ([records and sync](../foundations/records-and-sync.md)). The title is parsed on this device, offline too; the subtask list of an existing task needs the server.

**Other devices and members.** They see the saved task within 30 seconds. Concurrent edits of different fields both stand, because a save sends only the fields it changed.

**History and undo.** Saving a new task shows a status note, "Added task <title>", with "Undo", which deletes the task and its subtasks; Redo makes them again. A task with a subtask added since stays, with all of them ([subtasks](subtasks.md)). The change is on the undo list ([actions and input](../foundations/actions-and-input.md)). A saved change to an existing task has no undo: it is reverted by editing again. A deleted task can be brought back from [Activity](../shell/activity.md) for 30 days.

**Containers.** The Project field moves the task into a project. The Links field links a note.

**What the task came from** is under the title of the sheet, with its arrow ([task views](task-views.md)). It can't be edited. When a drafted reply to that message waits, it is there too, with "Send" ([a reply on its task](../today/needs-you.md#reply-on-task)), and "Save" has no fill. The sheet closes once the reply was sent, unless it has changes that aren't saved. Undo of a deleted task and of a merge put it back; the next one of a repeating task has none, since it isn't about that message again.

**Archived and locked state.** Archived projects are not offered in the Project field. A task already in one keeps it until changed.

**Workspace folder.** On the desktop app the task's line in `Tasks/Unscheduled.md`, `Tasks/Planned.md` or `Tasks/Done.md` follows the saved values after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Linked records can point at extension records ([reference picker](../extensions/reference-picker.md)).

**AI and MCP.** The AI and MCP clients read and change the same fields.

**Notifications and webhooks.** A new task fires `task.created`, an edit `task.updated`, and finishing a task `task.completed`, once the server accepts the write. Connected Google Calendar, Todoist and Slack accounts are updated from the saved task ([integrations](../external/integrations.md)).

**Preferences.** Default task length ("Default task length") is used wherever a task without a length needs one, such as a focus session; autoplan tries the task's estimate first. The Duration field itself stays on "No duration".

### Snooze

A snoozed task leaves Today and the Lists views until its day comes, then returns as it was. Under the "All" status filter, Lists still shows it.

- The editor picks a day; the task wakes at midnight on that day in the workspace time zone. The API and MCP take any time (`snoozed_until`).
- Clearing it, or the day passing, brings the task back. Nothing else changes: status, schedule and due date stay.
- Autoplan leaves out a task snoozed past the planned days, and places one that wakes during them no earlier than its wake time ([autoplan](autoplan.md)).
- A repeat made when the task is done does not carry the snooze over.
- `GET /tasks` and the change feed still list snoozed tasks, so every device has them. MCP `tasks_list` and `today` leave them out; `tasks_list` with `include_snoozed: true` lists them.

### Blocked by

Blocked by names the tasks that must be done first.

- An open task with open blockers shows "Blocked by <title>" on its row, or "Blocked by <title> +N" with more than one.
- Marking it done from a row, the editor, the command palette or the record menu is refused with the note "Blocked by <title>" and a "Done anyway" button, which completes it. The REST `complete` action answers 422 "Blocked by <titles>; pass anyway to complete it" unless sent `{"anyway": true}`; MCP `tasks_complete` takes `anyway` the same way.
- An extension's `tasks.complete` is refused the same way, since it sends no `anyway`.
- Moving a task into a Done board column, ticking it in the workspace folder, and ticking a subtask count as choosing to complete it and are not refused. A completion queued offline is sent with `anyway`, since the user already chose it.
- A done blocker no longer blocks. Deleting a task removes it from every task's Blocked by.
- The server refuses the task itself (422 "A task can't be blocked by itself"), a task that already waits for this one, directly or through others (422 "Blocked by can't name a task that waits for this one"), and more than 20 blockers. An id of no task in the workspace is dropped without an error, so restoring an old version whose blocker is gone still saves.
- Autoplan leaves out a task with open blockers.
- A repeat made when the task is done does not carry the blockers over.

### Several times

A task can have up to 50 times, each with its own day, start, length and tick, as an essay written over three days does. "Add a time" is under Scheduled and Duration once a time is set. It adds the day after the last time, at the same clock time and for the same length.

- With two times or more, each is a row: a tick, the date, the time, the length and "Remove". With one, the editor looks and works as if the task never had more.
- The rows are saved with the sheet's other fields. A ticked row is struck through. Removing one shows "Removed Fri 15 Jan 16:00" with "Undo", which also works after the sheet was saved.
- Ticking every row finishes the task on Save. The task's own check finishes it at once, whatever is left.
- A repeating task has one time. "Add a time" is hidden while the task repeats, and "Repeat" while it has several times. The server refuses both.
- A time can be in the past, after the due date, on the same day as another, or overlap one.

**The next time.** The scheduled time that lists, reminders, Google, feeds, `aq`, the widgets and other apps read is the earliest time that isn't ticked and hasn't ended. When it ends and another is ahead, that one takes its place within a minute; the missed one stays in the task, not ticked, and doesn't keep the task open. A new date typed or picked in Lists, a drop on a day, a bulk "Set date" and Autoplan change the next time and leave the others. While a focus session on the task runs, its time stays the next one, also after it ends. Each time gets the task's reminder, once: a time that is ticked and unticked again isn't reminded of twice.

> Technical note: the next time is `scheduled_at` with `duration_minutes`, and the others are in `other_times` of the same task, so a time is in one place only. Every time has an id, and this app names the one it changes. An app that knows only `scheduled_at` changes the next time. A time it sends that the task already has changes nothing. When it clears the time, the others stay, and five minutes later the next one ahead takes its place; until then its request sent again clears no second one. A tick of a time never finishes the task on the server.

## Estimates

When a task has no duration, Aquamarine estimates one from done tasks with similar titles.

- Titles are compared by their words, leaving out short common words and numbers, folding a plural "s", and allowing one typo in words of five letters or more. Two titles are similar when more than half the words of the longer one match.
- Each done task counts as the time it took: its "Took" value; else its focus time; else the time from its scheduled start to done, when that is 1 minute to twice its duration (2 hours when it has none). A task ticked long after its start, such as a 09:00 task ticked at 20:00, is left out. Its planned duration alone never counts as the time it took. The 20 most recently done similar tasks are used, and the estimate is their median, once there are two or more.
- Each task also keeps two numbers the editor does not show as fields: the last duration a person or client set (`estimated_minutes`), which Autoplan and focus sessions never change, and the time it took (`actual_minutes`), set with "Took". Both are in the workspace export.
- With no duration set, a chip under the title reads "Tasks like this took about 2 h" and "Use 2 h". Tapping it sets Duration; nothing is set until then. The Today composer shows the same chip under a single task it is about to add; tapped, it is pressed and the task is added with that length.
- Autoplan uses it as the task's length when the task has none, before Default task length. The device estimates from the done tasks and focus sessions it holds, which may be fewer than the server's, so the two can differ for a task with old history.

### How long tasks really take

When a task has a duration set, the editor compares how long tasks took with the length set for them (core `estimate::bias`): the median of time taken ÷ `estimated_minutes`, over done tasks that have both. It reads tasks with a similar title once there are 5, else tasks in the same project once there are 5, else all tasks once there are 10; each from the 20 most recent. The ratio is kept between ½ and 4, and nothing shows between 0.8 and 1.25. Otherwise a muted line under Duration reads "You set 1 h. Tasks like this took 2 h 20 min (5 tasks)", naming the source as "Tasks like this", "Tasks in <project>" or "Your tasks", with the link "Use 2 h 20 min", which sets Duration. The suggested length is the set one times the ratio, to the nearest 5 minutes.

### Design choices

- **Snooze in the Add row, not a menu of presets.** Gmail and Todoist offer snooze presets ("Tomorrow", "Next week") from a menu; Things uses a start date field. Aquamarine's editor already reveals optional fields from the Add row (Reminder, Location), and a date field shows the chosen day afterwards, which a preset menu does not. A day picker kept it to one control.
- **Blocked by as task chips.** Linear and Jira show blockers as relation chips that open the other issue; GitHub uses a "blocked by" list in the sidebar. Chips reuse the existing combobox and keep the blocker one click away.
- **Suggestions outside the Duration choice.** An "About <length>" empty choice read as if a length were set. A chip or line that names its source and sets the length only when tapped keeps every stored length one the person chose.

## Edge cases

- **Scheduled time and time zone.** The Scheduled picker reads and writes the workspace time zone, as views do, so a card and the picker show the same time on a device set to another zone. With no workspace time zone set, both use the device's clock.
- **A task with a scheduled time cannot be left unscheduled.** Setting Scheduled makes the task planned; clearing it makes it unscheduled.
- **Duration** must be 1 to 1440 minutes on the server. The picker only offers valid lengths.
- **Priority** values outside none, low, medium and high are not possible from this dialog.
- **Long titles** are stopped at 300 characters by the field.
- **Tags** typed with commas are split; empty parts are dropped.
- **The dialog stays on "Saving"** until the title parse has answered. If the server is slow to refuse a connection, the user waits. Not confirmed how long.

## Open questions and verification

- **Switching workspace with the dialog open** is not confirmed.
- Kept tests: `clients/app/test/task_times.test.ts` "names the time an edit is of, so that one made offline can't take another's place"; "undoes a move of the time that was moved, after a sync made another the next one"; "brings a removed time back beside the others, and a tick leaves them open"; "gives a new start to a new time, not to a ticked one that has the task's own id"; "makes a deleted task again with all its times"; `clients/app/test/task_editor.test.tsx` "makes the page picked with New only when the task saves"; "edits an existing task with its subtasks" (including Done saving the edit first); "renaming an existing task with a date in the title keeps its due date and offers the new one"; "shows and saves Scheduled on the workspace's clock, not the device's"; "fills fields from the parsed title and saves the cleaned title with the placement". `clients/app/test/when_field.test.tsx` "keeps the date when a new one is left half typed", "reads a year of two digits as one of this century when the field is left", "clears an optional date deleted with the keyboard, before Enter saves, before Escape closes, or on leaving" and "puts a required date back when it is deleted with the keyboard". `clients/app/test/store.test.js` "creates, edits and deletes tasks, keeping subtasks out of the list". Contract cases `tasks/create`, `tasks/update` and `tasks/change-feed`. No kept test covers Ctrl+Enter, the blank-title case, "Unschedule" or the "Focus" button.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
