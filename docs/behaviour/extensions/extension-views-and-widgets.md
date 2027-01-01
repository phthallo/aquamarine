# Extension views and widgets

## Summary

A turned-on extension can add three things: a widget (a pane of HTML), a tab (a view, with its own address) and commands in the palette. This document covers what the person sees and does with them. How extensions are installed and turned on is in [manage extensions](manage-extensions.md). Records are in [extension records](extension-records.md).

The extension's code runs in a Web Worker inside a hidden sandboxed frame. It returns an HTML string. The app cleans the HTML, then draws it in a visible sandboxed frame that takes the person's theme, accent, font, density and text size (and their custom CSS when "Apply custom CSS to extension views and widgets" is on). The frame cannot load anything from the network, so images, styles, scripts and links are removed. Widgets and tabs work the same in the desktop app and the web app.

- **Widget:** added from the widget tray (the "Widgets" button in the header row) to any pane. It shows the open note when the extension has `read:notes`, and the open route when it has `read:workspace`. It cannot use forms or inputs.
- **Tab:** a sidebar entry under the heading "Extensions", with an icon from a fixed set. A tab that a collection's `listing` names is reached from its tab on the [Collections screen](collections.md) instead, and has a sidebar entry only once the person shows it. Its route is `ext/<extension>/<path>` for the extension's main view (the one named after the extension, else its only view), such as `ext/recipes`, and `ext/<extension>/<view>/<path>` for any other view, such as `ext/goals/time`. An old address that repeats the main view, such as `ext/recipes/recipes`, still opens it and changes to the short form, in the address bar and in saved tabs and sidebar order. The tab fills its pane's width at the page inset. It can use forms, tables and inputs.
- **Command:** listed in the palette as "<extension name>: <command name>", kind "Extension".
- **Tray question:** one row per extension in Today's tray, under the note's entries. The row shows the question with "Answer", "Not now" and a "…" menu ("<extension name> questions") holding "Stop asking". "Answer" opens a text box with the extension's example as its placeholder, plus "Save" and "Cancel". Enter saves, Shift+Enter starts a new line and Escape closes the box. "Save" hands the text to the extension and the row goes. "Not now" hides the row until the next day. Two "Not now" in a row, or "Stop asking", end that extension's rows in this workspace for good. These limits are kept by the app for the member per workspace and sync to their other devices, so the extension cannot get past them. A device shows no tray question until it has synced. A row marked for one-member workspaces does not show in a workspace with more members. The row shows only on Today, not in capture docked on other pages.

Right-clicking an extension's tab, widget or sidebar entry offers "Extension settings", which opens its row in Settings.

## The simple case

The person turns on Word count and adds the "Word count" widget to a pane. With a note open, the widget shows the note's title and "<n> words, <n> min read". They open its ⋯ menu and press "Count every note". The command reads every note, saves the total, and the widget shows "Every note: <n> words".

In Recipes, the person opens Collections in the sidebar, then Recipes, presses "New recipe", fills the form and presses "Save". The tab shows the recipe. A status line with Undo appears after a delete.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Loading: tab or widget opens
    Loading --> Shown: HTML cleaned, drawn
    Loading --> Error: render fails or times out
    Shown --> Loading: records change, size changes, command runs
    Shown --> Acting: click, submit or change
    Acting --> Shown: action done (commit)
    Acting --> Shown: confirm cancelled (discard)
    Shown --> Off: extension turned off
