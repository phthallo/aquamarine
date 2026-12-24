# Asking the AI

## Summary

The user asks the assistant a question or describes a change. On a wide window each conversation is a card beside what it is about: Ctrl/Cmd+J starts one about the record, day or selection under the pointer or with focus, and a small pill at the bottom right takes a question about nothing in particular. On a narrow window and on phones the user asks in the composer, the write box docked at the bottom of every screen ([composer](../shell/composer.md)), and the answer shows as one card above it. Either way, text selected on screen goes with the question, and a quiet "Open in AI" link opens the whole conversation in the AI chat widget. Changes the answer proposes are marked where they land, on the task's row, in the note or on the calendar. The assistant reads the workspace on its own and proposes any change for the user to accept ([proposed actions](proposed-actions.md)). It uses the user's own model ([models and servers](models-and-servers.md)). Past conversations are in [AI history](ai-history.md). The AI exists only for a user who has turned it on; the setting is the user's own, not the workspace's.

Until 2026-12 there were four layouts to choose from under Settings, "AI", "Layout" (beside changes, status bar, command box, docked panel). On 2026-12-19 the owner first picked the inline answer card (option B of the U9 mockups), and the layouts and the setting were removed. Later that day the owner restored the cards beside what they are about ("beside changes") for wide windows, preferring them to the card at the bottom. The answer card stays for narrow windows and phones, where a card beside a record has no room. There is still no setting: the window's width decides.

## The simple case

The user selects a sentence in a note, presses Ctrl+J, types "make this shorter" and presses Enter. A card above the composer shows "Working…". A proposed rewrite appears in the note with "Apply edit" and "Dismiss". The user clicks "Apply edit" and the note changes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Ctrl/Cmd+J, palette "Ask AI"
    Open --> Closed: Escape or close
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

The AI is asked on Ctrl/Cmd+J, from the palette entry "Ask AI" (also found as "assistant"), or with the composer's "Ask AI" button, which toggles ask mode. Shift makes no difference: Ctrl/Cmd+Shift+J does the same. For a user with AI off neither the shortcut, the palette entry nor the button is there.

On a wide window (wider than 768 px, and not a short touch screen):

