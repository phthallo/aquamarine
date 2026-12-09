# Delete and restore a page

## Summary

"Archive" on a note, or "Delete" on a folder or section, moves it to the trash: it is archived, not erased. Archived pages leave the page tree and show in the "Archived" section of the Notes screen, each with a "Restore" button and a "Delete" button. The section is closed each time the screen opens and shows only its heading and count; a click on the heading opens or closes it. Restoring puts the page back in the tree. "Delete" there erases the page for good, after a confirmation. This document owns archived state, the Archived list, restore, deleting for good, and the take-down confirmation for a published note.

## The simple case

The user right clicks the note "Old plan" and chooses "Archive". The row leaves the tree at once. A status note reads "Archived Old plan" with an "Undo" button. On the Notes screen they click "Archived" and "Old plan" shows under it. They click "Restore"; the note returns to the tree.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Active
    Active --> Confirming: Archive on a published note
    Confirming --> Active: Cancel, Escape, click outside
    Confirming --> Archived: confirm
    Active --> Archived: Archive on an unpublished page
    Archived --> Active: Restore
    Archived --> Active: server refuses the archive (reverts)
    Archived --> Erasing: Delete in the Archived list
    Erasing --> Archived: Cancel, Escape, click outside
    Erasing --> [*]: server erases the page
