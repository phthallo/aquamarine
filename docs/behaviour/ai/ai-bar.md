# AI bar

## Summary

The AI bar is a panel over the current screen where the user asks the assistant a question or describes a change. It opens with Ctrl/Cmd+J, or with Ctrl/Cmd+Shift+J to include the text selected on screen. The assistant reads the workspace on its own and proposes any change for the user to accept ([proposed actions](proposed-actions.md)). It uses the user's own model ([models and servers](models-and-servers.md)). Past conversations are in [AI history](ai-history.md). The bar exists only for a user who has turned AI on; the setting is the user's own, not the workspace's.

## The simple case

The user selects a sentence in a note, presses Ctrl+Shift+J, types "make this shorter" and presses Enter. The bar shows "Working…". A proposed rewrite appears with "Apply" and "Skip". The user clicks "Apply" and the note changes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Ctrl/Cmd+J, Ctrl/Cmd+Shift+J, palette "Ask AI"
    Open --> Closed: Escape or close
    Open --> Running: Enter with text
    Running --> Asking: assistant asks a question
    Asking --> Running: answer picked or typed
    Running --> Done: assistant finishes
    Running --> Failed: error or stale
    Done --> Running: follow-up
    Done --> Open: New conversation
```

### Starting

The bar opens on Ctrl/Cmd+J, on Ctrl/Cmd+Shift+J (with the selection), or from the palette entry "Ask AI". For a user with AI off none of these open it. The input says "Ask, or describe a change".

On open the screen is read for context: the screen's records marked on the page (their `data-ref`s) become the records the question is about. With Ctrl/Cmd+Shift+J the selected text is added; the bar shows "No selection" when none was selected.

### Ending at once

An empty input does nothing on Enter. Closing the bar without sending sends nothing.

### Becoming extended

Enter sends the prompt, the selection and the records to the user's model provider through the server. The bar shows "Working…". The run is stored on the server as part of a conversation.

### While extended

- The screen asks the server for the run every 300 ms at first, then every second.
- The assistant reads at once, with tools that only read: notes, tasks, calendar, web search if the user set one up, and read tools of remote servers.
- Writes do not run. Each becomes a proposed action ([proposed actions](proposed-actions.md)) shown as soon as it exists.
- The assistant can stop and ask a question. It asks only this way, never in its reply or inside a page it writes. The bar shows the question with up to four choice buttons and "Other", which moves to the input ("Or type an answer"); one click or a typed reply continues the same conversation.
- A run is limited to 10 turns of the model.
- The user can keep working elsewhere; the panel does not block the screen.

### Finishing

The run ends when the assistant gives its answer. The answer is a list of blocks, shown in this order:

- **Text**: the reply, one or two sentences. Past three lines it folds behind "More".
- **Records**: tasks, events and notes the assistant looked up, under a heading such as "Next week · Nov 23–29". Tasks and events are rows with an icon, the title and the date or time; a done task is struck through. A list of only notes shows as chips. Clicking one opens the task, the note, or the calendar for an event. A list with nothing in it is one muted line, such as "Nothing scheduled". A title follows the record as it is now when this device has it; the assistant can only list records of this workspace.
- **Proposals**: the run's [proposed actions](proposed-actions.md), as one card.
- **Question**: what the assistant needs to know, with its choices and "Other", under the latest answer only.
- **Next steps**: up to three buttons under the latest answer, such as "Add both". A click sends the button's prompt as the next message in the conversation, and leaves whatever is typed in the input.

A block type the app does not know shows its text, if it has any. The answer column is at most 680 px wide. Tab moves through the record rows, the card's fields and buttons, the question's choices and "Other", then the next steps, then the input; Enter activates the focused button.

The input is free for a follow-up in the same conversation. "New conversation" starts a fresh one. A failed run shows its error. A run whose job never finished is marked failed 15 minutes after it started.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl/Cmd+J | Records only. | No effect. |
| Ctrl/Cmd+Shift+J | Adds selected text. | No effect. |
| From an extension screen | The extension's records are context. | The assistant may ask with options. |
| AI off | Bar does not open. | Turning off does not stop a running run. Not confirmed. |
| No model | The run fails with the server's message. Not confirmed text. | No effect. |
| Encrypted workspace | Tools that would write sealed notes or events are not offered. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the bar. | Not confirmed whether it closes while running. |
| Click outside | Not confirmed. | Not confirmed. |
| Navigate away | The bar stays over the new screen. Not confirmed. | The run continues on the server. |
| Switch workspace | The bar's conversation belongs to the old workspace. Not confirmed. | Same. |
| Window hidden or closed | Nothing to keep. | The run continues on the server; its history stays ([AI history](ai-history.md)). |
| Server unreachable | Sending fails with an error. | Polling stops; the run is not lost. |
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

**History and undo.** [AI history](ai-history.md); changes undo from the bar ([proposed actions](proposed-actions.md)).

**Containers.** Per workspace and user.

**Archived and locked state.** Locked records are not readable.

**Workspace folder.** No interaction.

**Publishing.** The assistant can propose publishing a note.

**Extensions.** An extension's tools are offered as tools; its screen supplies context.

**AI and MCP.** This is the AI feature. Remote servers add tools ([models and servers](models-and-servers.md)). Their tools are not sent with every request: the assistant sees one line per connected server and loads the tools it needs with `find_tools`, which searches their names and descriptions. Loaded tools stay loaded for the rest of the conversation. Their writes are still proposed changes.

**Notifications and webhooks.** An accepted write fires the webhook for its record.

**Preferences.** The "Use AI" switch in [models and servers](models-and-servers.md). The "Instructions" text under it goes into every request, followed by the body of the workspace's note titled "memory" (its first 2,000 characters). A workspace with more than one member sends no memory note, because any member could write it. Until the user saves their own instructions, the server's default ones are shown and sent. The default instructions ask for one next action when anything is open; the assistant offers it as a next-step button, not as text.

## Edge cases

- Two kinds of "AI enabled" exist: the user's AI switch and Ask's workspace setting ([ask](../search/ask.md)). They are independent.
- A model that returns something other than a reply fails the run instead of leaving it running.
- A redirect from an Anthropic endpoint is not followed.

## Open questions and verification

- Not confirmed: Escape, click outside, workspace switch and navigation behaviour of the open bar.
- Kept tests: `clients/app/test/ai.test.tsx` "opens only for a user who turned it on, and sends the selected text and records with the question"; "answers the model's question with one click, in the same conversation, from an extension's screen"; `clients/app/test/ai_in_place.test.tsx` "answers with record lists, a card of proposals with an editable title, and next-step buttons"; contract case `ai/answer-blocks`. Server (`test/integration/ai_runs_test.rb`): "reads run at once, writes wait for the user, and an accepted change can be undone"; "an Anthropic run sends the selection, keeps assistant turns unchanged, and proposes the rewrite"; "on an extension's screen the model asks with options, the answer continues the conversation, and its extension write is proposed"; "another member of the workspace cannot see, accept or undo a user's AI changes"; "a user who has not turned AI on cannot start a run, and no request leaves the server"; "an endpoint that answers something other than a chat completion fails the run instead of leaving it running"; "a reply whose transcript cannot be saved still fails the run"; "an Anthropic endpoint that redirects is not followed"; "a run whose job never finished is failed once it is stale"; "a user's web search API is offered as a tool that runs without asking".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