- **Cards beside what they are about**: Ctrl/Cmd+J on a record, day or paragraph under the pointer, or with focus when the pointer is not over the window, starts a conversation about it in a card next to it: right of it, else left of it, else below it, else above it, and never over the sidebar. The card's field takes the cursor. With records picked (Shift+click) or rows selected, it asks about all of them in one card, at most 20, headed by the last one with "+N more". Pressed again over the record an empty card is about, the key closes that card. Over empty space, or from a field that holds a draft, it puts the cursor in the pill, or on Today in the write box, in ask mode. When the AI chat widget is on the screen, the cursor goes to its box instead.
- **A note's words**: over the text of a note, Ctrl/Cmd+J reads the words under the pointer. A person chip or note link asks about the person or note it links to. A date or time written out, such as "Wed 16 Dec, 15:00" or "15 dec", asks about that day; a day written without a year is the one nearest today. A tag asks about the tag, a note's title written out about that note, and a person's name written with a capital about that person; two people with that first name both go. Anything else asks about the sentence. While the user types in the note, the pointer counts only over that note's words and never for the sentence, and the caret works the same way: in a date or on a chip, Ctrl+J asks about it. A text selection in the note is asked about as it is. The words are tinted while their card is open, without moving the text, and the card head names what was read, such as "People · Theo Lindqvist" or "Day · Wed 16 Dec, 15:00". Where notes are encrypted, a day or sentence read from a note goes only under the workspace's AI opt-in, as a canvas card's text does.
- **The pill**: a small field "Ask, or describe a change" at the bottom right. Each message sent from it starts its own conversation in a new card. While Today's composer shows, the pill hides until it takes focus. Over the write box of the AI chat widget, it sits above that box.
- **Dragging**: the pill's crosshair button, and the crosshair on a card, can be dragged onto any record, day or text to start a conversation about it. Where notes are encrypted, that text goes only under the workspace's AI opt-in, as a canvas card's text does. A click or a move of less than 5 px does nothing. A card's crosshair starts a conversation that branches from that card's. With the keyboard, Enter or Space on it starts one about what had focus. A line from each card to its record shows what it is about. The first time the pill gets focus on a device, a line above it reads "Drag ⌖ onto anything to ask about it"; it goes when focus leaves the pill and never shows again on that device.
- **Cards**: earlier messages stack behind a card and open on a click. A card whose records are all scrolled out of view waits above the pill. A card never covers the page's title, Today's tabs, the bar that adds all proposed changes, Today's write box or another card, and it stays where it is while its answer grows or a change in it is accepted. It also keeps off what any card on the screen is about, open or folded, and off the calendar's row of days while there is another spot. When there is no room for all of them, the oldest folds to its head with no line. The card in use never folds, so a card on its own can still cover something. A folded head is as wide as its title, 300 px at most, and sits near the pill or further left along the bottom; it goes to the top of the page only when nothing else is free. The head names it, and a press on its title or on "Show the conversation" opens the card. On another screen than the one it was started on, only one card shows, the one used last, folded and with no line; the others are hidden there. Its head also has a link to that screen, such as "Open Calendar" or, for any note, "Open note", and once opened the card can be dragged, or folded again with "Fold". On a touch screen a folded head leaves out "Open in AI", so that its title has room. All of them come back on their own screen, where dragging a card on another screen has not moved it, and every conversation stays in [AI history](ai-history.md). After you accept or dismiss a change, the answer stays open and the cursor goes to the field you write in, so the next keys don't run the page's shortcuts. On a touch screen the answer itself takes focus, so the keyboard stays closed. A card's "Open in AI" opens the whole conversation in the AI chat widget, and the card closes. Cards step past an open [change-mark](change-marks.md) popover, and a card's line to a block that has a change mark ends at the mark.
- **The composer**: a question sent from Today's composer in ask mode opens a card beside the composer, and the composer goes back to writing to the note. Follow-ups go in the card's own field.

On a narrow window and on phones, Ctrl/Cmd+J docks the composer under the screen if it is not already, focuses it and switches it to ask mode: the field reads "Ask AI", or "Ask about <record>" when the question is about a picked record. Pressed with records picked, or on a record under the pointer or with focus while nothing is being typed, it starts a conversation about that record. With nothing to ask about and the AI chat widget on the screen, the cursor goes to the widget's box.

- **The answer card** (narrow windows and phones): after Enter, the answer shows as one card above the composer, in the same column and as wide as it. Its head reads "Ask AI", or "Ask AI · <kind> · <label>" for a question about a record, with a close button (×). Under the conversation, quiet links read "Open in AI" and "New conversation". The card is at most 420 px tall, or 45% of the window's height when that is less, and scrolls on its own. While the card shows, the composer reads "Reply" (or "Queue a message" while a run works) and sends follow-ups in the same conversation. Closing the card, or Escape in the composer, leaves ask mode. The next Ctrl+J continues the same conversation, unless it was about a record: a question about nothing in particular then starts a new one, and the one about the record stays in [AI history](ai-history.md).
- **Open in AI**: opens the whole conversation in the [AI chat widget](../shell/panes-and-widgets.md), over a write box and the context chips, and closes the card. The widget that is already open shows it; otherwise one is added beside the main view, on that view's longer side. There is one AI chat widget at a time. It moves, resizes and closes like every other widget, and its ⋯ menu has "New conversation" and "History". While a run works, "Stop" is in its write box. Escape in that box leaves the widget open, and the keys for panes, tabs, search and sync work from it. Ctrl/Cmd+J leaves another pane's full screen to reach it. The conversation it shows has no card, also after the widget is closed; a new question elsewhere starts another conversation. A conversation with unsent text goes back to a card, text included, when another one opens in the widget. The layout remembers the conversation, so an open widget shows it again after a reload, and starts a new one when the conversation no longer exists or is deleted in [AI history](ai-history.md). A closed widget that is added again from the widget tray shows the same conversation, with what was typed in its box, until the app is reloaded. When the conversation can't be loaded, the widget says "Couldn't load the conversation", with "Try again". While a run works and the widget is closed, "Working…" in the status line opens it.
- **Changes in place**: a proposed task shows on its list's row, a note edit as a diff in the note, an event dashed on the calendar ([proposed actions](proposed-actions.md)). When the screen shows a change's row, the card links to it ("1 task below") instead of repeating its buttons. On an extension's page that shows all of the changes among its own entries, such as a person's Timeline, the card holds only the question and the answer. When the page shows only some of them, the card lists every change, so its count and "Accept all" cover the whole set. No line is drawn from the card to the page. When the entry is on another tab of that page, the card has a "Show the entry" button that closes the card and opens the tab at the row. The AI chat widget stays open. Changes no screen shows wait on Today's "Needs you" tab.
- **Phones**: the card sits above the keyboard toolbar and the composer, and the screen's content keeps scrolling behind it. So Today's timeline stays readable, the card is at most 30% of the screen's height (300 px at most) and scrolls on its own, and the tray's "Today's note" heading and lines step aside while it shows. Waiting changes are counted once, on Today's "Needs you" tab ([needs you](../today/needs-you.md)). The top bar's More button carries a dot only while the AI works, and the More sheet has an "AI" row, which opens the conversation the AI works on, or the composer in ask mode when it works on none.

