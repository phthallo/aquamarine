# Saved views

## Summary

A saved view shows one source as a table, board, gallery, timeline, calendar, chart or custom view. The source is the member's tasks, notes, calendar events or one extension collection. Each view keeps its own settings: the kind, the field a board or chart groups by, the date fields, the table's columns, a board card's second line, the parts of a gallery or custom view, the sort, and for tasks a [task filter](task-filters.md) or for events a tag. Views belong to the member who made them and follow that member to other devices. Other members of the workspace do not see them.

Saved views are tabs in the row under the heading of the screen they belong to, after that screen's own tabs:

| Screen | Its own tabs | The saved views after them | Address of an open view |
|---|---|---|---|
| Lists ([task views](task-views.md)) | "All", "Unscheduled", each active project | Every view of tasks | `tasks/view/<id>` |
| A collection ([collections](../extensions/collections.md)) | "All", or the tabs the extension gives its list | Every view of that collection | `collections/<extension>/<collection>/<id>` |
| A tag ([tags](../settings/tags.md#the-tags-own-page)) | "All" | Every view narrowed to that tag, whatever its source | `tag/<name>/view/<id>` |

A view also opens on its own page (`view/<id>`), in a pane through the Saved view widget, or from the palette. A tasks or events view can also be a calendar feed: a secret link that any calendar app can subscribe to.

## The simple case

The member is on Lists in the Kanban view with the tag `work` filtered and presses "+" ("Add a view") at the end of the row of tabs, then "New view". The dialog has the board kind already chosen. They type "Work board" and press "Save". A tab "Work board" is added to the row and opens with the open `work` tasks in columns by board column, and the notice "Saved view Work board" offers Undo. They open "Display", choose "Table", and the same tasks show as rows. Ctrl+Z puts the board back.

## The interaction, event by event

### Starting

- **Palette:** "New view" opens the new view dialog; "Saved views" opens the list of views; each view is a row by its name.
- **"+" ("Add a view")** at the end of the row of tabs opens the new view dialog. On Lists it first opens a menu with "New view" and "New project"; the dialog then starts from the kind closest to the current one (board for Kanban, calendar for Calendar, table otherwise) and the current filter. On a collection the view is of that collection, and on a tag's page it is narrowed to the tag. With 100 views the app says so and opens no dialog.
- **A tab** opens its view under the same heading and row, with a step in the history. Ctrl+click (⌘+click on a Mac) and middle-click open it in a new tab of the app. The arrow keys, Home and End choose a tab, which opens once the keys have rested for 150 ms and takes the place of the last step.
- **Lists:** ⋯ › "Saved views" opens the list.
- **Saved view widget:** with no view picked, the widget lists the member's views to pick from, or "No saved views" with "New view". The pick is kept in the widget's layout (`view_id`).
- **The app's own chat:** "make a bookshelf of my reading notes by rating" proposes a view ([from the chat](#from-the-chat)).
- **Extension blueprints:** an extension's blueprint can add saved views through its change set, undone with the rest of it ([templates from extensions](../notes/templates.md#templates-from-extensions)).

The new view dialog asks for the source ("Shows"), the kind ("As") and a name. On Lists and a collection there is one source, so it isn't asked for. The name defaults to the source's name, or with one source to the kind's.

### Ending at once

Closing the dialog saves nothing. A view whose extension is off or uninstalled shows "Turn on the extension that keeps <collection> to see this view." and keeps its settings, so it works again when the extension is back. A view of a [collection made without an extension](../extensions/collections.md#collections-made-without-an-extension) that was deleted says "This collection was deleted." There the title has the name of the collection's first field, a person has their name, by which a view sorts and groups, and a due date that has passed reads as late. A column, a sort or a group follows a field whose type changed, and so does a filter by a checkbox that is one again. While a filter is by a field that was removed, or that has another type now, no records show: the view says "This view filters by “Returned”, which was deleted." or "…, which has another type now.", and "Clear" in the row takes the filter off. The view keeps what was saved, so it is as before once the field is back.

A view that isn't on this device says "This view was deleted" once the server has answered, and "This view can't be loaded" offline.

### Becoming extended

- **Display** (at the end of the row of tabs, or in the header of the view's own page): the seven kinds in a grid, then only the settings the chosen kind reads: columns for a table; "Group by" for a board; "Bars by" and "Value" (count or the sum of a number field) for a chart; "Card shows" for a board; "Size" and the parts for a gallery; "Arrange", "Size" and the parts for a custom view, with "Group by" for its shelf and "Date" for its days; "Date" for a calendar; "Starts" and "Ends" for a timeline; and "Sort". Each change applies at once with no notice, and Ctrl+Z undoes it.
- **Custom:** three arrangements that no other kind has. *List* has a full-width row per item, with its picture at the side. *Shelf* has tall pictures that wrap, under a heading for each value of "Group by" (no headings with "None", or when no item has a value). *Days* has a heading per day with the items under it in time order, or in the order of "Sort", and last those with no date; a date-time under its own day shows only the time. Days of events move 31 days at a time with the arrows and "Today". Days, a calendar or a timeline of a collection with no date field says "No date field", and Display leaves the date settings out. A view whose layout was never edited starts from its fields: with an image field a shelf, else with a date field days, else a list. It shows the picture, the title and the field the view has as its second line.
- **Parts:** a gallery or custom view draws each item from up to 8 parts in order: its title, a picture from an image field, and fields. In Display each part has "Move up", "Move down" and "Remove", and "Add" lists the fields not shown yet. The last part can't be removed. Pressing a part's name opens its settings: "Shape" (wide, square, tall) for a picture; "Show as" (text, or a bar against the largest value in the view) for a number; "Field name"; and "Same line", which puts it beside the part before. Tags and lists show as chips and a ticked checkbox as a check with the field's name; an empty value, or a box that isn't ticked, shows nothing. A long text shows its first four lines. An item without a picture shows its title on a plain surface of the same shape, or in a row only the surface. A part whose field the extension removed isn't drawn, and keeps its row in Display until it is removed there. Gallery and Custom share one set of parts, so a change of kind keeps them. An app of version 0.1.11 or older shows a custom view as a table. An app shows a kind it does not know as a table, and keeps that kind and every other setting it does not know when something else about the view changes.
- **An item** of a gallery or custom view opens with a press anywhere on it. It is one stop for the Tab key, named by its title.
- **Timeline titles:** a title sits inside its bar when it fits there on one line. Otherwise it shows after the bar, or before the bar when there is no room after it. A title too long for any of the three wraps in the widest one. Titles are measured again when the tile is resized. A finished item's bar is an outline with no fill, and its title is struck through. The bar of an item that starts before the first day shown or ends after the last one has no border and square corners at that end. A screen reader hears the title, the item's dates, and "done" when it is finished. In a widget the dates shown come first and the arrows are at the right. The heading names the first and last day shown with their months, such as "21 to 27 Dec" or "21 Dec to 3 Jan 2027", in the member's date format. Pressing the bar or its title opens the item.
- **Filter** (beside Display) opens and closes the [row of filters](task-filters.md#the-row). In Lists the row shows by itself as it does for the other tabs. For tasks it is the [task filter](task-filters.md), with the same rules as on Lists: a snoozed task shows only under the status "All" until it wakes, and "This week" moves on by itself. For notes, events and records, one tag, and for notes and records one choice of each field that has choices or is a checkbox. It is kept with the view. The search field of a view of notes, events or records narrows what is shown to the words typed, in any field, and is not saved; closing the row clears it. A filter by a folder that is gone keeps showing nothing, with the marked chip "Folder: deleted". On a tag's page the tag is fixed and isn't shown.
- **Board drag:** a card dragged, or moved with M and the arrow keys, to another column changes the grouped field. For tasks that is status, priority, board column or project, with the same rules as Lists' board. For an extension collection it is a field with choices or a checkbox. Notes and events cannot be moved. Undo puts the value back.
- **⋯ menu** ("<name> actions", and a right-click on the tab): Rename, Duplicate, Calendar feed (tasks and events) and Delete. A view on its own page also has New task or New note for those sources.

### Finishing

Delete removes the view and stops its feed, and the notice offers Undo, which restores both. A feed restored this way keeps its old link. When the deleted view is open in a row of tabs, the row's first tab opens in its place. When another device deleted it, the app also says "<name> was deleted".

When a tag is renamed, the views narrowed to it follow. Renamed on its own page, that page takes the new name in place, with its tabs and the focus where they were; in a pane the main view's address stays. A view open on the tag's page stays open on the page of the new name, also when another device renamed the tag. On "All" the page takes the new name too when the tag is renamed in another pane or on another device, once this device has synced.

## From the chat

The assistant can make a saved view of any kind, and change one, with the tools `views_create` and `views_update`. They are only in the member's own chat: not in captures, workflows or MCP clients.

- **The card** says "Add saved view “Bookshelf”" or "Change saved view “Bookshelf”: size", or "Change saved view “Bookshelf” to a table" for another kind, with the source and the kind under it, then "Add" or "Apply" and "Dismiss". Under the buttons is the view, drawn from the member's own records, and cut off where the card ends. It can't be pressed. In a set with other changes each view shows under its row.
- **Accepting** makes the tab or changes the view, and a notice offers Undo. A change is laid over the view as it is by then, so what the member set by hand meanwhile stays. With 100 views, no room left, a deleted view, a deleted collection or a removed extension, accepting says why and the change goes on waiting.
- **Undo** of a new view deletes it, unless it was changed since. Undo of a change puts back each setting that is still as the assistant left it, each part of the layout and the filter on its own, and keeps the others. When none is left to put back, it says that undo would lose the later edit.
- **Which view:** the open one, without its name being said; one that the message names in more than one word, or in one word when none is open; else the last one that the conversation proposed a change of. With two of one name, the open one, else the newest.
- **What is sent:** the ids, names, types and fixed choices of the fields a view can show, and the settings of that view, with its name and its filter's tag and text. No record is sent, and no other name of a project, folder or tag. It is sent only with a view open, in a conversation that proposed one, or when the message has a word such as "view", "board", "table", "shelf" or "chart". Only the fields of the view's source and of the sources that the message names go to the model, up to 6; without any, those of tasks, notes and events. Of the other sources it gets the keys.
- **What is checked:** the server leaves out a field that the source doesn't have or that doesn't fit its use, and tells the assistant. For a collection made without an extension it goes by the fields that are there now, so the answer that makes one can propose a view of it too. When nothing usable is left, such as a board with no field to group by, there is no card and the assistant is told why. A filter holds only a tag, project or folder that exists and choices that the source offers, and that of an events view only a tag. The text of a task filter is free, but where notes are end-to-end encrypted it must be words of the member's own message. The name is free text.

## Calendar feed

"Calendar feed" opens a dialog with "Make feed link". The server makes a 32-character secret and stores only its SHA-256 digest. The dialog shows the link once, `<origin>/feeds/views/<secret>.ics`, with "Copy link". Opened again later, the dialog shows when the feed was last read and "The link is shown once. Stop the feed to make a new one." Stopping the feed and making it again gives a new link.

- **Tasks:** each task with a due day or a scheduled time that passes the view's filter, up to 2,000. The filter is read at each fetch, so a feed of "This week" moves on at midnight in the workspace's time zone, by the member's "Week starts" day, and a snoozed task joins the feed once it wakes (at once with the status "All"). A scheduled task is a timed event; a task with only a due day is an all-day event. In a shared workspace a view follows the member's "Show" choice on Lists (their own and unassigned tasks, or everyone's).
- **Events:** the workspace's events from 60 days back to 400 days ahead, each repeat as its own event, with the view's tag if it has one. An all-day event is on the days it names in its own timezone.
- **Sealed sources:** when calendar events are end-to-end encrypted, an events view gets no feed ("Calendar feed" is refused), since the server cannot read their titles. Events the server cannot open are left out of any feed made before encryption was turned on.
- Every event is marked free (`TRANSP:TRANSPARENT`), so a subscribed calendar does not block time with it.
- The feed answers with `cache-control: private, max-age=300` and `x-robots-tag: noindex`. A stopped or unknown link answers 404.
- Request logs write the path as `/feeds/views/[FILTERED]`.
- There is no rate limit on feed reads: the secret carries about 187 bits, so guessing one is not practical.

## Extension collections

`ui.crud` takes `views: ["table", "board", "gallery"]` (and `list`) to show its records those ways inside the extension's own tab, with a tab for each kind ([components](../../extensions/components.md#uicrud)). Its grouping is the same code as the saved view's board (`views/generic/model.js`).

## Design choice

The settings live in one "Display" menu (option C). Two other options were drawn: a settings panel beside the view (A), and a second toolbar row with a control for each setting (B). C was picked because:

- the controls stay one row at every size, so a one-third tile keeps its height for the items;
- the menu shows only the settings the current kind reads, where B shows controls that do nothing for some kinds;
- the kinds show as a grid of icons with their names, which needs no explanation beside it.

## Limits

- The row of tabs is one line in both looks. What doesn't fit goes under "More", and the chosen tab always shows. Once a longer chosen name would get less than 96 px, Filter and Display go under "More" as items that open the same panels, with a dot on "More" and on the item while a filter is on. Where that is not enough, "New view" ("Add a view" on a tag's page or a collection) and the view's ⋯ menu go there too, and last "More" shows only its arrow. The focus moves to "More" from a button that goes there. A name is cut at 220 px, or sooner where the row has less room, all of which it takes; its tooltip has it whole.
- Two devices that change two views, or two settings of one, both keep theirs. An app from before that sends all its views at once; when that would lose a view or a change it hasn't seen, it is refused with "Your saved views changed on another device, so this was not saved. Update Aquamarine here to delete a view." and the app then has the current views.
- 100 saved views per member, and 60,000 characters for all of them together.
- A board or chart shows 30 groups; the rest join one "Other" group, which takes no drops.
- Rows show 50 at a time, with "Show more".
- An events view reads 31 days at a time (a month for the calendar, up to four weeks for the timeline).

## Where it lives

- `clients/app/src/views/generic/` (the row of tabs in `view_tabs.tsx`, screen, widget and palette commands, record view, sources, saved, model, view items; `parts/` has what the kinds draw an item with, `layout.ts` and `layout_parts.tsx` the parts of a gallery or custom view and their rows in Display)
- The chat: `views/generic/ask.ts` (what is sent), `screens/view_proposal.tsx` (the card), `crates/aquamarine-server/src/routes/ai/saved_views.rs`; `saved_view_changes` of `PATCH /me` in `preferences.rs`
- `crates/aquamarine-core/src/views.rs` (the task filter the feed applies), `ics.rs`
- `crates/aquamarine-server/src/routes/view_feeds.rs`, migration `20261219041000`
- Proof: `saved_views.test.tsx`, `collections.test.tsx`, `view_model.test.ts`, `extension_crud_views.test.ts`, `task_filters.test.tsx` (cases shared with `views_cases.json`); `cargo test -p aquamarine-core views ics`; `cargo test -p aquamarine-server view_feed`; contract cases `view_feeds/*` and `views/*`.
