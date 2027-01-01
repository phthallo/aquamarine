# Page tree

## Summary

The page tree is the nested list of sections, folders and notes. It shows what the workspace holds and is how the user opens a note, opens and closes folders and sections, and reaches the actions on a page (rename, icon, favorite, duplicate, move, archive or delete) through a context menu.

The tree appears twice: in the sidebar under the "Notes" heading, and on the Notes screen (Ctrl+4 in the desktop app, Alt+4 in the web app) with extra detail on each note row, while that screen is in List view ([note gallery](note-gallery.md)). Each tree keeps its own state; both show the same pages. Only active pages are in the tree. Archived pages are listed on the Notes screen only ([delete and restore a page](delete-and-restore-a-page.md)). The sidebar also lists favorite notes above its tree. The tree works offline from this device's copy of the records, and in an encrypted workspace it shows every page, including notes this device cannot open.

## The simple case

The user sees loose folders and notes first, then each section with what it holds. Sections start open and folders closed. They click the "Specs" folder and it opens, showing its notes. They click the note "API"; after the double-click window the note opens in the current tab ([actions and input](../foundations/actions-and-input.md#starting)). The tree stays as it was. In the sidebar tree the open note's row is marked as the current page.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Waiting: plain click on a note row (double-click opens a tab is on)
    Waiting --> Idle: window ends (note opens in the current tab)
    Waiting --> Idle: second click (note opens in a new tab)
    Idle --> Idle: click or Enter on a folder or section (toggle)
    Idle --> MenuOpen: right click, context-menu key, or the actions button
    MenuOpen --> Idle: Escape or click outside (discard)
    MenuOpen --> Idle: item picked (commit, runs after the menu closes)
    Idle --> Pressed: pointer down on a note or folder row
    Pressed --> Idle: release under 5 px (click)
    Pressed --> Idle: drag, see move a page
```

### Starting

- **What the tree shows.** Top level first: folders, then notes, then the sections. Inside any container: folders, then notes. Within each group, rows are sorted by the page's position, then by title (case-insensitive, by the system's locale rules). The app never sets a position, so rows are in title order unless something else set one ([move a page](move-a-page.md#edge-cases)). A page with no title shows "Untitled".
- **Notes.** A note row is a link with the note's icon (a document glyph when it has none) and its title. A note that has notes under it shows them indented below it; there is no arrow to close them.
- **Folders.** A folder row shows an arrow, its icon (an open or closed folder glyph when it has none) and its title. A closed folder with contents shows a count of what it holds. A folder is closed until the user opens it. Opening or closing is remembered on this device.
- **Daily notes.** In the top-level "Daily notes" folder, notes titled with a date are listed by year and then by month: "2026", "December", then the notes. The folder's own subfolders come before the years, and its other notes, canvases and templates after them. The year and month rows look like folder rows but are not folders: they have no menu, star or "…" button, and cannot be renamed, selected or dragged. The current year and month start open and the others closed; opening or closing one is remembered on this device. A page dropped on one goes into "Daily notes" itself. In the sidebar, a daily note under a month shows its date with no icon and no star button; "Star" is in its menu.
- **Sections.** A section row shows an arrow and its title, with no icon. A section is open until the user closes it. An open section with nothing in it shows "Drag notes or folders here". An empty workspace shows "No notes yet".
- **Star on touch screens.** The star button shows on a favorite note and on the open note; on other rows it is gone and takes no taps. With a mouse it shows on hover and focus. The dates under a month in the sidebar have no star button.
- **Notes screen detail.** Each note row also shows a star when the note is a favorite, up to three of its tags, and when it was last edited. The Notes screen tree does not mark the open note. The screen's header holds "Today's note" and a "New note" button, which puts the note in the folder last pressed in the tree, as the sidebar's does, with "New folder" and "New section" beside it, and an "Archived" section lists archived pages below the tree.
- **Favorites in the sidebar.** When any note is a favorite, the sidebar lists the favorite notes by title, in title order, above the tree, as a group named "Favorite notes". Each row shows the note's icon (a star when it has none) and opens the note; the open note is marked. A note leaves the list when it is unmarked or archived.
- **Sidebar header.** Above the tree are "New note", its "More new items" menu (Note, Daily note, Canvas, Section) and "New folder" ([sidebar](../shell/sidebar.md)).
- **Opening a menu.** Right click, the context-menu key, the "…" button at the right of a row (its label is "<title> actions"), or a finger's 400 ms hold and lift ([hold menu](../foundations/drag-and-drop.md#the-hold-menu)). On touch screens (hover: none) the button is always visible and 44 px, so the hold is a shortcut. On phones the menu is a sheet with the row's title on top; on tablets it opens under the lifted row. The menu depends on the kind of row, see Finishing.
- **Keyboard.** The tree is one Tab stop: the row last focused, the open note or the first row. Up, Down, Home and End move between rows. Right opens a folder or section, then goes to its first row; Left closes it, then goes to the row it is in. Enter opens a note and opens or closes a folder or section. F2 starts a rename ([rename a page](rename-a-page.md)). A letter or digit goes to the next row whose title starts with it, except one that is a shortcut, such as J, K, F and M ([actions and input](../foundations/actions-and-input.md)). Shift+F10 or the Menu key opens the row's menu with its first item highlighted.

### Ending at once

- A click on a folder or section opens or closes it at once. It does not wait for the double-click window.
- A click on a note row opens the note ([actions and input](../foundations/actions-and-input.md#starting) for when and where). The row is a link, so Ctrl, Cmd, Shift and Alt clicks and Enter open at once in the current tab.
- Closing a menu with Escape or a click outside changes nothing.

### Becoming extended

- A plain click on a note row with "Double-click opens in a new tab" on waits out the double-click window. Nothing on screen changes during it.
- A press that moves 5 px or more on a note or folder row becomes a drag ([move a page](move-a-page.md)). Section rows cannot be dragged.
- A rename field replaces a row's title ([rename a page](rename-a-page.md)).

### While extended

While the window runs, a second click on the same note opens it in a new tab and the current tab does not change. While a menu is open, the rest of the window cannot be clicked: the first click outside closes the menu.

### Finishing

**Opening a note.** The tab shows the note in the page editor, in edit mode ([page editor](page-editor.md)). The tree does not open the folders above it, so a note opened from a link or the palette may be hidden inside a closed folder.

**Opening and closing a folder or section.** The arrow turns, the contents show or hide, and the choice is saved on this device. The sidebar tree and the Notes screen tree each read the saved choice when they are built and then keep their own copy. Opening a folder in one does not open it in the other until that one is built again.

**Context menu items.**

| Row | Items |
|---|---|
| Note | "Open"; "Open in new tab" (where tabs exist); "Rename" (F2); "Add icon" or "Change icon"; "Add to favorites" or "Remove from favorites"; "Duplicate"; "Move to"; "Archive" |
| Folder | "New note"; "New folder"; "Rename" (F2); "Add icon" or "Change icon"; "Move to"; "Delete" |
| Section | "New note"; "New folder"; "Rename" (F2); "Delete" |

"Move to" is missing when the page has nowhere to go (always for a section). On a locked note "Rename" is disabled and reads "No key on this device". A menu item runs after the menu has closed ([actions and input](../foundations/actions-and-input.md#starting)). What each item does: [rename](rename-a-page.md), [create](create-a-page.md), [move](move-a-page.md), [archive and delete](delete-and-restore-a-page.md), [icon, favorite, duplicate and open in new tab](page-actions.md). "New note" and "New folder" on a folder or section open it first.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl, Cmd, Shift or Alt on a note click | Opens at once in the current tab. | No effect. |
| Double click on a note, preference on | Opens in a new tab. | No effect. |
| Double click on a note, preference off (default) | The first click opens it; the second starts a rename. | No effect. |
| Double click on a folder or section | Opens and closes it again, then starts a rename. | No effect. |
| Middle click on a note | Follows the system default for a link. Not confirmed. | No effect. |
| Right click | Opens the menu. Never starts a drag. | No effect. |
| Narrow window | The sidebar tree is in the drawer. Same behaviour. | No effect. |
| Web app | Same. The open and closed choices are kept in this browser. | No effect. |
| Encrypted workspace, note locked on this device | The row shows like any note. Its title shows as "Untitled" when this device has never read it. Opening it shows a message instead of the text. | No effect. |
| Note being created on this device | The row shows at once. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes an open menu or rename field. With nothing open, no effect. | Ends a drag with nothing moved. A waiting click still opens its note. |
| Click outside | Closes an open menu. A waiting click still opens when its window ends. | A drag cannot meet a click. |
| Navigate away | A waiting click opens its note first, then the new navigation runs ([navigation](../foundations/navigation.md#while-extended)). The Notes screen tree is closed with its screen. | Same. |
| Switch workspace | The tree is rebuilt from the new workspace. Open and closed choices are kept by page id, so they do not carry over. Those for the years and months of daily notes are kept by date, so they do. | A drag ends. A rename field is lost; a write already queued stays queued for its workspace. |
| Window hidden or closed | No effect. The open and closed choices are already saved. | A drag ends. |
| Server unreachable | No effect. The tree is drawn from this device's copy. | Same. |
| Signed out | The app returns to sign-in; the tree is gone. | Same. |
| Key unavailable | Locked notes stay in the tree. | Same. |
| Changed elsewhere | The tree redraws within 30 seconds with the new titles, icons, tags and places. A row you have a write waiting for keeps this device's version ([records and sync](../foundations/records-and-sync.md)). | A drag keeps its item. A rename field keeps its text. |
| Deleted elsewhere | The row disappears. | A menu on the row stays open until closed. Not confirmed what picking an item does. A drag of the row drops onto nothing. |
| Input changes | No effect. | The system cancelling the pointer ends a drag with nothing moved. |

After any of these the user is left on the same screen with the tree as the records now stand.

## Interactions with other systems

**Permissions.** Every member sees the whole tree and can use every item. A token scope applies only to API clients, not to this screen.

**Encryption.** Page titles are sealed in an encrypted workspace. The tree shows titles this device has opened. A locked note shows its last known title, or "Untitled". See [locked records](../encryption/locked-records.md). Moving, archiving, icons and favorites need no key and work on locked notes. Rename and duplicate do not ([rename a page](rename-a-page.md), [page actions](page-actions.md)).

**Offline and sync.** The tree is drawn from this device's copy. Writes made from the menu are queued ([records and sync](../foundations/records-and-sync.md)). The app loads notes 200 at a time until the server has no more, archived ones included, so a large workspace is complete after the last page arrives.

**Other devices and members.** Their changes arrive within 30 seconds. The open and closed choices are never shared; each device has its own.

**History and undo.** Archiving a note and moving a page show a status note with "Undo" ("Archived <title>", "Moved <title>"). Deleting a folder or section shows "Deleted <title>. Its contents moved up a level." with no Undo. Rename has no undo.

**Containers.** Sections hold folders and notes. Folders hold folders and notes. A note can hold notes (shown indented under it) when the nesting was made by an import, the workspace folder, the API or the AI; the tree itself cannot make that. A page whose parent is archived or missing shows at the top level.

**Archived and locked state.** Archived pages are not shown. Locked notes are shown, see Encryption.

**Workspace folder.** The tree order is not written to disk. Sections are written to `.aquamarine/sections.json`. See [workspace folder](../workspace-folder/workspace-folder.md).

**Publishing.** No visible mark in the tree. A published note shows no globe or dot here.

**Extensions.** No interaction.

**AI and MCP.** A row can be selected as context for the AI bar by its page reference. Pages the AI creates or moves appear after the next sync.

**Notifications and webhooks.** No interaction in the tree. Changes made from it fire the webhooks of the underlying write.

**Preferences.** "Double-click opens in a new tab" and "Double-click speed" decide how a note click and double click behave.

## Edge cases

- **Duplicate titles** show as separate rows in title order.
- **Many rows.** The tree draws every active page. There is no search or filter in it.
- **A row opened by route stays marked** in the sidebar tree only while it is visible. Opening a note hidden in a closed folder marks nothing.
- **Dragging a row from another screen** (search results, a tag's page list, the Recent notes widget) onto the tree moves that page ([move a page](move-a-page.md)).
- **Sections cannot be reordered.** Their order is title order.

## Open questions and verification

- **The sidebar tree and the Notes screen tree** each keep their own open and closed choices while shown. A toggle in either saves only that folder or section, so after a reload each tree shows the choices made in both.
- Middle click on a note row and Space in the tree are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "keeps sections at the top level and moves a folder's pages up when it is archived". `clients/app/test/app.test.tsx` "lists favorite notes in the sidebar above the note tree". The rename tests belong to [rename a page](rename-a-page.md). `clients/app/test/page_tree.test.tsx` "keeps the folders opened in each of two trees across a reload", and the "daily notes" group for the year and month rows. No kept test covers the context menu or the "Move to" list.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
