# Change marks

## Summary

When the member's own agents, workflows or MCP clients change a note, the note shows a small mark beside each block that changed. A mark opens a popover that says who changed it, when and what was done, and offers "Undo". A suggestion (a proposed change still waiting) gets a hollow mark with "Add" and "Dismiss". A "Changes" button in the note's toolbar counts the changes the member has not seen yet and steps through them. On a note too narrow for marks, the same button opens a list. The Notes tree shows a dot after the title of a note that has unseen changes. The same writers' saves also follow edit etiquette: a write to a record the member has open, or has just edited, waits and is saved later (see [proposed actions](proposed-actions.md#edit-etiquette)).

Marked writers are changes made for the member by their own agents, workflows and MCP clients, and by unattended AI runs: any run that is a workflow run, is marked unattended, or came from an MCP client. Changes by other members are not marked (open question). Only notes get block marks. Tasks and events follow edit etiquette but have no marks. A change waiting on an entry in a person's log shows on the entry itself ([proposed actions](proposed-actions.md)).

It lives in the note's right margin (wide note), in the note's toolbar (the "Changes" button), in a sheet (narrow note) and in the Notes tree (the dot). Alt+C presses the button. It works in the rich editor, the source editor and reading view.

## The simple case

A workflow adds a paragraph to the member's note while the member is elsewhere. The Notes tree shows a teal dot after the note's title. The member opens the note on a wide window. A 7 px teal filled dot shows in the margin beside the new paragraph, and the toolbar shows a history icon with "1". The member hovers the block: it takes a light teal tint and the added words get a dotted underline. The member clicks the dot. The popover reads the workflow's name, the time, what the workflow did, and "Undo". The member clicks "Undo", sees "Undone", and the paragraph is gone. Opening the mark counted the change as seen, so the count in the toolbar went away.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Hidden: note shown
    Hidden --> Shown: Changes button, Alt+C, hover or cursor in a marked block
    Shown --> Popover: click a mark, Changes button
    Popover --> Popover: J, K, previous, next
    Popover --> Undone: Undo (commit)
    Popover --> Added: Add (commit)
    Popover --> Dismissed: Dismiss (discard)
    Popover --> Shown: Escape
    Hidden --> Sheet: narrow note, Changes button
    Sheet --> Hidden: tap a row
    Sheet --> Undone: Undo all (commit)
