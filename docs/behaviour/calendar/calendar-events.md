# Calendar events

## Summary

A calendar event is a titled block of time. The user makes one by clicking or dragging on a day column, or with "New event"; edits it in the event sheet; and deletes it from there. Tasks with a time also show on the calendar and can be scheduled by dragging them onto a column. A timed event made in Aquamarine can be dragged to another time or day. The sheet accepts a sentence ("lunch friday 1pm 90m @ Café Lune #social") and fills in the fields from it. Writes follow [records and sync](../foundations/records-and-sync.md). How the screen draws and moves between days is in [calendar views](calendar-views.md).

## The simple case

The user drags down a column from 13:00 to 14:30. The event sheet opens titled "New event" with those times. They type "Lunch", press Enter, and the block appears at once. The server confirms in the background.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Selecting: press in a column
    Selecting --> Idle: Escape or released under threshold on a block
    Selecting --> Sheet: release (click = one slot, drag = the slots covered)
    Idle --> Sheet: New event, or click on an event block
    Sheet --> Idle: Escape or Close (discard)
    Sheet --> Saved: Save or Enter (commit)
    Sheet --> Deleted: Delete
    Saved --> Idle: server accepts or refuses
```

### Starting

- **Click in a column**: opens the sheet for one quarter-hour slot.
- **Drag in a column**: opens it for the quarter hours covered, in either direction. The drag follows the 5 px threshold ([actions and input](../foundations/actions-and-input.md#starting)); Escape ends it with nothing made.
- **"New event"** in "Calendar actions": opens the sheet with default times. Not confirmed which defaults.
- **Click on an event block**: opens the sheet filled with the event. An event from an extension opens its own record instead of the sheet.
- **Drag a task onto a column**: schedules the task at the dropped time.
- **Drag a timed event in the day or week grid**: moves it to another time or day, the same way a task block moves. While dragging, the dashed placeholder shows the new start and end. On drop the event starts at the quarter hour under the pointer and keeps its length. One queued write changes the start and end, so it works while the server is unreachable. Events from a connected calendar (source other than "aquamarine"), events that belong to an extension's record, and yearly events cannot be dragged. All-day events are not in the grid and cannot be dragged. There is no undo; drag it back.
- **Drag a timed event's bottom edge**: changes its end. The end moves to the end of the quarter hour under the pointer, at least 15 minutes after the start; the dashed placeholder shows the new range. One queued write changes the end. Escape cancels. The same events that cannot be moved have no edge to drag. The month view has no event drag.

The sheet has "Title" (placeholder "Try “lunch friday 1pm 90m @ Café Lune #social”"), "Kind" ("Event" or "Task"), "Starts", "Ends", location ("Add location"), a "Linked" record, "Meeting link" ("Add meeting link"), tags ("Add tags"), "Save" and "Delete" (existing events only).

For an event from a connected calendar (a source that is set and is not "aquamarine") the fields "Title", "Starts", "Ends", all day, time zone, location, "Meeting link" and the description are disabled, and "Delete" is not shown. "Linked" and tags stay editable. Above the fields the note reads "From <source>. Change its details in that calendar. Tags and linked records are kept here."

### Ending at once

Closing the sheet with Escape or the close button without saving makes nothing. Saving with an empty title is not allowed. Not confirmed whether the button is disabled or an error shows.

### Becoming extended

Typing in "Title" starts a parse after 300 ms without typing: the server reads the sentence and fills the times, length, location and tags it finds. The parse needs the server; offline the title is kept as typed. An event from a connected calendar is not parsed. Fields the user has already edited by hand are not confirmed to be protected.

### While extended

- The sheet stays open while the parse answers. The user can keep typing.
- If the end is not after the start, saving shows "The end must be after the start" and nothing is sent.
- Choosing "Task" as the kind saves a task instead of an event.

### Finishing

**Save** (or Enter in the title) closes the sheet, shows the block at once and queues one write (`event.create` or `event.update`). When accepted, the local id is replaced by the server's. When refused, the block disappears or reverts and an error note shows the server's message for 6 seconds.

For an event from a connected calendar, Save sends only the tags and linked records, and the empty-title and end-after-start checks are skipped.

**Delete** removes the block at once, queues `event.delete` and shows "Deleted <title>" with Undo. Undo makes the event again with the same fields under a new id. An event this device cannot read (encrypted, no key) or an extension's event asks "Delete “<title>”?" first and has no Undo.

In an encrypted calendar the title, location and notes are sealed before sending ([locked records](../encryption/locked-records.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Click vs drag | One slot vs the covered slots. | Dragging up or down changes the span. |
| Kind "Event" or "Task" | Chooses what is saved. | Switching changes the form. |
| Event from Google Calendar | Opens in the sheet with its details disabled; only tags and linked records can change, and there is no "Delete". Edits are not sent back to Google; only tasks are pushed. | No effect. |
| Event from an extension | Opens its record. | No effect. |
| Yearly recurring event | Occurrences show as blocks. Not confirmed how editing an occurrence applies. | No effect. |
| Encrypted calendar, key on this device | Text sealed on save. | No effect. |
| Encrypted calendar, no key | Existing events cannot be opened; new ones are refused. Not confirmed. | No effect. |
| Member (not owner) | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sheet; ends a column drag. | Discards what was typed. |
| Click outside | Closes the sheet. Not confirmed. | Not confirmed whether the typed text is kept. |
| Navigate away | The screen closes. | The sheet and its text are lost. |
| Switch workspace | Same. | Text lost; a queued event write is lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | Sheet text is lost; a queued write is kept. |
| Server unreachable | Events save locally and are queued; the title parse does not run. | Same. |
| Signed out | Returns to sign-in. | Text and queued writes are lost. |
| Key unavailable | Events cannot be sealed; the write is refused and the block reverts. | Same. |
| Changed elsewhere | The block changes under the sheet. | Last write wins. |
| Deleted elsewhere | The block disappears. | Saving is refused; the block disappears. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Needs the calendar write scope for a token. Any member can edit any event.

**Encryption.** Sealed text for an encrypted calendar; Google events stay plain.

**Offline and sync.** Create, update and delete are queued and shown at once; reads are layered with them.

**Other devices and members.** Others see the event within 30 seconds. Last write wins.

**History and undo.** No undo.

**Containers.** Events belong to the workspace. A "Linked" record can be a task, page or project.

**Archived and locked state.** Locked events: see Encryption.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension events open their record.

**AI and MCP.** The AI can propose, update and delete events ([proposed actions](../ai/proposed-actions.md)); accepting one in an encrypted calendar seals it on this device. The read-only rule for connected-calendar events is enforced in the event sheet only. The server, the REST API, MCP and AI proposals can still change or delete those events.

**Notifications and webhooks.** No webhook fires for calendar events; webhooks cover tasks, pages, routine runs and focus sessions. Not confirmed for notifications.

**Preferences.** Workday hours and default length.

## Edge cases

- A pulled Google event does not get pushed back; a task scheduled here is inserted into Google, patched when moved and removed when finished.
- A click on a block with a pointer movement above 5 px is a drag, not a click. An event from a connected calendar, an extension's event and a yearly event have no drag, so the click still opens them.
- The parse can move the event to the time, date and length a title names.

## Open questions and verification

- Not confirmed: whether the server should refuse changes to connected-calendar events from the REST API, MCP and AI proposals.
- Not confirmed: empty title handling, default times for "New event", and whether hand-edited fields survive a later parse.
- Kept tests: `clients/app/test/calendar.test.ts` "turns a click in a column into a quarter-hour slot"; "turns a drag in a column into the quarter hours it covers, in either direction"; "moves an event to the time, date and length a parsed title names". `clients/app/test/calendar_screen.test.tsx` "moves an event dragged to another day, keeping its length, and leaves connected, extension and yearly events where they are". `clients/app/test/store.test.js` "shows the calendar while the server is down, from the last fetch and the tasks on this device"; "keeps calendar event writes made while the server is down and sends them once it is back". Server: `test/integration/api_test.rb` "calendar events round trip"; `test/integration/end_to_end_collections_test.rb` "sealed calendar events keep their text off the server, and events from Google stay plain"; `test/integrations/google_calendar_test.rb` "pull creates events, applies cancellations and keeps the sync token"; "pulled events do not get pushed back"; "scheduling a task inserts an event, rescheduling patches it, finishing deletes it".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
