# Task filters

## Summary

A filter decides which tasks a task view shows. It has eight parts: a text search, a status, a tag, a project, a lowest priority, a day and who made the task, and, once a day is chosen, whether it means the task's day or the due date. The filters are one row above the views: a search field, a chip for each part that is set, "+ Filter", and "Clear" once one is set. The same row is in [saved views](saved-views.md), [Collections](../extensions/collections.md), [Search](../search/search.md) and the [runs of workflows](../workflows.md). On a phone and in a pane under 420 px the row of Lists is closed until the user opens it with the filter button. The tabs "All", "Unscheduled" and each project's ([projects](projects.md)) edit the same filter. A [saved view](saved-views.md) has a filter of its own, and the global filter is back when the user leaves it.

There are two kinds of filter. The main Tasks tab uses the workspace's global filter, which is saved as a preference (it has no control in Settings) and follows the user to other devices. Any other task list (a pane widget, or a tab opened from a link such as Today's counts) keeps its own filter on that tab or widget and does not touch the global one. Text typed in the row of Lists is not saved, so it is empty after a reload. In the main Tasks tab it stays while the user moves between screens. In another tab or a pane it stays while that list is open, also when another window opens, closes or moves other tabs and panes. The default filter shows every task that is not done.

## The simple case

The user opens Tasks and presses "+ Filter". A menu lists the parts that aren't set: status, tag, project, priority, "Made by agents" and day. They choose "Priority", and its choices take the place of the list, with "Priority" and an arrow on top that goes back. They choose "High". The list at once shows only high priority tasks, and the row has the chip "High". Half a second later the filter is saved to the workspace. Next time Tasks opens, on this or another device, it still shows only high priority tasks. They press "Clear" and every open task shows again.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed: row closed (phone or narrow pane; filter may still apply)
    Closed --> Open: filter button
    Open --> Closed: filter button (clears the text)
    Open --> Changed: any field changes
    Changed --> Changed: another change (applies at once)
    Changed --> Saved: 400 ms after the last change (global filter only)
    Changed --> Open: Clear
    Saved --> Open: preference written
```

### Starting

- **The row** always shows in Lists where the pane is 420 px wide or more and the window isn't a phone's. There is no filter button then, and "Filter" under "More" moves the focus to the search field.
- **The filter button** at the end of Lists' row of tabs, on a phone and in a narrower pane, opens and closes the row. With no part set, opening it also opens the menu of "+ Filter". In a pane widget the toggle reads "Filters", or "Filters 2" when two parts differ from the default; the day and what it means count as one part. A Task list widget whose filter has text also shows that text above its tasks, as a pressed chip; pressing it opens and closes the row and keeps the text. When the screen opens, a row with a button is open if text applies and closed otherwise, even when another part is set; the button shows as on while a filter applies. Closing the row clears the text and keeps the other parts.
- **The / key** in Lists opens the row if it is closed and selects the text in "Search".
- **The tabs** above the views: "All", "Unscheduled" and each project's tab set the status and project parts at once ([projects](projects.md)).
- **A link** that opens the task list with a filter: a tag or project chip, the Unscheduled count (Today, Counts widget), the palette's "Unscheduled" and project rows, a project in search results, "New project", and Today's "Left today" and "Overdue" counts. These open a task list tab with that filter ([unscheduled tasks](inbox.md), [navigation](../foundations/navigation.md)).

### The row

- **A chip** has two buttons: its words open the choices of its part, and its × removes it. A name too long for the row ends in "…", with the whole of it in the tooltip.
- **"+ Filter"** opens one menu with the parts that aren't set. A part opens its choices as a second page. "Made by agents" has no page. On a phone the menu is a sheet.
- **Keys** in the menu: the up and down arrows, Home and End move; a letter goes to the next row that starts with it; the right arrow opens a part and the left arrow goes back; Escape closes it. The focus returns to what opened the menu. When its chip is gone it goes to the chip now in its place, else to "+ Filter".
- **"Clear"** shows while a chip does. It resets every part except the text, which the cross in the search field clears, and the focus goes to "+ Filter".

### Ending at once

Opening the row and closing it again without text in it does nothing. Choosing the value a part already has changes nothing and sends nothing.

### Becoming extended

The first change to any part makes a changed filter. It applies to the views at once, with no wait: each keystroke in "Search" re-filters the cards.

The parts and their choices:

| Part | Control | Choices | Matches |
|---|---|---|---|
| Text | "Search" field ("Search tasks") | Any text | Title, notes, location, category or a tag name contains the text, ignoring case and spaces at the ends |
| Status | "Status"; "Not done" has no chip | "Not done", "All", "Unscheduled", "Planned", "Done" | A snoozed open task shows only under "All" until its snooze ends, and the counts on the "Unscheduled" and project tabs leave it out ([snooze](task-editor.md#snooze)). "Not done" is every task that is not done or won't do; "Unscheduled" (status `inbox`) is not done and not scheduled; "Planned" is scheduled and not done; "Done" also shows won't-do tasks, each with a muted cross in place of the check |
| Tag | "Tag" | "Any tag" and every tag on any task, shown as `#name` | The task has exactly that tag |
| Project | "Project" | "Any project" and each active project | The task is in that project |
| Priority | "Priority" | "Any priority", "Low and up", "Medium and up", "High" | The task's priority is at least the choice |
| Day | "Day" | "Any day", "Overdue", "Today", "Tomorrow", "This week", "Next week", "This month", "Next month", and under them the "From" and "To" date fields | The task's day (the day it is scheduled on, else its due date) is in the chosen days ([days that move](#days-that-move)). Dates match from the first to the last day, both included; either can be empty. A task with no day is left out once days are chosen |
| Which day | In the menu of "Day", once a day is chosen | "Planned or due", "Due date" | "Due date" compares the due date with the chosen days in place of the task's day, so a task scheduled this week and due later is not in "This week". A task with no due date is left out |
| Made by | "Made by" | "Made by anyone", "Made by agents" | "Made by agents" keeps only tasks an agent token made |

