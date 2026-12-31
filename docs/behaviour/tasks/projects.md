# Projects

## Summary

A project is a named, coloured group of tasks. A task is in at most one project. Projects are tabs in the row under the heading of the Lists screen ([task views](task-views.md)): "All", "Unscheduled", one tab per active project, then the [saved views](saved-views.md) of tasks and a "+" button ("Add a view") whose menu has "New project". A project's tab shows its name, its colour and the number of its open tasks. Clicking it filters the views to that project ([task filters](task-filters.md)). Dropping a task on it moves the task into the project ([drag tasks](drag-tasks.md)).

There is no Projects screen and no page for one project: the row of tabs is where projects are listed, created and edited, and a project's tasks are its filtered Lists screen. Every link to a project (the palette's project rows, "New project" in the palette and in the Projects widget, search results, a project chip on a task card) opens the Lists screen in the list view filtered to that project. That list's header reads the project's name, as its tab does. A project in the Projects widget opens in a new tab, so the note or screen beside the widget stays open. The old routes `projects` (opens Lists) and `project/<id>` (opens that filtered list) still work. No progress bar or "N of M done" text is shown for a project.

A project has a name, up to 20 other names, a colour, an optional keyword and an optional linked note. The keyword lets a typed "#keyword" in a title or capture choose the project ([title parsing](title-parsing.md)). Projects can be created, edited, reordered by dragging, archived, restored and deleted. Archiving hides a project but keeps its tasks in it; deleting removes the project and keeps its tasks without a project.

## The simple case

