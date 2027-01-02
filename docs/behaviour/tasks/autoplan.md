# Autoplan

## Summary

Autoplan gives a scheduled time to the tasks that have none. The user presses "Autoplan"; the server walks the open tasks that are not scheduled, highest priority first, and puts each one in the earliest free gap of the work window on the days asked for. It is a fixed rule, not a language model. Nothing is saved at first: the user sees the proposed blocks as one set of changes, unticks the ones they don't want, and accepts the rest. Right after accepting, the status note offers "Undo", which takes the whole set back; each accepted task stops being unscheduled ([unscheduled tasks](inbox.md)).

## The simple case

On Today, the user presses "Autoplan" in the header menu. A dialog titled "Autoplan" shows one set of changes headed "Plan 3 tasks", with "Plan 3" and "Dismiss" beside the heading. Under it are three blocks, each with a tick, its time range and the task title, and under them "Left for later" with a task that did not fit and why. The user unticks one block; the button now reads "Plan 2". They press it. A note shows "Planned 2 tasks". Two tasks that were unscheduled now have blocks on today's timeline, one after another from the current time rounded up to 5 minutes, each with a 5 minute gap after the one before. The Unscheduled count on Today drops by two.

On the Calendar, the same press draws the proposed blocks dashed over the grid instead, with events and existing blocks still solid. One line above the grid shows "3 blocks 1 left for later ▸", "Cancel" and "Add 3 blocks"; pressing "1 left for later" opens the list of what did not fit and why. Clicking a dashed block drops it (it fades and its title is struck through); clicking it again puts it back.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Previewing: "Autoplan" pressed (preview asked of the server)
    Previewing --> Reviewing: server answers with the proposed blocks
    Previewing --> Failed: server cannot be reached or refuses (error note)
    Reviewing --> Idle: Cancel, Escape, or the Calendar range changes
    Reviewing --> Planning: "Add N blocks" pressed (commit)
    Planning --> Done: server answers, tasks reloaded, note shown
    Planning --> Failed: server cannot be reached or refuses (error note)
    Done --> [*]
    Failed --> [*]
