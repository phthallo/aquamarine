# Notifications

## Summary

Three things are called notifications, and this document covers them.

- **The notifications list.** Records the server makes, such as reminders, sync errors and workflow notices ([which events alert](#which-events-alert)). A bell button at the right end of the [header row](sidebar.md#the-header-row) opens a popover that lists them. On a phone the bell is in the top bar and opens the list as a full-screen sheet ([narrow window](narrow-window.md)). A row that opens something ends in a chevron. The bell shows a dot while a row of the list needs the member, and its name, tooltip and popover give the number of those rows. A row needs the member while it is unread, except extension updates and reminders of events that have started. The list holds at most 50 notifications.
  - *Crash reports.* Until the member answers the crash report question, this device adds one item of its own to the list, "Crash reports are off", with what a report holds under it and the buttons "Turn on" and "Settings". It starts unread and counts on the bell like the others. "Turn on" sends the consent, which takes the item away. "Settings" marks it read and opens Settings > About > Diagnostics. Answering in onboarding, in Settings or on another device also takes it away. It is not shown while onboarding or a joining member's steps are open, or while the workspace is still loading. Read state is kept on this device per person.
  - *Extensions turned on from other devices.* Also an item of this device's own, with "Turn off everywhere" ([manage extensions](../extensions/manage-extensions.md)).
  - *Not by you.* Under the notifications the popover has a section of receipts for changes that other writers made: members, the AI, workflows, clients and extensions ([activity](activity.md)). It is not a notification and the bell does not count it.
- **System notifications.** The alerts the browser, desktop or phone shows outside the app ([system notifications](#system-notifications)).
- **Status notes.** The short message at the bottom of the window that reports what just happened ("Saved", an error). They are not records and are not in the list.

The old Notifications screen no longer exists. The route `notifications` opens Today ([navigation](../foundations/navigation.md)). Notification records follow [records and sync](../foundations/records-and-sync.md) like any other record.

## The simple case

An integration sync fails. The server makes a notification and the bell shows a dot. The user clicks the bell. The popover lists the notification in bold with the time it was made. They click it. It turns read for them and the dot goes away; other members still see it as unread. The link points at "settings/connections", and the app opens Settings (the root, not the Connections tab). A notification with no link the app knows only turns read.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: click on the bell, or palette "Notifications"
    Open --> Closed: Escape, click outside
    Open --> Followed: click a row
    Followed --> Closed: path has a screen, row marked read
    Open --> Open: "Mark all read"
```

### Starting

The popover opens under the bell button in the header row, from the bell or from the palette entry "Notifications". In a narrow window the bell is in the top bar, and both open the full-screen sheet.

The popover is 360 px wide and at most 60% of the window high; longer lists scroll.

### Ending at once

Closing the popover without a click on a row changes nothing. Unread notifications stay unread.

### Becoming extended

There is no extended phase for the list: each click is one complete step.

### While extended

The heading "Notifications" shows "<n> new" while a row needs the member, and a "Mark all read" button while something is unread. The number counts rows, so a workflow's folded notifications count once, and it is the same number as on the bell.

The list shows the rows that need the member first, then a line and the rest; inside each group unread comes before read and the newest is first. Unread extension updates and unread reminders of events that have started are in the second group, with a grey dot and a title of normal weight. Each row shows the title, the time since it was made (such as "2 h ago") and the body in a muted colour, cut to two lines. Long words and addresses wrap inside the popover. Unread rows have a stronger title. An empty list shows "No notifications".

Some notifications share a row:

- A workflow's repeated "changes to review" or failure notifications fold into the newest. Failures and pauses show "<n> times"; "changes to review" does not, because its title gives the total. A click marks all of them read.
- One day's updates of an extension are one row. When several extensions updated that day, the row reads "<n> extensions updated" and opens to show each, which marks them read.

A row whose link the app has no screen for is plain text, not a button, with its own "Mark read" button (24 px tall) while unread; its body is shown in full, since nothing else opens it. A `workflow_limited` row (a workflow ran with only a client's or a connected account's access, or did not run) is also not one button: its title opens the workflow, its body is shown in full, and while it is unread "Give full access" and "Keep limited" sit on a row of their own under the body, 44 px tall under a coarse pointer. After "Give full access" a note says "<client> has full access to <workflow>". When the server answers either with 404 or 422, the row is marked read and a note says "That workflow or client no longer exists." ([workflows](../workflows.md)). An unread notification of a workflow's first changes on Auto has "Back to Ask" ([standing agents](../agents/standing.md#offering-auto)).

A right click on a row offers what the row does: "Open", its own buttons, or "Mark read".

Under the list, the section "Not by you" has the link "All activity", which opens Activity ([activity](activity.md)), and up to 10 receipts. They are the newest receipts that were not made by the signed-in member, picked from the newest 30 the server answers. Each row reads like a row of Activity (the writer, what it did, the record's name, the time, and "Undo" where it can work); the time is worded as in the list, such as "4 h ago". Notifications that a workflow or the AI sent are left out, because the list above has them; Activity shows them. The section is not shown when no receipt qualifies or the request fails. "Mark all read" does not touch it. A click on a record's name opens the record; whether the popover then closes is not confirmed.

### Finishing

- **Click on a row.** If it was unread, it is marked read on this device at once and the write is queued ([records and sync](../foundations/records-and-sync.md)). Then the row's link is followed. The link is an address the server made; the app turns it into a route:
  - `routines/<id>` opens that routine: the run in progress if there is one, otherwise the Start view, which starts a run only on "Start" ([routine runs](../routines/routine-runs.md#starting)).
  - `pages/<id>` opens that note.
  - `tasks/<id>` opens that task.
  - `settings/ai?workflow=<id>` (a workflow notification) opens the "Workflows and agents" screen (route `workflows?workflow=<id>`), with that workflow's runs open. The notice before a workflow's key copy ends and the notice that a copy was removed because a collection moved to a new key use it too.
  - `settings/encryption`, `settings/workspace` and `settings/extensions` open that section of Settings. The notification a member gets when another member gives a workflow a key copy uses the first ([workflows](../workflows.md#key-copies)).
  - any other address beginning with `settings` opens Settings (the root, whatever follows).
  - `today`, `tasks`, `agents` or `activity` (a workflow's "Notify me") open that screen. `inbox` opens the Tasks list view filtered to the status "Unscheduled".
  - any other address opens nothing: the row is plain text, and "Mark read" marks it.
  Following a row also closes the popover and the sidebar drawer.
- **"Mark all read".** Every unread notification on this device is marked read at once, and one write is queued. It marks them read for the signed-in member only.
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

### Which events alert

Six kinds show as system notifications. Every other kind is in the list only.

| Kind | Title and line under it | Opens |
|---|---|---|
| Task reminder (`task_reminder`) | The task's title. "Starts at HH:MM", or "Due <day>" for a task without a time. | The task. |
| Event reminder (`event_reminder`) | The event's title. "Starts at HH:MM". | Today. |
| Digest (`digest`) | "Digest · N notifications". Their titles, joined by " · ". | No link. |
| Changes to review (`workflow_review`), when a workflow run ends with changes waiting | "<workflow> has 2 changes to review", counting all its runs, with up to three of the changes under it. | The workflow. |
| Notify me (`workflow_notice`), when a workflow's "Notify me" step runs | The step's title, and its line when it has one. | Activity. |
| Workflow paused (`workflow_paused`), when a third failure in a row pauses a workflow | "<workflow> was paused after 3 failures". How to resume it, then the last error. | The workflow's runs. |

HH:MM is in the workspace's time zone and follows its time format, so it can read "2:30 pm". A start on another day names the day: "Starts at 16:00 on Fri 18 Dec" in the system notification, and "Starts at 16:00 tomorrow" or "Starts at 16:00 on Fri 18" in the list. Once the start has passed, the list says "Was due to start at HH:MM". The start is the reminder's `data.starts_at`. A task reminder stored before the server sent that counts as started 7 days after it was made, which is the longest lead.

An end-to-end encrypted event's title is never on the server, so its reminder is titled "Event", with only the start time under it. An event with a blank title is titled "Event" too. Task titles are not sealed. A push is encrypted for the device, so the push service cannot read the title, the line or the link. The server cuts the title and the line to 200 characters each.

**The interruption budget.** The three workflow kinds share the member's interruptions for the day (3 unless changed, [workflows](../workflows.md#the-interruption-budget)), and each one shown takes one. Past the budget they are listed but show no system notification. A run that both notifies the member and leaves changes to review takes two.

**Task reminders.** A task with a reminder ("Reminder" in the task editor's Add row: at the time, 5, 10, 15 or 30 minutes, 1 or 2 hours, or 1 or 2 days before) reminds its assignee. With no assignee it reminds the member who last set the reminder, or every member when an API client, the AI or an integration set it. A task assigned to an agent reminds nobody. The time is the task's scheduled time, or the workspace's "Work starts" time (09:00 unless changed) on its due date in the workspace's time zone. The editor's options name the moment each gives, such as "At 17:45 on Fri 18 Dec · 15 min before". A reminder is sent once per time the task is set to: moving the task, changing its due date or changing the reminder sends it again, but not for a time it was already sent for, so moving a task and undoing the move sends nothing more. A task that is done or marked "won't do" gets none, and one found more than 12 hours late (the server was down, or the time was already past when it was set) is skipped. A reminder still counts once its start has passed, and stays with the rows that need the member.

**Event reminders.** Each member gets one before every event in the workspace that starts at a time, at the lead their "Event reminders" setting picks (10 minutes before unless changed; "Off" sends none). Each occurrence of a repeating event is reminded once. All-day events get none, and neither does an event made for a task that has a reminder of its own. Events from Google and from calendar feeds are reminded like any other. A reminder found more than 5 minutes after the event started is skipped; one whose time has passed when the event is made, but before it starts, comes at once. Events have no reminder of their own, so the member's setting is the only one. When an event is moved, deleted or made all-day after its reminder was sent, the reminder leaves the list, unless the event started more than 5 minutes ago. The event is reminded of again at its new time. Once the start has passed, the list stops counting the reminder, and the next time it opens it shows the reminder below the rows that need the member. It stays unread. A reminder stored before the server sent `data.starts_at` counts as started 60 minutes after it was made, which is the longest lead.

The server checks once a minute for due reminders and for events that moved.

**Kinds that are only listed** include a member joining, an extension update, a failed integration sync ("<provider> sync failed"), an agent's change on Auto, the weekly agent report, one failed run of a workflow (`workflow_failed`), and the other workflow notices ([workflows](../workflows.md)). The daily and weekly reports go by email ([week report](../today/week-report.md)).

### Push

- *One workspace.* A browser or phone gets pushes for the workspace it subscribed for last. In a browser, a tab on another workspace shows that one's notifications from its sync.
- *Held notifications.* A notification held for quiet hours or a digest is pushed when it is released. A held "changes to review" whose changes were all accepted or dismissed meanwhile is marked read instead, and of a workflow's several held ones only the newest is released. One that is already in the list stays unread, with the new number, until the held one is released.
- *Changes dealt with.* The number in a workflow's newest "changes to review" follows each change that is accepted or dismissed. When none waits for the member any more, the notification is marked read. It then says "<workflow> has nothing left to review", unless the workflow still has undecided changes that the number leaves out, such as those of a workflow on Suggest. In that case it keeps its words. The notification of a workflow's first changes on Auto is marked read when one of them is undone or the workflow leaves Auto, and after an undo it says how many were undone. When its run is deleted, only its title is left. A notification that was already read gets the new words too and stays read. Neither kind pushes again or takes an interruption ([workflows](../workflows.md)).
- *Time limit.* The push service keeps a push until 10 minutes after the notification became visible to the member. A device that is unreachable for longer gets no system notification, and the record stays in the list.
- *Reading one* in the app, on any device, closes its system notification at the next sync here. So does a reminder leaving the list because its event was moved, deleted or made all-day.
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
- A dialog that stays open after an undoable action leaves its note's button clickable: a click on the note doesn't count as a click outside the dialog, so Undo works without closing it. The file viewer does this (`onInteractOutside` and `body:has(.file-view) #note` in `clients/app/src/screens/file_view.tsx` and `styles/files.css`); any other dialog that stays open after an action with Undo should do the same.
- An action that fails without a message shows "That didn't work. Try again."
- A write the server refuses shows its message as an error note.
- Losing the server shows no status note. While some changes are held only in memory, the warning "Some changes aren't saved on this device yet. Keep the app open until they sync." stays ([sync status](sync-status.md#losing-the-connection)).

Timings are owned by [actions and input](../foundations/actions-and-input.md).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Unread notifications | Bold title, dot on the bell. | Marking read removes the weight and lowers the count. |
| Nothing unread | No dot; no "Mark all read" button. | No effect. |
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
| Switch workspace | The list is replaced by the new workspace's. | Same. |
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

**AI and MCP.** The "Not by you" section lists changes the AI, a workflow or an MCP client made, with Undo for those the member's own AI made ([activity](activity.md)).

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

- The count in the bell's name and the popover is the number itself, not a capped "9+". Not confirmed for large counts.
- A notification with no link or an unknown link is marked read and nothing opens.
- Two clicks on the same unread row queue one read write; the second click only follows the link again.
- A member who leaves while a notification is held for them never gets it; the hold is dropped at the next check.
- Sync errors, which integrations save on their own, are held the same way.
- In the desktop app, a click on a system notification sent before the app was restarted or reloaded does nothing.
- A click on a system notification opens its item and does not mark the notification read in the list. Opening a paused workflow's runs marks its pause read, and opening a workflow with nothing left to review marks its review read. A "Notify me" stays unread until it is opened or marked read in the list.
- No system notification has an Undo button: the client receives no receipt to undo yet.

## Open questions and verification

- **Looks like a bug (low):** a sync error's link `settings/connections` opens the Settings root, not the Connections tab (`clients/app/src/screens/notifications.tsx`).
- **Not confirmed:** a click on a real system notification in the Linux desktop app. On Wayland the compositor may mark the window as urgent instead of focusing it.
- **Not confirmed:** a real push, in any browser: with the tab closed, with every window closed, and from the Home Screen app on an iPhone.
- **Not confirmed:** which browsers report an ended subscription to the app (`pushsubscriptionchange`). When one doesn't, the server has deleted the address and the browser still counts as subscribed, so neither push nor a sync shows a system notification until the app next starts or switches workspace.
- **Not confirmed:** push in the Android app, which was compiled but not run on a real device: registering through Google Play services and through a UnifiedPush app, a push with the app closed and while the phone sleeps, a tap, and the release build. Google's documentation does not say that it treats a push the server marks urgent as high priority; a normal one can wait until the phone wakes.
- **Not confirmed:** whether the palette entry works while the drawer is closed.
- **Not confirmed:** whether the popover closes when a record is opened from a receipt in "Not by you". `ReceiptLine` opens the record through `nav`; the popover closes when the address changes (see "Navigate away" above). The section's tests are in [activity](activity.md#open-questions-and-verification).
- Kept tests: `clients/app/test/notifications.test.tsx` "maps the Rails paths notifications carry to client routes"; "lists unread first, marks one read on click and follows its path"; "shows a notification with nowhere to go as text with its own Mark read". Contract cases (`crates/aquamarine-contract/tests/cases/focus.rs`): "focus/notifications", "focus/notifications-per-member"; (`notifications.rs`): "notifications/quiet-hours-hold-per-member", "notifications/digest-bundles-held-ones", "notifications/event-reminders-once-and-sealed-untitled", "notifications/event-reminder-follows-its-event", "notifications/focus-and-meetings-hold-until-they-end", "notifications/limited-run-and-weekly-report-marked-read"; (`tasks.rs`): "tasks/reminder-once-for-each-time", "tasks/reminder-unsent-is-sent-later". Hold, release and digest times, with time zones and daylight saving changes, are unit tests in `crates/aquamarine-server/src/routes/notifications.rs`; the event reminder window and sealed titles in `src/reminders.rs`. `clients/app/test/reminder_alerts.test.ts` covers which kinds show as system notifications, `test/platform.test.ts` a click on one that the desktop app or a browser tab showed from a sync, `test/web_push.test.tsx` the browser's subscription and the "On this device" row, `test/android_push.test.ts` when the Android app registers, clears and unregisters, `NoticeTest.kt` (`clients/app/src-tauri/gen/android/app/src/test`, not run by CI) what the Android app accepts from a push, `test/sw_push.test.ts` what the service worker shows for a push, opens on a click and tells the app when a subscription ends, and `test/live.test.ts` which windows keep the live connection while hidden. The offline read test, "runs a focus session and marks notifications offline, sending the session with its own times once back" (`clients/app/test/store.test.js`), is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).

Verified against Aquamarine commit `6c315384fef594289cca550de73c06ae8aa2e824`.
