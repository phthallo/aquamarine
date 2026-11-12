# Page actions

## Summary

Page actions are the small changes to a page record that are not editing its text: setting an icon, marking a favorite, duplicating, and opening in a new tab. They are in a note's context menu in both page trees and in the page editor. Rename, move and delete are in their own documents ([rename a page](rename-a-page.md), [move a page](move-a-page.md), [delete and restore a page](delete-and-restore-a-page.md)).

## The simple case

The user right clicks a note and chooses "Add to favorites". A star appears on the note's row in the Pages screen. They right click again and see "Remove from favorites". Nothing else changes.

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

The context menu of a note offers, among others, "Add icon" or "Change icon", "Add to favorites" or "Remove from favorites", "Duplicate" and "Open in new tab". A folder offers the icon item. A section offers none of these. Items run after the menu closes ([actions and input](../foundations/actions-and-input.md#starting)).

### Ending at once

Escape or a click outside closes the menu or the icon picker with nothing changed. Choosing the icon the page already has sends nothing.

### Becoming extended

Only the icon picker stays open. It lists emoji and icons to search and pick, and a "Remove" choice.

### While extended

Typing searches the picker. Clicking an icon commits it. Nothing is sent until then.

### Finishing

**Icon.** The icon shows in both trees, the tab and the page title at once. One write with the icon is queued ([records and sync](../foundations/records-and-sync.md)). Icons are also stored in the note's properties ([page properties](page-properties.md)). Removing the icon restores the default glyph.

**Favorite.** The write marks the note, and the star shows on its Pages screen row. Favorites are not listed in a separate place. See Open questions.

**Duplicate.** The server makes a copy of the note titled like the original with " (copy)" added. Not confirmed. The copy is at the top level or beside the original, with the same text and tags, and shows after the server answers (not before). On a locked note duplicating is refused.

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
| Sidebar or Pages screen tree | Same. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |
| Published note | Icon change shows "Changes not published". Not confirmed. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the menu. | Closes the picker with nothing changed. |
| Click outside | Closes the menu. | Closes the picker with nothing changed. |
| Navigate away | The menu closes. | The picker closes. |
| Switch workspace | The menu closes. | The picker closes. A queued action is lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | No effect. | No effect. A queued action is kept. |
| Server unreachable | Icon and favorite show at once and wait. Duplicate shows after the server answers. | Same. |
| Signed out | The menu is gone. | A queued action is lost. |
| Key unavailable | Duplicate is refused. | Same. |
| Changed elsewhere | No effect. | No effect. Last write wins. |
| Deleted elsewhere | The row disappears. | The write is refused (not found). |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can use all actions.

**Encryption.** Icon and favorite need no key. Duplicate needs the text, so it fails on a locked note ([locked records](../encryption/locked-records.md)).

**Offline and sync.** Icon and favorite work offline. Duplicate waits for the server. Not confirmed whether Duplicate is queued.

**Other devices and members.** They see the result within 30 seconds.

**History and undo.** No undo. Choose the opposite action.

**Containers.** A duplicate of a note under a folder is placed with the original. Not confirmed.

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
- **Favorite on a duplicate** is not copied. Not confirmed.

## Open questions and verification

- There is no favorites list. A favorite shows as a star on the Pages screen row only ([glossary](../glossary.md#pages)). Whether favorites should get a list is an [owner question](../owner-questions.md).
- The copy's title, place, and whether Duplicate is queued are not confirmed.
- Kept tests: none cover icons, favorites or duplicates in the client. Server `test/models/page_test.rb` "templates duplicate with placeholders expanded" is listed in [templates](templates.md).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
