# Android share and widget

## Summary

The Android app takes text and links from other apps' share sheets, and has seven home-screen widgets. A share opens the app with the shared text in Today's write box, unsent ([quick capture](quick-capture.md)). "Today", "Next event" and "Week" show the member's events and tasks. "Add to today's note", "Ask Aquamarine" and "Note and AI" open the app's write box or the AI's box. "Needs you" lists what waits for the member, with a tick or Accept and Dismiss where that is safe, and what is running. All of it exists only in the Android app. Needs you asks the server itself. The others show what the app last read from the server, so they work while the phone is offline and are only as new as the app's last read.

## The simple case

In a browser the user picks Share, then Aquamarine. The app opens on its start page with Today's tray open and the page's title and address in the write box, on two lines. The user adds a few words and presses Send; the entry goes to today's note as any capture does.

On the home screen the Today widget reads, for example, "Fri 18 Dec", then "All day  Conference", "09:00  Standup", "Overdue  Pay rent". A tap on the widget opens the app. A tap on + opens the app with the cursor in Today's write box.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Waiting: share or + from another app
    Waiting --> InBox: app page loaded and signed in (text put in the box)
    InBox --> Sent: Send (commit)
    InBox --> [*]: text cleared or app left (discard)
```

### Starting

Android offers Aquamarine for any shared plain text, which covers links. The app keeps the text until its page asks for it: on a cold start that is after the page loads, and in a running app at once. The page hands it to the composer once the shell is on screen; until then (sign-in, the workspace gate, onboarding) it waits. A share's subject, which browsers fill with the page title, goes on the first line unless the text already contains it. Text longer than 20,000 characters is cut there.

### Ending at once

A share with no text, or of anything but text, does nothing. The + button opens the box and puts nothing in it.

### Becoming extended

The text is in the box and nothing is saved. If the box already held text, the shared text goes on a new line after it.

### While extended

The box behaves as it does for typed text ([quick capture](quick-capture.md)).

### Finishing

Send writes it as any capture is written. Nothing is sent without Send.

### The widget's days

The app keeps 21 days for its Today, Next event and Week widgets: the whole current week, days already past included, and the two weeks after it. It sends them again when a task, an event or a setting they show changes, and reads the server's calendar again only when a task or an event changes, after a full read such as sign-in, or once 30 minutes have passed. These widgets never read the server themselves.

The Today widget shows the entry for the current date in the workspace's time zone. At midnight there it moves to the next day without the app running, up to ten minutes late, and on a sleeping phone when it next wakes. It also redraws when the phone's clock or time zone is set. On a later day, open tasks whose day and time have passed are listed as "Overdue". When the app has not read today, the Today widget shows "Open the app to load your day", and the Next event and Week widgets show "Aquamarine" above the same line; a tap opens the app.

### The Next event widget

It shows what is on now or next today: the time, the title and the place. An item with a time comes first, then an event that lasts the day, then a task with no time. An event leaves when it ends, and a task when its time comes, up to ten minutes late. Below it are the rest of today and then the next six days' events and timed tasks, labelled "Tomorrow", "Thu" or "Wed 09:00". An event that carries on from the day before is listed once. With nothing left today it shows the date and "Nothing planned", or "Nothing else today" if there was something, above the later days.

A tap on an item opens it, and a tap elsewhere opens today in the calendar. A widget under 240dp wide shows a shorter title of up to two lines, and each time above its item instead of beside it.

### The Week widget

It shows the seven days of the current week, up to three dots a day in the colours of its events, and the events and tasks of one day. That day is today until the user taps another, which stays shown until midnight. Each Week widget keeps its own chosen day. A tap on a row opens that item, and a tap elsewhere opens the shown day in the calendar. The title above the list is left out when the widget is short. With no room for a single row, a tap on a day opens it in the calendar instead. A widget under 240dp wide has no week and shows today.

### The Needs you widget

Its rows come in this order: what the AI and workflows wait for, drafted replies, stuck tasks, then the member's overdue, due and scheduled tasks for today. Below them, under "Running", is what runs now and since when. The status line says how many rows did not fit and when the rows were last read.

- **A task** has a tick, which completes it. A task that is blocked by others has no tick and opens instead.
- **Proposed changes** have Accept and Dismiss, which decide the whole set. Only changes that add, update, complete, reopen, pause, resume or unschedule tasks, or add or update projects, have them, and only when every change in the set is named on the row. A set that assigns a task to someone, needs a review, depends on a change outside it, or was made after reading encrypted records does not. A short widget shows the two buttons as icons. Where the change or the names would be cut off, the row has no buttons and opens the app.
- **Everything else** opens the app: questions, paused and capped runs, drafted replies, stuck tasks, and changes to notes, events or anything not listed above. Nothing on the widget sends a message to another person.

After a tap the row says "Sending" and a second tap does nothing. When the server confirms, the row leaves. When it refuses, when the phone is offline, or when no answer comes, the row returns with "Did not go through" for at least a minute. A tap is sent at most once: one that could not be sent within two minutes is dropped, and one whose answer was lost is not sent again, so the next read shows what became of it. A tap on changes that differ from the ones on the row does nothing. The widget has no Undo.

The widget reads the server about every 15 minutes, after a tap, on its refresh button, and when the app is opened or left if the rows are over a minute old. It reads only with a network and only while one is placed. A failed read keeps the rows and says "Could not refresh". Under 240dp wide it shows only the count.

It uses the app's own sign-in. The app gives it to the widget only for an https server and only while a Needs you widget is placed; it is kept sealed on the phone, and erased on sign-out, on a workspace switch, when the last such widget is removed, and when the server refuses it. Without it the widget says "Open the app to load this". The widget's requests keep the session's last-used time and address current while the app is closed, so while one is placed the phone reports that it runs no workflows ([workflows](../workflows.md)). The open app still takes due runs.

### The button widgets

"Add to today's note" and "Ask Aquamarine" are one button each: the icon and its label, or the icon alone under 200dp wide. "Note and AI" has both, and under them "Plan my day", "What is due this week?" and "Ask something else", which opens the AI's box empty. A shorter widget has fewer questions, and under 200dp wide it is two icons.

### Sizes

Every widget can be resized, and is redrawn for its new size. Lists show as many whole rows as fit, then "N more" for the rest of the day; they do not scroll. With room for only one row, the row is shown without the count. Fewer rows fit with a large font. A row is 48dp high.

### What a widget can open

The app accepts three actions from its widgets.

- **Write** opens Today's write box, set to write to the note even if it was last left asking the AI.
- **Ask** opens the AI's box: Today's write box in ask mode on a narrow window, and on a wide one that shows Today. On any other screen of a wide window, or before Today has loaded, it is the box beside the page. It can carry a prepared question of up to 500 characters, such as "Plan my day". The question is put in the box after any draft there, and is never sent without Send. A question that is still in one of these boxes is not added again: the app goes back to that box. With the AI off, Today's write box opens without the question, because Send would write it to the note.
- **Open** opens a day in the calendar, a task, or an event on a day. The app checks the route and ignores any other. A task that is gone shows "This task was deleted."; an event that is gone leaves its day open. An encrypted event, and an item not yet sent to the server, open their day. A tapped [notification](notifications.md) uses this action too, and can also open Today or a workflow; one for another of the person's workspaces switches to it, and one for a workspace they are not in opens nothing.

As with a share, each waits for sign-in and the shell, and only the last of its kind to arrive before then is kept.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| App closed | The app starts and the text waits for the page. | No effect. |
| App open on another screen | The tray opens over the current screen, docked, with the text. | No effect. |
| Signed out | The text waits until the person signs in and the shell is shown. | No effect. |
| Encrypted events | The widget shows such an event's time with the word "Event" in place of its title. Events from a connected calendar, which are not encrypted, keep their titles. | No effect. |
| Dark theme on the phone | The widgets follow the phone's dark mode, in the app's dark colours. | Follows the next redraw. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen: the text is put in the box as soon as the shell is shown. | Closes the tray as usual; the text stays in the box until the box is cleared. |
| Click outside | Cannot happen, as above. | The box keeps its text. |
| Navigate away | Cannot happen, as above. | The tray stays docked with the text. |
| Switch workspace | The text goes to the workspace that opens. | The text is lost with the tray, as for typed text. Every stored day is cleared, days still being read are dropped, and the widget shows the new workspace's day once the app reads it. |
| Window hidden or closed | The activity keeps the text until the page asks, as long as Android keeps the app's process. | Text only in the box is lost, as for typed text. |
| Server unreachable | No effect. | No effect: a sent entry queues as any capture does. The widget keeps the last days it was sent. |
| Signed out | The text waits for the next sign-in in this app session. | The text is lost with the screen. Every stored day and each Week widget's chosen day are cleared, days still being read are dropped, and the widgets show "Open the app to load your day". |
| Key unavailable | No effect. | No effect on the text. The widget shows encrypted events as "Event" anyway. |
| Changed elsewhere | No effect. | No effect on the box. The widget changes at the app's next read. |
| Deleted elsewhere | No effect. | No effect on the box. A deleted task or event leaves the widget at the app's next read. |
| Input changes | Cannot happen. | Cannot happen. |

## Interactions with other systems

**Permissions.** Any member who can capture can share into the app. The widget shows the member's own `/today`, and on other days the tasks that are theirs or nobody's. The app asks for no Android permission for its timed redraws. Any app on the phone can send the Write, Ask and Open actions, so none of them sends anything or changes a record. The Needs you widget's tick, Accept and Dismiss can only be started by the widget itself. It uses Android's network state permission, which needs no prompt. Anyone holding the unlocked phone can use its buttons.

**Encryption.** The widget keeps its days in the app's private storage on the phone. Task titles go there, as they are plain on the server. An encrypted event goes there as its times and "Event", never its title, place, colour or id ([privacy model](../../privacy-model.md)). Only the Needs you widget has a copy of the session token, sealed with a key that Android's keystore holds. It decrypts no records: its rows are what the server can read.

**Offline and sync.** A share works offline; Send queues it. The widget shows the days the app last read. The Needs you widget keeps its last rows, and its buttons fail at once instead of queueing.

**Other devices and members.** Changes from other devices reach the widget when this app next reads them.

**History and undo.** Putting text in the box is not a change. What Send writes is undone as any capture is.

**Containers.** No interaction.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** No interaction until Send, which runs as any capture does.

**Notifications and webhooks.** A tapped system notification opens its item through the Open action. The app shows pushes itself ([notifications](notifications.md)); the widgets don't change with them.

**Preferences.** The widgets' times and dates follow the member's time format, date format and time zone, and the Week widget the first day of the week. The Needs you widget's times follow the phone's own time format and zone.

## Edge cases

- Two shares before the page loads keep only the second.
- A share of a file, an image or several items is not offered to Aquamarine.
- With no time zone set for the workspace, the server splits the days in UTC, and so does the widget.
- On a day with more than five items the Today widget shows the first five and "N more".
- The app keeps at most nine events and nine other lines a day. When today has more, the Next event widget lists no later days, and "N more" counts the rest.
- On a phone's narrowest grid a day of the week is under 48dp wide, though it is 72dp high.

## Open questions and verification

- The share target, the widgets, their timed redraws and the Ask and Open actions were compiled but not run on a device. Not confirmed: how each launcher draws the widgets at their smallest sizes and in its widget picker, and how late the redraws come on each phone.
- Kept tests: `clients/app/test/android_widget.test.ts` for the days, what an encrypted event leaves out, when the calendar is read again, and clearing; `clients/app/test/widget_entries.test.tsx` for the Ask and Open actions, with a notification's paths.
- The Needs you widget was compiled but not run on a device. Not confirmed: that the page reaches the activity to hand over the sign-in, that Android starts its reads and taps, and how soon. No kept test covers which rows get buttons or how taps are sent (`NeedsRows.kt`, `NeedsStore.kt`), because CI runs no Kotlin tests; `clients/app/test/android_needs.test.ts` covers when the app gives and erases the sign-in. An Android WebView too old for message listeners leaves the widget at "Open the app to load this".
- When the single composer replaces the tray (U10), the shell registers the new composer with `setComposeEntry` (`clients/app/src/ui/composer.tsx`), and shares go there.

Verified against Aquamarine commit `ce99c6a73`, with the changes to the widget's days and actions made on it.
