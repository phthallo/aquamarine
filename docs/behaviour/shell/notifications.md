# Notifications

## Summary

Two different things are called notifications in the app, and this document covers both.

- **The notifications list.** Records made by the server (a failed integration sync, "<provider> sync failed", and the workflow notifications described in [workflows](../workflows.md)). A bell button in the sidebar header opens a popover that lists them; on a phone the bell is in the top bar and opens the list as a full-screen sheet ([narrow window](narrow-window.md)). A row that opens something ends in a chevron. The bell shows the number of unread ones for the signed-in member. The list holds at most 50 notifications.
- **Crash reports.** Until the member answers the crash report question, this device adds one item of its own to the list, "Crash reports are off", with what a report holds under it and the buttons "Turn on" and "Settings". It starts unread and counts on the bell like the others. "Turn on" sends the consent, which takes the item away; "Settings" marks it read and opens Settings > About > Diagnostics. Answering in onboarding, in Settings or on another device also takes it away. It is not shown while onboarding or a joining member's steps are open, or while the workspace is still loading. Read state is kept on this device per person.
- **Extensions turned on from other devices.** Also an item of this device's own, with "Turn off everywhere" ([manage extensions](../extensions/manage-extensions.md)).
- **Not by you.** Under the notifications the popover has a section of receipts for changes that other writers made: members, the AI, workflows, clients and extensions ([activity](activity.md)). It is not a notification and the bell does not count it.
- **Status notes.** The short message at the bottom of the window that reports what just happened ("Back online.", an error). They are not records and are not in the list.

The old Notifications screen no longer exists; the route `notifications` opens Today ([navigation](../foundations/navigation.md)). Notification records follow [records and sync](../foundations/records-and-sync.md) like any other record.

## The simple case

An integration sync fails. The server makes a notification and the bell shows a badge with "1". The user clicks the bell. The popover lists the notification in bold with the time it was made. They click it. It turns read for them and the badge goes away; other members still see it as unread. The integration error's link points at "settings/connections", and the app opens Settings (the root, not the Connections tab). A notification with no link the app knows only turns read.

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

The popover opens from the bell button in the sidebar header or from the palette entry "Notifications". The bell is in the sidebar; in a narrow window it is reachable through the drawer, and the palette entry opens the same popover. Not confirmed whether the popover shows correctly when opened from the palette while the drawer is closed.

The popover is 360 px wide and at most 60% of the window high; longer lists scroll.

### Ending at once

Closing the popover without a click on a row changes nothing. Unread notifications stay unread.

### Becoming extended

There is no extended phase for the list: each click is one complete step.

### While extended

The list shows unread notifications first, then read ones; inside each group the newest is first. Each row shows the title, the body on the line below in a muted colour (when there is one, cut to two lines) and, under them, the time since it was made, such as "2 h ago". Long words and addresses wrap inside the popover. Unread rows have a stronger title. An empty list shows "No notifications". A row whose link the app has no screen for is plain text, not a button, with its own "Mark read" button (24 px tall) beside the time while unread; its body is shown in full, since nothing else opens it. A `workflow_limited` row (a workflow ran with only a client's or a connected account's access) is also not one button: its title opens the workflow and has the time beside it, its body is shown in full, and while it is unread "Give full access" and "Keep limited" sit on a row of their own under the body, 44 px tall under a coarse pointer. After "Give full access" a note says "<client> has full access to <workflow>". When the server answers either with 404 or 422, the row is marked read and a note says "That workflow or client no longer exists." ([workflows](../workflows.md)).

The heading "Notifications" has a "Mark all read" button, shown only while something is unread.

