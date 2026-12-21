# Export

## Summary

Besides the whole-workspace exports on Settings › Data ([import and export](../notes/import-and-export.md)), the person can save what is in front of them as a file:

| What | Formats | Where |
| --- | --- | --- |
| One note | Markdown (.md), HTML, PDF | The note's ⋯ menu, "Export" |
| One canvas | SVG, PNG | The canvas's ⋯ menu, "Export" |
| Selected notes | Markdown, as a zip | Selection bar, "Export as Markdown" |
| Selected tasks | CSV, Markdown, Calendar (.ics) | Selection bar, "Export" |
| A task list or project | CSV, Markdown, Calendar (.ics) | Lists' More menu, "Export" |
| The calendar's days | .ics | Calendar's More menu, "Export as .ics" |
| All tasks | CSV | Settings › Data, "Tasks as CSV" |
| The calendar | .ics | Settings › Data, "Calendar as .ics" |
| An extension's records | CSV | A button or menu item the extension adds |

Every one of these is made on this device from its copy of the workspace, so encrypted notes, tasks, events and records export as the person reads them. Nothing is sent to the server. CSV and .ics are written by the same code (`aquamarine-core`, through WebAssembly) the server uses for a saved view's calendar feed, so an exported .ics and a feed hold the same events written the same way.

## The simple case

The person opens a list of tasks, presses More, then "Export". A dialog "Export 12 tasks" offers "CSV", "Markdown" and "Calendar (.ics)", with CSV chosen, and the buttons "Export" and "Cancel". They press "Export". On the web the browser saves "Tasks.csv"; in the desktop app a save dialog opens with that name. A note says "Exported 12 tasks as CSV". There is no Undo, since nothing in the workspace changed.

## The interaction, event by event

- **One note.** "Export" opens a submenu: "Markdown", "HTML" and "PDF". Markdown is the note as the [workspace folder](../workspace-folder/workspace-folder.md) writes it, frontmatter included. HTML is one page with the note's title as its heading, the body as the app shows it, and a small stylesheet of its own; images from other servers load from where they are. PDF opens the system's print dialog on that page, where the person picks "Save as PDF". The note "Exported the note as Markdown" (or HTML) follows a save; PDF has none, as the print dialog says what happened. A note this device cannot open shows no "Export".
- **Selected notes.** One zip, each note at its path in the workspace, as the Markdown export of the whole workspace places them. A canvas is kept as its `.canvas` file. Notes this device cannot open are left out and the note says how many: "Exported 3 notes as Markdown. 1 locked note wasn't included."
- **Tasks**, from a selection, a list or Settings:
  - **CSV** has the columns Title, Status, Due, Scheduled, Duration, Estimated, Actual, Project, Tags, Priority, Completed and Note. Due is the day (`2026-12-24`). Scheduled and Completed are ISO times on the workspace's clock without an offset (`2026-12-21T09:00`). Duration, Estimated (the length the person last set) and Actual (how long they said it took) are minutes. Tags are separated by spaces. Note is the title of the note the task is linked to. The file is UTF-8 with a byte order mark, so Excel reads it, and quotes a field holding a comma, a double quote or a line break (RFC 4180).
  - **Markdown** is a checklist, `- [ ] Title (due 2026-12-24)`, with `- [x]` for done tasks.
  - **Calendar (.ics)** holds each task with a date: a scheduled task at its time, a task with only a due day as an all-day event. Tasks without a date are left out and the note says so: "Exported 3 tasks as .ics. 2 tasks without a date weren't included." With none dated, nothing is saved and the note reads "None of these tasks has a date, so none can go in a calendar".
  - A list exports the tasks it shows, with its filter and Mine / Everyone applied.
- **Calendar.** "Export as .ics" saves the events of the days shown, each occurrence of a repeating event on its own, as "Calendar 2026-12-21 to 2026-12-27.ics". Settings' "Calendar as .ics" covers 60 days ago to 400 days ahead, the span a view's feed covers. Events this device cannot open are left out.
- **Extension records.** An extension adds the export to its view; the app writes the file. The first column is `id`, then the collection's declared fields in order, then any other field its records hold, then `workspace_tags`, `created_at` and `updated_at`. A list of plain values is one cell joined with "; "; anything nested is JSON.

File names keep letters, digits, spaces and `. _ -`; accents are dropped and anything else becomes a space. A name left empty becomes "Export".

## Modifiers

| Context | Effect |
| --- | --- |
| Android app | "PDF" is not offered: the webview has no print dialog. |
| Desktop app | A save dialog with the file's name; cancelling it saves nothing and shows no note. |
| Offline | Every export works: all are made from this device's copy. Settings' "Calendar as .ics" uses the days this device has kept. |
| Encrypted workspace | Exports hold the opened text. A record this device has no key for is left out. |

## Cancel and interrupt

Cancel or Escape in the format dialog or the save dialog saves nothing. Closing the print dialog prints nothing.

## Interactions with other systems

- **Saved view feeds** ([saved views](../tasks/saved-views.md)) and the .ics export share `aquamarine_core::ics`: the feed's bytes did not change when its event conversion moved there, which the server test `feed_document_bytes` holds.
- **Extensions** use `export: "<collection>"` on a button or menu item ([extension API](../../extensions/api.md)).

## Edge cases

- A task's title with a line break is one line in the Markdown checklist.
- A UID in an .ics names the server (`task-<id>@<host>`) and stays the same from one export to the next, so a calendar app that matches UIDs updates the events rather than adding copies.

## Verification

- Core: `csv` tests (quoting, empty file); `ics` tests.
- Server: `routes::view_feeds::tests::feed_document_bytes` (the feed's bytes), `integrations::feeds::tests::exported_calendars_read_back` (an exported file reads back through the calendar subscription parser).
- App: `clients/app/test/exports.test.ts`.
