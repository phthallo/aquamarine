# Today

## Summary

Today is the first screen in the sidebar. It has two layouts, the timeline (the default) and the cards, switched with "Show as cards" and "Show as timeline" in the header's "More actions" menu. The choice is kept on this device only (`localStorage` key `today:view`) and is not synced.

The timeline shows the day as one list of rows: tasks done, the task to do now, events and scheduled tasks, and the free time between them, with tasks that have no time suggested for the free time. A tray on the right holds the day's note and a box to write to it. Arrows in the header page to other days. The cards layout is the earlier dashboard of cards, which the user can add, remove, move and resize. Its arrangement is the `today_dashboard` preference.

The day's data comes from the server in one answer (`/today`), read again when the change feed brings a change to a task, page, project or routine ([records and sync](../foundations/records-and-sync.md#the-change-feed)). Both layouts count from this device's tasks where they can, so a completed task moves the figures at once. The week figures are in the "This week" card of the cards layout only ([week report](week-report.md)).

## The simple case

The user opens Today. The heading reads "Today" with the date beside it. Under it, "3 of 8 done" and a progress bar. The first row is the task to do now: the task's title, "Until 10:30" with "Due today" and a flag beside it, and the buttons "Start focus", "Done" and "Later today". They click "Done"; the task moves into the line "Earlier · 1 done" and the next task takes the Now row. Below Now, "45 min free" lists up to three tasks that fit. On the right, "Today's note" shows what they wrote earlier.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Today
    Today --> OtherDay: "Previous day" or "Next day"
    OtherDay --> Today: "Back to today"
    Today --> Question: the chip ("2 overdue +1", "1 to decide")
    Question --> Today: answer, or click outside
    Today --> Cards: "Show as cards"
    Cards --> Today: "Show as timeline"
    Cards --> Editing: "Edit"
    Editing --> Cards: "Done"
