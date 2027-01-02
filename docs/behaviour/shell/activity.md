# Activity

## Summary

Activity lists every change to the workspace as a **receipt**, newest first, grouped by day. A receipt says who made the change, when, which records it touched and, for the app's AI, an MCP client or a workflow, what it did and whether it can be undone. A receipt is one of two things:

- one save of the server's change log: the changes one writer made in one transaction, such as one edit of a task or one import;
- one AI run's or MCP call's changes, read from the change list ([proposed actions](../ai/proposed-actions.md)).

The screen has the route `activity`. `activity/<type>/<id>` is one record's **History**: the same list for one task, note, event, project, routine or extension record. `activity/receipt/<id>` is the whole list with that receipt open, when it is among the newest 50; a status note's "View" opens it. Activity is reached from the sidebar link "Activity" (one of the links that start hidden; "Show hidden" in a link's context menu adds it, see [sidebar](sidebar.md)), from the palette's "Go" row for Activity, from the "All activity" link and the lines of the "Changes" tab in the [notifications popover](notifications.md), from the widget's "Open Activity" button, from the "History" context-menu row of a task, event, project, routine or extension record, from "History" in a saved task's "More actions" menu, and for a note from "Activity for this note" in its [note history](../notes/note-history.md) (a note's context menu has no "History" row, since "History" on a note means its versions). Receipts of other writers also show in that "Changes" tab, and receipts show in the Activity widget ([panes and widgets](panes-and-widgets.md)). An MCP client reads the same list with the tool `activity_list` and the resource `aquamarine://activity`.

The list is read from the server for each request and is not kept on the device. It works in the desktop app and the web app, in a narrow window and for any role. Settings, tags, reads and focus timers are not receipts.

## The simple case

The user opens "Activity". The heading reads "Activity", and under it are a search box, and the chips "Everyone" (pressed), "You", "AI", "Workflows", "Agents", "Clients" and "Extensions". Under today's heading, rows read, for example, "You Added task Call the bank" with a time at the right and an "Undo" button, and "AI Added task Book the venue". The user clicks "Undo" on the first. The task is deleted, a note says "Deleted Call the bank" with its own Undo for a few seconds, and the row loses its "Undo" button. They click "Added task" on the second row. A sheet opens with who, when and the change in full, and closes with its Close button or Escape.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Loading: open the screen
    Loading --> Listed: first page arrives
    Loading --> Failed: request fails
    Failed --> Loading: Retry
    Listed --> Loading: filter chip, search text (after 250 ms), workspace switch
    Listed --> Listed: Show more (next page added)
    Listed --> Details: click a verb
    Details --> Listed: Close, Escape
    Details --> Listed: Undo (commit)
    Listed --> Listed: Undo on a row (commit)
    Listed --> Opened: click a record's name, or Open in the sheet
    Opened --> [*]
```

### Starting

Opening the route requests the newest 50 receipts. While the first page is on its way the screen shows "Loading". An empty answer shows "No changes yet", and so does one record's History ("Nothing matches “<search>”" with search text, "Nothing matches these filters" with only a chip). The search box and chips show once the list has had a row. The cross at the end of the box ("Clear search"), shown while it has words, empties it. A failed request shows the error text, or "Activity didn't load.", with "Try again".

Each row has, from the left, a coloured dot, the writer's name in bold, the verb as a button, the record's name, a line under them, the time, and at most one button.

- **Writer.** "You" for the signed-in member's own writes, the member's name for another member ("Member" when the name is unknown), "AI" for the app's AI, "Aquamarine" for the server's own changes, an extension's name for an extension, and the name of a workflow, an agent, an MCP client, an API token or a connected provider otherwise. The dot is ink for you, violet for the AI and agents, teal for workflows, blue for MCP clients and API clients, amber for extensions and grey for the rest.
- **Verb.** "Added task", "Updated note", "Deleted event", "Completed task" (a task marked done), in the record kinds task, note, event, project, routine, file, collection (only "Deleted collection", for one [made without an extension](../extensions/collections.md)) and, for an extension record, the collection's singular name. A receipt for several records reads "Added 3 tasks, updated 1 note", with "N more" when more than 50 records were touched. An AI or MCP receipt counts each kind of change, and names a kind of record once ("Added 2 tasks, changed 1, edited 1 note").
- **Record's name.** Shown when the receipt names one record. It is the record's name now, not when it changed. A record that is archived or deleted has a name that is plain text: a deleted task, event or collection keeps its name while Undo can bring it back, and reads "a task" after that. A task that was deleted with its subtasks reads "Deleted task <name>", and the details sheet lists them all. A name that is a link opens the record: a task opens its editor, a note its page, a routine, a project, an event on the calendar, an extension record in its extension. A file has no link. For an end-to-end encrypted record the server sends no name, and the device names it from the records it holds, or shows "an encrypted <kind>". A record that is not encrypted but has no name to show reads "a <kind>".
- **Line under.** The writer's kind, for kinds other than you, a member, the AI and the server ("Workflow", "MCP client", "API client", "Agent", "Extension", "Sync"); "changed <fields>" for a receipt of one record, in the app's words for them ("changed text, title"; at most 3, then "+N"), with "archived or restored", "paused or resumed", "starred or unstarred", "all day turned on or off", "started or stopped using as template" and "kept or returned to draft" in place of "changed", because a receipt has no values, and without the status and end of a pause that "Completed task" already says; "<n> saves" when several saves were folded in; "undone", "failed" or "some failed" for AI changes, and "undone" for a delete that was just taken back.
- **A change that failed.** The line says that it wasn't made, "Didn't edit note Plans". Where only some of a run's changes failed, it counts the others.
- **Time.** The time of day on the workspace's clock setting. Day headings ("Today", "Yesterday" or a date) use the workspace's time zone.
- **Button.** "Undo" when Undo can work (see Finishing). The record's name is the way to open it.

Saves of one record by one writer within 10 minutes of each other, all updates, are one receipt with the fields of all of them and "<n> saves", so typing in a note is not a receipt for every save. Folding is done within a page of results, so a run of saves that crosses a page boundary shows as two receipts.

A record's History shows "History" and the record's name as the heading, with the link "All activity", and has no search box or chips. A path whose record type is not one of task, page, note, event, project, routine and record opens Activity unfiltered.

### Ending at once

Leaving the screen, or closing the sheet, changes nothing. Opening and reading a list writes nothing.

### Becoming extended

- **A chip.** Pressing a chip sets the filter and requests the list again from the start. "You" keeps your own writes, "AI" the app AI's, "Workflows" a workflow's, "Agents" an agent's, "Clients" an MCP client's and an API token's, "Extensions" an extension's, "Everyone" all. The server also accepts "members" (other people) and "sync" (connected providers), which have no chip.
- **While you were away.** A chip of its own after the writer chips, pressed and unpressed on its own, keeps only others' changes since you were last away (`?away=1`, from `away_since` in `GET /presence`; see "Time away" in [presence](presence.md)). It combines with a writer chip and the search. Before your first use, or before you were first away, the list is empty. With the [Daily brief](../agents/standing.md#daily-brief) agent, its line for that time away shows above the list.
- **Search.** Typing in "Search" requests the list again 250 ms after the last key. At most 200 characters. The words match the current title of a task, note, event or project that a change touched, and the summary of an AI or MCP change, ignoring case. They also match a deleted task, event or collection that Undo can bring back. They do not match a routine's or an extension record's name. An encrypted note's title is not matched, because the server holds it sealed. Not confirmed for a title sealed before titles were sealed.
- **"Show more".** A link under the last day, shown while the server has another page. It adds the next 50 receipts below. It also loads the next page by itself once it scrolls within one screen height of view.
- **A verb.** Clicking the verb opens the details sheet.

An answer to an earlier request that arrives after a newer one was sent is dropped.

### While extended

The list stays as loaded while the user scrolls. It does not refresh by itself: a change made on another device or by another member shows after the user changes a chip or the search text, switches workspace or opens the screen again. Not confirmed whether anything else reloads it.

The **details sheet** has the verb line as its title and the buttons "Open" (for a receipt of one record that can be opened) and "Undo" (when it can work). It lists "Who" (the writer's name and, for anyone but you, their kind), "When" (the full date and time), and then either each record's name with, under it, all the fields that changed, in the words of the row ("changed due date, notes") and, in a receipt of several records, its action ("created", "completed"), with "N more" past 50, or each AI change's summary, with its status when it is not "applied".

### Finishing

- **Undo on a receipt of AI or MCP changes.** It undoes the applied changes of the receipt that can still be undone, as "Undo" does in the AI bar ([proposed actions](../ai/proposed-actions.md); the window is 24 hours). A note says "Undone", or "<n> changes undone", or "Undone, except 1 field edited since.". The receipt then reads "undone" under it. If the server refuses, an error note shows and the row stays as it was. It is the same where notes or events are end-to-end encrypted: a note that an MCP client made is archived, its move, archive or last edit is put back, and an event that it made is deleted ([what the server keeps for it](../external/mcp-server.md)). A client's edit or delete of an encrypted event has no Undo. Once an encrypted note or event was edited, Undo of its creation is refused, also after the edit was undone.
- **Undo on a receipt you made.** Offered only when the receipt is yours, lists every record it touched, and each record was created, is still there and is a task, a project or a routine. It deletes them with one note, "Deleted <name>" or "Deleted <n> records", whose Undo brings every one back while the note is shown. The row then loses its button. A task goes with the subtasks that the same receipt made. If it has any other subtask, such as one added on another device, the server refuses the delete when the note closes: the task stays with all its subtasks, also those that the receipt made, and an error note says "This was edited after the change, so undo would lose that edit." This holds when this device doesn't have the subtasks or can't read them, when the Undo was made offline, and after a reload: the server knows which task each is under.
- **Undo on "Deleted task" and "Deleted event".** For 30 days, whoever deleted it: any member, a client, an agent or a connected service. It brings the record back under its old id, so links to it work again: a task with its subtasks, calendar events, tags, handwriting, focus sessions and drafted follow-ups, and the tasks that waited for it wait again; a repeating event with its skipped days and the events changed on their own. A note says "Undone", and the name is a link again. What is gone by then is left out: its project, note, person, tag or series, or what encryption erased. The note then names it: "Undone, except its project and tags". A task whose parent is gone, or is a subtask by then, becomes a task of its own, and the note names its parent task. A task whose project was archived comes back in that project. An agent's work on the task stays ended. On another device that still lists the line, Undo does nothing more. Once it is erased, or when the Undo on the note or Ctrl/Cmd+Z already made it again, an error note says "This can't be brought back any more." When a record of another workspace took the id meanwhile, an error note says so and the line keeps its Undo.
- **Undo on "Deleted collection".** The same, for 30 days, for who made the collection, an admin and the owner. It comes back with its records, as from the notice of its delete. Other members see the line without the name and without Undo. In a workspace with 20 collections, an error note says why it can't come back.
- **What a delete leaves nothing of.** An event from Google Calendar or a feed is deleted there. When calendar events become end-to-end encrypted or move to a new key, the deleted events are erased, and with a new key for the notes the handwriting on deleted tasks.
- **The same Undo elsewhere.** The records of [finished work in a channel](../ai/channels.md#changed) have it on their rows.
- **Receipts with no Undo.** Another member's, an extension's or a client's other changes, updates, other deletes, changes of notes and events, a notification that a workflow sent ("Sent notification"), and a receipt of an AI change that was dismissed, failed or is no longer undoable.
- **A record's name, or "Open" in the details sheet.** Opens the record and leaves Activity in its tab. A row has no Open button: its record's name is the link.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| A chip other than "Everyone" | Only that writer's receipts. | Pressing another chip replaces it; the list reloads. |
| "While you were away" pressed | Only others' receipts since you were last away. | Pressing it again shows every time; the list reloads. |
| Search text | Only receipts of records whose title has the words. | Editing the text reloads after 250 ms. |
| A record's History | Only that record's receipts; no chips or search. | "All activity" opens the full list. |
| Encrypted workspace | Same list. Records this device can open are named; the others read "an encrypted <kind>". | No effect. |
| Token or MCP client with some read scopes | Only the record kinds its scopes read; no AI receipts. | No effect. |
| Another member's changes | Listed with the member's name; Undo only on a deleted task, event or collection. | No effect. |
| Narrow window | Same list. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the list. | Closes the details sheet. |
| Click outside | No effect. | Not confirmed: the sheet is not modal and has no dimmed area. |
| Navigate away | The screen closes. The filter, the search text and the pages loaded are not kept. | Same. |
| Switch workspace | The list starts again for the new workspace; a chosen row is cleared. | Same. |
| Window hidden or closed | Nothing is kept. | An Undo already sent completes on the server. |
| Server unreachable | The load fails and shows "Try again". Receipts already shown stay. | Undo of AI changes and of a delete fails with an error note. Undo of a created task or project is held on this device and sent like any delete ([records and sync](../foundations/records-and-sync.md)). |
| Signed out | The screen closes with the shell. | Same. |
| Key unavailable | Records this device cannot open read "an encrypted <kind>". | Same. |
| Changed elsewhere | The list does not change until it is loaded again. | A receipt in the sheet is not updated. |
| Deleted elsewhere | A record deleted elsewhere keeps its row and link until the list is loaded again. Not confirmed: what the link opens. | Same. |
| Input changes | No effect. | No effect. |

The user is left on Activity, with the list as it was.

## Interactions with other systems

**Permissions.** `GET /activity` needs any read scope. It lists only the record kinds the session can read: tasks with `read:tasks`, notes and files with `read:notes`, events with `read:calendar`, projects with `read:projects`, routines with `read:routines` and extension records and deleted collections with `read:extensions`. The AI's and MCP clients' changes (the change list) are listed only to a session with every scope, and only the member's own; another member's AI changes are left out. A token that carries keys is refused. Changes by other members are listed, for the record kinds the session can read. The name and the Undo of a deleted task, event or collection are answered to the app's own session only, never to a token or an MCP client. Bringing one back needs the scope that deleting it needs.

**Encryption.** The server sends a title only where the record is not sealed. For a sealed note or event it names the changed text as `encrypted_text`, which shows as "changed text", and not which part of the text changed. A sealed record's title in a receipt comes from this device's own copy ([privacy model](../../privacy-model.md)). A deleted sealed event reads "an encrypted event" and comes back sealed.

**Offline and sync.** The list is a request, not a record: it is not queued, not kept and not shown offline. The widget shows "Activity didn't load", and both it and the screen have "Try again".

**Other devices and members.** Receipts of other devices and members are listed with their names. They arrive when the list is loaded, not through the change feed.

**History and undo.** This is the history. A note's earlier versions are separate ([note history](../notes/note-history.md)). Undo is described above.

**Containers.** Receipts belong to one workspace. A switch reloads.

**Archived and locked state.** An archived record, and a deleted one that can come back, is named but not linked. A locked record this device cannot open is named "an encrypted <kind>".

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension's record changes are receipts with the extension's name and the collection's noun; the record's name is its `title` or `name`, read from the data the server keeps encrypted at rest, when the collection is not sealed. Every write an extension's code makes is credited to the extension: through its own token, and for calendar events, which go through the member's session so they can be sealed, by the app sending `X-Aquamarine-Extension: <id>`. The server takes that header only from the member's own full session and keeps it as the change's client with no origin, so a workflow's `made_by` still reads it as a person. A calendar write an extension made offline and the outbox sends later is credited to the member. An extension view can show a "History" button for one of its own records with `ui.history(recordId)`; the app checks that the record is the extension's before it opens `activity/record/<id>`, and the extension never receives the changes ([extension API](../../extensions/api.md)).

**AI and MCP.** The MCP tool `activity_list` takes `after`, `limit` (1 to 200), `writer` (everyone, you, members, ai, workflows, agents, clients, extensions, sync), `record_type` with `record_id`, and `q`, and answers `{ receipts, next }` as the route does. It needs any read scope. The resource `aquamarine://activity` is the newest page; it is listed, and can be read, with any read scope. A write by an MCP client that answers a JSON object also answers `receipt_id`, the id of its receipt in this list (`a:<action id>`). A tool that answers a list or fails has none.

**Notifications and webhooks.** The popover's "Changes" tab has up to 10 lines made from the newest 50 receipts of others (`GET /activity?others=1`): one line for each run, one for each other call that can be undone, and one a day for the rest of each writer that has no runs. A line has the same writer, verb and Undo as in Activity. Sent notifications and offers of Auto are left out ([notifications](notifications.md#while-extended)). The bell does not count these lines. No webhook carries a receipt.

**Preferences.** The workspace's time zone sets the day headings; the time format sets the clock.

**The widget.** The "Activity" widget lists the newest receipts that fit its tile (6 when the tile has not been measured), with the same rows and Undo. Its pane header has "Open Activity". An empty list says "No changes yet".

## Edge cases

- A receipt lists at most 50 records or changes; the rest are counted ("N more").
- A record that was [merged into another](../records/merge.md) keeps its name here, without a link, until the merge is undone.
- A change made by the AI within 5 seconds of an applied change of the change list is shown by the change list's receipt, not twice.
- A path `activity/task/<not an id>` is an error from the server ("record_id must be a record's id"), shown as the load error.
- The "Aquamarine" writer is a change with no signed-in writer, such as a job.

## Open questions and verification

- **Not confirmed:** whether the details sheet closes on a click outside it; it is not modal in code.
- **Not confirmed:** whether the screen shows a change made elsewhere without a reload.
- **Not confirmed:** whether a title sealed before titles were sealed is matched by search.
- Kept tests: `clients/app/test/activity.test.tsx` "names each writer and record, offers Undo only where it can work, and loads the next page"; "asks the server again for one writer or the words searched"; "deletes on Undo no subtask that the receipt didn't make: …"; "keeps on Undo a subtask this device doesn't have with its task that stays: …"; "brings a deleted task back on Undo and links its name again"; "puts a deleted collection back on Undo, and says what a task came back without"; "shows one record's History from its route"; "opens one receipt from its route, which a notice's View links to". `clients/app/test/extensions.test.tsx` "shows a History button only for the extension's own records". Contract cases (`crates/aquamarine-contract/tests/cases/activity.rs`): "activity/writes-are-receipts-newest-first", "activity/pages-by-cursor", "activity/ai-changes-carry-their-actions", "activity/filters-by-writer-and-record", "activity/scoped-token-sees-what-it-reads", "activity/mcp-writes-answer-their-receipt", "activity/extension-records-are-named", "activity/writes-for-an-extension", "sealed/undo-of-what-a-client-made" and "sealed/key-token-edits-canvas-cards" (`crates/aquamarine-contract/tests/cases/sealed.rs`), and all of `crates/aquamarine-contract/tests/cases/deleted_items.rs` (and "needs/proposals-and-questions", owned by [needs you](../today/needs-you.md)).

Verified against Aquamarine commit: Not yet verified against a running build.
