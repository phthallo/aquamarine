# Rename a page

## Summary

Renaming changes the title of a note, folder or section from the page tree, without opening it. The title turns into a text field in place, the user types, and Enter or clicking away saves it. The new title shows everywhere at once and is sent to the server in the background ([records and sync](../foundations/records-and-sync.md)).

Rename works in both page trees: the one in the sidebar and the one on the Pages screen. Each tree has its own rename field; renaming in one does not open a field in the other, though both show the new title after it is saved. While a row is being renamed, its title is a text field with the whole title selected.

A note's title can also be changed in the page editor's title field; that belongs to the page editor document. This document covers renaming from the tree only.

## The simple case

The user selects a note in the sidebar and presses F2. The title becomes a field with the text selected. They type "Weekly review" and press Enter. The field closes, the row reads "Weekly review", and every tab, link and search result that shows the note's title shows the new one. The tree stays as it was: the same row stays selected and no note opens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Row
    Row --> FieldOpen: F2, double click, context menu Rename, or a new folder or section
    FieldOpen --> Row: Escape (discard)
    FieldOpen --> Row: Enter or focus leaves, text unchanged or blank (nothing sent)
    FieldOpen --> Dirty: first change to the text
    Dirty --> Row: Escape (discard)
    Dirty --> Saved: Enter or focus leaves (commit)
    Saved --> Row: server accepts
    Saved --> Row: server refuses (title reverts, error note)
```

### Starting

A rename field opens on a row in any of these ways:

- **F2** with the row focused. Works for notes, folders and sections.
- **Double click** on a folder or section row. On a note row, only when "Double-click opens in a new tab" is off; with it on (the default), a double click on a note opens it in a new tab instead ([actions and input](../foundations/actions-and-input.md#starting)).
- **Context menu**, "Rename" (the menu shows F2 beside it). The field opens after the menu has closed, so it keeps focus.
- **New folder** or **New section**, from the tree's header or a row's context menu. The new row is created at once, titled "New folder" or "New section", its parent opens, and its rename field opens.

The field shows the current title, is focused, and has the whole title selected. Nothing is captured or sent yet.

A double click on a folder also toggles it open and closed with each of its two clicks, so the folder ends as it was before the double click.

### Ending at once

If the user presses Enter or leaves the field without changing the text, the field closes and nothing is sent. The same happens when the text is blank or only spaces: the old title stays. Escape closes the field with nothing sent.

For a new folder or section, ending at once leaves it titled "New folder" or "New section". The folder or section itself is already created and stays.

### Becoming extended

The first change to the text makes the field dirty. The row shows only the field; the old title is not shown anywhere in this tree until the field closes. The other tree, tabs and the editor still show the old title.

### While extended

- Typing edits the field. There is no length limit in the field.
- Clicking inside the field moves the cursor. It does not open the note or toggle the folder.
- Clicking the folder row around the field does not toggle the folder.
- Pressing on the field and moving the pointer selects text. It never starts a drag of the row.
- Single-letter shortcuts and list keys do not act, because a field has the keyboard.

### Finishing

**Enter** commits. **Focus leaving the field** also commits: clicking anywhere else, Tab, or switching to another window.

On commit, spaces at both ends are removed. If the result is blank, or equal to the old title, nothing is sent. Otherwise:

1. The title changes on this device at once: in both trees, the tab name, an open editor (unless the user is typing in it, see below), links and search on this device.
2. One write is queued with the new title only, and sent in the background ([records and sync](../foundations/records-and-sync.md)).
3. When the server accepts it, nothing visible changes.
4. When the server refuses it, the title goes back to the server's version and an error note shows the reason for 6 seconds. The field does not reopen; the text the user typed is gone.

Folders and sections are renamed the same way. Renaming a folder changes nothing about the notes inside it, except where they are written in the workspace folder (below).

There is no undo for a rename. To go back, the user renames again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| "Double-click opens in a new tab" on (default) | Double click on a note opens a new tab; use F2 or the context menu to rename it. Folders and sections still rename on double click. | No effect. |
| "Double-click opens in a new tab" off | Double click on a note row renames it. The first click of the double click has already opened the note in the current tab. | No effect. |
| Ctrl, Cmd, Shift or Alt with a double click | No effect on renaming. | No effect. |
| Sidebar tree or Pages screen tree | Same behaviour; each has its own field. | No effect. |
| Narrow window | Same, in the sidebar drawer. | No effect. |
| Web app | Same. | No effect. |
| Encrypted workspace, key on this device | Same for the user. The title is sent sealed together with the note's body. | No effect. |
| Encrypted workspace, note locked on this device | The field opens. The commit is refused (see Cancel and interrupt). | No effect. |
| Member (not owner) | Same as owner. | No effect. |
| Published note | Same. The public page keeps its old title until the note is published again; the note shows "Changes not published". | No effect. |
| A note queued for creation on this device | Same; the rename is sent after the create. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Field closes, nothing sent. | Field closes and the typed text is discarded, nothing sent. Not confirmed on every desktop engine; see Open questions. |
| Click outside | Field closes, nothing sent. | Commits the typed text. |
| Navigate away | By click: focus leaves first, as Click outside. By keyboard shortcut in the sidebar tree: the field stays open. On the Pages screen tree, the screen closes with the field; whether the text commits is not confirmed. | Same. |
| Switch workspace | The tree is rebuilt; the field is gone. | The typed text is lost. A rename committed but still queued is also lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Switching to another window takes focus from the field and closes it, nothing sent. Closing the window: field gone. | Switching to another window commits. Closing or reloading: the typed text is lost; a committed rename still queued is kept on this device and sent next time. |
| Server unreachable | No effect. | Commit works; the write waits in the outbox and is sent when the server is back. |
| Signed out | The app returns to sign-in; the field is gone. | The text is lost; a queued rename is lost. |
| Key unavailable | The field opens with what the row shows. | Commit shows the new title, then the server refuses it: the title reverts and an error note shows. |
| Changed elsewhere | If the title arrives changed from another device, the row shows the new title. | The row may be redrawn with the other device's title, replacing the user's text. Not confirmed. On commit, last write wins: there is no conflict check for titles. |
| Deleted elsewhere | The row disappears with the field. | Same; the text is lost. Not confirmed whether the field commits as it disappears. |
| Input changes | No effect. | No effect: the field takes keyboard input only. |

After any of these the user is left on the same screen, with the same row focused or with nothing focused, and the title is either the old one or the new one. The field never stays open after an interrupt that removes the tree.

## Interactions with other systems

**Permissions.** Any member can rename any page in the workspace. An API token needs a scope that writes pages; without it the server refuses.

**Encryption.** In an encrypted workspace the title is sealed together with the body, so renaming from the tree sends both. On a note this device cannot open, the rename is refused. The page editor's code says a locked note can still be renamed; it cannot. See Open questions.

**Offline and sync.** A rename is saved locally and queued. Offline, it shows at once and is sent when the server is back.

**Other devices and members.** They see the new title within 30 seconds, or when their window becomes visible. Titles have no conflict check: if two devices rename the same page, the one the server receives last stays.

**History and undo.** No undo. The page's previous title is not kept anywhere the user can see.

**Containers.** Renaming does not move a page. A section stays at the top level; a folder keeps its contents.

**Archived and locked state.** Archived pages are not in the tree and cannot be renamed from it. Locked notes: see Encryption.

**Workspace folder.** On the desktop app, the note's file is renamed after the next sync to match the new title. Characters not allowed in file names (`\ / : * ? " < > |`) become `-`. Renaming a folder moves the files of every note under it to the new folder name. A section is not a folder on disk; its new name is written to `.aquamarine/sections.json`. If another note in the same folder already has that file name, the renamed note gets a different file name.