The user presses "+" at the end of the row of tabs, then "New project". The "New project" dialog opens with the name selected. They type "Garden", leave the colour, which is one that no other active project has while one is free, and press Enter. The dialog closes and a "Garden" tab appears after the other projects, already chosen, so the views show only Garden tasks (none yet). The project is saved in the background ([records and sync](../foundations/records-and-sync.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Dialog: "+", double-click a tab, "Edit project", or the palette entry "New project"
    Dialog --> Closed: Escape, click outside (discard)
    Dialog --> Saved: Save or Enter with a name (commit)
    Dialog --> Archived: "Archive" (commit, no question)
    Dialog --> Asking: "Delete"
    Asking --> Deleted: "Delete" (commit)
    Asking --> Dialog: Cancel, Escape or click outside (discard)
    Archived --> Active: "Restore" in "Archived projects" (commit)
    Saved --> [*]
    Deleted --> [*]
```

### Starting

- **New.** "New project" in the "+" menu, or the palette entry "New project". The dialog is titled "New project". It has no fields for the other names and the keyword, which are set later with "Edit project".
- **Edit.** Double-click a project's tab, or choose "Edit project" in its right-click menu or in the ⋯ menu ("<name> actions") at the end of the row while the project is chosen. The dialog is titled "Project". If the project is gone, it reads "This project was deleted."
- **Archived list.** "Archived projects" in the header's ⋯ menu appears only when some project is archived. It opens a dialog, "Archived projects", which lists each with a "Restore" button, or "Nothing archived.". This is the only place to restore a project; there is no "This project is archived" banner.
- **Reorder.** Drag a project's tab left or right ([actions and input](../foundations/actions-and-input.md)). Projects under "More" keep their order.
- **Open in a new tab.** Ctrl+click, middle-click, or "Open in new tab" in the right-click menu of a project, "All" or "Unscheduled".
- **Merge.** "Merge with…" in the same menus as "Edit project" [merges two projects](../records/merge.md#merge-with), and then the tab of the one that stays is open.
- **Open the linked note.** "Project note" in the same menus as "Edit project", when the project has a linked note. It opens the note, not a project screen.

### Ending at once

Escape, a click outside or the dialog's close button closes it with nothing saved, when no field was touched. Once a field has been edited, closing asks "Discard changes?" with "Discard" and a cancel button. The name must not be blank: "Save" is disabled and Enter does nothing. Choosing "Cancel" in the delete question returns to the dialog.

### Becoming extended

The dialog has these fields:

| Field | Control | Notes |
|---|---|---|
| Name | Text | Up to 80 characters. Required. |
| Colour | Swatches | gray, blue, teal, green, amber, rose, violet. A new project starts with one that no other active project has, or blue when all are taken. |
| Other names | A row each, with a remove button | Only for an existing project. At most 20, each of at most 80 characters. "Add a name" adds a row and is gone at 20. Empty ones, repeats and the project's own name are dropped on save, whatever their case. The keyboard goes to a new row's field, and after a remove to the next row's button or to "Add a name". |
| Keyword | Tag picker with "#" | Only for an existing project. One keyword. The hint reads "Captured text with #keyword goes to this project." Saved in lower case. |
| Note | Note picker | Links a note; "New" makes a note named after the project when saved. |

For an existing project there are also "Archive" and "Delete" buttons.

### While extended

- Changes apply only on "Save". Nothing is saved while typing.
- Opening the linked note from the dialog saves the project first, then opens the note ([references and mentions](../notes/references-and-mentions.md)).
- The dialog does not follow changes made elsewhere.

**Merged from.** A project that others were merged into says so below its last field, with [Undo](../records/merge.md#merged-from) behind it.

**From your notes.** Below the last field of a saved project is a fold with what notes say about it, such as who leads it and when it is due ([facts](../ai/facts.md#the-list)). It is closed at first, and isn't there when no note says anything.

### Finishing

- **Save.** The tab appears or changes at once on this device and one write is queued. A new project is chosen in the row, so the views filter to it. When the server accepts it, nothing visible changes. A new project goes to the end of the order.
- **Archive.** No question is asked. The dialog closes when the write is accepted locally; if it fails, the dialog stays open and an error note shows. The tab leaves the row and the project appears in "Archived projects". Its tasks stay in it and stay visible in other filters, but the project no longer appears in the "Project" drop-downs of the filter and of the task editor, and "#keyword" no longer matches it.
- **Restore.** The tab returns at its old place in the order.
- **Delete.** The question reads "Delete <name>?" with "Its tasks stay, without a project." and the buttons "Delete" and "Cancel". After "Delete" the project and its tab are gone, the row chooses "All" if the deleted project was chosen, and every task that was in it shows no project at once. The linked page, if any, is not deleted. A project made on this device and never sent is simply forgotten.
- **Reorder.** Dropping a tab between others puts it there. The new order is queued as one write. Archived projects are not reordered.

If the server refuses a write, the project returns to the server's version and an error note shows ([records and sync](../foundations/records-and-sync.md#finishing)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New project | A colour that no other active project has, no keyword, no page. | The user can change the name, the colour and the page. |
| Existing project | The saved values. | Same. |
| Chosen project | The ⋯ menu with its actions shows at the end of the row. | No effect. |
| Narrow window | The row stays one line. Tabs that don't fit are under "More", with the same clicks, menu and drops. | No effect. |
| Offline | All actions work and are queued. | Same. |
| Encrypted workspace | Same; projects are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the dialog; nothing saved. | In the delete question, means Cancel. In the dialog, asks "Discard changes?". |
| Click outside | Same. | Same. |
| Navigate away | Cannot happen; the dialog is modal. | Same. |
| Switch workspace | Not confirmed. | Not confirmed. |
| Window hidden or closed | Nothing to keep. | Typed values are lost. A saved project in the outbox is kept ([records and sync](../foundations/records-and-sync.md)). |
| Server unreachable | All actions work offline. | Same. |
| Signed out | The app returns to sign-in. | Queued changes are kept on this device and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Projects are not encrypted. | Cannot happen. |
| Changed elsewhere | The row follows within 30 seconds. | The dialog keeps its values; Save overwrites name, colour, keyword and page together, and the other names only when they were changed in the dialog. |
| Deleted elsewhere | The tab disappears. | The open dialog stays; Save is refused and an error note shows. Not confirmed. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can create, change, archive and delete projects. An API token needs a scope that writes tasks. Not confirmed.

**Encryption.** No interaction. Projects are not encrypted.

**Offline and sync.** Each action is a queued write. A project made offline has a local id; tasks put into it before it is sent are held until it is accepted, and its tab stays chosen then ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** They see the change within 30 seconds.

**History and undo.** No undo, except for a task dropped on a project's tab ([drag tasks](drag-tasks.md)). Archive can be undone with "Restore". Delete cannot.

**Containers.** A project is a container of tasks only. It is not a folder of pages; its page is an ordinary note that the project links to.

**Archived and locked state.** Archived projects are hidden from the row, the drop-downs and the keyword match. Tasks stay in them. A filter that names an archived project still applies. The grid view lists such tasks under "No project" ([task views](task-views.md)).

**Workspace folder.** No interaction. Not confirmed whether the project name appears in task list files.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The AI and MCP clients can read projects and set a task's project. Whether they can create projects is not confirmed.

**Notifications and webhooks.** Projects fire no webhook events. A project named in a task shows in a connected calendar or task service only through the task.

**Preferences.** No preference applies.

## Edge cases

- **Count.** A tab counts open top-level tasks in the project, not subtasks, not done tasks.
- **Same keyword twice.** The server refuses a keyword another project of the workspace already has, archived projects included, with "Keyword has already been taken". The check ignores case and surrounding spaces, since keywords are saved trimmed and in lower case. The dialog checks the projects on this device first and stays open with the message under the keyword field. For a new project it also waits for the server's answer when the server can be reached: a refusal keeps the dialog open with the typed values and the server's reason, and nothing is made. Offline, the dialog closes and a later refusal removes the project with an error note.
- **Keyword and name.** "#garden" matches a project by keyword or by its name or one of its other names, with spaces turned into hyphens. A project's own name or keyword comes before another project's other name, and the first in the order of the row counts when two have it. An other name that a second project has too matches neither. A capture reads the same on this device and on the server.
- **Too many or too long other names.** The dialog can't hold them. The server refuses them from an API client with "Other names are too many (maximum is 20)" or "Other names are too long (maximum is 80 characters)".
- **A click on a project's tab keeps the status** filter ("Done", "All"); only "Unscheduled" becomes "Not done" ([task filters](task-filters.md)).
- **Clicking a project name on a task** opens a task list for that project instead of the task.
- **A saved tab or link to a deleted project** (`project/<id>`) opens Lists filtered to that id and shows nothing; there is no "This project was deleted." page.
- **Deleting the selected project from its dialog** clears the project from the filter, so "All" is selected and every open task shows. A project deleted on another device leaves a filter that names it, and the views show nothing until "All" is chosen. Not confirmed.
- **Order after restore.** A restored project returns to its old place, which may now sit between others in a different order.
- **Merged projects.** Needs you can ask to merge two projects ([merge](../records/merge.md)). A merged one is in no list, can't be changed, and is deleted with the project that was kept, unless that one was deleted in Todoist.
- **Empty name.** Blocked by "Save" being disabled; the server also refuses a blank name.

## Open questions and verification

- **Product question:** should archiving a project ask first, or move its open tasks?
- Kept tests: `clients/app/test/store.test.js` "reorders and archives projects locally and sends the writes, with the new project's server id, once back online". `clients/app/test/task_screens.test.tsx` "open the Tasks list filtered to the inbox or to that project", "shows every open task after the project it was filtered to is deleted", "restores an archived project from the menu", "saves other names once without the project's own name, 20 at most", "leaves the other names alone that another device saved, unless they were changed here", "asks before it drops an added or removed name" and "stays open with the typed values and the reason when the server refuses a new project". Contract cases `projects/create`, `projects/update`, `projects/keyword-is-unique`, `projects/other-names`, `projects/archive-and-restore`, `projects/reorder` and `projects/show-and-destroy`. No kept test covers drops on a tab or the keyword field.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
