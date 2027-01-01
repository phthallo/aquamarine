# Live lists

## Summary

A live list is a block in a note that shows the tasks, notes or records that match a few filters. It follows the workspace: a task finished anywhere leaves the list, and one that starts to match comes in. The note keeps only the filter, never the rows. Edit mode and read mode show the rows; source mode shows the filter as text.

## The simple case

A note holds the list "Craft fair, due this week". Under that heading are the open tasks of the project Craft fair that are due this week, as rows of [Lists](../tasks/task-views.md). The member ticks one. It stays in its place, struck through, for a moment, and then the list closes up. The note itself has not changed.

## The text in the note

```markdown
> [!list] Craft fair, due this week
> - Tasks
> - Not done
> - Project: [Craft fair](aquamarine:aquamarine/project-<id>)
> - Due this week
```

- The first bullet is the source: "Tasks", "Notes", or a link to an extension's collection such as `[People: Contacts](#/collections/people/contacts)`. Each other bullet is one filter, in the words of its chip.
- Tasks: "Not done", "Any status", "Unscheduled", "Planned" or "Done"; "Project:", "Tag:" and "Contains:"; "Low and up", "Medium and up" or "High"; "Made by agents"; and the days "Overdue", "Today", "Tomorrow", "This week", "Next week", "This month", "Next month", "2027-01-04 to 2027-01-09", "By 2027-01-09" and "From 2027-01-04". With "Due" before the day it is the due date, else the [task's day](../tasks/task-filters.md). Without a line about the status, a task of any status matches.
- Notes: "Folder:" and "Tag:". Records: "Tag:" and the fields with choices, as "Format: Disc".
- A project or folder is found by its link, so a rename changes nothing. One without a link, or from another workspace, is found by its exact name when only one has it.
- A callout is a live list only when its type is `list`, it starts at the beginning of a line on the page or in a column, and its first bullet is a source. Any other `[!list]` callout, and one in a quote, a list item or a canvas card, stays the callout it is.
- A heading is plain words. "#", "[[" and "%%" in a heading or after "Contains:" are written as character references (`&#35;`), so that the note does not get that tag, link or comment.
- An untouched list is written back as it was, byte for byte. An older version of the app shows the callout and keeps it.

## The rows

- **Tasks** are in the order of their day, then as Lists orders them. Whose tasks a list shows is the member's own "Show" choice, so two members can see different rows in one note. Subtasks and snoozed tasks are left out, but for "Any status", which has the snoozed ones.
- **Notes** are in the order of their last edit, without the note the list is in. **Records** are in the order of their titles.
- Ten rows show at first. "Show all 43" opens Lists with the filter. For notes and records, and for tasks when the workspace's notes are encrypted, the rows open in the note, 50 at a time, as a tab keeps its filter where the server can read it.
- **Ticking** a task is the same as in Lists: a blocked task asks first, a repeating one makes its next, and Undo and Ctrl+Z reopen it. After a tick with the keyboard the focus goes to the next row's box.
- A line that this version can't read, or a project or folder that is gone, leaves the list without rows, as leaving out a filter would show more than was asked for. The list says which: "Craft fair was deleted", "Nothing has the tag garden", "“Colour: green” is not a filter".
- With no match it says "Nothing matches these filters". A failed read says why, with "Try again". When the extension is off: "Turn on the extension that keeps People: Contacts to see this list." When a collection made without an extension was deleted: "This collection was deleted."

## Making one

"Live list" in the insert list ([page editor](page-editor.md)) opens a field below the caret's block, with the example "open craft fair tasks due this week". Nothing is in the note yet.

1. The member types what the list is to show. [The words are read](../tasks/title-parsing.md) on this device and are not sent. Under the field are chips: the source, and one for each filter. Under them are the first rows that the list will have.
2. Words that no filter reads are marked chips. Pressing one offers projects, tags, folders and choices with a like name, `Contains “lanturn”` for a list of tasks, and "Remove". Insert is off while one is left, and Enter goes to it.
3. A chip's words open its choices, its × takes its filter away, and "+ Filter" adds one, with the menu of [Lists](../tasks/task-filters.md#the-row). A chip changed this way stays until the line says something else about its part.
4. Insert, or Enter in the field, puts the list where the field was, and the caret goes to the line under it. It is one step to undo. Cancel or Escape closes the field, with the note and its undo list as they were.

The heading is made of the filter's words, such as "Craft fair, due this week".

## Changing one

In edit mode the heading is a field, and "Filter 3" beside it says how many filters are on. Pressing it shows the chips, and each change applies at once and is one step to undo. The heading follows the filter until the member types another. The chips also show by themselves while a line can't be read, marked, with the same offers.

## Keyboard

An arrow key selects the list, Enter goes to its first box or button, Tab goes on through them, and Escape goes back to the text. Backspace beside a list selects it, and a second one deletes it.

## Interactions with other systems

- **Encryption.** The filter is only in the note, so an encrypted note keeps it encrypted. It is in no preference, layout, log or request.
- **Offline and sync.** Tasks and notes come from this device. A collection never read here says that it could not be loaded.
- **Other devices and members.** A list changed on two devices merges by line, like any text.
- **Publishing.** The whole list is left out of a published page ([publishing](publishing.md#live-lists)).
- **Extensions.** Two lists of one collection share a read.
- **AI and MCP.** They read the text above. `notes_get` says that the app fills in the rows.
- **Export.** Markdown keeps the filter. Print, PDF and HTML have the heading and the rows as they are now, up to 200, with nothing to press, and a list without rows says why.
