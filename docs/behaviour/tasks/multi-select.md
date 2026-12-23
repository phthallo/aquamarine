# Multi-select and bulk edit

## Summary

The user can select several rows in a task view on Lists, in the note tree, or in search results, and act on all of them at once. While anything is selected, the selected rows are tinted (on e-ink, underlined), and in the note tree they also carry a small dot at their left edge, as the open note has the same tint, and a bar at the foot of the list shows "N selected", the actions, and "Done". Tasks can be completed, moved to a project, tagged, given a date, or deleted. Notes and folders can be moved or archived. Each bulk action is one step: one status note, and one "Undo" that puts every row back. It works offline: every write goes through the outbox ([records and sync](../foundations/records-and-sync.md)).

## The simple case

On Lists, the user holds Ctrl (Cmd on macOS) and clicks two task titles. Both rows are tinted and the bar shows "2 selected". The user presses "Set date", then "Tomorrow". Both tasks move to tomorrow, the selection ends, and a note shows "Moved 2 tasks to tomorrow" with "Undo".

On a phone, the user holds a row until the record menu opens, and picks "Select". The row is selected and the bar appears above the bottom navigation. Each tap on another row adds or removes it. "Done" ends the selection.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Selecting: Ctrl/Cmd click, Shift click, Ctrl+Space, Ctrl+A, or "Select" in the record menu
    Selecting --> Selecting: click or tap a row (toggle), Shift click (add range)
    Selecting --> Idle: Escape, "Done", or the last row taken away (discard)
    Selecting --> Idle: a bulk action (commit)
