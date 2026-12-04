# Create a page

## Summary

The user can create a note, a folder or a section. A note is created from the "New note" button of the sidebar, the "New page" button of the Notes screen, a "New page" menu item, a click on a link to a missing page, a missing node in the link graph, or the palette. A folder or section is created from the tree header or a row's context menu and starts with its title being renamed. This document owns a new note before its first save, the discard of a blank new note, and the titles of new folders and sections. Today's daily note is in [daily note](daily-note.md); notes made from a template are in [templates](templates.md).

## The simple case

The user clicks "New note" in the sidebar. A tab opens on `page/new` in edit mode with the title field focused. They type "Meeting notes" and some text. The row "Meeting notes" appears in the tree at once, the route changes to the new note, and the toolbar's save state reads "Saved". No second note is made.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Blank: new note screen opens
    Blank --> Typing: first change to title or text
    Blank --> [*]: user leaves (discard, nothing created)
    Typing --> Created: note created once, route moves to it
    Created --> Saved: autosave
    Created --> Gone: server refuses (record disappears)
```

### Starting

- **New note.** The "New note" button beside the sidebar's "Notes" heading, "New page" on the Notes screen header, "New page" on a folder or section row (it opens that container first and puts the note inside it), the "New page" palette command (also found as "new note" or "new file"), and a click on a wikilink or a missing node of the link graph. A missing page opens with its title already filled in from the link text.
- **New folder, new section.** Buttons beside the sidebar's "Notes" heading ("New folder", "New section"), the Notes screen's "New page" menu, and the "New folder" and "New section" menu items on rows. The row is created at once, titled "New folder" or "New section", the container it is in opens, and its rename field opens ([rename a page](rename-a-page.md)). A new section is always at the top level.
- **Template.** Choosing a template creates a note from it ([templates](templates.md)).
- **New note from the browser extension, share targets and import** are covered in their own documents.

### Ending at once

- A new note screen left without typing creates nothing. The user sees no row appear.
- A new folder or section whose rename is ended at once keeps its title and exists ([rename a page](rename-a-page.md#ending-at-once)).

### Becoming extended

The first change to the title or text on the new note screen creates the note on this device, once. It gets a local id and shows in the tree at once. A title typed first shows in the tree as typed. A note with no title shows as "Untitled".

### While extended

The route moves from `page/new` to the new note, so a second change updates the same note, not a second one. The editor keeps the cursor and text. Saving works as in the [page editor](page-editor.md).

### Finishing

The create is queued and sent ([records and sync](../foundations/records-and-sync.md)). When the server accepts it, the note takes its server id and the route follows. If the server refuses it, the note disappears from the tree, the editor shows "This page was deleted." and an error note shows the reason. Writes made to the note meanwhile are sent after the create.

A new note is created at the top level, or inside the container it was made from, with position 0. The title is not unique: a second note with the same title is allowed.

> Technical note: `page/new` is not a record. The note is created on the first change and the route is then replaced. A blank new note that is left is never sent.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| From a folder or section menu | The container opens and the note is created inside it. | No effect. |
| From a wikilink to a missing page | Title filled in from the link. | The user can change it before saving. |
| From the palette | Opens in the current tab. | No effect. |
| Double click on "+" | A new tab opens (preference on). | No effect. |
| Ctrl, Cmd, Shift or Alt click | Opens at once in the current tab. | No effect. |
| Encrypted workspace, key on this device | The note is created sealed. | No effect. |
| Encrypted workspace, no key | Creating is refused by the server. | The note disappears and an error note shows. Not confirmed. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the blank note. In a rename field: closes it, keeps the new row. | The text stays. |
| Click outside | No effect. | No effect. |
| Navigate away | A blank new note is discarded. | The note is kept and saved first ([navigation](../foundations/navigation.md#finishing)). |
| Switch workspace | The screen closes. | The note is saved on leaving and its queued create stays in this workspace's outbox ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing was created. | A change on its timer is saved on this device. The create is kept and sent next time. |
| Server unreachable | No effect. | The note is created and shows at once. The create waits in the outbox. |
| Signed out | The screen is gone. | The queued create is kept and sent when the same person signs in to the same workspace. |
| Key unavailable | No effect. | The create is refused and the note disappears. Not confirmed. |
| Changed elsewhere | No effect. | No effect. |
| Deleted elsewhere | Not applicable. | Not applicable until the create is accepted. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can create pages. An API token needs a scope that writes pages.

**Encryption.** The title and body are sealed together before sending.

**Offline and sync.** A new note shows at once and is created when the server is back. Later writes wait for the create.

**Other devices and members.** They see the note within 30 seconds, after the create is accepted.

**History and undo.** No undo. The user can delete the note ([delete and restore a page](delete-and-restore-a-page.md)).

**Containers.** A page made from a folder or section menu goes inside it. Folders are never made under a note. A section is only made at the top level.

**Archived and locked state.** A new note is active and not locked.

**Workspace folder.** On the desktop app the file is written after the next sync, named from the title ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** A new note is not published.

**Extensions.** Extensions see the note after the create is accepted.

**AI and MCP.** The AI and MCP clients can create pages. They appear after the next sync.

**Notifications and webhooks.** An accepted create fires the `page.created` webhook.

**Preferences.** "Double-click opens in a new tab" decides whether a double click on "+" opens a new tab.

## Edge cases

- **Blank note discarded.** A note with an empty title (or "Untitled") and an empty body is discarded when the user leaves it, including a note created by typing and then deleting all the text.
- **A missing-page link** to the same title clicked twice opens two new note screens; creating both makes two notes with the same title.
- **Titles over 200 characters** are refused by the server after creation: the note disappears.
- **Several "New folder" rows** can exist with the same title.
- **A wikilink to a title that is then created** resolves at once ([links and backlinks](links-and-backlinks.md)).

## Open questions and verification

- A note whose title and text were typed and then fully deleted counts as blank (the editor checks that both are empty or the title is "Untitled"), and is discarded when the user leaves it.
- Looks like a bug: a creating refusal removes the user's typed text with only an error note. See [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).
- Kept tests: `clients/app/test/pages.test.tsx` "creates a new page once and moves the route to it". The nesting tests are listed in [move a page](move-a-page.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
