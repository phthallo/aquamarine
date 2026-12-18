# AI bar

## Summary

The AI bar is where the user asks the assistant a question or describes a change. It has four layouts, chosen per device under Settings, "AI", "Layout": "Beside changes" (the default), "Status bar", "Command box" and "Docked panel". A narrow window uses the command box whatever was chosen. Ctrl/Cmd+J opens the AI (docked panel and command box) or puts the cursor in its field (the other two), and text selected on screen goes with the question. The assistant reads the workspace on its own and proposes any change for the user to accept ([proposed actions](proposed-actions.md)). It uses the user's own model ([models and servers](models-and-servers.md)). Past conversations are in [AI history](ai-history.md). The AI exists only for a user who has turned it on; the setting is the user's own, not the workspace's.

This document describes the layouts through what they share: the field, the conversation, the answer, the queue and Stop. Where a layout differs, it says so.

## The simple case

The user selects a sentence in a note, presses Ctrl+J, types "make this shorter" and presses Enter. The panel shows "Working…". A proposed rewrite appears with "Apply edit" and "Dismiss". The user clicks "Apply edit" and the note changes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Ctrl/Cmd+J, palette "Ask AI"
    Open --> Closed: Escape or Hide
    Open --> Running: Enter with text
    Running --> Running: message typed meanwhile is queued
    Running --> Asking: assistant asks a question
    Asking --> Running: answer picked or typed
    Running --> Done: assistant finishes
    Running --> Stopped: Stop
    Running --> Failed: error or stale
    Done --> Running: follow-up
    Done --> Open: New conversation
