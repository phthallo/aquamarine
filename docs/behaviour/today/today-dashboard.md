# Today

## Summary

Today is the first screen in the sidebar.

The timeline shows the day as one list of rows: tasks done, the task to do now, events and scheduled tasks, and the free time between them, which opens to the tasks and routines that fit it. A column on the right holds what waits for the member ([Needs you](needs-you.md#beside)) and, under it, the day's note and a box to write to it. In a narrow pane the note is under the timeline. Arrows in the header page to other days.

The day's data comes from the server in one answer (`/today`), read again when the change feed brings a change to a task, page, project or routine ([records and sync](../foundations/records-and-sync.md#the-change-feed)). The timeline counts from this device's tasks where it can, so a completed task moves the figures at once. The week figures are in the "This week" pane widget, not on Today ([week report](week-report.md)).

## The simple case

The user opens Today. The heading reads "Today" with the date beside it. Under it, "3 of 8 done" and a progress bar. The first row is the task to do now: its time "10:00" with "to 10:30" under it, the task's title, "due today" with a flag, and the buttons "Start focus", "Done" and "Later today". They click "Done"; the task moves into the line "Earlier, 4 of 8 done" and the next task takes the Now row. Below Now, "45 min free" is one quiet row, which opens to what fits it. On the right, "Today's note" shows what they wrote earlier.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Today
    Today --> OtherDay: "Previous day" or "Next day"
    OtherDay --> Today: "Today", or the day arrows
    OtherDay --> NeedsYou: the "Needs you" tab or arrow
    NeedsYou --> OtherDay: "Previous day" or "Next day"
    Today --> Question: the chip ("Overdue", "To decide", "How long?")
    Question --> Today: answer, or click outside
    Today --> NeedsYou: the "Needs you" tab or arrow
    NeedsYou --> Today: the "Timeline" tab, Back or Escape
```

### Starting

The screen opens from the sidebar, Alt+1 in the web app, Mod+1 in the desktop app (Ctrl+1 on Linux and Windows, Cmd+1 on macOS), a new tab on the start page, or an old route (`report` and `notifications` open Today).

Until the day's data arrives, the screen shows "Loading", or the error text with "Try again" if the store has one.

A pane 760 px wide or more, however short, has two columns and no tabs: the timeline, and beside it the first cards of [Needs you](needs-you.md#beside) above the day's note. "Today's note" is a heading on the page, like "Needs you", with the same arrow; the card under it has the entries and, under a line, the write box. The note and the cards [give way to each other](needs-you.md#beside) while one of them is used. In a pane under 420 px tall there is one card, the heading is inside the note's card, and the note is its heading and write box, or the write box alone. A note without entries is its heading and write box in any pane. The write box grows with what is typed and covers the rest of the note where it needs that room; at its limit it scrolls and shows whole lines. With nothing waiting only the note is there. In a narrower pane, and on a phone on its side, a tab list under the header (labelled "Today") has two tabs on every day, "Timeline" and "Needs you". "Needs you" has the number that waits after its name, and shows [Needs you](needs-you.md) in the place of the timeline and the note. The arrow keys, Home and End move between the tabs, whose look follows the setting "Tabs" in Settings, Appearance. The tab chosen is kept in memory for the session and is not saved; the day arrows choose "Timeline" again. Another day always shows its timeline, and "Needs you" there returns to today.

The header shows the title ("Today"; on other days "Yesterday", "Tomorrow" or the weekday), the date, the day arrows ("Previous day" and "Next day"), the question chip when there are questions, on other days a link "Today" beside the arrows ("Back to today" to a screen reader), which moves the focus to "Next day", and, on today only, "Autoplan" and a menu with "Replan" and ["Move later"](#move-later). "Autoplan" and "Replan" are disabled offline with the title "Needs a connection", and while the preview is loading. When this device's clock zone differs from the workspace's, a notice says "Today uses the workspace's <city> time (<time>). This device is on <city> time." with "Keep <city>" and, for managers, "Use <city>" ([preferences](../settings/preferences.md)). "Keep" hides the notice for that pair of zones on this device. In a pane narrower than 560 px, such as on a phone, the notice is one grey line, "Showing <city> time", with "Use <city>" as a link and "Keep" as an ×. In a pane 340 px wide or less, the link and the × go on a second line under it. In a tile 260 px wide or less, the day's name is cut so that the header stays on one row.

### Ending at once

Opening a day and leaving changes nothing. Opening the question chip and clicking outside changes nothing. Nothing in the timeline is saved until the user answers a question, clicks "Done", picks a time for a task or writes in the note.

### Becoming extended

Other days: the arrows move one day at a time with no limit. Questions open on click, and every timeline row opens its task or event on a click or tap, the tasks in an open row of free time included. "Do now" (the button on a task with no time) changes the Now row for this visit only. "Later today" is kept for the rest of the day.

### While extended

**The progress line.** "<done> of <total> done" with a bar, shown when the total is above zero. Done is the tasks finished today (by completion time in the workspace's timezone) plus scheduled tasks marked done. Total adds the open scheduled tasks and the open tasks due today with no time. Subtasks are not counted.

**Rows, in time order.** A task with [several times](../tasks/task-editor.md#several-times) has a row for each of today's. While another is ahead, the Now card reads "Until 18:00, then Sun 14:00" at every width and its button "Done for today", and a ticked one reads "next Sun 14:00" at its right end. An open task that is snoozed is in no row and in no count until its snooze ends, when it returns within a minute, without a reload ([snooze](../tasks/task-editor.md#snooze)). A task row with an open blocker shows "Blocked by <title>" ("Blocked by <title> +N" for more) after its length, and in the Now row after its time. The free time does not suggest a task with an open blocker, as autoplan does not plan one. A blocked task's "Done" asks first, as everywhere ([complete](../tasks/complete-pause-and-reopen.md#finishing)).

| Row | What it shows |
|---|---|
| "On this computer, 2 h 10 min" | Desktop app only, with the [activity log](../focus/activity-log.md) on: the first row, at the time of the first recorded window today. Clicking it opens the time per app. |
| "Earlier, 2 of 8 done, 1 event, 3 not done" | One folded line for rows whose time has passed: done tasks, and events and planned tasks that have ended, and events finished with "Done" ("1 event done"). It counts the tasks that aren't done when there are some. Clicking it opens the rows. There a task that isn't done has the tick that Lists uses, which marks it done with the usual note and Undo. A done task sits at the time it was done. A task planned for today but done on another day, or with no record of when, sits at its planned time instead; while that time is still ahead (such as a task for 23:05 tonight ticked at 23:05 last night, seen at 09:45), it stays there as a done row, out of "Earlier". A task or event still running stays in view. |
| Now | The start time beside the card with "to <time>" under it; in a narrow window the card has "Until <time>" under the title instead. The card has the title, the name of the task's project under it, cut to one line, if it has one, then [what the task came from](../tasks/task-views.md), if anything, and, when the task has a due date, a flag with "due today" or the day. The title opens the task and can be dragged. Buttons: "Start focus" (starts a focus session on the task and opens Focus), "Done" (completes it, with the usual note and Undo; after a click, the next task's "Done", now under the pointer, waits 1.5 s or until the pointer leaves the timeline, so a quick second click finishes nothing; after Enter or Space it does not wait, and focus moves to the next task's "Done"), "Later today" (moves it out of the Now row for the rest of the day; free time still lists it). A drafted reply that waits for the task shows here with "Send" as the filled button, and "Start focus" and "Later today" are then in a menu ([a reply on its task](needs-you.md#reply-on-task)). While its box is open, the row doesn't move on to the next task by itself. A screen reader hears the row as a group named "Now, until <time>". Each "Do now" and each "Add to timeline" button is named with its task's title, such as "Do now: Tidy desk", and a done row is read with "done" after its title. The tray then shows `Moved “<title>” to later today` with "Undo" for the last task put off, while that task is still open; "Undo" puts it back. |
| Planned task | Time, title and length. The title opens the task and can be dragged. |
| Event | Time, title and its length ("1 h"), or the feed's name for an event from a subscribed calendar. While a new or changed event is not saved on the server yet (offline, or waiting for this device's key), "Not saved yet" takes the length's place, with the reason in its tooltip. Opens the event editor; an extension's event opens its record. Under the title is its [place](#event-place), if it has one. |
| All-day event | The first rows of the day, before the Now row: "All day" in the time column of the first, the title, and "to Fri 22 Jan" while the event goes on after this day, or else the feed's name. An event over several days is on each of them. Up to three show; with more, two show and "8 more all day" opens the rest. They take no free time, never fold into "Earlier", and have no "Done" or "Start focus". Pressing one opens it as other events do. Earlier and later days list them the same way, an earlier day above its hours. In a tile 340px or narrower they don't count towards the two rows shown, and the fold line is hidden. |
| Event going on now | The same block as the Now row, tinted as an event and without the accent: the title, which opens the event, then "Until 11:00" and what its row has after the title. Its one button, outlined, is ["Done"](#event-done); an event from a calendar feed has none. A screen reader hears a group named "Event now, until 11:00". Each event that goes on has its own block, in the order they began, and goes into "Earlier" when it ends. |
| Free time | "<length> free", quieter than a task, closed until it is pressed ([free time](#free-time)). |
| Routine with a finish-by time | Its icon, name, predicted length and "by <time>". It stands at the time it must start to finish by then, and stays there once that has passed. It takes no free time. Clicking opens the routine ([routine runs](../routines/routine-runs.md#starting)); it can be dragged. |
| "Without a time" | The last row, closed, with the number of tasks and routines that fit no free time. Left out when there are none. |
| AI proposal | A dashed row for an event or timed task the AI proposes for today, with accept and skip buttons ([proposed actions](../ai/proposed-actions.md)). It takes no free time until accepted. |

<a id="event-place"></a>**An event's place.** The event's location is one line under its title, cut where it is too long, on today and later days, all-day events included. A street address ("14 Alder Street", "Hauptstraße 12": a house number with a street) is a link with a pin, which opens OpenStreetMap's search for it in a new tab, or in the browser from the desktop app. Nothing is sent to the map before the press. Any other place, such as "Room 204" or "Zoom", is plain text. A web address is not shown here. The sheet of the event has the same link beside "Location".

<a id="event-done"></a>**Done on an event.** "Done" ends the event for Today. Its block goes into "Earlier", which reads "Earlier, 1 event done", with its title struck through, the free time starts at once, and a task can be suggested again. A notice reads "Finished <title>" with "Undo". The event keeps its times in the calendar, and nothing is sent to Google. Autoplan plans in the time left, too. It holds for that occurrence of a repeating event only, and no longer once the event is moved to another start. A new end, title or place, or a calendar sync, leaves it done. After a click, every "Done" on the timeline waits as after a task's. Everyone in the workspace sees the event as done. It works offline, and in an encrypted workspace also without the key.

**The Now row** is the task the user picked with "Do now"; otherwise the scheduled task running now; otherwise the newest task of today whose time has passed and is still open; otherwise a task without a time that is due today or in the next 3 days and fits the free time starting now; otherwise the newest task that had a time on an earlier day and was missed; otherwise a task with no day that fits; otherwise the most urgent unscheduled task; otherwise any other late task. One that does not fit gets until that free time ends ("Until 10:00"). When it is an unscheduled or late task, it takes the start of that free time. Free time under 15 minutes suggests none.

<a id="focus-block"></a>While an event goes on no task is suggested, but a planned task, a missed one or one picked with "Do now" still shows. A focus block is the exception: an event with "focus" or "deep work" in its title, since the mark that a calendar puts on focus time isn't stored. The task to do now shows under it, picked as above with the end of the block, or the next thing that starts before then, as the end of the free time. With less than 15 minutes of the block left, none is suggested.

A late task is one whose due date has passed, or whose planned time was on an earlier day, with no time today or later. Those that had a time come first, the newest leading; of the others the one with the highest priority comes first, then the one that is late the longest. After the work day has ended none is suggested. It is in no free time and no count, and one answered from the [chip](#question-chip) leaves the Now row, unless the answer was "Do today", which makes it a task due today. A task whose time has passed reads "Missed, 10:00 – 11:00" under its title, and has "Reschedule" after "Done" in place of "Later today", so the buttons keep one row on a phone: its menu starts with "Later today" (left out with less than 15 minutes left in the day) and "Tomorrow" with the task's clock time beside it, which moves it there ("Moved to tomorrow" with "Undo"), then the same free slots and "At" field as "Add to timeline", with "Rescheduled" and "Undo". The Now row and the "Earlier" line are in time order, so a missed task at 10:00 sits above "Earlier" at 12:30.

<a id="free-time"></a>**Free time.** Free time is the work window ("Workday" start and end on the "Workday" days) from now, between fixed things, and a stretch under 15 minutes is left out. Outside work hours and on a day that is not a work day there is none. Each stretch is one row. A press opens it, and closes the row that was open, "Without a time" included; Escape inside it closes it and puts the focus on it. In a narrow pane a row that is opened or reached with Tab scrolls clear of the note under the timeline. The rows are closed again on a new day. A stretch that nothing fits has no arrow and does not open.

An open stretch lists every task and routine as long as the stretch or shorter, so a task can be in several stretches. The tasks have no time and are undated or due today or in the next 3 days, so "Send invoice" due tomorrow can be done today; a task due later is not listed. They are in order of urgency (due soonest, then higher priority, then oldest), followed by today's routines without a finish-by time. Five show, then "Show <n> more". "Without a time" lists the rest the same way: what is longer than every stretch, or everything when the day has no free time.

A task in an open row opens on click and can be dragged. "Do now" puts it in the Now row; on touch screens and in a column narrower than 420 px it is only in the menu. "Add to timeline", a right click or a finger held on the row opens a menu with "Do now", the free slots long enough for the task ("<time>", "<length> free"; the open stretch first), or "No free time is long enough" when there are free slots but none is, and an "At" time field with "Add". With no free slots the menu has only "Do now" and "At". Choosing a slot sets the task's scheduled time and shows "Added to the timeline" with "Undo". In a stretch that has already begun, or that follows a task with no time in the Now row, the slot is the next five-minute mark, and only a task that still fits from then is listed there. The menu stays open as the minutes pass; a slot the task has outgrown leaves it. After a task is placed with the keyboard the focus moves to the next task in the row, or to the task's new row when none is left. A routine opens on click ([routine runs](../routines/routine-runs.md#starting)) and can be dragged. On a later day the rows are the same, without "Do now" and routines.

A click within half a second of the rows changing does nothing, as what was under the pointer may have moved. A key press always counts.

> Technical note: the free time is found by the same code as autoplan's gaps, `free_gaps` in `crates/aquamarine-core/src/plan.rs`, built as WebAssembly. Until the WebAssembly has loaded the timeline shows no free time, and it is drawn again once it has.

**Empty.** "Nothing planned" and an "Add a task" button, when the timeline has no row at all.

<a id="move-later"></a>**Move later.** An item of the header's menu, on today only, and only while something later today can move by 15 minutes. It opens a card at the menu button, or a sheet along the bottom edge in a narrow window. The card has "15 min", "30 min" (chosen at first) and "1 h", and under them every task and event with a time today that has not started, in order, each with a tick and its time now and the new one. Without the tick an item shows only its time now. "Move <n>" moves the ticked ones and closes the card. The notice reads "Moved 4 by 30 min" and has one "Undo", which gives each item its exact former time, also from another screen; one edited since keeps that edit, and the notice counts it. These can't be ticked and keep their time: an event from a calendar feed or from a connected calendar that takes no changes from here, an extension's event, a day of a repeating event whose words this device can't read, and an item that would end after midnight. All-day events, finished tasks and what has already started are not listed. Of a repeating task or event only today's moves: the event's other days and the task's next occurrence keep their time. Of a task with several times, each time today is an item of its own. The list follows changes from other devices while it is open, and each item moves from the time it has at the press. It works offline. Reminders follow the new times.

<a id="question-chip"></a>**The question chip.** Beside the date: "Overdue" or "To decide". Its tooltip and accessible name give the counts: "Overdue, 3 tasks", "Overdue, 3 tasks and 1 to decide" when other questions wait too, or "To decide, 1 task". The overdue number counts every late task once: the ones the card asks about and the ones [Replan](../tasks/autoplan.md#replan) would plan again, which include a block missed earlier today. While Replan is not offered, a missed block is not counted. It opens a card with one task at a time, paged with "Previous" and "Next" ("<n> of <total>", which counts the questions). A task is asked about as overdue when its due date has passed and it has no time today or later; a late task already given a time tomorrow is not asked about. A task finished, moved, deleted, snoozed or given to someone else on this device leaves the card at once; the card stays on the task it shows, and closes when no question is left and Replan is not offered. An overdue task reads "was due <day>" and offers "Done", "Do today" and "Tomorrow", with "Delete" in the menu after them. "Done" is the one of the Now row: the same note and Undo, the same question for a blocked task, and after a click the next task's "Done" waits 1.5 s or until the pointer leaves the card. A task with no due date untouched for 28 days or more (the one waiting longest) reads "has had no date for <n> weeks" and offers "This week" (due the coming Friday, or today at the weekend), "Someday" (pauses it) and "Delete". Each answer shows a note with "Undo": "Due today", "Due tomorrow", "Due this week", "Moved to Someday" or "Deleted <title>". A new due day also clears a time that has passed; a repeating task keeps its clock time, moved to the new day, so its next occurrence has it too. Undo puts both back and asks again. If either was edited since, Undo changes nothing and a note says so. A task being asked about stays out of the free time until answered. Answered questions stay off the list until the screen is closed.

**Replan from the chip.** With two or more tasks that [Replan](../tasks/autoplan.md#replan) would plan again, the card starts with a row "Overdue tasks" and a filled "Replan", above the pager. Replan leaves out a task that waits on another open one. The chip shows for that row alone. Replan closes the card and opens the Replan dialog; offline it is disabled with the title "Needs a connection".
**How long did it take?** After the overdue tasks, the card asks about tasks finished today that had a length the person set (`estimated_minutes`), have no time taken recorded (`actual_minutes`), and whose focus sessions cover under half of that length. The newest finished comes first, and at most 3 are asked a day. A question reads "How long did it take? You planned 1 h." with "½×", "1×", "2×" and "3×", each the planned length times that, rounded to the nearest preset length (shown in its tooltip), and "Skip". One tap saves `actual_minutes` and shows "Took 2 h" with Undo. An answered or skipped task is kept on the device for the day and counts toward the 3. When only these questions remain, the chip reads "How long?" in the quiet link colour with no dot. Settings › Preferences "Ask how long finished tasks took" (`ask_task_actuals`, on by default, each member's own) turns the questions off.

**The note tray.** "Today's note" (or "Yesterday's note", "Tomorrow's note", "<date> note") lists the day's journal entries, in the order they were written, with one written on another day under its own date, each as a time and its text on one line. On a past day a press on a line, or Enter on it, opens the note at that line. A press on a box or a picture does what it does on other days. A checkbox line in an entry ("- [ ] call mum") shows as a box, ticked or not, with its words beside it, also before it has any. Lines inside a code fence stay as typed. Other words show without Markdown's escapes ("\\#" as "#"), and a picture from the web shows small, or as the link "Picture" when it can't load; a click opens it. A press on the box or its words, or Space, ticks that line in the note, and a second press clears it. When the line links a task, a tick also completes the task, with the usual "Task done" and "Undo", and clearing it reopens the task; a task that already is, or was deleted, is left alone, and a blocked one shows "Blocked by <title>" and leaves the box as it was. Unsaved text in an editor open on the note is saved first. The tick waits in the outbox while the server can't be reached. When it can't be saved, the box goes back and a notice says why; when the line was taken out or changed meanwhile, the notice is "Not saved: this line changed in the note." The box can't be pressed on an entry that is not in the note, or while this device can't write to the note. Under an entry stands [what came of it](../shell/quick-capture.md#entry-line), a row for each record with its state and "Undo", which one button closes to a line. On another day these are the tasks made from it. An entry without a task offers ["Make it a task"](../shell/quick-capture.md#make-it-a-task), on every day's note. It can also have "Not in today's note" with "Keep it there", and a check mark whose tip reads "In today's note" with "Undo". The arrow at the heading opens the day's note, on every day, and makes the note if it does not exist. The box below writes to the day. Placeholder on today: "Write anything: tasks, plans, how the day went"; today's words are handled as in capture ([quick capture](../shell/quick-capture.md)), which docks this same tray on other pages. On today the tray also shows the AI consent prompt and the "Later today" undo note. The journal sweep's tasks, the questions an extension offers, such as Personal's later questions ([extension views and widgets](../extensions/extension-views-and-widgets.md)), and the People extension's proposals are no longer in the tray; they are in [Needs you](needs-you.md). "Answer" on an extension question there, and "Reply" on one the AI asked, turn the tray's box to that question. Placeholder on other days: "Add to yesterday's note", "Add to tomorrow's note" or "Add to this day's note"; the words are added to that day's note as written, and the note is made if it does not exist. A failed write puts the words back in the box. Empty text: "Nothing written yet today.", "Nothing was written this day." or "Nothing written yet." Where the entries scroll and show the newest, the first entry in view is a whole one, or, when that would leave more than a line empty above it or the last entry alone is too tall, the first line in view is. On a phone the entries under the timeline take at most a fifth of the page's height, about the last two, so that some of the timeline shows as well; with the rows of an entry open in them they take up to two fifths. In a pane under 420 px tall with the tray under the timeline, the tray is only its box, so the timeline keeps the room; while the box has focus the heading and entries show above it, the entries in at most 30% of the pane's height.

**Other days.** Past and later days have the rows of today's timeline, each at its time beside hour marks. A past day has what was done, the events, and scheduled tasks left undone (marked "not done"), with "<done> of <total> done" under them. A later day has the planned tasks, each with its length, and the events. Every hour has the same height, and the marks are an hour apart, or 2 or more hours where an hour is under 40 px tall. An event is as tall as it is long, with its place under its title when it has room for two lines, and a task is one line, at the time it was done or else planned. A row's own time is at its right end, and is left out when the row is under 190 px wide. Rows that overlap are side by side, and the ones that don't fit are behind a "+N" button. The hours are the work hours (9 to 5 on a day off), widened to hold every row. They share the height of the pane, down to 24 px for an hour; below that the day scrolls. An empty day shows its hours alone, and screen readers hear "Nothing was planned this day.", or "Nothing planned" on a later day. "Zoom in" at the top right of an empty day, Ctrl with the scroll wheel or a pinch on a trackpad makes its hours two, then four times as tall, and they then scroll. Under a later day's hours, "Without a time" opens to the tasks due that day that have no time; a day with nothing at all has "Add a task" there. The title, the arrows, any tabs and the first row are at the same place on every day, with or without a scrollbar.

**The clock.** The timeline recalculates every minute. The time column is as wide as the clock format needs, so a 12-hour time such as "10:30 pm" does not wrap.

**Later today.** The tasks put off are kept on this device for the rest of the day, per workspace. They survive a reload and reset the next day.

**Touch screens.** Where the pointer is coarse, the header's day arrows, the overflow menu button, the overdue chip, the rows of free time and of what they list, and the rows of the "Add to timeline" and "Reschedule" menus are at least 44 px. An event with a place keeps 44 px for its title: a tap on a place that is no address opens the event, and an address, which opens a map, has 44 px of its own under the title.

### Finishing

Each answer or button writes the task as described above, through the outbox ([records and sync](../foundations/records-and-sync.md)). Nothing on the screen needs a final confirmation.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Today or another day | Today. | The day arrows; the link "Today"; the "Needs you" tab or arrow. |
| Work hours | The "Workday" start, end and days decide the free time. | A change takes effect on the next recalculation. |
| Narrow window | The sidebar is a drawer; the header menu collapses ([narrow window](../shell/narrow-window.md)). Not confirmed how the note tray lays out. | No effect. |
| Offline | Shows this device's last day data; "Autoplan" is disabled. Answers and scheduling queue as task writes. | Same. |
| Web app and desktop app | Same; only the shortcut differs (Alt+1 or Mod+1). | No effect. |
| Encrypted workspace | Task titles show as they do elsewhere; tasks are not encrypted. The note tray shows entries only when this device can open the day's note. Not confirmed for a locked day note. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Closes the question card or a slot menu, else the open row of free time the focus is in. |
| Click outside | No effect. | Closes the question card or a slot menu with nothing changed. |
| Navigate away | The screen closes. Session-only choices (a picked task, answered questions, the open row of free time) are lost; "Later today" is kept. | Same. No change is lost, because every change was already saved. |
| Switch workspace | The other workspace's day shows. | Same, with the rows of free time closed. |
| Window hidden or closed | Nothing to lose. | Same. |
| Server unreachable | The screen shows the last data; writes queue. | Same. |
| Signed out | The screen is gone. | Same. |
| Key unavailable | The note tray cannot show a day note this device cannot open. | Same. |
| Changed elsewhere | A task changed on another device moves the rows after the next sync. | A change arriving while the question card is open can drop the task being asked about. Not confirmed. |
| Deleted elsewhere | The task leaves the rows. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Reading the day needs the workspace, tasks, calendar and routines scopes for an API token.

**Encryption.** Tasks are not encrypted. See Modifiers for the day note.

**Offline and sync.** Works offline from this device's copy except "Autoplan". Task writes queue in the outbox ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** The day's tasks and note are the workspace's.

**History and undo.** "Undo" on a question answer, on "Move later", and on "Added to the timeline"; it refuses if the same field was edited since ([drag tasks](../tasks/drag-tasks.md)). "Done" shows the usual completion note with "Undo", and on an event "Finished <title>" with "Undo", which is refused once the event was finished or reopened elsewhere. "Drop" has none.

**Containers.** Each workspace has its own day.

**Archived and locked state.** Archived tasks are not in any row.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension's calendar event opens its record. An extension's question for Today shows in [Needs you](needs-you.md).

**AI and MCP.** The timeline shows the AI's proposed events and timed tasks for today as dashed rows. Words written in today's note go through capture, which may propose tasks ([quick capture](../shell/quick-capture.md)). "Autoplan" is described in [autoplan](../tasks/autoplan.md).

**Notifications and webhooks.** A notification link `today` opens this screen ([notifications](../shell/notifications.md)). The daily email's link opens Today.

**Preferences.** "Start page"; "Week starts"; "Default task length" (the length used for a task with neither a length nor an end time); the "Workday" start, end and days; "Timezone".

## Edge cases

- The day is the date the server answers with, in the workspace's timezone.
- A completed task counts as done today by its completion time in the workspace's timezone.
- Subtasks are not counted or listed.
- A task with a time at midnight on a later day counts as running at the start of that day.
- Paused tasks (Someday) are not listed in the free time.
- A task whose title matches the Now task's (ignoring case and surrounding spaces) is not listed in the free time, so the same title never shows twice; it is under "Without a time".
- Near midnight. The day ends at midnight in the workspace's timezone.
  - A task picked with "Do now" gets a Now block that ends at midnight at the latest: at 23:54 a 30-minute task reads "Until 00:00".
  - A task is put in the Now row by itself only when its length fits before midnight.
  - Free time stops at midnight, even when the work day runs later.
  - With less than 15 minutes left in the day, the Now row has no "Later today" button. Hiding it changes no data, and "Start focus" and "Done" stay.
  - A task scheduled across midnight keeps its own time.
  - Once midnight has passed but the server's date has not yet changed, no limit applies until the next refresh.
- "Start focus" on the Now row runs the session to the end of the Now block and leaves the task's own length as it is, so a 30-minute block started at 23:54 and capped at midnight gives a 6-minute session. When the block's end has passed (a scheduled task that is late), the session takes the task's length or the focus default.

## Open questions and verification

- **Not confirmed:** whether the screen refreshes when the date changes at midnight.
- **Not confirmed:** how the timeline and note tray lay out in a narrow window.
- Kept test: `clients/app/test/move_later.test.tsx` "moves only today's time of what repeats, leaves a feed's event, and puts all back with one undo".
- Kept tests: `clients/app/test/today.test.tsx` "says an event made while the server is down is not saved yet until it is sent"; "leads with one task, suggests others for the free time and asks about a forgotten one"; "keeps each stretch of free time closed, opens one at a time with the tasks and routines that fit, and keeps the rest in Without a time"; "places a task by keyboard in a stretch that has begun at the next five minutes, keeps the focus in the open row, and gives the task back with Undo"; "says a missed task in the Now row was missed, keeps it above the Earlier line and reschedules it"; "folds only past rows into Earlier, keeping a task for tonight ticked last night at its time tonight"; "pages to yesterday with its note, and writes there"; "makes the note for a later day when something is first written to it"; "offers tasks due in the next 3 days in today's free time, soonest first, and lists them on their own day"; "stamps a message left out of the note with its time and answers under it"; "opens a free-time task on tap, starts it with Do now, and keeps Later today and its undo across a reload"; "at 23:54, ends a Do now block at midnight, drops Later today and focuses for the minutes left"; "names the Now row and each Do now, and keeps a keyboard Done's focus on the next task's Done". `clients/app/test/today_tray_ticks.test.tsx` covers the boxes in the note tray. `clients/app/test/widgets.test.tsx` "lists active projects with their open tasks"; "offers to make a project when there are none". `clients/app/test/today_timeline.test.ts`: "shows free time between fixed things inside the work window"; "leaves out free time shorter than 15 minutes and past the work end, and keeps every task then without a time"; "makes the running scheduled task Now, else the newest missed one"; "leads with the newest task missed on an earlier day before a task with no day, not before one due today"; "lists in each stretch every unscheduled task that fits it, most urgent first"; "returns the tasks that fit no free time"; "starts at the next five-minute mark in a stretch that has begun, for what still fits then, and at the start of a later one"; "puts a picked unscheduled task in the Now row, even over a running scheduled one"; "keeps a task moved out of the Now row in the free time"; "orders finished tasks by when they were done"; "doesn't suggest a second task with the Now task's title, and keeps it without a time"; "ends a picked task's Now block at midnight"; "only puts a task in the Now row by itself when it fits before midnight"; "stops free time at midnight when the work day runs to it"; "offers Later today only while at least 15 minutes are left, and has no limit once the date is stale"; "asks only about tasks without a due date untouched for four weeks"; "pages every overdue task, then the stale one, leaving out answered ones"; "lists done tasks, events and undone scheduled tasks in time order"; "is the coming Friday on a weekday and today at the weekend". Server contract case `workspace/today-show`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
