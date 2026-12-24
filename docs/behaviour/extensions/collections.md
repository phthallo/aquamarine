# Collections

## Summary

A **collection** is one kind of record that an extension keeps, such as people or recipes. The Collections screen lists every collection whose extension gives it a `listing` in its manifest ([extension API](../../extensions/api.md)). It has a tab for each collection, which opens that collection's own page. The first tab, "All", shows the records changed most recently, and one search with one set of filters over all of them. The app has no list of its own: a new extension with a listing appears here without a change to the app.

The screen has the route `collections`. When an extension has a listing, it is reached from the "Collections" link in the [sidebar](../shell/sidebar.md), from the More sheet on a phone and from the "Collections" row in the [command palette](../shell/command-palette.md). Its address always opens it. The view that a listing names has no sidebar link of its own until the user shows it. The screen works in the desktop app and the web app, in a narrow window and for any role.

## The simple case

The user opens "Collections". Under the heading are the tabs "All", "People", "Recipes" and "Subscriptions", then "Recent" with rows such as "Fern soup", "Recipes", "Today". They type "harbour", and the rows are the records of every collection that contain the word. They click one, and it opens. Back, and they choose "Recipes": the page below becomes the list of recipes, with its own search and filters, and the tabs stay.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Loading: open the screen
    Loading --> Recent: first rows arrive
    Recent --> Results: type a search, pick a filter
    Results --> Results: change the search or a filter
    Results --> Recent: search emptied and no filter
    Recent --> Recent: Show more
    Results --> Results: Show more
    Recent --> [*]: choose a tab, click a row, New
    Results --> [*]: choose a tab, click a row, New
