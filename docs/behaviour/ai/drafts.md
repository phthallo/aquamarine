# Draft notes

## Summary

When the member asks the assistant to make something ("make a run of show"), the new note it creates is saved at once with a `draft` flag. It is not proposed. Under the answer, a card shows the draft with "Keep" and "Discard". The member keeps the note or throws it away; until then it is a normal note that carries a "Draft" mark.

This applies only to the assistant in the AI bar. Capture runs, light runs and workflow runs keep their own rules. Only a new note the assistant makes with `notes_create` is saved as a draft: a folder or a section is not. Edits to existing notes, tasks, events and everything else but [collections made without an extension](../extensions/collections.md#made-by-an-agent) are still proposed as before ([proposed actions](proposed-actions.md)).

A draft shows in three places: the card under the AI answer, the note itself, and (for an encrypted note that waits) the AI bar's own line. Drafts work in encrypted workspaces too, with the differences described under "Encrypted notes".

## The simple case

The user opens the AI bar and types "make a run of show for Friday". The assistant makes a note called "Run of show, Friday". The note appears in the Notes list at once. Under the answer a card shows "Draft", the title "Run of show, Friday" and the first two lines of its text, with "Keep" and "Discard".

The user presses "Keep". The card shows "Kept Run of show, Friday" with "Undo". The note is now an ordinary note. Had the user pressed "Discard", the note would be archived and the card would read "Discarded Run of show, Friday" with "Undo".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Draft: the assistant creates a note (saved at once)
    Draft --> Kept: Keep (commit)
    Draft --> Discarded: Discard (discard)
    Kept --> Draft: Undo
    Discarded --> Draft: Undo
```

### Starting

The note is saved while the run goes on, with `draft: true`. The card appears under the answer, below the answer's proposed changes. It shows:

- the label "Draft";
- the note's title, a button that opens the note;
- the first two lines of the note's text;
- "Keep", the one filled button, and "Discard", an outline button.

The draft's change is left out of the run's list of changes and out of Today's tray ([needs you](../today/needs-you.md)), so the note shows once.

A new note that has to wait is not saved as a draft but proposed like any other change. This happens when the note names a change that is still waiting (through `new:<id>`), when the run read a web page in capture, when the note is a published note, and in the other cases [proposed actions](proposed-actions.md) lists.

Opening the draft note shows "Draft" with "Keep" and "Discard" above its text. After a reload, the draft still shows on its note.

### Ending at once

Leaving a draft undecided changes nothing. The note stays in the Notes list and keeps its mark.

### Becoming extended

"Keep" and "Discard" each send one write to the server and wait for the answer.

### While extended

The card shows no other state while the write is in flight. Opening the title opens the note and leaves the card as it is.

### Finishing

- **Keep.** Clears the flag (`PATCH /pages/:id` with `draft: false`). The card shows "Kept <title>" with "Undo". "Undo" makes the note a draft again.
- **Discard.** Archives the note. The card shows "Discarded <title>" with "Undo". "Undo" restores the note as a draft. Discarding from the note itself leaves the note and goes to the Notes list.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Card under the answer | "Keep" and "Discard" on the card. | No effect. |
| The note itself | "Draft" with "Keep" and "Discard" above the text. | Discarding goes to the Notes list. |
| Encrypted workspace, server's provider | The change waits for this device, which seals the note. | No effect. |
| Encrypted workspace, local model | This device writes the sealed note. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the answer card, and leaves the AI chat widget open. The draft stays a draft. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | The draft stays a draft and shows on its note. | The write completes on the server. |
| Switch workspace | The card is cleared. The draft stays on its note in the first workspace. | A write in flight completes on the server. |
| Window hidden or closed | The draft stays a draft. | The write completes on the server. |
| Server unreachable | "Keep" and "Discard" fail and show an error. The note stays a draft. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | An encrypted draft this device cannot open shows as a locked record ([locked records](../encryption/locked-records.md)). | Same. |
| Changed elsewhere | A draft kept or discarded on another device changes here with the next refresh. | Not confirmed. |
| Deleted elsewhere | "Keep" or "Discard" fails. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** The draft flag is set only by the assistant's own `notes_create` for the member who asked. The model cannot set or clear the flag itself. Another member does not see the card.

**Encryption.** See "Encrypted notes" below.

**Offline and sync.** "Keep" and "Discard" go straight to the server and are not queued. The flag is an ordinary field of the page, so a change reaches other devices through the change feed.

**Other devices and members.** The draft shows on its note on every device. The card under the answer shows on the device that ran the AI bar.

**History and undo.** "Undo" on the card makes a kept or discarded note a draft again. Discarding archives the note, so it is also in the Archived list.

**Containers.** The draft is created in the place the assistant chose, like any new note.

**Archived and locked state.** A discarded draft is archived. A locked record cannot be kept or discarded.

**Workspace folder.** The draft reaches the workspace folder as a note after the next sync.

**Publishing.** A note that is to be published waits as a proposed change and is not saved as a draft.

**Extensions.** No interaction.

**AI and MCP.** The assistant is told the note was saved as a draft the user keeps or discards. Capture runs, light runs and workflow runs do not make drafts.

**Notifications and webhooks.** No notification is made for a draft.

**Preferences.** No preference changes drafts.

### Encrypted notes

The draft flag is plain metadata on the page, also on sealed pages. Pages answer `draft` (boolean) in every page JSON.

- **The server's provider drives the run.** The change waits for this device. This device seals the note as soon as the change arrives, not at the next sync, and saves it with the flag. While it waits, the AI bar shows "Draft" for it.
- **The member's own local model runs on this device (device loop).** This device writes the note itself, sealed, with the flag. The note's text never goes to the server unsealed. Such a draft shows under the answer until the app reloads, because the link between the card and the note is kept in memory only. After a reload it shows on its note. At most 5 drafts per run are written this way. More go to the server and are proposed.

## Edge cases

- Two notes made in one run give two cards.
- A draft the user edits before keeping is still a draft until "Keep".
- A draft "Undo" after "Discard" restores the note to its place as a draft.

## Design choices

The design screen `docs/design/input-to-output/u5-u8-live-work.png` shows the draft open in a side pane with a "Draft · being written" pill. The plan requires the draft inside the AI answer card above the composer, not in a sheet. The owner's rules forbid pills and ask for one filled button per area. The card therefore shows a plain "Draft" label, "Keep" filled and "Discard" outline.

## Open questions and verification

- Not confirmed: the Escape and changed-elsewhere rows above, which the code does not state.
- Contract case: `ai/make-note-saves-a-draft`.

Verified against Aquamarine commit: Not yet verified against a running build.
