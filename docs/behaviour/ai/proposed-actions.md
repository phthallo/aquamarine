# Proposed actions

## Summary

When the assistant wants to change something, it does not. It proposes. A run's proposed changes show under its reply as one set, in its card beside what it is about on a wide window or in the answer card above the composer on a narrow one ([asking the AI](ai-bar.md)), and also on the screens they would change: a proposed task in the task lists and on Today, a proposed event or move drawn dashed on the Calendar and on Today's timeline, a proposed rename on the task's row, a proposed note edit as a diff. Each change has a labelled accept button ("Add task", "Change", "Apply edit" for a note edit, "Delete", or "Accept" when the kind is unknown) and "Dismiss". Accepting makes the change, as the user, and the line shows what happened ("Added", "Changed"). Afterwards the user can take it back with "Undo". Reads happen without asking ([AI bar](ai-bar.md)).

## The simple case

The user asks "move my 3pm meeting to 4pm". The calendar draws the event dashed at 16:00 and strikes it at 15:00, and the conversation's card lists a change “Standup” with "Change" and "Dismiss". The user clicks "Change". The line shows "Changed" and the event has moved. A later "Undo" puts it back.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> Applied: Accept (commit)
    Proposed --> Rejected: Dismiss (discard)
    Applied --> Undone: Undo
    Proposed --> Failed: record gone or refused
    Proposed --> Proposed: note changed since (409, shown again)
    Proposed --> Replaced: assistant proposes the same change again
