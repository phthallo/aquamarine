# Recurrence

## Summary

A task can repeat every day, every weekday, every week or every month. The repeat is a setting on the task, chosen in the task editor's "Repeat" field ([task editor](task-editor.md)) or read from the title ([title parsing](title-parsing.md)). A repeating task is one task at a time. When the user completes it, the server makes a new open task for the next date; the completed one stays done as a record. There is no series, no list of future occurrences and no "end repeat" date.

## The simple case

"Water plants" repeats every week and is due Tuesday 3 November. The user ticks it on Thursday. It is done. After the next sync a new "Water plants" appears, open, due Tuesday 10 November, with the same notes, project, priority, length, tags and repeat.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NotRepeating
    NotRepeating --> Repeating: "Repeat" set to a rule, saved (commit)
    Repeating --> NotRepeating: "Does not repeat", saved (commit)
    Repeating --> Repeating: complete: this task done, next one made on the server
    NotRepeating --> NotRepeating: complete: nothing is made
```

### Starting

- **The "Repeat" field** in the task editor has "Does not repeat", "Every day", "Every weekday", "Every week", "Every month", "Every year" and "Custom…". "Custom…" shows the same form as an event's repeat: how often, every how many, on which weekdays for a weekly rule, and an end ("Never" or "On a date"; a task can't end after a count). A task with a rule that isn't one of the words opens on "Custom…". It saves with the task like any field.
- **"Count from completion".** A checkbox under "Repeat", shown once a rule is chosen. With it on, the next occurrence counts from the day the task was completed. A fixed schedule, the default, counts from the due date as below. The next occurrence keeps the setting.
- **The title.** A phrase such as "every monday" or "daily" in a typed title sets the field ([title parsing](title-parsing.md)).
- **Capture.** A captured line is read the same way ([unscheduled tasks](inbox.md)).
- **The API.** `recurrence` takes "daily", "weekdays", "weekly", "monthly" or "yearly", or a rule as events take it (`FREQ`, `INTERVAL`, weekly `BYDAY`, `UNTIL`) without `COUNT`; an empty value clears it. A rule's next date counts from the date it repeats from. A monthly or yearly one falls on the month's last day when the month lacks its day, and goes back to its day after, as "monthly" does. The AI and MCP clients cannot set it. Not confirmed for MCP.

### Ending at once

Choosing the value the task already has changes nothing.

### Becoming extended

Setting a rule does nothing visible by itself. No card or row shows that a task repeats: there is no icon and no label outside the task editor. Not confirmed for widgets from extensions.

### While extended

The rule waits on the task. Editing the due date, the scheduled time or anything else keeps it. Removing the rule means the next completion makes nothing.

### Finishing

Completing the task by any route (check button, task editor, Kanban "Done", Focus, API, AI) makes the next occurrence on the server in the same step as the completion. If making it fails, the completion fails too. The new task:

- takes the title, notes, project, priority, tags and repeat rule of the completed one;
- takes the length the task had before a focus session resized it, or the length set by hand since ([focus sessions](../focus/focus-sessions.md));
- is due on the next date, counted from the day of completion when "Count from completion" is on, and otherwise from the completed task's due date; if it has none, from the day it was scheduled; if neither, from today;
- keeps the clock time of the scheduled time, moved to the new date, if it was scheduled, or the time it had before [Move later](../today/today-dashboard.md#move-later) moved this occurrence alone; otherwise stays unscheduled ([unscheduled tasks](inbox.md));
- gets a copy of each subtask, open again, with its title, notes, priority, length, project and position ([subtasks](subtasks.md));
- does not take the location, category, page, linked records, paused state or board column.

The next date: "Every day" adds one day. "Every weekday" adds one day and then skips Saturday and Sunday. "Every week" adds seven days. "Every month" falls on the same day of the next month, or on that month's last day when it is shorter. The task remembers the day it started on, so a rule from the 31st returns to the 31st after a short month.

The new task reaches the device with the next sync ([records and sync](../foundations/records-and-sync.md)). Completing offline makes nothing until the write is accepted.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Task has a due date | Next date counts from it. | No effect. |
| Task only scheduled | Next date counts from the scheduled day, and the new task gets that due date too. | No effect. |
| Task has neither | Next date counts from today, and the new task gets a due date. | No effect. |
| Completed late | The next date is counted from the old due date, so it can be in the past. With "Count from completion" on, it is counted from the completion day. | No effect. |
| Offline | The rule saves locally; the next occurrence appears after sync. | Same. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | In the task editor, closes it, after "Discard changes?" when a field was edited, and discards a changed rule. | Same. |
| Click outside | Same. | Same. |
| Navigate away | Cannot happen; the dialog is modal. | Same. |
| Switch workspace | Not confirmed. | Not confirmed. |
| Window hidden or closed | An unsaved rule is lost. | A queued completion is kept and makes the next occurrence when it is sent. |
| Server unreachable | The rule saves locally. | The completion shows at once and the next occurrence waits for the server. |
| Signed out | The app returns to sign-in. | A queued completion is kept on this device and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The rule the server has is used at completion. | Same. A rule changed elsewhere applies even if this device shows the old one. |
| Deleted elsewhere | The task is gone. | A completion for it is refused and nothing is made. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can set a rule and complete the task. An API token needs a scope that writes tasks.

**Encryption.** No interaction.

**Offline and sync.** The new task is made by the server, not the device; the device receives it from the change feed ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** All see the new task within 30 seconds of the completion being accepted.

**History and undo.** No undo from the check button: the "Task done" note has no "Undo" for a repeating task. Reopening it does take back the occurrence completing made, unless that one was edited (see Edge cases). The AI's undo of a completion removes the occurrence it made, with the subtasks copied to it. It is refused when the occurrence or one of those subtasks was changed since, or a subtask was added ([proposed actions](../ai/proposed-actions.md)).

**Containers.** The new task stays in the same project.

**Archived and locked state.** The new task keeps an archived project.

**Workspace folder.** The new task shows in `Tasks/Unscheduled.md` or `Tasks/Planned.md` after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Calendar events from extensions can repeat "yearly"; that is a separate setting on events, not tasks ([calendar events](../calendar/calendar-events.md)).

**AI and MCP.** They can complete a repeating task and get the next occurrence. They cannot change the rule through the AI.

**Notifications and webhooks.** The completion fires `task.completed`. The new task is a create and may fire `task.created`. Not confirmed.

**Preferences.** The workspace time zone decides what "today" means when there are no dates. "Default task length" applies to a task with no length.

## Edge cases

- A repeating task has one time. A task with [several times](task-editor.md#several-times) can't be made to repeat.

- **Month ends.** A task repeating monthly from 31 January is due 28 February (29 in a leap year), then 31 March. It keeps the 31st.
- **A weekly task due on a day it cannot be done** is not skipped; the date moves strictly by the rule.
- **Completing twice.** Completing a task that is already done changes nothing and makes no second occurrence: the server locks the row and returns the task as it is ([complete, pause and reopen](complete-pause-and-reopen.md)).
- **Reopening** the completed task deletes the occurrence its completion made, with that occurrence's subtasks, as long as nobody has changed it since: it is still open, neither it nor a subtask was edited, and no subtask was added. Otherwise both stay open. A tag change alone does not count as an edit. Occurrences made before this rule (no `spawned_from_id`) always stay. A reopen by the AI or MCP tool `tasks_reopen` leaves the occurrence, because undoing that reopen restores only the task's own fields.
- **Past dates.** A long-overdue weekly task makes an occurrence that is still overdue.
- **Subtasks** are copied, open again ([subtasks](subtasks.md)).
- **Kanban.** The new task starts in "Backlog".

## Open questions and verification

- **Looks like a bug (low): a late completion makes an occurrence that is already overdue** unless "Count from completion" is on. The next date counts from the old due date, so a weekly task completed two weeks late is due a week ago.
- **Product question:** should a repeating task be marked in lists?
- **Product question:** should location, category and subtasks carry to the next occurrence?
- Kept tests: contract cases `tasks/complete-and-reopen`, `tasks/repeat-from-completion` and `tasks/repeat-moved-once` (the clock time of the next occurrence). No kept test covers the monthly day, a late completion or completing a done task twice.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
