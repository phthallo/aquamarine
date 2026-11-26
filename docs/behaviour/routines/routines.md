# Routines

## Summary

A routine is a named list of steps the user repeats on chosen days, such as a morning routine. The Routines screen lists them, and the user makes, edits, archives, restores and deletes them there. Each routine has an icon, a colour, the days it is due, two cues ("Halfway cue" and "Sound") and its steps. Each step has an icon, a name, a length in minutes, an "Optional" mark and, if wanted, a linked note.

Doing a routine, one step at a time with a clock, is a routine run and belongs to [routine runs](routine-runs.md). Today lists the routines due today ([today dashboard](../today/today-dashboard.md)), and a routine can be a pane widget ([panes and widgets](../shell/panes-and-widgets.md)). Routine writes are queued like other writes ([records and sync](../foundations/records-and-sync.md)).

## The simple case

The user opens Routines and clicks "New routine". A dialog titled "New routine" opens with three empty steps, the five weekdays ticked and the name field focused. They type "Morning", fill three step names and lengths, and click "Save". The dialog closes and the list shows "Morning" with "3 steps · 25m". They click "Start" on its row and the run begins ([routine runs](routine-runs.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Editor: "New routine", or click a routine row
    Editor --> List: "Cancel", Escape, click outside
    Editor --> Dirty: first change
    Dirty --> List: "Cancel", Escape, click outside (changes lost)
    Dirty --> Saved: "Save"
    Saved --> List: queued, dialog closes
    Saved --> List: refused later (routine reverts, error note)
    Editor --> Archived: "Archive"
    Editor --> Deleted: "Delete" then confirm
    List --> Restored: "Restore" on an archived row
```

### Starting

- **New routine.** The "New routine" button in the header of the Routines screen opens the editor with empty fields.
- **Edit.** Clicking a routine row (or pressing Enter on it) opens the editor with its values. A row can be dragged: onto a pane or the Today dashboard it becomes a routine widget.
- **Start.** The "Start" button on a row opens the routine and starts a run at once, without the Start view that other ways of opening a routine show ([routine runs](routine-runs.md#starting)). It is disabled when the routine has no steps. It does not open the editor.
- **Restore.** Archived routines are listed under "Archived" with a count and a "Restore" button.

The list is in the routines' saved order. Each row shows the icon (a default when none), the name, and "<n> steps" with the predicted total time, such as "3 steps · 25m". The prediction is the sum of the steps' predicted times; see [routine runs](routine-runs.md#predicted-times). An empty list shows "No routines yet".

### Ending at once

"Cancel", Escape, or a click outside the dialog closes the editor with nothing changed and nothing sent. "Save" is disabled while the name is blank.

### Becoming extended

The first edit to any field makes the editor dirty. The routine is not changed anywhere until "Save".

### While extended

The editor fields are:

- **Icon.** Up to 8 characters; empty shows "◷".
- **Name.** Up to 80 characters. Focused when the editor opens.
- **Colour.** One of the project colours; blue is the default.
- **Days.** Seven day boxes (Mon to Sun). New routines start with Monday to Friday. A routine with no days is never due on Today.
- **Halfway cue** and **Sound.** Both on by default. See Open questions: nothing uses them.
- **Steps.** A row for each: icon (8 characters), name (120), minutes (0.5 to 480, in half minutes, 5 by default), "Optional", move up and move down ("Move up", "Move down"), "Remove step" and a link to a note (an existing note, or a new note made from the step's name). "Add step" adds a row. Rows with a blank name are dropped when saving.

Removing a step in the editor only takes effect on "Save".

### Finishing

- **Save.** Sends the routine with all its steps in one write. A new routine appears in the list at once, and an edited one changes at once. The dialog closes as soon as the write is queued. If the server refuses it later, the routine goes back to the server's version and an error note shows the message; the typed values are gone ([records and sync](../foundations/records-and-sync.md#finishing)). Steps are kept in the order shown. Every save also clears the routine's "finish by" time, which the editor no longer offers.
- **Archive** (only when editing). The routine leaves the active list and appears under "Archived". The dialog closes even if the write fails.
- **Delete** (only when editing). Asks "Delete <name>?" with the text "Its run history goes with it." and the buttons "Delete" and "Cancel". On confirm the routine, its steps and its runs are removed and the dialog closes. Cancel returns to the editor.
- **Restore.** The routine returns to the active list at once.

If the routine is deleted elsewhere while the editor is open, the editor shows "This routine was deleted." the next time it is opened; an editor already open keeps its fields and a save is refused.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New or existing routine | New: three empty steps, weekdays on. Existing: its values; "Archive" and "Delete" shown. | No effect. |
| Routine with no steps | "Start" is disabled. | Adding steps and saving enables it. |
| Optional step | Marked "Optional". Run time predictions treat it as droppable when a finish time is set; see routine runs. | Toggle in the editor. |
| Step linked to a note | The run shows a button with the note's title. | Change in the editor. |
| Narrow window | Same list and dialog. | No effect. |
| Compact header | "New routine" never collapses into a menu. | No effect. |
| Encrypted workspace | Routines are not sealed (not confirmed). | No effect. |
| Member | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the editor. | Closes the editor and discards the changes. |
| Click outside | Closes the editor. | Same: changes are discarded without asking. |
| Navigate away | The list screen closes; an open editor dialog stays on top until closed (not confirmed). | Same. |
| Switch workspace | The list is replaced. | The dialog may stay open on a routine of the old workspace (not confirmed); queued writes are discarded ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to lose. | The typed changes are lost; a saved routine still queued is kept and sent next time. |
| Server unreachable | The list and editor work; saves are queued. | Same. |
| Signed out | The app returns to sign-in. | The changes are lost. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | The row updates after sync. | The editor keeps the values it opened with; saving overwrites the other change (last write wins). |
| Deleted elsewhere | The row disappears. | The editor stays open; saving closes it, then the server refuses the write and an error note shows. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token needs the routines scope to read or change routines and runs.

**Encryption.** Not confirmed.

**Offline and sync.** Creating, editing, archiving, restoring and deleting are queued and work offline ([records and sync](../foundations/records-and-sync.md#open-questions-and-verification) lists the kept test). A new routine's steps get server ids when it is accepted. Starting a run needs the server ([routine runs](routine-runs.md)).

**Other devices and members.** Routines are shared by every member of the workspace. Last write wins.

**History and undo.** No undo for Archive, which is reversed with "Restore". Delete cannot be undone and removes run history.

**Containers.** A routine belongs to one workspace.

**Archived and locked state.** Archived routines are not listed on Today and have no "Start" button in the list. They keep their runs.

**Workspace folder.** Not written to the workspace folder.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The API exposes routines and runs to tokens with the scope.

**Notifications and webhooks.** Routine reminders are described in [notifications](../shell/notifications.md) and do not fire for routines saved by the app (see Open questions).

**Preferences.** "Remind me when a routine has to start to finish on time" and "Halfway cue during routine steps" are workspace preferences. The routine's own "Halfway cue" and "Sound" are on the routine.

## Edge cases

- A step name or minutes left blank: a blank name drops the row; blank or zero minutes becomes 5.
- A new note linked from a step is made when the user clicks "Save", from the step's name.
- A routine's colour changes its row's accent.
- Days are due by the workspace's timezone date.
- Deleting a step that has run history keeps the history of the steps as they ran; not confirmed in detail.

## Open questions and verification

- **Looks like a bug (medium): reminders can never fire.** Every save clears "finish by" (`clients/app/src/screens/routines.tsx:158`) and the reminder job only handles routines with one (`app/jobs/routine_reminder_job.rb:9`). The preference "Remind me when a routine has to start to finish on time" is on by default and still shown.
- **Looks like a bug (medium): "Halfway cue" and "Sound" do nothing.** They are saved and editable but no code in the client or server reads them during a run (`clients/app/src/screens/routines.tsx:209-210`).
- **Looks like a bug (low): Archive closes the dialog even when the archive is refused** (`routines.tsx:170-173`). The routine stays in the list with no sign why.
- **Not confirmed:** whether the Routines screen shows a streak; the server computes one (`app/models/routine.rb`) but no client code reads it.
- Kept tests: `clients/app/test/routines.test.tsx` "lists the steps and waits for Start, shows the estimated finish, then walks the steps to the end" and "starts at once when a Start button opened it, and resumes a run in progress without starting another" are owned by [routine runs](routine-runs.md#open-questions-and-verification). Server: `test/integration/api_test.rb` "routines are created with steps, edited, archived, restored and deleted"; `test/models/routine_test.rb` "due today follows the chosen days". The offline routine queue test, "queues routine, page and task actions offline and sends them in order, with a new task's server id in the reorder" (`clients/app/test/store.test.js`), is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
