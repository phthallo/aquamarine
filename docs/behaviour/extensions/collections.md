# Collections

## Summary

A **collection** is one kind of record that an extension keeps, such as people or recipes. The Collections screen lists every collection whose extension gives it a `listing` in its manifest ([extension API](../../extensions/api.md)). Its heading is a menu of the collections, and choosing one opens that collection's own page, with the same menu as its heading. The screen itself, "All" in the menu, shows the records changed most recently, and one search with one set of filters over all of them. A collection's page has one row of tabs: the list, and the member's [saved views](../tasks/saved-views.md) of that collection. The app has no list of its own: a new extension with a listing appears here without a change to the app.

The screen has the route `collections`. When an extension has a listing, it is reached from the "Collections" link in the [sidebar](../shell/sidebar.md), from the More sheet on a phone and from the "Collections" row in the [command palette](../shell/command-palette.md). Its address always opens it. The view that a listing names has no sidebar link of its own until the user shows it. The screen works in the desktop app and the web app, in a narrow window and for any role.

## The simple case

The user opens "Collections". Under the heading is "Recent" with rows such as "Fern soup", "Recipes", "Today". They type "harbour", and the rows are the records of every collection that contain the word. They click one, and it opens. Back, and they press the heading and choose "Recipes": the heading reads "Recipes", and under it are the tab "All", "+" ("Add a view") and the list of recipes, with its own search and filters.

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
    Recent --> [*]: choose a collection, click a row, New
    Results --> [*]: choose a collection, click a row, New