```

### Starting

Marks need the note's own right margin, beside the text, to be at least 48 px wide. Below that, the note is narrow (tiles, phones, narrow windows) and uses the sheet instead.

On a wide note there is one 7 px mark for each changed block, in the writer's hue: violet for agents and the AI, teal for workflows, blue for MCP clients. A filled dot is a change made. A hollow diamond is a suggestion. The diamond of a suggestion the member has seen is fainter. Each mark is a 24 px button. A line with a [suggestion made while writing](note-suggestions.md) has that suggestion's dot nearest the text, and the mark stands to the right of it.

Nothing shows in the text at rest. Hovering a block, or putting the cursor in it, tints the block lightly in the writer's hue and draws a dotted underline under the words the changes added. The document is never changed by the marks: the underlines use the browser's CSS highlights, and they behave the same in the rich editor, the source editor and reading view.

Where several changes edited the same note, each change's words are worked out against the note as the next change found it, so words a later change added are not put down to an earlier one. Where the server cannot read a change's earlier text (an encrypted note), the change is marked on the note's first block. A suggestion sits on the line it names, otherwise on the last block. If the member edits a marked block again, the mark stays on it.

A change that lands while the note is open and on screen flashes its block once, for 1.2 s. Edit etiquette makes this rare: an unattended write waits while the note is open and in use, so it lands only once the member has left the app alone for 5 minutes with the note open, or from a run that is not unattended. With reduced motion or motion turned off there is no flash. On an e-ink display the marks, the tint and the popover use ink borders and outlines and no hue.

The "Changes" button is a small icon button in the note's toolbar: a history icon and the count of unseen changes. It is absent when there are none, but stays while the list or popover is open. Screen readers hear "N unseen change(s)". The tooltip reads "Changes (Alt+C)", and Alt+C presses it.

### Ending at once

Looking at the note changes nothing. Marks stay where they are until the member opens the button or a mark.

### Becoming extended

On a wide note, pressing the button shows every marked block's detail and opens the first popover. Clicking a mark opens that mark's popover. The popover is a dialog beside the mark, in the margin when the margin has room for its 248 px, otherwise under the block, so the block stays readable. It shows the writer's name, the time (in the member's time format), what was done (the action summary, in the past tense for a change: "Added to “Spring hackathon”"), and "1 of N" with previous and next buttons. A change has "Undo". A suggestion has "Add" and "Dismiss".

On a narrow note, the button opens a sheet (a bottom sheet below 1100 px wide) titled "N changes". Each row shows the writer's dot, the writer's name and what was done, and the start of the block the change touched.

### While extended

While marks are shown or a popover is open, J and K step to the next and previous mark. They do nothing while the member is typing in the editor. Previous and next in the popover do the same.

In the sheet, tapping a row closes the sheet, scrolls to the block and flashes it.

Opening the button or any mark counts the note's changes as seen for this member (`POST /records/page/{id}/seen`). The marks already shown stay while the note stays open, so the member can go on stepping through them; the next time the note opens, seen changes have no marks and only waiting suggestions stay. History keeps everything: note history and Activity still list every change.

### Finishing

- "Undo" undoes that change. First it undoes, newest first and in one transaction, the applied changes that depend on it. The notice reads "Undone", or "Undid N changes" when others went with it.
- "Add" accepts a suggestion and the notice reads "Added". "Dismiss" discards it and the notice reads "Dismissed".
- In the sheet, "Undo all" undoes every applied change, newest first, in one transaction.
- Escape closes the popover and returns focus to the mark.

### The Notes tree dot

A note with unseen changes from the last 30 days shows a 7 px dot in the writer's hue after its title in the Notes tree. Screen readers hear "Unseen changes". The app fetches the dots when the tree shows, when the window comes back, and once a minute while the tree is visible. On e-ink the dot is an ink ring.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Writer | Hue: violet (agent, AI), teal (workflow), blue (MCP client). | No effect. |
| Change or suggestion | Filled dot or hollow diamond; "Undo" or "Add" and "Dismiss". | A seen suggestion's diamond turns fainter. |
| Wide or narrow note | Margin of 48 px or more: marks and popover. Less: the button opens the sheet. | Resizing the window switches between them. |
| Sheet width | Bottom sheet below 1100 px wide. | No effect. |
| Reduced motion, motion off | No flash. | No effect. |
| E-ink | Ink borders and outlines, no hue. | No effect. |
| Encrypted note | Changes the server cannot read are marked on the first block. | No effect. |
| Alt, J, K | Alt+C presses the button; J and K step while marks are shown or a popover is open and the member is not typing. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Nothing to close. | Closes the popover and returns focus to the mark. The sheet closes. |
| Click outside | No effect. | A press outside the popover, the marks and the button closes the popover. The sheet closes as any sheet does. |
| Navigate away | The marks go with the screen. Nothing is marked seen. | A popover or sheet closes. Changes opened before leaving stay seen. An "Undo" already sent completes on the server. |
| Switch workspace | Same as navigate away. | Same. |
| Window hidden or closed | Nothing changes. On return the tree dots are fetched again. | An "Undo" already sent completes on the server. |
| Server unreachable | Marks already loaded stay shown. | "Undo", "Add", "Dismiss" and "Undo all" fail and show an error. The "seen" report is not queued; a failed one is sent again the next time the member opens the button or a mark. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | The note is locked and shows no marks. | Same. |
| Changed elsewhere | A change that arrives while the note is open adds a mark, flashes its block, and raises the button's count. | An "Undo" of a change that others depend on undoes those first. |
| Deleted elsewhere | The note goes; its marks go. | "Undo" fails if the note is gone. |
| Input changes | No effect. | No effect. |

The member is left with the note as it was before the action, or, after "Undo", "Add" or "Dismiss", with the change settled and its mark gone.

## Interactions with other systems

**Permissions.** Marks and "Undo" belong to the member whose agents, workflows or MCP clients made the change. Only that member sees them. The seen state is per member.

**Encryption.** The server cannot read an encrypted note's earlier text, so a change there is marked on the note's first block. Changes the app applies itself to encrypted notes happen on the device and are not covered (open question).

**Offline and sync.** Marks and counts come from the server. "Undo", "Add", "Dismiss" and the seen report go straight to the server and are not queued.

**Other devices and members.** Seen state is shared across the member's devices, so opening a mark on one device clears the count on another. Changes by other members are not marked (open question).

**History and undo.** History keeps every change, marked or seen: note history and [Activity](../shell/activity.md). "Undo" works as in [proposed actions](proposed-actions.md) and undoes dependent applied changes first.

**Containers.** Marks belong to one note. The tree dot shows on the note's row in whichever folder or section holds it.

**Archived and locked state.** An archived note shows its marks like any other. An encrypted note whose keys have not loaded shows no text, so it has no marks, but the changes button and its sheet still work.

**Workspace folder.** Marks are not written to the folder. The changes reach files as any note change does.

**Publishing.** Marks are not part of a published page.

**Extensions.** No interaction.

**AI and MCP.** This document. Agents, the AI, workflows and MCP clients are the writers. Waiting writes under edit etiquette are saved later and then get a mark like any other change ([proposed actions](proposed-actions.md#edit-etiquette)). A suggestion is the hollow-diamond form of a [proposed action](proposed-actions.md). An open change-mark popover keeps its place on a wide window. [Anchored AI cards](ai-bar.md) step down past it, and a card's line to a block that has a mark ends at the mark instead of the block's edge.

**Notifications and webhooks.** The Notes tree dot and the toolbar count are the notice. No separate notification is sent.

**Preferences.** The member's time format sets the popover's time. Reduced motion and the motion setting turn the flash off. The e-ink theme changes the marks to ink.

## Edge cases

- A change whose block the member deleted afterwards has no block to sit on, so its mark goes on the note's first block.
- A seen suggestion keeps a fainter diamond until it is added or dismissed.
- On a wide note, the button disappears when only a seen suggestion is left, though the diamond stays in the margin. A narrow note has no margin, so its button stays while a suggestion waits.
- A narrow note has no marks, tint or underline. The sheet is the only view.
- The tree dot counts only changes from the last 30 days.
- A note with no wide margin, no unseen changes and no waiting suggestion has no button.
- Tasks and events changed by agents have no marks. `notes_create` makes a new note and gets no block marks.

## Open questions and verification

- Changes by other members are not marked. Whether they should be is open.
- Changes the app applies itself to encrypted notes happen on the device and are not covered.
- `notes_append` by date is not covered by edit etiquette.
- Contract cases in `crates/aquamarine-contract/tests/cases/marks.rs`: `marks/an-open-note-holds-an-agents-write`, `marks/a-note-changed-while-held-gets-a-proposal`, `marks/a-locked-note-waits-for-the-other-run`, `marks/a-finished-run-leaves-the-note-to-the-next`, `marks/a-later-step-waits-for-an-open-note`. Server unit tests in `crates/aquamarine-server/src/routes/ai/etiquette.rs`.
- Vitest `clients/app/test/change_marks.test.ts`: block reading, added words, attribution across two changes, suggestions and encrypted-note changes. `clients/app/test/note_marks.test.tsx`: the button's count and list on a narrow note, seen on open, "Undo all" newest first, and the button kept while a seen suggestion waits.
- Not covered by tests: the wide-margin marks, the popover and J and K (they need real layout and were checked with drive screenshots), the tree dot, the viewing report, and an anchored AI card stepping past an open popover (the drive run only produced a free card, which sat clear of the popover).
- Main code: `crates/aquamarine-server/src/routes/ai/etiquette.rs`, `crates/aquamarine-server/src/routes/marks.rs`, migration `20261219110000_create_change_marks.sql`, `clients/app/src/editor/marks.ts`, `clients/app/src/screens/note_marks.tsx`, `note_marks_load.ts`, the tree dot in `clients/app/src/screens/page_tree.tsx`.

Checked in the running product with drive screenshots at 1280 light, 768 dark and 390 (2026-12-19).