On send, the screen is read for context: the tasks, events and notes on screen that the selection or focus touches, and the selected text, up to 8,000 characters. The selection is the one made before the composer took focus; selecting text inside the composer or an answer keeps it. A canvas among them, open or picked, reaches the model as its cards and connections, never its JSON. The AI chat widget lists what its next message carries as chips labelled "Sent with the message", such as "Selection: 3 lines", "Note: Trip plan" or "2 tasks". A click on a chip switches that part off for the next message and back on. The chips reset after a send. A follow-up in the same conversation sends only the context that changed since the first run.

### Ending at once

An empty input does nothing on Enter. Shift+Enter adds a line. Leaving ask mode without sending sends nothing.

### Becoming extended

Enter sends the prompt, the chosen context and the records to the user's model provider through the server. The card shows "Working…" with a "Stop" button. The run is stored on the server as part of a conversation of at most 30 messages; past that the server refuses with "This conversation is long enough; start a new one." A prompt is cut to 8,000 characters. A user can send 30 run requests a minute, refused ones included; past that the server answers 429 "Too many requests. Try again in a minute."

### While extended

- The reply streams in: the server saves the reply text every 250 ms and sends the new text over the live stream ([records and sync](../foundations/records-and-sync.md)). The screen asks for the run only when it ends, when an action appears, and every 5 seconds as a check. Without the live stream it asks every 300 ms.
- A model marked "Local model" ([models and servers](models-and-servers.md)) is called by this device, not the server: the server hands the run to the app, which calls the model and runs its tool calls through the server. Writes are still proposed actions. Only the app can start such a run; a key token or MCP client is refused with "Your model is a local one, which only the app can use."
- The assistant reads at once, with tools that only read: notes, tasks, calendar, web search if the user set one up, and read tools of remote servers.
- Writes do not run. Each becomes a proposed action ([proposed actions](proposed-actions.md)) shown as soon as it exists.
- The assistant can stop and ask a question. It asks only this way, never in its reply or inside a page it writes. The card shows the question with up to four choice buttons and "Other", which moves to the input ("Or type an answer"); one click or a typed reply continues the same conversation.
- A message typed while a run works joins a queue, shown as "Queued" with a "Remove" link, and goes when the run ends. The field then reads "Queue a message".
- "Stop" ends the run before its next request to the model; the run then reads "Stopped" and the queue moves on.
- A run is limited to 10 turns of the model (3 for a quick question about a quote in a note).
- The user can keep working elsewhere.

### Finishing

The run ends when the assistant gives its answer. The answer is a list of blocks, shown in this order:

- **Text**: the reply. Past four lines or 360 characters it folds behind "More" ("Less" folds it again), at the end of a line or a sentence where there is one. In a small card and on a phone, the latest reply with buttons under it folds past two lines or 160 characters, so that "More" stays in view above them. When the lines that fit are only a short introduction, the first sentences of the next line show too. Beside proposed changes it is cut to two lines. In the AI chat widget the reply is always shown in full. The assistant is told to give the conclusion in one short sentence, to name only the one or two records it is about without listing the rest or repeating their dates, and to use up to three one-line points only for a question that needs more, such as a rundown. The assistant is told to write in normal sentence case and to write days as "2026-12-15", which the reply shows in the workspace's date format ("15 Dec"). Asked what is on this week, it lists tasks scheduled or due on those days, so a task due tomorrow with no time is in the answer.
- **Next steps**: up to three buttons under the latest answer, such as "Add both". They come before the records, so that a long list doesn't push them out of view, or last when the answer proposes changes or asks a question. A click sends the button's prompt as the next message in the conversation, and leaves whatever is typed in the input. In a small card and on a phone they stay in view while the records scroll, and on a phone the question above them is cut to two lines. When two open tasks in a list may be the same one, the assistant is told to offer a button that merges the newer one into the older; the merge waits for approval and can be undone. They may be the same when their titles match, case and punctuation aside, they have the same assignee, project and parent, neither repeats, and their dates are equal or one has none. A pair is not offered again once a merge of it was proposed.
- **Records**: tasks, events, notes and people the assistant looked up, under a heading such as "Next week · Nov 23–29". Each is a row with an icon, the title, the date or time, and a reason of a few words when the assistant gives one, such as "check-in due today", under the title. A long reason is cut after a whole word with "…". Overdue tasks come first and read "Overdue", then the rest by date, then those without a date, then done tasks, which are struck through. The first five show; "Show all 13" shows the rest and "Show fewer" folds them again. A list of only notes shows as chips in the assistant's order. Clicking one opens the task, the note, the person, or the calendar for an event. A list with nothing in it is one muted line when the assistant wrote one, such as "Nothing scheduled". Without that line the list is left out, or reads "Nothing found" when it is the whole answer. A title follows the record as it is now when this device has it.
- **Proposals**: the run's [proposed actions](proposed-actions.md), as one card.
- **Question**: what the assistant needs to know, with its choices and "Other", under the latest answer only.

A block type the app does not know shows its text, if it has any. Tab moves through the blocks in the order they are shown, then the input; Enter activates the focused button.

The input is free for a follow-up in the same conversation. "New conversation" starts a fresh one. When the assistant no longer has what an earlier reply was based on, such as a Slack search, it is told to act on the reply's own text ("make a task for each of those" uses the list in the reply), to say what it couldn't check again, and never to call the reply invented. When the stored conversation can't be sent on, because it was cleared or the provider changed, the assistant gets the earlier messages and replies as text, with the tools or services behind them and the ids and links that were shown. Links are left out when the message was cleared, and so are links of more than 300 characters. A failed run shows its error and a closed "Details" fold. After the error stands a link to the settings page that fixes it, or, when the run is the latest and nothing is running, "Try again" ([why a run failed](../workflows.md#why-a-run-failed)). "Try again" sends the same message again, with the context it was first sent with (the screen, selection and records of then, not of where the user is now). A failed run that made changes has no "Try again" until they are undone; the user can still write a follow-up. Once an answer finishes, a screen reader reads it out once (its question or its reply, or with neither what the run did, such as "2 changes proposed, 1 change saved, 1 change failed, Notification sent"); answers already shown and the words as they stream are not read. A run whose job never finished is marked failed 15 minutes after it started. A reply from the model provider that sends no data for 60 seconds, or runs longer than 15 minutes, fails the run.

After a reload the cards are gone, and an open AI chat widget loads its conversation again. The proposals still waiting, and changes applied in the last 24 hours that can be undone, come back from the server and show where they apply.

### Capture runs

