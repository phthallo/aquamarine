# Actions and input

## Summary

Every feature in Aquamarine is used through a small set of input patterns: a click that opens, a double click that opens in a new tab or starts a rename, a press that becomes a drag, keys that move through lists, menus, confirmations, and fields that commit on Enter or when focus leaves. This document owns those patterns and every number they use. Feature documents name which pattern they use and link here instead of restating it.

The patterns are the same on every screen of the desktop app and the web app. The browser extension has its own small popup and is described in its own documents.

## The simple case

A user clicks a note in the sidebar. After a short wait (the double-click window) the note opens in the current tab. They press F2 on a row, type a new title and press Enter; the title changes at once and is sent to the server in the background. They drag a task by more than a few pixels and drop it on another day; it moves there. They press Escape and whatever was in progress stops without changing anything.

## The interaction, event by event

Every action passes through the five phases in the [glossary](../glossary.md#interaction). The patterns below say where the line between "ending at once" and "becoming extended" falls for each kind of input.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Pressed: pointer down on a draggable row
    Pressed --> Idle: release under 5 px (click)
    Pressed --> Dragging: move 5 px or more (mouse)
    Pressed --> Idle: finger or pen moves more than 8 px within 400 ms (scroll)
    Pressed --> Lifted: finger or pen still for 400 ms
    Lifted --> Dragging: move more than 8 px
    Lifted --> Idle: lift without moving (opens the row's menu)
    Dragging --> Idle: drop on a target that accepts (commit)
    Dragging --> Idle: drop elsewhere, Escape, pointer cancelled (discard)
    Idle --> FieldOpen: field opens (F2, menu item, double click)
    FieldOpen --> Idle: Escape (discard)
    FieldOpen --> Idle: Enter or focus leaves (commit, or nothing if unchanged)
```

### Starting

**Clicks that open.** A click on something that opens a screen (a note in the tree, a task list entry in the sidebar, a search result) is one of three things:

- With "Double-click opens in a new tab" on (off by default), a plain left click waits for the double-click window, 225 ms by default, and then opens the target in the current tab. A second click on the same target inside the window opens it in a new tab instead, and the current tab does not change.
- With that preference off, a click opens at once in the current tab, and a double click is free for the feature's own use (for example renaming a page).
- These clicks open at once, with no wait: a click with Ctrl, Cmd, Shift or Alt held; a click made by the keyboard (Enter or Space on a focused link or button); a click inside a menu, dialog, list box or editable text.

A new click anywhere ends the previous click's waiting window, so the earlier open runs first, before the new click does anything else.

**Presses that may become drags.** Rows that can be dragged (pages, folders, tasks, tabs, widgets, Today cards) start a possible drag on a left-button press. A press on a close button, a text field or a text area never starts one. Task cards in the task views are the exception: they use the browser's own drag, with the browser's threshold, and are carried over to the app's drop targets in the sidebar and panes ([drag tasks](../tasks/drag-tasks.md)).

**Keys.** Single-letter shortcuts and list keys work only when no text field, menu or dialog has the keyboard. Inside a text field, every key goes to the field, except shortcuts with Ctrl, Alt or Cmd and the function keys. On a Mac, Option types characters, so shortcuts with Option work only outside text. The full list of shortcuts is in `clients/app/src/shortcuts.ts`. The `?` window and Settings show it ([keyboard shortcuts](../settings/preferences.md#keyboard-shortcuts)). The keys named in these documents are the usual ones, and a member can change most of them in Settings. The palette opens with Alt+K on Linux and Windows and Cmd+K on macOS. Ctrl+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F no longer open it. The same keys open it from inside the page editor, whose link command is Ctrl/Cmd+Shift+K ([command palette](../shell/command-palette.md)).

**Keys by build.** A browser keeps Ctrl/Cmd+N, T, W, R, P, Tab and the digit keys for itself, so the desktop app binds them and the web app does not. The desktop app: Ctrl/Cmd+1 to 4 (Today, Calendar, Lists, Notes), Ctrl/Cmd+N (capture), Ctrl/Cmd+T, W and Tab (tabs) and Ctrl/Cmd+R (sync now). The web app: Alt+1 to 4 and Alt+N for the same screens and capture (on a Mac, outside text fields only, because Option with a digit or N types a character). Both: `?` opens "Keyboard shortcuts", a list of every shortcut that has keys, when no text field, menu or dialog has the keyboard; Ctrl/Cmd+J opens the AI when it is on; Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl/Cmd+Y) outside a text field undo and redo the changes that offered an Undo button ([navigation](navigation.md#starting)).

**Fields that open in place.** A rename field or an inline editor opens focused with its whole text selected, so typing replaces it.

**Menu items.** An item picked from a context menu or drop-down menu runs after the menu has closed and returned focus to its row. An item that moves focus somewhere else (a rename field, a dialog) therefore keeps that focus. If the menu does not report that it closed, the item runs after 400 ms anyway.

### Ending at once

- A click (press and release with less than 5 px of movement) is a click, not a drag. Nothing moves.
- A field opened and left with the same text, or with only spaces, changes nothing and sends nothing.
- A confirmation closed with Cancel, Escape or a click outside changes nothing.

### Becoming extended

- A press becomes a drag when the pointer has moved 5 px or more from where it went down. A finger or a pen first has to hold still for 400 ms (within 8 px) and then move more than 8 px; [drag and drop](drag-and-drop.md) owns that path, the hold menu, edge scrolling and spring-loaded folders and tabs. From that moment the dragged item is fixed, a preview follows the pointer, and drop targets that accept it are marked as the pointer passes over them.
- A field becomes dirty with the first change to its text.
- A command becomes extended when it has to wait: for a confirmation, for a picker, or for the server.

### While extended

- During a drag the user can move over any part of the window. Only targets that accept the dragged item are marked. Escape ends the drag at once with nothing moved.
- While a field is dirty, its text is only on screen. Nothing is saved until it commits. (The page editor is the exception: it saves on its own timer, see the page editor document.)
- The user can still use the rest of the window while a write waits for the server, because every write is saved locally first ([records and sync](records-and-sync.md)).

### Finishing

- **Drop.** Releasing over a target that accepts the item commits the move. Releasing anywhere else discards it. The click the browser fires after a drag ends is ignored, so the row a drag started on does not also open.
- **Commit.** Enter commits a field. So does focus leaving it (clicking elsewhere, Tab), unless the feature says otherwise. Escape discards.
- **Feedback.** Most actions show their result in place. Failures, and actions whose result is not visible where the user is, show a status note at the bottom of the window. Every note is one of three kinds: done (what was done, in the past tense), failed (what went wrong and the one next step, such as "Try again") and warning. Tasks ticked off within 2 seconds of each other share one note, such as "3 tasks done" with "Undo all", which reopens each; a tick more than 2 seconds after the last starts a new note. The note moves up off anything that stays along the bottom under it: the first-run steps' foot, Today's side column, a document's status line, a paged list's Previous and Next (as on e-ink), an open dialog. A note stays for 2.5 seconds; an error or warning for 6 seconds; a note with a button (such as Undo) for 8 seconds. A note with a button also has a close button, labelled "Dismiss", which hides the note without running its action or ending an Undo window. The question about crash reports is not a note: it is an item in the notifications list ([notifications](../shell/notifications.md)). While the pointer is over the note or focus is in it, its time stops, and so does the Undo window of the delete it shows (other held deletes run on); both run on for the time they had left once the pointer and focus leave, the window loses focus or another note replaces it, and after 30 seconds of pausing in all. Only one note shows at a time: a new note replaces the current one and restarts the timer. An action that fails without its own message shows "That didn't work. Try again." A done note about a write with a receipt in [Activity](../shell/activity.md), and no other button, has "View", which opens that receipt. An extension view's message shows as a status note too: done, or failed when the extension says so, and its Undo works like the app's own (below). The server's own pages (sign-in, accounts, published forms and booking pages) show their message as one line at the top of the card, with a dot before it in the colour of its kind; a failure is in the error colour and read out at once. A screen reader hears each note's text, without its buttons, from a hidden live region that is always on the page, so "Undone: Task done" is read even when the note was hidden as Undo was pressed, and the same text twice in a row is read both times.
- **Focus after a change.** When a change takes away the control that had focus, focus does not drop to the top of the page. This covers a list or the timeline drawing its rows again after a tick, a save or an undo; a menu, popover, dialog or note closing after its trigger went; and an Undo or Dismiss pressed in the note. Focus goes to the control that had it if it is still shown, else the same control in the row drawn again for that record (a tick stays on that task's tick, now "Reopen …"), else the row after it, else the row before, else the screen's heading. In a row beside it, focus goes to the title, or to the row when it has none, and never to the circle that finishes a task, so the next Enter or Space opens that record. Where every row has the same button to take it off the list, such as "Unanswered" in Search, focus goes to that button. Moving to another screen from a control on the old one, such as "Start focus" on Today, puts focus on the new screen's heading. A click outside any control, tabbing out of the window and a deliberate blur (Escape on a card) leave focus where they put it.
- **The buttons of a form.** In every form and dialog the main button ("Save") is at the right end with "Cancel" before it, and Tab reaches them in that order. A third button or a "…" menu is at the left end. On a phone a dialog that fills the screen has "Cancel" and the main button at the top. Setup keeps its own "Back" and "Next".
- **Confirmations.** An action that cannot be undone asks first, in a dialog with the action's own button focused and a Cancel button.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl or Cmd, Shift, Alt held on a click that opens | Opens at once in the current tab, with no double-click wait. Features may give the modified click its own meaning: on a row of a task view, the note tree or search results, Ctrl or Cmd and Shift select it instead ([multi-select](../tasks/multi-select.md)). With AI on, Shift on a record's row picks it for the [AI bar](../ai/ai-bar.md). In the web app, Ctrl, Cmd or Shift on any other link to a screen or a note opens that screen in a new browser tab or window. | No effect: the click has already happened. |
| Middle click | On a tab, closes it. In the web app, a link to a screen or a note opens that screen in a new browser tab. Elsewhere follows the browser or system default. | No effect. |
| Right click | Opens the row's context menu. Never starts a drag. | No effect. |
| Finger or pen hold and lift on any row with a menu | Opens the same menu: a sheet with the record's title on a phone, under the lifted row on a tablet ([hold menu](drag-and-drop.md#the-hold-menu)). | No effect. |
| "Double-click opens in a new tab" off | Clicks open at once; a double click does what the feature defines. | No effect on a click in progress. |
| "Double-click speed" | Sets the double-click window, 150 to 800 ms. | No effect on a click already waiting. |
| Keyboard instead of pointer | Opens at once; Enter and Space activate the focused row. M on a focused draggable picks it up ([with the keyboard](drag-and-drop.md#with-the-keyboard)). | During a keyboard drag, the arrows pick a place, Space or Enter drops, and Escape or Tab puts it back. |
| Narrow window | Same rules; the sidebar is a drawer, closed by Escape, a click on the dimmed content, or opening a screen from the shell. | No effect. |
| Touch screen (pointer: coarse) | Rows are at least 44 px high. A single control that is drawn smaller takes presses in an area of 44 by 44 px that no other control's area overlaps. In the week view an all-day task's tick only shows its state, and a press on the block opens the task. | No effect. |
| Touch screen (hover: none) | A note's row menu button in the tree is always visible and 44 px; keyboard hints are hidden. | No effect. |
| Coarse pointer | Every control takes a tap at least 44 px each way. Text buttons such as "Undo", "Try again" and "Mark read", the Today timeline's "Earlier" pill and the Send button keep their drawn size inside a larger invisible tap area. Controls that sit closer than 44 px apart are drawn larger instead: tag colour dots, page tabs, palette rows, the editors' "Add" buttons, the time zone button, the Read/Edit/Source switch, note properties, the suggestion card's chips and "More options", the sidebar's workspace button, the records an AI answer lists, the AI chat widget's context chips, and in Settings the row "…" menus, sub-page links, form fields, check boxes and radio buttons, and the workflow form's fields and weekday boxes. | No effect. |
| Finger or pen on a draggable row | The row is tinted at once and lifts after a 400 ms hold; a move then drags, a lift opens the row's menu, and a move of more than 8 px before the hold scrolls ([drag and drop](drag-and-drop.md)). | A second finger ends the drag with nothing moved. |
| Window under 768 px wide | Text fields use 16 px text so iOS does not zoom when one is focused. | No effect. |
| On-screen keyboard | Opens for something new or empty: a new note (its title), a new task's or event's title, capture, a rename, and an existing note with nothing written in it (its body, or its title when that is empty too) when a tap or a key opened it. Stays down when an existing note with text, an existing task or an existing event opens, or when a sheet opens on its own; on a touch screen such a sheet takes focus itself rather than its first field. The field takes focus during the tap, as iOS opens the keyboard only then. The Enter key is labelled for what it does: "next" in a note's title (it moves to the body), "done" in task and event titles, subtask fields, add rows and a note's rename in the tree, "send" in capture and the AI box, "search" in search fields. Number fields open the number keypad. A field in a sheet or an add row scrolls clear of the keyboard and the editor's docked toolbar as the keyboard opens. Desktop keeps the first field focused when a task or event opens. | Focus moving to another field keeps it in sight the same way. |
| Web app | Same rules. The app does not bind the keys a browser keeps (Ctrl/Cmd+N, T, W, R, P, Tab and digits); it uses Alt+1 to 4 and Alt+N instead. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the open field, menu or dialog with nothing changed. | Ends the drag with nothing moved; discards a dirty field. |
| Click outside | A pending single click still opens when its window ends. A field that commits on leaving commits. | A drag cannot meet a click. A dirty field commits. |
| Navigate away | A pending single click opens its target before the new navigation runs. | A dirty field in the old screen commits when it loses focus. |
| Switch workspace | Nothing to keep. A status note still shown goes, with its button. | The screen is rebuilt for the new workspace; a dirty field is lost. Writes still queued are lost too ([records and sync](records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | A drag ends. Fields lose their text unless the feature saves on hide (the page editor does). |
| Server unreachable | No effect on input. | No effect on input: writes are saved locally and queued. |
| Signed out | The app returns to the sign-in screen. | The action ends; its text is lost. |
| Key unavailable | Rows for locked records can still be selected and dragged where the feature allows. | No effect on input. |
| Changed elsewhere | The row shows the new data. | A drag keeps its item. An open field keeps the user's text. |
| Deleted elsewhere | The row disappears. | A drag whose item disappears drops onto nothing. A field on a vanished row closes. |
| Input changes | No effect. | The system cancelling the pointer ends the drag with nothing moved. Any key other than Escape is ignored by the drag. |

The user is left with the screen as it was before the action, except for whatever the action had already committed.

## Interactions with other systems

**Permissions.** No interaction. Input works the same for every role; the feature decides what an action may do.

**Encryption.** No interaction with input itself. Locked records show in place of their content; see the locked records document.

**Offline and sync.** No interaction. Input never waits for the server.

**Other devices and members.** Records changed elsewhere redraw under the pointer. An open field or a drag in progress keeps its own state.

**History and undo.** Features that offer an Undo button do so in a status note, available for 8 seconds. The change also stays on a list of the last 100, and Ctrl/Cmd+Z outside a text field undoes the newest again (a change of the panes only while nothing was typed after it, [panes and widgets](../shell/panes-and-widgets.md#interactions-with-other-systems)), with "Nothing to undo" when the list is empty; Ctrl/Cmd+Shift+Z redoes it. Both keys also work in Today's write box while it is empty and nothing was typed in it since the last entry was sent. Undoing a change that can't be redone, such as a task added with files, also empties the list of changes to redo. Undoing an added task or event keeps it if it, or one of a task's subtasks, was edited since, if one of those was moved under another task, or if the task has a subtask that wasn't made with it, here or on another device: the note says "This was edited after the change, so undo would lose that edit.", or, when only some of several were edited, "Undone, except 1 task edited since." The server checks for added subtasks as it deletes the task. When that is only after an Undo made offline, the task comes back with its subtasks, the first note shows then, and Redo leaves that task out. Undoing an added calendar feed, device token, AI model or MCP server in Settings asks the server first, and keeps it with the same note if its settings were edited since. With the keyboard in a pane that shows a note, both keys reach only the changes made in that note and the newest change of the panes, and say "Nothing to undo in this note outside its text" or "Nothing to redo in this note outside its text" when there are none. In any other pane they reach every change. Undo in a note also takes back a change made elsewhere while its status note is still on screen. Holding the keys down undoes or redoes one change. While a message to another person waits to be sent, Ctrl/Cmd+Z cancels that first ([needs you](../today/needs-you.md)). An extension view's Undo is on the list only while that view stays open: its action runs in the view.

**Containers.** No interaction.

**Archived and locked state.** No interaction at this level.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension views run in a sandbox and receive their own pointer and key input. Shortcuts the app handles first (palette, AI bar, tab keys) do not reach them.

**AI and MCP.** No interaction.

**Notifications and webhooks.** No interaction.

**Preferences.** "Double-click opens in a new tab" (default off) and "Double-click speed" (default 225 ms, 150 to 800 ms) change click behaviour as above. On a phone (a touch screen at most 720 px wide) both are hidden in Settings and a tap opens at once in the current tab.

## Edge cases

- A double click on a target whose first click already opened (with the preference off) opens nothing more; the second click belongs to the feature.
- A second click on a different target inside the window is not a double click: the first target opens in the current tab and the second click starts its own wait.
- A press on text inside a draggable row that moves 5 px drags the row; it does not select text.
- Links and images inside draggable rows do not start the browser's own drag.
- When two notes are raised quickly, the user sees only the second.

## Open questions and verification

- Whether a field removed from the screen while focused (for example by Escape) also reports losing focus, which would make Escape commit instead of discard, depends on the engine: WebKitGTK on Linux, WebView2 on Windows, WKWebView on macOS. Verify on each platform. See [rename a page](../notes/rename-a-page.md#open-questions-and-verification).
- Kept tests: `clients/app/test/click_open.test.ts` "opens at once in the current tab with double-click new tab off, and a double click opens nothing more" and "waits out the double-click window before the current tab with it on, and a double click opens a new tab"; `clients/app/test/app.test.tsx` "binds Alt+1 to 4, Alt+N and ? in the web app, where the browser keeps Ctrl+digit"; `clients/app/test/palette.test.tsx` "opens on its shortcut on %s and not on the other chord"; `clients/app/test/undo.test.ts` "undoes and redoes changes newest first and says which one"; "keeps a change whose undo failed, and a new change clears what could be redone"; "redoes nothing past a change that can't be redone, as the later ones were made to what it added"; `clients/app/test/shell_undo.test.tsx` "leaves a change made on another screen alone, and undoes and redoes those made in the note"; "makes them again, and then the edits made to them"; `clients/app/test/menus.test.tsx` "runs an item that keeps the menu open as soon as it is picked"; `clients/app/test/app_links.test.tsx` "has the screen's full address for …" (Ctrl, Cmd, Shift and middle click, and Copy link address). Drag tests in `workspace.test.js` belong to the tabs and panes documents.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
