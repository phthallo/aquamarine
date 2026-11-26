# Delete and restore a page

## Summary

"Delete" on a note, folder or section moves it to the trash: it is archived, not erased. Archived pages leave the page tree and show in the "Archived" section of the Pages screen, each with a "Restore" button. Restoring puts the page back in the tree. This document owns archived state, the Archived list and restore, and the take-down confirmation for a published note.

## The simple case

The user right clicks the note "Old plan" and chooses "Delete". The row leaves the tree at once. A status note says the page is in the trash. In the Pages screen, "Old plan" now shows under "Archived". They click "Restore"; the note returns to the tree.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Active
    Active --> Confirming: Delete on a published note
    Confirming --> Active: Cancel, Escape, click outside
    Confirming --> Archived: confirm
    Active --> Archived: Delete on an unpublished page
    Archived --> Active: Restore
    Archived --> Active: server refuses the delete (reverts)
```

### Starting

- **Delete** is in the context menu of notes, folders and sections. It is also in the page editor's actions, where the open note is deleted. The palette has a command for the open note.
- **Restore** is a button on each row of the "Archived" section of the Pages screen.
- **Published notes.** Deleting a note that is published first asks to take its public page down. The confirmation focuses its action button and has Cancel ([actions and input](../foundations/actions-and-input.md#starting)). Escape and clicking outside mean Cancel. Exact wording: Not confirmed.

### Ending at once

Cancel, Escape or a click outside in the confirmation leaves the page active and sends nothing. Restoring a page that is already active, or deleting an already archived page, does nothing.

### Becoming extended

There is no waiting state. The page is archived on this device at once and the write is queued ([records and sync](../foundations/records-and-sync.md)).

### While extended

While the write waits, the page stays archived on this device. The change feed does not bring it back ([records and sync](../foundations/records-and-sync.md#while-extended)).

### Finishing

**Delete.** The row leaves the tree and moves to the Archived list. Archiving a note, from the page tree or from the page's own menu, shows "Archived <title>" with an "Undo" button for 8 seconds; "Undo" restores the page, the same as "Restore" in the Archived list, but does not publish it again if archiving took it down. Deleting a folder or section shows a note with no "Undo". When the page is a folder or section, the pages it held are lifted one level up: they go to the container's parent, or the top level. A note that holds notes keeps them; they stay under it in the archive. A page whose parent was archived shows at the top level.

**The server refuses.** If the note was published from another device since this device last read it, the delete is refused with "Not moved to trash: this page was published from another device." and the page returns to the tree. Other refusals show the server's message the same way.

**Restore.** The page returns to the tree in its old place if the parent is still active, otherwise at the top level. Its title, text, tags and favorite are as they were. A folder's former contents are not moved back.

**Open tabs.** A note that is archived while open stays open and can be edited; a tab opened by route shows it. Archived notes are not listed by search by default. Not confirmed.

> Technical note: the delete is `page.archive`. Restore is `page.restore`. Folders and sections run the lifting in the model when archived.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Delete a note | Archived. Notes under it stay with it. | No effect. |
| Delete a folder or section | Archived. Its pages move up a level. | No effect. |
| Delete a published note | A confirmation first. | The take-down is confirmed with the delete. |
| Delete from the editor | The open note is archived and the screen stays. Not confirmed. | No effect. |
| Encrypted workspace, note locked | Works: no key is needed. | No effect. |
| Ctrl, Cmd, Shift or Alt | No effect. | No effect. |
| Sidebar or Pages screen tree | Same. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |
| Member | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cancels the confirmation. | Not applicable. |
| Click outside | Cancels the confirmation. | Not applicable. |
| Navigate away | The confirmation closes. | The queued delete continues. |
| Switch workspace | The confirmation closes. | The queued delete is lost, and the page is active again after the next full fetch ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | The confirmation is gone. | The delete is kept on this device and sent next time. |
| Server unreachable | No effect. | The page leaves the tree and the delete waits. |
| Signed out | The confirmation is gone. | The queued delete is lost. |
| Key unavailable | No effect. | No effect: no key is needed. |
| Changed elsewhere | The page leaves or enters the tree within 30 seconds. | This device's archived state is kept until the write is answered. |
| Deleted elsewhere | The row leaves the tree. | The write is refused (not found) and the page disappears. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can delete and restore. An API token needs a scope that writes pages.

**Encryption.** Archiving needs no key, so locked notes can be deleted and restored.

**Offline and sync.** Both work offline and are queued.

**Other devices and members.** They see the change within 30 seconds.

**History and undo.** The Archived list restores any archived page. Archiving a note also offers "Undo" for 8 seconds; a folder or section has none. There is no way to erase a page for good from the app. Not confirmed whether archived pages are ever erased.

**Containers.** This document owns the lifting rule above for folders and sections.

**Archived and locked state.** This document owns archived state. Archived pages are not in the tree, links to them resolve after active pages ([links and backlinks](links-and-backlinks.md)), and they count against the 200 notes the server sends ([page tree](page-tree.md#open-questions-and-verification)).

**Workspace folder.** The note's file is removed from the workspace folder after the next sync and returns on restore ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** Deleting a published note takes its public page down after confirmation ([publishing](publishing.md)).

**Extensions.** Extensions that list pages do not see archived ones. Not confirmed.

**AI and MCP.** The AI and MCP clients can archive and restore pages.

**Notifications and webhooks.** An accepted delete fires the `page.archived` webhook and a restore fires `page.restored`. Not confirmed.

**Preferences.** None.

## Edge cases

- **Deleting a folder** does not delete its notes. They go up a level.
- **Deleting a note that is the only open tab** leaves the tab open on the note.
- **Restoring a note whose parent folder was deleted** puts it at the top level.
- **Archived pages beyond the first 200 notes** may not show in the Archived list.
- **The daily note** is found by title among active pages, so archiving today's daily note means the next open makes a new one ([daily note](daily-note.md)).

## Open questions and verification

- **Looks like a bug: no way to erase a page.** The Archived list has no "Delete forever". Product call.
- **Looks like a bug: the 200 note cap hides archived pages.** `app/controllers/api/v1/pages_controller.rb:12-14`.
- The confirmation wording, whether archived pages are searchable, and the webhook names are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "keeps sections at the top level and moves a folder's pages up when it is archived". Server `test/models/page_test.rb`: "archiving a folder moves what it held up a level"; "archive hides from active and restore brings it back". The take-down test `clients/app/test/store.test.js` "keeps a page out of the trash when it was published from another device before the trash flushed" is listed in [records and sync](../foundations/records-and-sync.md).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