Capture (Ctrl+N in the desktop app, Alt+N on the web, and the write box of Today's tray, which those keys dock under any page) sends what the user wrote about their day to the assistant as a capture run, after writing the text into today's daily note on this device. Unlike a question, a capture run applies at once the changes that can be undone and are not a delete, archive, move, publish or remote-server call; the card shows them as applied with "Undo". Its replies use the same blocks, shortened. Most capture runs end with no reply text: the assistant replies only to answer a question the changes don't answer or to explain a change, never offers next steps, and asks only when a message is too vague to act on ([quick capture](../shell/quick-capture.md)). The assistant is given the workspace's active projects by name and gives each task it makes the project the task most likely belongs to, on a loose match too ("check prod deploy" goes to "Aquamarine releases"); it leaves the project out only when none has anything to do with the task. A reply that names a time on another day names the day too ("tomorrow at 9:30"). Each saved task and event comes back to the assistant with its day in those words: "today", "tomorrow", the weekday within the next six days ("Friday"), otherwise the date ("Thu 24 Dec", with the year when it isn't this year's), in the workspace's time zone. Capture starts a new conversation after 25 messages. In ask mode the same box asks instead of capturing.

In an encrypted workspace the daily note is sealed, but the assistant would read the text in plain. The tray therefore asks once per AI host before the assistant reads what is written: "This is encrypted, so the assistant didn't read it. To let it, what you write, your folder and note titles, the names of your workflows, and the names of records you ask about are sent without encryption to the server and to <provider> (<host>). The server opens links you write, and the page text goes to <provider> too." with "Allow" and "Not now". Until the user allows, the message goes into the note and nothing is sent. "Not now" asks again in the next session. A finished capture run in an encrypted workspace keeps no prompt in the run history; the reply stays.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl/Cmd+J | The screen's records and the selected text. | No effect. |
| Ctrl/Cmd+J with records picked, or on a record under the pointer | A conversation about that record, in a card beside it on a wide window. | "Open in AI" opens the full conversation in the AI chat widget. |
| Wide window, dragging the crosshair onto a record | A conversation about that record. | Earlier messages stack behind the card. |
| Narrow window or phone | The composer and the answer card above it. | No effect. |
| From an extension screen | The extension's records are context. | The assistant may ask with options. |
| AI off | The shortcut and palette entry do nothing. | Turning off does not stop a running run. Not confirmed. |
| No model | The run fails with the server's message. Not confirmed text. | No effect. |
| Model answers with an error | The run fails with the status and the provider's short reason, such as "Claude returned an error (400): the account's credit balance is too low." | Same. |
| Encrypted workspace | Tools that would write sealed notes or events are not offered. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Wide window: the card in use closes, also when nothing has focus, or first leaves a field that holds a draft. Narrow window: in the composer, leaves ask mode and hides the answer card; in the card, the same, and focus goes back to the composer. The AI chat widget stays open. | Same; the run goes on. |
| Click outside | Nothing closes. | Same. |
| Navigate away | The composer and card stay docked over the new screen. | The run continues on the server. |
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

**AI and MCP.** This is the AI feature. Remote servers add tools ([models and servers](models-and-servers.md)). Their tools are not sent with every request: the assistant sees one line per connected server and searches their names and descriptions with `find_tools`, which answers each match's name, description and input schema as outside text. A schema longer than 4,000 characters is cut, its descriptions first. One answer has at most 20,000 characters: when the schemas don't fit, the last matches show only the names and types of their arguments. The assistant calls a tool with `call_tool`, or by its own name. A call whose arguments are in the wrong place or don't fit the tool's schema is not run or proposed, and the assistant is told what is wrong. The list of tools sent to the model stays the same, and the checks, the approvals and the proposed changes all use the tool's own name. Their writes are still proposed changes.

**Notifications and webhooks.** An accepted write fires the webhook for its record.

**Preferences.** The "Use AI" switch in [models and servers](models-and-servers.md). The "Instructions" text under them goes into every request, followed by "About me" (up to 2,000 characters the member writes about themselves, kept per member, so it also works in a shared workspace) and the body of the workspace's note titled "Memory" (its first 2,000 characters). The title matches in any case and around spaces, so a note titled "memory" serves too, in any folder. The app, Personal and onboarding make it in the top-level folder "System" and move one still at the top level there. A workspace with more than one member sends no memory note, because any member could write it. When notes are end-to-end encrypted the server cannot read the memory note, so the app opens it and sends its text with each request; the server removes it from the run when the run ends, though the reply, the conversation's transcript or a proposed change can still repeat what the assistant took from it. A workflow run started by the server gets no encrypted memory note, and a workflow run with a stored key gets none of the three. While the field is empty, the server's default instructions are sent, and the field shows them in grey as its placeholder; they are never put in the field as if the user wrote them. Clearing the field goes back to the default. The default asks for the answer first, in plain words, with real dates worked out from the current time, and holds nothing about the user.

## Edge cases

- Two kinds of "AI enabled" exist: the user's AI switch and Ask's workspace setting ([ask](../search/ask.md)). They are independent.
- A model that returns something other than a reply fails the run instead of leaving it running.
- A redirect from an Anthropic endpoint is not followed.
- A message the server refuses stays at the front of the queue.
- Only the latest answer shows the question's choices and next steps.

## Open questions and verification

- Not confirmed: whether turning AI off stops a running run, what the screen shows for a run with no model, and the switch-workspace behaviour of a running run.
- Kept tests: `clients/app/test/ai.test.tsx` "opens only for a user who turned it on, and sends the selected text and records with the question"; "stops a running answer"; "queues messages typed while a run is going and sends them in order after it, leaving out removed ones"; "answers the model's question with one click, in the same conversation, from an extension's screen, showing its days in the member's date format". `clients/app/test/live.test.ts` "shows a run's reply from the stream, and asks for the run only once it ends" and "drives a run with a local model on this device"; contract cases `live/run-text-for-its-member-with-ai-on` and `live/local-model-runs-on-the-device` in `crates/aquamarine-contract/tests/cases/live.rs`. `clients/app/test/ai_in_place.test.tsx` "answers with record lists, a card of proposals with an editable title, and next-step buttons", "shows a proposed task in the inbox after the answer is closed, adds it on Add task and takes it back on Undo" and "shows a proposal waiting from before the app started, says why a workflow's change waits, and adds it". Contract case `mcp/tasks-list-days` covers the week's tasks the tools list. Contract cases `ai/runs`, `ai/answer-blocks`, `ai/streamed-reply`, `ai/run-refusals` and `ai/needs-ai-on` in `crates/aquamarine-contract/tests/cases/ai.rs`. Capture runs: `clients/app/test/capture.test.ts` "sends nothing to the AI until the person allows the host it names", "starts a new conversation after 25 messages" and "leaves a request out of today's note, and Keep puts it back at the time it was sent"; `clients/app/test/today.test.tsx` "shows a task the capture added as a day, time and project, and opens it in the task editor"; contract cases `ai/capture-tasks-link-their-entry`, `ai/capture-prompt-lists-the-active-projects` and `ai/capture-in-encrypted-notes-keeps-no-prompt`. The first `ai.test.tsx` test also covers the context chips in "Open in AI". Wide windows: `clients/app/test/ai_anchored.test.tsx` covers Ctrl+J under the pointer and with focus, picked blocks, dragging the crosshair, one folded card on another screen, a card placed below a task that has no room beside it, cards that keep clear of each other, the title and the write box, the cursor after a change is added, Escape with nothing focused, Ctrl+J on Today, a question from the composer, and a Ctrl+J pressed before the cards' code has loaded. Narrow windows: `clients/app/test/ai_answer.test.tsx`. The AI chat widget: `clients/app/test/ai_chat_widget.test.tsx`. A note's words: `clients/app/test/point_text.test.ts`, and the "Ctrl+J over a note's words" tests in `ai_anchored.test.tsx`. No kept test covers the 60 second stream timeout or the 30-message limit.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
