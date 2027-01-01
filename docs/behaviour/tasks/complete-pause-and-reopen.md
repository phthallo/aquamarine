# Complete, pause and reopen

## Summary

A task is open or closed. A closed task is done or won't do. Completing marks it done, with the time it was completed. "Won't do" closes it without finishing it: it leaves every open list as a done task does, but it never counts as finished. Reopening puts a closed task back among the open ones. Pausing sets an open task aside without finishing it; resuming takes the pause off. Deleting removes the task, and its subtasks, for good.

Completing and reopening are one click on the check button at the left of a task row or card, or Space or X on a focused row, or the "Done" and "Reopen" buttons in the task editor ([task editor](task-editor.md)). Pausing and deleting are only in the task editor. Dragging a card into or out of Kanban's "Done" column also completes or reopens ([drag tasks](drag-tasks.md)). A task that repeats makes its next occurrence when it is completed ([recurrence](recurrence.md)).

## The simple case

The user clicks the check button on "Pack" in the Today list. The button fills, the row dims, and the task leaves the open lists at once. In the background the write is sent ([records and sync](../foundations/records-and-sync.md)). When the server accepts it, nothing visible changes. They click the same button again: the task is back among the open tasks.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Open
    Open --> Done: check button, Space or X, "Done", or drop on Done (commit)
    Done --> Open: check button, Space or X, "Reopen", or drop out of Done (commit)
    Open --> Paused: "Pause" (commit)
    Paused --> Open: "Resume", or a focus session starts on it (commit)
    Paused --> Done: completing clears the pause
    Open --> WontDo: "Won't do" (commit)
    WontDo --> Open: check button, Space or X, or "Reopen" (commit)
    Open --> Gone: "Delete" then the confirmation's "Delete"
    Open --> Open: "Delete" then Cancel, Escape or click outside (discard)
    Gone --> [*]
