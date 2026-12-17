# Drag and drop

## Summary

Rows that can be moved (notes and folders in the tree, tasks, tabs, pane widgets, Today cards, calendar blocks, sidebar entries) are picked up and dropped the same way everywhere. A mouse drags as soon as it moves. A finger or a pen holds the row first, so a swipe over a list still scrolls it. Every number here is shared by the whole app, including the canvas's long press. [Actions and input](actions-and-input.md) owns clicks, keys and the rest of the input patterns.

## The simple case

On a phone, a user puts a finger on a task in Lists. The row takes a grey tint at once. After 400 ms it lifts: it gets a shadow and grows slightly, and the phone gives a short tick. The user moves the finger; a label with the task's title follows above and to the left of the finger, and each place that would take the task is tinted as the finger passes over it. They drop it on a list in the sidebar; the task moves there, and the phone gives a light bump.

With a mouse, the same drag starts as soon as the pointer has moved 5 px with the button down. There is no tint, no hold and no vibration, and the label follows below and to the right of the pointer.

## The interaction, event by event

### Starting

- **Mouse.** A left-button press on a draggable row starts a possible drag. Moving 5 px or more starts the drag. Releasing first is a click.
- **Finger or pen.** The row shows the pressed tint from the first frame. If the finger stays within 8 px of where it went down for 400 ms, the row lifts (shadow and 2 % larger; no size change while motion is off or the system reduces motion) and the device vibrates once where it can ([haptics](#haptics)). From then on the page does not scroll under the finger.
- **Drag handles.** An element that is only a drag handle (the editor's block handle and the like) drags at 5 px for a finger too, with no hold, because a swipe on it has nothing else to do.

### Ending at once

- A finger that moves more than 8 px before the hold gives the gesture back to the page, which scrolls. The tint goes.
- A finger that lifts before the hold is a tap.
- A finger that holds and lifts without moving opens the row's menu at the finger, the same menu a right click opens. The tap the browser sends after that lift is ignored, so the row does not also open.

### Becoming extended

- After the hold, a move of more than 8 px from where the finger went down starts the drag. The row stays where it is, faded; a label with its name follows the finger above and to the left of it, and moves to the other side when it would leave the window. A mouse's label sits below and to the right.

### While extended

- **Targets.** Only places that take the dragged item are marked, with the accent tint.
- **Edge scrolling.** When the pointer is within 48 px of an edge of a scrolling area under it (a list, the tree, a tab strip) or of the window, that area scrolls towards the edge, faster the closer the pointer is, up to 16 px a frame. If that area is already at its end, the next scrolling area around it scrolls instead, up to the page. Scrolling stops when nothing can scroll further. The tinted target follows the content under a still finger.
- **Spring-loading.** A drag that rests on a closed folder in the note tree for 700 ms (moving less than 8 px) opens the folder, so a note can reach a nested folder in one drag. A drag that rests on a tab in the tab strip, or on a widget tab in a pane, for 700 ms switches to that tab. Reordering tabs does not switch them.

### Finishing

- Releasing over a marked target moves the item there; on touch the device gives a light bump. Releasing anywhere else puts nothing anywhere. The click the browser sends after a drag is ignored.

## Haptics

The tick at the lift and the bump at a drop play in the Android app and in browsers that can vibrate (Chrome on Android). iOS Safari, the desktop app, desktop browsers and the e-ink look stay still. "Vibrate when picking things up", under Motion on the E-ink display settings page ([theme](../settings/theme.md)), turns them off for this device; it is on by default and only shown on devices that can vibrate. The canvas's long press on a card gives the same tick.

## Cancel and interrupt

| Event | During the press or hold | During the drag |
|---|---|---|
| Second finger | Cancels; nothing is picked up. | Ends the drag with nothing moved. |
| System gesture (the browser cancels the pointer) | Cancels. | Ends the drag with nothing moved. |
| Escape | Cancels. | Ends the drag with nothing moved. |
| The page scrolls | Cancels before the hold; after it, the page cannot scroll. | Only edge scrolling moves the page. |
| Right click or the system's own long-press menu | A mouse: cancels, and the menu opens. A finger: the system menu is held back, and the row's menu opens on lift. | Held back. |

## Edge cases

- A hold on empty space in a list picks up nothing.
- A pen behaves as a finger in lists and the tree. On the canvas the pen draws and fingers pan, as before.
- On a device whose main pointer is a mouse or trackpad but which also has a touch screen, the first touch on a row only scrolls; the hold works from the next touch on.
- With the e-ink look on, nothing vibrates. The lift is drawn with the same shadow; a black outline for e-ink is planned.
- Tree rows and sidebar entries also have a menu that opens after the menu library's own long press (about 700 ms). Holding one of those rows longer than that may open its menu before the finger lifts.
- Task cards in the view-switcher task views (Kanban, Planner and the rest) still use the browser's own drag ([drag tasks](../tasks/drag-tasks.md)), which touch browsers start unreliably.
