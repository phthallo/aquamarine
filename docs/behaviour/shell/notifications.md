# Notifications

## Summary

Three things are called notifications, and this document covers them.

- **The notifications list.** Records the server makes, such as reminders, sync errors and workflow notices ([which events alert](#which-events-alert)). A bell button at the right end of the [header row](sidebar.md#the-header-row) opens a popover with two tabs. "Waiting" has what waits for the member's decision or answer, and unread news. "Changes" has what other writers changed, and the news that has been read. On a phone the bell is in the top bar and opens the same content as a full-screen sheet ([narrow window](narrow-window.md)). The bell shows a dot while something is new, and its name and tooltip give the number of new rows. A row is new while it is unread, except extension updates and reminders of events that have started. What [Needs you](../today/needs-you.md#one-place) counts is not counted here: changes with a card there, and an offer of Auto. An offer without one is always new. The list holds the newest 50 notifications, and older ones that still wait.
  - *Crash reports.* Until the member answers the crash report question, this device adds one item of its own to the list, "Crash reports are off", with what a report holds under it and the buttons "Turn on" and "Settings". It starts unread and counts on the bell like the others. "Turn on" sends the consent, which takes the item away. "Settings" marks it read and opens Settings > About > Diagnostics. Answering in Settings or on another device also takes it away. It is not shown while onboarding or a joining member's step is open, or while the workspace is still loading. Read state is kept on this device per person.
  - *Extensions turned on from other devices.* Also an item of this device's own, with "Turn off everywhere" ([manage extensions](../extensions/manage-extensions.md)).
  - *Offers of Auto.* "Waiting" also lists a workflow's question whether it may save without asking ([standing agents](../agents/standing.md#offering-auto)). It is a question, not a notification, and stays until it is answered.
  - *Changes.* The "Changes" tab has receipts for changes that other writers made: members, the AI, workflows, clients and extensions ([activity](activity.md)). They are not notifications and the bell does not count them.
- **System notifications.** The alerts the browser, desktop or phone shows outside the app ([system notifications](#system-notifications)).
- **Status notes.** The short message at the bottom of the window that reports what just happened ("Saved", an error). They are not records and are not in the list.

The old Notifications screen no longer exists. The route `notifications` opens Today ([navigation](../foundations/navigation.md)). Notification records follow [records and sync](../foundations/records-and-sync.md) like any other record.

## The simple case

An integration sync fails. The server makes a notification and the bell shows a dot. The user clicks the bell. The popover opens on "Waiting", which lists the notification with the time it was made. They click it. It turns read for them, moves to "Changes", and the dot goes away; other members still see it as unread. The link points at "settings/connections", and the app opens Settings > Integrations. A notification with no link the app knows only turns read.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: click on the bell, or palette "Notifications"
    Open --> Closed: Escape, click outside
    Open --> Followed: click a row
    Followed --> Closed: path has a screen, row marked read
    Open --> Open: "Mark all read", or another tab
```

### Starting

The popover opens under the bell button in the header row, from the bell or from the palette entry "Notifications". In a narrow window the bell is in the top bar, and both open the full-screen sheet.

The popover is 360 px wide and at most 60% of the window high; a longer list scrolls while the heading, the tabs and "All activity" stay in place. It always opens on "Waiting".

### Ending at once

Closing the popover without a click on a row changes nothing. Unread notifications stay unread.

### Becoming extended

There is no extended phase for the list: each click is one complete step.

### While extended

Under the heading "Notifications" are the tabs "Waiting" and "Changes". They follow Settings > Appearance > Tabs. Neither tab has a dot. "Mark all read" is beside the heading while "Waiting" is open and has unread news. "All activity" under both tabs opens Activity ([activity](activity.md)).

A row has an icon for its source, a name, what came of it, and the time since it was made (such as "2 h ago"). A second line in a muted colour gives the rest. It is cut to two lines on a row that opens something, but not on e-ink. Names are never cut; long words and addresses wrap. A screen reader also hears "Unread" and the source's kind, such as "Workflow" or "MCP client".

**Waiting.** What waits for the member comes first, with bold names. Unread news follows, with names of normal weight. Each group is newest first, but unread reminders of events that have started are last, and those of events that had ended when the list opened are under "Changes". An empty tab says "Nothing waiting".

| Notification | Class | Leaves "Waiting" when |
|---|---|---|
| Changes to review (`workflow_review`) with undecided changes | Waits | every change it counts is decided |
| A run with limited access, or one that didn't run for that reason (`workflow_limited`) | Waits | it is answered, or the workflow or the client is gone |
| An offer of Auto | Waits | it is answered |
| "Crash reports are off" (`crash_reports_off`) | Waits | it is answered |
| Extension updates (`extension_updated`) | Never in "Waiting" | |
| An event's reminder (`event_reminder`) | News | it is read, or the event has ended |
| Every other kind | News | it is read |

Whether the member has read a notification that waits changes only the bell's number and what a screen reader says. The bell's number leaves out changes and offers of Auto that have a card in [Needs you](../today/needs-you.md#one-place), which counts them.

- A workflow's row gives its name and "in Needs you", "2 to review" for changes without a card there, "Failed", "Didn't run", "Paused" or "Limited access". The second line of one in Needs you is the card's title, and a click opens [that card](../today/needs-you.md#one-place). Of another review it names the notes, tasks and other records of the changes, when this device has them. A notification from an older server, "<workflow> has 2 changes to review", reads the same.
- A workflow's repeated "changes to review" or failure notifications fold into the newest, with no number of times. Only the newest decides whether the row waits. A click marks all of them read.
- An offer of Auto reads "Let <workflow> save without asking?" with "Turn on Auto" and "Dismiss", as in [needs you](../today/needs-you.md), and stays until it is answered. While an answer is being sent, neither button does anything. The note after either answer, "<workflow> saves without asking" or "You can turn on Auto in Workflows", has Undo.

A row whose link the app has no screen for is plain text, not a button, with its own "Mark read" button while unread; its body is shown in full, since nothing else opens it. A `workflow_limited` row (a workflow ran with only a client's or a connected account's access, or did not run) opens the workflow. Its body is shown in full while it has buttons: until it is answered, "Give full access" and "Keep limited" are under the body, 44 px tall under a coarse pointer. After "Give full access" a note says "<client> has full access to <workflow>". When the server answers either with 404 or 422, the row stops waiting and a note says "That workflow or client no longer exists." ([workflows](../workflows.md)). The notification of a workflow's first changes on Auto has "Back to Ask" for as long as the workflow is on Auto, also once it is read ([standing agents](../agents/standing.md#offering-auto)).

**Changes.** Up to 10 lines of changes, and the news that has been read, each at its own time, newest first. The lines come from the newest 50 receipts of other writers (`GET /activity?others=1`). The receipts are read when the tab opens and after each sync that brings something.

- One run of a workflow, an agent or the AI is one line, such as "Close-out changed 4 notes". A click opens that run in Activity.
- Other writers have no runs. Their saves of one day are one line for each writer, in the workspace's time zone, and a record saved several times counts once. A click opens the receipt, or Activity when the line stands for several.
- A client's call that can be undone, or was, has a line of its own. Two or more calls of one client, day and kind that follow each other share a line, such as "Claude added 10 tasks", with the tasks' names under it. The line opens to the calls, each with its own Undo.
- Every extension's latest update is on one line, "<n> extensions updated", with their names under it. It opens to the list and marks the updates read. A single updated extension is a line of its own that opens Settings > Extensions.
- The rows under an opened line, calls or extensions, have no icon, and their names line up with the name on that line.
- Notifications that a workflow or the AI sent, and offers of Auto, are left out. Activity shows them.
- "Undo" is on a line where it can work ([activity](activity.md)). With a mouse it shows on hover or keyboard focus, in place of the time. On touch it is in the opened change. On e-ink it is always shown. After it the line says "Undone", and the focus stays on the line. A refused Undo shows the server's message and leaves the line as it was.

An empty tab says "No changes by others". When the first request fails, the tab shows the error with "Try again"; extension updates and read news still show. When a later one fails, the lines stay as they are.

A right click on a row offers what the row does: "Open", its own buttons, "Undo", or "Mark read".

### Finishing

- **Click on a row.** If it was unread, it is marked read on this device at once and the write is queued ([records and sync](../foundations/records-and-sync.md)). Then the row's link is followed. The link is an address the server made; the app turns it into a route:
  - `routines/<id>` opens that routine: the run in progress if there is one, otherwise the Start view, which starts a run only on "Start" ([routine runs](../routines/routine-runs.md#starting)).
  - `pages/<id>` opens that note.
  - `tasks/<id>` opens that task.
  - `settings/ai?workflow=<id>` (a workflow notification) opens the "Workflows and agents" screen (route `workflows?workflow=<id>`), with that workflow's runs open. The notice before a workflow's key copy ends and the notice that a copy was removed because a collection moved to a new key use it too.
  - `settings/encryption`, `settings/workspace` and `settings/extensions` open that section of Settings. The notification a member gets when another member gives a workflow a key copy uses the first ([workflows](../workflows.md#key-copies)).
  - `settings/connections` (a failed sync) opens Settings > Integrations.
  - any other address beginning with `settings` opens Settings (the root, whatever follows).
  - `server-stats` (a recurring job of the server) opens Server stats.
  - `today`, `tasks`, `agents` or `activity` (a workflow's "Notify me") open that screen. `inbox` opens the Tasks list view filtered to the status "Unscheduled".
  - any other address opens nothing: the row is plain text, and "Mark read" marks it.
  Following a row also closes the popover and the sidebar drawer.
- **"Mark all read".** The unread news under "Waiting" is marked read at once and moves to "Changes", with one queued write for each. What waits for the member and extension updates stay as they are. It marks them read for the signed-in member only.
- A refused read write shows the server's message as an error note, and the row goes back to unread.

The row does not become unread again once read; there is no "mark as unread" in the interface.

## System notifications

The server makes the record, and a device can show it as a system notification in two ways. With push, the server sends it to the device through the browser maker's or phone's push service, so it can show with the app closed. From a sync, the running app shows it when the record reaches it.

### What each platform does

| Platform | With the app open | With the app closed or the tab shut | What the member turns on | What a click or tap opens |
|---|---|---|---|---|
| Web browser | By push. From a sync when the server has no push key, or this browser's last accepted subscription is not for the open workspace. | By push only. Whether a push arrives with every window closed depends on the browser and was not tried. | "On this device" in Settings. | The item, in a window that has its workspace open, or in a new window. A digest only brings up the app. |
| Installed web app | As in a browser. | As in a browser. | "On this device" in the installed app. On an iPhone or iPad, add the app to the Home Screen first. | As in a browser. |
| Linux desktop app | From a sync. This includes when the window is closed, because closing it hides the app in the tray. | None after the app is quit. | Nothing. The app has no switch and does not prompt for leave. | The item, after the window is shown. A digest only shows the window. |
| Windows and macOS | No desktop app is built for them. Use the browser rows. | As in a browser. | As in a browser. | As in a browser. |
| Android app | By push, else from a sync. | By push only. None on a phone with no push service, or a server with no push key. | "On this device" in Settings. | The task, Today for an event, the workflow under review or paused, or Activity for "Notify me", in its workspace. A digest opens the app. |

Push needs `AQUAMARINE_VAPID_PRIVATE_KEY` (a key) and `AQUAMARINE_VAPID_SUBJECT` (a contact address) set on the server. From a sync, a notification shows only while it is unread and at most 10 minutes old, and once per device. A hidden browser tab asks the server every 30 seconds, less often when the browser slows its timers.

### The setting "On this device"

"On this device" is first in the "Notifications" group on the Workday tab of Settings. It is kept on the device, not in the member's preferences. The app never asks for leave when it starts, and a device that already has leave starts with the switch on. Off is kept through signing out and in.

| State | What the row shows |
|---|---|
| On | The switch is on. In a browser the line under it names the browser and system, such as "Firefox on Linux". The Android app shows no line. |
| Off | The switch is off, with the same line. Turning it on asks for leave. |
| Blocked, in a browser | The switch is off and cannot be used. "Blocked in Firefox's site permissions", with the browser's name, or "Blocked in the browser's site permissions" when the name is not known. |
| Blocked, in the Android app | The switch is off and cannot be used. "Blocked in Android's settings". |
| iPhone or iPad, not on the Home Screen, without notifications | The row is "On this iPhone" or "On this iPad" with no switch: "Add Aquamarine to the Home Screen first", then "Tap Share in Safari", "Tap Add to Home Screen" and "Open Aquamarine from there". |
| Desktop app, or another browser with no notifications | No row. |

Picking a reminder asks for leave too, but does not turn a switch that is off back on. While it is off, the device shows no system notifications, from push or from a sync.

### Notices for operators

The people who run the server (`AQUAMARINE_OPERATOR_EMAILS`) get a notification of the kind `recurring_job` when one of the server's recurring jobs stops working, and one when it works again. Each comes once, in the workspace the operator joined first, and quiet hours and digests don't hold it. It is in the list only and opens Server stats.

| When | Title |
|---|---|
| A daily job stopped | "The daily clean-up hasn't worked since 24 December", with the year when it isn't this one |
| A job that runs more often stopped | "The sending of reminders hasn't worked since 24 December at 14:05", in the workspace's time zone and format |
| It has not worked since the server first saw it | "since at least" in place of "since" |
| It works again | "The daily clean-up works again" |
| Several jobs stopped in one check, which runs each minute | "5 recurring jobs have stopped" |
| Several jobs work again in one check | "5 recurring jobs work again" |

A job has stopped when the server has run for two of the job's intervals plus the time one run may take, and at least an hour, without a success. Time in which the server was down doesn't count. While the server or its database is down, no notice comes. A server older than this rule doesn't record that a job worked. If one runs beside a newer server for an hour or more, a notice can come although the jobs work; the few seconds of a normal update cause none.

Server stats lists the jobs under "Recurring jobs", those that stopped first, each with "Last worked 5 min ago" or "No success recorded yet", and "Stopped" beside one that stopped. When the last try of a stopped job failed, its line goes on with "last try ended with an error", "last try took too long", "last try crashed" or "last try was cut off when the server stopped". A job that only starts other work is named so, such as "Start of the daily reports"; whether each mail or sync then worked isn't checked.

### Which events alert

Seven kinds show as system notifications. Every other kind is in the list only.

| Kind | Title and line under it | Opens |
|---|---|---|
| Task reminder (`task_reminder`) | The task's title. "Starts at HH:MM", or "Due <day>" for a task without a time. | The task. |
| Event reminder (`event_reminder`) | The event's title. "Starts at HH:MM". | Today. |
| A birthday, on the day (`birthday`), while "Upcoming dates" is on ([asks by itself](../today/asks-by-itself.md)) | "Maya’s birthday is today". | Today. |
| Digest (`digest`) | "Digest, N notifications". Their titles, joined by ", ". | No link. |
| Changes to review (`workflow_review`), when a workflow run ends with changes waiting | "<workflow> in Needs you", with up to three of the changes of all its runs under it, each in the words [needs you](../today/needs-you.md) has for one change, and "and 2 more". | The newest of [its cards](../today/needs-you.md#one-place), or the workflow when none waits. |
| Notify me (`workflow_notice`), when a workflow's "Notify me" step runs | The step's title, and its line when it has one. | Activity. |
| Workflow paused (`workflow_paused`), when a third failure in a row pauses a workflow | "<workflow> was paused after 3 failures". How to resume it, then the cause of the last failure. | The workflow, at the run that failed. |

HH:MM is in the workspace's time zone and follows its time format, so it can read "2:30 pm". A start on another day names the day: "Starts at 16:00 on Fri 18 Dec" in the system notification, and "Starts at 16:00 tomorrow" or "Starts at 16:00 on Fri 18" in the list. Once the start has passed, the list says "Was due to start at HH:MM". The start is the reminder's `data.starts_at`, and an event's end is `data.ends_at`. An event reminder stored before the server sent the end counts as ended a day after the start. A task reminder stored before the server sent the start counts as started 7 days after it was made, which is the longest lead.

An end-to-end encrypted event's title is never on the server, so its reminder is titled "Event", with only the start time under it. An event with a blank title is titled "Event" too. Task titles are not sealed. A push is encrypted for the device, so the push service cannot read the title, the line or the link. The server cuts the title and the line to 200 characters each.

**The interruption budget.** The three workflow kinds share the member's interruptions for the day (3 unless changed, [workflows](../workflows.md#the-interruption-budget)), and each one shown takes one. Past the budget they are listed but show no system notification. A run that both notifies the member and leaves changes to review takes two.

**Task reminders.** A task with a reminder ("Reminder" in the task editor's Add row: at the time, 5, 10, 15 or 30 minutes, 1 or 2 hours, or 1 or 2 days before) reminds its assignee. With no assignee it reminds the member who last set the reminder, or every member when an API client, the AI or an integration set it. A task assigned to an agent reminds nobody. The time is the task's scheduled time, or the workspace's "Work starts" time (09:00 unless changed) on its due date in the workspace's time zone. The editor's options name the moment each gives, such as "At 17:45 on Fri 18 Dec, 15 min before". A reminder is sent once for each time the task is set to: moving the task, changing its due date or changing how long before it the reminder comes sends a new one. When the task is renamed, a reminder already in the list gets the new title without another alert. It leaves the list when the task's time, due date or reminder changes, when someone else is to be reminded, and when the task is done, marked "won't do" or deleted. If the reminder was read, moving the task back sends nothing. If it was unread, it is sent again. The same goes for a deleted task that Undo makes again, with its subtasks, within 30 days of the delete: the server takes the times that were sent for from what it keeps of the deleted task. Reopening the task puts an unread reminder back in the list without another alert. If quiet hours were still holding it when the task was closed, it alerts when they end. If the task was closed before its reminder was sent and is reopened more than 5 minutes after its start, the reminder is listed without an alert. The same applies to a task that comes back when an AI merge is undone. When the task is given to someone else, they are reminded even if the reminder had already been sent and read. A task that is done or marked "won't do" gets none, and one found more than 12 hours late (the server was down, or the time was already past when it was set) is skipped. A reminder still counts on the bell once its start has passed, and keeps its place under "Waiting" until it is read.

**Event reminders.** Each member gets one before every event in the workspace that starts at a time, at the time they chose for that event in its sheet ("Reminder"), or else at the lead their "Event reminders" setting picks (10 minutes before unless changed; "Off" sends none). A choice is the member's own: nobody else's reminder of the event changes, and nobody else sees it. "No reminder" sends that member none. Each occurrence of a repeating event is reminded once. All-day events get none, and neither does an event made for a task that has a reminder of its own. Events from Google and from calendar feeds are reminded like any other. A reminder found more than 5 minutes after the event started is skipped, and so is one not sent yet when the event is finished with ["Done" on Today](../today/today-dashboard.md#event-done); one whose time has passed when the event is made, but before it starts, comes at once. For a repeating event it does not when that time passed more than 12 hours ago, so a long lead doesn't remind of several occurrences at once. A reminder of an event on another day names the day ("Starts at 15:00 on Wed 20 Jan"). When a member chooses a later time, or none, after their reminder was sent, it leaves the list, and comes again at the later time. A change of the "Event reminders" setting takes back no reminder that was sent, and sends none again. Neither does an event made from another that starts at the same time: a changed occurrence, or "This and following events". When an event is moved, deleted or made all-day after its reminder was sent, the reminder leaves the list, unless the event started more than 5 minutes ago. The event is reminded of again at its new time. A new title reaches the reminder at the next check, up to 5 minutes after the event started. Once the start has passed, the bell stops counting the reminder, and the next time the list opens the reminder is at the end of "Waiting". It stays unread. A reminder stored before the server sent `data.starts_at` counts as started 60 minutes after it was made, which was the longest lead then.

The server checks once a minute for due reminders and for events that moved or were renamed.

**Kinds that are only listed** include a member joining, an extension update, a failed integration sync ("<provider> sync failed"), an agent's change on Auto, the weekly agent report, one failed run of a workflow (`workflow_failed`), which opens that run, and the other workflow notices ([workflows](../workflows.md)). The daily and weekly reports go by email ([week report](../today/week-report.md)).

### Push

- *One workspace.* A browser or phone gets pushes for the workspace it subscribed for last. In a browser, a tab on another workspace shows that one's notifications from its sync.
- *Held notifications.* A notification held for quiet hours or a digest is pushed when it is released. A held review whose changes were all accepted or dismissed meanwhile is marked read instead, and of a workflow's several held ones only the newest is released. One that is already in the list stays unread, with the new changes, until the held one is released.
- *Changes dealt with.* The line under a workflow's newest review follows each change that is accepted or dismissed. When none waits for the member any more, the notification is marked read. It then says "<workflow> has nothing left to review", and the list leaves its row out, or it says "<workflow> has 1 change that failed" when a change accepted since the notification could not be made, unless the workflow still has undecided changes that it leaves out, such as those of a workflow on Suggest. In that case it keeps its words, but leaves "Waiting". It returns there when the workflow goes back to Ask. The notification of a workflow's first changes on Auto is marked read when one of them is undone or the workflow leaves Auto, and after an undo it says how many were undone. When its run is deleted, only its title is left. A notification that was already read gets the new words too and stays read. Neither kind pushes again or takes an interruption ([workflows](../workflows.md)).
- *Time limit.* The push service keeps a push until 10 minutes after the notification became visible to the member. A device that is unreachable for longer gets no system notification, and the record stays in the list.
- *Reading one* in the app, on any device, closes its system notification at the next sync here. So does a reminder leaving the list because its event was moved, deleted or made all-day, or because its task was moved, finished or deleted.
- *Android push service.* Pushes come through the phone's UnifiedPush app when it has one, and otherwise through Google Play services. With several UnifiedPush apps, Android can ask which one to use when the switch is turned on or a reminder is first picked.
- *Android channels.* Android's settings list two: "Reminders", for task and event reminders, and "Reviews and digests", for the digest and the three workflow kinds.

### Sign-out, workspace switch and a changed push address

| Event | Browser | Android app |
|---|---|---|
| Sign-out | The subscription is removed. A subscribed browser also closes the system notifications showing. | The subscription is removed and the system notifications showing are cleared. |
| Workspace switch, online | The subscription moves to the new workspace. | The system notifications showing are cleared, and the phone gets pushes for the new workspace. A push for another workspace is not shown. |
| Workspace switch, offline | The server keeps pushing the old workspace to this browser. The new one alerts from a sync. This lasts until the app is back online. | No push shows. Alerts come from a sync. This lasts until the app is back online. |
| The push address changes or ends | With the app open on the workspace that gets the pushes, at once when the browser reports it; until the server has the new address, alerts come from a sync. With the app closed, when it next starts; pushes to the old address are lost until then. | With the app open, at once. With the app closed, when the app next starts; pushes to the old address are lost until then. |

The desktop app has no subscription. When the push service answers that an address is gone, the server deletes it. When the server can't be reached to save a subscription, the app tries again once it is back online. Ending a session or a membership deletes its subscription too.

**Android, a UnifiedPush app installed later.** Once the phone has registered through a push service, the app keeps using that one. A UnifiedPush app installed afterwards is used after "On this device" is turned off and on again.

## Status notes

- A note shows at the bottom of the window for 2.5 seconds, above anything that stays along the bottom under it (a bar is cleared whole; a tall column or dialog, only its buttons and fields). On a phone it is a strip along the top edge that moves the screen, the first-run steps and any full-screen sheet down by its height while it shows, so it never covers a field, the bottom bar, the keyboard or the toolbar docked above it; a centred dialog gets shorter by the same height. Errors and warnings stay for 6 seconds. A note with a button, such as Undo, stays 8 seconds.
- One note at a time; a new note replaces the old one. The exception is a message on its way to another person: "Sending to <name>" with "Undo" stays for its whole 5 seconds, has no close button, and other notes show above it ([needs you](../today/needs-you.md)).
- A dialog that stays open after an undoable action leaves its note's button clickable: a click on the note doesn't count as a click outside the dialog, so Undo works without closing it. One rule on `#note` in `clients/app/src/styles/app/toast.css` does this for every dialog.
- Tab stays inside an open dialog. The Undo shortcut (Ctrl/Cmd+Z unless [changed](../settings/preferences.md)), pressed outside a text field, then undoes the change that the note on screen offers to undo, or [ink](../notes/handwriting.md#erasing) written in that dialog when that is newer, and nothing else. It hides the note as its button does, and holding the key down undoes once. Screen readers can still read the note and reach its button.
- An action that fails without a message shows "That didn't work. Try again."
- A write the server refuses shows its message as an error note.
- Losing the server shows no status note. While some changes are held only in memory, the warning "Some changes aren't saved on this device yet. Keep the app open until they sync." stays ([sync status](sync-status.md#losing-the-connection)).

Timings are owned by [actions and input](../foundations/actions-and-input.md).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Unread news | Under "Waiting", and a dot on the bell. | Marking it read moves it to "Changes" and lowers the count. |
| No unread news | No "Mark all read" button. The bell has a dot only for an unread notification that waits, or an offer of Auto, without a card in Needs you. | No effect. |
| Narrow window | Same list; a full-screen sheet on a phone. | No effect. |
| Web, desktop and Android | Same list. System notifications differ ([platforms](#what-each-platform-does)). | No effect. |
| Hidden window | The desktop app, hidden in the tray, still receives notifications as they are made. A hidden browser tab closes its live connection and asks the server every 30 seconds. | Same. |
| Encrypted workspace | Same list. An encrypted event's reminder is titled "Event". | No effect. |
| Member | A notification is for one member, or for every member when it has no member (the sync error is for every member). Each member's read state is their own (`notification_reads`). | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the popover. | Same. |
| Click outside | Closes the popover. | Same. |
| Navigate away | The popover and the drawer close when the address changes. | Same. |
| Switch workspace | The list is replaced by the new workspace's. | Same. An answer to a workflow's question about Auto that was sent completes in its workspace, with no notice in the other one. |
| Window hidden or closed | The popover is not saved. Read marks are queued and kept on this device. | Same. |
| Server unreachable | Marking read works offline: it is queued. | Same. |
| Signed out | The list is cleared. | Same. |
| Key unavailable | No interaction. | No interaction. |
| Changed elsewhere | A notification read on another device shows as read within 30 seconds. | Same. |
| Deleted elsewhere | Not confirmed whether the interface can delete a notification. It shows no delete control. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A member sees notifications made for them and those made for every member. An API token needs the notifications scope to read or mark them.

**Encryption.** The server stores notification titles and lines in plain text. An encrypted event's title is not among them ([which events alert](#which-events-alert)).

**Offline and sync.** Notifications arrive through the change feed. Reading them and marking them read both work offline; the writes wait in the outbox.

**Other devices and members.** Read state follows the member across their devices. One member reading a notification does not mark it read for the others.

**History and undo.** No undo for marking read.

**Containers.** Notifications belong to one workspace.

**Archived and locked state.** A notification whose link points to an archived or deleted item opens it as navigation does ([navigation](../foundations/navigation.md#interactions-with-other-systems)).

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension update makes a notification.

**AI and MCP.** The "Changes" tab lists changes the AI, a workflow or an MCP client made, with Undo for those the member's own AI made and for a deleted task, event or collection ([activity](activity.md)).

**Notifications and webhooks.** Reminders, digests and three kinds of workflow notification also show as system notifications ([which events alert](#which-events-alert)). The server marks a notification of any kind read or unread.

*Quiet hours and the digest.* Both are each member's own ("Notifications" on the Workday tab, [preferences](../settings/preferences.md)), in a shared workspace too, and their times are read in the workspace's time zone.

- *Quiet hours.* A notification made for a member between "From" and "Until" is held back from that member: it is not in their list, not counted on the bell and not synced to their devices. When quiet hours end it appears, dated from then, so a reminder held overnight still shows as a system notification. Reminders are held too. A notification for every member is held only from the members whose quiet hours it falls in.
- *The digest.* With "Daily digest" on, notifications that are not reminders wait for the next "Digest at" time. Reminders never wait for it. When two or more come out together, the member gets one unread "digest" notification, and the bundled ones are in the list already marked read. A single one comes out on its own.
- A digest time inside quiet hours waits for their end.
- *Focus and meetings.* A notification that is not a reminder, made while the member is in a focus session or in a meeting ([presence](presence.md)), is held back from them for as long as either lasts. Reminders are not held for them. When neither is on, what was held comes out at once, or at the end of quiet hours that began meanwhile; it doesn't wait for the digest time. Two or more that come out together make one digest, as above, whether or not "Daily digest" is on. A meeting counts only for a member who used a device within their idle time, so one who is away has nothing held for it.
- The server checks once a minute, and reads each member's settings again each time: turning quiet hours or the digest off releases what they held within a minute, and moving a time moves what waits for it. A time the clock skips at a daylight saving change is read an hour later; a time the clock passes twice is the first one.

Design: options compared were (A) a switch for each that shows its times only while on, as the "Hours" row and the double-click speed already do, and as iOS Focus schedules and Slack's notification schedule work; (B) the time fields always shown and greyed out while off; (C) one select of ready-made ranges. A was picked: it shows the state in the switch itself, keeps the group to three rows while off, and reuses the Workday tab's controls.

**Preferences.** "Event reminders", "Quiet hours", "Quiet from" and "Daily digest" with "Digest at", each member's own. "On this device" is kept per device ([the setting](#the-setting-on-this-device)).

## Edge cases

- The count in the bell's name is the number itself, not a capped "9+". Not confirmed for large counts.
- A notification with no link or an unknown link is marked read and nothing opens.
- Two clicks on the same unread row queue one read write; the second click only follows the link again.
- A member who leaves while a notification is held for them never gets it; the hold is dropped at the next check.
- Sync errors, which integrations save on their own, are held the same way.
- In the desktop app, a click on a system notification sent before the app was restarted or reloaded does nothing.
- A click on a system notification opens its item and does not mark the notification read in the list. Opening a paused workflow's runs marks its pause read, and opening a workflow with nothing left to review marks its review read. A "Notify me" stays unread until it is opened or marked read in the list.
- No system notification has an Undo button: the client receives no receipt to undo yet.

## Open questions and verification

- **Not confirmed:** a click on a real system notification in the Linux desktop app. On Wayland the compositor may mark the window as urgent instead of focusing it.
- **Not confirmed:** a real push, in any browser: with the tab closed, with every window closed, and from the Home Screen app on an iPhone.
- **Not confirmed:** which browsers report an ended subscription to the app (`pushsubscriptionchange`). When one doesn't, the server has deleted the address and the browser still counts as subscribed, so neither push nor a sync shows a system notification until the app next starts or switches workspace.
- **Not confirmed:** push in the Android app, which was compiled but not run on a real device: registering through Google Play services and through a UnifiedPush app, a push with the app closed and while the phone sleeps, a tap, and the release build. Google's documentation does not say that it treats a push the server marks urgent as high priority; a normal one can wait until the phone wakes.
- **Not confirmed:** whether the palette entry works while the drawer is closed.
- Kept tests of the notices for operators: contract cases `recurring/operators-are-told-once`, `recurring/downtime-and-clocks-raise-nothing` and `recurring/failures-keep-only-their-kind`; `clients/app/test/server_stats.test.tsx` "shows the numbers of an older server, which sends no jobs".
- Kept tests: `clients/app/test/notifications.test.tsx` "maps the Rails paths notifications carry to client routes"; "opens news from Waiting on a click, which marks it read and moves it to Changes at its own time"; "keeps a review and a question under Waiting with their buttons after Mark all read, which moves only the news"; "shows a notification with nowhere to go as text with its own Mark read"; "moves a workflow with two read reviews to Changes when a sync says that nothing is left, though the older one still says it waits"; "gives Changes one line for each run and one a day for a client's saves, folds its calls of one kind into a line that opens to each with its Undo, and leaves out the member's own and sent notifications"; "asks whether a workflow may save without asking as a question under Waiting, with Undo on either answer, and takes one answer at a time"; "undoes a run's changes from its line under Changes, which keeps the focus, says only what the server undid, and lists what a sync brings". A read notification waits until it is dealt with: "workflow-notices/read-ones-wait-until-dealt-with" (`workflow_notices.rs`). Contract cases (`crates/aquamarine-contract/tests/cases/focus.rs`): "focus/notifications", "focus/notifications-per-member"; (`notifications.rs`): "notifications/quiet-hours-hold-per-member", "notifications/event-reminders-once-and-sealed-untitled", "notifications/event-reminder-follows-its-event", "notifications/task-reminder-follows-its-task", "notifications/held-task-reminder-alerts-after-reopening", "notifications/focus-and-meetings-hold-until-they-end"; (`tasks.rs`): "tasks/reminder-once-for-each-time", "tasks/reminder-unsent-is-sent-later". Hold, release and digest times, with time zones and daylight saving changes, are unit tests in `crates/aquamarine-server/src/routes/notifications.rs`; the event reminder window and sealed titles in `src/reminders.rs`. `clients/app/test/reminder_alerts.test.ts` covers which kinds show as system notifications, `test/platform.test.ts` a click on one that the desktop app or a browser tab showed from a sync, `test/web_push.test.tsx` the browser's subscription and the "On this device" row, `test/android_push.test.ts` when the Android app registers, clears and unregisters, `NoticeTest.kt` (`clients/app/src-tauri/gen/android/app/src/test`, not run by CI) what the Android app accepts from a push, `test/sw_push.test.ts` what the service worker shows for a push, opens on a click and tells the app when a subscription ends, and `test/live.test.ts` which windows keep the live connection while hidden. The offline read test, "runs a focus session and marks notifications offline, sending the session with its own times once back" (`clients/app/test/store.test.js`), is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).

Verified against Aquamarine commit `6c315384fef594289cca550de73c06ae8aa2e824`.
