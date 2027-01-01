# Task views

## Summary

The Lists screen (its header reads "Lists"; its route is `tasks`) shows the workspace's tasks in one of nine views: "List", "Kanban", "Grid", "Planner", "Skyline", "Stream", "Workload", "Matrix" and "Calendar". All nine show the same tasks. They differ in how they group them and in what dropping a card on a group does. Every view shows root tasks only; subtasks never appear as cards ([subtasks](subtasks.md)).

The view is chosen in the "Display" menu at the end of the row of tabs. The choice is saved as the member's "Task view" preference, so the next tab, the web app and the member's other devices open the same view. Which tasks a view shows is decided by the filter ([task filters](task-filters.md)). The row of tabs under the heading has "All", "Unscheduled" and the projects ([projects](projects.md)), then the [saved views](saved-views.md) of tasks and "+" ("Add a view"). It is one line; what doesn't fit is under "More". An open saved view has its own Filter and Display there, its name is the screen's heading, and its address is `tasks/view/<id>`. Lists is the one place for unscheduled tasks and for each project: unscheduled tasks and a project are filters of this screen's list, not screens of their own ([unscheduled tasks](inbox.md)). The header menu holds "Autoplan" ([autoplan](autoplan.md)), "Routines" (opens the Routines screen) and "New task" ([task editor](task-editor.md)); the narrower the screen, the more of these fold into the menu. Moving a card by drag is described in [drag tasks](drag-tasks.md); this document names where each view accepts a drop.

The same views also run inside a pane as a task list widget, with a "Filters" toggle instead of the header ([panes and widgets](../shell/panes-and-widgets.md)).

## The simple case

The user opens Lists. The List view shows "Overdue", "Today", "This week", "Later" and "No date" groups, each with a count. They pick "Kanban" in the "Display" menu. The cards regroup into "Backlog", "Next", "Doing" and "Done" columns at once, the address becomes `tasks/kanban`, and the choice is sent to the server in the background. They click the "+" in the "Next" column header. The task editor opens ([task editor](task-editor.md)); they type a title and press Enter, and a new card appears in "Next".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Showing: Lists opens (route, preference, else List)
    Showing --> Showing: pick another view (saved at once)
    Showing --> Showing: Back, Forward or Today in Planner or Calendar (moves the date range)
    Showing --> Editor: click a card, or Enter on a focused card
    Showing --> Editor: "+" in a group, empty space in a group, empty day in Calendar
    Showing --> Toggled: click a card's check button
    Showing --> Dragging: drag a card
    Dragging --> Showing: drop on a group that accepts it (commit)
    Dragging --> Showing: drop elsewhere or Escape (discard)
    Editor --> Showing: saved or dismissed
    Toggled --> Showing: done or reopened
