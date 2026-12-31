# Conflict copies

## Summary

A conflict copy is a new note that keeps text that would otherwise be lost. It is made in two cases. The user does not start either and is not asked about them.

- **Another device changed the note.** This device sends a queued edit of a note's body. If the server's body differs both from the body this edit started from and from the body being sent, the app merges the two. When both sides changed the same text and they cannot be merged, the server's body is saved as a new top-level note titled "<title> (conflict copy)", and this device's body goes on the original note.
- **The server refused the edit.** The typed body is saved as a new top-level note titled "<title> (conflict copy)" before the original goes back to the server's version.

The original note then shows a notice with an "Open conflict copy" button. The copy is an ordinary note in the page tree.

This document covers what the user meets: when a copy appears, what it holds, where it is, what can be done with it. The queue and sync mechanics that surround it belong to [records and sync](../foundations/records-and-sync.md). Edits to titles, tags, icons, positions and everything else that is not a note body never make a copy; the last write wins ([records and sync](../foundations/records-and-sync.md#finishing)).

A conflict copy exists on every platform. It is reached by looking in the page tree, the Notes screen, search and the palette, like any note, and from the notice on the original. It is an ordinary note whose title ends in "(conflict copy)".

## The simple case

On the laptop the user edits "Trip plan" while offline. On the phone, the same sentence gets a different edit and is saved to the server. The laptop comes back online. Before sending its edit, the laptop reads the server's version, sees that both changed the same words, and saves the phone's body as a new note, "Trip plan (conflict copy)". Then it sends the laptop's body, which becomes the content of "Trip plan". A new note appears at the top level of the page tree. In "Trip plan" a notice reads "Conflict copy Another device changed this note at the same time. Its version was kept as “Trip plan (conflict copy)”." with the button "Open conflict copy". Opening "Trip plan" shows the laptop's text; opening the copy shows the phone's text.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Queued: body edit saved on this device
    Queued --> Check: edit reaches the front of the outbox
    Check --> Accepted: server body equals the edit's start body or the body sent
    Check --> Accepted: server body differs from both and the edits merge
    Check --> CopyMade: server body differs from both and the edits overlap
    CopyMade --> Accepted: this device's body sent to the original
    CopyMade --> Check: send fails as unreachable (no second copy)
    Check --> Queued: server unreachable (waits)
    Accepted --> [*]
    Queued --> RefusedCopy: server refuses the edit
    RefusedCopy --> [*]: typed text kept as a copy, note put back
```

### Starting

There is no gesture. The trigger is a write that changes a note's body and sits in the outbox. That is any save from the page editor (it sends the title and the body together, and only the parts that changed), any edit read from the workspace folder, and an import done on this device that updates an existing note (only in an encrypted workspace, see [import and export](import-and-export.md)). Moving a note, favoriting, archiving, and edits that send only a title or only tags do not carry a body and are not checked.

Each queued body edit remembers the body it started from (the editor passes the body it began editing from, so a change that arrived by sync while the user typed still counts) and the server's "updated" time for the note. The server refuses a write whose remembered time is older than the note's, with the note as it is now, and the app then makes its comparison.

### Ending at once

When the edit reaches the front of the outbox, the app compares the server's body with the remembered one and with the body being sent. If the server's body equals either, no copy is made and the edit is sent as normal. This is the usual case. The user sees nothing. A change by another device to only the title, tags, folder or favorite mark makes no copy, because the body is unchanged.

Several edits made offline to the same note in a row do not make copies of each other. After each edit is accepted, the next queued edit of the same note takes the sent body and the new server time as its starting point.

When the server's body differs from both, the app merges the two edits, with the remembered body as the text both started from. Lines that only one side changed are taken from that side. So is a paragraph that one side added right above or below a line of which the other changed only words. When both changed the same line, its words are merged in the same way, so a sentence added at the start of a paragraph here and one added at its end elsewhere both stay in the note. The merged body is sent, and no copy is made.

In a daily note, when the server's side only gained Journal entries, each goes into this device's Journal section at its time. Two devices that each start the day's Journal therefore end with one section.

### Becoming extended

A copy is made when the server's body differs from the remembered body and from the body being sent, and the two edits cannot be merged. They cannot be merged when:

- both sides changed the same words, words next to each other, or the same link or code span, or added words in the same place. At least one unchanged word must be between two edits to a line;
- both sides changed the same words of a line in the same way while the rest of that line differs. A sentence both moved would otherwise appear twice;
- one side deleted, split or joined a line that the other changed, or both added different lines in one place;
- both sides changed the same line of a table, a code block or the note's frontmatter;
- the changed line has no spaces between words, as in Chinese or Japanese, because the whole line then counts as one word;
- the two texts are too far apart to compare quickly.

This device creates the note "<server title> (conflict copy)" with the server's body. It is created directly on the server, not through the outbox, with a fixed identity so a retry does not make a second one.

The title uses the server's current title for the note, not the title on this device. The copy has no folder (it sits at the top level of the tree), no tags, no icon and no favorite mark, whatever the original has. The copy of a draft the assistant made is an ordinary note, not a draft: it holds text someone wrote, and has no Keep or Discard.

### While extended

The user can keep working. The copy is made in the middle of the same send that carries the edit, so nothing else waits on it except the writes queued behind it. If the server cannot be reached part way through, the edit stays at the front of the outbox and is based on the server's body from then on, so the retry makes no second copy.

### Finishing

The edit is sent to the original note, the original takes the server's answer, and the copy joins the page tree, search and the palette at once. When the note is open, or opened later, it shows the notice "Conflict copy: Another device changed this note at the same time. Its version was kept as “<copy title>”." with "Open conflict copy". The notice names the copy that matches the note's current title, so a copy made before a rename is not found. With several copies the notice offers the first the device finds. The notice goes away when the copy is deleted or renamed.

**Refused edit.** If the server refuses a body edit for any reason except a missing key (for example "Body is too long"), the app puts the note back to the server's version and keeps the typed text as a new top-level note titled "<title> (conflict copy)", with an error note saying why the edit was refused. A timeout or a rate limit refuses nothing: the edit stays queued. In an encrypted workspace, a body edit that leaves the title out is refused the same way, with "Not saved: this note's current version could not be opened on this device.", when the note as the server has it now cannot be opened here, since its title would be sealed blank.

To resolve a copy, the user reads both notes, copies across what they want, and archives the copy ([delete and restore a page](delete-and-restore-a-page.md)). The copy can be renamed, edited, moved and linked like any note. A note whose title ends in "(conflict copy)" cannot be published. Editing the copy later can itself cause a conflict copy, titled "<title> (conflict copy) (conflict copy)". Two conflicts on the same note give two copies with the same title; there is no numbering.

> Technical note: the check reads the note when the server answers 409 to the edit's `base_updated_at`, or reads it first when the edit has no remembered time. An edit that reaches the server between the read and the write is refused again and checked again, up to two more times.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Edit made in the page editor | Checked. | No effect. |
| Edit made in the workspace folder | Checked like an editor edit. The copy is written to the folder as "<title> (conflict copy).md" in the top level after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)). | No effect. |
| Edit made by import | Checked only for an import done on this device (encrypted workspace). An import done by the server never changes an existing body; a different one is added as an "(imported)" copy. | No effect. |
| Title-only, tag-only or move edit | Not checked; the last write wins. | No effect. |
| Canvas | No copy. The two versions are merged card by card on this device, also in an encrypted workspace. A card, connection or pen stroke changed on one side keeps that side's version. A card changed on both sides takes this device's change for each field both changed; when both changed its text, this device's text stays and the other device's text is added as a new text card to its right. A card deleted on one side and changed on the other is kept. A connection whose card is gone is dropped. The other device's order is kept, with this device's new cards on top. A copy, as a canvas, is made only when one of the versions cannot be read as a canvas. | No effect. |
| Edit made while online and sent at once | Checked in the same way; a copy is possible when another device saved between the last sync and the send. | No effect. |
| Encrypted workspace, key on this device | Same for the user. The app opens the server's sealed body with the key before comparing. | No effect. |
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
| Switch workspace | The queued edit stays in its workspace's outbox ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)) and is checked and sent when the user returns to that workspace. | The send stops. If the copy was already created, it stays on the server and the edit is sent on return. Not confirmed. |
| Window hidden or closed | The edit stays in the outbox and is checked the next time it is sent, so a copy can appear on the next start. | If the window closes after the copy was made and before the edit was accepted, the next start runs the check again; the copy's fixed identity stops a second one. Not confirmed across a restart. |
| Server unreachable | The check waits. Nothing is made and the status shows "Offline, N changes waiting". | If the copy was made and the send of the edit then fails as unreachable, the edit stays at the front of the outbox, based on the server's body, and the retry makes no second copy. |
| Signed out | The outbox is kept for the same person's next sign-in; no copy until then. | Same. |
| Key unavailable | A locked note cannot be edited, so no body edit exists. | Cannot happen. |
| Changed elsewhere | This is the trigger. Another device changing the same text after this device read it is what makes a copy. | A newer change on the server while the check runs: only the version the check read is copied. |
| Deleted elsewhere | If the note was archived elsewhere, the check reads it and a copy of its body can still be made. If it no longer exists, the read fails, the edit is refused and dropped, and an error note shows. Not confirmed. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the user is left with the original note holding this device's body (or, when the edit was lost, the server's) and zero, one or, in the failure case, two copies.

## Interactions with other systems

**Permissions.** Any member who can edit a page can cause a copy. An API token with a scope that writes pages does not run this check; it belongs to the app's own send. See [records and sync](../foundations/records-and-sync.md).

**Encryption.** The copy is created with the same call the app uses for any new note, so in an encrypted workspace it is sealed like any other note. The check opens the server's body with this device's key first.

**Offline and sync.** The copy is only possible when sending. While offline the user never sees one. It can appear after a long offline stretch, when the edit is finally sent, or up to 30 seconds after an online edit, if another device saved in between.

**Other devices and members.** The copy is a normal new note, so every device and member sees it after the next sync.

**History and undo.** No undo. The server's older body survives only in the copy.

**Containers.** The copy is always at the top level, never in the original's folder or section.

**Archived and locked state.** A copy of an archived note is made at the top level as an active note. A locked note cannot make one.

**Workspace folder.** On the desktop app, the copy is written as a new file, "<title> (conflict copy).md". A body edit made to a file in the folder goes through the same check.

**Publishing.** A note whose title ends in "(conflict copy)" cannot be published; the server refuses with "A conflict copy cannot be published." This is decided by the title text, so a note renamed to end that way cannot be published either. See [publishing](publishing.md).

**Extensions.** Extensions read the copy like any other note.

**AI and MCP.** AI and MCP writes go to the server directly and do not run this check. They can overwrite a body without a copy.

**Notifications and webhooks.** Creating the copy fires `page.created`. The update to the original fires `page.updated`.

**Preferences.** No interaction.

## Edge cases

- **The comparison is on bodies.** A title, tag, folder or favorite change by another device makes no copy. Only a different server body does.
- **Typing while a change arrives.** A body from another device that arrives by sync while the user is typing is not shown in the editor. When the edit is saved, it is merged from the body the user started from. When the two edits overlap, the other device's body is kept as a copy and the typed text goes on the original.
- **Copy of a copy.** Titles stack: "Plan (conflict copy) (conflict copy)".
- **Same body.** If the server's body equals the edit's start body or the sent body, there is no copy even when the times differ.
- **A note created on this device and edited before the create was sent** takes the server's time once the create is accepted, so its edits are compared against that and make no copy.
- **A copy refused in turn** (for example one too large for the server) stays on this device as a draft marked "Not saved", like any refused note ([records and sync](../foundations/records-and-sync.md)).

## Open questions and verification

- **Not confirmed.** What happens when the note is deleted on the server between the edit and the send; whether a copy is made when a body edit is sent after the page was archived elsewhere; whether the fixed identity prevents a second copy across an app restart.
- **Product call.** Whether the notice on the original should also be a status note when the copy is made.
- Kept tests: `clients/app/test/store.test.js` "keeps a note edited elsewhere as a conflict copy when this device's edit flushes"; "makes no conflict copy for edits that only this device made while offline"; "makes no conflict copy when only the note's title or tags changed elsewhere"; "makes one conflict copy when the edit's send fails after the copy was made"; "keeps the text of a refused note edit as a conflict copy before putting the note back". `clients/app/test/pages.test.tsx`: "keeps a body that arrives from another device mid-edit as a conflict copy"; "shows a note's newest conflict copy and opens it". `clients/app/test/text_merge.test.ts`: the tables "mergeLines" and "mergeWords"; "keeps both people's sentences when they added them to one paragraph". No kept test covers the refusal to publish a copy (`crates/aquamarine-server/src/routes/pages/publications.rs`).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