```

### Starting

An action appears as soon as the assistant proposes it, while the run continues. The assistant is told that nothing has changed yet, so its reply doesn't say "Added" or "Logged" for a change that waits. Each line is a summary built from the action's arguments (for example the note's title, or an event's title and time). The chevron beside a line, labelled "Details", shows the arguments. For a note's new text (a new note, an edit, an addition or a section), it shows a diff of the note instead: removed text struck through, added text highlighted, and unchanged stretches cut to two lines on each side with "…"; a waiting change is compared with the note as this device holds it, while an applied change, a section, a daily note named by date and a note the device does not have show only the new text. A change sent to another server lists its arguments as sent. A new or changed task shows one line as its list row reads, such as "Tomorrow 09:30 · Aquamarine releases": the day and time (or "due" and the day), the project's name and the tags. Other changes list the rest of their arguments by name, with dates written as the lists write them; ids and the note a task came from are never shown. A click on the line's name opens a saved task in the task editor, as a list row does. For any other change it shows the change where it lands, or the details when no screen shows it. A proposed new task shows its title as a field and its due date as a button ("add date" when it has none); a changed title or date is saved to the proposal before it is accepted. A task with a scheduled time shows the time without a field. A note edit reads "Edit “Semester plan”: + 2 sections, + 1 link, − 1 line", counting the lines the new text adds and removes. An update of an extension's record names the record and each field that changes, with its new value: "Change interaction “Priya Raman, 22 Dec: date to 21 Dec”". What a list loses comes first, such as "Moved to Leeds removed from life events". When the line would pass 80 characters, some fields show without their new values (contract case `people-pages/update-summary`). An update of an end-to-end encrypted record says neither the record nor the change. The state shows as "Added" (or the past tense of the accept button), "Dismissed", "Failed", "Undone" or "Replaced" once decided; history shows the same words.

The assistant can edit a note four ways: replace the whole body (`notes_update`, refused for a note too long to read whole), add text at the end (`notes_append`), add list items to one section (`notes_upsert`) or replace one section (`notes_replace_section`). All four show as note edits. `notes_upsert` leaves out an item for a day the section already has, however that day is written, and an item with nearly the same words; it finds the section by what its heading means, so "December so far" and "December 2026" are one section. Text that `notes_append` adds under a heading the note already has goes into that section the same way. Lines already in the note are never changed. A note edit can be accepted in parts: the diff lets the user keep one change and dismiss another.

When the assistant proposes again a change to the same record, or a new page, task or event with the same title (up to case and outer spaces), while the earlier one in the conversation, or from an earlier run of the same workflow, still waits, the earlier one becomes "Replaced" and only the new one can be accepted. For a new page, task, event or project this holds within one run too, so one set never lists the same new record twice. No run, asked in the app or started by a workflow, makes a task whose title matches, up to case and outer spaces, a task that is already open under the same parent, so a workflow started again by the same record or by a task it made does not make that task twice; the assistant is told the open task's id. Accepting a waiting new task is refused with "Task … with this title is already open." when such a task was made since it was proposed. Agents that make tasks from note lines or calendar events skip the same tasks. A workflow's own fixed step is not checked: its title is the member's choice. The workflow's own saved changes never start it: change starts skip changes the AI made.

Within one run, a second call that makes the same thing with the same arguments makes no second change, and neither does one that makes a record with the title or name of one the run already saved; the assistant is told the first one already makes it. When a run that may read or make tasks reads a note (`notes_get`), the note's open linked tasks are listed after it, up to 50, so it can leave them out. Contract case `ai/tasks-proposed-once`.

A run or an MCP client that adds a record an extension already has makes no change. It is told the record's name and id and which tool changes it, so a new price becomes an update of the subscription. This covers every tool with which an extension adds records. Two records are the same when one of these holds:

- They have the same name or title. Case, spaces, accents and punctuation don't count.
- The name of one is the nickname or course code of the other.
- They have the same DOI, ISBN or source address.
- Neither has a title, and they are for the same week or month, or the new one says nothing that the saved one doesn't.

Records of different people, courses, trackers or clients are never the same, and neither are two with different dates. The caller is also told of a record with a similar name: one that has every word of the other, such as "Nan's dumplings" and "Nan's pork and cabbage dumplings". Singular and plural words count as the same. "Physics" and "Physics 2" are not similar. When the record really is another one, the caller adds it with `separate` set to true. `separate` is not saved with the record.

A record that already waits for the member is replaced when an earlier run of the same conversation or workflow proposed it. When another conversation or workflow did, the waiting one stays and the run is told so. When the member corrects a record that still waits, such as its day or its words, the assistant names the waiting change in `replaces_change`, and the corrected one takes its place (contract case `people-pages/corrected-once`). Every extension tool that adds a record takes `replaces_change`, for a change that the same conversation or workflow proposed with the same tool. Accepting a waiting record is refused with "People already has this one: “…”." when the same one was added in the meantime. Contract cases `existing/told-instead`, `existing/accepted-once` and `mcp/extension-tools`.

An update of an extension's record sends each list whole, so an item that the model leaves out would be lost. In a run that saves at once, such as a capture or a workflow set to "Auto", an update that takes an item out of a list waits for the member, with the reason "This change waits for you because it removes something from a list." If the run then sends an update of the same record that sets the same fields, the earlier one becomes "Replaced". An update that changes nothing is neither saved nor proposed, and the assistant is told that the record already says it. For encrypted records the server can check neither. Contract case `people-pages/drop-waits`.

The same talk is logged in People once. Two interactions are the same talk when they have the same kind and date and share a person, unless both have a `time` and the times differ. `people_log_interaction` takes no `separate`: two talks of one kind on one day each need a `time`. `people_delete_interaction` always waits for the member in a run. The change names who and what it is about: "Maya Chen, 18 Dec: Dinner at the harbour". Contract cases `people-pages/logged-once`, `people-pages/waits-once` and `people-pages/accepted-once`.

When the member says that something in a past note or journal entry is different, the assistant is told to tell two cases apart. If the entry was wrong as written, it corrects the entry. An entry on the wrong day or in the wrong place is first written where it belongs, unless it is already there, and then taken out of the wrong place, with no line about the move. If the entry was true and things have changed since, the entry stays and the new fact goes, with its date, on the record it is about, or in the note titled "Memory" when it is about the member. It never does both. When nothing is wrong as written and the record already says it, the assistant changes nothing for it and says so. It is also told never to invent a reason for a change, and to write of a waiting change only as something the member can still accept. In a set's list, a change to a daily note shows its whole summary ("Edit “18 Dec”: − 1 line", "Add entries to “18 Dec”: “Journal”"), since the note's name is only a date. Its date follows the workspace's date format, also in the notification that a workflow has changes to review.

The server can't read the records of an encrypted collection, so it compares none of them and doesn't offer `separate`. There the assistant finds an existing record only by looking for it, in a run on a device that has the key. A workflow's fixed step and Undo are not checked either.

**In an extension's page.** A person's Timeline in People shows a waiting change to their log as a tinted row in its place: a new entry by its date under its year ("Coming up" for a day still to come, "Undated" without one), and a change or deletion on the entry it is about. The row has the kind, the day, who else was there, the whole text and the linked records. Its buttons are "Log meal" (or the word for its kind; "Add meal" for a day still to come), "Save change" or "Delete", then "Dismiss". A correction shows each value it replaces struck through, beside the new one in the heading and above it for the text and the linked records; what stays the same shows once. A deletion is struck through. A new entry has its exact date, and so has a correction of the date; every other row says it as the page's entries do ("2 weeks ago"), with the full date on hover. With two or more waiting, a line above the list reads "2 suggested changes" with "Accept all" and "Dismiss all"; a single one says "Suggested" in its heading. An accepted row becomes a plain entry with "Undo" for as long as the change can be undone. An entry changed several times has one such row, whose Undo takes back the newest change and then offers the one before it. Accepting several at once also shows one notice whose Undo takes them all back. If some fail, that notice reads "3 saved, 2 not saved" and its Undo takes back the saved ones, each row still waiting says "Not saved:" and why, and a line above the view says how many failed, with "Try again". Dismissing one or all shows a notice with Undo, which puts them back. There is no Undo after Dismiss where the server doesn't keep a dismissed change: in a workspace with an encrypted collection, or when a device's run read encrypted records. On Overview the same rows show by date among the three latest entries, and an accepted entry joins them at once. Gifts and Money have no log, so there the Timeline tab gets a dot. An entry with several people shows on each one's page and is decided once. On a phone the buttons are under the text and 44 px high. On e-ink the row has an ink outline and no tint. After a decision on one row, focus goes to the row's own button, else to the next row. After "Accept all" or "Dismiss all" the page doesn't scroll, and focus goes to "Accept all" if two or more still wait, else to the first row. A screen reader hears "Suggested: Meal, 18 Dec". The app draws the row, so the extension's code can't read, accept or dismiss it. Any other extension can offer the same place with [`ui.suggestions`](../../extensions/components.md#uisuggestions). A change the page has no place for, or whose row is hidden, is listed above the view.

Two or more changes of one run are a change set: they share a card headed by what they do ("Add 2 tasks", or "3 changes" when they differ) with "Add all" (or the shared verb, or "Accept all" when the verbs differ) and "Dismiss all". Each waiting change has a tick. Unticking one also unticks every change that uses what it makes, and ticking one ticks what it uses; the button then reads "Accept 2" and accepts only the ticked ones. A set of more than 10 changes is headed by what they are by kind, largest first ("Add 24 tasks · change 6 notes"), and its list opens in a sheet with "Review", where the ticks and buttons are the same; each change's details start closed there too. Once every change is accepted the heading reads in the past tense ("2 tasks added", "Added 24 tasks · changed 6 notes") and "Undo all" takes back the whole set. The set shows "Undo all" only while two or more of its changes are applied and can be undone; a set of one change has no button of its own, since its row carries the Undo (inside a sheet or dialog that lists the rows without their own Undo, a single applied change gets "Undo"). The same card, as one set for each run, is on Today's "Needs you" tab ([needs you](../today/needs-you.md)), where every waiting set of the member is listed with its source (the workflow, the MCP client or "AI") and a "Why?" line.

One change of a run can use what an earlier change of the same run makes, before it is accepted: a new task in a new note's project, or a task whose `page_id` is the note the run proposed a moment before. The assistant writes `new:<change id>` in place of the id. Accepting a set accepts its changes in the order the run made them, in one transaction, and swaps each `new:<change id>` for the id of what that change made. Every "Add all" and "Accept all" accepts this way, on the card, beside the rows and in the status line, and so does "Try again". A group that holds a call to a remote server is decided one change at a time instead. Accepting a change on its own before what it uses is refused with "Accept “Plan” first: this change uses what it makes.". Dismissing a change also dismisses the changes waiting on it, and a change that uses a dismissed or failed one is refused with "This change uses “Plan”, which was rejected.". Undo of a set runs newest first; undoing one change that a later accepted change still uses is refused with "Undo “Call landlord” first: it uses what this change made.". For a change on a daily note, these refusals quote the change's whole summary, with the day in the workspace's date format: "Undo “Add to 18 Dec” first". An extension's record named by a day reads as on its card: "Undo “Interaction on 18 Dec” first". The year shows when it isn't the current one, and always in a numeric format. On a device that encrypts a change itself (a note or an encrypted extension record), what it uses is accepted first and its id is sealed into the change. When the screen already shows every waiting change of a group in place, the group is one link instead, "2 tasks below ↓" or "2 tasks above ↑" by where the rows are, which scrolls to the first row; its buttons are then the ones beside the rows. Changes in a remote server get their own card. The changes of a conversation that is not shown in the answer card or the "Open in AI" panel wait on their screens and in Today's [Needs you](../today/needs-you.md); the status line has no bar for them.

### Ending at once

Leaving an action undecided changes nothing. A proposal never applies itself.

### Becoming extended

Accepting calls the server, which runs the same tool the assistant asked for. The line waits until it answers. A group accepted at once goes in batches of at most 100; the card shows "Accepting 3 of 8" while it runs.

### While extended

- "Add all" (or the shared verb, or "Accept all") accepts every undecided action in the group, including edits still saving. A remote server's actions form their own group; accepting them is a decision per group, not per tool.
- Dismissing one action does not affect the others.
- A proposed event, or a move of one, can end while it waits. Its row then says "This time has passed.", and "Dismiss" becomes the outlined button and the accept button the quiet one. Both keep their places, so neither moves under a finger at the moment the event ends, and both still work. The same words show in the calendar's popover, which then opens with the focus on "Dismiss", in the calendar's bar once every event it adds has passed, and on Today's timeline. A block on the calendar and an accept button that is only an icon have them in their names. A set's own buttons change once every waiting change in it has passed. When a set opens with only some passed, those start unticked, with the changes that use them, and so does a passed one that joins the open set; a row already there is never unticked by itself. The last change left in a set has no tick, so its buttons are for it. The calendar's bar leaves passed events out too: its button then says how many it adds ("Add 1"), and the passed ones keep waiting. An event that was already over when it was proposed, such as one the user asks to have logged, and a new event that repeats keep the usual look. A move keeps the times it doesn't name, so a move of an event that this device doesn't have never counts as passed. A time without an offset is read in the event's zone, else the workspace's, as the server reads it.
- A failure on one does not stop the rest. The card then reads "5 added, 1 failed: <reason>" with "Try again", which retries only the failed ones.
- Where notes are end-to-end encrypted, the assistant cannot read them. It is offered only `notes_create`, `notes_append` and `notes_upsert`, which are summarised as "Add a note", "Add to a note" and "Add entries to a note". Accepting one encrypts the whole note on this device and sends the ciphertext with the accept; if another device saved the note first, the app reads it again and tries once more. A note with unsaved or unsent edits here is refused with "Not added: this note has edits that haven't synced yet.". Editing, replacing a section of, and publishing a note are not offered, and neither are changing or deleting an event in an encrypted calendar. A new event in an encrypted calendar is proposed in plain and sealed by the app on this device when accepted. An encrypted note change that nobody decides within 30 days is dismissed and its text deleted. Undo of such a note change works for 24 hours. Changes a workflow run saves at once there are applied by a device without asking ([workflows](../workflows.md)), with one exception: a change to a published note by a workflow that holds a key copy waits for the member, on "Auto" too, and shows as an ordinary proposal ([key copies](../workflows.md#key-copies)).
- A tool the user marked "allow without asking" on a remote server runs at once and is not proposed ([models and servers](models-and-servers.md)), unless the run has read outside text or encrypted notes ([outside text](#outside-text-and-sending-out)).
- When the AI calls a listed read of Slack or Gmail, connected in Settings › Integrations, the call is never proposed, because the answer of an accepted read reaches neither the AI nor the member. While its switch is off, the call is refused with "Not done: "Search mail" is off for Gmail. Tell the person that they can turn it on under "Allowed without asking" in Settings › Integrations › Gmail.", with the names of the switch and the service.

## Messages to other people

A call that sends a message to another person through a listed service (Slack's `slack_send_message`), or saves the draft of one (`gmail_create_draft`), always waits, whatever the server's allowed tools, a workflow's "Auto" or "After reading outside text, sending out" say. It is accepted only from its card in [Needs you](../today/needs-you.md), which shows the conversation and the whole text; elsewhere its row has "Open in Needs you" and "Dismiss", and `/apply` and the batch's "accept" are refused with "Send this message from its card in Needs you." (for a draft, "Save this draft from its card in Needs you."). It is never part of a set, so no "Accept all" sends it.

- **Edit.** `PATCH /ai/actions/:id` takes a new text. A change to any other argument is refused with "Only the text of a message can be edited.".
- **Send.** `GET /ai/actions/:id/thread` reads the conversation from the service and answers `seen`, a digest of its message times. `POST /ai/actions/:id/send` takes the text and the `seen` the card showed. It refuses a text that isn't the stored one. It reads the conversation again, and when a message came since, it refuses with `code: "newer"` and the new conversation. Then it marks the change as being sent, in one update that only one request can win, and calls the service. Only the recipient, the thread and the text are sent; any other argument the run set is left out.
- **No answer.** When the service does not answer the send, the change stays marked and later sends are refused, until one names that attempt in `again`, which only "Send again" does. The server never repeats a send by itself.
- **How long it is kept.** The text of a message is deleted from the server 30 days after it was sent, dismissed or left unconfirmed. One that still waits keeps its text. The transcript of a run that called a listed service's tool is emptied 30 days after the run, unless a change of its conversation still waits; the member's prompts and the AI's replies stay. Results of Slack's search are replaced with "Search results aren't kept." as soon as the run ends, and so are the notes on a Gmail search.
- **Gmail's tools.** The server offers three tools of its own names, `gmail_search_threads`, `gmail_get_thread` and `gmail_create_draft`, and calls Google's `search_threads`, `get_thread` and `create_draft` for them. A call of any other tool, or with an argument outside the listed ones, is refused before anything leaves the server, so `send_message`, `reply` and `forward` can't be reached from the chat, a workflow or a fixed step. An MCP server added by hand on Gmail's address is refused with "Connect Gmail from Integrations".

## Outside text and sending out

Text from outside the workspace never reaches the assistant's run as it was written. It passes three steps, which the server's loop, the background runner and a device that drives a workflow run share (`aquamarine-core` `untrusted` and `labels`):

1. Cleaning. Hidden parts of a web page are removed before its text is read: HTML comments, `<meta>` tags, and elements hidden with `hidden`, `aria-hidden="true"`, `display: none`, `visibility: hidden`, zero opacity, size or font size, or placed off screen. From any outside text, invisible and zero-width characters, direction controls, tag characters and control characters are removed. A Slack message made into a task and a clip from the browser extension are cleaned this way too.
2. Reading into notes. A web page (`web_fetch`) or web search result goes to a separate request to the same model, with no tools, which writes notes: a title, up to 20 facts and up to 10 links. The run with tools gets only those notes, headed "Notes on outside text from <source>, written by a reader that had no tools.". The page text is not kept in the run's transcript. If the reader fails, the run is told the text could not be read. An answer from another service's tool is cleaned and quoted as outside text, but not read into notes, since later calls use its ids. Gmail is the exception: the names, subjects and text of messages go through the reader, and the run gets the thread ids, sender addresses, dates and labels beside the notes, each accepted only in its exact form. A thread goes to the reader without the quoted earlier messages, newest first, up to 6,000 characters a message and 18,000 in all; the run is told what was left out.
3. Labels. A run that has read outside text, or encrypted notes, carries that for the rest of its conversation. Each tool sends to one place: nowhere (a read), the workspace, out of the workspace (another service's tool, `web_fetch`, `web_search`), or the public (`notes_publish`, `notes_unpublish`). One table decides each call. Fetching a page or searching the web after reading outside text is allowed; after reading encrypted notes it follows the rule below.

The run also records where its outside text came from (`untrusted_from` in the run's context: the ids of the connected services, or `other`). While all of it came from one service connected in Settings › Integrations, more reads of that same service go on without asking under "Ask". This covers only the reads that Aquamarine lists for the service and the member allowed; today Slack and Gmail have listed reads. Any other listed read, such as one of a second service or one after a web page or a clip, is refused with "Not done: a read can't wait for the person's answer, and this run read outside text (Settings › Behaviour: After reading outside text, sending out: Ask).". A tool that isn't a listed read waits. "Block" blocks them all.

Two settings under "Sending out" in Settings › Behaviour decide a call that sends something out:

| Setting | Default | Ask | Block |
|---|---|---|---|
| After reading outside text, sending out | Ask | Another service's tool or publishing waits as a proposal that names the setting. More listed reads of the one service the text came from run; other listed reads are refused. | The call is refused and the run is told which setting refused it. |
| After reading encrypted notes, sending out | Block | Another service's tool or publishing waits as a proposal; a web search, a fetch or a listed read is refused. | Refused. |

"Allow" lets the call go as before. When both apply, the stricter wins. A waiting change shows why under its line, such as "Waits for you because this run read outside text (Settings › Behaviour: After reading outside text, sending out: Ask).". A workflow can carry its own values (`send_rules` on `POST /workflows` or `PATCH /workflows/:id`: `{"after_outside": "allow"}`), and its waiting changes then name "this workflow's settings". A workflow an outside client proposes cannot set them. A limited run (an extension's workflow, or a scoped client) never sends out, and a run with a key copy sends out only web searches, as before.

### Finishing

On success the line shows "Added" or the past tense of its verb, and the app fetches what changed. On refusal it shows "Failed" with the reason.

If a note was changed after the assistant proposed an edit to its body (`notes_update` with a body or `notes_replace_section`), accepting is refused with "The note changed since this edit was proposed. Check the changes again." The proposal stays waiting, the app fetches the note again, and the diff shows against what the note says now. A proposal that only adds text is never refused for this.

"Undo" appears on an applied action that can be undone, in the answer's card ("Undo all" for a group of two or more), in [AI history](ai-history.md), and on the receipt of the change in [Activity](../shell/activity.md). It restores the record to what was stored before. Actions from a remote server cannot be undone, because the server's change is outside Aquamarine. Undo stays available for 24 hours after the change was applied. After a reload the app asks the server for the changes applied in that time (`GET /ai/actions?status=undoable`), so Undo survives a restart.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Accept | Applies one. | No effect. |
| Add all, or the shared verb | Applies the group's undecided ones, in order, in one transaction. | A failure on one does not stop the rest; a change that uses a failed one is refused. |
| Accept 2 (some unticked) | Applies only the ticked ones. | Same. |
| Remote action | Accept only, no undo. | No effect. |
| Encrypted workspace | Only new notes and appends to notes are offered, sealed on accept; events are sealed on accept. | No effect. |
| MCP client | Its writes are recorded as applied actions the user can undo in the app. | No effect. |
| Narrow window, web | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the panel; actions stay undecided and keep showing on their screens. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | Actions stay in the conversation and on the screens they change. | The accept completes on the server. |
| Switch workspace | The conversations are cleared; proposals still waiting load again for the other workspace. | A decision in flight completes on the server. |
| Window hidden or closed | Undecided actions remain proposed. | The accept completes on the server. |
| Server unreachable | Accept fails; the line stays proposed. | An error shows. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Events cannot be sealed; accept fails. | Same. |
| Changed elsewhere | A note edit is refused as above; other changes act on current records. | Same. |
| Deleted elsewhere | Accept fails. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Another member cannot see, accept or undo the user's actions.

**Encryption.** See Modifiers.

**Offline and sync.** Accept and undo go straight to the server and are not queued. The changes arrive through the change feed.

**Other devices and members.** Changes are ordinary writes.

**History and undo.** See Finishing.

**Containers.** Per workspace.

**Archived and locked state.** Locked records cannot be changed by the assistant. The assistant can archive and restore notes (`notes_archive`, `notes_restore`); MCP clients can archive notes too.

**Workspace folder.** The changes reach files after the next sync.

**Publishing.** Publishing a note is a proposed action and can fail with the list of broken links.

**Extensions.** Extension tools can propose writes.

**AI and MCP.** This document. Unattended writes wait under [edit etiquette](#edit-etiquette), and what they change is shown by [change marks](change-marks.md).

**Notifications and webhooks.** Webhooks fire when an accept is applied. A change that waits is counted in "Needs you" and beside "Today" in the sidebar ([needs you](../today/needs-you.md)).

**Preferences.** "After reading outside text, sending out" and "After reading encrypted notes, sending out" are each member's own (`ai_after_outside_send`, `ai_after_sealed_send`).

## Edit etiquette

Writes that save at once from unattended runs follow edit etiquette on the server: workflow fixed steps (each tool step of a workflow of steps on its own, so an early step can save while a later one waits), and agent or AI tool calls in unattended runs that would save at once. A write that would change a record the member is using waits and is saved later. Held tools: note edits in place (`notes_update`, `notes_append` by id, `notes_upsert` by id, `notes_replace_section`, `notes_add_card`, `notes_edit_canvas`, `notes_move`), task edits (`tasks_update`, complete, reopen, pause, resume, unschedule) and `events_update`. New records and writes with no record id are not held.

A write waits when:

- the record is open in the app. The app reports the open note every 45 seconds while the member has used the app in the last 5 minutes. A report lasts 90 seconds and ends when the member leaves the note or hides the window;
- a member edited the record in the last 5 minutes;
- another run that is still running holds the record's lock. A run takes the lock when it writes the record and keeps it for at most 60 seconds; the lock ends as soon as the run has finished, failed or been stopped, so a second workflow writing the same note right after the first saves at once.

The reason shows as the step's result: "It is saved once nobody has the record open.", "It is saved once the record has gone 5 minutes without an edit.", or "It is saved once another run has finished with the record." A workflow step's result reads "Waiting: <summary>. <reason>". A waiting write is not listed under Needs you and gets no mark.

A job tries the waiting writes every minute. When the record is free, it takes the record's lock for the write's run and saves the write. The saved write then gets a [change mark](change-marks.md) like any other change. If the record changed while the write waited (any change not made by an agent), or the write has waited over 24 hours, it is not saved. It becomes a proposal instead: a suggestion with a hollow diamond mark that also shows under Needs you.

The app counts a note as open and reported while the member uses it, so a write never lands above the viewport. Not covered: changes the app applies itself to encrypted notes (they happen on the device), and `notes_append` by date. Tests: contract cases `marks/an-open-note-holds-an-agents-write`, `marks/a-note-changed-while-held-gets-a-proposal` and `marks/a-locked-note-waits-for-the-other-run`, and the unit tests in `crates/aquamarine-server/src/routes/ai/etiquette.rs`.

## Edge cases

- Undo of a deletion restores the record. Not confirmed for every tool.
- A proposed change to a record that no longer exists fails when accepted.
- A change applied from History after the 24 hours still shows there with its state; whether Undo is offered after the 24 hours in History is not confirmed.

## Open questions and verification

- Not confirmed: whether Undo is refused when the record changed since it was applied, and the switch-workspace behaviour of a decision in flight.
- Replacement matches a waiting change by record id for an update and by title for a new page, task or event, even when the fields differ; the assistant is told what it replaced and to include it.
- Kept tests: `clients/app/test/ai_in_place.test.tsx` "shows a proposed task in the inbox after the bar is hidden, adds it on Add task and takes it back on Undo"; "marks a proposed rename on the task's row, and Dismiss leaves the task as it was"; "names a proposed change's fields and values in the app's words"; "shows a proposed note edit as a diff without saving it, then replaces the body on Accept all"; "draws a proposed event dashed on the calendar and adds it on accept"; "says a proposed event's time has passed on its row in the answer, and leaves its buttons in their places"; "says in the popover of a proposed event that its time has passed, and opens it with the focus on Dismiss"; "leaves an event whose time has passed out of the calendar bar's Add, which says how many it adds"; "draws a proposed move dashed at the new time and strikes the event where it is now"; "accepts all of a list's proposed tasks, says which one failed and why, and retries it"; "keeps one change of a note edit and dismisses the other"; "shows proposals still waiting from before the app started"; "accepts only a set's ticked changes, and unticking a change unticks the ones that use it"; "heads a set of more than 10 changes by kind and lists them in a sheet". `clients/app/test/change_set.test.tsx` "accepts part of a set and then the rest"; "starts a change that joins an open card unticked when its time has passed, and keeps the person's ticks". `clients/app/test/zone.test.ts` "instant". `clients/app/test/extensions/people.test.ts` "puts a suggested entry in its place on the timeline, logs it from there and takes it back on Undo"; "counts an entry logged from its row as the last talk on Overview"; "offers to add what is still to come, and puts a dismissed suggestion back on Undo"; "shows a correction and a deletion on the entries they change, decides both at once and takes both back"; "says in the notice and on each row what Accept all could not save, and keeps focus on the line above"; "marks the Timeline tab from a tab without the log, and goes to the entry there"; "lists every change in the answer card when the page shows only some of them, and accepts them all from there". Contract cases `ai/change-set-note-and-task`, `ai/device-opening-matches-server`, `ai/workflows-send-after-outside-text`, `ai/workflows-read-service-again` and `ai/workflows-web-fetch`; `aquamarine-core` tests `labels`, `untrusted` and `agent::outside_text_reaches_only_a_reader_without_tools`. `clients/app/test/ai.test.tsx` "lets the user allow one server tool to run without asking, keeping the others asking". Contract cases `ai/actions`, `ai/action-batch`, `ai/action-edit`, `ai/action-refusals`, `ai/proposed-actions-listed`, `ai/extension-record-undo` and `ai/project-undo` in `crates/aquamarine-contract/tests/cases/ai.rs`. Messages to other people: the cases in `crates/aquamarine-contract/tests/cases/slack.rs`, and `clients/app/test/reply_card.test.tsx`. No kept test covers the 409 for a changed note from the client, `notes_append`, `notes_replace_section` or the `status=undoable` list.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