```

### Starting

"Autoplan" is a button in three places. Each asks for a different range of days:

- **Today.** The header menu entry "Autoplan" plans the date Today is showing. Tooltip: "Schedule unscheduled tasks into today's free time".
- **Tasks.** The header menu entry "Autoplan" plans today only. Same tooltip.
- **Calendar.** The "Autoplan" button, or the menu entry of the same name on a narrow window, plans every day the calendar shows, up to 31 days. Tooltip: "Schedule unscheduled tasks into the free time of the days shown".

There is no keyboard shortcut and no palette entry. Offline, the button is disabled and its tooltip reads "Autoplan needs the server".

### Ending at once

If no open task is unscheduled, the note reads "Nothing left to plan." and nothing opens. If there are tasks but none fits, the preview opens with "No task fits the free time." (on Today and Tasks, with a "Close" button instead of "Add") and the "Left for later" list. If every day asked for is over, the preview shows only "These days are over. Nothing to plan." with "Add blocks" disabled.

### The preview

The server works out the plan by the rules under Finishing and answers without saving anything. Each task it could not place is listed under "Left for later" with its length and a reason: "longer than work hours" when it is longer than the work window, "no free gap that long" when the days asked for have no gap that size, "no room before its due date" when no day up to its due date has a gap that size, "overdue, so it can only go on today" when it is already past due, or "no room before a task it blocks" when no gap that size ends before a task it blocks starts, or "in your hours without AI scheduling" when those hours cover the work hours of every day asked for. When any task is left out for its due date, a warning note reads "1 task didn't fit before its due date" or "N tasks didn't fit before their due date", or only "N tasks didn't fit" when one of them is overdue. In the dialog only the first three are shown, then "N more"; on the Calendar the list stays closed until "N left for later" is pressed.

On Today and Tasks the preview is a dialog holding one set of changes, the same card the AI's proposed changes use ([proposed actions](../ai/proposed-actions.md)). Each block has a tick when there are two or more. "Plan 3" accepts the ticked blocks and counts them, and it is disabled when none are ticked. With one block it reads "Plan". It is the dialog's one filled button; "Dismiss" is plain. "Dismiss" closes the dialog and saves nothing. Every block is listed in the dialog, however many there are, and the list scrolls. On the Calendar the blocks are dashed over the grid; each is a button that can be reached by Tab and toggled with Enter or Space. "Add N blocks" counts the blocks still kept and is disabled when none are. While the Calendar asks for a preview, its "Autoplan" button is disabled.

### Becoming extended

Accepting (or "Add N blocks" on the Calendar) sends each kept block's task and previewed time to the server. The server saves each one at that time if the time is still free, and plans the others again among the kept tasks only (see Edge cases). In the dialog the button is disabled while the request runs.

### While extended

The user can keep working. Edits made while the request runs may not be in what the server sees. The server does not wait for writes still queued on this device ([records and sync](../foundations/records-and-sync.md)).

### Finishing

The server answers with the number of tasks it placed. The device then fetches all tasks and the Today data again and replaces what it has. Not confirmed how a change still waiting in the outbox for one of these tasks is kept. The note reads "Planned 1 task" or "Planned N tasks", or, when fewer were placed than were kept, "Planned X of N tasks. The free time changed since the preview." When all were placed but some had to move, it reads "Planned N tasks. M moved because the previewed time was taken." The preview closes and the Calendar reloads.

The rules, per request:

1. The days are the range asked for, cut to 31 days. A day before today is skipped, and so is a day that is not one of the workspace's "Work days". If every day is in the past, nothing is planned and no task is listed as left over. If the range has days but none is a work day, every task is left out with "none of these days is a work day".
2. The tasks are the open tasks with no scheduled time and no parent, in the order: highest priority, then earliest due date (tasks without one last), then list position. From the Tasks screen, only the tasks the active filter shows are planned; Today and Calendar plan every task. Projects and tags do not narrow them. Paused tasks are included. A task with an open blocker that has no time yet is left out, and so is a task snoozed past the last day of the range ([task editor](task-editor.md#snooze)). A task whose open blockers all have a time is planned, no earlier than the end of the last of them.
3. Each task takes its length from the task, or else from its estimate from similar done tasks ([estimates](task-editor.md#estimates)), or else from "Default task length" (30 minutes unless changed). With "Use the time tasks really take" on, a length the person set is scaled by how long their tasks really take ([how long tasks really take](task-editor.md#how-long-tasks-really-take)).
4. For each task, in that order, the server tries the days from the first and takes the first day with a gap long enough. On a day, the gap is searched from a point that starts at the work start, or today at the current time rounded up to 5 minutes if that is later, and moves forward only. It skips over anything already on that day: scheduled tasks (done ones too) and calendar events that are not linked to a task, except one finished with ["Done" on Today](../today/today-dashboard.md#event-done). An all-day event takes the whole of each day it names, whatever its timezone. Routines do not block.
5. After a task is placed, the point on that day moves to the end of the task plus 5 minutes. After a clash, it moves to the end of the clashing item plus 5 minutes.
6. A task that fits on no day is left unscheduled, is not counted, and is listed under "Left for later". Tasks with the same priority, due date and position are taken in a fixed order, so the same data always gives the same plan.
7. A placed task gets the scheduled time, becomes planned and keeps its due date. Its length is saved on it, so a task without a length now has its estimate or the default length.
> Technical note: the order and the placing in steps 2 and 4 to 9 are `schedule` in `crates/aquamarine-core/src/schedule.rs`; the server loads the days and tasks and calls it. Its gap search is `free_slot` in `crates/aquamarine-core/src/plan.rs`, which Today also uses through WebAssembly for its free time.

8. A task with a due date is never placed on a day after it. An overdue task can only be placed today, when today is in the range. A task that has no gap on those days is left out with "no room before its due date", or "overdue, so it can only go on today".
9. A task that blocks an open task with a time still to come is placed so it ends before that task starts, or left out with "no room before a task it blocks".
10. Last, a long task goes into the member's best hours ([below](#best-hours)).

The work window is the "Work start" and "Work end" preferences in the workspace time zone (09:00 to 17:00 unless changed). Only the days in the preference "Work days" are planned: a Saturday is skipped unless it is a work day.

The hours that the member set in "AI doesn't schedule between" ([preferences](../settings/preferences.md)) are left out of the window. At its start or end they make it shorter: with 21:00 to 11:00, planning starts at 11:00. Inside it they count as busy time, so the next task starts 5 minutes after them. When they cover the window on every day asked for, each task that would fit the window is left out with "in your hours without AI scheduling". In a shared workspace they are those of the member who plans.

Each placed task is a task change like any other. Connected calendars and task services are updated and any task webhooks fire ([integrations](../external/integrations.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| From Today | The date Today shows. | No effect. |
| From Tasks | Today. | No effect. |
| From Calendar, day mode | The one day shown. | No effect. |
| From Calendar, week mode | The seven days shown, from the first day. | No effect. |
| Range over 31 days | Cut to 31 days. | Not applicable. |
| Offline | The button is disabled. | Not applicable. |
| Narrow window | The Calendar button moves into its menu. | No effect. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the preview; nothing is saved. On the Calendar, Escape clears the dashed blocks unless another dialog is open. | No effect; the request cannot be stopped. |
| Click outside | Closes the dialog on Today and Tasks; nothing is saved. No effect on the Calendar. | No effect. |
| Calendar range changes | The dashed blocks are cleared; nothing is saved. | The request completes. |
| Navigate away | Not applicable. | The request completes; the note shows on whatever screen is open. |
| Switch workspace | Not applicable. | The request goes to the workspace it started in. The reload that follows is of the new workspace's data. Not confirmed. |
| Window hidden or closed | Nothing sent. | The request may be cut. The server saves all the blocks in one transaction, so a cut run places all of them or none. The add button is disabled while the request runs, so a second press does not send it again. |
| Server unreachable | The button is disabled when the app already knows it is offline. | The error message of the failure shows as a note; nothing is changed on screen. |
| Signed out | The app returns to sign-in. | The result is lost; tasks may have been placed. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | A task scheduled elsewhere is no longer a candidate. | Same. |
| Deleted elsewhere | The task is not planned. | Same. |
| Input changes | No effect. | No effect. |

After any of these the user is on the same screen and no task is half-scheduled.

## Interactions with other systems

**Permissions.** Any member can run it. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks are not encrypted.

**Offline and sync.** Needs the server and is not queued. The tasks it places reach other devices by the change feed ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** They see the new blocks within 30 seconds. A device that runs it at the same time as another can plan the same task twice; the last write wins. Not confirmed.

**History and undo.** The "Planned N tasks" note, and its two warning variants, carry an "Undo" button for 8 seconds when at least one task was planned. "Undo" puts back the time each placed task had, and its length where Autoplan changed that too, or unschedules it if it had no time, with one queued write per task. A task whose time, or length where Autoplan changed it, was edited since keeps both as they are, and a note says so ([drag tasks](drag-tasks.md)). After that, to take a block back use "Unschedule" in the task editor or drag the block off the calendar ([task editor](task-editor.md), [calendar events](../calendar/calendar-events.md)).

**Containers.** Projects and tags do not matter.

**Archived and locked state.** Tasks in archived projects are planned as any other.

**Workspace folder.** Planned tasks move from `Tasks/Unscheduled.md` to `Tasks/Planned.md` after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The AI is not involved. Not confirmed whether the MCP tools can run it.

**Notifications and webhooks.** Each placed task fires `task.updated`. Google Calendar and Todoist are updated for tasks they are connected to ([integrations](../external/integrations.md)).

**Preferences.** "Work start", "Work end" and "Default task length" decide the windows and lengths. "Work days" decides which days are planned.

## Edge cases

- **Planning late in the day.** Today's search starts at the current time, rounded up to 5 minutes, and ends at the work end. After the work end, nothing is placed today and tasks go to the next day in the range, or stay unscheduled.
- **A task longer than the window** is never placed.
- **A small task after a large gap** may not use the gap before an earlier placed task, because the search point only moves forward.
- **Today's start is rounded up to 5 minutes.** A plan made at 10:07 starts at 10:10.
- **Adding after the next 5 minutes.** A previewed time on today is kept while it is no more than one 5-minute step before the current start: a preview made at 10:04 shows a block at 10:05; pressing Add at 10:08 still saves it at 10:05, and pressing Add at 10:11 plans it again.
- **Data changed after the preview.** A kept task scheduled elsewhere in the meantime is skipped. A kept block whose time an event or another block now covers is planned again in the free time left; the note says how many moved, or how many were placed when some no longer fit.
- **The Calendar's range** is whatever days the screen shows; the server never plans more than 31 days.
- **A task snoozed until a time inside the range** is placed no earlier than that time, on its wake day or later. The search point of that day does not move back for it, so tasks after it can still use the morning.
- **Recurring tasks** are planned like any other, and their next occurrences too once they exist ([recurrence](recurrence.md)).
- **Blocked tasks on Today's timeline.** The unscheduled tasks that Today's timeline offers in its free gaps leave out every task with an open blocker. Autoplan places such a task when all its open blockers have a time, so it can plan a task that Today did not offer. This is known and left as it is.

### Best hours

When [Best hours](../agents/tasks.md#best-hours) has found the 2 best hours of the member who plans, a day's best hours go to the first task, in the order above, that is placed on that day, takes 60 minutes or more and is that member's or no one's. A task longer than the best hours starts with them. The day's other tasks are fitted around it in their order.

Only times within a day change. Every task stays on the day it had, and rules 1 to 9 still hold. A day whose tasks don't all fit that way stays as it was, and so does one whose best hours already hold a long task. A time kept from a preview never moves, so saving a preview saves the times it showed. With no best hours, the plan is that of rules 1 to 9. Nothing on a task says that it needs focus, so only its length counts.

### Replan

"Replan" sits under "Autoplan" in the header menu of Today and Lists. It plans again the member's open tasks (theirs or no one's) that the day has left behind: tasks due before today, tasks scheduled on an earlier day, and today's blocks that ended before now. Subtasks, snoozed tasks and tasks still blocked by an open task are left out. With none, the note "Nothing is overdue." shows and nothing opens.

Otherwise a dialog titled "Replan" asks the server for times from today to six days after it, the same way as Autoplan, with two differences: a task already past due may go on any of those days, not only today, and a task scheduled earlier is planned again. A task due today or later still goes no later than its due day. The dialog lists every task placed as a change to tick, sorted by time: the day and time ("Tue 09:00 – 11:00"), the title, and "due <day>" for a task with a due date. Here and in Autoplan, a title takes up to two lines before it is cut, and below 600 px the due date goes under the title. "Plan 3" saves the ticked changes and counts them. "Dismiss" or Escape saves nothing.

The tasks that fit nowhere are listed under "N tasks left for later" and stay as they are. Each row has "Open", which closes the dialog and opens the task, and "Someday", which pauses it, with "Moved to Someday" and Undo, and takes it off the list.

Saving sends the kept times in one request; the server checks each again in one transaction and plans again any whose time was taken since the preview. A task that another device closes, deletes, schedules or gives another length while the plan is being saved is left as that device saved it. Replan never changes a due date: only the person, or Study syncing an assessment, sets one. The note "Planned N tasks" carries "Undo", as under "History and undo" above. The proposal and the save need the server, so the item is disabled offline with the title "Needs a connection".

**Lengths in the Autoplan and Replan dialogs.** A row whose length Autoplan filled in says so in its muted note, with the source: "40 min from 2 similar tasks", or, with the switch on, "1 h 30 min from 10 of your tasks" ("from N tasks in <project>" for a project). The default length goes unsaid. A due date follows after ", ". Above the changes, a switch "Use the time tasks really take" shows when it would change at least one length, or is on. It starts off and is remembered for the member on the device. Flipping it asks for the preview again with `realistic: true` and draws the changes again; saving sends `realistic` too, so the server works out the same lengths. Accepting writes `duration_minutes`, never `estimated_minutes`, and Undo puts the old length back.

> Technical note: the preview is `POST /tasks/autoplan` with `preview: true`, `task_ids` and `replan: true`; the save sends `placements` with the same `task_ids` and `replan`. Without `replan`, a task that already has a time is never a candidate, and a task past due only goes on today (core `schedule::Input::overdue_later`).

## Open questions and verification

- Replan kept tests: contract case `tasks/autoplan-replan` (seven days with two full, a time taken before saving); the scheduler's test "best_hours_change_times_within_a_day_and_nothing_else"; the scheduler's scenario "with overdue_later, an overdue task lands on day 3, a task due tomorrow never later"; `multi_select.test.tsx` "replans slipped tasks over seven days with the day in each row, skips snoozed and blocked ones, leaves what doesn't fit, keeps due dates, and undoes the times" and "puts a task left for later on Someday from the sheet".

- Kept tests: contract cases `tasks/autoplan`, `tasks/autoplan-preview`, `tasks/autoplan-apply-times`, `tasks/autoplan-limits`, `tasks/autoplan-skips-snoozed-and-blocked`, `tasks/autoplan-estimates`, `tasks/autoplan-realistic`, `tasks/autoplan-after-blocker` and `tasks/autoplan-blocker-first`; the scheduler's scenario table in `cargo test -p aquamarine-core schedule` (a full day, a blocker chain, due dates, missing estimates, a weekend, a clock change, a task too long for any day); `autoplan.test.tsx` for the dialog and the Calendar. No kept test covers the offline state.
- Why one set of changes in the dialog: Replan and the AI's proposals already decide changes this way, so Autoplan uses the same card and the same words instead of its own checkbox list and "Add N blocks" button. The Calendar keeps its dashed blocks, because there the blocks are seen in place on the grid.
- The scheduler can also place a task after a blocker planned in the same run. The route does not use that yet: a task whose open blocker has no time is still left out, as `tasks/autoplan-skips-snoozed-and-blocked` requires.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
