# Subtasks

## Summary

A subtask is a small task that belongs to one other task, its parent. Subtasks are added, checked off and removed in the task editor ([task editor](task-editor.md)) and, for the task being focused on, in the Focus screen ([focus sessions](../focus/focus-sessions.md)). They never show in task lists, task views, Today, the calendar or the inbox count; only the parent shows. A subtask has only a title and a done state in these screens. Deleting the parent deletes its subtasks.

## The simple case

The user opens "Pack" and types "Charger" in the "Add a subtask" field under "Subtasks", then presses Enter. "Charger" appears in the list with an empty check box and the field empties. The subtask is already saved; closing the dialog afterwards does not remove it ([records and sync](../foundations/records-and-sync.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed: dialog opens, subtasks load from the server
    Listed --> Listed: Enter in the subtask field (add, commit)
    Listed --> Listed: check box (complete or reopen, commit)
    Listed --> Listed: "x" button (remove, commit)
    Listed --> [*]: dialog closes, subtasks already made stay
```

For a new task there is no parent yet, so the subtask list is held in the dialog (pending) until the task is saved.

### Starting

- **Task editor.** Type in the "Add a subtask" field and press Enter. Enter here adds the subtask and does not save the task.
- **Focus.** Press Ctrl+S (Cmd+S) or choose "Add subtask" from the menu; a field with the placeholder "Add a subtask" opens under the task's subtasks. Enter adds, Escape closes the field and clears the text.
- **Elsewhere.** The API, the AI and MCP clients set a parent when they create a task. No other screen creates subtasks.

### Ending at once

A blank or spaces-only line does nothing. Escape in the Focus field closes it. Escape in the task editor's field closes the whole dialog and loses pending lines.

### Becoming extended

Adding is a single step. For an existing task, the subtask is created on this device at once and the write is queued. If the write is refused later, the error note shows but the line stays in the dialog's list until the dialog is reopened. Not confirmed. For a new task the line is shown with a disabled check box and made only when the task is saved.

### While extended

- **The list.** It loads from the server when the dialog opens, in the order the server gives (position, then creation time). Subtasks added now go at the end. If the server cannot be reached, the list stays empty and shows only subtasks added since.
- **Check box.** Completes or reopens the subtask. Completing a subtask does not complete the parent. Completing the last open subtask does not complete the parent in the task editor.
- **"x" button** (label "Remove <title>") removes the subtask with no confirmation.
- **Pending lines** (new task only) can be removed with their "x" and have no check box that works.
- **Focus.** Clicking a row or its check button completes or reopens the subtask. Checking off the last open subtask finishes the focus session as done and completes the task ([complete, pause and reopen](complete-pause-and-reopen.md)). Focus has no remove.

### Finishing

Saving a new task creates the task first, then each pending line as a subtask of it, in order. Closing without saving drops the pending lines. For an existing task, subtasks have already been saved one by one and Save does not resend them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New task | Lines are held until Save. | No effect. |
| Existing task | Lines are created at once. | Same. |
| Focus screen | Add and check; no remove. | Last check finishes the session. |
| Parent is done | Subtasks can still be added and checked. | No effect. |
| Offline | Add, check and remove are queued; the list of existing subtasks does not load. | Same. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the task editor; subtasks already made stay. | Pending lines of a new task are lost. In Focus, closes the field. |
| Click outside | Same as Escape. | Same. |
| Navigate away | Cannot happen; the dialog is modal. | Same. |
| Switch workspace | Not confirmed. | Not confirmed. |
| Window hidden or closed | Nothing to keep. | Pending lines are lost; made subtasks are kept. |
| Server unreachable | The existing list does not load. | Add, check and remove work and are queued. |
| Signed out | The app returns to sign-in. | Queued writes are lost. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The list is as loaded when the dialog opened. | Changes made elsewhere do not show until reopened. |
| Deleted elsewhere | A parent deleted elsewhere shows "This task was deleted." | A subtask deleted elsewhere stays in the list until reopened. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can add, complete and remove subtasks. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks are not encrypted.

**Offline and sync.** Each action is one queued write. A subtask made offline gets a local id until accepted; its parent must already be accepted, because the write carries the parent id and is held behind the parent's create ([records and sync](../foundations/records-and-sync.md)). Subtasks are not kept in the device's task list, so they do not show at all until the dialog loads them from the server.

**Other devices and members.** Other devices do not see subtasks anywhere except in an editor or Focus opened after the change.

**History and undo.** No undo.

**Containers.** A subtask does not take its parent's project. It has none unless set through the API.

**Archived and locked state.** No interaction.

**Workspace folder.** Subtasks are not written to the task list files. Not confirmed.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The API's task show answer and the MCP tool "tasks_get" include the subtasks. The AI and MCP can create a subtask by giving a parent.

**Notifications and webhooks.** A subtask fires the same events as any task, such as `task.created` and `task.completed`.

**Preferences.** No preference applies.

## Edge cases

- **Count.** No screen shows "2 of 5" for a task's subtasks.
- **Depth.** The editor offers subtasks only for root tasks. The server accepts a parent that is itself a subtask; nothing shows such nesting.
- **Recurring parent.** Completing it makes the next occurrence without copying subtasks ([recurrence](recurrence.md)).
- **Completing the parent** leaves its subtasks open.
- **A subtask in another account's task** is refused by the server.
- **Reopened subtask.** Shows as open again; its status on the server is the same as a new subtask.

## Open questions and verification

- **Looks like a bug (low): subtasks of a recurring task are lost** when it repeats, so checklist items must be re-added each time. Product question: should they be copied, reset to open?
- **Looks like a bug (low): a refused add leaves the line in the list** until the dialog is reopened.
- **Product question:** should a parent show how many subtasks are done?
- Kept tests: `clients/app/test/task_editor.test.tsx` "edits an existing task with its subtasks". `clients/app/test/task_views.test.tsx` "renders every view with every root task and no subtasks". `test/models/tenant_isolation_test.rb` "a subtask cannot belong to a parent in another account". No kept test covers Focus subtasks or pending lines of a new task.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
