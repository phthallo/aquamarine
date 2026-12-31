# Convert and copy a record as another kind

## Summary

A task, an event or a note can be turned into one of the other two kinds, or copied as one. "Convert to" makes the new record and removes the original. "Copy as" makes the new record and keeps the original. Both open the new record at once and show a note with Undo.

It lives in three menus:

- the task sheet's ⋯ "More actions" menu;
- the event sheet's ⋯ "More actions" button, next to Delete;
- the note's "Note options" ⋯ menu.

Each menu has a "Convert to" and a "Copy as" submenu. Each submenu lists the two other kinds, out of Task, Event and Note. Fields the new kind cannot hold are dropped, and the note says which. Converting is a create followed by a delete (an archive for a note); there is no server request that converts.

## The simple case

The user opens the task "Book flights", which has a due date and two subtasks, and chooses ⋯, "Convert to", "Event". The task sheet saves anything typed and closes. An event sheet opens for an all-day event "Book flights" on the due date. Its description holds the task's notes and the subtasks as "- [ ] Passport" and "- [x] Dates" lines. The task is deleted. The note "Converted to event" shows with Undo. Undo removes the event and brings the task back, with its subtasks.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Menu: ⋯ menu, "Convert to" or "Copy as" (invoke)
    Menu --> [*]: Escape or click outside (discard)
    Menu --> Saving: kind picked
    Saving --> Scope: repeating event, convert
    Scope --> [*]: Escape or cancel (discard)
    Scope --> Asking: "This event" or "All events"
    Saving --> Asking: any other record
    Asking --> [*]: confirm declined (discard)
    Asking --> Done: no question, or "Convert anyway" / "Copy anyway" (commit)
    Done --> [*]: new record open, note with Undo
    Done --> [*]: Undo (original back, new record removed)
