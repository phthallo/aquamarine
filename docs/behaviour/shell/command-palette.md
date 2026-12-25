# Command palette

## Summary

The command palette is a box that opens over the app for finding screens, records and commands by typing. It opens with Alt+K on Linux and Windows and Cmd+K on macOS, or from the "Search and commands" button. Its field says "Search or run a command". Typing filters a list; Enter runs the highlighted row. Each row shows its name, its shortcut if it has one, and its kind ("This page", "Go", "Do", "Workspace", "Extension", "Note", "Project", "Routine", "Task", "Done", "Saved", "Search"). Once there is a query, the last row is "Search everything for “<query>”", which opens the Search screen. When AI is turned off, Ctrl+J (Cmd+J on macOS) opens it too, with the cursor in its field. Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F no longer open it.

## The simple case

The user presses Alt+K and types "lst". The first row is "Lists" (its letters appear in order). They press Enter. The palette closes and Lists opens in the current tab.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Alt+K, Cmd+K, Ctrl/Cmd+J with AI off, or the "Search and commands" button
    Open --> Closed: Escape (focus returns) or click outside
    Open --> Typing: first character
    Typing --> Closed: Enter or click runs the row (commit)
    Typing --> Search: last row "Search everything for ..."
    Search --> Closed: opens the Search screen
    Typing --> Typing: server results arrive
