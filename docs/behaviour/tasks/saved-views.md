# Saved views

## Summary

A saved view shows one source as a table, board, gallery, timeline, calendar or chart. The source is the member's tasks, notes, calendar events or one extension collection. Each view keeps its own settings: the kind, the field a board or chart groups by, the date fields, the table's columns, the card's second line, the gallery picture, the sort, and for tasks a [task filter](task-filters.md) or for events a tag. Views belong to the member who made them and follow that member to other devices. Other members of the workspace do not see them.

A view opens as a tab (`view/<id>`), in a pane through the Saved view widget, or from the palette. A tasks or events view can also be a calendar feed: a secret link that any calendar app can subscribe to.

## The simple case

The member is on Lists with the tag `work` filtered and opens ⋯ › "Save as view". The dialog has the tasks source and the board kind already chosen. They type "Work board" and press "Save". A tab "Work board" opens with the open `work` tasks in columns by board column, and the notice "Saved view Work board" offers Undo. They open "Display", choose "Table", and the same tasks show as rows. Ctrl+Z puts the board back.

## The interaction, event by event

### Starting

- **Palette:** "New view" opens the new view dialog; "Saved views" opens the list of views; each view is a row by its name.
- **Lists:** ⋯ › "Save as view" opens the dialog with the tasks source, the kind closest to the current one (board for Board, calendar for Calendar, table otherwise) and the current filter. ⋯ › "Saved views" opens the list.
- **Saved view widget:** with no view picked, the widget lists the member's views to pick from, or "No saved views" with "New view". The pick is kept in the widget's layout (`view_id`).

- **Extension blueprints:** an extension's blueprint can add saved views through its change set, undone with the rest of it ([templates from extensions](../notes/templates.md#templates-from-extensions)).

The new view dialog asks for the source ("Shows"), the kind ("As") and a name. The name defaults to the source's name.

### Ending at once

Closing the dialog saves nothing. A view whose extension is off or uninstalled shows "Turn on the extension that keeps <collection> to see this view." and keeps its settings, so it works again when the extension is back.

### Becoming extended

- **Display** (header): the six kinds in a grid, then only the settings the chosen kind reads: columns for a table; "Group by" for a board; "Bars by" and "Value" (count or the sum of a number field) for a chart; "Card shows" for a board or gallery; "Picture" for a gallery whose collection has an image field; "Date" for a calendar; "Starts" and "Ends" for a timeline; and "Sort". Each change applies at once with no notice, and Ctrl+Z undoes it.
- **Timeline titles:** a title sits inside its bar when it fits there on one line. Otherwise it shows after the bar, or before the bar when there is no room after it. A title too long for any of the three wraps in the widest one. Titles are measured again when the tile is resized. A finished item's bar is an outline with no fill, and its title is struck through. The bar of an item that starts before the first day shown or ends after the last one has no border and square corners at that end. A screen reader hears the title, the item's dates, and "done" when it is finished. In a widget the dates shown come first and the arrows are at the right. The heading names the first and last day shown with their months, such as "21 to 27 Dec" or "21 Dec to 3 Jan 2027", in the member's date format. Pressing the bar or its title opens the item.
- **Filter** (tasks only): the [task filter](task-filters.md) bar, kept with the view.
- **Board drag:** a card dragged, or moved with M and the arrow keys, to another column changes the grouped field. For tasks that is status, priority, board column or project, with the same rules as Lists' board. For an extension collection it is a field with choices or a checkbox. Notes and events cannot be moved. Undo puts the value back.
- **⋯ menu:** Rename, Calendar feed (tasks and events), Delete view, and New task or New note for those sources.

### Finishing

Delete view removes the view and stops its feed, and the notice offers Undo, which restores both. A feed restored this way keeps its old link.

## Calendar feed

"Calendar feed" opens a dialog with "Make feed link". The server makes a 32-character secret and stores only its SHA-256 digest. The dialog shows the link once, `<origin>/feeds/views/<secret>.ics`, with "Copy link". Opened again later, the dialog shows when the feed was last read and "The link is shown once. Stop the feed to make a new one." Stopping the feed and making it again gives a new link.

- **Tasks:** each task with a due day or a scheduled time that passes the view's filter, up to 2,000. A scheduled task is a timed event; a task with only a due day is an all-day event. In a shared workspace a view follows the member's "Show" choice on Lists (their own and unassigned tasks, or everyone's).
- **Events:** the workspace's events from 60 days back to 400 days ahead, each repeat as its own event, with the view's tag if it has one. An all-day event is on the days it names in its own timezone.
- **Sealed sources:** when calendar events are end-to-end encrypted, an events view gets no feed ("Calendar feed" is refused), since the server cannot read their titles. Events the server cannot open are left out of any feed made before encryption was turned on.
- Every event is marked free (`TRANSP:TRANSPARENT`), so a subscribed calendar does not block time with it.
- The feed answers with `cache-control: private, max-age=300` and `x-robots-tag: noindex`. A stopped or unknown link answers 404.
- Request logs write the path as `/feeds/views/[FILTERED]`.
- There is no rate limit on feed reads: the secret carries about 187 bits, so guessing one is not practical.

## Extension collections

`ui.crud` takes `views: ["table", "board", "gallery"]` (and `list`) to show its records those ways inside the extension's own tab, with a tab for each kind ([components](../../extensions/components.md#uicrud)). Its grouping is the same code as the saved view's board (`views/generic/model.js`).

## Design choice

The settings live in one "Display" menu in the header (option C). Two other options were drawn: a settings panel beside the view (A), and a second toolbar row with a control for each setting (B). C was picked because:

- the header stays one row at every size, so a one-third tile keeps its height for the items;
- the menu shows only the settings the current kind reads, where B shows controls that do nothing for some kinds;
- the six kinds show as a grid of icons with their names, which needs no explanation beside it.

## Limits

- 100 saved views per member, and 60,000 characters for all of them together.
- A board or chart shows 30 groups; the rest join one "Other" group, which takes no drops.
- Rows show 50 at a time, with "Show more".
- An events view reads 31 days at a time (a month for the calendar, up to four weeks for the timeline).

## Where it lives

- `clients/app/src/views/generic/` (screen, widget and palette commands, record view, sources, saved, model, view items)
- `crates/aquamarine-core/src/views.rs` (the task filter the feed applies), `ics.rs`
- `crates/aquamarine-server/src/routes/view_feeds.rs`, migration `20261219041000`
- Proof: `saved_views.test.tsx`, `view_model.test.ts`, `extension_crud_views.test.ts`, `task_filters.test.tsx` (cases shared with `views_cases.json`); `cargo test -p aquamarine-core views ics`; `cargo test -p aquamarine-server view_feed`; contract cases `view_feeds/*`.
