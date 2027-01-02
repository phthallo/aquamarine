# Calendar events

## Summary

A calendar event is a titled block of time. The user makes one by clicking or dragging on a day column, or with "New event" in the header; edits it in the event sheet; and deletes it from there. Tasks with a time also show on the calendar and can be scheduled by dragging them onto a column. A timed event made in Aquamarine can be dragged to another time or day. An event can repeat daily, weekly, monthly or yearly, and a change or delete asks whether it applies to one event, the following events or all of them. The sheet accepts a sentence ("lunch friday 1pm 90m @ Café Lune #social") and fills in the fields from it, including a repeat such as "every mon and wed". Writes follow [records and sync](../foundations/records-and-sync.md). How the screen draws and moves between days is in [calendar views](calendar-views.md).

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
    Sheet --> Idle: Escape or Cancel (discard)
    Sheet --> Saved: Save or Enter (commit)
    Sheet --> Deleted: Delete
    Saved --> Idle: server accepts or refuses
```

### Starting

- **Click in a column**: opens the sheet for the quarter-hour slot under the pointer, one hour long.
- **Drag in a column**: opens it for the quarter hours covered, in either direction. A movement under 4 px counts as a click. Escape ends the drag with nothing made. On a touch screen a swipe scrolls instead; a 400 ms hold first starts the selection, and a tap makes an hour-long event from the full or half hour at or before the finger ([drag and drop](../foundations/drag-and-drop.md#calendar-on-touch)).
- **"New event"** in the header (only "+", to the right of the "More actions" menu, when the pane is narrow): opens the sheet at the "Workday" start, one hour long, on today when it is among the days shown and on the first day shown otherwise.
- **Click on an event block**: opens the sheet filled with the event. An event from an extension opens its own record instead of the sheet.
- **Drag a task onto a column**: schedules the task at the dropped time.
- **Drag a timed event in the day or week grid**: moves it to another time or day, the same way a task block moves. While dragging, the dashed placeholder shows the new start and end. On drop the event starts at the quarter hour under the pointer and keeps its length, and the notice reads "Moved <title>" with Undo, as for a task. Dropped where it was, it writes nothing. One queued write changes the start and end, so it works while the server is unreachable. Events that belong to an extension's record cannot be dragged, nor can events from a connected calendar, except Google events while "Send calendar events to Google" is on. Repeating events can be dragged and ask first, see "Repeating events". All-day events are not in the grid and cannot be dragged. There is no undo; drag it back. If the calendar's text is encrypted and this device has no key, the move is still sent: an event's times are not sealed, so the server takes it without the key. Only a workspace change during the move refuses it, with "Not moved." and the reason.
- **Drag a timed event's bottom edge**: changes its end. The end moves to the end of the quarter hour under the pointer, at least 15 minutes after the start; the dashed placeholder shows the new range. One queued write changes the end. Escape cancels. The same events that cannot be moved have no edge to drag. On a touch screen only the event tapped last has the edge, shown as a short grip with a 44 px area. A missing key doesn't stop the change, as with a move; a workspace change during the drag refuses it with "Not changed." and the reason. The notice reads "Changed <title>" with Undo.

The sheet has the same layout as the [task editor](../tasks/task-editor.md): "Title", "Description" and the meeting notes on the left and the other fields in rows on the right, or under the text where the sheet itself is narrower than 640 px. The fields are "Title" (placeholder "Add title", with the hint "Try “lunch friday 1pm 90m @ Café Lune #social”" while the title is empty), "Kind" (a switch between "Event" and "Task", for new events only), the time row ("Start date", "Start time", "End time", and "End date" when it applies), "All day", "Event timezone", "Repeat" (under the time row; not shown for an event from a connected calendar or for an event that replaces one occurrence of a repeating event), "Cancel" and "Save" at the bottom right, and at the bottom left the "More actions" menu of an existing event, with "Delete" last (not for an event whose details are locked, see below). On a phone "Cancel" and "Save" are at the top. Six more fields appear only once they hold a value or are picked from the "Add" row under the fields: "Reminder" ([below](#reminder)), "Location" (with a link to the map beside a [street address](../today/today-dashboard.md#event-place)), "Meeting link", "Tags", "Links" (the other linked records) and "Meeting notes" (a note for the event and its action items, see [meetings](../extensions/meetings.md#on-a-calendar-event)). A picked field takes the focus and stays for as long as the sheet is open. An event from a connected calendar whose details are locked offers only "Reminder", "Tags", "Links" and "Meeting notes" there, and its description shows only when it has one. The time row reads as text, such as "Thu 10 Dec 2026  9:45 am – 5:45 pm". A click on a date opens the browser's date picker. A time is typed, in any of the forms "9", "945", "9:45", "9.45am", "5 pm" or "17:45"; it applies as soon as it reads as a time and is rewritten in the workspace's time format when the field loses focus. Text that is not a time changes nothing. Moving the start date or start time moves the end with it, so the event keeps its length. An end time at or before the start time puts the end on the next day; on a 12-hour clock an end time typed without "am" or "pm" is first read as the afternoon time when that is after the start ("5" after a 9:45 am start is 5:00 pm). A date reached with the keyboard, or in a browser that cannot open its picker, shows the browser's date field for typing. The end date shows only when the event ends on another day or lasts all day; an all-day event shows its first and last day and no times, so a one-day event shows the same date twice. An all-day event is stored as iCalendar stores it, from midnight on its first day to midnight after its last; the sheet saves it that way and shows the last day, not the midnight after it. Feeds, Google and converted tasks store it the same way. In a narrow sheet the times move under the date. The times read in the event's own timezone; picking another timezone keeps the clock times and moves the event. A new event gets the timezone the calendar is shown in ([calendar views](calendar-views.md)). Choosing "Task" opens the task editor with the title, start as the scheduled time and the length as the duration, and the event sheet closes ([task editor](../tasks/task-editor.md)).

For an event from a connected calendar (a source that is set and is not "aquamarine") the fields "Title", "Starts", "Ends", all day, time zone, location, "Meeting link" and the description are disabled, and "Delete" is not shown. "Links" and tags stay editable. Above the fields the note reads "From <source>. Change its details in that calendar. Tags and linked records are kept here."

A Google event is different while "Send calendar events to Google" is on ([integrations](../external/integrations.md)): the note reads "From Google Calendar", the fields can be changed and "Delete" is shown. "Meeting link" stays disabled, because the link is not sent, and there is no "Repeat" row. If the setting was turned off since the calendar was read, the fields lock when the sheet has asked the server again.

**What Google doesn't have.** While that setting is on, a line above the buttons says when Google's copy of the event is missing or different:

| Line | When |
|---|---|
| "Waiting to be sent to Google" | The last change has not reached Google yet. |
| "Google refused the last change, which is saved only here" | Google keeps its own version. The next change to the event is sent again. |
| "Repeating events aren't sent to Google" | The event repeats. |
| "Encrypted text isn't sent to Google" | The event's text is encrypted. |
| "Not sent to Google" | The event was made before the setting was turned on and has not ended. The owner and admins also see "Send earlier events", which opens the Google Calendar page in Settings. |

Nothing is shown for an event Google has. The line is read again from the server when the sheet opens, and is hidden while the event shows "Not saved yet".

### Ending at once

Closing the sheet with Escape or "Cancel" without changing a field makes nothing. After any edit, closing asks "Discard changes?". Saving with an empty title moves focus to the title and saves nothing.

### Becoming extended

Typing in "Title" starts a parse after 300 ms without typing: this device reads the sentence and fills the times (including a range such as "10-11:30am" or "from 2pm to 3:30pm"), length, repeat, location and tags it finds, and the line under the title reads "Saved as “<title>”" when the saved title differs. The title is never sent to be parsed, so the parse also runs offline and with calendar encryption on. An event from a connected calendar is not parsed, and neither is the title of a saved event until the user changes it. A field the user has edited by hand (the times, the location, the tags or the "Repeat" row) is not changed by a later parse. The hint under an empty title does not change. Examples of repeats it reads are in "Repeating events".

### While extended

- The sheet stays open while the parse answers. The user can keep typing.
- If a start or end is missing, saving shows "Set a start and an end". If the end is not after the start, it shows "Set the end after the start". Nothing is sent in either case.
- Choosing "Task" as the kind leaves the event sheet for the task editor.

### Finishing

**Save** (or Enter in the title) closes the sheet, shows the block at once and queues one write (`event.create` or `event.update`). When accepted, the local id is replaced by the server's. When refused, the block disappears or reverts and an error note shows the server's message for 6 seconds.

For an event from a connected calendar whose details are locked, Save sends only the tags and linked records, and the empty-title and end-after-start checks are skipped. For a Google event that can be changed, Save sends only the fields that changed, so Google's values of the others are still read in; the start, end, all day and timezone go together. Saving it unchanged sends nothing.

Saving an event that already repeated asks "Save repeating event" first, see "Repeating events". It doesn't ask when new meeting notes are the only change: they are for that occurrence.

If the calendar's text is encrypted and this device cannot seal it, the sheet shows the reason as soon as it opens, with an "Open settings" link to the encryption settings. Save then stays on the sheet and shows the same reason after "Not saved.".

**Delete** has no confirmation for an ordinary event. It removes the block at once, queues `event.delete` and shows "Deleted <title>" with Undo. Undo makes the event again with the same fields under a new id. An event this device cannot read (encrypted, no key) or an extension's event asks "Delete “<title>”?" first and has no Undo. So does a Google event, with "Delete “<title>” here and in Google Calendar?". If Google refuses the deletion, the event stays in Google and nothing here says so. Any deleted event but a Google one can be brought back from [Activity](../shell/activity.md) for 30 days, under its old id. A repeating event asks which events to delete, see "Repeating events".

In an encrypted calendar the title, location and notes are sealed before sending ([locked records](../encryption/locked-records.md)).

## Repeating events

**The "Repeat" row.** A "Repeat" select offers "Does not repeat", "Daily", "Weekly", "Monthly" and "Yearly". A repeat adds "Every" with a number from 1 to 99 and the unit (day, week, month or year). A weekly repeat shows seven weekday toggles, M T W T F S S. At least one stays on, and the default is the weekday the event starts on. "Ends" offers "Never", "On a date" and "After". "On a date" is the last day an occurrence can start on and defaults to 12 weeks after the start. "After" is a number of times from 1 to 999, default 10, and skipped occurrences count.

A new repeating event whose start day is not one of the picked weekdays starts on the first picked weekday on or after that day. Changing "Starts" to another weekday moves the matching weekday toggle with it. On an event that already repeated the toggles stay as they are, because the new day may be for this occurrence alone.

Occurrences keep their clock time in the event's own timezone across daylight-saving changes. A monthly or yearly event on a day a shorter month lacks falls on that month's last day (the 31st becomes the 28th, 29th or 30th) and returns to the original day afterwards.

An event at a time that the clocks skip starts later by the time skipped, which is an hour in most zones, and keeps its length: 02:30 to 03:00 is saved as 03:30 to 04:00. When a repeating event has such an occurrence, only that one moves. An all-day one stays on its own days when the clocks skip midnight. A new repeating event can't start at a skipped time. Once the person leaves the field, the title is read, or they save, the sheet's dates change to the next day it repeats on that has the time, and "Moved to Sun 11 Oct because of a clock change" shows under the date and time. When the save itself moves the dates, the sheet stays open with that notice and the next "Save" saves. Removing the repeat, or picking a time that isn't skipped, puts the picked day back. Picking another day by hand removes the notice and keeps that day. The write box shows and saves the later day too.

**Natural language.** The title parse reads repeats and time ranges. These work: "CS101 every mon and wed 10-11:30am @ Room 204 until dec 12 #uni", "Chem lab fortnightly on thursdays starting jan 14 2-5pm", "every weekday", "every other tuesday", "daily", "every 2 weeks", "Mondays and Wednesdays", "for 10 weeks", "5 times" and "from 2pm to 3:30pm". The repeat it finds fills the "Repeat" row, unless the user has already changed that row by hand.

**Saving.** Saving an event that already repeated asks "Save repeating event" with the options "This event", "This and following events" and "All events", and the buttons "Save" and "Cancel". "This event" is not offered when the repeat rule itself was changed. Cancel returns to the sheet with nothing saved.

- "This event": the occurrence's day is skipped on the repeating event and a separate plain event is made in its place. Two writes are queued, `event.update` and `event.create`. The new event does not repeat and its sheet has no "Repeat" row. When the server refuses to skip the day, for example because the repeating event was deleted on another device, the new event isn't made and an error note says why.
- "This and following events": the repeating event ends the day before, and a new repeating event starts at this occurrence with the changes. Two writes are queued, `event.update` and `event.create`. An "After" count carries over as the number of times left. Events changed on their own from that day on belong to the new repeating event.
- "All events": one `event.update`. The whole event moves by as much as the edited occurrence moved.

When the occurrence was moved to another day and the rule was left alone, "This and following events" and "All events" move the weekdays of a weekly rule, its last day and the skipped days by the same number of days. On the first occurrence, "This and following events" changes the whole event.

**Dragging.** Dragging an occurrence to another time or day, or dragging its bottom edge, asks "Change repeating event" with "This event" and "All events", and the buttons "Change" and "Cancel". Dragging all events to another weekday moves the weekdays of a weekly rule and the skipped days by the same number of days. An event this device cannot read (encrypted, no key) moves as "All events" without asking.

**Deleting.** Delete on a repeating event asks "Delete “<title>”" with "This event", "This and following events" and "All events", and the buttons "Delete" and "Cancel".

- "This event": the day is skipped. The note reads "Deleted this event" with Undo, which brings the occurrence back, also when another device skipped the same day meanwhile.
- "This and following events": the event ends the day before, and events changed on their own from that day on are deleted too. The note reads "Deleted this and following events" with Undo. If the occurrence is the first one, the whole event is deleted.
- When single occurrences were changed earlier, separate events stand in for them, and the last option becomes two: "All events, including N changed one(s)" and "All events, but keep N changed one(s)". The first deletes the changed events with the repeating event. The second first makes them ordinary events of their own, then deletes the repeating event. Undo ("Deleted <title>") makes the repeating event again with its skipped days, and the changed events with it when they were deleted.
- Deleting the event that stands in for one changed occurrence deletes only that event. The occurrence it replaced stays skipped.

**Skipped days from elsewhere.** "This event", in a save, a drag or a delete, and its Undo add or remove only their own day. The days skipped by another device or the AI meanwhile stay, also when the write was made offline or waited through a reload. The write reads the event's days first and saves them with the event's `updated_at`; when the event was saved in between, it reads them again and tries once more, and after that waits for the next sync with the writes behind it. "This and following events" and "All events" copy or move the days this device last read, when they move an occurrence to another day or start a new event, so a day skipped elsewhere since then can show again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Click vs drag | One slot vs the covered slots. | Dragging up or down changes the span. |
| Kind "Event" or "Task" | Chooses what is saved. | Switching changes the form. |
| Event from Google Calendar | With "Send calendar events to Google" on, it can be changed, dragged and deleted, and the change goes to Google ([integrations](../external/integrations.md)). With it off, the sheet's details are disabled, only tags and linked records can change, and there is no "Delete"; a change made through the API, MCP or the AI waits until the setting is on, and a deletion is never sent. | No effect. |
| Event from an extension | Opens its record. | No effect. |
| Repeating event | Occurrences show as blocks. Saving, dragging and deleting one ask whether the change applies to this event, this and following events, or all events. | No effect. |
| Encrypted calendar, key on this device | Text sealed on save. | No effect. |
| Encrypted calendar, no key | Existing events cannot be opened; new ones, and edits to ones this device opened before, are queued, kept sealed to this device's key and shown as not saved yet until the key arrives. | No effect. |
| Member (not owner) | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sheet; ends a column drag, a move or a bottom-edge drag with nothing changed. | Asks "Discard changes?"; "Discard" drops what was typed. |
| Click outside | Closes the sheet. | Asks "Discard changes?". |
| Navigate away | The screen closes. | The sheet and its text are lost. |
| Switch workspace | Same. | Text lost; a queued event write is kept on this device and sent when the same person is back in that workspace ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | Sheet text is lost; a queued write is kept. |
| Server unreachable | Events save locally and are queued; the title is still parsed on this device. | Same. |
| Signed out | Returns to sign-in. | Text is lost; queued writes are kept and sent after the same person signs in again. |
| Key unavailable | Events cannot be sealed; a new event or an edit (from the sheet or a drag) is queued and waits for the key. | Same. |
| Changed elsewhere | The block changes under the sheet. | Last write wins. |
| Deleted elsewhere | The block disappears. | Saving is refused; the block disappears. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Needs the calendar write scope for a token. Any member can edit any event.

**Encryption.** Sealed text for an encrypted calendar; Google events stay plain. An event whose text reached this device sealed since this device last opened the workspace is sealed on every later save, even when the server later names another source for it.

**Offline and sync.** Create, update and delete are queued and shown at once; reads are layered with them. A new or changed event the server hasn't saved yet, while the server can't be reached or the write waits for this device's key, has a dashed outline and "Not saved yet" after its time in the calendar, "Not saved yet" in place of its length on Today's timeline, and "Not saved yet: <reason>" in its sheet; the tooltips name the reason ("waiting for the connection" or "waiting for this device's key"). When the write was kept for a device key this device no longer has, the reason reads "this device no longer has the key this edit was kept for" and the sheet offers "Discard edit", which drops the write: a new event goes, and a changed one goes back to the server's version.

**Other devices and members.** Others see the event within 30 seconds. Last write wins. ["Done" on Today](../today/today-dashboard.md#event-done) is the whole workspace's and changes nothing in the calendar; the sheet and an event that replaces the occurrence keep it while the start is the same.

**History and undo.** Delete shows "Deleted <title>" with "Undo" (not for an encrypted, extension or Google event). A move and a resize show "Moved <title>" or "Changed <title>" with "Undo", which puts the times back, in a connected calendar too. After a second move, Undo goes back to the first one, and Undo again to the start. It is refused when the times were changed since. For an event whose times this device doesn't hold there is no Undo. An edit in the sheet has no undo. Undo of a delete on a repeating event is described in "Repeating events".

**Containers.** Events belong to the workspace. A record in "Links" can be a task, page or project.

**Archived and locked state.** Locked events: see Encryption.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension events open their record. Through the extension API an extension can only set `recurrence: "yearly"`.

**AI and MCP.** The AI can propose, update and delete events ([proposed actions](../ai/proposed-actions.md)); accepting one in an encrypted calendar seals it on this device. The read-only rule for connected-calendar events is enforced in the event sheet only. The server checks an event's source only for [calendar feeds](feeds.md), whose events it refuses to change or delete, so the REST API, MCP and AI proposals can still change or delete events from a connected calendar.

A new event made by the AI or with `events_create` over MCP is all day when it is sent days and no time (`2026-12-27`, or midnight to midnight), unless `all_day` is false.

The AI puts a timed event in the member's [hours without AI](../ai/proposed-actions.md#hours-without-ai) only when the member named that time or accepts it, and an MCP client can't. Events made or moved by hand, all-day events and synced ones can be there.

A change of only an event's start, proposed by the AI or made with `events_update` over MCP, moves the event and keeps its length: 15:00 to 16:00 moved to 15:30 ends at 16:30, and an all-day event keeps its number of days. The proposal shows that end. A midnight sent for an all-day event is the day as written, whatever offset it has, both in the proposal and once saved. The REST API changes only the fields sent.

<a id="reminder"></a>**Reminder.** The same select as on a task, with the same choices: "No reminder", or how long before the start, each with its time ("At 14:50 on Tue 19 Jan, 10 min before"). It opens on the member's choice for the event, or else on their "Event reminders" setting; with that off, "Reminder" is in the "Add" row. Left as it opened, nothing is saved and the event goes on following the setting. The choice is the member's own ([event reminders](../shell/notifications.md#which-events-alert)). It is hidden while "All day" is ticked, and kept for when the event has a time again. An event from Google has it, and a sync leaves it alone; a calendar feed's event, which can't be changed, does not. A repeating event asks which events the change is for, as for any field. An event made from another keeps what every member chose for that one: a changed occurrence, "This and following events", and Undo of a delete. In an encrypted workspace the server can read the minutes, as it can the times.

`events_create` and `events_update` take `reminder` (minutes before the start, "off", or null to follow the setting), which is that of the member they run for, and `recurrence` (an iCalendar RRULE subset: FREQ=DAILY, WEEKLY, MONTHLY or YEARLY, INTERVAL, BYDAY for weekly, and UNTIL=YYYYMMDD or COUNT; or the words daily, weekdays, weekly, monthly, yearly) and `excluded_dates` (YYYY-MM-DD days to skip). These days, and the `original_date` of an event that replaces one occurrence, are days in the event's own timezone, whatever timezone the calendar shows, and are saved as sent: in another timezone an occurrence can change weekday when the clocks change, and two can fall on one day. The events that the assistant reads name that timezone (the workspace's for an event without one), and a repeating one has `occurrence_date`, the day of the occurrence there. An all-day event has days there for `starts_at` and `ends_at`: its first, and the one after its last. The proposal text names the repeat, for example "Create event “CS101” at …, every week on Mon and Wed". `events_delete` on a repeating event with changed occurrences is proposed as "Delete event “CS101” and its 2 changed events". With `keep_changed: true` it reads "Delete event “CS101”, keeping the 2 changed events", and the changed events stay as ordinary events. Undoing an applied delete restores the repeating event and its changed events, linked as before.

**Notifications and webhooks.** Creating, changing and deleting an event fire `calendar_event.created`, `calendar_event.updated` and `calendar_event.deleted` ([webhooks](../settings/webhooks.md)). Not confirmed for notifications.

**Preferences.** Workday hours, default length and the calendar's timezone ([calendar views](calendar-views.md)).

## Edge cases

- A change read from Google is not sent back. With "Send calendar events to Google" on, events made or changed here are sent, except repeating and encrypted ones; the server answers each event's `google_sync` ("synced", "pending", "refused", "repeating", "encrypted" or "not_sent"), which the sheet shows in words, see "What Google doesn't have". A task scheduled here is inserted into Google, patched when moved and removed when finished.
- A click on a block with a pointer movement above 5 px is a drag, not a click. An event that cannot be dragged has no drag, so the click still opens it.
- The parse can move the event to the time, date and length a title names.
- A repeating event the AI proposes is drawn as one block until it is accepted.
- One date that the AI moves is one suggestion, see [a moved date](../ai/proposed-actions.md).
- In an encrypted calendar the title is not parsed, so the repeat is set with the "Repeat" row.
- A repeating event in Google Calendar comes in as one event for each occurrence, so a change or delete here applies to that occurrence only. The sheet cannot tell such an occurrence from a single event. A repeating event made here is not sent to Google.
- Undo of a drag or resize of one occurrence deletes the event that stood in for it and brings the occurrence back; that of all events puts back the rule and the skipped days with the times.

## Open questions and verification

- Not confirmed: whether the server should refuse changes to connected-calendar events from the REST API, MCP and AI proposals. It does not today.
- Kept tests: `clients/app/test/calendar.test.ts` "turns a click in a column into a quarter-hour slot"; "turns a drag in a column into the quarter hours it covers, in either direction"; "moves an event to the time, date and length a parsed title names". `clients/app/test/recurrence.test.ts` (occurrences across a clock change, one, following and all changes and deletes). `clients/app/test/calendar_screen.test.tsx` "moves an event dragged to another day, keeping its length, and leaves extension events and connected ones it can't send where they are"; the tests under "an event and Google Calendar"; "moves an event dragged in a calendar this device has no key for, since its times are not sealed"; "deletes one class by skipping its day, and Undo brings it back"; "keeps a day skipped on another device when one class is …"; "skips a day once that another device skipped too, and Undo brings it back"; "skips both days of two classes changed offline in a row"; "skips a day of a class saved elsewhere between the read and the write …"; "makes no event in place of a class of an event …"; "names the moved class when every class is deleted"; "makes the moved class again with the classes on Undo"; "saves a change to one class as an event in its place"; the tests under "event sheet in an hour the clocks skip"; "changes an event's end by dragging its bottom edge, to no less than 15 minutes, and offers no edge on a connected event"; "on a touch screen, leaves a swipe over a day to scrolling, makes an hour-long event on a tap, and selects a range on a hold and a drag"; "deletes an event without asking and makes it again on Undo"; "marks an event made while the server is down as not saved yet until it is sent". `clients/app/test/offline_keys.test.ts` "keeps a new event this device has no key for, through a restart, and sends it once the key arrives". `clients/app/test/store.test.js` "shows the calendar while the server is down, from the last fetch and the tasks on this device"; "keeps calendar event writes made while the server is down and sends them once it is back". Contract cases `calendar/events-create`, `calendar/events-update-and-show`, `calendar/events-refused-writes` and `sealed/calendar-events-from-a-device`, `calendar/events-repeat`, `ai/repeating-event-delete-and-undo`, `ai/change-in-the-shown-zone`, `ai/reply-in-the-shown-zone` and `ai/start-moved-alone`. Rule unit tests (shared with the client through WebAssembly) are in `crates/aquamarine-core/src/recurrence.rs`; occurrence tests in the event's zone are in `crates/aquamarine-server/src/recurrence.rs`. Tests of the Google Calendar pull and push are named in [integrations](../external/integrations.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