```

### Starting

The menu in the heading lists "All" and then the collections in the order their extensions were installed, with a check on the one that is open. It is there at once, before the extensions have started, from the views this device kept from the last run. On a phone the title in the top bar is this menu and the page has no heading of its own, unless several panes are open: then the top bar's title is the menu of panes and the heading stays in the page. With no collection the heading is plain text.

- **Choosing a collection** opens the view that its listing names. Each has its own address, so Back returns to the one before. The path in the desktop header reads "Collections / People", and "Collections" leads back to All.
- **Ctrl+click (⌘+click on a Mac) and middle-click** in the menu open a collection in a new tab of the app. A right-click has the collection's "⋯" menu, described below; on "All" it has only "Open in new tab". The menu closes first.
- **The row of tabs** on a collection's page starts with "All", its list. An extension whose list has tabs of its own, such as "All", "Unread", "Read" and "Archived" in Saved, has those there instead, with their counts, and not a second row in the page. The app adds "Highlights" to those of Saved ([Saved](saved.md#the-highlights-tab)). The saved views come after them, then "+". It is one line, as text or as tiles (Settings, Appearance, "Tabs"); what doesn't fit is under "More". A saved view opens under the same heading and row, at `collections/<extension>/<collection>/<id>`.
- **A double-click** opens a tab in a new tab of the app when "Double-click opens in a new tab" is on. A single click then marks the tab as chosen at once and opens it after the [double-click window](../glossary.md). The items under "More" open at the first click.
- **The arrow keys, Home and End** choose a tab and keep the focus on the tabs. A tab opens once the keys have rested for 150 ms, and it takes the place of the one before in the history.
- **A collection's heading** has the "⋯" button, named "People actions", with "Open in new tab", "Show in sidebar" (or "Hide from sidebar") and "Extension settings", and then "New person" when the collection has a form for a new record. The view's own title and its own button for that form are hidden; the button's key still works. The view's other buttons, such as "Export BibTeX" in References, are in the row with its search field. `/` moves the cursor to the view's search field.
- **An open record or form** has no heading or tabs above it. They are back with the list.
- **A widget or a split pane** shows Collections with the menu in its heading, and choosing a collection opens it in the main view. A collection in a widget or a split pane has the same heading and row of tabs as its page. A tab chosen there opens in the pane and the main view stays. The pane keeps the saved view that is open; a tab of the extension's own is not kept.
- **A collection whose extension is off** still has the heading and the row of tabs when its address is opened or reloaded, above "This tab's extension is off."

On All, the first 50 rows are then read, newest change first across all collections. "Loading" shows when they take longer than 300 ms.

- **A row.** The collection's icon, the record's title or "Untitled", the collection's name, and the day the record last changed ("Today", "Yesterday" or a date) in the workspace's time zone. With one collection chosen, the middle column shows the listing's subtitle field instead. On a phone this column is a second line under the title, and a record with an empty subtitle has one line.
- **New.** With one collection that has a form for a new record, the button reads "New film" and opens it. With several, "New" opens a menu with one entry for each; once one of them is chosen in the Collection filter, the button names that one and opens its form. With none, there is no button. While the extensions start, "New" is disabled whenever there is a collection.
- **No collections.** The screen says "No collections yet", with the link "Add extensions" for members who can manage the workspace. The demo, where no extensions can be installed, has no link.

### Ending at once

Leaving the screen changes nothing. Reading and searching write nothing.

### Becoming extended

- **Search.** Typing asks again 200 ms after the last key. At most 200 characters. The words are looked for in every text field of a record and in its tags, ignoring case. `/` moves the cursor to the search field. "Clear search", a cross in the field, empties it.
- **The filters** are in [one row](../tasks/task-filters.md#the-row) with the search field: a chip for each one that is set, and the others under "+ Filter".
- **Collection.** Keeps one collection's records, and adds that collection's own filters after it. Choosing another collection clears them.
- **A collection's own filters.** One for each field that the listing names, at most 3: the field's choices, or "Yes" and "No", and "Any". A yes-or-no field that was never set counts as "No". A field named "archived" starts at "No", so archived records are left out, here and in Recent and in a search, until the user picks "Yes" or "Any".
- **Tag** and **Changed.** Keep records with one tag, or records changed in the last day, 7 days or 30 days.
- **Clear.** Shown once a filter is set. It clears the filters, keeps the search and moves the focus to "+ Filter".

A chip reads as its choice, such as "Format: disc". The heading and the rows on screen stay until the new rows have arrived, then change together. When they take longer than 300 ms, a loading mark takes the place of the search field's magnifier. An answer to an older question is dropped.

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
| An extension that is still starting | It is in the menu; its rows are added when it has started. After 15 seconds the screen stops waiting. | No effect. |
| An extension that is off or failed to start | Not in the menu, and no rows. | It leaves the menu and its rows go away. If it was the chosen collection, the filter no longer applies. Turned off or uninstalled while its own page is open, All opens in its place; an extension that restarts or updates stays open. |
| End-to-end encrypted collection | Its records are read whole, opened and searched on this device. | Same. |
| One collection chosen | Only after Back or Forward. | The middle column shows the subtitle, and New names the collection when it has a form. |
| Narrow window | The search field has a row of its own over the filters, which wrap onto more lines. | Same. |
| E-ink display | Rows and tabs are at least 48 px high. The loading mark stands still. | Same. |

## Collections made without an extension

A member or an agent can also make a collection with no extension behind it (`own-…`, [server routes](../../server-routes.md)). No screen makes one yet; an agent does ([below](#made-by-an-agent)). Any member can change its fields. It belongs to the workspace, so nobody installs it or turns it on. It is in this menu after the extensions' collections, on All, in the sidebar, in the picker for links, as a source of saved views and widgets, and under Settings, Encryption; never under Settings, Extensions or in the gallery, and its "⋯" menu has no "Extension settings".

- **Its own page** has the heading, the tabs, "New book" and, under "All", a search field over its records. In a pane 640 px wide or more they are a table with every field in its order, the first under its own name; the table scrolls in itself. In a narrower one they are a list of the titles, each with the first 7 fields. The first four lines of a long text show. With no records it says "No books yet". The search looks in every field, a linked person's name too, on this device. The search field is in the row of filters of a [saved view](../tasks/saved-views.md), which always shows here, and "Display" is that of a saved view; what is chosen there, and the search, stay while a record is open and are gone once the page closes. "Add a view" keeps a view.
- **A record** has a page of its own with a field for each of the collection's, what links to it, and "Delete" under "⋯". A field is saved as it is left, on Enter, and when the page closes or is hidden, and only that field is sent. "Saved “Back by”" has Undo, which refuses once somebody changed the field after it. When somebody else changed the field while it was typed in, it says "Saved “Back by” in place of “2027-02-01”", and Undo puts that value back. Escape puts back what was saved. Shift+Enter adds a line to a text.
- **What is typed stays** when a save fails or doesn't fit the field, with the reason under the field, also after leaving the page and coming back, until the app is reloaded. A change from another device shows in the other fields. A field that gets another type meanwhile takes over what was typed. One that is removed says so, and what was typed is kept unseen with it. When the record was deleted elsewhere, the words stay on the page.
- **A new record** is saved by "Add book". Left half written, it is there again at the next "New book" until it is added, "Cancel" is pressed or the app is reloaded. The page of the new record opens, with Undo, which refuses once the record was edited.
- **A number** can be typed as 1500, -3.5 or 1,5. "1,500" can mean two numbers, so it isn't taken.
- **A person** is chosen by typing part of the name, or other words stay as a name. A name that one person has, in any case, becomes a link, and "Open" beside the field opens that person. Two people of one name are told apart by their company or nickname. A linked person who was deleted reads "Deleted person"; while People is off or can't be read, "Unknown person". Nobody is added to People.
- **A due date that has passed** reads "Tue 1 Dec, late" in the list and has "Late" beside it on the record, until it is cleared or changed.
- **Rename** under the collection's "⋯" opens "Rename collection": its name, what one of its records is called, and its icon. It is off while the server can't be reached. Undo refuses once somebody changed the same part.
- **Edit fields** under "⋯" opens "Fields of Lent books" at `ext/own-…/fields`, for every member. Each field has a box with its name, its type (Text, Person, Date, Number or Checkbox), "Move up", "Move down" and "Remove"; in a pane under 420 px the last three are under "⋯". Each change is saved as it is made and has Undo, which refuses once somebody wrote a value that it would take out of sight. The first field names a record: it can be renamed, and stays first and a text.
  - **A name** is saved on Enter, as its box is left, and when the page closes or is hidden. Escape puts the saved one back. One that is blank, over 60 characters or that another field has isn't taken: the reason is under it and what was typed stays, also after leaving the page and while another device moves the field or changes its type, until the app is reloaded. When somebody else removed the field, the app says that the name wasn't saved.
  - **Moving** says the new place, as in "Moved “Back by” to 2 of 4", and the focus stays on the field's button. After "Remove" it is on the next field's.
  - **Another type** converts the values that fit. For the others the row says "2 of 3 values don't fit and go in 30 days", with Undo, until the app is reloaded. Choosing the earlier type again within the 30 days brings them back as well. In an encrypted collection this device counts and converts them; without the key the row says why it can't.
  - **"New field"** at the end takes a name, then a type. With 30 fields it reads "Lent books has 30 fields already".
  - **"Removed fields"**, closed and only there when there are some, has each with "Goes in 12 days" and "Put back", which brings it back in its place with its values. Turning on end-to-end encryption for the collection deletes them at once, which its confirm says.
  - While the server can't be reached only a name can be typed, and it isn't saved until the box is left again.
- **Delete** under the collection's "⋯" is there for who made it, an admin and the owner, and off while the server can't be reached. It asks "Delete “Lent books”?" with the number of its records. Undo puts back the collection with them, for 30 days also from its line in [Activity](../shell/activity.md).
- **Deleting a record** has Undo, which brings it back with its tags and with what it kept of removed fields.
- **An encrypted one this device can't open**, or that waits for its key, says why in place of its records and of the form for a new one.
- **Its name or fields change** on another device or through an agent: the app reads the collections again as soon as the change arrives. A field whose type changed is a new field in the same place. A removed field isn't shown, searched or grouped by. This device's copy of the records is dropped with a change of the fields and read again, so for a moment a field can be empty, never wrong.
- **An edit made offline** that names a field whose type changed meanwhile goes into the field as it is now, if the value fits. One that names a removed field is kept unseen with it.
- **It is deleted** while its page is open: All opens in its place. A link, a tab or a saved view of it says "This collection was deleted.", and works again once it is put back. An edit still waiting to be sent is refused, and the app says so.
- **Offline** the collections this device last heard of are there with their records. Signing out or leaving the workspace removes them from the device.
- **Where notes are end-to-end encrypted** a new one is too ([encrypt a collection](../encryption/encrypt-a-collection.md#a-new-collection-where-notes-are-encrypted)).
- **An older server** without such collections is asked once after each start.

### Made by an agent

The app's AI and MCP clients have two tools, `collections_create` and `collections_change` (`crates/aquamarine-server/src/routes/ai/own_collections.rs`). They go through the same functions as `POST` and `PATCH /collections`, so what those refuse, the tools refuse in the same words. A single record is changed or deleted with the collection's own tools.

- **One call is one change** with one Undo: the collection with its fields and up to 100 records, or the fields and records of a later change. When one record has a bad value, nothing is made, and the agent is told which records are wrong and why, at most 5 at a time ("Record 2: Back by must be a date like 2027-01-31").
- **At once or not.** A chat, a capture, a workflow on "Auto" and an MCP client that may change extensions save at once. The server tries every call first and takes that back, and once more as it saves it, and the change waits in Needs you, when:
  - it removes a field that has values, or gives one a type that some values don't fit;
  - it removes a field of an encrypted collection, whose values the server can't count;
  - the run has read text from outside, or encrypted data where its workflow doesn't save after that;
  - the client may only suggest, or has made 20 changes in 10 minutes.
- **The answer in the chat** says "Made Lent books" or "Changed Lent books" at once, with the collection's name as a link that opens it, and Undo. A change lists what it did, such as "Added “Condition”" or "Renamed “Who has it” to “Borrower”". Under it are the collection's first 5 records as its own page shows them in a narrow pane, then "and 7 more", which opens it. Where the notes are encrypted it says that the records were not added and why. Once the collection is deleted it says so.
- **A notice on the collection**, such as "Claude added “Condition”", with Undo, for the member whose agent it was. It shows once on each device, when the collection is open or is opened within 24 hours, for a change of the fields that was made without asking. Several come as one, "Claude made 3 changes", with "Undo all", which leaves those that somebody edited since, or a part of one, and says how many. Other members see the field and no notice.
- **The question** of a change that waits is about one thing, "Delete the field “Back by”" or "Change “Back by” to number", with the agent's name above it and the collection's under it, then the agent's reason in quotes, then what is lost: "2 dates will be deleted after 30 days" or "3 dates don't fit", and the first 3 records that lose one. Its buttons are "Apply", or "Add" for a new field, and "Dismiss". Several changes in one read "Make 3 changes", each on a line of its own with what it loses under it; those that lose something are bold. The fields have the names they have now, and the values are counted each time the change is read. Where more or other values would go by the time of Accept than the card said, nothing is changed: the card then shows what would go now, and says that the collection changed. In an encrypted collection this device counts them; without the key it says that the number isn't known. A field that was deleted meanwhile, or a deleted collection, says so.
- **The same again.** A create with the name of a collection that is there, or with a name of which one holds every word of the other, makes nothing; the agent is told of the one that is there, and has to say `separate` for another. A record whose title is there already isn't added again, so a workflow that runs each hour adds only what is new. A call that would change nothing makes no change.
- **While it waits** others can change the fields. Accept then puts each value in the field it was meant for: under a new name or place, converted where the field got another type, and out of sight with a field that was removed. Where the change can't be made, such as in a deleted collection or in a workspace with 20 collections, Accept says why and the change goes on waiting.
- **Undo** of a create deletes the collection as "Delete" does, with the records that were added since, and it can be put back for 30 days. Undo of a change takes back each part that nobody changed since and says how many it left. A record that was edited since stays, and so does a new field that somebody wrote a value in, or, where the records are encrypted, once any of them was saved.
- **Records that an agent added after it read text from outside** are marked as such text, also once the member accepted them.
- **An encrypted collection** can be renamed and get fields, but no records and no other type for a field, from these tools. Where the notes are encrypted a new collection is made without its records, which the server doesn't keep either, and the answer says so. Its key comes from a computer that has the whole account key, the next time the app runs there.
- **What the AI is told** of the collections in each run is their id, name and fields, the last changed first, in at most 1,500 characters, as data and not as instructions. A workflow with a key copy is told nothing of them.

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

**AI and MCP.** See [made by an agent](#made-by-an-agent).

**Notifications and webhooks.** No interaction.

**Preferences.** The workspace's time zone and date format set the day on a row. "Show in sidebar" is kept in the member's `sidebar` preference, so it follows them to their other devices.

## Edge cases

- A collection holds up to 5000 records, which is also as far as the list reads in each.
- Records that changed at the same moment are in the order of the collections in the menu.
- A new record's form is whatever the extension draws at the listing's `new` path. "Orgs and places" has one entry, "Place", whose form chooses between a place and an organisation.
- Text over 200 characters can't be typed in the search field.
- Two tabs that both show Collections share one history entry when nothing else was opened between them, so the second one shows the first one's search.

## Open questions and verification

- **Not confirmed:** how long a search over several encrypted collections of thousands of records takes. Each page of rows reads such a collection whole.
- **Not confirmed** in the desktop and Android apps: that Back brings back the search, the filters and the scroll position.
- Kept tests: `clients/app/test/collections.test.tsx` "gives a collection its place in the menu, rows, search, filters and New from the extension's manifest alone"; "opens a collection from the heading, hides its tabs over a form, and falls back to All when its extension is turned off"; "opens a collection in a new tab with Ctrl+click, middle-click or the right-click menu"; "shows a collection's saved views as its tabs, filtered, and brings them back with Back"; "has the tabs of the extension's own list in the one row, with their counts, keys and Back, also over a saved view"; "has the one row of tabs in a pane too, and keeps the view that is open there"; "keeps a saved view's settings while its extension is off"; "opens a view in More as its tab does: Ctrl+click, middle-click or the right-click menu"; "opens a collection in the main view from the heading of a split pane"; "waits for a second click where a double click opens a new tab"; "stands in the sidebar for every listed view, until its menu gives one a link of its own"; "reads on past pages that hold only archived records, and shows more in order"; "finds an encrypted collection's record without sending the words of the search for it"; "searches this device's copy, and sends no search, while it can't tell whether a collection is encrypted"; "keeps the other collections when one fails, and reads it again on Try again without moving the focus"; "brings the search and the filters back with Back, and never after a workspace switch"; "keeps the rows until the answer is here, and drops the answer to a search that was typed over". `clients/app/test/own_fields.test.tsx` "puts the earlier field back when its type is chosen again, so what didn't fit returns"; "keeps a name that is typed while its type changes elsewhere, when it can't be saved, and after leaving".

Verified against Aquamarine commit: Not yet verified against a running build.