**Publishing.** Renaming a published note does not change the public page: the public page keeps the title it was published with. Once the rename is accepted, the note's publish button shows the "Changes not published" dot until it is published again. The public address does not change.

**Extensions.** Extensions see the new title the next time they read the page.

**AI and MCP.** The AI and MCP clients see the new title once the rename is accepted.

**Notifications and webhooks.** An accepted rename fires the `page.updated` webhook.

**Preferences.** "Double-click opens in a new tab" decides whether a double click on a note renames it.

## Edge cases

- **Links by the old title.** Wikilinks are found by title or alias. Renaming does not rewrite `[[Old title]]` in other notes, so those links become links to a missing page, and the renamed note loses them as backlinks. An alias for the old title in the note's properties keeps them working.
- **Titles longer than 200 characters** can be typed, show at once, and are then refused by the server: the title reverts and an error note shows.
- **Duplicate titles** are allowed. Two notes with the same title make `[[Title]]` ambiguous; which one it opens belongs to the links document.
- **Daily notes** are found by their date title (for example `2026-11-11`) and the "Daily notes" folder by its name. Renaming today's daily note means opening the daily note makes a new one; renaming the "Daily notes" folder means a new folder is made next time. Renaming the "Daily note" template stops it being used for new daily notes.
- **A new folder or section** that is never renamed keeps the title "New folder" or "New section". Several can exist with the same title.
- **Enter followed by focus loss.** Enter closes the field; if the engine also reports focus leaving as the field is removed, the same rename may be sent twice. Harmless but not confirmed.
- **Escape in a narrow window** may also close the sidebar drawer, since the drawer listens for Escape too.

## Open questions and verification

- **Escape may commit.** Escape closes the field by removing it. If the desktop engine (WebKitGTK, WebView2, WKWebView) reports focus leaving a field as it is removed, the typed text is committed instead of discarded. The kept test runs in a test DOM and does not settle this. P1 on each platform.
- **Looks like a bug: renaming a locked note is refused.** The page editor says a note this device cannot decrypt can still be renamed, but in an encrypted workspace the title is sealed with the body, which this device cannot read, so the server refuses the write. Expected either rename working or the Rename item being unavailable on locked notes.
- **Looks like a bug: rename lost under an open editor.** If the same note is open in the page editor and the user is typing in it ("Editing") or it is saving, the rename from the tree is not applied to the editor, and the editor's next save sends its own (old) title, undoing the rename.
- **Looks like a bug: no length limit in the field.** The server limit is 200 characters; the field accepts more and the rename is refused afterwards with the text lost.
- **Changed elsewhere while typing** may replace the user's text. Not confirmed.
- **Wikilinks are not updated on rename.** Product call: whether rename should rewrite links in other notes, as Obsidian offers.
- Kept tests: `clients/app/test/pages.test.tsx` "renames a page with F2, and with a double click only when double-click opens a tab is off". No kept test covers the 200-character title limit (`app/models/page.rb`) or the refusal path for a rename. Workspace folder naming: `clients/app/test/vault.test.js` "names files as the server's export does and fills in frontmatter".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
