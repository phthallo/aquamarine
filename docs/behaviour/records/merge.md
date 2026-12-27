# Merge two records of one person, organisation, place or project

## Summary

Two records can turn out to be one person, one organisation, one place or one project. A merge hides one of them and keeps the other, which gets what it lacked. Undo shows the hidden record again. Two records can also be marked as not the same.

Only the server has this so far. No screen, menu, shortcut, command or tool offers a merge, so nobody can make one in the app yet.

> Technical note: `GET /merges`, `POST /merges`, `POST /merges/:id/undo` and `PUT /merges/pairs` ([server routes](../../server-routes.md)), for the app's own signed-in session only. The rules are in `crates/aquamarine-core/src/identity.rs` (`merged`) and `crates/aquamarine-server/src/routes/identity.rs`.

## The simple case

"Ana B" is merged into "Ana Bell". "Ana B" leaves every list. "Ana Bell" now also has Ana B's birthday, which was empty, and her phone number next to the email address that both had. Ana B's company differs, so it stays on the hidden record. Undo brings "Ana B" back as it was and takes the birthday and the phone number off "Ana Bell".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Two
    Two --> Merged: merge (commit)
    Two --> Two: refused (discard)
    Merged --> Merged: merge the same two again
    Merged --> Apart: Undo (commit)
    Two --> Apart: not the same (commit)
    Apart --> Merged: merge (commit)
    Apart --> Two: not the same, taken back (commit)
    Merged --> [*]: delete the kept record (commit)
