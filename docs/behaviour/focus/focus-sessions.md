# Focus sessions

## Summary

A focus session is a timed stretch of work, usually on one task. The Focus screen offers what to work on, runs the session with a countdown, and lets the user extend, shorten, pause, stop or finish it. Only one session runs at a time. While one runs, the [header row](../shell/sidebar.md#the-header-row) shows its task's title (or "Focus") and the time left, as a link back to the screen, with a Pause button beside it. Finished sessions are listed under "Recent".

Starting, extending, auto-extend, finishing and marking notifications are saved on this device and queued, so a session can be run entirely offline and is sent later with its own start and end times ([records and sync](../foundations/records-and-sync.md#edge-cases)). Finished sessions feed the [week report](../today/week-report.md). Tasks, their blocks on the calendar and subtasks are owned by the tasks documents; this document covers what a session does to them.

## The simple case

The user opens Focus. The card says "Write report", with the lengths "Until 10:30", "15 min", "25 min", "50 min", "90 min" and "Auto-extend" under it, the first one picked. They press "Start focus" (or S). The card changes to the running session: the task's title, a bar, "24:59 remaining" counting down and the buttons "Done", "Extend", "Auto-extend" and "Actions". Forty minutes later they press "Done" (or E). The session ends, the task is marked done, and the card shows "Done after 40:12" and the next task to start.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Offer: open Focus with no session running
    Offer --> Running: "Start focus", S, "Pick a task", P, 1 to 3, a list row, F on a task, palette, the Now row on Today
    Running --> Running: extend, shorten, auto-extend on or off
    Running --> Over: planned time reaches zero
    Over --> Running: extend, or auto-extend adds time
    Running --> Done: "Done" / E (task done)
    Running --> Done: "Done now" / Ctrl+E (task done, block ends now)
    Running --> Paused: "Pause" / Space (task paused)
    Running --> Stopped: "Stop session" / "Stop" (task unchanged)
    Running --> Stopped: "Remove time" (task unscheduled)
    Done --> Offer: "Start another", or a next task
    Paused --> Running: "Resume"
```

### Starting

A session starts from any of these:

- **Focus screen, no session running.** "Start focus" (S) starts on the task scheduled now, or without a task when none is. "Pick a task" (P) opens a task picker; choosing a task starts on it. The "Up next" list shows up to three more tasks (those scheduled later today, then open unscheduled ones), numbered, and 1, 2 or 3 or a click starts on that task. Each of these starts for the length picked on the card ([lengths](#lengths)).
- **A task's focus action** (the F key on a focused task in a list, the "Focus" button in the task editor, or the same entry in task menus). It starts a session on that task and opens the Focus screen. The F key also shows "Started focus on <title>" with "Undo". While a session runs, the F key only opens the Focus screen.
- **Today's timeline.** "Start focus" on the Now row starts on that task and opens Focus ([Today](../today/today-dashboard.md)).
- **The palette:** "Start focus session" starts on the task whose block is under way, or without a task, and opens Focus. When a session is running, the entry reads "Stop focus session".
- **A finished session's card:** "Resume" (when its task is paused), "Next: <title>" and "Start another".

If a session is already running, starting another does nothing and returns the running one: there is never a second one.

From every entry point, a session on a task runs as long as that task's span in Today's Now row would: to the end of its time if that is under way (its own length, else the end time set for it, else "Default task length"), and for a task with no time, its length or "Default task length", cut at midnight. Where that span is not under way (a task planned for later, or one whose time is over), the planned length is the first of: the time left in its calendar block if under way; its own length; the "Focus length" preference (25 minutes unless changed). Without a task it is "Focus length". It is kept between 1 and 240 minutes. If the task was paused, it is no longer paused.

### Lengths

The offer card lists lengths as one row of buttons, labelled "Length (L)" for screen readers, one of them picked:

- The default, picked at first: "Until <time>" when the task's block is under way, otherwise the "Focus length" as a duration. It starts as described above.
- "15 min", "25 min", "50 min" and "90 min", leaving out the one equal to "Focus length" when that is the default. The session is planned for that many minutes.
- "Auto-extend": planned for "Focus length", with auto-extend on from the start.

L picks the next length, wrapping round. The pick stays while the screen is open and applies to "Start focus", "Pick a task" and the "Up next" rows; "Resume", "Next: <title>" and starts from elsewhere (Today, a task, the palette) use the default. On a narrow card the row wraps onto a second line.

Three layouts were drawn: the row of lengths in the card, the lengths in a menu on a second button beside "Start focus", and the lengths as rows under the card. The row in the card was picked: the choice shows before the start with no extra click, as in timer apps that put durations beside the start button, "Start focus" stays the only filled button, and a second list under the card would compete with "Up next".

### Ending at once

Opening Focus and leaving without starting changes nothing. Starting is one press; there is no confirmation. The session exists at once on this device.

### Becoming extended

The session is running as soon as it starts. The clock counts from the start time, not from when the screen was opened. A running session continues when the user leaves the screen; the header row shows the session and its time left wherever the user is.

### While extended

The offer card (no session running) shows the task scheduled now, or "Focus without a task", and under it the lengths to pick from ([lengths](#lengths)).

The running card shows:

- The task's project as a dot and its name, if it has one, and the total length of the session.
- The task title (or "Focus"), and a round check button (title "Done (E)") in front of it when there is a task.
- The time range, such as "09:30 – 10:30". When the session began inside the task's calendar block, the range begins at the block's start.
- A bar, "Time used", and the time left: "24:59 remaining" under a minute, "35 min remaining" otherwise, "5 min over" once past zero.
- The task's subtasks, loaded from the server. Clicking a row or its check button completes or reopens that subtask. Checking off the last open subtask completes the task and finishes the session as done, unless another of the task's [times](../tasks/task-editor.md#several-times) is ahead. Ctrl+S (Cmd+S) or "Add subtask" opens a field with the placeholder "Add a subtask"; Enter adds, Escape closes it and clears the text, and leaving it empty closes it. A session on a subtask doesn't offer it.
- The buttons "Done" (or "Stop" without a task), "Extend" and the "Auto-extend" switch (title "Adds 15 minutes each time the time runs out"), and "Actions" (also a right click on the card).

**Keys** act only on the Focus screen when no field, menu or dialog has the keyboard ([actions and input](../foundations/actions-and-input.md)). With Focus open in several panes, the last one opened takes them.

| Key | Without a session | With a session |
|---|---|---|
| S | Start | |
| P | Pick a task | |
| L | Pick the next length | |
| 1, 2, 3 | Start on that "Up next" task | |
| E | | Done; "Stop" without a task |
| Ctrl+E or Cmd+E | | Done now |
| Space | | Pause (needs a task; not while a button has focus) |
| + or = | | Extend by 15 minutes |
| - | | Shorten by 15 minutes |
| A | | Auto-extend on or off |
| / | | Open the actions menu |
| Enter | | Edit the task (not while a button has focus) |
| Ctrl+S or Cmd+S | | Add a subtask |

**Actions menu** ("/" opens it with its first item highlighted): Done (E); Done now (Ctrl+E); Pause (Space); Extend with +5, +10, +15, +30, +1 h and +2 h; "Shorten by 15 min" (disabled at 1 minute); "Auto-extend" or "Turn off auto-extend" (A); with a task: "Add subtask", "Edit task", "Remove time"; "Stop session".

**Extend and shorten.** Extend adds minutes up to a total of 240; at 240 the "Extend" button is disabled. Shorten takes 15 minutes off, never below 1. When the session's task has a calendar block that had started and had not ended when the session began, the block is resized by the same amount, here and on the server, so both end together.

**Auto-extend.** When on and the planned time reaches zero, 15 minutes are added, until 240 is reached. The client store does this on a timer, so it runs while the app is open on any screen. With the app closed the server does it: once a minute it adds 15 minutes at a time to each session whose time ran out, until the end is ahead or 240 is reached, and stretches the task's started block by the same amount, as Extend does (`crates/aquamarine-server/src/routes/focus.rs`, `extend_due`). The extension can therefore arrive up to a minute late, and other devices see it through the change feed. With the app open on two devices, or an app opening after the server already extended, the 15 minutes are added once: each device sends the planned time it expects to replace, and the server ignores the second device's request because the session has already been extended.

### Finishing

| Choice | Session | Task |
|---|---|---|
| Done (E) | Finished | Marked done |
| Done now (Ctrl+E) | Finished | Marked done; its calendar block ends at this moment, if the block had started |
| Pause (Space) | Stopped | Marked paused |
| Stop session, or Stop (no task) | Stopped | Unchanged |
| Remove time | Stopped | Its scheduled time is cleared, so it moves to Unscheduled |
| Last subtask checked | Finished | Marked done |

The session gets its end time at the moment of the press. The screen then shows the finished card: the task title ("No task" if none), "<Done|Paused|Stopped> after <time>" ("Done" for finished, "Paused" if the task is paused, otherwise "Stopped"), "Resume" for a paused task, "Next: <title>" for the first suggestion, and "Start another". Below it, "Recent" lists finished sessions, newest first, each with a tick or a dash, the task title ("No task" if none), the time it took and when it started. Clicking one opens `focus/<id>`, the same finished card for that session. Stopping a session before the app has sent its start works: both are sent in order.

If the server refuses a write, the session or task goes back to the server's version and an error note shows the message ([records and sync](../foundations/records-and-sync.md#finishing)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| With or without a task | With: project, subtasks, Done, Pause, Edit task. Without: "Focus", Stop. | No effect. |
| Task with a calendar block under way | Planned length is the block's time left; extending resizes the block. | Same. |
| Task paused | Starting clears the pause. | Pause sets it again. |
| Auto-extend on or off | Off at the start, unless the "Auto-extend" length was picked. | Toggle with the switch or A. |
| Narrow window or compact pane | Same card in the pane's width. | No effect. |
| Offline | Everything works from this device; the session is sent later with its own times. | Same. |
| Web app and desktop app | Same. | No effect. |
| Encrypted workspace | Task titles as the tasks show them. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the actions or extend menu, or the "Add a subtask" field. Otherwise no effect. It does not stop the session. | Same. |
| Click outside | Closes menus. | Same. |
| Navigate away | The offer is gone. | The session keeps running, and the header row shows it. Auto-extend keeps running. |
| Switch workspace | The screen closes. | Queued focus writes for the old workspace are kept on this device and sent when the same person is back in it; the other workspace's running session (if any) shows ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to lose. | The session keeps running by its start time. On next open the clock shows the true time, possibly over. Queued writes are kept on this device. |
| Server unreachable | Start works; the write waits. | Every control works offline; writes wait and go in order. |
| Signed out | The screen is gone. | The queued session writes are kept on this device and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | A session started or finished on another device appears after the next sync. | Starting here while another device has one running returns the running one on the server (the server refuses a second). |
| Deleted elsewhere | The task name is gone; the session stays. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token needs the focus scope. Completing the task also needs the task scope on the server side (not confirmed).

**Encryption.** None. Tasks are not encrypted.

**Offline and sync.** Fully offline: the start, extend, auto-extend and finish are queued ([records and sync](../foundations/records-and-sync.md#open-questions-and-verification) lists the kept test). The server clamps the times the client sends so a session never ends before it starts and never starts in the future.

**Other devices and members.** A running session is visible on the user's other devices after sync. Whether a session belongs to a member or the workspace is not confirmed; the week report counts every member's sessions ([week report](../today/week-report.md)).

**History and undo.** Only a session started with the F key has an undo. It stops the session, pauses the task again if it was paused, and goes back to the screen the key was pressed on. The stopped session stays in "Recent". If the session has already ended, or a session started on another device has taken its place, undo says "That focus session has already ended." "Recent" shows the latest finished sessions; the server returns the last 50.

**Containers.** A session belongs to one workspace and at most one task.

**Archived and locked state.** A session on an archived task still shows its title.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The API starts, extends and finishes sessions.

**Notifications and webhooks.** Contract cases cover focus notifications (per member) and a "finished" webhook. An accepted write fires the usual task webhooks.

**Preferences.** "Focus length" sets the planned length when there is no block and the task has no length of its own (5 to 240 minutes), and the starting length when "Auto-extend" is picked.

**Activity log.** On the desktop app with the [activity log](activity-log.md) on, a finished session's card lists the apps used during it.

## Edge cases

- A session shorter than 25 minutes is not a flow session in the week report; 25 minutes or more is.
- Planned time is counted from the start. "over" appears when the time left is below zero, even for one second.
- Pause is not a state of the session: the session ends as stopped and the task is marked paused, both at the same time. "Resume" starts a new session on it. For the rest of the day the header row keeps the paused task with "Resume focus" ([sidebar and header](../shell/sidebar.md)); a narrow window has no header row, so there it is resumed from the Focus screen or the task.
- A session on a task finished from elsewhere (a task list) keeps running; completing the task does not end it. Not confirmed.
- The suggestions list shows tasks scheduled today that have not ended, in time order, then open tasks with no schedule, at most four.

## Open questions and verification

- **Not confirmed:** whether a task completed elsewhere ends its running session.
- **Not confirmed:** whether sessions are per member.
- Kept tests: `clients/app/test/focus.test.tsx` "starts a session for the picked task and finishes it as done"; "adds subtasks to a task, and none to a subtask"; "starts for the length picked on the offer card, and Auto-extend starts with auto-extend on". `clients/app/test/views_screen.test.tsx` "offers Undo when F starts focus on …, which stops the session and goes back to the list". `clients/app/test/store.test.js` "plans a focus session with no task length for the Focus length preference"; "extends a session with auto-extend each time its time runs out, with no screen open"; "runs a focus session and marks notifications offline, sending the session with its own times once back" (also listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification)). Contract cases `focus/create-update-finish`, `focus/one-running-and-clamped`, `focus/block-under-way`, `focus/auto-extend-while-closed`, `focus/offline-times`, `focus/notifications`, `focus/notifications-per-member` and `focus/finished-webhook`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