```

### Starting

Open with the shortcut or the "Search and commands" button (in the sidebar header, tooltip "Search and commands (Alt+K)" or "(⌘K)" on macOS; on a narrow window, in the bar at the top). It opens from inside the page editor and the AI's fields too, and words typed there stay; the editor's link command is Ctrl/Cmd+Shift+K. Shift with Alt+K does not open it, and neither does Alt+K on a Mac or Cmd+K elsewhere. No shortcut opens it while another dialog is open. The query is empty and the field is focused.

### Ending at once

Escape closes it with nothing run, and focus returns to what had it before the palette opened (the "Search and commands" button when that opened it). When its row was drawn again meanwhile, the same record's new row takes focus. A note keeps its caret or selection, and doesn't scroll to it.

### Becoming extended

The first character filters the list. A row matches on its name or on its other words (for example "log my day", "journal" and "quick add" find "Capture", and "new page" finds "New note"). Each text scores, best first: starts with the query, the query starts a later word (it follows a space), contains the query, contains the query's letters in order. A match on the name ranks above the same kind of match on another word. Equal scores keep the list's own order: the open page's actions, then screens and app commands, then extension views and commands, then pages, projects, routines and open tasks. At most 20 rows show, plus the "Search everything for “<query>”" row, which is always last once the trimmed query is not empty. With at least 2 characters and fewer than 4 local matches other than letters in order, the app also asks the server 250 ms after the last keystroke, and its results go below the local matches and above the letters-in-order ones, so "dec" lists a note that says "19 Dec" above "Settings: Sign-in and devices". A daily note and an open task with a due date also match the day written out, "14 December 2026", so a month's name finds them in any date format.

### While extended

Up and Down move the highlight; moving the pointer over a row highlights it. Typing narrows the list and moves the highlight to the first row. Server results (pages, tasks including done ones shown as "Done", routines and projects) are added after the local rows when they arrive, and a record already in the list is not repeated. Two records with the same name each have a row. Notes with the same name show their folder after "Note", also when the other one is a saved page. A saved page shows only "Saved", which is its folder. Finished tasks with the same name share one row, because a repeating task leaves a finished copy each time, and so do extension records with the same name. The 20-row limit still applies. When they arrive, the highlight stays on its row if the person moved to it, or if the row's name or another name for it has the words typed. Otherwise it goes to the first result. "Ask AI about …" and "Search everything for …" quote the words typed, but the highlight moves from them to a result. When a page, task or saved page matched by its text and not its name, the line that matched is shown under its name. The match, or each of the separate words, is in bold. A list too narrow for the line leaves out its start first, so the match stays in view. It shows a link's words without its address, and leaves out the marks of headings, quotes, lists and checkboxes. A row has no line when its name has the words, when it isn't a page, task or saved page, or when the match is only in the note's properties, a link's address or marks that the line leaves out. The results are added as soon as they arrive, also under a resting pointer. While a row is pressed, they wait until the button or finger is lifted, or a scroll takes over the press, but no longer than two seconds after the press began. A new keystroke drops the server results and cancels a request that has not been sent.

Actions of the open screen, kind "This page", are listed first. On a page: "Read mode", "Edit mode" and "Markdown source" (the current mode left out), "Writing mode" or "Leave writing mode" (Mod+Shift+Enter), "Open suggestion at cursor" (Alt+Enter, not in read mode), and, once the page is saved, "Publish page" or "Publish settings", "Copy public link" and "Unpublish page" (when published), "Add to favorites" or "Remove from favorites", "Duplicate note", "Show graph for this note" (opens the note's link graph, see [links and backlinks](../notes/links-and-backlinks.md)), and "Archive note" or, on an archived page, "Restore note".

The app's own rows follow: a "Go" row for each of "Today", "Calendar", "Lists", "Notes" (with Ctrl/Cmd+1 to 4 on desktop) and "Focus", "Settings", "Settings: <tab>" for each Settings tab, "Search", "Collections" (the [Collections screen](../extensions/collections.md), when an extension has a listing), "Unscheduled" (also found by typing "inbox") and "Notifications"; "Do" rows "Capture" (Ctrl/Cmd+N on desktop, Alt+N on the web), "New task", "New note", "New project", "New folder", "New section", "Daily note", "New tab" (Ctrl+T on desktop), "Close tab" (Ctrl+W on desktop), "Reopen closed tab" (Ctrl+Shift+T on desktop), "Split right" (not on a phone, which shows one pane at a time), "Undo" (Mod+Z), "Redo" (Mod+Shift+Z), "Ask AI" (when the AI is on), "Start focus session" or "Stop focus session", the theme rows, "Sync now" (Ctrl/Cmd+R on desktop), "Reload app", "Keyboard shortcuts" (shortcut ?), "Copy diagnostics" and "Sign out"; and "Workspace" rows. There is no "Go" row for "Routines".

### Finishing

Enter or a click closes the palette, then runs the row. For half a second after server results move the rows, a click or tap runs the row that was at that place before them, and nothing where there was no row. Once the person scrolls the list or types, a click runs the row under the pointer again. When Enter is pressed on "Ask AI about …" or "Search everything for …" before the server has answered, and the person hasn't moved the highlight, the app asks the server at once and waits up to a second. It then opens the first result. When nothing is found, the server fails or it hasn't answered by then, the app runs the row that Enter was pressed on, even if another row has taken its place. Typing, an arrow key, moving the pointer to another row or closing the palette cancels that Enter, and a second Enter runs the row without waiting. An Enter that ends an IME composition runs nothing. Rows that open a screen or record open at once in the current tab; a server project row opens a new tab. A note opened from the palette takes focus in its body, unless it opens in read mode. "Reopen closed tab" opens the tab closed last, again and again back through the last 10 closed in this window, and says "No closed tab to reopen" when there is none. "Split right" moves the current tab into a pane on the right, as dragging it to the main view's right edge does. "Archive note" on a published page asks "Delete “<title>” and unpublish it?" with "Delete and unpublish", and archives and goes to the Notes screen once confirmed; on a page that is not published it archives without asking. "Capture" docks Today's tray under the current page ([quick capture](quick-capture.md)). "Keyboard shortcuts" opens a list of the app-wide shortcuts, plus the editor's "Insert link (editor)". With AI off, the list shows "Search and commands" a second time with Ctrl/Cmd+J. "Reload app" reloads the app. The last row opens the Search screen with the query in its field.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Linux, Windows | Alt+K. | No effect. |
| macOS | Cmd+K. | No effect. |
| In the page editor | The same keys open the palette. Ctrl/Cmd+Shift+K is the editor's link command, and Ctrl+K does nothing. | No effect. |
| Web app | Same keys. | No effect. |
| On a page | Page actions are listed first. | No effect. |
| Not on a page | No page actions. | No effect. |
| AI turned on | An "Ask AI" row (Mod+J) is listed, and Mod+J opens the AI instead of the palette. | No effect. |
| Encrypted workspace | The server cannot read encrypted text, so this device searches the text of the notes it has decrypted and adds them to the server's results. | No effect. |
| Narrow window | Same. | No effect. |
| Desktop launcher | A small window over any app, with this search under the tab "Search" and the write box of [quick capture](quick-capture.md) under "Write" (Ctrl+1 and Ctrl+2). `aquamarine --launcher` or the "Quick search key" opens it on the tab last picked in it, which is Search at first. `aquamarine --capture` or the "Quick capture key" opens it on Write with the cursor in the box, and does not count as picking that tab. Both start the app when it isn't running, without the main window. The keys are set in [preferences](../settings/preferences.md). | Either closes the open launcher, except that capture goes to Write first when the launcher is on Search. Text not sent is kept over tab changes and closing, for the person and the workspace it was typed in, until it is sent, the person signs out in any window or the app quits. A session that ends by itself keeps it for the same person's next sign-in. When the main window has changed workspace, the launcher changes to it as it opens: text typed meanwhile belongs to the new workspace, and can be sent once the change is done. |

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

**History and undo.** "Undo" and "Redo" walk the same list of changes as Mod+Z and Mod+Shift+Z outside a text field, and say "Nothing to undo" or "Nothing to redo" at its end. In a note they reach only that note's changes, as the keys do ([actions and input](../foundations/actions-and-input.md)).

**Containers.** "Switch to <name>" for each other workspace and "New workspace", kind "Workspace".

**Archived and locked state.** "Archive note" asks only when the page is published. An archived page offers "Restore note", also found by "restore page" and "unarchive". Archived pages are not among the local rows.

**Workspace folder.** "Open workspace folder" is listed when the workspace folder is on and the platform can open it (the desktop app).

**Publishing.** "Publish page" or "Publish settings", and on a published page "Copy public link" and "Unpublish page".

**Extensions.** Extension views are listed as "Go" rows. Extension commands are listed as "<extension name>: <command name>", kind "Extension".

**AI and MCP.** "Ask AI" (Mod+J) is listed when AI is turned on. No MCP rows.

**Notifications and webhooks.** "Notifications" opens the notifications popover.

**Preferences.** The theme rows ("Light theme", "Dark theme", "Match system theme") leave out the current theme.

## Edge cases

- An empty query shows the first 20 rows in list order and no "Search everything" row.
- Over 20 matches: only the top 20 show, then the "Search everything" row.
- Pressing a palette shortcut while the palette is open does nothing.

## Open questions and verification

- Not confirmed: which commands the server refuses for a member who is not the owner.
- Kept tests: `clients/app/test/palette.test.tsx` "opens from inside the page editor on a Mac, where Cmd+Shift+K inserts a link"; "opens from the Ask field and keeps the words typed there"; "gives focus on Escape to a task's new row when the list was drawn again while search was open"; "asks before archiving a published page and archives once confirmed"; "ranks December's notes and tasks above letters-in-order matches on commands" (five spellings of the query); "shows the line that matched under a note, task or saved page whose name doesn't have the words"; "shows each of two notes with the same name once, with its folder, and one row for the finished copies of a repeating task"; "tells a saved page from a note with the same name while the server can't be reached"; "moves the highlight to the first result when %s before the server answers" (two cases: scattered letters of a command match, and no row but "Ask AI about …" has the words); "waits for the server when Enter is pressed before it answers, then opens %s" (three cases: a result, nothing found, and the server failing); "runs the row Enter was pressed on when the server hasn't answered a second later%s" (two cases: the rows as they were, and "Ask AI about …" added above it since); "opens nothing when %s follows an Enter that the server has yet to answer" (four cases: Escape, typing, moving the highlight, an arrow key at the end of the list); "runs the highlighted row at once on a second Enter before the server answers, and not while the key is held"; "runs the action that a result has just replaced under %s, and the result half a second later" (two cases: a resting mouse and a finger); "runs nothing when a press just after the results slides to another row or lands where no row was"; "keeps the rows in place from pointerdown to the click, then adds the results"; "runs the action pressed when a finger's click comes after the results"; "adds the results when a scroll takes over the press"; "adds the results when the end of the press is never reported, and still waits for the next press"; "adds the results at once during a press of the right button"; "runs the row under the pointer once the person scrolls %s" (two cases: the list, and what holds the list on a phone); "runs the action that a result has just replaced when the results scrolled the list themselves"; "runs the row that a click without a pointer is on, also just after a press"; "runs the row under the pointer once the person types again"; "opens nothing from the launcher's field on %s" (two cases: Escape after Enter, and an Enter that ends an IME composition); "closes a tab, reopens the closed one, and splits the open note into a pane on the right"; "keeps the tab rows on a phone but leaves out Split right, since a phone shows one pane"; "undoes and redoes the last change"; "puts focus in a note's body when the note is opened from it". `clients/app/test/launcher.test.tsx` "goes to Write when capture is asked for on Search, and closes when it is asked for on Write"; "opens on the tab the person last picked, whatever capture opened"; "keeps unsent text over tab changes and closing, and not once it is sent"; "keeps unsent text with the workspace it was typed in"; "puts what is typed while it follows the main window's switch in the new workspace, and sends nothing before".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