```

### Starting

- **Complete or reopen.** Click the round check button on a row or card. A task row has the label "Done" for an open task and "Reopen" for a done one. On a row focused with the arrow keys or J and K, Space or X presses it ([actions and input](../foundations/actions-and-input.md#starting)). Rows are in Today, task lists, search results, the tag screen and task widgets. In a task view (Lists, a project, a task widget) a row just completed with the pointer stays where it was, ticked and struck through, until the pointer leaves the view or 1.5 seconds pass, and only then moves to "Done"; so the next row does not slide under the pointer and take a quick second click. Clicking its check button again in that time reopens it. The arrow keys, J, K and F skip a row held this way. A row completed with Space or X moves to "Done" at once, and Down or J goes on to the next open row.
- **The task editor.** "Done" completes and "Reopen" reopens. "Pause" and "Resume" pause and resume. "Delete" starts a delete. Each closes the dialog when it works.
- **Won't do.** "Won't do" is in the task editor's "More actions" menu, a task row's context menu, the bar shown while several tasks are selected ([multi-select](multi-select.md)), and the command palette as "Mark as won't do" for the task row that had focus before the palette opened. It is offered only for an open task.
- **Another day.** The context menu of an open task has "Tomorrow" and "Pick a day" under "Mark done" ([give it another day](#another-day)). "Tomorrow" is left out for a task that is on tomorrow already.
- **Focus.** Finishing a focus session as done completes its task. Checking the last subtask in Focus completes the task too, unless another of its times is ahead ([focus sessions](../focus/focus-sessions.md)).

### Ending at once

"Delete" opens a confirmation. Cancel, Escape or a click outside closes it and changes nothing. Every other control acts without asking.

### Becoming extended

Complete, reopen, pause and resume are single writes with no extended phase. The delete confirmation is the only wait: the task editor stays open behind it until the user answers.

### While extended

In the confirmation, the "Delete" button has the keyboard. The text reads "Delete “<title>”?" with "Its subtasks are deleted too." under it, and the buttons "Delete" and "Cancel".

### Finishing

**Complete a blocked task.** When the task has an open task in its Blocked by, the check button, Space or X, "Done" in the editor and "Mark done" do not complete it. They show the note "Blocked by <title>" ("Blocked by <title> +N" for more than one) with a "Done anyway" button, which completes it as below. Dropping it on Done and ticking a subtask complete it without asking ([task editor](task-editor.md#blocked-by)).

**Complete.** The task is marked done on this device at once, with the current time as completed time. One write is queued. When the server accepts it:

- the task is done, its completed time is set, any pause is cleared, and in Kanban it is in the "Done" column;
- if the task repeats, a new task for the next date exists; it reaches this device with the next sync ([recurrence](recurrence.md));
- any waiting integration is told.

**One of several times.** On a task with [several times](task-editor.md#several-times), the tick of a calendar block or of a row on Today, and "Done" on the Now card and in Focus, tick that time only while another is still ahead. The button reads "Done for today", or "Done for now" when the next one is later the same day, and so does the note, which has "Undo"; for a time on another day the note reads "Done for Sun 17". With no other time ahead they finish the task. The task's check in Lists and in its editor finishes all of it: its times after that day leave the calendar, and reopening brings them back.

**Reopen.** The task is marked open on this device at once. When the server accepts it, a task with a scheduled time becomes planned and one without becomes unscheduled ([unscheduled tasks](inbox.md)). Its completed time is cleared. In Kanban a task from "Done" returns to "Doing". This device makes the same planned-or-unscheduled choice at once, before the answer arrives. Reopening a repeating task also deletes the occurrence its completion made, unless that occurrence was changed since ([recurrence](recurrence.md)).

**Won't do.** The task is marked won't do on this device at once and one write is queued. When the server accepts it, the task is closed with no completed time and any pause is cleared; in Kanban it is in the "Done" column. It leaves Today, the timeline, overdue, the open task lists, Needs you, Autoplan and Replan, close-out and the agents, as a done task does. It does not count as finished: it is left out of estimates and durations, the "How long did it take?" question and done counts in reports, and a won't-do subtask counts in neither number of its parent's subtask count. A repeating task skips this occurrence: its next occurrence is made as for a completion ([recurrence](recurrence.md)). Being blocked does not stop it. A row shows a muted cross in place of the check and a struck, muted title. Where a list shows done tasks ("Done" in the task filters, the List's Done group, Kanban's Done column), won't-do tasks show with them. In the workspace folder it is a ticked line in `Tasks/Done.md`. The note "Marked as won't do" offers "Undo" for 8 seconds, except for a repeating task; "Undo" reopens it. Reopening, by its check button or "Reopen", works as for a done task.

<a id="another-day"></a>**Give it another day.** "Tomorrow" moves the task to the workspace's tomorrow. "Pick a day" opens a small form where the menu was, with the task's title, its day and "Move"; Escape or a click outside closes it and changes nothing. A task with a time keeps its clock time on the new day, and one without gets the day as its due date. A due date before the new day moves there too, as with "Tomorrow" on Today's [Overdue card](../today/today-dashboard.md#question-chip), and one on or after it stays. The note reads "Due tomorrow" when the due date changed and "Moved to tomorrow" when only the time did, with the day's name for another day, and has "Undo". Unlike the card, which takes the old time off a task that doesn't repeat, the menu keeps it. For a task that repeats, this occurrence moves and the rule stays; the next one counts from its due date ([recurrence](recurrence.md)). Of a task with [several times](task-editor.md#several-times), the time of the block or row pressed moves, and in Lists the next one.

**Pause and resume.** The task gets or loses a paused time. Nothing else about it changes: it stays in the same lists, with the same dates. The task has no marker in task lists. The task editor's button changes between "Pause" and "Resume", and the Focus screen says "Paused" for it and offers "Resume". A done task has no "Pause" button; completing a paused task clears the pause. Starting a focus session on a paused task resumes it.

**Delete.** After the user confirms, the task and its subtasks are removed from this device at once and one write is queued. When the server accepts it, the task, its subtasks, its calendar events and its links are gone, and focus sessions that used it stay without the task. A task that was created on this device and never sent is simply forgotten with its queued writes.

If the server refuses any of these, the task goes back to the server's version and an error note shows for 6 seconds ([records and sync](../foundations/records-and-sync.md#finishing)). A delete refused because the task is already gone from the server just leaves it gone.

Completing a task with its check button or with "Done" in the task editor shows the note "Task done" with an "Undo" button for 8 seconds. "Undo" reopens the task, the same as "Reopen". A repeating task gets no "Undo" ([recurrence](recurrence.md)). Subtask check boxes and dragging a card to the Done column show no note. Pause, resume and delete have no undo; to undo a delete, make the task again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Check button vs Space or X | Same effect. | Not applicable. |
| Task has subtasks | Completing the task does not complete its subtasks ([subtasks](subtasks.md)). Deleting deletes them. | No effect. |
| Task repeats | Completing also makes the next occurrence. Reopening deletes it while it is unchanged. | No effect. |
| Task is paused | Completing clears the pause. | No effect. |
| Task created offline, not yet sent | Complete, reopen and pause are queued behind its create. Delete forgets it. | Same. |
| Offline | Same; changes wait in the outbox. | Same. |
| Narrow window | Same. | No effect. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | In the task editor, closes it. On a focused row, leaves the list. Nothing changes. | In the delete confirmation, means Cancel. |
| Click outside | No effect on the task. | In the delete confirmation, means Cancel. |
| Navigate away | A write already made continues. | The confirmation is modal; the task editor stays until answered. |
| Switch workspace | A write being sent may still land; its answer is ignored. | The confirmation and dialog go with the screen. Writes still queued are lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | The queued write is kept on this device and sent next time. | A pending confirmation is gone and nothing is deleted. |
| Server unreachable | The change shows at once and waits in the outbox. | Same. |
| Signed out | The app returns to sign-in; queued changes are lost. | Same. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | A task done elsewhere appears done within 30 seconds. | A button pressed on the stale card sends its write anyway. See Open questions. |
| Deleted elsewhere | The row disappears. | A write for a task the server no longer has is refused and the task stays gone. |
| Input changes | No effect. | No effect. |

After any of these the user is on the same screen with the task in the state the last accepted action left it in.

## Interactions with other systems

**Permissions.** Any member can complete, reopen, pause or delete any task. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks are plaintext on the server ([privacy model](../../privacy-model.md)).

**Offline and sync.** Each action is one queued write, sent in order ([records and sync](../foundations/records-and-sync.md)). The next occurrence of a repeating task appears only after the server has accepted the completion.

**Other devices and members.** They see the change within 30 seconds. A device with a write waiting for the same task keeps its own version until it is answered.

**History and undo.** Completing with the check button or "Done" offers "Undo" for 8 seconds, except for a repeating task. It reopens the task and puts it back in the Kanban column it was in. If the task was closed another way or reopened since, here or on another device, undo changes nothing and says so, and so does redo when the task is no longer as the undo left it ([drag tasks](drag-tasks.md)). "Undo all", for tasks done within 2 seconds of each other, leaves such a task out and undoes the others. Pause, resume, reopen and delete have no undo. The AI and MCP clients can complete and reopen tasks and the AI offers undo for its own changes ([proposed actions](../ai/proposed-actions.md)).

**Containers.** Completing leaves the task in its project. Deleting a task changes the open count on its project's tab ([projects](projects.md)).

**Archived and locked state.** A done task is not archived; it stays in the workspace and shows in lists that include done tasks ([task filters](task-filters.md)).

**Workspace folder.** On the desktop app a done task moves to `Tasks/Done.md` after the next sync. A line deleted from a task list file in the folder deletes the task ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** No interaction, except extensions that read tasks seeing the new state.

**AI and MCP.** Their completions, reopens and deletes arrive through the change feed. `tasks_update` with `status: "wont_do"` closes a task as won't do, as `POST /tasks/:id/wont_do` and a `PATCH` with that status do; `tasks_reopen` reopens it.

**Notifications and webhooks.** Completing fires `task.completed`. Reopening fires `task.updated`. Deleting fires nothing. A completed task that was captured from Slack gets a reply in its thread, and a task pushed to Google Calendar or Todoist is updated or removed there ([integrations](../external/integrations.md)).

**Preferences.** No preference changes these actions.

## Edge cases

- **Completing twice.** Completing a task that is already done on the server changes nothing. The server locks the row and returns the task as it is, so a repeating task gets no second occurrence ([recurrence](recurrence.md)).
- **Quick toggling.** Complete then reopen then complete sends three writes in order.
- **Subtasks have a check box only in the task editor and Focus,** not in lists ([subtasks](subtasks.md)).
- **Kanban.** A done task is always in the "Done" column. Reopening from the check button moves it to "Doing".
- **Completed time.** The server sets it; the time shown right after pressing is this device's clock.
- **A task paused for a long time** is unchanged in every list. Pause is a flag for Focus ([focus sessions](../focus/focus-sessions.md)).

## Open questions and verification

- **Product question:** should paused tasks be marked in task lists?
- Kept tests: contract cases `tasks/wont-do`, `mcp/tasks-blocked-and-snoozed`, `tasks/complete-and-reopen`, `tasks/pause-and-resume`, `tasks/unschedule` and `tasks/reorder`. `clients/app/test/task_editor.test.tsx` "asks before deleting and resolves once the task is gone". `clients/app/test/store.test.js` "shows a reopened task with a time as planned before the server answers". `clients/app/test/task_drop.test.ts` "keeps a task marked done, then won't do elsewhere when the first is undone", and the same for won't do then done, and done then reopened; "redoes a completion only while the task is as the undo left it"; "leaves out a task marked won't do since when tasks done in quick succession are undone and redone". No kept test covers pausing in the client, the reopen-to-"Doing" rule in Kanban or the delete of a task that was never sent.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
