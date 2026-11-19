# Command palette

## Summary

The command palette is a box that opens over the app for finding screens, records and commands by typing. It opens with Alt+K on Linux and Windows and Cmd+K on macOS, or from the "Search and commands" button. Its field says "Search or run a command". Typing filters a list; Enter runs the highlighted row. Each row shows its name, its shortcut if it has one, and its kind ("This page", "Go", "Do", "Workspace", "Extension", "Page", "Project", "Routine", "Task", "Done", "Search"). Once there is a query, the last row is "Search everything for “<query>”", which opens the Search screen.

## The simple case

The user presses Alt+K and types "tsk". The first row is "Tasks" (its letters appear in order). They press Enter. The palette closes and Tasks opens in the current tab.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Alt+K, Cmd+K or the "Search and commands" button
    Open --> Closed: Escape or click outside (focus returns)
    Open --> Typing: first character
    Typing --> Closed: Enter or click runs the row (commit)
    Typing --> Search: last row "Search everything for ..."
    Search --> Closed: opens the Search screen
    Typing --> Typing: server results arrive
```

### Starting

Open with the shortcut or the "Search and commands" button (in the sidebar header, tooltip "Search and commands (Alt+K)" or "(⌘K)" on macOS; on a narrow window, in the bar at the top). Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F also open it, except when the page editor handles the key first: in the page editor Ctrl+K and Cmd+K run the editor's link command. Shift with Alt+K does not open it. No shortcut opens it while another dialog is open. The query is empty and the field is focused.

### Ending at once

Escape closes it with nothing run, and focus returns to what had it before the palette opened (the "Search and commands" button when that opened it).

### Becoming extended

The first character filters the list. A row matches on its name or on its other words (for example "quick add" finds "Capture"). Each text scores, best first: starts with the query, the query starts a later word (it follows a space), contains the query, contains the query's letters in order. A match on the name ranks above the same kind of match on another word. Equal scores keep the list's own order: the open page's actions, then screens and app commands, then extension views and commands, then pages, projects, routines and open tasks. At most 20 rows show, plus the "Search everything for “<query>”" row, which is always last once the trimmed query is not empty. With at least 2 characters and fewer than 4 local matches, the app also asks the server 250 ms after the last keystroke.

### While extended

Up and Down move the highlight; moving the pointer over a row highlights it. Typing narrows the list and moves the highlight to the first row. Server results (pages, tasks including done ones shown as "Done", routines and projects) are added after the local rows when they arrive, without repeating a row of the same kind and name; the 20-row limit still applies. A new keystroke drops the server results and cancels a request that has not been sent.

Page actions, kind "This page", are listed first and only while a page is open: "Read mode", "Edit mode" and "Markdown source" (the current mode left out), "Publish page" or "Publish settings", "Copy public link" and "Unpublish page" (when published), "Add to favorites" or "Remove from favorites", "Duplicate page", and "Archive page" or, on an archived page, "Restore page".

### Finishing

Enter or a click closes the palette, then runs the row. Rows that open a screen or record open at once in the current tab; a server project row opens a new tab. "Archive page" on a published page asks "Delete “<title>” and unpublish it?" with "Delete and unpublish", and archives and goes to the Pages screen once confirmed; on a page that is not published it archives without asking. "Reload app" reloads the app. The last row opens the Search screen with the query in its field.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Linux, Windows | Alt+K. | No effect. |
| macOS | Cmd+K. | No effect. |
| In the page editor | Ctrl+K and Cmd+K run the editor's link command, so on macOS the palette shortcut does not open it from the editor. Alt+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F still open it. | No effect. |
| On a page | Page actions are listed first. | No effect. |
| Not on a page | No page actions. | No effect. |
| AI turned on | An "Ask AI" row (Mod+J) is listed. | No effect. |
| Encrypted workspace | Server search cannot see sealed text; local matches work on the titles this device can open. | No effect. |
| Narrow window | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes. | Closes; nothing runs. |
| Click outside | Closes. | Closes. |
| Navigate away | App shortcuts do not act while it is open, so only its own rows navigate, after it has closed. | The same. |
| Switch workspace | Only through its own "Switch to <name>" row, which closes the palette first. | The same. |
| Window hidden or closed | The palette is gone. | The query is lost. |
| Server unreachable | Local rows still work. | Server results do not arrive and no error is shown; local rows stand on their own. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | A locked page has an empty title, so no query matches it. | Same. |
| Changed elsewhere | Records added elsewhere appear after sync. | Same. |
| Deleted elsewhere | The row disappears. | A server row for a page deleted since opens the page screen, which shows "This page was deleted." |
| Input changes | No effect. | Any key not in the list is typed into the field. |

## Interactions with other systems

**Permissions.** Commands that need the owner are refused by the server.

**Encryption.** Sealed text is not searched on the server.

**Offline and sync.** Local rows work offline.

**Other devices and members.** None.

**History and undo.** None.

**Containers.** "Switch to <name>" for each other workspace and "New workspace", kind "Workspace".

**Archived and locked state.** "Archive page" asks only when the page is published. An archived page offers "Restore page". Archived pages are not among the local rows.

**Workspace folder.** "Open workspace folder" is listed when the workspace folder is on and the platform can open it.

**Publishing.** "Publish page" or "Publish settings", and on a published page "Copy public link" and "Unpublish page".

**Extensions.** Extension views are listed as "Go" rows. Extension commands are listed as "<extension name>: <command name>", kind "Extension".

**AI and MCP.** "Ask AI" (Mod+J) is listed when AI is turned on. No MCP rows.

**Notifications and webhooks.** "Notifications" opens the notifications popover.

**Preferences.** The theme rows ("Light theme", "Dark theme", "Match system theme") leave out the current theme.

## Edge cases

- An empty query shows the first 20 rows in list order and no "Search everything" row.
- Over 20 matches: only the top 20 show, then the "Search everything" row.
- In the page editor Ctrl+K and Cmd+K belong to the editor; Ctrl/Cmd+P and Ctrl/Cmd+Shift+F still open the palette there.
- Pressing a palette shortcut while the palette is open does nothing.

## Open questions and verification

- Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F also open the palette except when the page editor handles the key first, as [actions and input](../foundations/actions-and-input.md#starting) records. Whether these earlier chords stay is an [owner question](../owner-questions.md).
- **Looks like a bug:** on macOS, Cmd+K is both the palette shortcut and the editor's link command, so the palette's own shortcut does nothing while the page editor has focus.
- Not confirmed: which commands the server refuses for a member who is not the owner.
- Kept tests: `clients/app/test/palette.test.tsx` "opens on its shortcut on %s and not on the other chord"; "opens from the search button and gives focus back to it on Escape"; "finds pages by scattered letters and hands the query to the full search"; "lists page actions only on a page, and switches modes and opens publishing from there"; "asks before archiving a published page and archives once confirmed"; "reloads the app". `clients/app/test/app.test.tsx` "opens the workspace menu and the palette from the shell" (listed in [sidebar](sidebar.md)).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