```

### Starting

- **Archive** is the last item of a note row's context menu, where it is labelled "Archive". On a folder or section the same item is labelled "Delete". The page editor's "Note options" area has no archive button; the palette has "Archive note" (also found by "delete", "trash" or "archive page") while a note is open.
- **Restore** is a button on each row of the "Archived" section of the Notes screen, a "Restore" button in the toolbar of an archived note that is open, and "Restore note" in the palette.
- **Delete for good** is the "Delete" button on each archived row, and the trash button (titled "Delete for good") in the toolbar of an archived note that is open. It asks "Delete <title> for good?" with the buttons "Delete" and Cancel. Only archived pages can be erased; the server refuses an active page with "Archive the page first".
- **Published notes.** Archiving a note that is published first asks "Archive “<title>” and unpublish it?" and says that its public address stops working, that links to it from published notes turn grey, and that restoring it from Archived puts it back online. The buttons are "Archive and unpublish" and Cancel ([actions and input](../foundations/actions-and-input.md#starting)). Escape and clicking outside mean Cancel.

### Ending at once

Cancel, Escape or a click outside in either confirmation leaves the page as it was and sends nothing. Restoring a page that is already active, or archiving an already archived page, does nothing.

### Becoming extended

There is no waiting state for an archive. The page is archived on this device at once and the write is queued ([records and sync](../foundations/records-and-sync.md)). Deleting for good is not queued: it waits for the server's answer.

### While extended

While the archive write waits, the page stays archived on this device. The change feed does not bring it back ([records and sync](../foundations/records-and-sync.md#while-extended)). While a delete for good is in flight, the row stays in the list.

### Finishing

**Archive.** The row leaves the tree and moves to the Archived list. Archiving a note, from the page tree or the palette, shows "Archived <title>" with an "Undo" button for 8 seconds; "Undo" restores the page, the same as "Restore" in the Archived list, but does not publish it again if archiving took it down. Archiving from the palette while the note is open also leaves the note's screen for the Notes screen. Deleting a folder or section shows "Deleted <title>. Its contents moved up a level." with no "Undo". When the page is a folder or section, the pages it held are lifted one level up: they go to the container's parent, or the top level. A note that holds notes keeps them; they stay under it in the archive. A page whose parent was archived shows at the top level.

**Delete for good.** After the confirmation the app asks the server to erase the page. When the server accepts, the row leaves the Archived list at once, and from an open archived note the app goes to the Notes screen. Notes under the page move to the top level, tasks that pointed at it keep their text and lose the link, and links to the page become missing. There is no Undo. If the server cannot be reached or refuses, an error note shows and the row stays.

**The server refuses.** If the note was published from another device since this device last read it, the archive is refused with "Not archived: this note was published from another device." and the page returns to the tree. Other refusals show the server's message the same way.

**Restore.** The page returns to the tree in its old place if the parent is still active, otherwise at the top level. Its title, text, tags and favorite are as they were. A folder's former contents are not moved back.

**Open tabs.** A note archived from the palette while open leaves its screen for the Notes screen. An archived note opened by route shows its text with the "Restore" and "Delete" buttons and can still be edited. Search leaves archived notes out unless the "Archived" filter is on ([search](../search/search.md)).

> Technical note: the archive is the queued write `page.archive`. Restore is `page.restore`. Folders and sections run the lifting on the server when archived. Delete for good is `DELETE /pages/:id`, sent at once and never queued.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Archive a note | Archived. Notes under it stay with it. | No effect. |
| Delete a folder or section | Archived. Its pages move up a level. | No effect. |
| Archive a published note | A confirmation first. | The take-down is confirmed with the archive. |
| Archive from the palette | The open note is archived and the app goes to the Notes screen. | No effect. |
| Delete for good | Only on an archived page, after a confirmation. | Sent at once; needs the server. |
| Encrypted workspace, note locked | Archive, restore and delete for good work: no key is needed. | No effect. |
| Ctrl, Cmd, Shift or Alt | No effect. | No effect. |
| Sidebar or Notes screen tree | Same. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |
| Member | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cancels the confirmation. | Not applicable. |
| Click outside | Cancels the confirmation. | Not applicable. |
| Navigate away | The confirmation closes. | The queued delete continues. |
| Switch workspace | The confirmation closes. | The queued archive stays in this workspace's outbox and is sent when the user returns to it ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | The confirmation is gone. | The archive is kept on this device and sent next time. |
| Server unreachable | No effect. | The page leaves the tree and the archive waits. Delete for good fails with an error note and the row stays. |
| Signed out | The confirmation is gone. | A queued archive is kept and sent when the same person signs in to the same workspace. |
| Key unavailable | No effect. | No effect: no key is needed. |
| Changed elsewhere | The page leaves or enters the tree within 30 seconds. | This device's archived state is kept until the write is answered. |
| Deleted elsewhere | The row leaves the tree and the Archived list. | The write is refused (not found) and the page disappears. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can delete and restore. An API token needs a scope that writes pages.

**Encryption.** Archiving needs no key, so locked notes can be deleted and restored.

**Offline and sync.** Both work offline and are queued.

**Other devices and members.** They see the change within 30 seconds.

**History and undo.** The Archived list restores any archived page. Archiving a note also offers "Undo" for 8 seconds; a folder or section has none. Deleting for good has no undo. Archived pages are never erased on their own. Not confirmed: whether the server's delete fires a webhook.

**Containers.** This document owns the lifting rule above for folders and sections.

**Archived and locked state.** This document owns archived state. Archived pages are not in the tree, links to them resolve after active pages ([links and backlinks](links-and-backlinks.md)), and the app loads them with the other notes, all of them, in pages of 200.

**Workspace folder.** The note's file is removed from the workspace folder after the next sync and returns on restore ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** Deleting a published note takes its public page down after confirmation ([publishing](publishing.md)).

**Extensions.** Extensions that list pages do not see archived ones. Not confirmed.

**AI and MCP.** The AI and MCP clients can archive and restore pages.

**Notifications and webhooks.** An accepted delete fires the `page.archived` webhook and a restore fires `page.restored`. Not confirmed.

**Preferences.** None.

## Edge cases

- **Deleting a folder** does not delete its notes. They go up a level.
- **Restoring a note whose parent folder was deleted** puts it at the top level.
- **The daily note** is found by title among active pages, so archiving today's daily note means the next open makes a new one ([daily note](daily-note.md)).

## Open questions and verification

- Not confirmed: whether the server's delete for good and archive fire webhooks.
- Kept tests: `clients/app/test/pages.test.tsx` "keeps sections at the top level and moves a folder's pages up when it is archived". `clients/app/test/search_filters.test.ts` covers the "Archived" filter ("archived keeps archived notes", "no filter leaves out archived notes"). The take-down test `clients/app/test/store.test.js` "keeps a page out of the trash when it was published from another device before the trash flushed" is listed in [records and sync](../foundations/records-and-sync.md). Server: `crates/aquamarine-contract/tests/cases/pages.rs` case `favorite_archive_restore` (erasing an archived page, a linked task keeping its text).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
