# Page actions

## Summary

Page actions are the small changes to a page record that are not editing its text: setting an icon, marking a favorite, duplicating, and opening in a new tab. They are in a note's context menu in both page trees and in the page editor. Rename, move and delete are in their own documents ([rename a page](rename-a-page.md), [move a page](move-a-page.md), [delete and restore a page](delete-and-restore-a-page.md)).

## The simple case

The user right clicks a note and chooses "Add to favorites". A star appears on the note's row in the Notes screen, and the note is listed under the favorites above the sidebar tree. They right click again and see "Remove from favorites". Nothing else changes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> MenuOpen: context menu on a row
    MenuOpen --> [*]: Escape or click outside (discard)
    MenuOpen --> Picking: "Add icon" or "Change icon"
    Picking --> [*]: Escape or click outside (discard)
    Picking --> Done: an icon or "Remove" chosen (commit)
    MenuOpen --> Done: "Add to favorites", "Remove from favorites", "Duplicate"
    Done --> [*]: server accepts
    Done --> [*]: server refuses (reverts, error note)
```

### Starting

The context menu of a note offers, among others, "Add icon" or "Change icon", "Add to favorites" or "Remove from favorites", "Duplicate" and "Open in new tab". A folder offers the icon item. A section offers none of these. Items run after the menu closes ([actions and input](../foundations/actions-and-input.md#starting)). In the page editor the star button in the toolbar ("Add to favorites" or "Remove from favorites") and the palette commands "Add to favorites", "Remove from favorites" and "Duplicate page" do the same; the editor has no icon item.

### Ending at once

Escape or a click outside closes the menu or the icon picker with nothing changed. Choosing the icon the page already has sends nothing.

### Becoming extended

Only the icon picker stays open. It lists emoji and icons to search and pick, and a "Remove" choice.

### While extended

Typing searches the picker. Clicking an icon commits it. Nothing is sent until then.

### Finishing

**Icon.** The icon shows in both trees, the tab and the page title at once. One write with the icon is queued ([records and sync](../foundations/records-and-sync.md)). Icons are also stored in the note's properties ([page properties](page-properties.md)). Removing the icon restores the default glyph.

**Favorite.** The write marks the note, and the star shows on its Notes screen row. The sidebar lists favorite notes by title above the note tree, under "Notes"; a note leaves the list when it is unmarked or archived.

**Duplicate.** The copy has the same title as the original (no " (copy)" is added), the same text, icon and tags, and is not a favorite and not published. Template placeholders in the text are filled in ([templates](templates.md)). The server makes the copy at the top level, and the tree moves it beside the original when the original sits in a folder or section. The copy opens in the editor once the server answers; it does not show before. In an encrypted workspace this device makes the copy itself. On a locked note duplicating is refused with "This page is end-to-end encrypted and this device has no key for it."

**Open in new tab.** Opens the note in a new tab at once.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Note | All four actions. | No effect. |
| Folder | Icon only. | No effect. |
| Section | None. | Not applicable. |
| Encrypted workspace, key on this device | Same for the user. | No effect. |
| Encrypted workspace, note locked | Icon and favorite work. Duplicate is refused. | No effect. |
| Ctrl, Cmd, Shift or Alt | No effect. | No effect. |
| Sidebar or Notes screen tree | Same. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |
| Published note | Icon change shows "Changes not published". Not confirmed. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the menu. | Closes the picker with nothing changed. |
| Click outside | Closes the menu. | Closes the picker with nothing changed. |
| Navigate away | The menu closes. | The picker closes. |
| Switch workspace | The menu closes. | The picker closes. A queued action stays in its workspace's outbox ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | No effect. | No effect. A queued action is kept. |
| Server unreachable | Icon and favorite show at once and wait. Duplicate fails with an error note. | Same. |
| Signed out | The menu is gone. | A queued action is kept and sent when the same person signs in to the same workspace. |
| Key unavailable | Duplicate is refused. | Same. |
| Changed elsewhere | No effect. | No effect. Last write wins. |
| Deleted elsewhere | The row disappears. | The write is refused (not found). |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can use all actions.

**Encryption.** Icon and favorite need no key. Duplicate needs the text, so it fails on a locked note ([locked records](../encryption/locked-records.md)).

**Offline and sync.** Icon and favorite work offline. Duplicate is not queued: it needs the server and fails offline.

**Other devices and members.** They see the result within 30 seconds.

**History and undo.** No undo. Choose the opposite action.

**Containers.** From the tree, a duplicate of a note under a folder is moved beside the original. From the editor or palette it stays at the top level.

**Archived and locked state.** Archived pages are not in the tree. Locked: see Encryption.

**Workspace folder.** The icon is written into the file's frontmatter ([workspace folder](../workspace-folder/workspace-folder.md)). A duplicate becomes a new file.

**Publishing.** A duplicate is not published.

**Extensions.** Extensions see the new fields on their next read.

**AI and MCP.** The AI and MCP clients can set icons and favorites.

**Notifications and webhooks.** Accepted writes fire `page.updated`; a duplicate fires `page.created`.

**Preferences.** None.

## Edge cases

- **A page with an icon in its properties and one set here** show the one in the record. Not confirmed which wins when they differ.
- **Duplicating twice** gives two copies with the same title.
- **Favorite on a duplicate** is not copied.

## Open questions and verification

- **Looks like a bug:** a duplicated note fills template placeholders in any note, not only templates (bug triage #52).
- Kept tests: `clients/app/test/app.test.tsx` "lists favorite notes in the sidebar above the note tree". None cover icons or duplicates in the client. Duplicate with placeholders is covered in [templates](templates.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
