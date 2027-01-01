# Drag and drop

## Summary

Rows that can be moved (notes and folders in the tree, tasks, task cards in every task view, tabs, pane widgets, Today cards, calendar blocks, sidebar entries) are picked up and dropped the same way everywhere. A mouse drags as soon as it moves. A finger or a pen holds the row first, so a swipe over a list still scrolls it. Every number here is shared by the whole app, including the canvas's long press. [Actions and input](actions-and-input.md) owns clicks, keys and the rest of the input patterns.

## The simple case

On a phone, a user puts a finger on a task in Lists. The row takes a grey tint at once. After 400 ms it lifts: it gets a shadow and grows slightly, and the phone gives a short tick. The user moves the finger; the row itself follows the finger, and the list closes up behind it. Within its group, the other rows move apart to leave a row-high gap where it would land. They let go over the gap; the row drops into it, and the phone gives a light bump. Dragged out of the list onto a sidebar entry instead, the row tints each place that would take the task as it passes over it.

With a mouse, the same drag starts as soon as the pointer has moved 5 px with the button down. There is no tint, no hold and no vibration. The row stays in its place, faded, and a label with the task's title follows below and to the right of the pointer; the gap opens where it would land, as on touch.

## The interaction, event by event

### Starting

- **Mouse.** A left-button press on a draggable row starts a possible drag. Moving 5 px or more starts the drag. Releasing first is a click.
- **Finger or pen.** The row shows the pressed tint from the first frame. If the finger stays within 8 px of where it went down for 400 ms, the row lifts (shadow and 2 % larger; no size change while motion is off or the system reduces motion) and the device vibrates once where it can ([haptics](#haptics)). From then on the page does not scroll under the finger.
- **Drag handles.** An element that is only a drag handle (the editor's block handle and the like) drags at 5 px for a finger too, with no hold, because a swipe on it has nothing else to do.

### Ending at once

- A finger that moves more than 8 px before the hold gives the gesture back to the page, which scrolls. The tint goes.
- A finger that lifts before the hold is a tap.
- A finger that holds and lifts without moving opens the row's menu, the same menu a right click opens ([hold menu](#the-hold-menu)). The tap the browser sends after that lift is ignored, so the row does not also open.

### Becoming extended

- After the hold, a move of more than 8 px from where the finger went down starts the drag.
- **Task rows and task cards** (Lists, every task view, task rows on the tag and search screens and on a note) lift out of their list and follow the finger, keeping the shadow; the list closes up behind them.
- **Everything else** stays where it is, faded; a label with its name follows the finger above and to the left of it, and moves to the other side when it would leave the window. A mouse's label sits below and to the right, for task rows too.

### While extended

- **Targets.** Only places that take the dragged item are marked. A place the item lands in (a folder, a sidebar entry, a day, a Planner or Grid column) takes the accent tint. A place where the item lands between others shows where: tabs, widget tabs, sidebar entries and project tabs get a line between items; a List group or Kanban column opens a gap the height of the dragged row. The rows slide apart to open the gap; while motion is off, the system reduces motion or the e-ink look is on, they move at once.
- **Edge scrolling.** When the pointer is within 48 px of an edge of a scrolling area under it (a list, the tree, a tab strip) or of the window, that area scrolls towards the edge, faster the closer the pointer is, up to 16 px a frame. If that area is already at its end, the next scrolling area around it scrolls instead, up to the page. Scrolling stops when nothing can scroll further. The tinted target follows the content under a still finger.
- **Spring-loading.** A drag that rests on a closed folder in the note tree for 700 ms (moving less than 8 px) opens the folder, so a note can reach a nested folder in one drag. A drag that rests on a tab in the tab strip, or on a widget tab in a pane, for 700 ms switches to that tab. Reordering tabs does not switch them.

### Finishing

- Releasing over a marked target moves the item there; on touch the device gives a light bump. Releasing anywhere else puts nothing anywhere. The click the browser sends after a drag is ignored.

## The hold menu

A finger or a pen opens a record's menu by holding it for 400 ms and lifting without moving. This works on every row that has a right-click menu: draggable rows, tree rows, sidebar entries, and records that cannot be dragged, such as search results and links to a screen. Only the lift opens it, so the menu never appears while the finger is still down, and the system's own long-press menu, which Android sends during the hold, is held back. iOS sends no long-press menu event, so the app does not wait for one. The tree and sidebar menus open on the same lift; the menu library's own long press (about 700 ms) is off.

- **Phones** (a touch screen narrower than 768 px, or a phone held sideways): the menu is a sheet along the bottom edge over a dimmed page. The record's title is on top, wrapping to two lines and then cut off with an ellipsis. Rows are 48 px tall. A tap on the dimmed page, Escape, or picking an item closes it.
- **Tablets** (a touch screen 768 px or wider): the row stays lifted, with its shadow, and the menu opens under it, starting at the row's left edge, with the 44 px rows touch screens get in every menu. The row settles when the next touch or key closes the menu.
- **Mouse.** A right click opens the menu at the pointer, as before, also in a narrow window.

The hold is a shortcut. Tree rows keep their "…" button, always visible on touch screens. Task rows in Lists and sidebar entries have no "…" button; a tap on a task opens its sheet, which has the same actions.

## Haptics

The tick at the lift and the bump at a drop play in the Android app and in browsers that can vibrate (Chrome on Android). iOS Safari, the desktop app, desktop browsers and the e-ink look stay still. "Vibrate when picking things up", under Motion on the E-ink display settings page ([theme](../settings/theme.md)), turns them off for this device; it is on by default and only shown on devices that can vibrate. The canvas's long press on a card gives the same tick.

## Cancel and interrupt

| Event | During the press or hold | During the drag |
|---|---|---|
| Second finger | Cancels; nothing is picked up. | Ends the drag with nothing moved. |
| System gesture (the browser cancels the pointer) | Cancels. | Ends the drag with nothing moved. |
| Escape | Cancels. | Ends the drag with nothing moved. |
| The page scrolls | Cancels before the hold; after it, the page cannot scroll. | Only edge scrolling moves the page. |
| Right click or the system's own long-press menu | A mouse: cancels, and the menu opens. A finger: the system menu is held back, and the row's menu opens on lift ([hold menu](#the-hold-menu)). | Held back. |

## Edge cases

- A hold on empty space in a list picks up nothing.
- A pen behaves as a finger in lists and the tree. On the canvas the pen draws and fingers pan, as before.
- On a device whose main pointer is a mouse or trackpad but which also has a touch screen, the first touch on a row only scrolls; the hold works from the next touch on.
- With the e-ink look on, nothing vibrates. The lift is drawn with the same shadow; a black outline for e-ink is planned.
- On a device whose main pointer is a mouse, the hold menu works on records that cannot be dragged only after the first drag or touch on a draggable row has loaded the touch code.
- The first menu of a session loads its code, so it can appear a moment after the lift or the right click.
## Without dragging

Every drag that reorders has a menu equivalent. A task card in a List group or Kanban column (both kept in the order set by hand) has "Move up" and "Move down" in its menu, from a right click or a hold. Each moves the task one place, the same write a drag makes. "Move up" is greyed out on the first card and "Move down" on the last. List groups sort by day first, so between two tasks on different days neither item would change anything; when neither can move the task, both are left out. Moving a note or task elsewhere has "Move to…".

### With the keyboard

Anything that can be dragged can also be moved with keys. With it focused, M picks it up. A drag handle with no other use for Space or Enter (the grip on an AI answer's block) takes those too. Buttons and rows keep Enter for opening and Space for ticking, so M is the only key that picks them up.

- A screen reader says "Moving <name>. <n> places: arrow keys pick one, Space drops, Escape cancels." The item's name shows on the drag preview, as it does for a pointer.
- The arrow keys step through the places it can land on screen, in page order: before each item of its kind in a list and after the last one, the centre of a folder or other target that takes the whole drag, each hour of a calendar day column, and the sides of each pane a widget or tab can split ("Left of Lists", "Below Calendar"). Up and Left step back; Down and Right step on; Home and End jump to the first and last. The first Down goes to the first place, the first Up to the last.
- Each step scrolls the place into view and draws the target's own preview there (the drop line, the tint, the pane overlay). It also writes the place under the name on the drag preview, such as "Before Venue walkthrough", and says "<place>, <i> of <n>".
- Space or Enter drops the item there: the same write a pointer drop makes. The screen reader says "Dropped <name>: <place>." Releasing that key does not also open or tick the focused row. Focus stays on the moved item, or on its redrawn row.
- Escape, Tab or any pointer press puts it back with nothing moved, and the screen reader says "<name> put back. Nothing moved." Tab then moves focus on as usual. Other keys do nothing while an item is picked up.
- When nothing on screen takes the item, M only says "Nowhere to move <name> on this screen."
- Resting on a target (opening a folder, switching to a tab) is for pointers only. To move a note into a closed folder, open the folder first or use "Move to…".

> Technical note: the keyboard drag runs the same drop targets as a pointer drag (`src/dnd.ts`), at a point in each place (`src/ui/drag-keys.ts`). A target can name its own places (`spots`); the calendar's day columns and the panes do.

## Calendar on touch

In a calendar day column a finger works differently from a mouse ([calendar events](../calendar/calendar-events.md)):

- A tap on empty space makes an hour-long event from the full or half hour at or before the finger.
- A swipe scrolls the calendar.
- A hold of 400 ms marks the quarter hour under the finger and ticks; moving then selects the quarter hours covered, and lifting opens the event sheet for them. Holding and lifting without moving makes an hour-long event.
- An event's bottom edge can be dragged only on the event tapped last, so a swipe over other events scrolls. On that event a short grip shows at the bottom edge, with a 44 px area across it. A tap on empty space clears it.
