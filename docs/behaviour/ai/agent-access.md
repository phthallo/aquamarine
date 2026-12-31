# An agent asks for access

## Summary

An outside agent ([MCP server](../external/mcp-server.md)) that may not do what its work needs can ask the member who connected it. The member answers in Needs you, or in the project's channel, with "Don't allow", "Allow for 1 hour" or "Always allow". A yes is for one area: the tasks or the notes of one project, or the calendar. It is kept apart from the token's own [level and exceptions](../external/api-tokens.md), and nothing but the tools named below knows of it.

## The simple case

Claude Code may read everything. It needs to fill in a rota, so it calls `access_request` with the area tasks, the level change, the project Bake sale and a reason. Needs you gets the card "Claude Code wants to change tasks in Bake sale". The member presses "Allow for 1 hour". The line "Claude Code can change tasks in Bake sale until 11:42" has "Access settings" and "Undo". The agent's next call says that it may, and until when. At 11:42 it may no longer.

## Asking

`access_request` is listed for every token. It takes `area` (tasks, notes, calendar), `level` (read, suggest, change, delete), `project` (an id or an exact name, for tasks and notes), `items` (the events to delete, at most 20) and `reason` (at most 300 characters, on one line).

- It opens nothing. The answer says that the request waits. The outcome comes once, after the answer to the agent's next call of any tool, and it ends a `channel_wait`. Asking again tells it too.
- What waits stays as it was first asked. Asked for again, with other words or another level, it says that the first still waits.
- One token can have 8 requests waiting and make 20 new ones an hour. A request waits for 7 days.
- After a no the agent can't ask for that area of that project again, at any level, until the member lets it.
- A token that can't read projects is answered the same whether a project of that name exists or not.
- It can't ask to message or invite people, or to change settings or access. There is no area for these.
- These can't ask: a token that carries keys, an extension's, and one that another token made. A token without a scope list has all access already.
- Notes and events that are end-to-end encrypted can't be asked for. Tasks can.

## What a yes covers

| Area | Reaches | Read | Suggest and change |
|---|---|---|---|
| Tasks of a project | The tasks that are in it now. A subtask only with the task it is under | `tasks_list`, `tasks_get`, `search` | `tasks_create`, `tasks_update`, `tasks_complete`, `tasks_reopen` |
| Notes of a project | The project's own note as it was when the agent asked, and the pages under it. Not canvases, nor a note that a task links | `notes_list`, `notes_get`, `search` | `notes_create`, `notes_update`, `notes_append`, `notes_upsert`, `notes_replace_section` |
| Calendar | All events | `events_list` | `events_create`, `events_update`, except of an event that stands for a task or an extension's record |

- A task that is moved out of the project is out of reach at once, and one that a person moves in is within it. The agent can move none in or out. A task that it adds names the project or a task in it.
- A write can't name a person, a tag, a linked record, or a note or task outside the project. It can't change the repeat or the skipped days of an event that exists, as that deletes days.
- Answers leave out the ids and links of what lies outside.
- A task with a subtask in another project can't be finished with it.
- On Suggest a write waits as any [suggestion](proposed-actions.md) does. On Change the [limit of 20 changes](../external/mcp-server.md#many-changes) holds.
- Everything else refuses the token as before: the REST API, `/changes`, resources, attachments, the export, channels and claims.
- A workflow that such a write starts reaches only what the token itself does.

It counts only while the project is there, not archived and not merged into another, the project's note is the same, and the notes or the calendar are not encrypted. A renamed project is still the same one. Signing the agent out, removing the member from the workspace and deleting the project delete it for good.

## Deleting events

The card lists the events with their times, all ticked, with "Keep both" and "Delete 2 events". Only the ticked ones are deleted, as changes of that agent, so they are listed under "Changes they made" too. Undo puts them back and the card waits again. When an event changed since the agent asked, nothing is deleted and the card shows it as it is now. The agent can't ask again to delete an event that was kept. It must be able to read the calendar to ask. No tool deletes a task or a note.

## The card

- One card for each agent, however much it asks for. With several requests it says "Codex asks for 4 things" and has a row with a tick for each, none ticked. "Don't allow any" is a no to all of them.
- With one request it says what the agent could do and what it still can't. Both come from the server. The reason stands under "Claude Code wrote", in quotation marks, as plain text. Quotation marks in it show as simple ones.
- Names of projects and events show without line breaks and without characters that can't be seen or that turn the text around.
- An answer holds only for what the card showed. If a request or its project's name changed since, it is refused and the card shows it as it is now. Two answers at once: the first stands.
- "Tomorrow" puts it off. Asking again doesn't bring it back. There is no notification, as for every card.
- Undo takes the access back, and the request waits again.

In the project's channel the same card stands where it was asked, for every member. Only the member who connected the agent has the buttons; the others see "Waiting for Maya". For a day it then says what was answered, and by whom.

## Settings

Each answer is a row under the agent in Settings, Sign-in and devices, and counts as an exception:

- "Always allowed since 31 Dec", with the levels above the connection's own, and a cross that ends it.
- "Change, until 11:42", with "End now".
- "You said no on 30 Dec", with "Let it ask again".

Each has Undo in the note that follows.

## Interactions with other systems

**Permissions.** Only the app's own session of that member answers, undoes or changes it. A token can't, also one with full access.

**Encryption.** See above. The names of projects, the reason and the titles of the events to delete are plaintext on the server ([privacy model](../../privacy-model.md)).

**Offline and sync.** Answering needs a connection. The hour is the server's.

**Other devices and members.** The card goes from every open window at once.

## Open questions and verification

- What a project's notes are, if projects get folders.
- `aq wait` is not woken by an answer; the agent hears it with its next MCP call.
- Kept tests: the contract cases `agent-asks/*` in `crates/aquamarine-contract/tests/cases/agent_asks.rs`.