```

### Starting

A widget renders when its pane appears, when the open note or route changes (for an extension that can see them), when the pane changes size class (`compact`, `medium`, `full`) and after one of its own commands finishes. A tab renders when it opens, when its records change, when its size class changes and when its path changes. Opening a tab from another extension tab, such as going from People to Recipes in the sidebar, keeps the tab before it on show until the new tab has drawn its first render, for up to 2 seconds. If it has not drawn by then, or it opens from any other screen, the tab shows "Loading" from 300 ms after it opens until its first render arrives. Each tab draws in its own frame, so one extension's page never shows in another's frame. Another path of the same tab draws into the same frame and the old page stays until the new one is ready.

### Ending at once

A button with a confirm (`data-confirm`) asks first with the extension's title and body, and Cancel runs nothing.

### Becoming extended

In a tab, a form submit, button click or field change runs the view's `action` in the extension. While it runs the tab ignores further actions. Elements the extension marked do the following:

- `data-go`: opens that path in the tab.
- `data-command`: runs one of the extension's commands.
- `data-note`: opens that note.
- `data-ref` and the record pickers: open a linked record in its tab, or a note, task or event.
- `data-tag`: opens that tag's page.
- `data-url`: asks "Open <host>?" with the whole address and the button "Open", then opens it in the system browser. Only `https:`, `http:`, `mailto:` and `tel:` addresses are accepted.
- `data-key="n"`: clicks the element when the person presses that key while the app has the keyboard, no text field or dialog is active and the tab is on screen.

When a form opens, as a page or in place, its first field takes the focus, unless the person is typing elsewhere. On a touch screen a first field that is filled in already doesn't, because that opens the keyboard. Until a field has the focus, or the person presses elsewhere, a letter runs no single-letter shortcut of the tab.

In a form, a field that takes the focus from Tab, Shift+Tab, an added row or an error is scrolled into view whole with its label, below the form's title row with Cancel and Save, however many lines the title takes. In the first row of a list, such as other names, the list's heading counts as the label. A field that is already in view with its label stays where it is, and so does one the person clicks. When the view has no room for both, the field comes into view without its label. One too tall for the view shows as much as fits.

When the same page is drawn again and the focus stays on the same field, or the same button in a form, the page does not scroll, unless less of that field or button is in view than before, for example because the content above it got shorter or longer. It is then scrolled into view in the same way. One the person had scrolled out of view stays out of view. When the focus goes to another control in the form, as after the row with the pressed button is gone, or the view opens another page with the same field, the control with the focus is scrolled into view.

### While extended

A render is limited to 5 seconds for a widget and 20 seconds for a tab, and the HTML to 200 KB. An action or command is limited to 2 minutes. A call from the extension to the app is limited to 5 seconds. A widget error shows as its text in the pane. A tab error shows in a banner above the content. When an action fails and records changed while its button was pressed, the tab shows the changed records under that banner. The message reads "<extension name> did not answer in time" when a limit is hit.

### Finishing

An action may return a path to open and a status line. The status line shows as a note, with a button (usually "Undo") that runs another of the view's actions. The tab renders again afterwards. After a command from a widget, the widget renders again.

Extension HTML is cleaned again for each render. What the person typed into the field in use stays when a new render arrives, and is still saved.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Widget or tab | A widget has no forms. A tab does. | No effect. |
| Narrow pane | Gets size class `compact` or `medium`. The extension may lay itself out differently. | Resizing renders again. |
| Scopes | A widget gets the open note only with `read:notes`, and the route only with `read:workspace`. | No effect. |
| Extension off | A widget pane is titled with the extension's name and says "Word count is off" with a "Turn it on" link, or "Open settings" for a member who can't turn extensions on. A tab shows "This tab's extension is off." and a "Turn it on" link. | Turning it on again draws it again. |
| Custom CSS in extensions | Applied inside the frame when the preference is on. | Changing the preference restyles open frames. |
| Desktop app or web app | Same. | No effect. |
| Dialog open | A bare `data-key` shortcut does nothing. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm and changes nothing. | Not confirmed. |
| Click outside | Same as Escape for a confirm. | Not confirmed. |
| Navigate away | The frame is removed. Text typed and not saved is lost. | The action runs to the end. Not confirmed whether its status line shows. |
| Switch workspace | The extensions stop and their tabs and widgets go. | The pending call fails with "the extension was stopped". |
| Window hidden or closed | The frame is removed. | Not confirmed. |
| Server unreachable | Reads and writes made through `aquamarine.*` fail. The tab or widget shows the error. | Same. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Calls on an encrypted collection fail with the key error. | Same. |
| Changed elsewhere, or by the extension after it drew the tab | The tab renders again when its records change. | A form with unsaved changes keeps every field: the tab renders again once the form is saved or discarded, or its fields are put back as they were, and focus has left the form. A render also waits from the press of a mouse button or finger until its click. A click that comes after the render, as on a slow touch screen, does nothing. If the click changed a form, the tab then keeps the form and renders later. A render that was on its way when the person ticked a box waits in the same way. If it sent the form, or pressed a button in it, the render is the answer and shows. What an action outside the form changed, such as Delete on a row or Undo in a notice, waits in the same way. Until then the pressed button is off, and a notice says "Done. This page updates once you save or clear the form." unless the action has a notice of its own. While a form is being saved its button stays busy, and a change elsewhere shows together with the answer. Sending another form on the tab still draws the tab at once, which drops the unsaved changes. |
| Deleted elsewhere | The extension's own "not found" message shows. | A save fails with an error. |
| Input changes | No effect. | No effect. |

The person is left on the tab with the last page drawn, or on the error.

## Interactions with other systems

**Permissions.** Each `aquamarine.*` call is checked against the manifest's scopes. A call outside them fails with "<name> does not have the <scope> scope". The cleaned HTML cannot carry scripts or remote resources.

**Encryption.** Encrypted collections are opened on the device before the extension sees them. An extension with `read:notes` reads decrypted notes and cannot write tasks, routines or plain calendar events while notes are end-to-end encrypted.

**Offline and sync.** Calls that reach the server fail while it is unreachable, except the extension's own records: those come from the device's copy and their writes queue ([extension records](extension-records.md)). Task creates and edits queue in order with the record writes, go with the extension's own session, and show in the app at once; a task made with `subtasks` is one queued write with all of them, under the ids they keep on the server. A delete queues only for a task this device knows the extension made, and an edit only for a task the device holds. Note creates and edits, the edit only for a note the device holds, queue with the app's own note edits, so a body changed meanwhile elsewhere merges line by line as the app's edits do. Calendar creates, edits and deletes queue too and are sent under the event id the extension was given. `calendar.list` answers offline only for a record (or the whole list) this device has listed since the app opened, with the queued changes in it; otherwise it fails, so an extension never takes an event it cannot see for a missing one. That copy is kept in memory only, because an encrypted calendar's text must not be stored plain. The lists of notes, tasks and routines come from the device's copy. A tab whose render failed offline renders again once the server answers.

**Other devices and members.** Each device renders its own frames. Extension settings stay on the device, for each workspace.

**History and undo.** A tab's status line may offer Undo. Otherwise none.

**Containers.** A widget sits in a pane of the layout and is saved with the layout. A tab is a route. Both belong to the workspace's extensions on this device.

**Archived and locked state.** None.

**Workspace folder.** Extensions loaded from the workspace folder have widgets and tabs like any other.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** A tab shows the assistant's pending proposals for that extension above the page, with the same accept and skip controls as elsewhere.

**Notifications and webhooks.** None.

**Preferences.** The theme, accent, font, density and text size apply inside frames. "Apply custom CSS to extension views and widgets" adds the person's custom CSS.

## Edge cases

- A widget pane stays when its extension is off, isn't installed or couldn't start, and says which. It says "Loading" while the extension may still be starting, for up to 15 seconds. It closes only when the person closes it.
- A form field named like a property of a form element (`name`, `id`) is removed by the cleaning.
- An extension may register at most 10 widgets, 5 views and 20 commands. Ids are lowercase letters, digits and dashes, up to 40 characters.
- The tab path accepts letters, digits, dashes and underscores separated by `/`. Any other path shows "That address is not one this tab knows".

## Open questions and verification

- Not confirmed: what the tab shows when an action is still running and the person navigates away.
- Kept tests in `clients/app/test/extensions.test.tsx`: "gives widgets their pane's size and an overflow menu that survives cleaning", "tells only extensions with read:workspace which page is open", "keeps per-extension settings and opens routes only from a command", "records an extension that throws on load without stopping the others", "runs a collection's whole tab from ui.crud: schema form, errors, edits, every page of records, and delete with undo", "fills in the pickers, sortable lists, charts and shortcuts the cleaned HTML marks", "keeps what the person is typing when a new render arrives, and still saves it", "cleans a view's HTML down to the forms and tables extensions build with", "switches between a view's paths in the same frame, keeping the old page until the new one is in", "removes the globals that reach past the API before the extension runs", "runs extension code that declares the same top-level names as the runtime, which it cannot reach", "strips anything that would load a remote resource or run script from widget HTML".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