```

### Starting

A merge names the record to hide and the record to keep. Both must be of one kind: two people, two organisations, two places or two projects.

### Ending at once

These are refused, and nothing changes:

| The two are | Answer |
|---|---|
| one record | "A record can't be merged with itself." |
| of two kinds, also an organisation and a place | "Only two records of one kind can be merged." |
| other extension records, such as gifts | "Only people, organisations, places and projects can be merged." |
| a project and an extension record, deleted, or in another workspace | "not found" |
| archived, one or both | "An archived record can't be merged. Restore it first." |
| merged into a third one, one or both | "This record was merged into <id>. Change that one instead.", with that record's id |
| encrypted, or in a workspace whose notes are | "Records can't be merged or separated yet where data is end-to-end encrypted." |
| over a limit together | "Together they have 22 other names, and one record holds at most 20. Remove some first." |

Merging two that are already merged, in either direction, answers the merge that stands.

### Becoming extended

Cannot happen. A merge is one request.

### While extended

Cannot happen.

### Finishing

The kept record changes like this:

- An empty field gets the hidden record's value.
- A list gets the items it lacks. Case and spacing don't count for other names, nor case for an email address or a GitHub name, nor a label.
- A field that both have keeps its value. The other value stays on the hidden record, and so does the hidden record's name.
- A link from the hidden record to the kept one is not copied.
- It gets the tags of both.
- If the hidden record holds text from outside, such as a public form's answers, the kept one is marked as holding it too.

A merged project's tasks move to the kept project, done ones and subtasks included, and move in Todoist too ([integrations](../external/integrations.md)). A task that is later put in the hidden project goes to the kept one, also by Undo of an AI change from before the merge.

The hidden record stays whole. It is left out of lists, of search, of how many records use a tag, and of what the AI, MCP clients and captures are given. It can't be edited, archived or deleted. It is still read by its id, is in the workspace export and counts towards a collection's 5000 records. A hidden project's keyword stays taken.

**Undo** goes field by field. A field that nobody edited since the merge gets the value it would have without that merge: its earlier value, with what the later merges that still stand give. One that was edited since stays, and the answer names it (`left`). Tags count as one field, and a new name for a tag is no edit. The tasks that moved and are still in the kept project go back, but one that a later merge brought too goes back with that merge; `left` has "tasks" when some are elsewhere. The mark for text from outside goes when no such text can be left: not while another marked record is merged here, nor when the kept record was edited at all since the merge, as an edit can move the text to another field. Another merge or its Undo is no edit. 90 days after the merge the mark always stays, because the log of changes goes back no further. The two then count as not the same. A repeated Undo answers as the first one did.

**Not the same** is kept for the two records, in either order, whatever is edited later. It can be taken back, and a merge takes it back.

**Deleting the kept record** in Aquamarine also deletes every record merged into it and what was kept for Undo. Deleting the hidden one is refused. A kept project that is deleted in Todoist takes no other with it: see Edge cases.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| A chain | A merged into B, then B into C: both stand for C. Undoing the first merge is refused until the second is undone. | No effect. |
| Two merges into one record | Each has its own Undo, in any order. What the other one also gives stays. | No effect. |
| Encrypted collection or notes | Refused, as above. | Turning encryption on keeps a merged record hidden, encrypts it with the others, and deletes what its Undo would need. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen. No screen offers a merge. | Cannot happen. |
| Click outside | Cannot happen. | Cannot happen. |
| Navigate away | Cannot happen. | Cannot happen. |
| Switch workspace | Cannot happen. | Cannot happen. |
| Window hidden or closed | Cannot happen. | Cannot happen. |
| Server unreachable | Nothing is merged. A merge is not queued. | The same. |
| Signed out | Nothing is merged. | The same. |
| Key unavailable | Cannot happen. Encrypted records are refused. | Cannot happen. |
| Changed elsewhere | The merge and an edit wait for each other. An edit of the kept record keeps what the merge gave it. | The same. |
| Deleted elsewhere | "not found". | The same. |
| Input changes | Cannot happen. | Cannot happen. |

Either the whole merge or Undo is saved, or none of it. Two merges of the same two at once make one.

## Interactions with other systems

**Permissions.** Any member of the workspace can merge, undo and mark, and all of it counts for everyone. Tokens, extensions, runners, AI runs and MCP clients can't, and get the same refusal whether or not a record exists.

**Encryption.** Refused for now. See the [privacy model](../../privacy-model.md) for what the server keeps.

**Offline and sync.** The change feed names both records. The hidden one comes without its data and with the id it was merged into, so a device drops it. An edit of the hidden record that a device sends later is refused with that id.

**Other devices and members.** They see the change with the next sync. "Not the same" is in no feed; it is read with the merges.

**History and undo.** Activity has one entry for the merge and one for its Undo, with both records and the tasks that moved. On the hidden record it reads "merged into another or separated".

**Containers.** Both records are in one workspace. A project's tasks move with it.

**Archived and locked state.** Archived records are refused. The kept record can be archived later; the hidden ones stay hidden.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** People and Organisations and places have the records that can be merged. An extension that lists its records doesn't get hidden ones. Links in other records still hold the hidden record's id. Removing an extension keeps its records and merges, and adding it again brings both back.

**AI and MCP.** No tool merges. A tool that changes a hidden record is refused with the id of the kept one.

**Notifications and webhooks.** Each task that moves sends `task.updated`.

**Preferences.** No preference applies.

## Edge cases

- If both projects are in Todoist, the old one stays there, empty. Deleting it there does not end the merge; Undo adds it there again.
- If the kept project is deleted in Todoist, it is deleted here as any project is, but the ones merged into it are projects of their own there and are kept. Each merge into it ends: that project is shown again, as it was, with the tasks that moved with it and are still here. What was merged into that one stays merged.
- A task that is under another one in Todoist moves with that one there.
- A relationship, talk, gift, debt, mention or calendar event that names the hidden record keeps naming it, and is not shown with the kept one yet.
- A workflow condition or saved view on the hidden project no longer finds the tasks that moved.

## Open questions and verification

- Kept tests: contract cases `identity/merge-undo`, `identity/projects`, `identity/edited-then-undo`, `identity/one-of-two-undone`, `identity/ai-undo-after-merge`, `identity/outside-text`, `identity/two-at-once`, `identity/task-joins-during-merge`, `identity/edit-waits-for-merge`, `identity/chain`, `identity/deleted`, `identity/permissions`, `identity/refusals`, `identity/not-the-same`, `identity/lists-leave-out-hidden`, `identity/encrypted`, `service-sync/todoist-projects-merged` and `service-sync/todoist-merged-project-deleted-there`. Unit test in `crates/aquamarine-core/src/identity.rs`: `a_merge_fills_empty_fields_and_joins_lists_without_repeats`.
- Not confirmed: how the tasks of a large project arrive in the real Todoist, which limits requests.
