# Quick capture

## Summary

Capture is the journal chat: a panel titled "Capture" for writing about the day. Everything typed goes into today's daily note, word for word, under a "Journal" heading with the time it was sent. With the AI on, the AI also reads each message and saves events, tasks and people from it, each with Undo. Ctrl+N (Cmd+N on macOS) in the desktop app, Alt+N in the web app, the "Capture" button in the sidebar header (tooltip "Capture (Ctrl+N)", or "Capture (Alt+N)" in the web app) and the palette row "Capture" open it; the same key closes it again. On a narrow window a round "Capture" button in the corner opens it, and it fills the window; that button is hidden while the Today screen's tray is shown.

Quick add is the older dialog for adding one task. It has no key. It is the palette row "Quick add task" (also found by "quick add" and "new task"), and a few screens open it with text already in it. It is titled "Quick add"; its text area has the placeholder "Call the dentist tomorrow 15m #home", a preview line, the "Add to inbox" button and the hint "Enter to add, Shift+Enter for a new line". A task appears in the inbox at once on this device; the server parses the raw text when it is sent: dates, clock times, repeats, places, durations, priority, tags and project.

## The simple case

The user presses Ctrl+N and types "Lunch with Sam at 13:00, then call the dentist" and presses Enter. The message shows in the chat, and under "In today's note" it is in the daily note as "**12:41** Lunch with Sam at 13:00, then call the dentist". The AI replies with what it saved, for example an event and a task, each with Undo.

With the AI off, the same message is only written to the note. A line like "- [ ] call mum" in the message also becomes a task, shown as "Task added".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Ctrl+N, Alt+N, button or palette row
    Open --> Closed: Escape, Ctrl+N again, click on the dimmed area or close button
    Open --> Written: Enter or the send button (commit)
    Written --> Open: entry in the note, AI run finished or failed
    Open --> Open: Enter with blank text (nothing)