```

### Starting

Open the ⋯ menu and pick a kind under "Convert to" or "Copy as". The menu entries are not offered for every record:

| Record | "Convert to" | "Copy as" |
|---|---|---|
| Task | Yes | Yes |
| Note | Yes | Yes |
| Event made in Aquamarine | Yes | Yes |
| Event from a connected calendar, a calendar feed, an extension, or a task (it has a `task_id`) | No | Yes, as Task, Event or Note |
| Event or note this device cannot decrypt (locked) | No | No |

On the event sheet the ⋯ button shows for every event that is not locked, so a connected calendar's event offers Copy alone. Such an event can also be copied as an event: the copy is made here, with the same times, text, tags, links and repeat (when this device can read the rule, else "Repeat wasn't carried over"), and without the calendar, feed, extension or task it came from, so it can be edited, moved and deleted. An event made here offers only Task and Note. A new, unsaved event has no ⋯ button. The note's menu entries are not shown on an archived note, which has no "Note options" menu.

### Ending at once

Escape or a click outside the menu closes it and changes nothing.

### Becoming extended

Before anything is made, the sheet is brought up to date:

- **Task sheet.** What was typed is saved and the sheet closes. If saving fails, nothing else happens. The subtasks are then fetched again; a task with subtasks that can't be fetched or found on this device is not converted or copied, and the error note "This task's subtasks couldn't be loaded. Try again once the server can be reached." shows. The save stays.
- **Non-repeating event sheet.** What was typed is saved first, then the saved event is used. A sheet with no edits saves nothing, so a Copy leaves the original untouched.
- **Repeating event sheet.** The sheet closes at once. Its unsaved edits are not saved or carried over, because saving a repeating event asks which events it is for. The record converted is the event as last saved.
- **Note.** The text is saved (flushed) and the conversion starts from the title and body as typed.

### While extended

Up to three questions can come, in this order.

1. **Which events** (convert of a repeating event only). A choice titled `Convert “<title>” to a task` (or `to a note`) with "This event" and "All events". Copy of a repeating event takes all events and does not ask.
2. **Published note.** Converting (not copying) a note that is published goes through the same "Archive and unpublish" confirmation as Archive. Declining stops the convert.
3. **One confirmation**, titled "Convert to <kind>?" or "Copy as <kind>?", with the button "Convert anyway" or "Copy anyway". Its text joins whichever of these apply:
   - "Tasks aren't end-to-end encrypted." when a task is made from a note or event in an end-to-end encrypted collection, or when this device can't tell whether it is;
   - "<n> note links to it and will lose the link." or "<n> notes link to it and will lose the link.", when a note is converted (not copied) and other notes link to it;
   - "The text is cut to its first 500,000 characters." when a task's notes or an event's description would be longer than that.

   When none apply there is no confirmation.

If the workspace cannot write sealed notes or events yet (keys not loaded), the reason shows as an error note and nothing is written. This is checked for new notes and events, not for new tasks.

### Finishing

1. The new record is made on this device through the same calls as creating one by hand.
2. For Convert, the original is removed (see "Removing the original").
3. The note shows "Converted to <kind>" or "Copied as <kind>", followed by a sentence for each item that did not carry over, with Undo.
4. The new record opens in place: a task or event opens in its sheet, a note opens as a page. After a convert from a note, the notes list is shown behind the new sheet.

If removing the original fails, the new record is removed again, the error shows, and nothing changes.

Undo removes the new record and, for Convert, brings the original back, in one step. When the new record was edited since, or is a task with a subtask added since, Undo changes nothing and says so. The original comes back first, and only then is the new record removed, so closing the app in between can leave both but never loses the original. When the server refuses to delete a new task, the original is taken away again, so nothing has changed, and the note says why; if the original can't be taken away again, both stay. When that refusal comes later, after an Undo made offline, both stay and an error note says why, also after a reload. When the server refuses to bring back the original, a new task stays and an error note says why. When the new record's sheet is still open, Undo closes it without asking, and a Save from it writes nothing. When the new note is the page shown, Undo goes to the notes list.

## What carries over

Titles are trimmed. A blank title becomes "Untitled".

| From | To | Carried over | Dropped, with the word in the note |
|---|---|---|---|
| Task | Event | Title. Notes, then the subtasks as "- [ ] title" or "- [x] title" lines, as the description. Tags, links, location. The task's linked note as a link on the event. Time: the scheduled time with its duration, or one hour when it has none. A due date with no time makes an all-day event. No date makes an hour-long event starting at the next full hour today. Repeat: daily, weekly and monthly as is. Weekdays becomes Monday to Friday each week; if the start falls on a weekend it moves to the next Monday. The reminder, when the task has a time. | "Repeat now counts from the date" when the task repeated from completion. "The reminder wasn't kept" when the task had one but no time: an all-day event has none. |
| Task | Note | Title. Properties: tags, date (the due date, else the scheduled day), location, category. Body: notes, subtask lines, each link as a "- [name](aquamarine:…)" line (the id when the name is not known), and the linked note as a [[Title]] line. | "Repeat wasn't carried over" when the task repeats. "The reminder wasn't kept" when the task had one. |
| Event | Task | Title. Description, then the meeting link, as notes. Tags, links, location. Timed: the start is the scheduled time and the length the duration. All-day: the first day is the due date. The reminder, when the member chose one for the event and it has a time. Repeat, only when it is daily, monthly, weekly on the event's own weekday, or Monday to Friday, every 1, with no end. | "The length wasn't kept: tasks last at most a day" for a length over 24 hours. "Only the first day was kept" for an all-day event over several days. "Repeat wasn't carried over" for any other repeat. |
| Event | Note | Title. Description, meeting link and links as lines. Tags, date (the start day) and location as properties. | "Repeat wasn't carried over". "Only the first day was kept" for an all-day event over several days. |
| Note | Task | Title. The text without its frontmatter as notes. Tags (frontmatter and inline #tags). Links written in the text. Frontmatter date as due date. Category. | "The date “<date>” wasn't read" when the date is not YYYY-MM-DD. |
| Note | Event | The same text as description. Tags and links. An all-day event on the note's date, or today when it has none. | "The date “<date>” wasn't read", as above. |

An event converted as "This event" has no repeat, so no repeat item is dropped for it.

### Limits

- A title over 300 characters is cut: "Title cut to 300 characters".
- More than 20 links keep the first 20: "Only the first 20 links were kept".
- A task's notes or an event's description over 500,000 characters is cut. This is asked about before anything is made (see above), not shown in the note.

## Repeating events

Convert asks "This event" or "All events".

- **This event.** The new record is made from that occurrence, without a repeat. That one day is skipped in the series. Undo removes the new record and un-skips the day. Only that day changes: days skipped on another device meanwhile, or converted here while offline, stay skipped. When the event was deleted on another device meanwhile, the new record stays and an error note says "The original was already deleted, so it can't be brought back."
- **All events.** The new record is made from the first occurrence, with the repeat mapped as in the table. The whole event is deleted. Undo makes the event again under a new id. Events changed on their own (moved occurrences) are deleted by the server with the series; Undo makes the ones this device can read again, as part of the new series, as Delete's Undo does.
- **Copy.** Takes all events, without asking, and leaves the series as it was.

## Removing the original

| Original | What Convert does | What Undo does |
|---|---|---|
| Task | The delete is held until the note closes, as with Delete. | While the note is open, cancels the delete, so the task keeps its id, subtasks, focus sessions and links. After it closes: "The original was already deleted, so it can't be brought back." and the new record stays. |
| Event | Deleted. | Makes it again under a new id, so notes that linked the old event lose the link. |
| Note | Archived. A published note goes offline. | Restores it. A published note goes online again only once the server has deleted the new record, so an Undo that is refused leaves it offline. It then stays offline until it is published again: archiving and restoring it, or converting it again and Undo, doesn't publish it. Undo never publishes a note that was offline when it was converted. |

A task's spawned children (those with `spawned_from_id`) are left alone. A task made by an extension or a workflow converts the same way.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Convert or Copy | Convert removes the original, Copy keeps it. | No effect. |
| Repeating event | Convert asks which events; Copy takes all. | "This event" or "All events" decides the new record and what is deleted. |
| Event from a connected calendar, a feed, an extension or a task | Copy only, as Task, Event or Note. | No effect. |
| Locked record | Neither is offered. | No effect. |
| Encrypted workspace | Creating a note or event needs this device's keys. A task from an encrypted record asks first. | No effect. |
| Published note | Convert goes through "Archive and unpublish". | Declining stops it. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the menu. | Closes the question and stops. Nothing is made. On a repeating event the sheet is already closed. |
| Click outside | Closes the menu. | Same as Escape. |
| Navigate away | The menu closes. | Cannot happen while a question is open; the dialogs are modal. After the new record is made, navigating leaves it in place. |
| Switch workspace | Not confirmed. | Not confirmed. |
| Window hidden or closed | Nothing was changed. | A write already made is kept and sent later; a question not yet answered is dropped. Closed during Undo, the original is back, and the new record may stay too. |
| Server unreachable | The task sheet's save is queued, and Convert goes on. The creates and the delete are queued. | Same. A task's held delete is sent when the note closes. |
| Signed out | The app returns to sign-in. | Queued writes are kept on this device and sent after the same person signs in again. |
| Key unavailable | Neither Convert nor Copy is offered for a locked record. | If keys are not loaded, the reason shows as an error and nothing is written. |
| Changed elsewhere | The record used is the one this device holds. | The change feed may update the original while a question is open; the copy made is from what was read. Not confirmed. |
| Deleted elsewhere | The sheet shows its usual deleted state. | Not confirmed. |
| Input changes | No effect. | No effect. |

After a cancel the user is left where they were, except on a repeating event, where the sheet has already closed.

## Interactions with other systems

**Permissions.** Any member who can create and delete the two kinds can use it. An API token cannot start it; it is a client action.

**Encryption.** A note or event in an encrypted collection is created sealed by this device, so keys must be loaded. A task made from one asks first, because tasks are not end-to-end encrypted. A locked record cannot be converted or copied.

**Offline and sync.** The new record and the delete are ordinary queued writes ([records and sync](../foundations/records-and-sync.md)). The new record opens from this device's copy before the server has accepted it.

**Other devices and members.** They see a new record and a deleted or archived one, with no link between them.

**History and undo.** One Undo on the note removes the new record and restores the original. Its limits are in "Removing the original".

**Containers.** Not carried over. The new record is made in the default place for its kind.

**Archived and locked state.** A note is archived, not deleted. Locked records are not offered.

**Workspace folder.** A new or archived note changes the folder as it would by hand.

**Publishing.** A published note asks "Archive and unpublish" before it is converted; copying a published note does not ask.

**Extensions.** An event from an extension can be copied but not converted. Extensions see the new record as an ordinary create and delete.

**AI and MCP.** MCP has no convert tool. An agent makes the new record and deletes the old one.

**Notifications and webhooks.** A convert is a create plus a delete or archive, so "created" and "deleted" or archived triggers of workflows and webhooks fire as they would by hand.

**Preferences.** No preference applies. The workspace's time zone sets the clock for new events.

## Edge cases

- **Copy then edit.** The copy is independent. Editing the original does not change it.
- **Links to the original.** After a convert of an event, notes that linked it lose the link, also after Undo. After a convert of a note, the links in other notes break unless Undo restores the note.
- **Dates.** A task with a scheduled time and a due date makes a timed event; the due date is not used.
- **Next full hour.** A task with no date makes an event at the next whole hour of the workspace's clock.
- **Task with subtasks not loaded.** See Becoming extended.

## Open questions and verification

- Kept tests: `clients/app/test/convert.test.ts` (the mapping), and the "convert" cases in `clients/app/test/task_editor.test.tsx`, `clients/app/test/calendar_screen.test.tsx` (with "converts an event to a task, and Undo …" for a reload and for each refusal, and "keeps a day skipped on another device when Undo brings back one converted class: …", "keeps the event's converted days out of the calendar while offline, …" and "keeps the new task and says why when Undo finds the event deleted on another device") and `clients/app/test/pages.test.tsx` (with "converting a published note", and "leaves a note that a refused Undo left offline as it is …").
- "Changed elsewhere" while a question is open is not confirmed.
- The new unsaved event sheet and the archived note have no menu; this was read from the code, not run.
- Task notes and event descriptions have no server limit of their own. The 500,000-character cut keeps a request under the server's 2 MB body limit; whether a lower, stated limit is wanted is open.
