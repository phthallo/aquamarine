# Conflict copies

## Summary

A conflict copy is a new note that keeps another device's version of a note's body when this device's edit would otherwise overwrite it. The user does not start it and is not asked about it. It happens while this device sends a queued edit of a note's body: if the server's version of the note changed since this device last saw it and its body differs from this device's, the server's body is saved as a new top-level note titled "<title> (conflict copy)", and this device's body goes on the original note. No status note shows. The copy is just a note that appears in the page tree.

This document covers what the user meets: when a copy appears, what it holds, where it is, what can be done with it. The queue and sync mechanics that surround it belong to [records and sync](../foundations/records-and-sync.md). Edits to titles, tags, icons, positions and everything else that is not a note body never make a copy; the last write wins ([records and sync](../foundations/records-and-sync.md#finishing)).

A conflict copy exists on every platform. It is reached by looking in the page tree, the Pages screen, search and the palette, like any note. Nothing marks it as active; it is an ordinary note whose title ends in "(conflict copy)".

## The simple case

On the laptop the user edits "Trip plan" while offline. On the phone, the same note gets a different edit and is saved to the server. The laptop comes back online. Before sending its edit, the laptop reads the server's version, sees that the note changed and that its body is different, and saves the phone's body as a new note, "Trip plan (conflict copy)". Then it sends the laptop's body, which becomes the content of "Trip plan". The user sees a new note appear at the top level of the page tree. Nothing else moves. Opening "Trip plan" shows the laptop's text; opening the copy shows the phone's text.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Queued: body edit saved on this device
    Queued --> Check: edit reaches the front of the outbox
    Check --> Accepted: server version unchanged since read, or bodies equal
    Check --> CopyMade: server changed and bodies differ
    CopyMade --> Accepted: this device's body sent to the original
    CopyMade --> Check: send fails as unreachable (the check runs again)
    Check --> Queued: server unreachable (waits)
    Accepted --> [*]
    Check --> [*]: original refused (edit dropped, error note)
```

### Starting

There is no gesture. The trigger is a write that changes a note's body and sits in the outbox. That is any save from the page editor (it always sends the title and the body together), any edit read from the workspace folder, and an import done on this device that updates an existing note (only in an encrypted workspace, see [import and export](import-and-export.md)). Moving a note, favouriting, archiving, and edits that send only a title or only tags do not carry a body and are not checked.

Each queued body edit remembers the "updated" time of the note as this device last saw it. That time is what the check compares against.

### Ending at once

When the edit reaches the front of the outbox, this device reads the note from the server. If the server's "updated" time equals the remembered one, or the server's body is already identical to this device's body, no copy is made and the edit is sent as normal. This is the usual case. The user sees nothing.

Several edits made offline to the same note in a row do not make copies of each other. After each edit is accepted, the next queued edit of the same note takes the new server time as its starting point.

### Becoming extended

A copy is made when the server's "updated" time is different from the remembered one and the server's body is different from this device's body. This device creates the note "<server title> (conflict copy)" with the server's body. It is created directly on the server, not through the outbox.

The title uses the server's current title for the note, not the title on this device. The copy has no folder (it sits at the top level of the tree), no tags, no icon and no favorite mark, whatever the original has.

### While extended

The user can keep working. The copy is made in the middle of the same send that carries the edit, so nothing else waits on it except the writes queued behind it. If the server cannot be reached part way through, see Cancel and interrupt.

### Finishing

The edit is sent to the original note, the original takes the server's answer, and the copy joins the page tree, search and the palette at once. There is no status note, no sound and no mark on the original. A user who is not looking at the tree does not learn that a copy exists until they see it.

To resolve it, the user reads both notes, copies across what they want, and deletes the copy ("Delete" archives it, see [delete and restore a page](delete-and-restore-a-page.md)). The copy can be renamed, edited, moved and linked like any note. Editing the copy later can itself cause a conflict copy, titled "<title> (conflict copy) (conflict copy)". Two conflicts on the same note give two copies with the same title; there is no numbering.

> Technical note: the check is a separate read before the write. An edit that reaches the server between the two is not caught. Only one comparison is made per sent edit.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Edit made in the page editor | Checked. | No effect. |
| Edit made in the workspace folder | Checked like an editor edit. The copy is written to the folder as "<title> (conflict copy).md" in the top level after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)). | No effect. |
| Edit made by import | Checked only for an import done on this device (encrypted workspace). An import done by the server overwrites the body with no check. | No effect. |
| Title-only, tag-only or move edit | Not checked; the last write wins. | No effect. |
| Edit made while online and sent at once | Checked in the same way; a copy is possible when another device saved between the last sync and the send. | No effect. |
| Encrypted workspace, key on this device | Same for the user. Whether the check opens the server's sealed body is not confirmed. | No effect. |
| Encrypted workspace, note locked on this device | The editor does not allow editing a locked note, so no body edit is queued. | No effect. |
| Member (not owner) | Same as owner. | No effect. |
| Published note | Same. The public page keeps its snapshot. A conflict copy itself can never be published. | No effect. |
| Narrow window, web app, desktop app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen. No part of the check takes input. Cancelling an edit in the editor belongs to the page editor. | Cannot happen. |
| Click outside | Cannot happen. | Cannot happen. |
| Navigate away | No effect. The edit is already queued; the check runs in the background. | No effect. The copy is still made. |
| Switch workspace | The queued edit is lost with the outbox ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)), so no copy is made and the edit never reaches the server. | The send stops. If the copy was already created, it stays on the server in the old workspace and the edit is lost. Not confirmed. |
| Window hidden or closed | The edit stays in the outbox and is checked the next time it is sent, so a copy can appear on the next start. | If the window closes after the copy was made and before the edit was accepted, the next start runs the check again and makes a second copy. |
| Server unreachable | The check waits. Nothing is made and the status shows "Offline · N waiting". | If the copy was made and the send of the edit then fails as unreachable, the edit stays at the front of the outbox and the check runs again when the server is back, which makes another copy with the same title. |
| Signed out | The outbox is lost; no copy. | Same. |
| Key unavailable | A locked note cannot be edited, so no body edit exists. | Cannot happen. |
| Changed elsewhere | This is the trigger. Another device changing the note after this device read it is what makes a copy. | A newer change on the server while the check runs: only the version the check read is copied. |
| Deleted elsewhere | If the note was archived elsewhere, the check reads it and a copy of its body can still be made. If it no longer exists, the read fails, the edit is refused and dropped, and an error note shows. Not confirmed. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the user is left with the original note holding this device's body (or, when the edit was lost, the server's) and zero, one or, in the failure case, two copies.

## Interactions with other systems

**Permissions.** Any member who can edit a page can cause a copy. An API token with a scope that writes pages does not run this check; it belongs to the app's own send. See [records and sync](../foundations/records-and-sync.md).

**Encryption.** The copy is created with the same call the app uses for any new note, so in an encrypted workspace it is sealed like any other note. Whether the server's body is readable to the check on this device is not confirmed.

**Offline and sync.** The copy is only possible when sending. While offline the user never sees one. It can appear after a long offline stretch, when the edit is finally sent, or up to 30 seconds after an online edit, if another device saved in between.

**Other devices and members.** The copy is a normal new note, so every device and member sees it after the next sync.

**History and undo.** No undo. The server's older body survives only in the copy.

**Containers.** The copy is always at the top level, never in the original's folder or section.

**Archived and locked state.** A copy of an archived note is made at the top level as an active note. A locked note cannot make one.

**Workspace folder.** On the desktop app, the copy is written as a new file, "<title> (conflict copy).md". A body edit made to a file in the folder goes through the same check.

**Publishing.** A note whose title ends in "(conflict copy)" cannot be published; the server refuses with "A conflict copy cannot be published." This is decided by the title text, so a note renamed to end that way cannot be published either. See [publishing](publishing.md).

**Extensions.** Extensions read the copy like any other note.

**AI and MCP.** AI and MCP writes go to the server directly and do not run this check. They can overwrite a body without a copy.

**Notifications and webhooks.** Creating the copy fires no webhook (only page updates do). The update to the original fires `page.updated`.

**Preferences.** No interaction.

## Edge cases

- **The check compares the "updated" time, not the body history.** If another device changed only the note's title, tags, folder or favorite mark, its "updated" time still moves. If this device then sends a body edit based on the older time, and the bodies differ (they do, since this device is editing), a copy of the server's body is made even though that body is the same text this device started from. The copy holds nothing lost.
- **Typing while a change arrives.** A change from another device arriving in the change feed replaces this device's copy of the note. If the user was typing at that moment and the edit is saved afterwards, the edit is based on the newer time, so no copy is made and the other device's change is overwritten. See the page editor for how external changes reach an open editor.
- **Two copies of one conflict.** If the first send fails after the copy was made, the next send makes a second copy.
- **Copy of a copy.** Titles stack: "Plan (conflict copy) (conflict copy)".
- **Same body.** If both bodies are identical there is no copy even when the times differ.
- **A note created on this device and edited before the create was sent** takes the server's time once the create is accepted, so its edits are compared against that and make no copy.

## Open questions and verification

- **Looks like a bug: copy made when only metadata changed elsewhere.** The check uses the server's "updated" time. A title, tag, folder or favorite change by another device makes a copy of an unchanged body (`clients/app/src/store.ts` conflict check in the send of `page.update`). Nothing is lost; the cost is a stray note.
- **Looks like a bug: a second copy after a failed send.** The copy is created and then the edit is sent; if the second call fails as unreachable, the retry repeats the check and makes another copy.
- **Looks like a bug: no copy when the change arrived first.** A change fetched by sync while the user is typing in the editor is overwritten by the next save with no copy, because the save is based on the newer time.
- **Not confirmed.** Whether the check works on sealed bodies; what happens when the note is deleted on the server between the edit and the send; whether a copy is made when a body edit is sent after the page was archived elsewhere.
- **Product call.** Whether the user should be told that a copy was made, for example with a status note.
- Kept tests: `clients/app/test/store.test.js` "keeps a note edited elsewhere as a conflict copy when this device's edit flushes"; "makes no conflict copy for edits that only this device made while offline". No kept test covers the failure cases above, the copy's title when it is copied again, or the refusal to publish a copy (`app/models/publication.rb`).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
