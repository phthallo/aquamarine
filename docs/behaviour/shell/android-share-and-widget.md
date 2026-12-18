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

The widget changes each time the app reads today from the server (on start, sync and writes). It never reads the server itself.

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
| Switch workspace | The text goes to the workspace that opens. | The text is lost with the tray, as for typed text. The widget is cleared, and shows the new workspace's day once the app reads it. |
| Window hidden or closed | The activity keeps the text until the page asks, as long as Android keeps the app's process. | Text only in the box is lost, as for typed text. |
| Server unreachable | No effect. | No effect: a sent entry queues as any capture does. The widget keeps the last day it was sent. |
| Signed out | The text waits for the next sign-in in this app session. | The text is lost with the screen. The widget is cleared and shows "Open Aquamarine to show today here." |
| Key unavailable | No effect. | No effect on the text. The widget shows encrypted events as "Event" anyway. |
| Changed elsewhere | No effect. | No effect on the box. The widget changes at the app's next read. |
| Deleted elsewhere | No effect. | No effect on the box. A deleted task or event leaves the widget at the app's next read. |
| Input changes | Cannot happen. | Cannot happen. |

## Interactions with other systems

**Permissions.** Any member who can capture can share into the app. The widget shows the member's own `/today`.

**Encryption.** The widget keeps its lines in the app's private storage on the phone. Task titles go there, as they are plain on the server. An encrypted event goes there as its time and "Event", never its title ([privacy model](../../privacy-model.md)). No session token is copied for the widget.

**Offline and sync.** A share works offline; Send queues it. The widget shows the last day the app read.

**Other devices and members.** Changes from other devices reach the widget when this app next reads today.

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
- The widget shows a day the app read before midnight until the app reads again.
- Days with more than five items show the first five and "N more".

## Open questions and verification

- The share target and the widget were compiled but not run on a device in this change. Not confirmed: how each launcher draws the widget at its smallest size.
- Kept tests: `clients/app/test/android_widget.test.ts` "puts all-day events first, then timed items by time, then overdue and due tasks, each task once", "shows an encrypted event's time without its title", "keeps the first rows and counts the rest", "sends titles only for plain events where events are encrypted, and clears on sign-out and workspace switch", "waits for the composer when it arrives first, and is put in the box once".
- When the single composer replaces the tray (U10), the shell registers the new composer with `setComposeEntry` (`clients/app/src/ui/composer.tsx`), and shares go there.

Verified against Aquamarine commit `48d764b96`.
