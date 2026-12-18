# Composer

## Summary

The composer is the write box at the foot of Today's tray. It is the same box wherever the tray shows: on the Today timeline, docked under any page by Ctrl+N (Cmd+N on macOS, Alt+N in the web app), in the desktop launcher's Write tab, on a phone, and where Android's share sheet and home-screen widget put text ([Android share and widget](android-share-and-widget.md)). As the user types, a row of chips under the box shows how the words will be read: "Task", "Event", "Journal" and, for a user with the AI on, "Ask AI". One chip is picked. A line under the chips names what a task or event reading will make, with its fields. Enter does what the picked chip says. What happens to a journal entry is described in [quick capture](quick-capture.md).

The AI's own surfaces (the four layouts under Settings, "AI", "Layout") are unchanged and described in [AI bar](../ai/ai-bar.md).

## The simple case

On the Today timeline the user types "venue walkthrough fri 3pm #hackathon". The chips read "Task · Fri 19 15:00", "Event · Fri 19 15:00–16:00", "Journal" and "Ask AI", with the task chip picked, and the line under them reads "Adds a task: venue walkthrough" over "Fri 19 15:00 · Spring hackathon". The user presses Enter. The box empties and keeps focus. A sheet opens at the right edge of the window, above the box: "Task" and the title, with the quiet line "Saved to Fri 19 · Undo" under them, then the task's fields (When, Length, Repeats, Project, Tags, Where, For, each only when set), with "Open task" at its foot. Nothing is written to the journal.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Reading: the first character
    Reading --> Reading: typing, Tab, Shift+Tab, a chip, the arrow keys on the chips
    Reading --> Empty: the box emptied
    Reading --> Landed: Enter on Task or Event (commit)
    Reading --> Empty: Enter on Journal or Ask AI (commit)
    Landed --> Empty: Undo, ×, Escape
    Landed --> Reading: typing again (the sheet stays)