All the parts must match.

### Days that move

The filter keeps the choice ("This week"), not its dates. The days are worked out each time tasks are matched, in the workspace's time zone, so the filter is right again next Monday. A week starts on the member's "Week starts" day (Monday or Sunday); a month runs from its first to its last day.

"Overdue" is a day before today on a task that is not closed. A done or won't-do task is never overdue, so "Overdue" with the status "Done" shows nothing, and with "All" it shows only open tasks.

An open Lists screen looks at the clock every minute, so its rows change soon after midnight and when a snoozed task wakes. A saved view and the Simple format of a Task list widget follow at the next sync.

A date typed in "From" or "To" takes the place of a day that moves. With both fields empty there is no day. The menu stays open while a date is typed.

### While extended

- Every change applies to the views at once. Nothing else on the screen moves except the cards.
- For the global filter, text is kept in this window and never saved. Each change of another part restarts a 400 ms timer. Changes in that time are one write of all the other parts. Until it is sent, the screen shows the user's version even if another device changes the preference.
- Changing the view, opening a card or dragging a card does not change the filter.
- The tabs can change the filter while the row is open; the row shows the new values.

### Finishing

For the global filter, 400 ms after the last change the filter, without its text, is written as the task filter preference, which has no control in Settings. It is queued like any preference, and a burst of changes becomes one write ([records and sync](../foundations/records-and-sync.md)). When the write is accepted nothing visible changes. When it is refused, an error note shows and the screen keeps the unsaved filter until the screen closes.

For a local filter, nothing is written to the preference. The tab or widget keeps the filter, and the layout saves it with the tab or widget 400 ms later ([navigation](../foundations/navigation.md)). For Lists, in a tab or a pane, the text is left out of what is saved. A Task list widget keeps its text, as a [saved view](saved-views.md) does. Opening a task list with a filter, when an open tab has the same route and a filter with the same keys, retargets that tab to the new filter and switches to it ([tabs](../shell/tabs.md)).

A stored filter with an unknown status, a missing part or a non-text value is repaired when it is read: an unknown status becomes "Not done", an unknown day "Any day" and an unknown "Which day" "Planned or due", dates kept beside a day that moves are ignored, and a missing part becomes empty. The repair is not written back: a value or a part that a newer app saved stays in the stored filter when another part changes, and works again in that app. An unknown day goes once the days are changed. Text that an older version saved for Lists is ignored. The server keeps only the ten known keys (`status`, `tag`, `project_id`, `when`, `from`, `to`, `by`, `priority`, `text`, `made_by`), each cut to 200 characters.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Main Tasks tab | Uses and saves the global filter. | No effect. |
| Another tab or a pane widget | Starts from the filter it was opened with; its changes stay on the tab or widget. | No effect. |
| A project's tab clicked | Sets the project and keeps the other parts, the status included; an "Unscheduled" status becomes "Not done". | A later change in the row replaces it. |
| "Unscheduled" tab clicked | Sets status to "Unscheduled", clears the project, keeps the other parts. | Same. |
| "All" tab clicked, also while it is chosen | Resets status to "Not done" and clears the project. | Same. |
| Narrow window | Same; the search field has a line of its own over the chips, which wrap. | No effect. |
| Offline | Same; the preference write waits ([records and sync](../foundations/records-and-sync.md)). | Same. |
| Encrypted workspace | Same; tasks and preferences are not encrypted. | No effect. |
| Member (not owner) | Same as owner. The saved global filter is a per-member preference, so members do not share one. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A focused search field keeps the key; no effect on the filter. | Same. Escape does not undo a change. |
| Click outside | No effect. | The change already applies and is kept. |
| Navigate away | The row closes with the screen. In the main Tasks tab its text is kept and the row opens with it when the user comes back. A tab with its own filter loses the filter and the text. | A global change made less than 400 ms earlier is saved at once. |
| Switch workspace | The other workspace's filter loads, with no text. | A change still in its 400 ms is dropped, never sent to either workspace. |
| Window hidden or closed | The text goes when the window is closed or reloaded. | A global change within the last 400 ms is lost. A saved change waits in the outbox and is kept ([records and sync](../foundations/records-and-sync.md)). |
| Server unreachable | No effect. | The write is queued; the screen already shows the new filter. |
| Signed out | The app returns to sign-in. | The change is lost. |
| Key unavailable | Cannot happen. | Cannot happen. Tasks and preferences are not encrypted. |
| Changed elsewhere | A new saved filter from another device or window replaces the shown one, except its text. | The user's unsaved filter stays on screen until it is saved, then replaces the other device's. |
| Deleted elsewhere | If the chosen project is deleted, cards of that project are gone and the project part still applies, showing nothing, with the marked chip "Project: deleted". | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can change the filter. Whether members share one saved filter is not confirmed.

