# Quick capture

## Summary

Capture is a place to write about the day. It is Today's tray, docked at the bottom of the current page, above the AI bar and the status bar. Its write box is the [composer](composer.md), whose chips read each line as a task, an event, a journal entry or a question for the AI; this document describes the journal entry, which is picked for prose and for anything the composer is not sure about. A journal entry goes into today's daily note, word for word, under a "Journal" heading with the time it was sent. With the AI on, the AI also reads each message and saves events, tasks and people from it, each with Undo. Ctrl+N (Cmd+N on macOS) in the desktop app, Alt+N in the web app, the "Capture" button in the sidebar header (tooltip "Capture (Ctrl+N)", or "Capture (Alt+N)" in the web app) and the palette row "Capture" (also found by "journal", "log my day" and "quick add") open it; the same key, the sidebar button and the tray's "Close" button close it again. On a narrow window the "Capture" button (a plus) in the middle of the bottom bar opens it.

The tray is not a dialog and has no dimmed area. The page above it stays usable. It is the same tray the Today timeline shows ([today](../today/today-dashboard.md)): the heading "Today's note" with "Open" and "Close" (an X) buttons, the day's journal entries, the AI consent prompt and the write box "Write anything: tasks, plans, how the day went". The log scrolls, and the docked tray takes at most 45% of the window's height, or about half on a phone held sideways. Each entry shows its time, its words on one line until opened, and its status and actions. In a tray narrower than 520 px the words keep the whole line, the status and actions go on a smaller line under them, and an entry from an earlier day has its date and time on a line of their own above it. On Today's own tray, while anything waits and the "Needs you" tab is not open, a quiet link "<n> need(s) you" opens that tab. On a page that already shows the tray (the Today timeline), the key focuses its write box instead of docking a second tray.

When the note has lines outside the journal, a link such as "3 more lines in the note" between the entries and the write box opens it. A narrow window has only "Open".

On a narrow window the docked tray is a raised sheet with rounded top corners. The page above it gets shorter and still scrolls to its end. If the page shows another day's note, that day's tray is hidden until the sheet closes. "Open" closes the sheet and shows the note. When there is no room for a whole entry, typed text takes the entries' place. When typed text still does not fit, the preview of what it adds is left out. The bottom bar stays under the sheet, with its "Capture" button marked as active, and hides only while the on-screen keyboard is up. Pressing the button again closes the sheet and keeps unsent text. After closing, focus goes back to what had it, such as the "Capture" button.

There is no separate dialog for adding one task. Tasks come from lines written here, from the AI, or from the "New task" row in the palette.

## The simple case

The user presses Ctrl+N and types "Lunch with Sam at 13:00, then call the dentist" and presses Enter. The entry shows in the tray's log, and in the daily note as "**12:41** Lunch with Sam at 13:00, then call the dentist". The AI saves an event and a task, which show under the entry, each with Undo. It writes no reply.

With the AI off, the same message is only written to the note. A line like "- [ ] call mum" in the message also becomes a task, shown as "Task added".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Ctrl+N, Alt+N, button or palette row
    Open --> Closed: Escape in the tray, the key again, the sidebar button or Close
    Open --> Written: Enter or the send button (commit)
    Written --> Open: entry in the note, AI run finished or failed
    Open --> Open: Enter with blank text (nothing)
