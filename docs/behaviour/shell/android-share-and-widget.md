# Android share and widget

## Summary

The Android app takes text and links from other apps' share sheets, and has a home-screen widget that shows the day. A share opens the app with the shared text in Today's write box, unsent ([quick capture](quick-capture.md)). The widget "Today" lists up to five of the day's events and tasks and has a + button that opens the same box empty. Both exist only in the Android app. The widget shows what the app last read from the server, so it works while the phone is offline and is only as new as the app's last read.

## The simple case

In a browser the user picks Share, then Aquamarine. The app opens on its start page with Today's tray open and the page's title and address in the write box, on two lines. The user adds a few words and presses Send; the entry goes to today's note as any capture does.

On the home screen the widget reads, for example, "Fri 18 Dec", then "All day  Conference", "09:00  Standup", "Overdue  Pay rent". A tap on the widget opens the app. A tap on + opens the app with the cursor in Today's write box.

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

The Today widget shows the entry for the current date in the workspace's time zone. At midnight there it moves to the next day without the app running, up to ten minutes late, and on a sleeping phone when it next wakes. It also redraws when the phone's clock or time zone is set. On a later day, open tasks whose day and time have passed are listed as "Overdue". A date the app has not read shows "Open Aquamarine to show today here."

### What a widget can open

The app accepts three actions from its widgets. Only the first has a button so far, the + on the Today widget; the other two are for widgets still to come.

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
| Dark theme on the phone | The widget follows the phone's dark mode, in the app's dark colours. | Follows the next redraw. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen: the text is put in the box as soon as the shell is shown. | Closes the tray as usual; the text stays in the box until the box is cleared. |
| Click outside | Cannot happen, as above. | The box keeps its text. |
| Navigate away | Cannot happen, as above. | The tray stays docked with the text. |
| Switch workspace | The text goes to the workspace that opens. | The text is lost with the tray, as for typed text. Every stored day is cleared, days still being read are dropped, and the widget shows the new workspace's day once the app reads it. |
| Window hidden or closed | The activity keeps the text until the page asks, as long as Android keeps the app's process. | Text only in the box is lost, as for typed text. |
| Server unreachable | No effect. | No effect: a sent entry queues as any capture does. The widget keeps the last days it was sent. |
| Signed out | The text waits for the next sign-in in this app session. | The text is lost with the screen. Every stored day is cleared, days still being read are dropped, and the widget shows "Open Aquamarine to show today here." |
| Key unavailable | No effect. | No effect on the text. The widget shows encrypted events as "Event" anyway. |
| Changed elsewhere | No effect. | No effect on the box. The widget changes at the app's next read. |
| Deleted elsewhere | No effect. | No effect on the box. A deleted task or event leaves the widget at the app's next read. |
| Input changes | Cannot happen. | Cannot happen. |

## Interactions with other systems

**Permissions.** Any member who can capture can share into the app. The widget shows the member's own `/today`, and on other days the tasks that are theirs or nobody's. The app asks for no Android permission for the redraw at midnight. Any app on the phone can send the Write, Ask and Open actions, so none of them sends or changes anything.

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

**Preferences.** The widget's times follow the member's time format and time zone.

## Edge cases

- Two shares before the page loads keep only the second.
- A share of a file, an image or several items is not offered to Aquamarine.
- With no time zone set for the workspace, the server splits the days in UTC, and so does the widget.
- Days with more than five items show the first five and "N more".

## Open questions and verification

- The share target, the widget, its redraw at midnight and the Ask and Open actions were compiled but not run on a device. Not confirmed: how each launcher draws the widget at its smallest size, and how late the midnight redraw comes on each phone.
- Kept tests: `clients/app/test/android_widget.test.ts` for the days, what an encrypted event leaves out, when the calendar is read again, and clearing; `clients/app/test/widget_entries.test.tsx` for the Ask and Open actions.
- When the single composer replaces the tray (U10), the shell registers the new composer with `setComposeEntry` (`clients/app/src/ui/composer.tsx`), and shares go there.

Verified against Aquamarine commit `ce99c6a73`, with the changes to the widget's days and actions made on it.