```

### Starting

- **Ctrl or Cmd with a click** on a row adds it; on a selected row, takes it away.
- **Shift with a click** adds every row from the last one picked to this one, in the order the list shows them. With nothing picked yet, it picks this row.
- **Ctrl+Space** on a focused row picks it. **Ctrl+A** with a row focused picks every row the list shows.
- **"Select" in the record menu** (right-click, or a hold on touch) picks that row. The item is not listed on a row that is already selected, or on a section head in the note tree.

A modified click never opens the row, and a modified mouse press does not start a drag or select text.

### Ending at once

Picking one row and pressing Escape ends with nothing changed.

### Becoming extended

The selection is extended from the first row picked. The bar loads then, and the list is marked as selecting.

### While extended

- A plain click or tap on a row adds or takes it away, instead of opening it. The row's own controls still do their own job: the tick completes the task, the star stars the note, and "⋯" opens its menu.
- A right-click or hold on a selected row opens a menu with the bulk actions and the title "N selected", instead of that row's own actions. On a row that is not selected, the row's own menu opens.
- Ctrl+J asks the AI about the selected rows, at most 20, when nothing is marked with Shift+click outside the list. Inside these lists Shift+click selects; it no longer marks a row for the AI.
- A selected row that leaves the list (deleted, filtered out, or inside a folder that closed) leaves the selection.

### Finishing

A bulk action ends the selection before it runs. Which actions the bar shows depends on what is selected:

| Selected | Actions |
|---|---|
| Tasks | "Complete" (when one is open), "Move to" (each project and "No project"), "Tag" (each existing tag), "Set date" ("Today", "Tomorrow", "Next week", "No date"), "Delete" |
| Notes and folders | "Move to" (each folder or section outside the selection; not offered when a section is selected), then "Archive" for notes and canvases, or "Delete" otherwise |
| Tasks and notes together | Nothing. Only "Done" shows. |

The notes are "Completed N tasks", "Moved N tasks to tomorrow", "Took the date off N tasks", "Moved N tasks to House", "Took N tasks out of their project", "Tagged N tasks #home", "Deleted N tasks", "Moved N notes to Plans" and "Archived N notes". Each has "Undo" for 8 seconds.

Archiving notes of which one or more is published asks once: "Archive N items and unpublish …?", with "Archive and unpublish". Cancel ends with nothing archived and the selection gone.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl or Cmd | Picks one row. | Adds or takes away one row. |
| Shift | Picks one row. | Adds the range from the last row picked. |
| Touch | Only "Select" in the record menu starts it; a hold still opens the menu. | A tap adds or takes away a row. |
| Tile size | The bar's buttons show only icons in a small tile. | Same. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not applicable. | Ends the selection, unless a menu, dialog or text field has the keyboard. |
| Click outside | Not applicable. | No effect. |
| Navigate away | Not applicable. | The selection is gone; it is not kept for the screen. |
| Switch workspace | Not applicable. | The selection is gone. |
| Window hidden or closed | Not applicable. | The selection is gone. A bulk action already run is in the outbox. |
| Server unreachable | Not applicable. | No effect; bulk actions are queued in the outbox. |
| Signed out | Not applicable. | The selection is gone. |
| Key unavailable | Not applicable. | An encrypted note can be selected and moved; its body is not read. |
| Changed elsewhere | Not applicable. | A selected row that stays in the list stays selected. |
| Deleted elsewhere | Not applicable. | The row leaves the selection. |
| Input changes | Not applicable. | Touch and mouse share the selection. |

The user is left on the same list, with nothing or everything acted on.

## Interactions with other systems

**Permissions.** Any member can select. Each write needs the same rights as the single action.

**Encryption.** Encrypted notes are moved and archived like others; nothing is decrypted.

**Offline and sync.** Each row is one write in the outbox ([records and sync](../foundations/records-and-sync.md)). A refused write reverts only that row.

**Other devices and members.** They see each row change as its write arrives.

**History and undo.** One "Undo" for the whole action. Undo of "Move to", "Tag" or "Set date" leaves a task whose same field was edited since as it is, puts the others back and says "Undone, except 1 task edited since."; redo then covers and counts only the others. When every task was edited since, nothing changes and the note says why ([drag tasks](drag-tasks.md)). Undo of "Complete" and "Won't do" leaves out a task that was closed another way or reopened since, with the same note, and reopens only tasks that do not repeat: a repeating task has already made its next occurrence. Undo of "Delete" keeps every task; the deletes are held until the note goes ([complete, pause and reopen](complete-pause-and-reopen.md)).

**Containers.** "Move to" lists projects for tasks and folders or sections for notes.

**Archived and locked state.** Archived notes are not in the tree, so they cannot be selected there.

**Workspace folder.** The changes reach the folder after the next sync.

**Publishing.** Archiving a published note unpublishes it, after the question above.

**Extensions.** No interaction.

**AI and MCP.** Ctrl+J uses the selected rows as what the AI is asked about.

**Notifications and webhooks.** Each row fires its own `task.updated` or page event.

**Preferences.** "Week starts on" decides "Next week".

## Edge cases

- **A Shift click after the anchor row has left the list** picks only the clicked row.
- **Tasks in a search result** can be selected; events, projects and extension records cannot.
- **A selection inside a closed folder** in the note tree ends for those rows, so a later bulk action does not touch them.

## Design choices

- **Where the actions live.** Options compared: a bar fixed at the foot of the list (Linear, Todoist, Gmail on phones), a header that turns into the actions (Gmail on the web, Apple Notes), and actions only in the right-click menu (file managers). The foot bar was picked: the list header keeps its own controls, and the count and actions are always in reach of a thumb on a phone. The right-click menu on a selected row also lists the actions, for mouse users.
- **How touch starts it.** Options compared: a hold selects the row (Android Files, Google Photos), a "Select" button in the header (iOS Mail, Things), and a "Select" item in the record menu. The hold already opens the record menu everywhere in the app, so the item was picked; a hold keeps doing what it does on every other screen.
- **Mixed selections.** Tasks and notes share no action that makes sense for both, so a mixed selection shows only "Done" rather than a partial list.
- **Undo of "Complete".** A repeating task makes its next occurrence when completed. Reopening it on Undo would leave two open copies, so only tasks that do not repeat are reopened.
- **Replan as a change set.** It uses the same proposal list as the AI's changes, so the user ticks what to keep in a list they already know, and the whole set undoes at once.

## Open questions and verification

- Not confirmed: how Ctrl+A interacts with the browser's own select-all when focus is on the list but not on a row.
- Kept tests: `multi_select.test.tsx` ("selecting rows in a task view", "the record menu on a list row", "bulk actions"). `task_drop.test.ts` "leaves out a task marked won't do since when tasks done in a selection are undone and redone".

Drafted against branch `wp/2.2-multi-select`; not yet verified.
