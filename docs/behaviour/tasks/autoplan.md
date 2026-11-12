# Autoplan

## Summary

Autoplan gives a scheduled time to the tasks that have none. The user presses "Autoplan"; the server walks the open tasks that are not scheduled, highest priority first, and puts each one in the earliest free gap of the work window on the days asked for. It is a fixed rule, not a language model. There is no preview and no confirmation, and no undo: the tasks are simply scheduled, and each one leaves the inbox ([inbox](inbox.md)).

## The simple case

On Today, the user presses "Autoplan" in the header menu. A note shows "Planned 3 tasks". Three tasks that were in the inbox now have blocks on today's timeline, one after another from the current minute, each with a 5 minute gap after the one before. The Inbox count on Today drops by three.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Planning: "Autoplan" pressed (commit, sent to the server)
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

Nothing is asked first. If no open task is unscheduled, or no day in the range can hold one, the note reads "Nothing left to plan." and nothing changes.

### Becoming extended

The request is sent to the server and waits. Nothing on screen shows progress, and the button is not disabled, so a second press sends a second request. Not confirmed what two overlapping runs do.

### While extended

The user can keep working. Edits made while the request runs may not be in what the server sees. The server does not wait for writes still queued on this device ([records and sync](../foundations/records-and-sync.md)).

### Finishing

The server answers with the number of tasks it placed. The device then fetches all tasks and the Today data again and replaces what it has. Not confirmed how a change still waiting in the outbox for one of these tasks is kept. The note reads "Planned 1 task" or "Planned N tasks". The Calendar then reloads.

The rules, per request:

1. The days are the range asked for, cut to 31 days. A day before today is skipped. If every day is in the past, nothing is planned.
2. The tasks are the open tasks with no scheduled time and no parent, in the order: highest priority, then earliest due date (tasks without one last), then list position. The filter on the Tasks screen, projects and tags do not narrow them. Paused tasks are included.
3. Each task takes its length from the task, or else from "Default task length" (30 minutes unless changed).
4. For each task, in that order, the server tries the days from the first and takes the first day with a gap long enough. On a day, the gap is searched from a point that starts at the work start, or at the current minute today if that is later, and moves forward only. It skips over anything already on that day: scheduled tasks (done ones too) and calendar events that are not linked to a task. Routines do not block.
5. After a task is placed, the point on that day moves to the end of the task plus 5 minutes. After a clash, it moves to the end of the clashing item plus 5 minutes.
6. A task that fits on no day is left in the inbox and is not counted.
7. A placed task gets the scheduled time, becomes planned and keeps its due date. Its length is saved on it, so a task without a length now has the default length. The due date is not checked: a task may be planned after it is due.

The work window is the "Work start" and "Work end" preferences in the workspace time zone (09:00 to 17:00 unless changed). The preference "Work days" is not used: a Saturday is planned like any other day if it is in the range.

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
| Escape | Cannot happen. There is no dialog. | No effect; the request cannot be stopped. |
| Click outside | Cannot happen. | No effect. |
| Navigate away | Not applicable. | The request completes; the note shows on whatever screen is open. |
| Switch workspace | Not applicable. | The request goes to the workspace it started in. The reload that follows is of the new workspace's data. Not confirmed. |
| Window hidden or closed | Nothing sent. | The request may be cut. Tasks placed so far stay placed; they are saved one at a time, so a cut run can place some and not others. |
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

**History and undo.** No undo. To take a block back use "Unschedule" in the task editor or drag the block off the calendar ([task editor](task-editor.md), [calendar events](../calendar/calendar-events.md)).

**Containers.** Projects and tags do not matter.

**Archived and locked state.** Tasks in archived projects are planned as any other.

**Workspace folder.** Planned tasks move from `Tasks/Inbox.md` to `Tasks/Planned.md` after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The AI is not involved. Not confirmed whether the MCP tools can run it.

**Notifications and webhooks.** Each placed task fires `task.updated`. Google Calendar and Todoist are updated for tasks they are connected to ([integrations](../external/integrations.md)).

**Preferences.** "Work start", "Work end" and "Default task length" decide the windows and lengths. "Work days" does not.

## Edge cases

- **Planning late in the day.** Today's search starts at the current minute and ends at the work end. After the work end, nothing is placed today and tasks go to the next day in the range, or stay in the inbox.
- **A task longer than the window** is never placed.
- **A small task after a large gap** may not use the gap before an earlier placed task, because the search point only moves forward.
- **Start times are not rounded.** A plan made at 10:07 starts at 10:07.
- **The Calendar's range** is whatever days the screen shows; the server never plans more than 31 days.
- **Recurring tasks** are planned like any other, and their next occurrences too once they exist ([recurrence](recurrence.md)).

## Open questions and verification

- **Looks like a bug (medium): "Work days" is ignored.** A user who works Monday to Friday gets tasks planned on weekends when the Calendar range includes them.
- **Looks like a bug (low): two quick presses send two requests,** because the button is not disabled while planning.
- **Looks like a bug (low): a failed run after some tasks were placed shows the error and not what was placed.** The tasks are placed one by one with no all-or-nothing step.
- **Looks like a bug (low): the due date is ignored,** so a task can be planned after it is due.
- **Product question:** should Autoplan respect "Work days", the Tasks filter and the due date?
- Kept tests: `test/models/planner_test.rb` "fills the free time around events, priority then due date, undated last"; "moves to the next day of the range when a day is full". The API call is covered by the test named in [complete, pause and reopen](complete-pause-and-reopen.md#open-questions-and-verification). No kept test covers the client buttons, the offline state or the notes.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
