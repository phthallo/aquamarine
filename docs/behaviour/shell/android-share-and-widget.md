# Android share and widget

## Summary

The Android app takes text and links from other apps' share sheets, and has six home-screen widgets. A share opens the app with the shared text in Today's write box, unsent ([quick capture](quick-capture.md)). "Today", "Next event" and "Week" show the member's events and tasks. "Add to today's note", "Ask Aquamarine" and "Note and AI" open the app's write box or the AI's box. All of it exists only in the Android app. The widgets show what the app last read from the server, so they work while the phone is offline and are only as new as the app's last read.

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

The app keeps 21 days for its home-screen widgets: the whole current week, days already past included, and the two weeks after it. It sends them again when a task, an event or a setting they show changes, and reads the server's calendar again only when a task or an event changes, after a full read such as sign-in, or once 30 minutes have passed. The widget never reads the server itself.

The Today widget shows the entry for the current date in the workspace's time zone. At midnight there it moves to the next day without the app running, up to ten minutes late, and on a sleeping phone when it next wakes. It also redraws when the phone's clock or time zone is set. On a later day, open tasks whose day and time have passed are listed as "Overdue". When the app has not read today, the Today widget shows "Open the app to load your day", and the Next event and Week widgets show "Aquamarine" above the same line; a tap opens the app.

### The Next event widget

It shows what is on now or next today: the time, the title and the place. An item with a time comes first, then an event that lasts the day, then a task with no time. An event leaves when it ends, and a task when its time comes, up to ten minutes late. Below it are the rest of today and then the next six days' events and timed tasks, labelled "Tomorrow", "Thu" or "Wed 09:00". An event that carries on from the day before is listed once. With nothing left today it shows the date and "Nothing planned", or "Nothing else today" if there was something, above the later days.

A tap on an item opens it, and a tap elsewhere opens today in the calendar. A widget under 240dp wide shows a shorter title of up to two lines, and each time above its item instead of beside it.

### The Week widget

It shows the seven days of the current week, up to three dots a day in the colours of its events, and the events and tasks of one day. That day is today until the user taps another, which stays shown until midnight. Each Week widget keeps its own chosen day. A tap on a row opens that item, and a tap elsewhere opens the shown day in the calendar. The title above the list is left out when the widget is short. With no room for a single row, a tap on a day opens it in the calendar instead. A widget under 240dp wide has no week and shows today.

### The button widgets

"Add to today's note" and "Ask Aquamarine" are one button each: the icon and its label, or the icon alone under 200dp wide. "Note and AI" has both, and under them "Plan my day", "What is due this week?" and "Ask something else", which opens the AI's box empty. A shorter widget has fewer questions, and under 200dp wide it is two icons.

### Sizes

Every widget can be resized, and is redrawn for its new size. Lists show as many whole rows as fit, then "N more" for the rest of the day; they do not scroll. With room for only one row, the row is shown without the count. Fewer rows fit with a large font. A row is 48dp high.

### What a widget can open

The app accepts three actions from its widgets.

- **Write** opens Today's write box, set to write to the note even if it was last left asking the AI.
- **Ask** opens the AI's box: the composer in ask mode on a narrow window, the box beside the page on a wide one. It can carry a prepared question of up to 500 characters, such as "Plan my day". The question is put in the box after any draft there, and is never sent without Send. A question the box already holds is not added twice. With the AI off, Today's write box opens without the question, because Send would write it to the note.
- **Open** opens a day in the calendar, a task, or an event on a day. The app checks the route and ignores any other. A task that is gone shows "This task was deleted."; an event that is gone leaves its day open. An encrypted event, and an item not yet sent to the server, open their day.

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

**Permissions.** Any member who can capture can share into the app. The widget shows the member's own `/today`, and on other days the tasks that are theirs or nobody's. The app asks for no Android permission for its timed redraws. Any app on the phone can send the Write, Ask and Open actions, so none of them sends or changes anything.

**Encryption.** The widget keeps its days in the app's private storage on the phone. Task titles go there, as they are plain on the server. An encrypted event goes there as its times and "Event", never its title, place, colour or id ([privacy model](../../privacy-model.md)). No session token is copied for the widget.

**Offline and sync.** A share works offline; Send queues it. The widget shows the days the app last read.

**Other devices and members.** Changes from other devices reach the widget when this app next reads them.

**History and undo.** Putting text in the box is not a change. What Send writes is undone as any capture is.

**Containers.** No interaction.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** No interaction until Send, which runs as any capture does.

**Notifications and webhooks.** No interaction.

**Preferences.** The widgets' times and dates follow the member's time format, date format and time zone, and the Week widget the first day of the week.

## Edge cases

- Two shares before the page loads keep only the second.
- A share of a file, an image or several items is not offered to Aquamarine.
- With no time zone set for the workspace, the server splits the days in UTC, and so does the widget.
- On a day with more than five items the Today widget shows the first five and "N more".
- The app keeps at most nine events and nine other lines a day. When today has more, the Next event widget lists no later days, and "N more" counts the rest.
- On a phone's narrowest grid a day of the week is under 48dp wide, though it is 72dp high.

## Open questions and verification

- The share target, the widgets, their timed redraws and the Ask and Open actions were compiled but not run on a device. Not confirmed: how each launcher draws the widgets at their smallest sizes and in its widget picker, and how late the redraws come on each phone.
- Kept tests: `clients/app/test/android_widget.test.ts` for the days, what an encrypted event leaves out, when the calendar is read again, and clearing; `clients/app/test/widget_entries.test.tsx` for the Ask and Open actions.
- When the single composer replaces the tray (U10), the shell registers the new composer with `setComposeEntry` (`clients/app/src/ui/composer.tsx`), and shares go there.

Verified against Aquamarine commit `ce99c6a73`, with the changes to the widget's days and actions made on it.
