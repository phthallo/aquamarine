# Focus sessions

## Summary

A focus session is a timed stretch of work, usually on one task. The Focus screen offers what to work on, runs the session with a countdown, and lets the user extend, shorten, pause, stop or complete it. Only one session runs at a time. While one runs, the footer shows its task's title with a timer icon, as a link back to the screen. Finished sessions are listed under "Recent".

Starting, extending, auto-extend, finishing and marking notifications are saved on this device and queued, so a session can be run entirely offline and is sent later with its own start and end times ([records and sync](../foundations/records-and-sync.md#edge-cases)). Finished sessions feed the [week report](../today/week-report.md) and Today's focus figures. Tasks, their blocks on the calendar and subtasks are owned by the tasks documents; this document covers what a session does to them.

## The simple case

The user opens Focus. The card says "Scheduled now" and "Write report", with "Until 10:30". They press "Start focus" (or S). The card changes to the running session: the task's title, a bar, "24:59 remaining" counting down and the buttons "Complete", "Extend", "Auto-extend" and "Actions". Forty minutes later they press "Complete" (or E). The session ends, the task is marked done, and the card shows "Done", "40:12 in total" and the next task to start.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Offer: open Focus with no session running
    Offer --> Running: "Start focus", S, "Pick a task", P, 1 to 3, a list row, F on a task, palette
    Running --> Running: extend, shorten, auto-extend on or off
    Running --> Over: planned time reaches zero
    Over --> Running: extend, or auto-extend adds time
    Running --> Done: "Complete" / E (task done)
    Running --> Done: "Complete now" / Ctrl+E (task done, block ends now)
    Running --> Paused: "Pause" / Space (task paused)
    Running --> Stopped: "Stop session" / "Stop" (task unchanged)
    Running --> Stopped: "Move to inbox" (task unscheduled)
    Done --> Offer: "Start another", or a next task
    Paused --> Running: "Resume"
```

### Starting

A session starts from any of these:

- **Focus screen, no session running.** "Start focus" (S) starts on the task scheduled now, or without a task when none is. "Pick a task" (P) opens a task picker; choosing a task starts on it. The "Up next" list shows up to three more tasks (those scheduled later today, then open unscheduled ones), numbered, and 1, 2 or 3 or a click starts on that task.
- **A task's focus action** (the F key on a focused task in a list, or the same entry in task menus). It starts a session on that task and opens the Focus screen.
- **The palette:** "Start focus session" starts on the task whose block is under way, or without a task, and opens Focus. When a session is running, the entry reads "Stop focus session".
- **A finished session's card:** "Resume" (when its task is paused), "Next: <title>" and "Start another".

If a session is already running, starting another does nothing and returns the running one: there is never a second one.

The planned length is the first of: the time left in the task's calendar block if the block is under way; the task's own length; 25 minutes. It is kept between 1 and 240 minutes. If the task was paused, it is no longer paused.

### Ending at once

Opening Focus and leaving without starting changes nothing. Starting is one press; there is no confirmation. The session exists at once on this device.

### Becoming extended

The session is running as soon as it starts. The clock counts from the start time, not from when the screen was opened. A running session continues when the user leaves the screen; the clock is on the screen only while it is open, and the footer shows the session wherever the user is.

### While extended

The running card shows:

- A chip with the task's project name ("Task" if it has none, "Focus" for a session without a task), "Overdue" once the planned time has run out, and "Auto-extend" when that is on.
- The task title (or "Focus"), and a round "Complete" button (title "Complete (E)") in front of it when there is a task.
- The time range, such as "09:30 – 10:30". When the session began inside the task's calendar block, the range begins at the block's start.
- A bar, "Time used", and the time left: "24:59 remaining" under a minute, "35 min remaining" otherwise, "5 min over" once past zero.
- The task's subtasks, with an "Add a subtask" field. Checking one off or on changes that subtask. Checking off the last open subtask completes the task and finishes the session as done.
- The buttons "Complete" (or "Stop" without a task), "Extend" and the "Auto-extend" switch (title "Adds 15 minutes each time the time runs out"), and "Actions" (also a right click on the card).

**Keys** act only on the Focus screen when no field, menu or dialog has the keyboard ([actions and input](../foundations/actions-and-input.md)). With Focus open in several panes, the last one opened takes them.

| Key | Without a session | With a session |
|---|---|---|
| S | Start | |
| P | Pick a task | |
| 1, 2, 3 | Start on that "Up next" task | |
| E | | Complete (done); "Stop" without a task |
| Ctrl+E or Cmd+E | | Complete now |
| Space | | Pause (needs a task; not while a button has focus) |
| + or = | | Extend by 15 minutes |
| - | | Shorten by 15 minutes |
| A | | Auto-extend on or off |
| / | | Open the actions menu |
| Enter | | Edit the task (not while a button has focus) |
| Ctrl+S or Cmd+S | | Add a subtask |

**Actions menu:** Complete (E); Complete now (Ctrl+E); Pause (Space); Extend with +5, +10, +15, +30, +1 h and +2 h; Shorten by 15 min (disabled at 1 minute); Auto-extend or Turn off auto-extend (A); with a task: Add subtask, Edit task, Move to inbox; Stop session.

**Extend and shorten.** Extend adds minutes up to a total of 240; at 240 the "Extend" button is disabled. Shorten takes 15 minutes off, never below 1. When the session's task has a calendar block that had started and had not ended when the session began, the block is resized by the same amount, here and on the server, so both end together.

**Auto-extend.** When on and the planned time reaches zero, 15 minutes are added, until 240 is reached. This runs only while the Focus screen is showing the session (see Open questions).

### Finishing

| Choice | Session | Task |
|---|---|---|
| Complete (E) | Finished | Marked done |
| Complete now (Ctrl+E) | Finished | Marked done; its calendar block ends at this moment, if the block had started |
| Pause (Space) | Stopped | Marked paused |
| Stop session, or Stop (no task) | Stopped | Unchanged |
| Move to inbox | Stopped | Unscheduled, so it goes back to the inbox |
| Last subtask checked | Finished | Marked done |

The session gets its end time at the moment of the press. The screen then shows the finished card: "Done" for finished, "Paused" if the task is paused, otherwise "Stopped"; the title, "<time> in total", "Resume" for a paused task, "Next: <title>" for the first suggestion, and "Start another". Below it, "Recent" lists finished sessions, newest first, each with a tick or a dash, the task title ("No task" if none), the time it took and when it started. Clicking one opens `focus/<id>`, the same finished card for that session. Stopping a session before the app has sent its start works: both are sent in order.

If the server refuses a write, the session or task goes back to the server's version and an error note shows the message ([records and sync](../foundations/records-and-sync.md#finishing)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| With or without a task | With: project chip, subtasks, Complete, Pause, Edit task. Without: "Focus", Stop. | No effect. |
| Task with a calendar block under way | Planned length is the block's time left; extending resizes the block. | Same. |
| Task paused | Starting clears the pause. | Pause sets it again. |
| Auto-extend on or off | Off at the start. | Toggle with the switch or A. |
| Narrow window or compact pane | Same card in the pane's width. | No effect. |
| Offline | Everything works from this device; the session is sent later with its own times. | Same. |
| Web app and desktop app | Same. | No effect. |
| Encrypted workspace | Task titles as the tasks show them. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the actions or extend menu, or the "Add a subtask" field (empty it first). Otherwise no effect. It does not stop the session. | Same. |
| Click outside | Closes menus. | Same. |
| Navigate away | The offer is gone. | The session keeps running; the footer shows it. The clock and auto-extend stop running with the screen. |
| Switch workspace | The screen closes. | Queued focus writes for the old workspace are discarded, and the other workspace's running session (if any) shows ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to lose. | The session keeps running by its start time. On next open the clock shows the true time, possibly over. Queued writes are kept on this device. |
| Server unreachable | Start works; the write waits. | Every control works offline; writes wait and go in order. |
| Signed out | The screen is gone. | The queued session writes are lost. |
| Key unavailable | The task's title may show as locked. | Same. |
| Changed elsewhere | A session started or finished on another device appears after the next sync. | Starting here while another device has one running returns the running one on the server (the server refuses a second). |
| Deleted elsewhere | The task name is gone; the session stays. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token needs the focus scope. Completing the task also needs the task scope on the server side (not confirmed).

**Encryption.** None beyond the task's own title.

**Offline and sync.** Fully offline: the start, extend, auto-extend and finish are queued ([records and sync](../foundations/records-and-sync.md#open-questions-and-verification) lists the kept test). The server clamps the times the client sends so a session never ends before it starts and never starts in the future.

**Other devices and members.** A running session is visible on the user's other devices after sync. Whether a session belongs to a member or the workspace is not confirmed.

**History and undo.** No undo. "Recent" shows the latest finished sessions; the server returns the last 50.

**Containers.** A session belongs to one workspace and at most one task.

**Archived and locked state.** A session on an archived task still shows its title.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The API starts, extends and finishes sessions.

**Notifications and webhooks.** None created by sessions. An accepted write fires the usual webhooks.

**Preferences.** "Focus length" is meant to set the default length; see Open questions.

## Edge cases

- A session shorter than 25 minutes is not a flow session in the week report; 25 minutes or more is.
- Planned time is counted from the start. "Overdue" appears when the time left is below zero, even for one second.
- Pause is not a state of the session: the session ends as stopped and the task is marked paused. "Resume" starts a new session on it.
- A session on a task finished from elsewhere (a task list) keeps running; completing the task does not end it. Not confirmed.
- The suggestions list shows tasks scheduled today that have not ended, in time order, then open tasks with no schedule, at most four.

## Open questions and verification

- **Looks like a bug (medium): the "Focus length" preference is ignored.** The app always plans 25 minutes when there is no block and no task length (`FOCUS_MINUTES` in `clients/app/src/store.ts:20`, used at line 1485), and sends it to the server, which would otherwise use the preference (`app/controllers/api/v1/focus_sessions_controller.rb:17`). The preference range is 5 to 240.
- **Looks like a bug (low to medium): auto-extend stops with the screen.** It runs from an effect in the Focus screen (`clients/app/src/screens/focus.tsx:78-82`). With the screen closed, a session with auto-extend on passes its end and shows overdue when reopened.
- **Not confirmed:** whether a task completed elsewhere ends its running session.
- **Not confirmed:** whether sessions are per member.
- Kept tests: `clients/app/test/focus.test.tsx` "starts a session for the picked task and finishes it as done". Server: `test/integration/api_test.rb` "focus sessions start from a task, stretch, and finish the task"; "focus on a block under way runs to its end, resizes it, and complete now trims it"; "focus sessions run offline keep the client's times, never in the future". The offline store test "runs a focus session and marks notifications offline, sending the session with its own times once back" is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
