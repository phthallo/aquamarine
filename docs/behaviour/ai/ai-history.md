# AI history

## Summary

Settings, History lists the user's past AI conversations: "Questions you ask in the AI bar show up here." The list shows the last 50 conversations. Each can be shown or hidden and deleted. History is the user's own. It records what was asked and what was proposed ([AI bar](ai-bar.md), [proposed actions](proposed-actions.md)).

## The simple case

The user opens Settings, History, sees yesterday's conversation, clicks "Show" to read it, then "Hide". They click "Delete", confirm "Delete this conversation?" and it goes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Open: Show
    Open --> List: Hide
    List --> Confirm: Delete
    Open --> Confirm: Delete
    Confirm --> List: Delete (commit)
    Confirm --> List: Cancel or Escape (discard)
```

### Starting

The screen opens with the conversations, newest first, up to 50. An empty list shows the sentence above. A conversation holds up to 30 runs.

### Ending at once

Opening and leaving changes nothing.

### Becoming extended

"Show" expands a conversation to its runs: prompts, answers and proposed actions with their states. "Delete" opens a confirmation, "Delete this conversation?", with the note "Changes you accepted stay."

### While extended

The confirmation is a dialog with "Delete" focused and Cancel; Escape and clicking outside mean Cancel ([actions and input](../foundations/actions-and-input.md)). In an opened conversation, an applied change that can be undone has an "Undo" button. It works as in the live bar ([proposed actions](proposed-actions.md)); the line then shows "Undone" and the changed records arrive with the next sync.

### Finishing

Delete removes the conversation and its runs from the list. Changes it applied stay applied. Nothing can be restored.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Show / Hide | Expands or collapses. | No effect. |
| AI off | Not confirmed whether History still shows. | No effect. |
| Narrow window, web | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not confirmed. | Cancels the confirmation. |
| Click outside | No effect. | Cancels the confirmation. |
| Navigate away | List closes. | Confirmation lost, nothing deleted. |
| Switch workspace | Not confirmed whether history is per workspace. | Same. |
| Window hidden or closed | No effect. | No effect. |
| Server unreachable | The list may not load; delete fails. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | List not live-refreshed. Not confirmed. | Same. |
| Deleted elsewhere | Delete of a missing conversation fails. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Only the user sees their conversations.

**Encryption.** Prompts and selected text are stored on the server as sent ([privacy model](../../privacy-model.md)).

**Offline and sync.** Needs the server.

**Other devices and members.** Same history on the user's devices.

**History and undo.** Delete has no undo.

**Containers.** Per user. Workspace scoping not confirmed.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** MCP client writes are recorded as actions too.

**Notifications and webhooks.** No interaction.

**Preferences.** No interaction.

## Edge cases

- Conversations beyond the 50th are not listed; they are not deleted. Not confirmed.
- A run stuck for 15 minutes shows as failed.

## Open questions and verification

- Not confirmed: workspace scoping, offline, AI-off visibility. No kept test covers History; `clients/app/test/ai.test.tsx` does not touch it.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