Under the list, the section "Not by you" has the link "All activity", which opens Activity ([activity](activity.md)), and up to 10 receipts. They are the newest receipts that were not made by the signed-in member, picked from the newest 30 the server answers. Each row reads like a row of Activity (the writer, what it did, the record's name, the time, and "Undo" where it can work); a receipt from a day other than today shows the day before the time. The section is not shown when no receipt qualifies or the request fails. "Mark all read" does not touch it. A click on a record's name opens the record; whether the popover then closes is not confirmed.

### Finishing

- **Click on a row.** If it was unread, it is marked read on this device at once and the write is queued ([records and sync](../foundations/records-and-sync.md)). Then the row's link is followed. The link is an address the server made; the app turns it into a route:
  - `routines/<id>` opens that routine: the run in progress if there is one, otherwise the Start view, which starts a run only on "Start" ([routine runs](../routines/routine-runs.md#starting)).
  - `pages/<id>` opens that note.
  - `tasks/<id>` opens that task.
  - `settings/ai?workflow=<id>` (a workflow notification) opens the "Workflows" screen (route `workflows?workflow=<id>`), with that workflow's runs open. The notice before a workflow's key copy ends and the notice that a copy was removed because a collection moved to a new key use it too.
  - `settings/encryption` opens Settings, "Encryption". The notification a member gets when another member gives a workflow a key copy uses it ([workflows](../workflows.md#key-copies)).
  - any other address beginning with `settings` opens Settings (the root, whatever follows).
  - `today` or `tasks` open that screen. `inbox` opens the Tasks list view filtered to the status "Unscheduled".
  - any other address opens nothing: the row is plain text, and "Mark read" marks it.
  Following a row also closes the popover and the sidebar drawer.
- **"Mark all read".** Every unread notification on this device is marked read at once, and one write is queued. It marks them read for the signed-in member only.
- A refused read write shows the server's message as an error note, and the row goes back to unread.

The row does not become unread again once read; there is no "mark as unread" in the interface.

## Status notes

- A note shows at the bottom of the window for 2.5 seconds, above anything that stays along the bottom under it (a bar is cleared whole; a tall column or dialog, only its buttons and fields). On a phone it is a strip along the top edge that moves the screen, the first-run steps and any full-screen sheet down by its height while it shows, so it never covers a field, the bottom bar, the keyboard or the toolbar docked above it; a centred dialog gets shorter by the same height. Errors and warnings stay for 6 seconds. A note with a button, such as Undo, stays 8 seconds.
- One note at a time; a new note replaces the old one.
- A dialog that stays open after an undoable action leaves its note's button clickable: a click on the note doesn't count as a click outside the dialog, so Undo works without closing it. The file viewer does this (`onInteractOutside` and `body:has(.file-view) #note` in `clients/app/src/screens/file_view.tsx` and `styles/files.css`); any other dialog that stays open after an action with Undo should do the same.
- An action that fails without a message shows "That didn't work. Try again."
- A write the server refuses shows its message as an error note.
- Losing the server shows the warning "Can't reach the server. Changes are saved on this device and sync once you're back online." While some changes are held only in memory, it says instead "Can't reach the server. Some changes aren't kept on this device yet. Keep the app open until you're back online." Getting it back shows "Back online." ([sync status](sync-status.md)).

Timings are owned by [actions and input](../foundations/actions-and-input.md).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Unread notifications | Bold title, count on the bell. | Marking read removes the weight and lowers the count. |
| Nothing unread | No badge; no "Mark all read" button. | No effect. |
| Narrow window | Same list and popover. | No effect. |
| Web app and desktop app | Same. Reminders, digests and changes to review also show as system notifications ([below](#interactions-with-other-systems)). | No effect. |
| Hidden window | The desktop app, hidden in the tray, still receives notifications as they are made. A hidden browser tab closes its live connection and asks the server every 30 seconds, less often when the browser slows its timers. | Same. |
| Encrypted workspace | Same. Notification text is not sealed (not confirmed). | No effect. |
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

**Encryption.** Not confirmed. The kinds that exist carry a routine name or an integration error, not note text.

**Offline and sync.** Notifications arrive through the change feed. Reading them and marking them read both work offline; the writes wait in the outbox.

**Other devices and members.** Read state follows the member across their devices. One member reading a notification does not mark it read for the others.

**History and undo.** No undo for marking read.

**Containers.** Notifications belong to one workspace.

**Archived and locked state.** A notification whose link points to an archived or deleted item opens it as navigation does ([navigation](../foundations/navigation.md#interactions-with-other-systems)).

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The "Not by you" section lists changes the AI, a workflow or an MCP client made, with Undo for those the member's own AI made ([activity](activity.md)).

**Notifications and webhooks.** The server creates notifications for an integration sync error, for every member, and for a member's workflows, such as `workflow_limited` ([workflows](../workflows.md)). The server also accepts the kind "routine_due", but no code creates it (routine reminders were removed). A task with a reminder ("Reminder" in the task editor's Add row: at the time, 5, 10, 15 or 30 minutes, 1 or 2 hours, or 1 or 2 days before) gets a "task_reminder" notification titled with the task's title, with "Starts at HH:MM" or "Due <day>" under it. It goes to the member who last set the reminder, or to every member when it was set by an API client, the AI or an integration. The time is the task's scheduled time, or the workspace's "Work starts" time (09:00 unless changed) on its due date in the workspace's time zone; the editor's options name the moment each gives, such as "At 17:45 on Fri 18 Dec · 15 min before"; a job checks once a minute. A reminder is sent once per time the task is set to: moving the task, changing its due date or changing the reminder sends it again. A task that is done gets none, and one found more than 12 hours late (the server was down, or the time was already past when it was set) is skipped. Clicking it opens the task. The app also shows a fresh reminder as a system notification on each device it syncs to, at most 10 minutes after it was made, once per device; the browser or desktop app asks for leave to show them the first time a reminder is picked in the task editor. The daily and weekly reports go by email, and each member sets whether they get them ([week report](../today/week-report.md)).

**Event reminders.** Each member gets an "event_reminder" notification before every event in the workspace that starts at a time, at the lead their "Event reminders" setting picks (10 minutes before unless changed; "Off" sends none). Its title is the event's title and the line under it is "Starts at HH:MM" in the workspace's time zone. Clicking it opens Today, where the event is on the timeline. Each occurrence of a repeating event is reminded once. All-day events get none, and neither does an event made for a task that has a reminder of its own, so the member is not told twice. Events from Google and from calendar feeds are reminded like any other. A reminder found more than 5 minutes after the event started is skipped; one whose time has passed when the event is made, but before it starts, comes at once. Events have no reminder of their own, so the member's setting is the only one. An end-to-end encrypted event's title is never on the server: its reminder is titled "Event", with only the start time under it. Like task reminders, event reminders show as a system notification on each device that syncs them, once the browser or desktop app has leave to show them: it asks when a reminder is picked in the task editor, when an "Event reminders" time other than "Off" is picked in Settings, or, in a browser, from the "On this device" switch. A member who does none of these sees event reminders in the list only.

**Web push.** Once a browser has leave, the server pushes reminders, digests and changes to review to it, so they show with the tab closed. The page then shows none from a sync, and a push that fails to arrive leaves the notification in the list only.

- *The switch.* "On this device", first in the "Notifications" group in Settings, asks for leave and turns this browser's system notifications on or off. Picking a reminder asks for leave too, but doesn't turn them back on. The app never asks when it starts. A browser that already has leave starts with them on. Off is kept through signing out and in.
- *Blocked.* When the browser refuses, the switch is off and can't be used, and the line under it reads "Blocked in Firefox's site permissions", with the browser's name.
- *iPhone and iPad.* Browsers there have notifications only for an app on the Home Screen, so "On this iPhone" shows the three steps to add it in place of the switch. The app on the Home Screen has its own sign-in and its own switch. A browser with no notifications at all shows no row. Neither does the desktop app, which has no web push.
- *One workspace.* A browser gets pushes for the workspace it opened last. A tab on another workspace still shows that one's from its sync.
- *A server with no push key.* The switch works, and system notifications come from the sync while a tab is open.
- *Clicking one* opens the item in a window that has its workspace open, or in a new window.
- *Reading one* in the app, on any device, closes its system notification at the next sync here.
- *Signing out* removes the subscription and closes the system notifications showing.

**Push in the Android app.** The same pushes reach the Android app, which shows them with the app closed. They come through the phone's UnifiedPush app when it has one, and otherwise through Google Play services. With neither, or on a server with no push key, system notifications come from the sync while the app runs. What differs from a browser:

- *The switch.* With several UnifiedPush apps, Android asks which one to use when the switch is turned on or a reminder is first picked. The line under the switch is empty, or reads "Blocked in Android's settings".
- *Channels.* Android's settings list two: "Reminders", for task and event reminders, and "Reviews and digests".
- *Tapping one* opens the task, Today for an event, or the workflow under review, in its own workspace. A digest opens the app.
- *Switching workspace* clears the system notifications showing, and the phone then gets pushes for the new workspace. A push for another workspace is not shown. When the switch is made offline, notifications come from the sync until the app next starts online.
- *A new push address* that arrives while the app is closed reaches the server when the app next starts. Until then, pushes to the old address are lost.
- *A UnifiedPush app installed later* is used once the switch is turned off and on again.

**Quiet hours and the digest.** Both are each member's own ("Notifications" on the Workday tab, [preferences](../settings/preferences.md)), in a shared workspace too, and their times are read in the workspace's time zone.

- *Quiet hours.* A notification made for a member between "From" and "Until" is held back from that member: it is not in their list, not counted on the bell and not synced to their devices. When quiet hours end it appears, dated from then, so a reminder held overnight still shows as a system notification. Reminders are held too. A notification for every member is held only from the members whose quiet hours it falls in.
- *The digest.* With "Daily digest" on, notifications that are not reminders wait for the next "Digest at" time. Reminders never wait for it. When two or more come out together, the member gets one unread "digest" notification titled "Digest · N notifications", with their titles under it joined by " · ", and the bundled ones are in the list already marked read; it shows as a system notification. A single one comes out on its own.
- *Changes to review.* A workflow run that ends with changes waiting in Needs you sends "workflow_review" ("<workflow> has 2 changes to review", with up to three of the changes under it). It shows as a system notification like a reminder, once per device. In the web app, clicking a system notification focuses the tab and opens what the notification points at, as clicking it in the list does. In the desktop app the click also shows the window when it is hidden in the tray or minimized; a click on a notification sent before the app was restarted or reloaded does nothing. No system notification has an Undo button: the client receives no receipt to undo yet. A digest time inside quiet hours waits for their end.
- *Focus and meetings.* A notification that is not a reminder, made while the member is in a focus session or in a meeting ([presence](presence.md)), is held back from them for as long as either lasts. Reminders are not held for them. When neither is on, what was held comes out at once, or at the end of quiet hours that began meanwhile; it doesn't wait for the digest time. Two or more that come out together make one digest, as above, whether or not "Daily digest" is on. A meeting counts only for a member who used a device within their idle time, so one who is away has nothing held for it.
- The server checks once a minute, and reads each member's settings again each time: turning quiet hours or the digest off releases what they held within a minute, and moving a time moves what waits for it. A time the clock skips at a daylight saving change is read an hour later; a time the clock passes twice is the first one.

Design: options compared were (A) a switch for each that shows its times only while on, as the "Hours" row and the double-click speed already do, and as iOS Focus schedules and Slack's notification schedule work; (B) the time fields always shown and greyed out while off; (C) one select of ready-made ranges. A was picked: it shows the state in the switch itself, keeps the group to three rows while off, and reuses the Workday tab's controls.

**Preferences.** "Event reminders", "Quiet hours", "Quiet from" and "Daily digest" with "Digest at", each member's own.

## Edge cases

- The badge shows the count itself, not a capped "9+". Not confirmed for large counts.
- A notification with no link or an unknown link is marked read and nothing opens.
- Two clicks on the same unread row queue one read write; the second click only follows the link again.
- A member who leaves while a notification is held for them never gets it; the hold is dropped at the next check.
- Sync errors, which integrations save on their own, are held the same way.

## Open questions and verification

- **Looks like a bug (low):** the kind "routine_due" is accepted but never created (`crates/aquamarine-server/src/routes/notifications.rs`, `KINDS`).
- **Looks like a bug (low):** a sync error's link `settings/connections` opens the Settings root, not the Connections tab (`clients/app/src/screens/notifications.tsx`).
- **Not confirmed:** a click on a real system notification on Linux, macOS and Windows. On Wayland the compositor may mark the window as urgent instead of focusing it.
- **Not confirmed:** a real push, in any browser: with the tab closed, with every window closed, and from the Home Screen app on an iPhone.
- **Not confirmed:** push in the Android app, which was compiled but not run on a phone: registering through Google Play services and through a UnifiedPush app, a push with the app closed and while the phone sleeps, a tap, and the release build. Google's documentation does not say that it treats a push the server marks urgent as high priority; a normal one can wait until the phone wakes.
- **Not confirmed:** whether the palette entry works while the drawer is closed.
- **Not confirmed:** whether the popover closes when a record is opened from a receipt in "Not by you". `ReceiptLine` opens the record through `nav`; the popover closes when the address changes (see "Navigate away" above). The section's tests are in [activity](activity.md#open-questions-and-verification).
- Kept tests: `clients/app/test/notifications.test.tsx` "maps the Rails paths notifications carry to client routes"; "lists unread first, marks one read on click and follows its path"; "shows a notification with nowhere to go as text with its own Mark read". Contract cases (`crates/aquamarine-contract/tests/cases/focus.rs`): "focus/notifications", "focus/notifications-per-member"; (`notifications.rs`): "notifications/quiet-hours-hold-per-member", "notifications/digest-bundles-held-ones", "notifications/event-reminders-once-and-sealed-untitled", "notifications/focus-and-meetings-hold-until-they-end". Hold, release and digest times, with time zones and daylight saving changes, are unit tests in `crates/aquamarine-server/src/routes/notifications.rs`; the event reminder window and sealed titles in `src/reminders.rs`. `clients/app/test/reminder_alerts.test.ts` covers which kinds show as system notifications, `test/platform.test.ts` a click on one in the desktop app, `test/web_push.test.tsx` the browser's subscription and the "On this device" row, `test/android_push.test.ts` when the Android app registers, clears and unregisters, `NoticeTest.kt` (`clients/app/src-tauri/gen/android/app/src/test`, not run by CI) what the Android app accepts from a push, `test/sw_push.test.ts` what the service worker shows for a push and opens on a click, and `test/live.test.ts` which windows keep the live connection while hidden. The offline read test, "runs a focus session and marks notifications offline, sending the session with its own times once back" (`clients/app/test/store.test.js`), is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