```

Quick add, as a dialog: opened from the palette, closed by Escape, a click outside or the close button (text discarded), or committed by Enter or "Add to inbox".

### Starting

The chat opens with the cursor in the "Write about your day" field. Nothing is saved. The key works from inside a text field, but not while a dialog is open or when the focused control has already handled the key. When the chat is the only open dialog, the same key closes it.

On opening, the chat looks for tasks in the journal that were never turned into tasks (the end-of-day sweep). When it finds some it lists them under "Not tasks yet, from today's journal" (or "yesterday's"), each with "Dismiss" and a button that adds it ("Added “<title>”" with Undo after). This needs the AI on and the server reachable.

### Ending at once

Enter with text that is empty after trimming does nothing. Escape, the close button ("Close (Esc)") and a click on the dimmed area close the chat. Closing keeps the messages shown; they are cleared on a workspace switch or sign-out.

### Becoming extended

The first message starts the work. It is added to today's daily note on this device before anything is sent to the server, so it works offline and in an encrypted workspace. If today's note does not exist it is made, in the "Daily notes" folder, from the "Daily note" template.

### While extended

- Messages are handled one at a time, in order. While the AI works, the message shows "…" in place of the reply. Other messages can be typed and queue behind it.
- Shift+Enter adds a new line; Enter sends, except while an input method is composing.
- A conversation continues across messages on the same day, for up to 25 messages; the 26th starts a new conversation.
- "Open today's note" in the chat's header opens the daily note.

### Finishing

- **Note entry.** The message is written at the end of the note's "Journal" section (the section is added at the end of the note when missing). Under it the chat shows "In today's note" with "Undo", which takes exactly that text back out. If the entry was edited in the note since, Undo shows the note "That entry was edited in the daily note, so it was left there." and changes nothing.
- **AI reply.** The AI's answer shows below the message. A short note by the AI is added under the entry in the daily note, marked "Added by AI". A message that was only one task leaves the journal, so the note keeps the task and not the sentence. A message the AI reads as a request, not a diary entry, is taken out of the note and shows "Not in today's note" with "Keep it there", which writes it back at the time it was sent. Events that the server left for this device to save (an encrypted calendar) are saved here.
- **No AI.** With the AI off or the server unreachable, lines written as "- [ ] task" or "[ ] task" become tasks ("Task added", or "N tasks added"). A message with no such line shows "Make it a task", which makes one task of the whole text and takes the entry out of the note.
- **Errors.** A failed AI run shows its error, or "The AI couldn't finish. Your words are in today's note." A failed note write shows "Not in today's note: <reason>".
- **Encrypted notes.** When the workspace's notes are encrypted and this device has not agreed yet, the chat shows a notice: "Your notes are encrypted, so the assistant didn't read this. To let it, what you write here is sent without encryption to the server and to <AI name> (<host>)." with "Allow" and "Not now". Until the user allows, messages are only written to the note, as with the AI off. "Not now" asks again in the next session. "Allow" is remembered for that host.
- **Quick add.** Enter (without Shift, not while composing) or "Add to inbox" commits the trimmed text. The dialog closes, a local task appears in the inbox with the whole text as its title, and the raw text is queued as a "capture" write ([records and sync](../foundations/records-and-sync.md)). While the text is a single line, the dialog previews how it parses, after a short pause, when the server can be reached. When the server accepts the capture, its tasks replace the local one: the first takes its place and further tasks are added. The server splits the text this way: one non-blank line is one task; with several lines, only lines starting with a bullet ("-", "*", "•", "1." or "1)", "[ ]", "[x]") become tasks; if no line has a bullet, every non-blank line becomes a task. Text over 20,000 characters is refused.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Desktop app | Ctrl+N (Cmd+N on macOS). | No effect. |
| Web app | Alt+N. Ctrl+N belongs to the browser. On a Mac, Option+N types a character, so it works only outside text fields. | No effect. |
| AI off or offline | Messages are written to the note only; "- [ ]" lines become tasks. | No effect. |
| Encrypted notes, host not allowed | The notice above; the AI does not read messages. | "Allow" lets later messages go to the AI. |
| Narrow window | The corner button opens the chat full-screen; there is no dimmed area. | No effect. |
| Quick add, offline | Works; sent later. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the chat. | Closes it. A message already sent goes on being handled. Text typed and not sent is lost. |
| Click outside | A click on the dimmed area closes the chat. | Same. |
| Navigate away | The chat stays open over the new screen. | Same. |
| Switch workspace | The chat's messages are cleared. | Messages not yet handled are dropped; entries already in the note stay. |
| Window hidden or closed | Gone. | The entry already written is saved with the note ([page editor](../notes/page-editor.md) save rules). Not confirmed: what happens to an AI run in progress. |
| Server unreachable | The entry is written on this device and synced later; the AI is skipped. | Same. |
| Signed out | Messages are cleared. | Same. Waiting writes are kept ([sign out](../start/sign-out.md)). |
| Key unavailable | Cannot happen for the entry: it is written on this device. A note this device cannot open shows "Not in today's note: Today's note couldn't be opened." | Same. |
| Changed elsewhere | Today's note changed elsewhere: the entry is added to the note as this device has it, and the note's own conflict rules apply ([conflict copies](../notes/conflict-copies.md)). | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Needs write access to notes and tasks. A refused write shows an error note and the change reverts ([records and sync](../foundations/records-and-sync.md)).

**Encryption.** The entry is written on this device, so it is sealed with the note. Tasks are never end-to-end encrypted, so the text of a task capture is read by the server. In an encrypted workspace the AI reads messages only after "Allow". When such a run ends, the server clears its stored prompt; the transcript and reply stay. See the [privacy model](../../privacy-model.md).

**Offline and sync.** The entry is a note edit and the task from Quick add is a "capture" write, both queued ([records and sync](../foundations/records-and-sync.md)). The AI needs the server.

**Other devices and members.** They see the note and the tasks after sync.

**History and undo.** "Undo" on an entry and on each saved change; AI changes are also listed in [AI history](../ai/ai-history.md).

**Containers.** Tasks made from Quick add go to the inbox. Tasks made by the AI follow the AI's choice of project.

**Archived and locked state.** A locked note cannot take the entry.

**Workspace folder.** The daily note is a file like any other note.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The chat is an AI run with `capture: true` and the daily note linked ([AI bar](../ai/ai-bar.md), [proposed actions](../ai/proposed-actions.md)).

**Notifications and webhooks.** Each task the server creates sends the "task.created" webhook.

**Preferences.** The end-of-day sweep reads "journal_sweep" and remembers its position in "journal_swept_on". "Default task length" applies where Quick add's parse finds no duration.

## Edge cases

- Two messages sent in the same minute get different stamps: the second adds seconds.
- A message that repeats an earlier one is removed by Undo from its own entry, the newest copy.
- A refused Quick add removes the local task and an error note says why.
- Pressing Enter in Quick add again while the first save is running does nothing.

## Open questions and verification

- Not confirmed: whether the chat or Quick add stays open when the device is signed out; both are cleared when the shell unmounts.
- Not confirmed: what the chat does when today's note is archived or deleted on another device while a message is being written.
- Kept tests: `clients/app/test/capture.test.ts` "sends nothing to the AI until the person allows the host it names"; "starts a new conversation after 25 messages"; "leaves a request out of today's note, and Keep puts it back at the time it was sent"; "keeps a message the AI didn't flag". `clients/app/test/journal.test.ts` "writes the time and the words as typed"; "puts the AI's note right under the entry, marked as the AI's"; "undo takes back exactly what was written and leaves the rest"; "undo removes the newest copy of a repeated message". `clients/app/test/store.test.js` "capture adds the task and updates preferences". `clients/app/test/sweep.test.tsx` covers the sweep. `clients/app/test/app.test.tsx` "binds Alt+1 to 4, Alt+N and ? in the web app, where the browser keeps Ctrl+digit".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
