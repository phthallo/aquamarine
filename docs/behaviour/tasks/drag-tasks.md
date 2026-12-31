# Drag tasks

## Summary

A task can be dragged and dropped to change one thing about it: its day, project, board column, priority, scheduled time or place on screen. What a drop does depends on where the task is dropped, not on where it started. Cards in the task views ([task views](task-views.md)), task rows and calendar blocks (in Today's timeline and cards, search results, tag screens, task widgets and the calendar) all use the app's pointer drag: a mouse starts it after 5 px of movement, a finger or pen after a 400 ms hold ([drag and drop](../foundations/drag-and-drop.md)). In Today's timeline the Now row's title, planned tasks and the tasks in an open row of free time or "Without a time" can be dragged.

All of them can be dropped on the same places outside the task views: the sidebar's Today entry and, when shown, its Unscheduled link, Lists' "Unscheduled" and project tabs, a calendar day column, and the edge of a pane. A task view's places take only the view's own tasks. Cards reorder by drag in Kanban columns and in List groups other than "Done" (also when the List is filtered to a project): while the drag is over the column or group, a gap the height of the dragged card opens where it would land; a card dropped there goes there, and the new order of that column or group is queued as one "reorder tasks" write. "Move up" and "Move down" in a card's menu do the same one place at a time ([drag and drop](../foundations/drag-and-drop.md#without-dragging)). A List group takes only its own cards. List groups sort by day first, so the order shows among tasks on the same day and among tasks with no date.

## The simple case

The user drags a card from the "Backlog" column of Kanban to "Doing". As the pointer enters "Doing", its cards move apart where the card would land. They let go. The card is in "Doing" at once and the change is sent to the server in the background ([records and sync](../foundations/records-and-sync.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Pressed: press on a card, row or block
    Pressed --> Idle: release (a click)
    Pressed --> Dragging: card moves; row or block moves 5 px
    Dragging --> Dropped: release over a target that accepts
    Dragging --> Idle: release elsewhere, Escape, pointer cancelled (discard)
    Dropped --> Idle: change saved locally and queued (commit)
```

### Starting

- **A card in a task view** is draggable when the view can move cards, which is true on the Lists screen and in a task list widget. It starts like a task row.
- **A task row or calendar block**: a left-button press on the row or block, then a move of 5 px. A press on a text field, close button or the check button does not start a drag. A press that stays under 5 px is a click and opens the task ([actions and input](../foundations/actions-and-input.md)).
- **The "next up" card** on Today is dragged the same way.

A task with [several times](task-editor.md#several-times) moves the time of the calendar block or the row of Today that is dragged; from anywhere else, its next time. The others stay.

A drag of a task that is already done from a row does nothing when dropped on a day, project, "Unscheduled" or calendar slot. Cards in Kanban can be dragged when done.

### Ending at once

Releasing under the threshold is a click. Pressing a card and releasing without moving opens the task editor ([task editor](task-editor.md)). The click that ends a pointer drag is ignored, so the row does not also open.

### Becoming extended

Once the drag is under way a preview of the task's title follows the pointer; on touch, a card or row follows the finger itself ([drag and drop](../foundations/drag-and-drop.md#becoming-extended)). Places that accept a task are marked as the pointer passes over them: a gap in a Kanban column or List group, a tinted column or day in other views, the sidebar entry, a project's tab, a time range in the calendar, or the edge of a pane. Places that do not accept a task are not marked.

### While extended

- The pointer can go over any part of the window and over other panes. Only accepting places react.
- Escape ends the drag at once with nothing moved.
- Any other key is ignored.
- The rest of the app keeps running; tasks that change elsewhere redraw.

### Finishing

Releasing over a place that accepts the task makes the change, saves it on this device and queues one write (two for a card moved out of Kanban's "Done"). Releasing anywhere else changes nothing. The places and their effects:

| Drop place | Effect |
|---|---|
| Kanban column | Sets the board column. Dropping on "Done" completes the task; dropping a done task on another column reopens it and sets the column ([complete, pause and reopen](complete-pause-and-reopen.md)). The card goes where it was dropped among the column's cards: before the first card whose middle is below the pointer, otherwise last. |
| Grid column | Sets the project; "No project" clears it. |
| Planner day or Calendar view day | Moves the task to that day. A task with a scheduled time keeps its clock time (in the workspace time zone) and the due date moves too if it had one. A task without a scheduled time gets that due date. |
| Matrix cell | Sets the priority and day for the cell: "Important" cells raise the priority to at least medium, other cells lower it to at most low. "Urgent" cells move the task to today if its day is later than two days from today. Cells that are not urgent move an urgent task to a week from today. |
| Sidebar "Today" entry | A task without a scheduled time is due today. A scheduled task moves to today at the same clock time. |
| Lists' "Unscheduled" tab, sidebar "Unscheduled" link | A scheduled task is unscheduled; its due date stays. An unscheduled task is unchanged ([unscheduled tasks](inbox.md)). |
| A project's tab in Lists | Sets the project, unless it is that project already ([projects](projects.md)). |
| Calendar day column | Schedules the task at the quarter-hour slot under the pointer, keeping its length. The slot shows as a time range while hovering ([calendar events](../calendar/calendar-events.md)). |
| Edge or middle of a pane | Adds a task widget showing that task ([panes and widgets](../shell/panes-and-widgets.md)). Nothing about the task changes. |

Skyline, Stream and Workload accept no drops. List groups accept only their own cards, to reorder them. A card dropped on any other place in the window does nothing.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Card in a task view | Pointer drag, as a row. | No effect. |
| Row or block | Pointer drag with a 5 px threshold. | No effect. |
| Right click | Opens the context menu; never starts a drag. | No effect. |
| Done task | A row cannot be moved to a day, project, "Unscheduled" or slot. A Kanban card can. | No effect. |
| Task view cannot move cards | Cards are not draggable. | No effect. |
| Narrow window | Same; panes are shown one at a time ([narrow window](../shell/narrow-window.md)), so only the pane on screen can take a drop. Not confirmed. | No effect. |
| Offline | Same; the change is saved locally. | Same. |
| Encrypted workspace | Same. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A press without movement is unaffected. | Ends the drag with nothing moved. |
| Click outside | Not applicable: a click is not a drag. | A drag cannot meet a click. |
| Navigate away | A pending click opens before the new navigation. | The drag ends with the screen; nothing is moved. |
| Switch workspace | Nothing to keep. | The screen is rebuilt; the drag ends. A drop already made and still queued is kept on this device and sent when the same person is back in that workspace ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | The drag ends with nothing moved. A drop already made is kept. |
| Server unreachable | No effect on input. | The drop works and is queued. |
| Signed out | The app returns to sign-in. | The drag ends. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The card or row shows the new data. | A drag keeps its task; the drop writes over the other change. |
| Deleted elsewhere | The card or row disappears. | The drop has no task to move and does nothing visible. |
| Input changes | Not applicable. | The system cancelling the pointer ends a pointer drag with nothing moved. Any key other than Escape is ignored. |

The user is left on the same screen with the task where it was, or where the drop put it.

## Interactions with other systems

**Permissions.** Any member can move any task. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks are not encrypted.

**Offline and sync.** A drop is one queued write. See [records and sync](../foundations/records-and-sync.md).

**Other devices and members.** They see the new place within 30 seconds. A device with a write waiting for the same task keeps its own version.

**History and undo.** A move made in a task view (a column, group, day, cell or project), or a drop on the sidebar, a project's tab or a calendar slot, shows a notice with "Undo": "Moved <title> to Today" or "Unscheduled <title>" for the sidebar, "Moved <title> to <project>" for a project's tab, and "Moved <title>" for the rest. Ctrl+Z or Cmd+Z undoes it too: undo puts back the fields the move changed, completing or reopening the task as its column says. A "Won't do" card dragged out of Done goes back as won't do, not done. If one of those fields was edited since, here or on another device, undo changes nothing and says "This was edited after the change, so undo would lose that edit."; the next Ctrl+Z undoes the change before it. Redo refuses the same way with "This was edited after the undo, so redo would lose that edit." Completing, reopening or marking a task "Won't do" counts as an edit of its column. An edit of another field does not stop either. An edit on another device that has not synced to this one yet is not known here, so undo writes over it. A drop that changes nothing on the sidebar, a project's tab or a calendar slot shows nothing. A reorder and a drop on a pane have no undo.

**Containers.** Dropping on a project's tab moves the task between projects ([projects](projects.md)). Dropping on a pane creates a widget, not a move.

**Archived and locked state.** Archived projects have no tabs and cannot be dropped on.

**Workspace folder.** The task's list file in the workspace folder follows after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Extension views do not receive task drags. Not confirmed.

**AI and MCP.** The AI bar reads a dragged task as a reference to that task ([AI bar](../ai/ai-bar.md)).

**Notifications and webhooks.** Each accepted move fires `task.updated`, or `task.completed` for a drop on Kanban's "Done". A task moved into the calendar is pushed to a connected Google Calendar ([integrations](../external/integrations.md)).

**Preferences.** "Week starts" and "Clock" change how days read in the views. The "Double-click speed" preference does not affect drags.

## Edge cases

- **Dropping a task where it already is** (the same column, project or day) still sends a write in Kanban, Grid, Planner, the Calendar task view and Matrix. It changes nothing for the user.
- **Dragging out of "Done" in Kanban** reopens the task before moving it, in two writes.
- **A drag from Kanban to the "Unscheduled" tab** unschedules the task but does not change its column.
- **Dropping on a project's tab while the filter hides the task afterward** removes the card from view.

## Open questions and verification

- **Reordering has no undo.** Dragging a card back is another reorder.
- **Not confirmed:** Matrix drops on a done task.
- Kept tests in `clients/app/test/task_views.test.tsx`: "moves a due date, or a scheduled time keeping its clock time"; "completes on the Done column and reopens when leaving it"; "puts a card dropped between two cards of a Kanban column there, and a card from another column too"; "reorders a List group by drag and takes no cards from other groups". `clients/app/test/record_menu.test.tsx` "moves a task up or down its List group in place of a drag, and offers no move the group's day order would undo". Contract case `tasks/reorder`. The calendar drag-to-slot test belongs to [calendar events](../calendar/calendar-events.md). `clients/app/test/task_drop.test.ts` "undoes and redoes a task's drop on Today, leaving the move before it", and the same on Unscheduled, a project and a calendar slot; "adds nothing to undo for a task dropped on Today when it is there already"; "keeps a task done when its drop on Unscheduled is undone after it was ticked off"; "undoes the drop of a task that the server only then took"; "keeps a newer edit of the field a drop changed, and undoes the change before it next"; "undoes a drop when only another field was edited since"; "keeps an edit made after an undo when that is redone"; "puts a card marked done back in its column, then where it was dragged from", and the same for won't do and for a selection; "keeps a card done when its drag is undone after it was ticked off"; "keeps a card marked won't do since, when its drag to Done is undone or redone"; "puts a won't-do card dragged out of Done back as won't do"; "reopens a card made offline when its drag to Done is undone". `clients/app/test/calendar_screen.test.tsx` "asks for a week once for a drop on the sidebar, its undo, and a sync that brings many tasks", and the same for three days in a picked timezone. No kept test covers the drag onto the sidebar or a project's tab itself, or the pane and Matrix drops.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