```

### Starting

The chips show once the box holds text that is not blank. The words are read on this device; nothing is sent to be read, so an encrypted workspace's words stay on the device until Enter. Until the device's parser has loaded, only "Journal" and "Ask AI" show.

The picked chip, when the user has not picked one:

- **Task** for a single line the parser is sure is a task: it names a day, time, length, priority, tag, project, repeat or place ("call mum tomorow 5pm", "gotta ring the landlord fri"). Text whose every line is a task box ("- [ ] milk", "[ ] eggs") is a task too, read without the boxes.
- **Event** for a single line the parser is sure is an event ("lunch with sam friday 12:30", "standup 9-9:15am weekdays"), when it is surer of the event than of the task.
- **Ask AI**, with the AI on, for a single line ending in "?", or one the parser reads as a search, a move of many tasks, a routine or a workflow ("show overdue tasks", "move all #errands tasks to saturday").
- **Journal** for anything else: a plain line such as "buy milk" or "slept badly, coffee helped", and text of several lines that are not all task boxes.

A line asking about something while the AI is off is journal.

### Ending at once

Emptying the box removes the chips and forgets a chip the user picked. Enter with blank text does nothing. Leaving the box sends nothing.

### Becoming extended

Picking changes nothing until Enter. Tab in the box picks the next chip and Shift+Tab the one before; past the last or the first chip the key moves focus as usual, so Tab and Shift+Tab always leave the box in the end. The chips are one radio group and one Tab stop: on it, the arrow keys, Home and End pick, and Enter does what the picked chip says. A click on a chip picks it. A picked chip holds while the user types on, unless the new words no longer offer it.

### While extended

The chips and the line under them follow every keystroke. The line shows only for Task and Event: "Adds a task: <title>" or "Adds an event: <title>", then the fields read, joined by " · ". Several task boxes read as "Adds 3 tasks" with their titles. An "@name" naming one member of a shared workspace assigns the task to them ("For Ben Okafor"); two members of that first name, someone who is not a member, or "@ the office" leave it as a place.

### Finishing

- **Task.** Each task is made on this device at once with the fields shown and queued for the server ([records and sync](../foundations/records-and-sync.md)). A task with no day, written on another day's tray, is due that day. The sheet opens with "Saved to <day>" (or "Saved" with no day) and "Undo"; several tasks show as a list with "Undo all". "Open task" opens the task editor and closes the sheet.
- **Event.** The event is made with the day and times shown, or as an all-day event when no time was read; with no time length it lasts an hour. The sheet shows When, Where and Tags, with "Open calendar".
- **Journal.** The words go to the day's note exactly as before ([quick capture](quick-capture.md)).
- **Ask AI.** The words are asked in the AI's current conversation, with what is selected on screen, and the AI's own surface opens on the answer ([AI bar](../ai/ai-bar.md)).

The sheet does not take focus, so the user can type the next line at once. It stops above the box when the box is under it. It has no dimmed area and the page stays usable; a click elsewhere does not close it. Its close button (×) and Escape (in the box or the sheet) close it. A new task or event replaces it. "Undo" removes what was made and closes the sheet, with the status note "Undone: Added task <title>" and "Redo". The change is also on the undo list, so Ctrl/Cmd+Z outside a text field undoes it. No status note shows when the record is made: the sheet is its receipt.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Today, the docked tray, a phone | The sheet along the right edge on a window at least 1100 px wide, else along the bottom, above the box. | No effect. |
| Another day's tray | Journal writes to that day's note; a task with no day is due that day. | No effect. |
| Desktop launcher, Write tab | A task or event shows the launcher's own "Saved · Open" line in place of the sheet, then the launcher hides; "Open" opens the task, or the calendar for an event. | No effect. |
| AI off | No "Ask AI" chip; a question is journal. | Turning the AI on adds the chip at the next keystroke. |
| Answering the AI's question in the tray | No chips: the words answer the question. | No effect. |
| Encrypted workspace | Read on the device as everywhere. Tasks are not end-to-end encrypted, so a task's title reaches the server in plain text ([privacy model](../../privacy-model.md)); an event's text is sealed as other events are. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the docked tray ([quick capture](quick-capture.md)). With the sheet open, closes the sheet first. | Same. |
| Click outside | No effect. | No effect; the sheet stays. |
| Navigate away | The docked tray stays; the text stays in its box. | Same; the sheet stays. |
| Switch workspace | The tray is rebuilt; the text and the sheet are gone. | Same. Undo from before the switch is cleared. |
| Window hidden or closed | The text is lost. | A made record is already queued and is sent later. |
| Server unreachable | Reading works offline. | Tasks and events are made on this device and sent once back online. |
| Signed out | The text is lost. | Queued writes are kept ([sign out](../start/sign-out.md)). |
| Key unavailable | No effect on reading. | An event in an encrypted calendar with no key here cannot be saved; the write is refused with the server's message. |
| Changed elsewhere | No effect. | The sheet shows the task as it is now on this device. |
| Deleted elsewhere | No effect. | Undo of a task deleted elsewhere fails with the server's message. |
| Input changes | A keystroke reads the text again. | Same. |

## Interactions with other systems

**Permissions.** Needs write access to tasks or events. A refused write reverts and shows the server's message ([records and sync](../foundations/records-and-sync.md)).

**Encryption.** Reading happens on the device. See Modifiers for what a task and an event send.

**Offline and sync.** Tasks and events are queued writes.

**Other devices and members.** They see the record after sync. An assigned member sees the task as theirs.

**History and undo.** The sheet's Undo, and the undo list for Ctrl/Cmd+Z ([actions and input](../foundations/actions-and-input.md)).

**Containers.** A project keyword or "#tag" that names a project puts the task in it.

**Archived and locked state.** Another day's archived note shows "This note is archived." in place of the box.

**Workspace folder.** None for tasks and events.

**Publishing.** None.

**Extensions.** None yet.

**AI and MCP.** Only the Ask AI reading reaches the AI. Task and Event readings never call a model ([no AI](../../no-ai.md)).

**Notifications and webhooks.** Each task made sends "task.created"; each event, "calendar_event.created".

**Preferences.** The date format picks the date order the parser reads; the workspace's zone picks the day and time.

## Edge cases

- "buy milk" scores below the bar and is journal; Tab once picks Task.
- "dentist at 9" is an event today at 09:00 until 10:00.
- A line of only "@ben" is a task named "@ben".

## Open questions and verification

- Not confirmed: the sheet's layout in a 1/3 tile; it is placed against the window, not the tile.
- Kept tests: `clients/app/test/today.test.tsx` "today tray readings" (the reading table, Ask AI, the landing sheet and its Undo, Tab and Shift+Tab, @name while encrypted). `clients/app/test/undo.test.ts` "merges done notices of one kind within 2 seconds into one whose Undo all undoes each, and starts over after".