```

### Starting

The tray opens with the cursor in its write box. Nothing is saved. The key works from inside a text field, but not while a dialog is open or when the focused control has already handled the key. When the tray is docked, the same key closes it.

When today's tray is shown, whether docked or in the Today timeline, it looks for tasks in the journal that were never turned into tasks (the end-of-day sweep). When it finds some, they are listed on Today's "Needs you" tab under "Tasks from your journal", each with "Add" and a dismiss button, and are counted there ([needs you](../today/needs-you.md)); the tray itself no longer lists them, and the docked tray has no link to the tab. The same tab holds entries held unfiled while filing is set to Suggest, under "Entries to file". This needs the AI on and the server reachable.

### Ending at once

Enter with text that is empty after trimming does nothing. Escape from inside the tray, the key, the sidebar button and "Close" close the tray. Closing keeps the entries shown; with no entries the tray shows only its write box, "Add to today's note". Entries sent this session are cleared on a workspace switch or sign-out.

### Becoming extended

The first message starts the work. It is added to today's daily note on this device before anything is sent to the server, so it works offline and in an encrypted workspace. In an encrypted workspace, before the app finds or makes the day's note, it opens notes restored sealed from the device copy and loads again notes whose titles are unread. While any note may still be that day's note (it is locked, or its title is still unread), the message is not written: it is kept with "Unlock your notes to try again." when a note is locked, or "The note for <date> isn't on this device yet." This holds for today's note as well as for other days, so no second daily note is made. If today's note does not exist it is made, in the "Daily notes" folder, from the "Daily note" template.

### While extended

- Messages are handled one at a time, in order. While the AI works, the message shows "…" in place of the reply. Other messages can be typed and queue behind it.
- Shift+Enter adds a new line; Enter sends, except while an input method is composing.
- A conversation continues across messages on the same day, for up to 25 messages; the 26th starts a new conversation.
- "Open" in the tray's header opens the daily note.

### Finishing

- **During a meeting.** A message sent while a timed event of today is under way, not a task's block, goes to the note that event links, in place of the daily note, and the tray then says "In <note title>". It needs exactly one such event under way, linking exactly one note that this device has, unarchived and unlocked; otherwise the message goes to the daily note. The meeting is read when the message is sent, so "Try again" later writes to the same note. Files sent with it are placed in that note too.
- **Note entry.** The message is written at the end of the note's "Journal" section (the section is added at the end of the note when missing). Under it the tray shows "In today's note" with "Undo", which takes exactly that text back out. If the entry was edited in the note since, Undo shows the note "That entry was edited in the daily note, so it was left there." and changes nothing.
- **Links in the entry.** When the AI finds the note, person or event that an entry mentions, the entry's own words become the link: "worked on aquamarine a bit more" becomes "worked on [[Aquamarine (Arrayah residency)|aquamarine]] a bit more". No other character of the entry changes, and nothing is added under it. The link goes on the first place where the words stand as whole words, outside code, addresses, #tags and links that are already there. A link to a note follows the workspace's link style; a link to a person or event is the same record link that the editor writes, which a note shows with the record's current name. The tray keeps showing the words as typed and adds "Linked to <names>" with "Undo", which restores the entry as typed. If the entry was edited in the note since, Undo shows "Couldn't remove the links because the entry was edited." with "Open note" and changes nothing. Words stay unlinked when the entry was edited before the AI finished, when a link by the note's title would open another note of the same title, when the note is locked or archived, when the record's extension is not running on this device, and when "Links" is off in Settings › AI.
- **AI reply.** What the AI saved or filed shows below the message, and most messages get no reply text. The AI replies in one short sentence only to answer a question the changes don't answer, or to explain a change. It gives no advice, comfort or opinions and offers no next steps. It asks a question, with choices, only when the message is too vague to act on or file, and only to find out more of what was meant; a missing detail is never a reason to ask. When an extension the user turned on says in its manifest's `capture` that it takes an entry, the AI stores the entry with the tool it names. Settings › Extensions shows that text under "From capture". Personal takes entries on how the user feels, how they see themselves, their health or mood, and adds each as a list item under the month's heading on the Personal theme page it fits, or on a new one such as "Health". People takes hangouts, gift ideas, money owed and new facts about someone. Recipes takes recipes and links to them. Subscriptions takes subscriptions started, changed or cancelled. Word count takes nothing. An entry no extension takes stays in the daily note, apart from the tasks, events and people the AI saves from it. An entry about how the user feels or sees themselves never gets a reply. For example, with Personal on, "i don't think i'm very easy to get to know, and quite hard to like" gets no reply: the AI adds it to the Health page, and the change shows under the entry with Undo. A reply such as "Going by tonight, Shurui seemed to enjoy your company" is wrong. A message that was only one task leaves the journal, so the note keeps the task and not the sentence. A message the AI reads as a request, not a diary entry, is taken out of the note and shows "Not in today's note" with "Keep it there", which writes it back at the time it was sent. Events that the server left for this device to save (an encrypted calendar) are saved here.
- **Asking for a workflow.** A message that asks for one of the user's workflows ("run my weekly review") starts it once the AI has read the message, as "Run now" does, with the workflow's own level and limits. The message then shows "Started: Weekly review" with "Open workflow", on a line of its own under the note's status. A message that only mentions the workflow ("finished my weekly review") is an entry and starts nothing. A message that is both an entry and a request stays in the note and starts the workflow. When two workflows fit, the AI asks which one, and those with the same name also say when they run ("Weekly review (daily at 18:00)"); when none fits, the message is treated as any other request. The workflow doesn't start by itself when the AI has read a web page, another service's data or an event from Google or a calendar feed in the conversation, or when the message was written on an earlier day in the workspace's time zone. The message then shows "Not started: Weekly review" with "Run". A start that is refused shows the same line with the reason, such as "This workflow is already running." Each message starts its workflow at most once, also when two windows read it. When the app is closed or reloaded before the workflow has started, it starts nothing by itself: "Not started: Weekly review" with "Run" shows at the end of the tray once the app is open again and the AI has read the message, on the same day only. The AI's question can also be answered in [Needs you](../today/needs-you.md). The workflow's line then shows at the end of the tray, and when the workflow waits for "Run" or was refused, a notice says so, with the reason and "Run". On a device that hasn't allowed the AI to read encrypted notes, the answer is refused with "This is encrypted, so the AI didn't read your answer. Choose Allow in Today, then answer again."
- **An entry the server writes.** A client that holds only the entry can have the server write it and the AI read it, with no app open. The note, the AI's changes and the workflow then come out as they do from the app, with three differences. An entry that is only "- [ ] milk" stays in the note, where the app would take it out once its task is made. Words that the AI matched to a note, person or event stay unlinked until the app opens. The server takes a line out of the note only when the line asks for one workflow and nothing else, and the workflow has started or will start by itself. Every other request stays in the note, where the app would take it out: a question, a request for two workflows, and a workflow that waits for "Run" or was deleted. The app and the server never both write the same entry. When the server took a line out, the tray shows its words once the app takes in the entry, with "Not in today's note", "Keep it there", and "Started: Weekly review" or, while the workflow waits for the server or one of the user's devices to start it, "Waiting to start: Weekly review". Each sync updates that line: it becomes "Started: Weekly review", or offers "Run" when the workflow ran out of time to start by itself. The words stay in the tray, also after the app is closed and opened again, until the day ends or the user presses "Keep it there". A workflow that the user dismissed, or that a later entry asked for again, has no such line. A workflow that the entry asked for and that waits for the user is under "Workflows to run" in [Needs you](../today/needs-you.md), with "Run" and a dismiss button.
- **Dates in a message.** "Tomorrow", "today" and "in an hour" count from when the message was written, also when it is sent later. When the device's clock is ahead of the server's, they count from the server's time.
- **Links.** A message with `https://` links lets the AI open those pages, and only those. Each page it read shows as a card under the reply with the page's title and site; the card opens the page. Once it has read a page, its changes wait for the user to accept instead of being saved. A recipe page is imported into Recipes when the Recipes extension is on, as a change to accept.
- **No AI.** With the AI off or the server unreachable, lines written as "- [ ] task" or "[ ] task" become tasks ("Task added", or "N tasks added"). A message with no such line shows "Make it a task", which makes one task of the whole text and takes the entry out of the note.
- **Errors.** A failed AI run shows its error, or "The AI couldn't finish. Your words are in today's note." A failed note write shows "Not in today's note: <reason>" with "Try again" and "Discard". A write refused because this tab left the workspace keeps the message; any other refusal marks the message as failed and keeps it in the tray. The message is kept on this device (beside the unsent changes, sealed while notes are encrypted), so a reload shows it again; it is removed once "Try again" writes it, to the note of the day it was sent, or once "Discard" is pressed, which offers Undo. "Try again" is disabled while it runs, and a message discarded before its turn is not written. A message from an earlier day shows that date before its time and says "Not in the note for <date>"; the same check applies to today's note. That note is used only if this device has synced every note and can read their titles, and an archived one is not written to, so a second note for the day is never made. Tabs of one browser share the list: each keeps the others' messages, and one written or discarded in one tab is not kept again by another. Its row leaves the other tabs as soon as the list changes, and "Try again" there writes nothing for it. The list holds the newest 200 messages. A message of this tab's that falls off it, here or because another tab kept newer ones, also reads "Not kept on this device: 200 newer messages are kept already.", and closing or reloading warns first, until a later keep finds room for it. A list kept in plain text before notes were encrypted is sealed the next time it is read. A switch, sign-out or page close waits up to 3 seconds for a keep in progress. Where notes are encrypted and this device cannot seal, the message is kept in memory only: closing the web app asks before leaving, while the desktop app and a workspace switch lose it.
- **Encrypted notes.** When the workspace's notes are encrypted and this device has not agreed yet, the tray shows a notice: "This is encrypted, so the assistant didn't read it. To let it, what you write, your folder and note titles, the names of your workflows, and the names of records you ask about are sent without encryption to the server and to <AI name> (<host>). The server opens links you write, and the page text goes to <AI name> too." with "Allow" and "Not now". Until the user allows, messages are only written to the note, as with the AI off. "Not now" asks again in the next session. "Allow" is remembered for that host.
- **"Make it a task".** The raw text is queued as a "capture" write ([records and sync](../foundations/records-and-sync.md)) and a local unscheduled task appears with the whole text as its title. When the server accepts the capture, its tasks replace the local one: the first takes its place and further tasks are added. The server parses dates, clock times, repeats, places, durations, priority, tags and project, and splits the text this way: one non-blank line is one task; with several lines, only lines starting with a bullet ("-", "*", "•", "1." or "1)", "[ ]", "[x]") become tasks; if no line has a bullet, every non-blank line becomes a task. Text over 20,000 characters is refused.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Desktop app | Ctrl+N (Cmd+N on macOS). | No effect. |
| Desktop launcher | `aquamarine --capture` or the "Quick capture key" opens the launcher on Write, from any app ([command palette](command-palette.md#modifiers)). | Pressed again, it closes the launcher. Text not sent is kept. |
| Web app | Alt+N. Ctrl+N belongs to the browser. On a Mac, Option+N types a character, so it works only outside text fields. | No effect. |
| AI off or offline | Messages are written to the note only; "- [ ]" lines become tasks. | No effect. |
| Encrypted notes, host not allowed | The notice above; the AI does not read messages. | "Allow" lets later messages go to the AI. |
| Narrow window | The bottom bar's "Capture" button opens the tray as a sheet above the bar. | The same button closes it. |
| On the Today timeline | The key, or the bottom bar's button, focuses the tray's write box; no second tray docks. | No effect. |
| "Make it a task", offline | Works; sent later. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the tray when pressed inside it. | Closes it. A message already sent goes on being handled. Text typed and not sent is there when the tray opens again ([composer](composer.md)). |
| Android's Back, or the app's own Back and Forward | Closes the docked tray, wherever the cursor is, and stays on the page. | Closes a dialog, the sidebar or an open answer first, one with each press, then the tray. |
| Click outside | No effect: the page above stays usable. | Same. |
| Navigate away | The tray stays docked under the new page. When the new page shows today's tray itself (the Today timeline), the docked one closes. While Today shows in any tile, the key goes to its write box and no tray docks. | Same. The page's own write box has the unsent text, and takes the cursor when the docked one had it. |
| Switch workspace | The tray's entries sent this session are cleared. A message being written to the note (a send or "Try again") is waited for, up to 3 seconds; one still not written then writes nothing and is kept on this device for the workspace it was sent in, as a failed write. Nothing lands in the next workspace. Signing out waits the same way, and closing warns while a write is under way. | Messages not yet handled are dropped; entries already in the note stay. |
| Window hidden or closed | Gone. | The entry already written is saved with the note ([page editor](../notes/page-editor.md) save rules). Not confirmed: what happens to an AI run in progress. |
| Server unreachable | The entry is written on this device and synced later; the AI is skipped. | Same. |
| Signed out | Messages are cleared. Messages not written to the note stay kept on this device for the same person's next sign-in to this workspace, however long that takes, until the person no longer has access to the workspace. | Same. Waiting writes are kept ([sign out](../start/sign-out.md)). |
| Key unavailable | Encrypted notes with no key on this device: "Not in today's note: Notes are end-to-end encrypted and this device has no key for them." with "Try again" and "Discard"; the words stay in memory only. A note this device cannot open shows "Not in today's note: The daily note couldn't be opened." and the words are kept on this device. | Same. |
| Changed elsewhere | Today's note changed elsewhere: the entry is added to the note as this device has it, and the note's own conflict rules apply ([conflict copies](../notes/conflict-copies.md)). | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Needs write access to notes and tasks. A refused write shows an error note and the change reverts ([records and sync](../foundations/records-and-sync.md)).

**Encryption.** The entry is written on this device, so it is sealed with the note. Tasks are never end-to-end encrypted, so the text of a task capture is read by the server. In an encrypted workspace the AI reads messages only after "Allow". When such a run ends, the server clears its stored prompt; the transcript and reply stay. See the [privacy model](../../privacy-model.md).

**Offline and sync.** The entry is a note edit and the task from "Make it a task" is a "capture" write, both queued ([records and sync](../foundations/records-and-sync.md)). The AI needs the server.

**Other devices and members.** They see the note and the tasks after sync.

**History and undo.** "Undo" on an entry and on each saved change; AI changes are also listed in [AI history](../ai/ai-history.md).

**Containers.** Tasks made with "Make it a task" are unscheduled. Tasks made by the AI follow the AI's choice of project.

**Archived and locked state.** A locked note cannot take the entry. A message for today or for an earlier day reads "Unlock your notes to try again." while any note on this device is locked, since the locked one may be that day's note, and no second note is made. This device keeps a locked note as a placeholder without its ciphertext. When today's note is archived, the next entry goes to a new note for today, as the server makes one. Another day's tray whose only note is archived shows "This note is archived." in place of the write box.

**Workspace folder.** The daily note is a file like any other note.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** Each message is an AI run with `capture: true` and the daily note linked ([AI bar](../ai/ai-bar.md), [proposed actions](../ai/proposed-actions.md)).

**Notifications and webhooks.** Each task the server creates sends the "task.created" webhook.

**Preferences.** The end-of-day sweep reads "journal_sweep" and remembers its position in "journal_swept_on". "Default task length" applies where the server's parse of a task finds no duration.

## Edge cases

- Two messages sent in the same minute get different stamps: the second adds seconds.
- The stamp is the time on the workspace's clock, the zone that picks the daily note, not this device's. A device in another zone still writes the workspace's hour and minute.
- In the tray, a task or event row under a group head that already says "added" doesn't repeat "Added", and its title wraps to a second line before it is cut.
- A message that repeats an earlier one is removed by Undo from its own entry, the newest copy.
- A refused "Make it a task" removes the local task and an error note says why.

## Open questions and verification

- Not confirmed: whether the docked tray stays open when the device is signed out; it is cleared when the shell unmounts.
- Not confirmed: what the tray does when today's note is archived or deleted on another device while a message is being written.
- Kept tests: `clients/app/test/capture.test.ts` "sends nothing to the AI until the person allows the host it names"; "starts a new conversation after 25 messages"; "leaves a request out of today's note, and Keep puts it back at the time it was sent"; "keeps a message the AI didn't flag"; "writes an entry sent during a meeting into the meeting's note, and one sent after into today's note"; "turns the words into links and adds nothing else, and Undo restores them as typed"; "still takes %s out of the note when the AI linked it or sent text for it"; "changes nothing in an entry edited since". `clients/app/test/journal_links.test.ts` covers which words become a link and how it is written. `clients/app/test/journal.test.ts` "writes the time and the words as typed"; "stamps the time on the workspace clock in %s, not the device's"; "undo takes back exactly what was written and leaves the rest"; "undo removes the newest copy of a repeated message". `clients/app/test/store.test.js` "capture adds the task and updates preferences". `clients/app/test/sweep.test.tsx` covers the journal sweep in today's tray. `clients/app/test/today_tray_kept.test.tsx` "keeps the words through a reload, and Try again writes them to the note"; "keeps nothing in plain text while notes are encrypted and this device can't seal, and warns on close"; "keeps the words sealed while notes are encrypted, and opens them after a reload"; "writes an entry once for two quick presses of Try again, and not at all when discarded while it waits"; "writes an entry on Try again when it couldn't be kept on this device"; "writes nothing into the next workspace when Try again is still writing at a switch, and keeps the words for the first"; "writes nothing on Try again in a second tab for a message %s in the first, and drops its row there"; "drops a row in a second tab once the first tab wrote it, without Try again there"; "keeps nothing in the next workspace, and leaves the last one's list, when the workspace changes while a message is being kept"; "keeps the messages of two tabs side by side, and doesn't bring back one discarded in the other"; "can still keep messages after a read started in the last workspace fails"; "seals a list kept in plain text once notes are encrypted". `clients/app/test/store.test.js` "makes no note for another day while it may exist but isn't here, or is archived". `clients/app/test/sealing_guards.test.ts` "finds the day's encrypted note among notes restored sealed instead of making a second one". `clients/app/test/two_tabs.test.ts`. `clients/app/test/leave.test.tsx` "on %s, keeps the open draft, the held delete and the queued write for the workspace left, and puts none of them in the next". `clients/app/test/palette.test.tsx` "opens under the page on Alt+N with its write box focused, and closes on Escape" (today's tray on another page). `clients/app/test/app.test.tsx` "binds Alt+1 to 4, Alt+N and ? in the web app, where the browser keeps Ctrl+digit".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