```

### Starting

A view starts in one of these ways:

- **Opening Lists** from the sidebar, Alt+3 in the web app, Mod+3 in the desktop app (Ctrl+3 on Linux and Windows, Cmd+3 on macOS), the palette or a link. The view is the one named in the route (`tasks/<view>`), else the "Task view" preference, else "List". An unknown view name in the route opens "List".
- **Picking a view** in the "Display" menu. The screen redraws at once. The route of the tab becomes `tasks/<view>` without adding a history entry, and the preference is written if it differs.
- **Moving the range** in Planner or Calendar with "Back" (‹), "Forward" (›) or "Today". Planner moves a week at a time; Calendar a month at a time. "Today" returns to the current week or month.
- **A card** is clicked, or focused and opened with Enter.
- **A card's check button** is clicked, or the row is focused and Space or X is pressed ([actions and input](../foundations/actions-and-input.md#starting)).
- **An add control**: the "+" button in a group or column header ("Add task" to a screen reader), a click on the empty part of a group or column, or a click on a day in Calendar that is not on a card.

A press on a card that moves is a drag; see [drag tasks](drag-tasks.md).

### Ending at once

Opening a view the screen already shows does nothing. Clicking a card's title or body opens the task editor and changes nothing else. Dismissing the task editor without saving leaves every card as it was.

### Becoming extended

A view is a place to look, so most of it has no extended phase. The phases that exist:

- A card dragged more than a few pixels becomes a drag ([drag tasks](drag-tasks.md)).
- An add control opens the task editor with the group's starting fields filled in; the task is created when the editor saves.
- The check button changes the task at once and sends one write.

### While extended

- The view keeps redrawing as the tasks change: a task completed, moved or added on another device appears in its new group within 30 seconds ([records and sync](../foundations/records-and-sync.md#the-change-feed)).
- The date range of Planner and Calendar is kept only on screen. Switching to another view and back keeps it while the screen stays open; leaving the screen forgets it.
- Typing in the row of filters or choosing a tab changes which cards are shown without leaving the view.

### Finishing

Each view's content is described below. In every view a card shows a check button ("Done", or "Reopen" for a finished task), the title, "!" after the title for medium priority and "!!" for high, and under it the day, the clock time, the length, "<done>/<total>" for a task with subtasks, the project and the tags where there is room. A task made from a daily-note entry also shows a chip "Journal · <day>" (just "Journal" when the note is not a daily note) that opens the entry and not the task, and a task made by an agent token shows a chip with the agent's name. The chip has a dashed outline only when the server says a workflow made the task; a token named "Workflow: …" does not get it, and neither does a task from a server that does not say. A day earlier than today for an unfinished task is marked late. The day text is "Today", "Tomorrow", "Yesterday", or the date as "18 Nov" (with the year when it is not this year). Clock times use the workspace time zone and the "Clock" preference.

A task's day is the day it is scheduled on, in the workspace time zone; if it is not scheduled, its due date; if neither, it has no day. The calendar, the Task list and This week widgets and the counts widget use the same day, so a task planned before its due date sits on the planned day everywhere, with "due <day>" on its card.

**What a task came from.** A task the AI made from a connected service, or an extension from one of its records, has a line under its title: the service's mark or the extension's icon, the person and place, then a word and a date, such as "priyaprints in #studio, sent 14:10", "fernhill/garden-site PR #48, opened Mon", "Dana Whitlock, Final numbers, received Mon" or "Cell biology, set 12 Dec". A service without a mark is named first. In List, in search and in a note's or tag's tasks the task's days are at the row's right end, with an arrow under them, "Open in <service>", when the item has a page outside Aquamarine; in a proposed task it is beside the buttons, and left out in a tile narrower than 260 px; elsewhere the arrow ends the line. A row's length and list follow on the same line where they fit. The arrow opens that page and nothing else: it never opens, finishes, drags or selects the task. For an extension's address the app shows it and asks first. A press on an extension's line opens its record. A task that a person made has no such line, and tasks from before this was kept have none.

The date is a time for today, a weekday for the past week, else a date, with the year when it isn't this year's, in the workspace's time zone and date format. Resting the mouse on it, or holding a finger on it, shows the whole date and time. In a narrow row a repository's owner is left out, and a long name is cut so that the date still shows. The line shows on the task lists, boards, Today, Needs you, the task widgets, search and the task's own sheet; the compact cards of the calendar, grid and small tiles, the command palette and the Android widgets leave it out. It stays when the service is disconnected or the message is deleted. A page that a member can't open says so on the service's own side.

**List.** Groups in this order; an empty group is left out:

| Group | Holds | A new task starts with |
|---|---|---|
| "Overdue" | Day before today | Nothing (no add control) |
| "Today" | Day is today | Due today |
| "This week" | Later this week, up to the last day of the week | Due tomorrow, or today if tomorrow is in the next week |
| "Later" | Any later day | Due the first day of next week |
| "No date" | No day | Nothing extra |

Within a group, cards are ordered by day, then scheduled time, then position. The week ends on Sunday when "Week starts" is Monday and on Saturday when it is Sunday. When no task is open, "No date" still shows, empty, so there is one place to add a task. A "Done" group at the end shows the 20 most recently completed tasks, if the filter lets done tasks through. It has no add control. List accepts no drops.

**Kanban.** Four columns, "Backlog", "Next", "Doing" and "Done", by each task's board column (a task without one is in "Backlog"). Cards are in position order. A task made here starts in that column. Completing a task moves it to "Done"; reopening moves it to "Doing" at the furthest. Each column accepts drops ([drag tasks](drag-tasks.md)). "Done" starts folded: its header shows the count and a toggle, and its cards show once the user opens it. It stays open until the screen closes. A folded "Done" still accepts drops.

**Grid.** One column per active project in project order, then "No project". Only unfinished tasks. A task made here starts in that project (none in "No project"). Each column accepts drops, which change the project.

**Planner.** Seven day columns starting at the first day shown (today at first), each headed with the weekday and date. The header shows the range, for example "12 – 18 Nov", with "Back", "Today" and "Forward". Every task whose day falls in the week is shown, finished or not. A task made here is due that day. Each column accepts drops, which move the task to that day.

**Skyline.** Five columns: "Today" (today and overdue), "This week", "This month", "This year" and "Someday" (later years and no date). Only unfinished tasks. A task made here is due today, tomorrow, the first day of next week, the first day of next month (none in December, so it gets no date), or no date, in that order. No column accepts drops.

**Stream.** Three columns: "Missed" (unfinished, day before today), "Upcoming" (unfinished, day today or later, then unfinished with no day) and "Completed" (the 30 most recently completed). A task made in "Upcoming" is due today. No column accepts drops.

**Workload.** Columns "XS" (15 minutes or less), "S" (up to 30), "M" (up to 60), "L" (up to 120), "XL" (longer) and "Unsized" (no length). Each header shows the total length of the cards in it. Only unfinished tasks. A task made here gets a length of 15, 30, 60, 120 or 240 minutes by column, and none in "Unsized". No column accepts drops.

**Matrix.** Four cells: "Urgent and important", "Important", "Urgent" and "Neither". A task is important at medium priority or higher and urgent when its day is today, overdue or within the next two days; a task with no day is not urgent. Only unfinished tasks. A task made here gets the cell's priority and day. Each cell accepts drops ([drag tasks](drag-tasks.md)).

**Calendar.** A month grid of six weeks, starting on the "Week starts" day, headed with the month and year ("November 2026"). Days outside the month are dimmed and today is marked. Each task with a day appears as a compact card on it, finished or not (as far as the filter allows). Clicking a day away from a card adds a task due that day. Each day accepts drops, which move the task to that day.

On a screen narrower than 560px (more with larger text), a day shows its number, and a dot if it has tasks. Under the month stand the tasks of one day as in List, with their number and "+", which adds a task due that day, or "No tasks". That day is today at first. Pressing a day picks it, and a day outside the month also opens its month. Back and Forward pick the first day of the month they open, or today in today's month, and "Today" picks today.

This is the month of due dates; the calendar screen with events is described in [calendar views](../calendar/calendar-views.md).

A card shows changes the AI proposed for that task under its details: the field diff (for a rename, the old title struck and the new one marked) with Accept and Skip, and "Undo" on an accepted change. Undo shows on hover or focus, and always on a touch screen. Compact cards (the month's day cells in Calendar) do not show them. A new task that the AI proposes is [a row](../ai/proposed-actions.md#row) with "Add" and "Dismiss". In Matrix, Kanban, Grid, Planner, Skyline, Stream and Workload it stands in the box where it would go, and the box's count leaves it out; in List and Calendar it stands above the view. In Planner one with no day, or with a day outside the week shown, stands in a box "Other or no date" before the days, which shows only while there is one and takes no drops; one from before today stands in "Overdue". In a tile, a box less than 240 px tall doesn't show it, and its card in [Needs you](../today/needs-you.md) or the open conversation has the buttons. When every waiting change is on a card, the AI bar folds its group to one line ending "shown in Tasks" ([proposed actions](../ai/proposed-actions.md)).

Clicking a tag chip on a card opens that tag's screen. Clicking a project chip opens the task list filtered to that project. Right-clicking a tag chip opens its colour menu.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl, Cmd, Shift or Alt on a click that opens a screen | Ctrl or Cmd and Shift select the card instead of opening it ([multi-select](multi-select.md)). Alt does nothing more: a card click opens the task editor at once. | No effect. |
| "Task view" preference (per member) | Decides the view when the route names none. | Changing it elsewhere does not change a screen already open. |
| "Week starts" preference | Decides where the week ends in List and Skyline, and the first column of Calendar. | Takes effect on the next draw. |
| "Clock" and workspace time zone | Decide the clock times and the day of a scheduled task. | Take effect on the next draw. |
| Narrow window | Boards become a strip that scrolls sideways. Calendar lists one day's tasks under a small month. | The view follows the new width. |
| Pane widget (compact) | No header; a "Filters" toggle shows the row of filters. The view and filter belong to the widget. | Changing them does not change the preference. |
| Offline | Same; changes are saved locally. | Same. |
| Encrypted workspace | Same; tasks are not encrypted. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | On a focused card, leaves the list (the card loses focus). Otherwise no effect. | In the task editor, closes it with nothing saved. Ends a card drag with nothing moved. |
| Click outside | No effect. | The task editor closes with nothing saved when the click is on the dimmed area. |
| Navigate away | The screen closes; the date range is forgotten. | An open task editor is a dialog over the screen; navigation keyboard shortcuts do not act while it is open. |
| Switch workspace | The screen is rebuilt for the other workspace. | Same. Writes still queued are kept on this device and sent when the same person is back in that workspace ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | A drag ends with nothing moved. Not confirmed for the native drag. |
| Server unreachable | Cards show from this device's copy. | Toggles, moves and adds are saved locally and queued. |
| Signed out | The app returns to sign-in. | Same; the task editor and its text are lost. Queued writes are kept and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The card moves to its new group. | A card being dragged keeps its place in the drag; the drop writes over the other change. |
| Deleted elsewhere | The card disappears. | A drag of that card drops onto nothing. An open task editor on it shows "This task was deleted." |
| Input changes | No effect. | A drag the browser cancels ends with nothing moved. |

After any of these the user is on the same screen, in the same view, with the cards as the last committed change left them.

## Interactions with other systems

**Permissions.** Any member can see and change any task. An API token needs a scope that reads tasks to list them and one that writes tasks to change them.

**Encryption.** No interaction. Tasks are never encrypted, so every view always shows them ([privacy model](../../privacy-model.md)).

**Offline and sync.** Views draw from this device's copy and work offline. Every change a view makes is queued ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Their changes arrive within 30 seconds, or when the window becomes visible, and regroup the cards. A card with a write waiting keeps this device's version.

**History and undo.** The check button offers "Undo" for 8 seconds ("Task done"), except for a repeating task. Moving a card between columns, groups, days or cells, including to the Done column, shows "Moved <title>" with "Undo"; Ctrl+Z or Cmd+Z does the same. A reorder has no undo ([drag tasks](drag-tasks.md)).

**Containers.** Projects group tasks in Grid and are tabs above the views ([projects](projects.md)). Pages, folders and sections do not apply.

**Archived and locked state.** Tasks in an archived project still show in every view; Grid lists them under "No project". There is no archived state for tasks.

**Workspace folder.** On the desktop app the tasks are also written to `Tasks/Unscheduled.md`, `Tasks/Planned.md` and `Tasks/Done.md` in the workspace folder after each sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Extensions that read tasks see the same records. Extension views have their own layout.

**AI and MCP.** Tasks the AI or an MCP client changes appear through the change feed.

**Notifications and webhooks.** A card's check button fires the `task.completed` webhook once the server accepts it; other changes fire `task.updated`.

**Preferences.** "Task view" (the view), "Week starts", "Clock" and the workspace time zone.

## Edge cases

- **Long details** stay inside the row at any width, for a task and for one the AI suggests: the line under the title wraps, a word or tag longer than the line breaks, and a long project name ends in an ellipsis.
- **A title with no spaces** wraps at the card's edge, and the project and tag chips beside it are cut with an ellipsis, so nothing runs over the title. An Arabic or Hebrew title stays on the row's left side; where a row cuts a long one, it loses its end, not its start.
- **Done tasks with the default filter.** The default filter is "Not done", which hides finished tasks, but List, Kanban and Stream still get the 30 most recently finished ones for their done group or column ([task filters](task-filters.md)).
- **Dropping on Kanban's folded "Done"** completes the task; the count goes up and the card is hidden until the column is opened.
- **A scheduled task** takes its day from the scheduled time in the workspace time zone, which may differ from the device's day.
- **Subtasks** are never cards. A task that has subtasks shows "done/total" on its card.
- **A task in an archived or deleted project** shows under "No project" in Grid, because Grid has a column only for active projects.

## Open questions and verification

- **Planner and Calendar anchor** is not saved or shared between tabs. Not confirmed whether it should be.
- **Looks like a bug (low): a reopened task shows in Kanban's "Backlog" until the server answers.** The reopen is applied on this device with the board column still "Done", which the view draws as "Backlog"; the server's answer moves it to "Doing".
- Kept tests in `clients/app/test/task_views.test.tsx`: "takes the day from the scheduled time, else the due date"; "sorts tasks into skyline columns"; "calls a task urgent within two days"; "names nearby days"; "reads and keeps clock times in the workspace timezone"; "renders every view with every root task and no subtasks"; "wires the open and toggle callbacks and marks cards draggable only when moves are allowed"; "adds a task placed where the click was, in every view"; "shows the month around the anchor and navigates"; "links a task to the journal entry it came from, without opening the task"; "names the agent that made a task". `clients/app/test/views_screen.test.tsx`: "shows finished tasks in the board's Done column under the default Open filter, and nowhere in the planner". No kept test covers the "Done" group limit of 20 or the Workload add lengths.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