**Encryption.** No interaction. The filter is never encrypted.

**Offline and sync.** Filtering works offline on this device's tasks. The preference write is queued and folded into any preference write still waiting.

**Other devices and members.** The global filter reaches the user's other devices after the write is accepted, within 30 seconds. A device that is showing unsaved changes keeps them.

**History and undo.** No undo. "Clear" resets the filter; there is no way to restore the previous one.

**Containers.** Project and tag are parts of the filter. Folders and sections do not apply.

**Archived and locked state.** The menu lists active projects only. A filter that names an archived project still applies, and its chip has the name.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction. Extensions have their own filters.

**AI and MCP.** The AI and MCP clients do not see or use the saved filter.

**Notifications and webhooks.** No interaction.

**Preferences.** The task filter preference (`task_filter`) holds the global filter. "Task view" is separate ([task views](task-views.md)).

## Edge cases

- **The row is closed while a filter applies**, on a phone or in a narrow pane. The user sees fewer tasks than expected; only the highlighted filter button says why. Text never applies in Lists with the row closed. A Task list widget with text starts with its row closed and the text in a chip.
- **Tag list.** "Tag" lists the tags that are on at least one task, and the chosen one.
- **A saved status of "Planned" or "Unscheduled"** hides every other task from the Tasks tab on every device until it is cleared.
- **Filters do not look at subtasks.** Views show root tasks only ([subtasks](subtasks.md)); text in a subtask does not match its parent.
- **"Search" is not the workspace search.** It only filters tasks already on this device and does not search pages ([search](../search/search.md)).
- **Text of a Task list widget** goes with "Open list" to the tab it opens, and is empty there after a reload.

## Open questions and verification

> Technical note: the row and its menu are `clients/app/src/ui/filter-row.tsx`. This filter and that of a [saved view](saved-views.md) read their parts from `clients/app/src/views/generic/filter_parts.ts`, which also gives each choice its words as a chip ("Project: Craft fair", "Due this week"), and `filter_chips.tsx` makes the row's fields of them.

- Kept tests in `clients/app/test/filter_parts.test.ts`: "read back as the choice they stand for"; "read back dates and typed text"; "read as nothing when two choices have them, or none does".

- **Whether members share one global filter** or each has their own is not confirmed.
- Kept tests in `clients/app/test/task_filters.test.tsx`: "reads the days that move in the workspace's zone"; "picks days that move, and dates in their place"; "keeps the fields while a date is retyped"; "marks a deleted project, which goes on filtering until its chip is removed"; "normalizes unknown values"; "keeps what a newer app saved through a change of another part"; "drops the dates that a day that moves replaced"; "reports every change with the whole filter and clears". In `clients/app/test/views_screen.test.tsx`: "saves the global filter as a preference and applies it to the main tab"; "saves the parts of the global filter that a newer app wrote with a change to another"; "keeps typed text between screens, with the bar open, and drops it on a reload, which keeps the other parts"; "moves the days of an open screen on at the workspace's midnight, by its week start"; "does not bring back text that an older version saved"; "does not carry typed text into the workspace switched to"; "clears the text and keeps the other parts when the bar of a … filter closes"; "opens the bar of a list opened with text"; "keeps a local filter to its own screen"; "saves a global filter change made just before the screen closes"; "does not carry a filter change into the workspace switched to"; "keeps the … status when a project chip is picked, except the inbox's"; "shows the search field on / and puts the letters typed next in it". In `clients/app/test/layout.test.js`: "opens … with its saved tag, and text only in the widget". In `clients/app/test/widgets.test.tsx`: "filters Simple by days that move, less the snoozed tasks". In `clients/app/test/workspace.test.js`: "keeps text typed in a local tab through a sync, and saves the layout without it". No kept test covers the location and category matches or the 200 character limit.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