```

### Starting

The screen opens from the sidebar, Alt+1 in the web app, Mod+1 in the desktop app (Ctrl+1 on Linux and Windows, Cmd+1 on macOS), a new tab on the start page, or an old route (`report` and `notifications` open Today).

Until the day's data arrives, the screen shows "Loading", or the error text with "Try again" if the store has one.

The header shows the title ("Today"; on other days "Yesterday", "Tomorrow" or the weekday), the date, the day arrows ("Previous day" and "Next day"), the question chip when there are questions, and a menu with "Show as cards" and "Autoplan" (today only; disabled offline with the title "Autoplan needs the server", and while the preview is loading). When this device's clock zone differs from the workspace's, a notice says "Today uses the workspace's <city> time (<time>). This device is on <city> time." with "Keep <city>" and, for managers, "Use <city>" ([preferences](../settings/preferences.md)). "Keep" hides the notice for that pair of zones on this device.

### Ending at once

Opening a day and leaving changes nothing. Opening the question chip and clicking outside changes nothing. Nothing in the timeline is saved until the user answers a question, clicks "Done", picks a time for a task or writes in the note.

### Becoming extended

Other days: the arrows move one day at a time with no limit. Questions open on click, and every timeline row opens its task or event on a click or tap, suggested tasks in the free time included. "Do now" (the button on a suggested task in the free time) changes the Now row for this visit only. "Later today" is kept for the rest of the day.

### While extended

**The progress line.** "<done> of <total> done" with a bar, shown when the total is above zero. Done is the tasks finished today (by completion time in the workspace's timezone) plus scheduled tasks marked done. Total adds the open scheduled tasks and the open tasks due today with no time. Subtasks are not counted.

**Rows, in time order.**

| Row | What it shows |
|---|---|
| "Earlier · 2 done, 1 event, 3 tasks" | One folded line for done tasks and for events and planned tasks that have ended. Clicking it opens the rows. A done task folds wherever its time falls; a task or event still running stays in view. |
| Now | The title, then "Until <time>" and, when the task has a due date, a flag with "Due today" or the day. The title opens the task and can be dragged. Buttons: "Start focus" (starts a focus session on the task and opens Focus), "Done" (completes it, with the usual note and Undo), "Later today" (moves it out of the Now row for the rest of the day; it can still be suggested). The tray then shows `Moved “<title>” to later today` with "Undo" for the last task put off, while that task is still open; "Undo" puts it back. |
| Planned task | Time, title and length. The title opens the task and can be dragged. |
| Event | Time, title and "event". Opens the event editor; an extension's event opens its record. All-day events are not listed. |
| Free time | "<length> free", or "Free for the rest of the day · <length>" for the last gap. Free time is the work window ("Workday" start and end on the "Workday" days) from now, between fixed things, and a gap under 15 minutes is left out. Up to three tasks that fit are listed, most urgent first (due soonest, then higher priority, then oldest), each once. A suggestion is not scheduled; clicking it opens the task, its "Do now" button puts it in the Now row, and it can be dragged to the calendar. |
| "Outside work hours" | Outside work hours or on a day that is not a work day there is no free time, so the unscheduled tasks show in one row with this label. |
| AI proposal | A dashed row for an event or timed task the AI proposes for today, with accept and skip buttons ([proposed actions](../ai/proposed-actions.md)). It takes no free time until accepted. |

**The Now row** is the task the user picked from the free time; otherwise the scheduled task running now; otherwise the earliest scheduled task whose time has passed and is still open; otherwise an unscheduled task that fits the free time starting now. When it is an unscheduled task, it takes the start of that free time.

**Without a time.** Open tasks due today or with no date that fit no free time, most urgent first. Five show, then "Show <n> more". Each row opens the task and has an "Add to timeline" button; right-clicking the row opens the same menu. The menu lists the free slots long enough for the task ("<time>", "<length> free"), or "No free time is long enough" when there are free slots but none is long enough, and an "At" time field with "Add". On a later day the menu lists that day's free slots. When the day has no free slots at all, the menu shows only the "At" field. Choosing one sets the task's scheduled time and shows "Added to the timeline" with "Undo".

**Routines.** One button per routine active today, with its icon, name and predicted length. Clicking opens the routine ([routine runs](../routines/routine-runs.md#starting)); it can be dragged.

**Empty.** "Nothing planned today", "Write a plan in today's note, or add a task for today." and an "Add a task" button.

**The question chip.** Beside the date: "<n> overdue" (with " +1" when a stale task is also waiting) or "1 to decide". It opens a card with one task at a time, paged with "Previous" and "Next" ("<n> of <total>"). An overdue task reads "was due <day>" and offers "Do today", "Tomorrow" and "Drop". A task with no due date untouched for 28 days or more (the one waiting longest) reads "has had no date for <n> weeks" and offers "This week" (due the coming Friday, or today at the weekend), "Someday" (pauses it) and "Drop". Each answer changes one field and shows a note with "Undo": "Due today", "Due tomorrow", "Due this week", "Moved to Someday". "Drop" asks `Delete “<title>”?` with "Its subtasks are deleted too." and has no Undo. A task being asked about stays out of the free time until answered. Answered questions stay off the list until the screen is closed.

**The note tray.** "Today's note" (or "Yesterday's note", "Tomorrow's note", "<date> note") lists the day's journal entries, oldest first, each as a time and its text on one line; a click opens the entry. An entry sent this session also shows what became of it: "Task added" or "<n> tasks added", "Make it a task", "Not in today's note" with "Keep it there", and a check mark whose tip reads "In today's note" with "Undo". "Open" opens the day's note. The box below writes to the day. Placeholder on today: "Write anything: tasks, plans, how the day went"; today's words are handled as in capture ([quick capture](../shell/quick-capture.md)), which docks this same tray on other pages. On today the tray also shows the journal sweep chips, the AI consent prompt and the "Later today" undo note. Placeholder on other days: "Add to yesterday's note", "Add to tomorrow's note" or "Add to this day's note"; the words are added to that day's note as written, and the note is made if it does not exist. A failed write puts the words back in the box. Empty text: "Nothing written yet today.", "Nothing was written this day." or "Nothing written yet."

**Other days.** A past day lists what was done, the events, and scheduled tasks left undone (marked "not done"), with "<done> of <total> done". Empty: "Nothing was planned this day." A later day lists planned tasks and events with free time computed from the start of the day, suggests tasks due that day, and has no Now row; "Without a time" lists the rest. Empty: "Nothing planned yet. Write a plan in the note, or add tasks in Lists."

**The clock.** The timeline recalculates every minute. The time column is as wide as the clock format needs, so a 12-hour time such as "10:30 pm" does not wrap.

**Later today.** The tasks put off are kept on this device for the rest of the day, per workspace. They survive a reload and reset the next day.

**Touch screens.** Where the pointer is coarse, the header's day arrows, the overflow menu button and the overdue chip are at least 44 px.

### Finishing

Each answer or button writes the task as described above, through the outbox ([records and sync](../foundations/records-and-sync.md)). Nothing on the screen needs a final confirmation.

### The cards layout

"Cards" shows the earlier dashboard. Its header has "Show as timeline", "This week", "Autoplan" and "Edit"; in edit mode these are replaced by "Reset", "Add card" and "Done". "Edit" is disabled until the profile has loaded. Switching layouts leaves edit mode.

The default cards are: Task summary (full width), Next up (full width), Schedule, Due today, Overdue, Routines and This week (full width).

In edit mode each card header shows a grip ("Drag to move"), "Move earlier" and "Move later" arrows, a width toggle ("Full width" on a half-width card, "Half width" on a full-width one) and "Remove card".

- **Move.** Drag the grip, or use the arrows. A drop line shows before or after the card under the pointer: left or right of a half-width card, above or below a full-width one. "Move earlier" is disabled on the first card and "Move later" on the last.
- **Remove.** Takes the card away at once and shows "Card removed" with "Undo" for 8 seconds. "Undo" puts back that card at its place and keeps edits made since.
- **Add card.** A row of buttons, one per kind: Task summary, Next up, Schedule, Due today, Overdue, Routines, This week, Calendar, Tags, Task list, Note, Task, Routine, Counts, Recent pages and Projects. The table of contents, links and screen widgets are left out because they follow the open note. A Note, Task or Routine card first asks which record; closing the picker adds nothing. A new card goes to the end.
- **Reset.** Asks "Reset Today to the default cards?" with "Reset"; there is no Undo.
- Each change is saved as a preference write at once and shown on other devices after sync.
- "This week" in the header adds the week card at the end if it is missing, then scrolls to it.

| Card | Content |
|---|---|
| Task summary | "<done> of <total> done" and a percentage, or "Nothing due today"; a progress bar; counts "Left today", "Overdue", "Unscheduled" and "Planned" (time of scheduled tasks left today, "0 min" when none). |
| Next up | The server's next task: today's first scheduled open task that has not ended, otherwise the first task due today with no time, otherwise the first overdue task. Its title opens the task. Empty: "Nothing left for today". |
| Schedule | Events and scheduled tasks in time order. All-day events show "All day". Empty: "Nothing scheduled". |
| Due today | Open unscheduled tasks due today. Empty: "Nothing due". |
| Overdue | Open tasks past their due date, oldest first, with the due date. Empty: "Nothing overdue". |
| Routines | Today's routines with predicted length and, on today's date, the finish time. Empty: "No routines today". |
| This week | See [week report](week-report.md). |
| A pane widget | The widget, adapted to the card's size. |
| Unknown | "Unknown card". |

The counts in the task summary open a task list in a tab: "Left today" with today's date, "Overdue" with everything up to yesterday, "Unscheduled" with the status "Unscheduled" (unscheduled tasks are a filter in Lists, not a screen). "Planned" is not a button. An empty dashboard shows "No cards. Use Edit, then Add card."

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Timeline or cards | Timeline unless this device last chose "Show as cards". | "Show as cards" and "Show as timeline" in the header menu. |
| Today or another day | Today. | The day arrows; "Back to today". |
| Work hours | The "Workday" start, end and days decide the free time. | A change takes effect on the next recalculation. |
| Tile size (cards) | Each card measures its own size: compact (under 420 px wide), medium (under 640 px) or full. | Follows the card when the window resizes. |
| Narrow window | The sidebar is a drawer; the header menu collapses ([narrow window](../shell/narrow-window.md)). Not confirmed how the note tray lays out. | No effect. |
| Offline | Shows this device's last day data; "Autoplan" is disabled. Answers and scheduling queue as task writes. | Same. |
| Web app and desktop app | Same; only the shortcut differs (Alt+1 or Mod+1). | No effect. |
| Encrypted workspace | Task titles show as they do elsewhere; tasks are not encrypted. The note tray shows entries only when this device can open the day's note. Not confirmed for a locked day note. | No effect. |
| A saved dashboard that is missing or malformed | The default cards show. | Editing saves a valid one. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Closes the question card or a slot menu. In the cards layout it cancels a card drag; it does not leave edit mode. |
| Click outside | No effect. | Closes the question card or a slot menu with nothing changed. Not confirmed for the add-card row in the cards layout. |
| Navigate away | The screen closes. Session-only choices (a picked task, answered questions) are lost; "Later today" is kept. | Same. No change is lost, because every change was already saved. |
| Switch workspace | The other workspace's day shows. | Edit mode is dropped (not confirmed). |
| Window hidden or closed | Nothing to lose. | A card drag is cancelled. |
| Server unreachable | The screen shows the last data; writes queue. | Same. |
| Signed out | The screen is gone. | Same. |
| Key unavailable | The note tray cannot show a day note this device cannot open. | Same. |
| Changed elsewhere | A task changed on another device moves the rows after the next sync. A dashboard saved on another device replaces this one. | A change arriving while the question card is open can drop the task being asked about. Not confirmed. |
| Deleted elsewhere | The task leaves the rows. A card for a deleted note, task or routine shows its widget's message. | Same. |
| Input changes | No effect. | A pointer cancel ends a drag with nothing moved. |

## Interactions with other systems

**Permissions.** The dashboard layout is per member. Reading the day needs the workspace, tasks, calendar and routines scopes for an API token.

**Encryption.** The dashboard holds kinds and ids, not text. Tasks are not encrypted. See Modifiers for the day note.

**Offline and sync.** Works offline from this device's copy except "Autoplan". Preference writes fold into the one waiting ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** `today_dashboard` belongs to the member and syncs between their devices. The layout choice does not sync. The day's tasks and note are the workspace's.

**History and undo.** "Undo" on a question answer, on "Added to the timeline" and on "Card removed". "Done" shows the usual completion note with "Undo". "Drop" and "Reset" have none.

**Containers.** Each workspace has its own dashboard.

**Archived and locked state.** Archived tasks are not in any row or card.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Not confirmed: the add-card row lists only the built-in cards and pane widgets. An extension's calendar event opens its record.

**AI and MCP.** The timeline shows the AI's proposed events and timed tasks for today as dashed rows. Words written in today's note go through capture, which may propose tasks ([quick capture](../shell/quick-capture.md)). "Autoplan" is described in [autoplan](../tasks/autoplan.md).

**Notifications and webhooks.** A notification link `today` opens this screen ([notifications](../shell/notifications.md)). The daily email's link opens Today.

**Preferences.** `today_dashboard`; "Start page"; "Week starts"; "Default task length" (the length used for a task with none); the "Workday" start, end and days; "Timezone".

## Edge cases

- The day is the date the server answers with, in the workspace's timezone.
- A completed task counts as done today by its completion time in the workspace's timezone.
- Subtasks are not counted or listed.
- A task with a time at midnight on a later day counts as running at the start of that day.
- Paused tasks (Someday) are not suggested in the free time.
- In the cards layout, "Overdue" in the summary counts tasks dated before today from this device; the Overdue card reads the server's list. The two can differ for a moment.
- A card dropped on itself does nothing.

## Open questions and verification

- **Not confirmed:** whether the screen refreshes when the date changes at midnight.
- **Not confirmed:** whether a click outside closes the add-card row (cards layout).
- **Not confirmed:** how the timeline and note tray lay out in a narrow window.
- Kept tests: `clients/app/test/today.test.tsx` "shows the default cards with a summary of today's tasks"; "saves cards moved, removed and added in edit mode"; "lists active projects with their open tasks on the Projects card"; "offers to make a project when the Projects card has none"; "opens the event editor from an event on the Schedule card"; "falls back to the default cards for a missing or malformed saved dashboard"; "leads with one task, suggests others for the free time and asks about a forgotten one"; "lists tasks that fit no free time and puts one on the timeline from its menu"; "pages to yesterday with its note, and writes there"; "makes the note for a later day when something is first written to it"; "shows a task due tomorrow on tomorrow, not today"; "stamps a message left out of the note with its time and answers under it"; "opens a free-time task on tap, starts it with Do now, and keeps Later today and its undo across a reload". `clients/app/test/today_timeline.test.ts`: "shows free time between fixed things inside the work window"; "leaves out free time shorter than 15 minutes and past the work end, but still lists unscheduled tasks"; "makes the running scheduled task Now, else the earliest missed one"; "fills free time with unscheduled tasks that fit, each suggested once, most urgent first"; "returns the tasks that fit no free time and lists three at most per gap"; "puts a picked unscheduled task in the Now row, even over a running scheduled one"; "keeps a task moved out of the Now row in the free time"; "orders finished tasks by when they were done"; "asks about an overdue task before a stale one, skipping answered ones"; "asks only about tasks without a due date untouched for four weeks"; "pages every overdue task, then the stale one, leaving out answered ones"; "lists done tasks, events and undone scheduled tasks in time order"; "is the coming Friday on a weekday and today at the weekend". Server contract case `workspace/today-show`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