```

### Starting

The tabs are drawn at once, before the extensions have started, from the views this device kept from the last run. They are in the order the extensions were installed, after "All". They follow the setting "Tabs" in Settings, Appearance: as text, those that don't fit go under "More"; as tiles, all of them show in a grid. On a phone with a touch screen, tiles that would take more than two lines take one line that scrolls sideways to the edge of the screen, where the next tile is cut off. The chosen tile is scrolled into view when the page opens, when it is chosen, and when the phone is turned or the text size changes; the page itself doesn't move. If a finger is on the tiles then, they move after it is lifted, or stay where the finger dragged them. At a large text size these tiles get wider, up to almost the width of the screen, so that a long word isn't broken. On e-ink, and in a narrow window without touch, the tiles stay in a grid.

- **Choosing a tab** opens the view that its listing names, under the same heading and tabs. Each has its own address, so Back returns to the tab before. The path in the desktop header reads "Collections / People", and "Collections" leads back to All.
- **Ctrl+click (⌘+click on a Mac) and middle-click** open a tab's collection in a new tab of the app. A right-click has the collection's "⋯" menu, described below; on "All" it has only "Open in new tab". The items under "More" take the same clicks, and "More" closes first.
- **A double-click** opens a tab's collection in a new tab of the app when "Double-click opens in a new tab" is on. A single click then marks the tab as chosen at once and opens it after the [double-click window](../glossary.md). The items under "More" open at the first click.
- **The arrow keys, Home and End** choose a tab and keep the focus on the tabs. A tab opens once the keys have rested for 150 ms, and it takes the place of the one before in the history.
- **A collection's heading** has the "⋯" button, named "People actions", with "Open in new tab", "Show in sidebar" (or "Hide from sidebar") and "Extension settings", and then "New person" when the collection has a form for a new record. The view's own title and its own button for that form are hidden; the button's key still works. The view's other buttons, such as "Export BibTeX" in References, are in the row with its search field. `/` moves the cursor to the view's search field.
- **An open record or form** has no tabs above it. They are back with the list.
- **A widget or a split pane** shows Collections with the tabs, and choosing one opens that collection in the main view. The arrow keys there only move between the tabs, and Enter opens one. A collection's view in a widget or a split pane has no tabs and keeps its own title and buttons.
- **A collection whose extension is off** still has the heading and tabs when its address is opened or reloaded, with none chosen, above "This tab's extension is off."

On All, the first 50 rows are then read, newest change first across all collections. "Loading" shows when they take longer than 300 ms.

- **A row.** The collection's icon, the record's title or "Untitled", the collection's name, and the day the record last changed ("Today", "Yesterday" or a date) in the workspace's time zone. With one collection chosen, the middle column shows the listing's subtitle field instead. On a phone this column is a second line under the title, and a record with an empty subtitle has one line.
- **New.** With one collection that has a form for a new record, the button reads "New film" and opens it. With several, "New" opens a menu with one entry for each; once one of them is chosen in the Collection filter, the button names that one and opens its form. With none, there is no button. While the extensions start, "New" is disabled whenever a collection has a tab.
- **No collections.** The screen says "No collections yet", with the link "Add extensions" for members who can manage the workspace. The demo, where no extensions can be installed, has no link.

### Ending at once

Leaving the screen changes nothing. Reading and searching write nothing.

### Becoming extended

- **Search.** Typing asks again 200 ms after the last key. At most 200 characters. The words are looked for in every text field of a record and in its tags, ignoring case. `/` moves the cursor to the search field. "Clear search", a cross in the field, empties it.
- **Collection.** Keeps one collection's records, and adds that collection's own filters after it. Choosing another collection clears them.
- **A collection's own filters.** One for each field that the listing names, at most 3: the field's choices, or "Yes" and "No", and "Any". A yes-or-no field that was never set counts as "No". A field named "archived" starts at "No", so archived records are left out, here and in Recent and in a search, until the user picks "Yes" or "Any".
- **Tag** and **Any date.** Keep records with one tag, or records changed in the last day, 7 days or 30 days.
- **Clear all.** Shown once a filter is set. It clears the filters, keeps the search and moves the focus to "Collection".

A filter with a choice reads as that choice, such as "Format: disc". The heading and the rows on screen stay until the new rows have arrived, then change together. When they take longer than 300 ms, a loading mark takes the place of the search field's magnifier. An answer to an older question is dropped.

When nothing is found, the screen says "Nothing matches “fern”", "Nothing matches “fern” with these filters" or "Nothing matches these filters".

### While extended

"Show more" adds the next 50 rows, and does so by itself once it scrolls within one screen height of view. When every record on a page is left out by a filter, the next page is read, so the list ends only when there are no more records.

The rows are read again after a record of an extension changes, here or on another device, and after an extension is turned on, updated or turned off. A row whose record did not change keeps the focus.

When collections can't be read, one line above the rows names them, such as "Couldn't load Films and Plants.", with the reason and "Try again", and the other collections stay. Pressing "Try again" while the rows are being read does nothing. It is tried again by itself when the connection comes back.

### Finishing

A row opens its record in the view that its listing names, in the same tab. Back returns to Collections with the same search, filters, number of rows and scroll position; Forward does too. Opened from the command palette or a link, the screen starts without them.

What was asked for is kept in memory only, for the workspace that is open: it is not written to this device's storage, to the address or to the server. Only an id with no meaning is added to the browser's history entry.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| An extension that is still starting | Its tab shows; its rows are added when it has started. After 15 seconds the screen stops waiting. | No effect. |
| An extension that is off or failed to start | No tab and no rows. | Its tab and rows go away. If it was the chosen collection, the filter no longer applies. Turned off or uninstalled while its own tab is open, All opens in its place; an extension that restarts or updates stays open. |
| End-to-end encrypted collection | Its records are read whole, opened and searched on this device. | Same. |
| One collection chosen | Only after Back or Forward. | The middle column shows the subtitle, and New names the collection when it has a form. |
| Narrow window | The search field has a row of its own over the filters, which wrap onto more lines. | Same. |
| E-ink display | Rows and tabs are at least 48 px high. The loading mark stands still. | Same. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Closes an open menu; focus returns to its button. |
| Click outside | No effect. | Closes an open menu. |
| Navigate away | The screen closes. | The search, the filters, the number of rows and the scroll position come back with Back or Forward. |
| Switch workspace | The screen starts again for the new workspace. | The search and filters of every earlier visit are dropped. |
| Window hidden or closed | Hidden: no effect. Closed or reloaded: nothing is kept. | Same. |
| Server unreachable | Rows come from this device's copy of the records. A collection with no copy says that it couldn't be loaded. | Same. |
| Signed out | The screen closes with the shell. | The search and filters of every earlier visit are dropped. |
| Key unavailable | An encrypted collection says that it couldn't be loaded, with the reason. The others stay. | Same. |
| Changed elsewhere | The rows are read again. | Same. |
| Deleted elsewhere | The row goes away when the rows are read again. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Records are read as their extension reads them, with its own token. The screen shows nothing that the extension's own tab could not show.

**Encryption.** The words of a search are never sent to the server for an encrypted collection. Until this device knows whether a collection is encrypted, they are not sent for that one either: this device's copy answers, or the collection says that it couldn't be loaded.

**Offline and sync.** See "Server unreachable" above.

**Other devices and members.** A change elsewhere shows after the next sync.

**History and undo.** No interaction.

**Containers.** Collections belong to one workspace.

**Archived and locked state.** Only a field named "archived" that the listing filters by has a meaning here. Locked records follow "Key unavailable".

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** A collection without a listing is not on this screen; its extension's tab is unchanged.

**AI and MCP.** No interaction.

**Notifications and webhooks.** No interaction.

**Preferences.** The workspace's time zone and date format set the day on a row. "Show in sidebar" is kept in the member's `sidebar` preference, so it follows them to their other devices.

## Edge cases

- A collection holds up to 5000 records, which is also as far as the list reads in each.
- Records that changed at the same moment are in the order of their collections' tabs.
- A new record's form is whatever the extension draws at the listing's `new` path. "Orgs and places" has one entry, "Place", whose form chooses between a place and an organisation.
- Text over 200 characters can't be typed in the search field.
- Two tabs that both show Collections share one history entry when nothing else was opened between them, so the second one shows the first one's search.

## Open questions and verification

- **Not confirmed:** how long a search over several encrypted collections of thousands of records takes. Each page of rows reads such a collection whole.
- **Not confirmed** in the desktop and Android apps: that Back brings back the search, the filters and the scroll position.
- Kept tests: `clients/app/test/collections.test.tsx` "gives a collection its tab, rows, search, filters and New from the extension's manifest alone"; "opens a collection under the same tabs, hides them over its form, and falls back to All when its extension is turned off"; "opens a collection in a new tab with Ctrl+click, middle-click or the right-click menu"; "opens a collection in More the same ways"; "waits for a second click where a double click opens a new tab"; "stands in the sidebar for every listed view, until its menu gives one a link of its own"; "reads on past pages that hold only archived records, and shows more in order"; "finds an encrypted collection's record without sending the words of the search for it"; "searches this device's copy, and sends no search, while it can't tell whether a collection is encrypted"; "keeps the other collections when one fails, and reads it again on Try again without moving the focus"; "brings the search and the filters back with Back, and never after a workspace switch"; "keeps the rows until the answer is here, and drops the answer to a search that was typed over".

Verified against Aquamarine commit: Not yet verified against a running build.
