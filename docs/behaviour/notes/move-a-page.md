# Move a page

## Summary

The user moves a note or folder by dragging its row onto a folder, a section, or the empty top level of a page tree, or by choosing "Move to" in a row's context menu. A page keeps its title and text; only its place changes. Moving works in both trees, from the Notes screen and from other lists that offer a page to drag. The rules about what may sit under what are owned here.

## The simple case

The user presses on the note "API" and moves the pointer 5 px or more. A drag starts and the row follows the pointer. They move over the folder "Specs"; the folder is marked as a drop target. They release. The note appears under "Specs", and "Specs" opens if it was closed. Nothing else changes and no note opens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Pressed: pointer down on a note or folder row
    Pressed --> Dragging: moved 5 px or more
    Pressed --> [*]: released first (a click)
    Dragging --> Over: pointer over a drop target that accepts the page
    Over --> Dragging: pointer leaves
    Over --> Moved: release (commit)
    Dragging --> [*]: Escape, pointer cancel, or release off a target (discard)
    Moved --> [*]: server accepts
    Moved --> [*]: server refuses (page returns, error note)
```

### Starting

- **Drag.** Press on a note or folder row and move 5 px or more ([actions and input](../foundations/actions-and-input.md#starting)). Section rows cannot be dragged. A press on a text field, close button or an open rename field never starts one.
- **"Move to".** Opens a list of places the page may go: the top level, each section, each folder. Places the rules forbid are not listed. A section has no "Move to".
- **From elsewhere.** A page dragged from a list on another screen, such as search results or the Recent notes widget, can be dropped onto the tree and moves the same way.

### Ending at once

- A press released before 5 px is a click, not a drag.
- Releasing off every target moves nothing.
- Picking the page's current place in "Move to", or dropping a page on its own parent, sends nothing.

### Becoming extended

After 5 px a drag starts. The row shows being carried. Targets that accept the page are marked as the pointer passes over them; targets that do not accept it are not marked. The click after a drag is ignored, so the note does not open.

### While extended

- The drop target is found from the pointer position, walking up from the element under it. The first element that accepts the page wins.
- A page is not accepted by itself, by its current parent, by its own descendants, or by a target the rules forbid.
- Moving over a closed folder does not open it.
- Scrolling the tree during a drag is not confirmed.

### Finishing

On release over a target, the page's place changes on this device at once in both trees. If the target is a folder or section, it opens. One write is queued with the new parent ([records and sync](../foundations/records-and-sync.md)). Dropping on the empty top level of a tree moves the page to the top level.

When the server accepts the move, nothing visible changes. When it refuses it, the page goes back to its old place and an error note shows the reason.

The rules, enforced by the server and checked by the client before it offers a target:

- A section stays at the top level.
- A folder is never placed under a note.
- A page is never its own ancestor, so a folder is not dropped onto itself or its contents.
- A note can be placed in a section, a folder, or the top level.

A moved page is written to the workspace folder under its new folder after the next sync.

A status note "Moved <title>" with an "Undo" button shows; Undo moves the page back. A move the store ignores because it would break the tree shows no note.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Drag a note | May drop onto folders, sections and the top level. | No effect. |
| Drag a folder | May drop onto sections, folders (not itself or its contents) and the top level. Not onto notes. | No effect. |
| Drag a section | Cannot start. | Not applicable. |
| "Move to" | The same rules, as a list. | Not applicable. |
| Ctrl, Cmd, Shift or Alt held | No effect. | No effect. |
| Sidebar tree or Notes screen tree | Same, with a separate set of drop targets. | No effect. |
| Narrow window | The sidebar drawer's tree works the same. Touch drag is not confirmed. | No effect. |
| Web app | Same. | No effect. |
| Encrypted workspace, note locked | Moves work: no key is needed. | No effect. |
| Published note | The public address is unchanged. | No effect. |
| Page being created on this device | The move is sent after the create. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Ends the drag with nothing moved. |
| Click outside | A click, not a drag. | A drag cannot meet a click. |
| Navigate away | A pointer press is dropped. | The drag ends with nothing moved. |
| Switch workspace | The tree is rebuilt. | The drag ends. A move still queued stays in its workspace's outbox ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | No effect. | The drag ends. A queued move is kept on this device. |
| Server unreachable | No effect. | The move shows and waits in the outbox. |
| Signed out | The tree is gone. | The drag ends. A queued move is kept for the same person's next sign-in. |
| Key unavailable | No effect. | A move needs no key. |
| Changed elsewhere | The tree redraws within 30 seconds. | The drag keeps its item. The move that follows is last write wins. |
| Deleted elsewhere | The row disappears. | The drag drops onto nothing. |
| Input changes | No effect. | A pointer cancel ends the drag with nothing moved. |

After any of these the user is left on the same screen and the page is in its old place or its new one, never both.

## Interactions with other systems

**Permissions.** Any member can move any page.

**Encryption.** Titles and bodies are not touched, so a move works on locked notes ([locked records](../encryption/locked-records.md)).

**Offline and sync.** A move shows at once and is sent when the server is back.

**Other devices and members.** They see the new place within 30 seconds.

**History and undo.** The "Moved <title>" status note offers "Undo".

**Containers.** This document owns the nesting rules above. Dropping into a closed folder opens it.

**Archived and locked state.** Archived pages are not in the tree and cannot be moved. Locked notes can be moved.

**Workspace folder.** The note's file moves to the new folder after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)). Moving into a section changes nothing on disk except `.aquamarine/sections.json`.

**Publishing.** The public page is unchanged and the note does not show "Changes not published". Not confirmed.

**Extensions.** Extensions see the new parent on their next read.

**AI and MCP.** The AI and MCP clients can move pages. The tree shows the change after the next sync.

**Notifications and webhooks.** An accepted move fires the `page.updated` webhook.

**Preferences.** None.

## Edge cases

- **Order inside a container** cannot be set. Every move sends a position of 0 or none, so rows stay in title order.
- **Moving a folder into its own descendant** is not offered as a target. If it reaches the server it is refused.
- **Moving a note that holds notes** moves them with it.
- **Dropping on a closed folder** opens it afterwards.
- **A move is not rewritten in links.** Links work by title, so they keep working.

## Open questions and verification

- **Looks like a bug: position is never set.** The app has no way to put a page between two others, though the server stores a position. `clients/app/src/store.ts` `movePage`.
- Touch dragging, scrolling the tree during a drag, and whether a move marks a published note as changed are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "keeps sections at the top level and moves a folder's pages up when it is archived" is listed in [delete and restore a page](delete-and-restore-a-page.md). Server: `crates/aquamarine-contract/tests/cases/pages.rs` `pages/create-invalid` (nesting refusals such as "Parent must be empty for a section") and `pages/archive-folder-moves-children`. No kept test covers a drag in the client.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
