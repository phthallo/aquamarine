# Panes and widgets

## Summary

Around the main view the window can hold panes. A pane holds one or more widgets as a row of small tabs; the user sees one widget of a pane at a time. Panes sit beside or below the main view and each other, split by draggable dividers. The user adds a widget from the tray (the "Widgets" button in the [header row](sidebar.md#the-header-row), beside the bell), by dragging a page, task, routine, project, route or tab onto the window, and moves, stacks, resizes and removes them with the pointer or the keyboard.

The arrangement is the `layout` preference, saved 400 ms after the last change ([tabs](tabs.md), [navigation](../foundations/navigation.md#finishing)). In a narrow window only one pane is shown at a time ([narrow window](narrow-window.md)).

Widgets on the Today dashboard are a different arrangement and are described in [today dashboard](../today/today-dashboard.md).

## The simple case

The user opens the tray and clicks "Links". A pane with the links widget appears on the right of the window and takes about 30% of the width. They drag its header to the left edge of the main view. The other panes move aside and a tinted gap shows where it will go; they release; the pane now sits on the left. They click the pane's "x" (labelled "Close pane"): the pane goes and the main view takes the space back.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> TrayOpen: "Widgets" button
    TrayOpen --> Idle: click outside the tray, click a tile (adds beside the main view)
    Idle --> Dragging: press and move past the drag threshold
    Dragging --> Idle: Escape, pointer cancel, drop on nothing (nothing moved)
    Dragging --> Split: drop on a pane's or the main view's edge
    Dragging --> Stacked: drop on a pane's tab row or middle
    Idle --> Resizing: press on a divider, or arrows on a focused divider
    Resizing --> Idle: release (saved)
    Idle --> Removed: x on a widget, Delete on a focused widget tab
```

### Starting

- **Tray.** The "Widgets" button toggles a grid of tiles (opened with a key, its first tile has the focus; Left and Right go to the tile beside, Up and Down to the one in the line above or below), four to a row with each name under its icon on one or two lines: Table of contents, Links, Tags, Calendar, This week, Task list, Note, Task, Routine, Counts, Recent notes, Projects, Activity, Needs you, Working now, AI chat, and the widgets of installed extensions. The "Links" widget follows the open note. In Graph mode it draws the note's local graph, laid out by forces as in Obsidian, with "Fit graph" and a "Graph options" menu (steps out, daily notes, tags, notes not created yet, arrows). In List mode it shows "In this note" and "Links here" as the note's Links section does. The mode and options are saved in the widget's settings, and a tile too small to draw in shows the lists. With no note open it says "No note open", and a note with no links says "No links yet. Type [[ in the note to link one." The note's "Open graph" link, its "Graph" menu row and the palette row "Show graph for this note" open this widget, or bring it forward; on a phone they open the graph as a bottom sheet ([links and backlinks](../notes/links-and-backlinks.md#the-link-graph)). Clicking a tile adds that widget as a new pane beside the main view, in room taken from the main view. A tile can also be dragged to any place.
- **This week.** Lists today and the six days after it, each with its events and open tasks: all-day events first, then events and tasks by start time, then tasks with no time. In a small tile each day's name sits above its items, and a day with more than two all-day events shows two and then "+N more", which opens the calendar on that day. A line divides one day from the next. A day with few items takes up to 64 px of a tall tile, so the week spreads down the tile instead of stopping at the top; a busy day grows to fit, and past the tile's height the widget scrolls. A tile at least 640 px wide has a column for each day, and a day with more than its column holds scrolls alone. When no day has any, the line "Nothing planned this week" shows in today's row.
- **Calendar.** The days of the month are one Tab stop: the one last focused, else today, else the first. The arrow keys move between the days drawn. The month fits a tile down to about 150 px wide: the seven columns narrow and the day circles shrink with them, and when "Dec 2026" and the month arrows do not fit on one line the arrows move under the month. With columns under 24 px, or day circles under 20 px in a short tile, the digits take the smallest text size. With columns under 18 px (a month under about 126 px wide, such as a narrow pane beside Today on an 820 px tablet) the month becomes one week as a column of days, each with its weekday letter: the week holding today, or the month's first week on another month. "Today" is left out there while the current month shows. All the weeks fit the tile's height as well. In a short tile the week rows shrink to 16 px; the dots under busy days go first and the weekday letters last. When five or six rows of 16 px do not fit, the week holding today shows as one row. In a tall tile each week takes up to 40 px (44 px on a touch screen) and the month's coming events and tasks are listed under it, or up to 56 px when there are few or none to list. In a short tile at least 420 px wide the list sits beside the month. The list names each day once, on its first row, and a title takes at most two lines. A row of the list is at least 32 px high, or 44 px on a touch screen. A screen reader hears each day's date with the items named in it, or with how many there are. Only the list scrolls. A tile at least 640 px wide names the items in each day, as many as its rows have room for and then "+N"; when it is too short for one it shows the dots and the list instead. The list and the names in a day follow the same order as This week.
- **Counts.** The five counts share the tile's height, down to about 24 px each.
- **Task list.** The number of tasks shows above them: "Tasks 15", or a number beside each day's heading in a large tile and beside each group in the other views.
- **Whole rows on e-ink.** A widget that scrolls hides the row its bottom edge cuts through, and a long text ends on a whole line. An extension's widget does the same, also in a part of it that scrolls by itself, and says "+N more" under the last row while rows are left out. In a tile too low for a row, the row shows as far as it fits.
- **Projects.** Each project with its number of open tasks, and under it as many of those tasks as the tile has room for, soonest first. A project with few tasks leaves its room to the others.
- **Routine.** Lists the steps with the time each would start if the routine began now and how long each takes, then when it would be done and a "Start" button directly under the steps. A pane narrower than about 260 px shows only the step names.
- **Today in a narrow pane.** In a pane 340 px wide or less, Today keeps its heading, menu and day arrows but drops the date and the question chip. It shows one line with the progress bar and "1 of 3" (without "done"), then the Now task with its title cut to two lines, its end time, its due day and only "Start focus". After that come the next two rows, one line each with the time and the title cut with "…". With no Now task, the first free time that something fits shows too, or "Without a time" when there is none, and opens there. Other free time, AI proposals, the "Earlier" line and the day's tray are not shown; on a phone the capture button stays, as the tray is gone. With nothing planned it shows "Nothing planned today" and "Add a task".
- **Lists in a narrow pane.** In a pane 340 px wide or less, Lists shows the List view whatever view is chosen, and the header has only the More menu and "New task"; at 260 px or less the "Lists" title goes too. A phone's main view, 360 px wide or more, keeps the full layout. The row of tabs stays one line in both looks: the chosen tab, "More" with the other projects and [saved views](../tasks/saved-views.md), "+", and Filter as an icon. Controls that don't fit beside the chosen tab go under "More" ([saved views](../tasks/saved-views.md#limits)). Filter opens the row of filters, where the search field takes a line of its own. Each task shows its checkbox, its title cut with "…" and its day, which moves under the title when the title would get less than 60% of the row. Tags, project chips, durations and changes waiting for review are not shown. With no tasks it shows only "No tasks yet".
- **Saved views in a pane.** Lists, a collection and a tag's page keep their row of tabs in a pane, and a view chosen there opens in the pane. A tag renamed there keeps its pane, under the new name. Lists and a collection remember it with the pane (`view_id`). The tab of a saved view dragged into a pane becomes the Saved view widget.
- **Touch in a narrow pane.** With a touch screen, Today's rows and Now title are at least 44 px tall, and the Lists header buttons are at least 44 px wide; at 260 px or less there is no divider between them.
- **Activity.** The newest receipts, as many as fit the tile (6 before the tile is measured), each as a row of [Activity](activity.md) with its "Undo" where that can work. It reads the newest 20 when it is added or the workspace changes, and does not refresh by itself. An empty list says "No changes yet", a failed request "Activity didn't load" with "Try again". The pane header's "Open Activity" opens the screen.
- **Needs you.** The count as a button, "<n> need(s) you" ("99+" past 99), and under it as many of the waiting things as fit the tile, as one line each: a change set's source and summary, or a question's text. Each opens Today on the "Needs you" tab ([needs you](../today/needs-you.md)). With nothing waiting it says "Nothing needs you", or "Overdue, 2 tasks" while some are. The pane header's "Open Needs you" does the same.
- **AI chat.** One whole conversation with the AI, over a write box. "Open in AI" on an answer, or "Open in AI chat" in [AI history](../ai/ai-history.md#open-in-ai-chat), opens that conversation here, and adds the widget beside the main view when it isn't open. While a run works, "Stop" is in the write box. Its ⋯ menu has "New conversation", which puts the cursor in the write box, and "History". The layout keeps which conversation it shows. The widget tray offers it only with AI on; with AI off an open one says "AI is off", with "Settings" ([asking the AI](../ai/ai-bar.md)).
- **One frame.** Every widget has the same padding, text size, section headings and empty line. A widget with nothing to show says so in one grey line, followed by the one action that fills it when there is one ("No projects yet" with "New project"; "No steps yet" with "Add a step"). A widget whose content didn't load says so in that line, with "Try again". The line and the focus stay until the content is there, and a second press while it is being asked for does nothing. That line is centred in the room left under anything else the widget shows, so a tall tile is not a line at the top and empty space below. In a widget with headed sections (Links in a narrow tile: "Linked from 0", then "None") the line stays under its heading. Only a list of rows scrolls; a board, a grid or a month fits its tile at every size. A list keeps its rows at the top. A widget with a fixed set of rows (This week, Counts) lets the rows grow with a tall tile. In the Task list, Matrix, Kanban, Stream, Skyline, Workload, Planner and Grid share the tile between their boxes, and so does a saved view's Board: as rows and columns that leave no gap, by the tile's width and height, with every heading and add button in view and the cards scrolling inside each box. Skyline, Workload and Grid show List below 420 px wide, and Planner below 640 px. A month of cards (Calendar in the Task list or a saved view) needs about 560 × 330 px and shows a list of days in a smaller tile. A saved view's Table shows only the title column below 260 px wide. A short tile shows each card as one line, and a very small one shows the headings and their counts only. The frame is `clients/app/src/ui/widget.tsx`; a new widget is built from it, and `clients/app/script/widget-sweep.mjs` measures every widget's empty space and clipping across tile sizes and themes. Its `fill --worst` adds records at the limits (titles with no spaces, Arabic, Hebrew, CJK and emoji, 40 tasks and 15 overlapping events today), and `screens` checks Today, Lists, Calendar, Search and notes at 1440x900 and 390x844 for text out of its box, cut-off controls and Arabic or Hebrew cut at its start.
- **Open the full screen.** A widget that summarises a screen has an arrow button in its pane header: "Open note", "Open task", "Open routine", "Open calendar" (Calendar and This week), "Open list" (Task list, with its filter) and "Open notes" (Recent notes). On a narrow screen there is no header, and these are entries in the [menu of panes](narrow-window.md#while-extended).
- **Drag from elsewhere.** A page, task, routine, project, route (such as a sidebar entry or its filter) or a tab can be dragged onto the window. A page becomes a note widget, a task a task widget, a routine a routine widget, a project a task list filtered to it, and a route a task list or a whole-screen widget. Dragging a tab turns it into a widget and closes the tab.
- **The pane's title bar.** With a mouse, a pane with one widget shows no title bar, and the widget has the pane's full height. While the pointer is on the pane, a small down chevron shows in the middle of its top edge. Resting on the chevron for 120 ms opens the title bar over the widget: the title, the widget's own buttons, "Full screen" and "Close pane". The widget under it does not move. The rest of the top edge opens nothing, so the pointer can reach the buttons in the widget's top row from above. The bar closes 150 ms after the pointer leaves it, or on Escape. It stays open while its keyboard focus is visible, while a menu opened from it is open, and while its title is being dragged. While a pane is dragged, only its own bar and the bar it would be dropped on show. The bars of all panes show while a tab, a tray tile, a note or another item from the sidebar is dragged. Dragging a task opens a pane's bar only on the chevron. The bar always shows, and takes its own row, in a pane with several widgets, in a pane shown full screen, on touch screens and with the e-ink look. A narrow screen does not show it. The bar is 28 px tall with a mouse, 44 px on touch screens and 56 px with the e-ink look.
- **Drag a widget** by the pane's title bar, anywhere up to its buttons, or by the widget's own title where a pane has several. The drag can start on the chevron before the bar has opened (title "Drag to move. Shift+arrows dock it to an edge of the screen. Delete closes it.").
- **Resize** by pressing on a divider (labelled "Resize panes") or by focusing it and using the arrow keys. On a touch screen the place to press reaches 18 px into the pane on each side.
- **Close a pane** with the "x" at the right of its title bar (labelled "Close pane"). Where the bar always shows and there is a mouse, its buttons appear while the pointer is over the pane or the pane has the keyboard focus. Close tab in the palette, or Ctrl+W, closes the shown widget of the pane last clicked or focused, and the pane with its last widget.
- **Close one widget** of a pane holding several with the "x" on its tab (labelled "Close <widget name>"), or Delete on a focused widget tab.

### Ending at once

- A click on a tile adds its widget at once.
- A press on a widget tab that does not move 5 px is a click and selects that widget in its pane.
- A tray tile for a note, task or routine widget first asks which record: a picker opens. Closing the picker without choosing adds nothing.

### Becoming extended

A press that moves past the drag threshold ([actions and input](../foundations/actions-and-input.md)) starts a drag. While a pane, or one tab of a pane, is dragged, the other panes move to the places that a drop would give them, and the room it would take is a tinted gap. With anything else dragged in (a page, a task, a tray tile, a tab of the main view), the half of the pane it would take is tinted, and a pane's tab row shows a line where it would go.

### While extended

- Over a pane or the main view, a drop splits it on the edge nearest the pointer, by proportion of its size.
- A dragged pane that comes within 16 px of the window's panes' outer edge, or up to 24 px past it, takes that whole edge.
- Over a pane's **title bar**, a drop adds the widget as a tab of that pane, at the pointer's place in the row. Over the main view's tab strip, a widget with a screen becomes a tab there.
- The places are those of the panes as they were at the press, so a pane that moves aside does not change what the pointer is on. The panes move again only once the pointer has gone 16 px.
- A drag of a pane that would change nothing, or leave the panes less room than their least sizes, shows no gap, and a drop there puts it back. The dragged pane is then dimmed in its place.
- The panes slide for 150 ms. With reduced motion, motion off or the e-ink look they move at once.
- While a pane is dragged with a pointer, no key but Escape does anything.
- A divider drag moves the line live. Dividers in one line (within 2 px) are highlighted and move together.
- A divider within 8 px of a half or a third of its split stops there and shows "1/2", "1/3" or "2/3". With Shift held, only the divider under the pointer moves, and it stops nowhere. Shift can be pressed and let go during the drag.
- The least size is 320 × 180 px for the main view and 180 × 120 px for a pane. A divider stops there. A saved layout with less, or a window made smaller, is drawn with the least sizes, the room coming from the other panes, and the saved sizes stay, so the panes are as before once there is room. When the least sizes do not fit either, the room is shared in their proportion.
- A sync that changes the layout does not apply while a pane or a divider is being dragged ([navigation](../foundations/navigation.md#finishing)). It applies when the drag ends with nothing changed; a drop is saved over it.

### Finishing

- **Split.** The dropped widget becomes a new pane on that side. In a split already running in that direction it takes up to 30% of the split (a smaller share when there are many panes). Otherwise it takes half of the pane it was dropped next to. A split in the other direction is made if needed.
- **Choose another tab.** The tab shown before stays loaded, so it comes back at its scroll place, with what was typed in it, and without loading again. Over all panes the 6 tabs hidden last stay loaded: with six panes of three tabs each, that is one for every pane, for about 2 MB of memory and no slower typing; all twelve cost about 5 MB and a tenth more work for each key. A hidden tab is not drawn: it takes no key or focus, a screen reader does not find it, its audio and video stop, and an open note no longer counts as being viewed. Notes, tasks and lists, calendars, tags, links, counts and saved views stay loaded. Today, Needs you, Working now, Activity, Channels, AI chat, routines, Workflows, Settings and extensions load again, because they ask the server on a timer, take keys for the whole window, count time or run an extension's code. A tab with words typed in a field that are not saved yet is never unloaded. In a narrow window only such tabs stay.
- **Stack.** The widget is added to the pane's row at the drop place and becomes the shown one.
- **Move.** A pane that moves keeps its text, scroll place and open frames. Moving a widget out of a pane takes it from there. A pane left with no widgets goes; a split left with one child is replaced by the child, and the remaining panes share the space.
- **Close.** The widget goes. If it was the last in its pane, the pane goes. In a narrow window the main view is then shown.
- **Resize.** Releasing the divider (or each arrow press) saves the layout. Escape during the drag, a pointer cancel or a change of the window's size puts the sizes back. A double-click on a divider makes the panes on both sides equal, and those of the dividers in line with it; with Shift only its own.
- **Keys on a focused widget tab.** Arrow keys move between widget tabs. Shift+arrow docks the widget to that edge of all the panes as a pane of its own; focus stays on it. One already there says so to a screen reader and stays.
- **M on a focused widget tab** picks it up ([keyboard drag](../foundations/drag-and-drop.md)). The arrow keys step through the places, each side of each pane and then the tab rows, leaving out those that come to the same layout. The other panes move aside as for a pointer, and the name and the place ("Left of Today") stand in the gap. Space or Enter drops it, Escape puts it back.
- **Keys on a focused divider.** An arrow moves it by 5% of its split, with the dividers in line, and stops at a half and at the thirds on the way. With Shift it moves by 1%, alone. A screen reader hears the two sides: "Today 62%, Calendar 38%".

Dropping a dragged tab on a pane closes the tab and shows its screen in the pane. Whether the main view is unaffected by a widget showing the same screen is not confirmed.

Widgets that follow what is open: a table of contents, links and tags widget show the note open in the main view. A heading picked in the table of contents scrolls the note to it. Picked with the keyboard, it also gets the caret, or in Read mode the focus.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Click on a tray tile | Adds on the right edge of the window. | No effect. |
| Drag from the tray | Drops anywhere. | No effect. |
| Shift while a divider is dragged | Only that divider moves, and it stops nowhere. | Same, from when it is pressed until it is let go. |
| Shift with an arrow on a widget tab | Docks to that window edge. | No effect. |
| Widget that needs a record (Note, Task, Routine) | A picker asks which one first. | Closing it adds nothing. |
| Narrow window | One pane at a time. | Not applicable. |
| Web app and desktop app | Same. | No effect. |
| Extension widgets | Appear in the tray after the built-in ones. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect, except closing a picker. | Cancels the drag; every pane goes back. |
| Click outside | Closes the tray. | Not applicable. |
| Navigate away | Panes stay; a widget following the open note shows the new one. | A drag is cancelled. |
| Switch workspace | The other workspace's panes open once it loads. Nothing is saved into it from the old layout. | Same. |
| Window hidden or closed | A change in the last 400 ms may be lost. | The drag is cancelled; the layout stays as it was. |
| Server unreachable | Works; the layout write is queued. | Same. |
| Signed out | The panes are gone. | Same. |
| Key unavailable | A note widget on a locked note says it cannot be read on this device. | Same. |
| Changed elsewhere | A layout from another device replaces this one only if this device has no unsaved change and no drag of a pane or a divider. | A drag that changes something keeps its result; one put back takes the other layout. |
| Deleted elsewhere | A note, task or routine widget for a deleted record shows "Note deleted", "Task deleted" or "Routine deleted". | Same. |
| Input changes | No effect. | A pointer cancel, a second finger or a change of the window's size ends the drag with nothing moved. |

## Interactions with other systems

**Permissions.** Panes are per user.

**Encryption.** The saved layout holds ids, not titles.

**Offline and sync.** Works offline; the layout is a preference write in the outbox.

**Other devices and members.** The arrangement follows the user across devices.

**History and undo.** Moving, closing and resizing a pane shows a notice with "Undo": "Calendar moved", "Calendar closed" ("Pane closed" for one with several tabs), "Panes resized". Ctrl/Cmd+Z undoes these and the adding of a pane, which shows no notice, and Ctrl/Cmd+Shift+Z does them again, on every screen ([actions and input](../foundations/actions-and-input.md)). It takes a change of the panes only as the newest change, with the focus outside text, and only while nothing was typed, pasted or cut after it; the notice's own button has no such limit. Resizes with the arrow keys within 2 seconds of each other are one change. Undo puts back the panes, and a tab of the main view that the change opened or closed; other tabs stay as they are. Once a layout from another device has replaced the panes, the earlier changes can no longer be undone. A closed pane's widget comes back with the words typed in its fields. A narrow window has no undo of the panes.

**Containers.** Each workspace has its own panes.

**Archived and locked state.** Widgets for archived records still show them; locked notes show a message.

**Workspace folder.** The layout is mirrored to `.aquamarine/layout.json`.

**Publishing.** No interaction.

**Extensions.** Extensions can offer widgets; they appear in the tray.

**AI and MCP.** No interaction.

**Notifications and webhooks.** No interaction.

**Preferences.** The `layout` preference.

## Edge cases

- A layout saved with four side panes (an older form) is read and converted.
- A layout with no main view gets one added; malformed parts are dropped.
- Dropping on the main view's edge splits the main view's place, not the window.
- The table of contents widget changes how the main view lays out when one is present (the window gets a "has-toc" mark).

## Open questions and verification

- **Not confirmed:** whether a screen shown in a pane and the same screen in the main view stay independent.
- The graph in the "Links" widget and the graph sheet is a group labelled "Link graph of <note>" of focusable links in Tab order; List mode is its text alternative (`clients/app/src/screens/link_graph_widget.tsx`, [links and backlinks](../notes/links-and-backlinks.md)).
- **Not confirmed:** what the picker shows for an empty workspace (no notes, no routines).
- Kept tests: `clients/app/test/workspace.test.js` "lays leaves out as nested splits and follows the open note"; "keeps a divider drag when an earlier save lands mid-drag"; "switches a widget tab without remounting the other panes"; "keeps words typed in a widget while other tabs show, through a move and when its closed pane comes back"; "undoes a change of the panes only while nothing was typed after it"; "keeps the layout as a preference when a widget is removed"; "splits on a body drop and stacks as a tab on a header drop"; "refuses drops that change nothing and reorders within a leaf's tab row"; "tiles or stacks a sidebar entry as a screen widget and opens it as a tab"; "opens projects and filtered lists as task lists and routines as routine widgets"; "docks a widget to a screen edge with Shift+arrows"; "adds a widget from the tray with a click"; "drops a widget dragged from the tray where it is let go"; "closes the tray on a click outside it, and on Escape with focus back on its button". `clients/app/test/layout.test.js` "reads a layout saved with four side panes"; "docks widgets by splitting, joining a split in the same direction"; "removes widgets, collapsing emptied leaves and single-child splits"; "moves widgets between leaves, within a leaf and into a new split".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
