# AI history

## Summary

The "History" tab of Settings, in the "AI" group (route `settings/history`), lists the user's past AI conversations in the current workspace. Each row shows the first question and, at its end, the time. Under it stands what came of its changes, and nothing when there were none: first "1 to review", in bold as the question then is, then "2 changes made", "1 dismissed". An [old instruction](contradicting-notes.md#old-instructions) or [fact](contradicting-notes.md#facts) that the member kept counts as "1 kept". Sent notifications are counted last, apart from the changes ("1 notification sent"). The list shows the last 50 conversations, 8 to a page, with a pager under it when there are more than 8 ([preferences](../settings/preferences.md#paging-in-lists)). Each can be shown or hidden, [opened in the AI chat](#open-in-ai-chat) and deleted, and an applied change can be undone from it. History is the user's own. It records what was asked and what was proposed ([AI bar](ai-bar.md), [proposed actions](proposed-actions.md)). "History" in the AI chat widget's ⋯ menu opens this tab.

A row "A question about you" is a time the AI looked for [a question about the member](questions-about-you.md). A row "Memory tidy-up" is a look over the "Memory" note that asked a model or suggested something ([memory tidy-ups](memory-tidy-ups.md)), and a row "Contradicting notes" is one over the other notes that asked a model, or a question whether an old instruction or a fact is still true ([contradicting notes](contradicting-notes.md)). A row "Facts in my notes" is a night on which lines of notes were sent to find [facts](facts.md#with-a-model).

An opened message that had [pictures](ai-bar.md#pictures) shows their file names, each a link to the file. A file that was deleted since, or that this device can't open, is left out.

Runs of a workflow are not listed here; they are in the workflow's own runs list ([workflows](../workflows.md)).

## The simple case

The user opens Settings, Behaviour, presses the "History" row, sees yesterday's conversation in the list, clicks "Show" to read it, then "Hide". They open the "Conversation actions" menu, choose "Delete", confirm "Delete this conversation?" and it goes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Open: Show
    Open --> List: Hide
    Open --> Open: Undo on an applied change
    List --> Confirm: Delete
    Open --> Confirm: Delete
    Confirm --> List: Delete (commit)
    Confirm --> List: Cancel or Escape (discard)
```

### Starting

Under the heading, the line "Workflow runs are listed under each workflow, in Workflows." links to the Workflows screen; workflow runs are not in this list. The subpage loads the conversations, newest first, up to 50. An empty list shows "No conversations yet". A row is named after the conversation's first message. A conversation whose latest run failed has "Failed" in red under it. If the list cannot load, the group shows the error with a retry.

A run of the AI under "Recently finished" in [Working now](../today/working-now.md) opens this subpage with its conversation expanded and that run in view, also when the conversation is not one of the latest 50 (`settings/history?run=<id>`).

### Ending at once

Opening and leaving changes nothing.

### Becoming extended

An answer's [drawing](ai-bar.md#finishing) shows under its reply and works as it did there. Its [sheet](ai-bar.md#sheet) shows what was picked, and nothing in it can be pressed but the button that folds it. A message that an open task covered also shows that task as a row, "Already in your tasks, today". "Show" fetches the conversation and expands it to its latest 30 runs, with the ones before them behind "70 earlier": prompts, answers with the [records and quotes](ai-bar.md) they listed, and proposed actions as [rows](proposed-actions.md#row) ("Kept" for an old instruction or a fact that stayed), and for a failed run its [cause and "Details"](../workflows.md#why-a-run-failed). The button then reads "Hide". "Delete", in the "Conversation actions" menu, opens a confirmation, "Delete this conversation?", with the note "Changes you accepted stay."

<a id="open-in-ai-chat"></a>**Open in AI chat.** The first item of the "Conversation actions" menu opens the conversation in the [AI chat widget](ai-bar.md), with the messages the server has now, and puts the cursor in its box. It goes where "Open in AI" on an answer goes: the widget that is open, else a new one beside the main view, and on a narrow window the AI chat takes the screen. A conversation that the widget showed is kept with its unsent text, as with "Open in AI". An answer that is still being written goes on there, a waiting question or change can be answered there, and the next message goes to the model that is chosen now. Of two conversations picked while the first still loads, the last one opens. The item is missing with AI off, and on a row that no message of the user started: a browser task, "A question about you", "A card in Needs you", "Memory tidy-up", "Contradicting notes", "Facts in my notes" and "Tidy-up of facts".

### While extended

The confirmation is a dialog with "Delete" and Cancel; Escape and clicking outside mean Cancel ([actions and input](../foundations/actions-and-input.md)). In an opened conversation, an applied change that can be undone has an "Undo" button. A press asks the server to undo it; the line then shows "Undone", here and in the answer's card, as one undone there does here, and the app syncs so the changed records come back. When a field was edited since, a note says "Undone, except 1 field edited since.". A refused undo shows the server's message as an error note and the line stays as it was. A change from a remote server, or one whose record cannot be restored, has no "Undo".

### Finishing

Delete removes the conversation and its runs from the list. Changes it applied stay applied. Nothing can be restored. An open card or AI chat widget that showed the conversation empties, and its next message starts a new one.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Show / Hide | Expands or collapses. | No effect. |
| Open in AI chat | Opens the conversation in the AI chat widget. | Same. |
| AI off | "Open in AI chat" is missing. The "History" row is on the Behaviour tab with the rest of the AI settings; not confirmed whether the list still loads. | No effect. |
| Narrow window, web | Same; "Open in AI chat" shows the AI chat in place of History. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Cancels the confirmation. |
| Click outside | No effect. | Cancels the confirmation. |
| Navigate away | List closes. | Confirmation lost, nothing deleted. |
| Switch workspace | The list is for the workspace the user is in; the screen rebuilds. | Same. |
| Window hidden or closed | No effect. | No effect. |
| Server unreachable | The list shows an error with a retry; delete, undo and "Open in AI chat" fail with an error note. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | The list is not refreshed until the screen is opened again. | Same. |
| Deleted elsewhere | Delete of a missing conversation fails. "Open in AI chat" says "The conversation was deleted." and the row goes. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Only the user sees their conversations.

**Encryption.** Prompts and selected text are stored on the server as sent ([privacy model](../../privacy-model.md)).

**Offline and sync.** Needs the server.

**Other devices and members.** Same history on the user's devices.

**History and undo.** Delete has no undo. An applied change can be undone from History; the undo window is the same as in the panel ([proposed actions](proposed-actions.md#finishing)). Not confirmed: whether History offers Undo after the 24 hours the panel keeps.

**Containers.** Per user and workspace.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** MCP client writes are recorded as actions too. The assistant can search these conversations for a question the user asks in the app, and its answer lists the ones it used, each a link that opens it here ([asking the AI](ai-bar.md#earlier-conversations)). MCP clients can't.

**Notifications and webhooks.** No interaction.

**Preferences.** No interaction.

## Edge cases

- Conversations beyond the 50th are not listed; they are not deleted.
- A conversation has no end date: its messages and replies stay until the user deletes it, or the workspace or account goes. Only what the tools of a connected service answered is removed, 30 days after the run ([privacy model](../../privacy-model.md)). Among the runs not listed here, a workflow's tries and its runs that found nothing new are removed by themselves.
- A deleted conversation is not found again. What an answer in another conversation quoted from it, and its title in that answer's list, stay until that conversation is deleted.
- A run stuck for 15 minutes shows as failed.
- A run stopped with "Stop" shows "Stopped".

## Open questions and verification

- Not confirmed: AI-off visibility, and Undo in History past 24 hours.
- Kept tests: `clients/app/test/ai_history.test.tsx` "undoes a change an earlier conversation applied". No kept test covers Delete or the empty list.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
