# Change marks

## Summary

When the member's own agents, workflows or MCP clients change a note, a "Changes" button shows in the note's toolbar, with a dot while there are changes the member has not seen. The text itself shows nothing until the member presses the button. Then each block that changed has a small mark beside it. A mark opens a popover that says who changed it, when and what was done, and offers "Undo". A suggestion (a proposed change still waiting) has a hollow mark with "Add" and "Dismiss", which always shows. On a note too narrow for marks, the same button opens a list. The Notes tree shows a dot after the title of a note that has unseen changes. The same writers' saves also follow edit etiquette: a write to a record the member has open, or has just edited, waits and is saved later (see [proposed actions](proposed-actions.md#edit-etiquette)).

When the member [edits the note with an agent](agents.md#edit-with-an-agent), the marks of its changes show from the first one, without a press of the button.

Marked writers are changes made for the member by their own agents, workflows and MCP clients, and by unattended AI runs: any run that is a workflow run, is marked unattended, or came from an MCP client. Changes by other members are not marked (open question). Only notes get block marks. Tasks and events follow edit etiquette but have no marks. A change waiting on an entry in a person's log shows on the entry itself ([proposed actions](proposed-actions.md)).

It lives in the note's right margin (wide note), in the note's toolbar (the "Changes" button), in a sheet (narrow note) and in the Notes tree (the dot). Alt+C presses the button. It works in the rich editor, the source editor and reading view.

## The simple case

A workflow adds a paragraph to the member's note while the member is elsewhere. The Notes tree shows a teal dot after the note's title. The member opens the note on a wide window. The note's toolbar shows a history icon with a dot. The member presses it. A 7 px teal filled dot shows in the margin beside the new paragraph, the paragraph takes a light teal tint, and the added words get a dotted underline. The popover beside it reads the workflow's name, the time, what the workflow did, and "Undo". The dot in the toolbar goes away, because the change now counts as seen. The member clicks "Undo", sees "Undone", and the paragraph is gone.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Hidden: note shown
    Hidden --> Popover: Changes button, Alt+C, click a suggestion's mark
    Shown --> Popover: click a mark, J, K
    Shown --> Hidden: Changes button, Alt+C
    Popover --> Hidden: Changes button, Alt+C
    Popover --> Popover: J, K, previous, next
    Popover --> Undone: Undo (commit)
    Popover --> Added: Add (commit)
    Popover --> Dismissed: Dismiss (discard)
    Popover --> Shown: Escape
    Hidden --> Sheet: narrow note, Changes button
    Sheet --> Hidden: tap a row
    Sheet --> Undone: Undo on a row, Undo N new (commit)
```

### Starting

Marks need the note's own right margin, beside the text, to be at least 48 px wide. Below that, the note is narrow (tiles, phones, narrow windows) and uses the sheet instead.

On a wide note a block has at most one 7 px mark, in the writer's hue: violet for agents and the AI, teal for workflows, blue for MCP clients. A hollow diamond is a suggestion, and shows for as long as it waits for an answer. A filled dot is a change already made, and shows only while the "Changes" button is pressed. The mark of something the member has already seen is 5 px. Each mark is a 24 px button. A line with a [suggestion made while writing](note-suggestions.md) has that suggestion's dot nearest the text, and the mark stands to the right of it.

Nothing shows in the text until the button is pressed. While it is pressed, the blocks of the open change and the changed block under the pointer, or whose mark is under it, have a light tint in the writer's hue, and a dotted underline under the words the changes added. The other changed blocks have only their mark. Hovering a suggestion's block adds no tint. The document is never changed by the marks: the underlines use the browser's CSS highlights, and they behave the same in the rich editor, the source editor and reading view.

A change's words are the difference between the note just before it and just after it, so words that the member or a later change added are not put down to it. The server knows the text just after a change when the note, its history or the next change still has it. When it doesn't, such as when another change or the member's own typing followed within minutes, the change is marked with no underlined words: on the line it names, or else on the blocks that differ between the note before it and the note before the next change (or the note as it is now). Those can include a block that the member changed in between. In an encrypted note, whose text the server cannot read, the change is marked on the line it names, or else on the note's first block, also with no underlined words. A suggestion sits on the line it names, otherwise on the last block. If the member edits a marked block again, the mark stays on it while more than half of the block's words are still there.

A change that lands while the note is open puts the dot on the button and shows nothing in the text. Edit etiquette makes this rare: an unattended write waits while the note is open and in use, so it lands only once the member has left the app alone for 5 minutes with the note open, or from a run that is not unattended. On an e-ink display the marks, the tint and the popover use ink borders and outlines and no hue.

The "Changes" button is a small icon button in the note's toolbar: a history icon, with a 6 px accent dot while anything is unseen. It shows whenever the note has a waiting suggestion, an unseen change, or a seen change from the last 30 days that can still be undone (the newest 20 of those). Its name, for screen readers and in the tooltip, is "Changes", or counts what is new and what waits: "1 unseen change, 1 suggestion". The tooltip ends with "(Alt+C)", which presses it.

Opening a note fetches the list of its changes without their texts (`GET /records/page/{id}/marks?seen=1&texts=0`), since each can hold the whole note. The first press fetches the texts, and the marks or the sheet show when they arrive. If that fails, the button is no longer pressed and a notice shows the error.

### Ending at once

Looking at the note changes nothing. Its changes count as unseen until the member presses the button.

### Becoming extended

On a wide note, pressing the button shows every mark and opens the popover of the first unseen change, or of the first change when all have been seen. Pressing it again hides them. Clicking a mark opens that mark's popover. A popover whose block is out of view scrolls the note to it. The popover is a dialog beside the mark, in the margin when the margin has room for 200 px of it (it is 248 px wide where that fits), otherwise under the block, so the block stays readable. It shows the writer's name, the time (in the member's time format, after the day when that isn't today), what was done (the action summary, in the past tense for a change: "Added to “Spring hackathon”"), what the block said before, struck through, when the change rewrote it and the earlier text is known, and, when there is more than one to step through, "1 of N" with previous and next buttons. A change has "Undo". A suggestion has "Add" and "Dismiss". A change that touched several blocks has a mark beside each, and counts once in "1 of N". Its popover opens beside the first of them, or beside the mark that was clicked. Opened from the keyboard, the popover or the sheet takes the focus, unless the member typed or clicked while the texts loaded.

On a narrow note, the button opens a sheet (a bottom sheet below 1100 px wide) titled "Changes". It has one row for each change, with the writer's dot, the writer's name, what was done, the start of the first block the change touched, and what that block said before, struck through. A change's row has "Undo". A suggestion's row has "Add" and "Dismiss".

### While extended

While marks are shown or a popover is open, J and K step to the next and previous mark. They do nothing while the member is typing in the editor. Previous and next in the popover do the same. Screen readers hear what the change did and its number, such as "2 of 5". While the button is not pressed, they and "1 of N" cover only the waiting suggestions.

In the sheet, tapping a row closes the sheet, scrolls to the change's first block, and tints its blocks with the added words underlined for 1.2 s.

Pressing the button counts the note's changes as seen for this member (`POST /records/page/{id}/seen`), up to the time (`at`) of the newest one the app has loaded. A change made after that stays unseen. Hiding the marks or closing the sheet counts the changes that arrived while they showed as seen too. So does opening a suggestion's mark, unless the note has unseen changes that don't show yet. A seen change stays behind the button for 30 days while it can be undone. History keeps everything: note history and Activity still list every change.

### Finishing

- "Undo", in the popover or on a sheet's row, undoes that change. First it undoes, newest first, the applied changes that depend on it. Each one succeeds or fails on its own. The notice reads "Undone", or "Undid N changes" when others went with it.
- "Add" accepts a suggestion and the notice reads "Added". The change it makes counts as seen and is not in "Undo N new". "Dismiss" discards it and the notice reads "Dismissed".
- In the sheet, "Undo N new" undoes the N changes that were unseen when the note opened or landed since, newest first, in requests of up to 100. One that fails doesn't stop the others. It leaves the older changes in the list alone, and shows only for two or more new ones, since a single one has "Undo" on its row.
- When a field was edited since, it stays and the notice reads "Undone, except 1 field edited since.".
- A line changed in an [edit with an agent](agents.md#undo) is undone by itself, also when the rest of the note was edited since.
- When only some changes could be undone, the notice says how many and why: "3 of 5 changes undone. …".
- After any of these the focus goes to the "Changes" button, to the note's text when nothing is left to show, or to the sheet when it was there.
- Escape closes the popover and returns focus to the mark. The marks stay until the button is pressed again.
- Alt+C hides the marks also when the focus is on a mark, in the popover or in the sheet. The focus then goes back to where it was in the note, or else to the button.

### The Notes tree dot

A note with unseen changes from the last 30 days shows a 7 px dot in the writer's hue after its title in the Notes tree. Screen readers hear "Unseen changes". The app fetches the dots when the tree shows, when the window comes back, and when a note changed elsewhere, at most once a minute. It also fetches them every 10 minutes while the window is visible, because a change seen on another device sends no notice. On e-ink the dot is an ink ring.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Writer | Hue: violet (agent, AI), teal (workflow), blue (MCP client). | No effect. |
| Change or suggestion | Filled dot or hollow diamond; "Undo" or "Add" and "Dismiss". | A seen suggestion's diamond gets smaller. |
| Wide or narrow note | Margin of 48 px or more: marks and popover. Less: the button opens the sheet. | Resizing the note past 48 px hides the marks or closes the sheet; the next press opens the other. |
| Sheet width | Bottom sheet below 1100 px wide. | No effect. |
| Reduced motion, motion off | The tint of a tapped row's block doesn't fade. | No effect. |
| E-ink | Ink borders and outlines, no hue. | No effect. |
| Encrypted note | Changes the server cannot read are marked on the first block, with no underlined words. | No effect. |
| Alt, J, K | Alt+C presses the button; J and K step while marks are shown or a popover is open and the member is not typing. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Nothing to close. | Closes the popover and returns focus to the mark. The sheet closes. |
| Click outside | No effect. | A press outside the popover, the marks and the button closes the popover. The sheet closes as any sheet does. |
| Navigate away | The marks go with the screen. Nothing is marked seen. | A popover or sheet closes. Changes opened before leaving stay seen. An "Undo" already sent completes on the server. |
| Switch workspace | Same as navigate away. | Same. |
| Window hidden or closed | Nothing changes. On return the tree dots are fetched again. | An "Undo" already sent completes on the server. |
| Server unreachable | Marks already loaded stay shown. A first press shows the error. | "Undo", "Add", "Dismiss" and "Undo N new" fail and show an error. The "seen" report is not queued; a failed one is sent again the next time the member presses the button or opens a mark. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | The note is locked and shows no marks. | Same. |
| Changed elsewhere | A change that arrives while the note is open puts the dot on the button. Its mark shows only if the button is already pressed. | An "Undo" of a change that others depend on undoes those first. |
| Deleted elsewhere | The note goes; its marks go. | "Undo" fails if the note is gone. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Marks and "Undo" belong to the member whose agents, workflows or MCP clients made the change. Only that member sees them. The seen state is per member.

**Encryption.** The server cannot read an encrypted note's earlier text, so a change there is marked on the note's first block. Changes the app applies itself to encrypted notes happen on the device and are not covered (open question).

**Offline and sync.** Marks and counts come from the server. "Undo", "Add", "Dismiss" and the seen report go straight to the server and are not queued.

**Other devices and members.** Seen state is shared across the member's devices, so opening a mark on one device clears the dot on another. Changes by other members are not marked (open question).

**History and undo.** History keeps every change, marked or seen: note history and [Activity](../shell/activity.md). "Undo" works as in [proposed actions](proposed-actions.md) and undoes dependent applied changes first.

**Containers.** Marks belong to one note. The tree dot shows on the note's row in whichever folder or section holds it.

**Archived and locked state.** An archived note shows its marks like any other. An encrypted note whose keys have not loaded shows no text, so it has no marks, but the changes button and its sheet still work.

**Workspace folder.** Marks are not written to the folder. The changes reach files as any note change does.

**Publishing.** Marks are not part of a published page.

**Extensions.** No interaction.

**AI and MCP.** This document. Agents, the AI, workflows and MCP clients are the writers. Waiting writes under edit etiquette are saved later and then get a mark like any other change ([proposed actions](proposed-actions.md#edit-etiquette)). A suggestion is the hollow-diamond form of a [proposed action](proposed-actions.md). An open change-mark popover keeps its place on a wide window. [Anchored AI cards](ai-bar.md) step down past it, and a card's line to a block that has a mark ends at the mark instead of the block's edge.

**Notifications and webhooks.** The Notes tree dot and the dot on the toolbar button are the notice. No separate notification is sent.

**Preferences.** The member's time format sets the popover's time. Reduced motion and the motion setting stop the fade of a tapped row's tint. The e-ink theme changes the marks to ink.

## Edge cases

- A change whose block the member deleted afterwards has no block to sit on, so its mark goes on the note's first block.
- When the note has the same paragraph more than once, the mark goes on the copy that changed. An added copy is marked, with all its words underlined. A paragraph that was only moved counts as unchanged. If the member writes the same paragraph above an added copy and then edits the added one, the mark goes on the member's. A long note in the source view draws only the lines near the screen, so a repeated paragraph has no mark there until all its copies are drawn. It also has none there while a line of a longer paragraph reads the same.
- A seen suggestion keeps a smaller diamond until it is added or dismissed.
- A block the note shows differently from its text, such as a table, has no mark. Its popover opens at the top right of the note.
- A narrow note has no marks. The sheet is the only view, apart from the short tint of a tapped row's block.
- The tree dot counts only changes from the last 30 days.
- A note with no waiting suggestion, no unseen change and no seen change that can still be undone has no button.
- Tasks and events changed by agents have no marks. `notes_create` makes a new note and gets no block marks.

## Open questions and verification

- Changes by other members are not marked. Whether they should be is open.
- Changes the app applies itself to encrypted notes happen on the device and are not covered.
- `notes_append` by date is not covered by edit etiquette.
- Contract cases in `crates/aquamarine-contract/tests/cases/marks.rs`: `marks/an-open-note-holds-an-agents-write`, `marks/a-note-changed-while-held-gets-a-proposal`, `marks/a-locked-note-waits-for-the-other-run`, `marks/a-later-step-waits-for-an-open-note`, `marks/a-change-the-app-has-not-loaded-stays-unseen`. Server unit tests in `crates/aquamarine-server/src/routes/ai/etiquette.rs`.
- Vitest `clients/app/test/change_marks.test.ts`: block reading, added words, attribution across two changes, later edits by the member, repeated paragraphs, a change whose text after it is unknown, suggestions and encrypted-note changes. `clients/app/test/note_marks.test.tsx`: the button's name and list on a narrow note, seen up to the newest change on open, "Undo" on a row, "Undo N new" newest first without the older changes, in several requests and partly refused, one row for a change in several paragraphs, an accepted suggestion counted as seen, the first press opening at the change's own paragraph, the button without a dot once everything is seen, marks, tint and underlines of changes shown only while the button is pressed, and Alt+C from the note, the popover and a mark.
- Not covered by tests: the popover's place and J and K (they need real layout and were checked with screenshots), the tree dot, the viewing report, and an anchored AI card stepping past an open popover (the drive run only produced a free card, which sat clear of the popover).
- Main code: `crates/aquamarine-server/src/routes/ai/etiquette.rs`, `crates/aquamarine-server/src/routes/marks.rs`, migration `20261219110000_create_change_marks.sql`, `clients/app/src/editor/marks.ts`, `clients/app/src/screens/note_marks.tsx`, `note_marks_load.ts`, the tree dot in `clients/app/src/screens/page_tree.tsx`.
