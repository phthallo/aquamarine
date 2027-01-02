# Subtasks

## Summary

A subtask is a small task that belongs to one other task, its parent. Subtasks are added, checked off, renamed and removed in the task editor ([task editor](task-editor.md)) and, for the task being focused on, in the Focus screen ([focus sessions](../focus/focus-sessions.md)). They never show as rows or cards in task lists, task views, Today, the calendar or the Unscheduled count; only the parent shows, with the progress "<done>/<total>" (for example "1/3") among its details on rows and view cards. A subtask has only a title and a done state in these screens. Deleting the parent deletes its subtasks.

## The simple case

The user opens "Pack" and types "Charger" in the "Subtask" field under "Subtasks", then presses Enter. "Charger" appears in the list with an empty check box and the field empties. The subtask is already saved; closing the dialog afterwards does not remove it ([records and sync](../foundations/records-and-sync.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed: dialog opens, subtasks load from the server
    Listed --> Listed: Enter in the subtask field (add, commit)
    Listed --> Listed: check box (complete or reopen, commit)
    Listed --> Listed: title field, Enter or leaving it (rename, commit)
    Listed --> Listed: "x" button (remove, commit)
    Listed --> [*]: dialog closes, subtasks already made stay
```

For a new task there is no parent yet, so the subtask list is held in the dialog (pending) until the task is saved.

### Starting

- **Task editor.** The "Subtasks" field shows once the task has a subtask or "Subtasks" is picked from the "Add" row. Type in its "Subtask" field and press Enter. Enter here adds the subtask and does not save the task. The editor of a subtask has no "Subtask" field and no "Subtasks" in its "Add" row. It lists only subtasks that were nested deeper before.
- **Focus.** Press Ctrl+S (Cmd+S) or choose "Add subtask" from the menu; a field with the placeholder "Add a subtask" opens under the task's subtasks. Enter adds, Escape closes the field and clears the text. A session on a subtask offers neither.
- **Today's box.** A task box typed indented under another ("- [ ] pack the craft box", then "  - [ ] glue sticks") is saved as its subtask ([composer](../shell/composer.md)). A tab counts as four spaces, and any deeper indent counts. Lists show one level, so a deeper line is a subtask of the same top task. A line under a ticked or empty box, which makes no task, is a task of its own unless that box is itself under a task. A line of plain text between changes nothing. When every box is indented alike, none is under another.
- **Elsewhere.** The API, the AI and MCP clients set a parent when they create a task. No other screen creates subtasks.

### Ending at once

A blank or spaces-only line does nothing. Escape in the Focus field closes it. Escape in the task editor's field closes the whole dialog, after "Discard changes?" when anything was edited, and loses pending lines. Adding, checking or renaming a subtask counts as an edit, so closing the dialog afterwards still asks.

### Becoming extended

Adding is a single step. For an existing task, the subtask is created on this device at once and the write is queued. If the write is refused later, the line stays in the list as a draft marked "Not saved" (the reason on hover), also when this device never loaded the list; what the server has then shows once it is loaded. Renaming it sends it again; removing it discards it ([records and sync](../foundations/records-and-sync.md)). For a new task the line is shown with a disabled check box and made only when the task is saved.

### While extended

- **The list.** It loads from the server when the dialog opens, in the order the server gives (position, then creation time). A new subtask goes at the end. The app keeps the subtasks of each task it has loaded in its stored copy on the device. If the server cannot be reached, the task editor shows the subtasks last loaded on this device, plus any added, checked or renamed since. If this device never loaded that task's subtasks, the list is empty and a line reads "This task's subtasks show once the server can be reached." If loading fails for another reason, the line reads "The subtasks could not be loaded." The Focus screen does not use the stored copy.
- **Check box.** Completes or reopens the subtask. Completing a subtask does not complete the parent. Completing the last open subtask does not complete the parent in the task editor.
- **Title field** (label "Subtask title"). Each subtask's title in the task editor is a text field. Editing it and pressing Enter or leaving the field saves the new title as one queued write (a PATCH of the subtask's title). An empty title is not saved and the old title comes back. Focus has no rename.
- **"x" button** (label "Remove <title>") asks `Delete “<title>”?` with "Delete" and a cancel button, then removes the subtask.
- **Pending lines** (new task only) can be removed with their "x" and have no check box that works. Their titles are not editable until the task is saved.
- **Focus.** Clicking a row or its check button completes or reopens the subtask. Checking off the last open subtask finishes the focus session as done and completes the task ([complete, pause and reopen](complete-pause-and-reopen.md)), unless another of its [times](task-editor.md#several-times) is ahead. Focus has no remove.

### Finishing

Saving a new task creates the task first, then each pending line as a subtask of it, in order. Closing without saving drops the pending lines. For an existing task, subtasks have already been saved one by one and Save does not resend them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New task | Lines are held until Save. | No effect. |
| Existing task | Lines are created at once. | Same. |
| Focus screen | Add and check; no remove. | Last check finishes the session. |
| Parent is done | Subtasks can still be added and checked. | No effect. |
| Offline | Add, check, rename and remove are queued; the task editor lists the subtasks last loaded on this device. | Same. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the task editor, asking "Discard changes?" first when anything was edited; subtasks already made stay. | Pending lines of a new task are lost. In Focus, closes the field. |
| Click outside | Same as Escape. | Same. |
| Navigate away | Cannot happen; the dialog is modal. | Same. |
| Switch workspace | Not confirmed. | Not confirmed. |
| Window hidden or closed | Nothing to keep. | Pending lines are lost; made subtasks are kept. |
| Server unreachable | The task editor shows the subtasks last loaded on this device, or says none are available. | Add, check, rename and remove work and are queued. |
| Signed out | The app returns to sign-in. | Queued writes are kept on this device and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The list is as loaded when the dialog opened. | Changes made elsewhere do not show until reopened. |
| Deleted elsewhere | A parent deleted elsewhere shows "This task was deleted." | A subtask deleted elsewhere stays in the list until reopened. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can add, complete and remove subtasks. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks are not encrypted.

**Offline and sync.** Each action, including a rename, is one queued write. A subtask made offline gets a local id until accepted; its parent must already be accepted, because the write carries the parent id and is held behind the parent's create ([records and sync](../foundations/records-and-sync.md)). While the server refuses the parent, its new subtasks wait with it, and "Try again" sends them all. When the parent was deleted or merged into another task meanwhile, the new subtask stays as a draft of a task of its own in the lists, with "Not saved: The task it was under was deleted". "Try again" saves it as a task, also when the server had saved it before and deleted it with its parent; when the server still has it, under another task, that one is kept and no second one is made. When Undo of a merge brings the parent back, new subtasks are saved under it again. A subtask refused earlier becomes such a draft too, and keeps its reason, also when a full refresh finds the parent gone. Unless the change feed told of the delete, the app asks the server for the parent first; while that gets no answer, the subtask stays as it was and the app asks again at the next sync, once for each parent. After the first lookup that fails because the server can't answer, the other writes go out first. When the server had saved the subtask and it was deleted elsewhere, and its parent wasn't or the server doesn't say, the subtask goes; changes still waiting for it go too, with the note "This task was deleted, so your change wasn't saved." A subtask deleted on this device, itself or with its parent, does not become a draft; while Undo is offered it waits, and Undo brings it back once. Deleting or discarding a parent that was never sent drops them too. Subtasks are not kept in the device's task list. The app keeps the subtasks of each task it has loaded in its stored copy, and the task editor shows them when the server cannot be reached.

**Other devices and members.** Creating a subtask or changing its done state logs an update on the parent, so other devices see the parent's "<done>/<total>" change after the next sync. They see the subtasks themselves only in an editor or Focus opened after the change.

**History and undo.** No undo, except that Undo of tasks added in Today's box takes their subtasks too, and Redo makes them again. When one of the subtasks was edited since, or moved under another task, the task stays with all of them. No Undo of an action that made a task deletes a subtask that the action didn't make: the task stays with all its subtasks, also when the subtask was added on another device, is done, or the Undo was made offline and the server refuses it later ([actions and input](../foundations/actions-and-input.md)). Undo of an AI change is refused while a task it would delete has a subtask that the change didn't make ([proposed actions](../ai/proposed-actions.md)). So is Undo of a filed entry that made a task, or of a task added from the journal sweep, while the task has a subtask ([quick capture](../shell/quick-capture.md)).

**Containers.** A subtask does not take its parent's project. It has none unless set through the API.

**Archived and locked state.** No interaction.

**Workspace folder.** Subtasks are not written to the task list files. Not confirmed.

**Publishing.** No interaction.

**Extensions.** An extension can make a task with up to 200 subtasks in one request (`tasks.create` with `subtasks`): all of them are saved or none. Repeated titles make a subtask each; an empty one, or one over 300 characters, refuses the whole list. Contract case `tasks/create-with-subtasks`.

**AI and MCP.** The API's task show answer and the MCP tool "tasks_get" include the subtasks. The AI and MCP can create a subtask by giving a parent, one level deep (see Depth below).

**Notifications and webhooks.** A subtask fires the same events as any task, such as `task.created` and `task.completed`.

**Preferences.** No preference applies.

## Edge cases

- **Count.** The server answers each parent with `subtasks_done` and `subtasks_total`. Rows and cards show "<done>/<total>" when the total is above zero.
- **Depth.** Subtasks are one level deep. A task that has subtasks can't be put under another task, and a subtask can't get subtasks. API clients, the AI and MCP clients are refused with the reason, and so is accepting a suggestion that moves a task there. When the parent of a suggested new task became a subtask after the suggestion, accepting it adds the task under the top task, and its card names that task. A new subtask from the app, which can have waited on the device while its parent went under another task, goes under the top task instead, and so does one an extension makes with its own token. A task that was nested deeper before stays where it is and can still be edited; only the editor of the subtask it is under shows it. Undo of an AI change puts a task back under the parent it had. If that parent is itself a subtask by then, the task goes under the top task above it. If the parent is gone, or the task has subtasks of its own by then, it becomes a top task, so that lists show it. A task that has subtasks can't be merged into a subtask, its own included ([notes agents](../ai/notes-agents.md)).
- **Recurring parent.** Completing it makes the next occurrence with a copy of each subtask (title, notes, priority, length, project and position), open again ([recurrence](recurrence.md)).
- **Completing the parent** leaves its subtasks open.
- **A subtask in another account's task** is refused by the server.
- **Reopened subtask.** Shows as open again; its status on the server is the same as a new subtask.

## Open questions and verification

- Kept tests: `clients/app/test/task_editor.test.tsx` "takes a new task back on Undo with the subtasks saved with it, and stays whole once another device adds one", "edits an existing task with its subtasks", "keeps a subtask the server refuses in the list, marked, and sends it once renamed", "offers no subtasks in a subtask's editor, and still shows those it has" and "shows the subtasks last loaded while the server is unreachable, and says so when there are none on this device". `clients/app/test/task_views.test.tsx` "renders every view with every root task and no subtasks". Contract cases `tasks/complete-and-reopen` (counts, and subtasks copied open onto the next occurrence), `tasks/subtasks-one-level` (Depth) and `tasks/show-and-destroy` (a delete refused for a subtask that Undo didn't name). `clients/app/test/today.test.tsx` "saves indented task boxes as subtasks, lists all of them in the saved sheet, and Undo removes them all" and "sends indented boxes typed offline as subtasks once back online, and none of them after Undo". `clients/app/test/store.test.js` "keeps the subtasks of a refused task until it is sent again, and drops them with it when it is discarded", "keeps a subtask written offline as a draft of a task of its own when its task was deleted meanwhile" and "keeps a refused subtask when its task is deleted on another device, and drops it when the task is deleted here", and the group "a subtask not saved yet whose task was deleted elsewhere". `clients/app/test/focus.test.tsx` "adds subtasks to a task, and none to a subtask". Contract case `ai/task-edit-meanwhile` (a suggested task whose parent became a subtask).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
