# Proposed actions

## Summary

When the assistant wants to change something, it does not. It proposes. A run's proposed changes appear under its reply in the AI bar as one card, each change a line describing it with a labelled accept button right after the text ("Add", "Change", "Apply" for a note edit, "Delete", or "Accept" when the kind is unknown) and "Skip". Accepting makes the change, as the user, and the line shows what happened ("Added", "Changed"). Afterwards the user can take it back with "Undo". Reads happen without asking ([AI bar](ai-bar.md)).

## The simple case

The user asks "move my 3pm meeting to 4pm". The bar shows a line for moving “Standup” to 16:00, with "Change" and "Skip". The user clicks "Change". The line shows "Changed" and the event has moved. A later "Undo" puts it back.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> Applied: Accept (commit)
    Proposed --> Rejected: Skip (discard)
    Applied --> Failed: server cannot apply
    Applied --> Undone: Undo
    Proposed --> Failed: record changed or gone
    Proposed --> Replaced: assistant proposes the same change again
```

### Starting

An action appears as soon as the assistant proposes it, while the run continues. Each line is a summary built from the action's arguments (for example the note's title, or an event's title and time). "Details" shows the arguments. A proposed new task shows its title as a field and its due date as a button ("add date" when it has none); a changed title or date is saved to the proposal before it is accepted. A task with a scheduled time shows the time without a field. A page edit reads "Edit “Semester plan”: + 2 sections, + 1 link, − 1 line", counting the lines the new text adds and removes. The state shows as "Added" (or the past tense of the accept button), "Skipped", "Failed", "Undone" or "Replaced" once decided, and "Not accepted" in history.

When the assistant proposes again a change to the same record, or a new page, task or event with the same title, while the earlier one in the conversation still waits, the earlier one becomes "Replaced" and only the new one can be accepted.

Two or more changes of one run share a card headed by what they do ("Add 2 tasks", or "3 changes" when they differ) with "Add all" (or the shared verb, or "Accept all" when the verbs differ) and "Skip all". The card folds to its heading when the screen already shows every waiting change in place, and the heading then ends "shown in <screen title>" (for task changes on Tasks, "shown in Tasks"). Tasks shows a change to a task on that task's card in the views, under any filter, including the Inbox filter and a project's list; the compact day cells of the Calendar view do not show it. Changes in a remote server get their own card.

### Ending at once

Leaving an action undecided changes nothing. A proposal never applies itself.

### Becoming extended

Accepting calls the server, which runs the same tool the assistant asked for. The line waits until it answers.

### While extended

- "Accept all" accepts every undecided action in the conversation that does not call a remote server. Remote-server actions must be accepted one at a time.
- Skipping one action does not affect the others.
- A write to a sealed collection is not offered for notes or events the app cannot seal. A new event in an encrypted calendar is proposed in plain and sealed by the app on this device when accepted.
- A tool the user marked "allow without asking" on a remote server runs at once and is not proposed ([models and servers](models-and-servers.md)).

### Finishing

On success the line shows "Added" or the past tense of its verb. On refusal it shows "Failed" with the reason. "Undo" appears on an applied action only. It restores the record to what was stored before, unless the record changed since: then undo is refused, to avoid overwriting newer edits. Actions from a remote server cannot be undone, because the server's change is outside Aquamarine. Undo is in the live AI bar and in [AI history](ai-history.md).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Accept | Applies one. | No effect. |
| Accept all | Applies all local undecided ones. | A failure on one does not stop the rest. Not confirmed. |
| Remote action | Accept only, no undo. | No effect. |
| Encrypted workspace | Sealed writes are not offered; events are sealed on accept. | No effect. |
| MCP client | Its writes are recorded as applied actions the user can undo in the app. | No effect. |
| Narrow window, web | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the bar; actions stay undecided. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | Actions stay in the conversation. | The accept completes on the server. |
| Switch workspace | The action belongs to the old workspace. Not confirmed. | Same. |
| Window hidden or closed | Undecided actions remain proposed. | The accept completes on the server. |
| Server unreachable | Accept fails; the line stays proposed. | An error shows. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Events cannot be sealed; accept fails. | Same. |
| Changed elsewhere | Accepting acts on current records. | Undo is refused if the record changed since. |
| Deleted elsewhere | Accept fails. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Another member cannot see, accept or undo the user's actions.

**Encryption.** See Modifiers.

**Offline and sync.** Accept and undo go straight to the server and are not queued. The changes arrive through the change feed.

**Other devices and members.** Changes are ordinary writes.

**History and undo.** See Finishing.

**Containers.** Per workspace.

**Archived and locked state.** Locked records cannot be changed by the assistant.

**Workspace folder.** The changes reach files after the next sync.

**Publishing.** Publishing a note is a proposed action and can fail with the list of broken links.

**Extensions.** Extension tools can propose writes.

**AI and MCP.** This document.

**Notifications and webhooks.** Webhooks fire when an accept is applied.

**Preferences.** No interaction.

## Edge cases

- A write to a record that changed since the proposal is applied to the current version.
- Undo of a deletion restores the record. Not confirmed for every tool.

## Open questions and verification

- Not confirmed: whether "Accept all" continues after a failure.
- Replacement matches a waiting change by record id for an update and by title for a new page, task or event, even when the fields differ; the assistant is told what it replaced and to include it.
- Kept tests: `clients/app/test/ai.test.tsx` "lets the user allow one server tool to run without asking, keeping the others asking". The card and replacement are covered by the tests listed in [AI bar](ai-bar.md#open-questions-and-verification). Server unit test `body_change_counts_added_sections_links_and_removed_lines`. Server: `ai_runs_test.rb` "reads run at once, writes wait for the user, and an accepted change can be undone"; "another member of the workspace cannot see, accept or undo a user's AI changes"; `ai_servers_test.rb` "a header server's secret stays on the server, its tools are listed, and only a tool the user allowed runs without asking".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