```

### Starting

The AI opens on Ctrl/Cmd+J or from the palette entry "Ask AI" (also found as "assistant"). Shift makes no difference: Ctrl/Cmd+Shift+J does the same. For a user with AI off neither the shortcut nor the palette entry works. Pressing Ctrl/Cmd+J inside the panel folds it away.

- **Docked panel**: a panel docked under the screen; the field reads "Ask, or describe a change". While it is hidden, the status bar shows "Ask AI" (title "Show the AI (Ctrl+J)"), which opens it again.
- **Command box**: a box over the screen with the same field. A click outside closes it.
- **Beside changes**: a small pill with the field "Ask, or describe a change" is always on screen, at the bottom right; while Today's write box is shown it sits higher, above that box's send button. Ctrl/Cmd+J puts the cursor in it. Each conversation is a card placed next to what it changed or was asked about: right of it, else left of it, else below it, and never over the sidebar. A card whose records are all scrolled out of view waits above the pill. On another screen than the one it was started on, a card folds to its head, which names it and has a "Show the conversation" button, so it covers nothing on that screen; it opens again back on its own screen, on that button, or when it takes focus. The pill's crosshair button, and the crosshair on a card, can be dragged onto any record or day to start a conversation about it; with the keyboard, Enter or Space on it starts one about what had focus. The first time the pill gets focus on a device, a line above it reads "Drag ⌖ onto anything to ask about it"; it goes when focus leaves the pill and never shows again on that device.
- **Status bar**: one line "Ask AI" in the status bar. Changes show only where they land, with "Add all" (or the verb the changes share, see [proposed actions](proposed-actions.md)) beside the line. An answer opens above it only when it has something to read. While it is open, the bar beside the line leaves out the changes of its own conversation, which the answer shows.
- **Phones**: while changes wait and none of their rows on the screen is in view, a row above the bottom bar reads "2 changes to review", with "Review" at its end. The row takes its own room, so it covers nothing, and hides while the keyboard is up. It scrolls to the first change's row, going first to the screen that shows it, such as Lists for a new task, or opens the AI when no screen shows the changes. The top bar's More sheet has an "AI" row.

On send, the screen is read for context: the tasks, events and notes on screen that the selection or focus touches, and the selected text, up to 8,000 characters. A canvas among them, open or picked, reaches the model as its cards and connections, never its JSON. The docked panel and the command box list what the next message carries as chips labelled "Sent with the message", such as "Selection: 3 lines", "Note: Trip plan" or "2 tasks". A click on a chip switches that part off for the next message and back on. The chips reset after a send. A follow-up in the same conversation sends only the context that changed since the first run.

### Ending at once

An empty input does nothing on Enter. Shift+Enter adds a line. Closing the panel without sending sends nothing.

### Becoming extended

Enter sends the prompt, the chosen context and the records to the user's model provider through the server. The panel shows "Working…" with a "Stop" button. The run is stored on the server as part of a conversation of at most 30 messages; past that the server refuses with "This conversation is long enough; start a new one." A prompt is cut to 8,000 characters. A user can send 30 run requests a minute, refused ones included; past that the server answers 429 "Too many requests. Try again in a minute."

### While extended

- The reply streams in: the server saves the reply text every 250 ms and sends the new text over the live stream ([records and sync](../foundations/records-and-sync.md)). The screen asks for the run only when it ends, when an action appears, and every 5 seconds as a check. Without the live stream it asks every 300 ms.
- A model marked "Local model" ([models and servers](models-and-servers.md)) is called by this device, not the server: the server hands the run to the app, which calls the model and runs its tool calls through the server. Writes are still proposed actions. Only the app can start such a run; a key token or MCP client is refused with "Your model is a local one, which only the app can use."
- The assistant reads at once, with tools that only read: notes, tasks, calendar, web search if the user set one up, and read tools of remote servers.
- Writes do not run. Each becomes a proposed action ([proposed actions](proposed-actions.md)) shown as soon as it exists.
- The assistant can stop and ask a question. It asks only this way, never in its reply or inside a page it writes. The panel shows the question with up to four choice buttons and "Other", which moves to the input ("Or type an answer"); one click or a typed reply continues the same conversation.
- A message typed while a run works joins a queue, shown as "Queued" with a "Remove" link, and goes when the run ends. The field then reads "Queue a message".
- "Stop" ends the run before its next request to the model; the run then reads "Stopped" and the queue moves on.
- A run is limited to 10 turns of the model (3 for a quick question about a quote in a note).
- The user can keep working elsewhere.

### Finishing

The run ends when the assistant gives its answer. The answer is a list of blocks, shown in this order:

- **Text**: the reply. Past three lines or 280 characters it folds behind "More" ("Less" folds it again). Beside proposed changes it is cut to two lines. The assistant is told to write in normal sentence case and to write days as "2026-12-15", which the reply shows in the workspace's date format ("15 Dec"). Asked what is on this week, it lists tasks scheduled or due on those days, so a task due tomorrow with no time is in the answer.
- **Records**: tasks, events and notes the assistant looked up, under a heading such as "Next week · Nov 23–29". Tasks and events are rows with an icon, the title and the date or time; a done task is struck through. A list of only notes shows as chips. Clicking one opens the task, the note, or the calendar for an event. A list with nothing in it is one muted line, such as "Nothing scheduled". A title follows the record as it is now when this device has it.
- **Proposals**: the run's [proposed actions](proposed-actions.md), as one card.
- **Added to today's note**: a line for a capture run that saved text in the daily note ([today dashboard](../today/today-dashboard.md)).
- **Question**: what the assistant needs to know, with its choices and "Other", under the latest answer only.
- **Next steps**: up to three buttons under the latest answer, such as "Add both". A click sends the button's prompt as the next message in the conversation, and leaves whatever is typed in the input.

A block type the app does not know shows its text, if it has any. Tab moves through the record rows, the card's fields and buttons, the question's choices and "Other", then the next steps, then the input; Enter activates the focused button.

The input is free for a follow-up in the same conversation. "New conversation" starts a fresh one. A failed run shows its error; when it is the latest and nothing is running, "Try again" after the error sends the same message again, with the context it was first sent with (the screen, selection and records of then, not of where the user is now). Once an answer finishes, a screen reader reads it out once (its reply, its question, or "N changes proposed"); answers already shown and the words as they stream are not read. A run whose job never finished is marked failed 15 minutes after it started. A reply from the model provider that sends no data for 60 seconds, or runs longer than 15 minutes, fails the run.

After a reload the conversations are gone. The proposals still waiting, and changes applied in the last 24 hours that can be undone, come back from the server and show where they apply.

### Capture runs

Capture (Ctrl+N in the desktop app, Alt+N on the web, and the write box of Today's tray, which those keys dock under any page) sends what the user wrote about their day to the assistant as a capture run, after writing the text into today's daily note on this device. Unlike the panel, a capture run applies at once the changes that can be undone and are not a delete, archive, move, publish or remote-server call; the card shows them as applied with "Undo". Its replies use the same blocks, shortened. Most capture runs end with no reply text: the assistant replies only to answer a question the changes don't answer or to explain a change, never offers next steps, and asks only when a message is too vague to act on ([quick capture](../shell/quick-capture.md)). The assistant is given the workspace's active projects by name and gives each task it makes the project the task most likely belongs to, on a loose match too ("check prod deploy" goes to "Aquamarine releases"); it leaves the project out only when none has anything to do with the task. A reply that names a time on another day names the day too ("tomorrow at 9:30"). Each saved task and event comes back to the assistant with its day in those words: "today", "tomorrow", the weekday within the next six days ("Friday"), otherwise the date ("Thu 24 Dec", with the year when it isn't this year's), in the workspace's time zone. Capture starts a new conversation after 25 messages. The docked tray sits above the AI bar.

In an encrypted workspace the daily note is sealed, but the assistant would read the text in plain. The tray therefore asks once per AI host before the assistant reads what is written: "This is encrypted, so the assistant didn't read it. To let it, what you write, your folder and note titles, and the names of records you ask about are sent without encryption to the server and to <provider> (<host>). The server opens links you write, and the page text goes to <provider> too." with "Allow" and "Not now". Until the user allows, the message goes into the note and nothing is sent. "Not now" asks again in the next session. A finished capture run in an encrypted workspace keeps no prompt in the run history; the reply stays.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl/Cmd+J | The screen's records and the selected text. | No effect. |
| Beside changes, dragging "+" onto a record | A conversation about that record. | Earlier messages stack behind the card; "Open in the chat" opens the full chat on that conversation. |
| From an extension screen | The extension's records are context. | The assistant may ask with options. |
| AI off | The shortcut and palette entry do nothing. | Turning off does not stop a running run. Not confirmed. |
| No model | The run fails with the server's message. Not confirmed text. | No effect. |
| Encrypted workspace | Tools that would write sealed notes or events are not offered. | No effect. |
| Narrow window | The command box. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Docked panel and command box close. A card closes, or first leaves a field that holds a draft. Status bar leaves the line. | Same; the run goes on. |
| Click outside | The command box and the in-place answer close. | Same. |
| Navigate away | The panel stays over the new screen. | The run continues on the server. |
| Switch workspace | The conversations are cleared. | The run continues on the server; the screen stops following it. |
| Window hidden or closed | Nothing to keep. | The run continues on the server; its history stays ([AI history](ai-history.md)). |
| Server unreachable | Sending fails with an error. | Asking for the run stops with an error; the run is not lost. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Sealed-note tools are not offered. | Same. |
| Changed elsewhere | Reads see the current records. | Same. |
| Deleted elsewhere | A proposed action on a deleted record fails when accepted. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** The assistant acts as the user and cannot do what the user cannot. Other members cannot see or use the user's conversations.

**Encryption.** The prompt, selection and records go to the model provider, and may be text decrypted on this device ([privacy model](../../privacy-model.md)). Tools for sealed collections are removed unless the app has the key.

**Offline and sync.** Needs the server.

**Other devices and members.** The conversation shows on the user's other devices in history.

**History and undo.** [AI history](ai-history.md); applied changes undo from the answer's card or from history ([proposed actions](proposed-actions.md)).

**Containers.** Per workspace and user.

**Archived and locked state.** Locked records are not readable.

**Workspace folder.** No interaction.

**Publishing.** The assistant can propose publishing a note.

**Extensions.** An extension's tools are offered as tools; its screen supplies context.

**AI and MCP.** This is the AI feature. Remote servers add tools ([models and servers](models-and-servers.md)). Their tools are not sent with every request: the assistant sees one line per connected server and loads the tools it needs with `find_tools`, which searches their names and descriptions. Loaded tools stay loaded for the rest of the conversation. Their writes are still proposed changes.

**Notifications and webhooks.** An accepted write fires the webhook for its record.

**Preferences.** The "Use AI" switch and "Layout" in [models and servers](models-and-servers.md). The "Instructions" text under them goes into every request, followed by "About me" (up to 2,000 characters the member writes about themselves, kept per member, so it also works in a shared workspace) and the body of the workspace's note titled "Memory" (its first 2,000 characters). The title matches in any case and around spaces, so a note titled "memory" serves too, in any folder. The app, Personal and onboarding make it in the top-level folder "System" and move one still at the top level there. A workspace with more than one member sends no memory note, because any member could write it. When notes are end-to-end encrypted the server cannot read the memory note, so the app opens it and sends its text with each request; the server removes it from the run when the run ends, though the reply, the conversation's transcript or a proposed change can still repeat what the assistant took from it. A workflow run started by the server gets no encrypted memory note, and a workflow run with a stored key gets none of the three. While the field is empty, the server's default instructions are sent, and the field shows them in grey as its placeholder; they are never put in the field as if the user wrote them. Clearing the field goes back to the default. The default asks for the answer first, in plain words, with real dates worked out from the current time, and holds nothing about the user.

## Edge cases

- Two kinds of "AI enabled" exist: the user's AI switch and Ask's workspace setting ([ask](../search/ask.md)). They are independent.
- A model that returns something other than a reply fails the run instead of leaving it running.
- A redirect from an Anthropic endpoint is not followed.
- A message the server refuses stays at the front of the queue.
- Only the latest answer shows the question's choices and next steps.

## Open questions and verification

- Not confirmed: whether turning AI off stops a running run, what the screen shows for a run with no model, and the switch-workspace behaviour of a running run.
- Kept tests: `clients/app/test/ai.test.tsx` "opens only for a user who turned it on, and sends the selected text and records with the question"; "stops a running answer"; "queues messages typed while a run is going and sends them in order after it, leaving out removed ones"; "answers the model's question with one click, in the same conversation, from an extension's screen". `clients/app/test/live.test.ts` "shows a run's reply from the stream, and asks for the run only once it ends" and "drives a run with a local model on this device"; contract cases `live/run-text-for-its-member-with-ai-on` and `live/local-model-runs-on-the-device` in `crates/aquamarine-contract/tests/cases/live.rs`. `clients/app/test/ai_layouts.test.tsx` (one test per layout: beside changes, command box, in place). `clients/app/test/ai_in_place.test.tsx` "answers with record lists, a card of proposals with an editable title, and next-step buttons" and "shows proposals still waiting from before the app started". Contract case `mcp/tasks-list-days` covers the week's tasks the tools list. Contract cases `ai/runs`, `ai/answer-blocks`, `ai/streamed-reply`, `ai/run-refusals` and `ai/needs-ai-on` in `crates/aquamarine-contract/tests/cases/ai.rs`. Capture runs: `clients/app/test/capture.test.ts` "sends nothing to the AI until the person allows the host it names", "starts a new conversation after 25 messages" and "leaves a request out of today's note, and Keep puts it back at the time it was sent"; `clients/app/test/today.test.tsx` "shows a task the capture added as a day, time and project, and opens it in the task editor"; contract cases `ai/capture-tasks-link-their-entry`, `ai/capture-prompt-lists-the-active-projects` and `ai/capture-in-encrypted-notes-keeps-no-prompt`. No kept test covers the 60 second stream timeout, the 30-message limit or the context chips.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
