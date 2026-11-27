# Sidebar

## Summary

The sidebar is the column on the left of the app. From top to bottom it holds a header (the workspace button, then the "Search and commands", "Notifications" and "Capture" buttons), the links "Today", "Tasks", "Calendar", "Routines" and "Pages" followed by one link per extension view, and the "Pages" heading with the page tree below it. The "Tasks" link shows the number of inbox tasks. The sync status is not in the sidebar; it is in the footer bar along the bottom of the window. Three more built-in links, "Inbox", "Focus" and "Search", are hidden until the user shows them. There is no "Projects" link; projects are the project row of "Tasks". The user can reorder the links by dragging or from their context menu, hide some, and resize the column. On a narrow window (under 768 px) it becomes a drawer. The page tree is described in [page tree](../notes/page-tree.md); this document covers the links, their order, hiding, width, the drawer and the workspace button.

## The simple case

The user drags "Calendar" onto the top half of "Tasks". "Calendar" now sits above "Tasks", and the order is the same the next time the app opens on this device. They drag the column's right edge to make it wider; the width is kept on this device too.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Pressed: pointer down on a link
    Pressed --> Idle: release under 5 px (click opens the screen)
    Pressed --> Dragging: move 5 px or more
    Dragging --> Idle: drop on another link (new order saved)
    Dragging --> Idle: Escape or pointer cancel (nothing moved)
    Idle --> Resizing: pointer down on the right edge
    Resizing --> Idle: release or pointer cancel (width saved)
```

### Starting

- **Click or keyboard** on a link opens its screen under the [click rules](../foundations/actions-and-input.md#starting).
- **Press on a link** may become a drag after 5 px. The link's tooltip says "Drag to reorder, or into a pane".
- **Right click on a link** opens its context menu: "Open in new tab", "Move up", "Move down", "Hide", "Show hidden" (a submenu listing the hidden links, present only when some are hidden; "Inbox", "Focus" and "Search" are listed there until shown) and, on an extension view's link, "Extension settings". "Move up" is disabled on the first link, "Move down" on the last, and "Hide" when only one link is visible.
- **Press on the right edge** (the "Resize sidebar" handle) starts a resize. Double-clicking the handle sets the width back to 220 px. With the handle focused, Left and Right change the width by 16 px and save it.
- **Workspace button** at the top (the workspace name, tooltip "Switch workspace") opens the "Workspaces" dialog ([workspaces](../start/workspaces.md)).
- **Ctrl+1 to Ctrl+5** (Cmd on macOS) open "Today", "Tasks", "Calendar", "Routines" and "Pages" in that fixed order, whatever order the sidebar shows.
- **Narrow window.** The "Open sidebar" button in the bar at the top opens the drawer.

### Ending at once

A release under 5 px is a click. A resize released without movement saves the width it started with. Escape during a drag moves nothing.

### Becoming extended

A drag begins at 5 px: the link is dimmed in place and a label with its name follows the pointer. A resize follows the pointer with the width clamped between 200 and 480 px (default 220).

### While extended

- **Drag.** Another link shows a line above or below it, depending on which half of it the pointer is over. The dragged link cannot be dropped on itself. A link can also be dropped into a pane. Escape or a pointer cancel ends the drag. Other keys do not affect the drag.
- **Task drag.** A task dragged from a task list onto "Today" or, when shown, "Inbox" highlights that link; no other link takes a task.
- **Resize.** The content beside the sidebar resizes with it. Escape does not end a resize.

### Finishing

- **Drop on a link.** The dragged link moves before or after it. The new order is saved on this device. It is not synced to other devices or kept per workspace: every workspace on this device uses the same order. Hidden links are saved the same way, in a separate list (`sidebar_hidden`). The three optional links are saved the other way round: the list `sidebar_shown` holds the ones the user has shown.
- **Show or hide an optional link.** "Inbox", "Focus" and "Search" are chosen from "Show hidden" and appear in the sidebar; "Hide" removes one again. "Inbox" opens the "Tasks" list filtered to the inbox ([inbox](../tasks/inbox.md)); "Focus" and "Search" open their screens.
- **Drop a task on "Today".** A task with no scheduled time becomes due today; a scheduled task moves to today and keeps its time of day. A done task is not changed.
- **Drop a task on "Inbox".** A scheduled task is unscheduled and returns to the inbox; its due date stays. An unscheduled or done task is not changed.
- **Resize.** On release (or pointer cancel) the width is saved on this device.
- **Drawer.** On a narrow window opening a screen closes the drawer; so do Escape and a click on the dimmed content.

The click after a drag is ignored so the dragged link does not also open.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain click | Opens in the current tab after the double-click window. With "Double-click opens in a new tab" off, opens at once. | A second click opens a new tab. |
| Click with Ctrl, Cmd, Shift or Alt | The app's click rules do not apply; the link's own default behaviour does. What that is in the desktop app and each browser is not confirmed. | No effect. |
| Narrow window | Drawer; the resize handle is hidden. | Opening a screen closes it. |
| Hidden link | Not shown in the sidebar; its screen is still reachable from the palette. Shown again from "Show hidden" in any link's context menu. "Inbox", "Focus" and "Search" start hidden. | No effect. |
| Web app | Same. | No effect. |
| Several workspaces | The "Workspaces" dialog lists them, the current one checked. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the drawer on a narrow window. | Ends a drag with nothing moved. A resize is not ended by Escape and continues until release. |
| Click outside | A click on the dimmed content closes the drawer. | Not applicable. |
| Navigate away | The drawer closes. | A drag is not ended by navigation; it continues until release, Escape or pointer cancel. |
| Switch workspace | Order, hidden links and width are kept on this device and are the same in every workspace. | Not confirmed whether a drag survives the switch. |
| Window hidden or closed | Nothing to keep. | An unfinished drag or resize is not saved. |
| Server unreachable | No effect on the sidebar; the footer bar's sync status shows "Offline · N waiting". | No effect. |
| Signed out | Returns to sign-in; order, hidden links and width stay on this device. | Same. |
| Key unavailable | Locked notes show in the tree as "Untitled". | No effect. |
| Changed elsewhere | The tree updates; link order does not. | No effect. |
| Deleted elsewhere | A page row disappears from the tree. An extension view removed elsewhere loses its link. | No effect on a link drag. |
| Input changes | No effect. | A pointer cancel ends a drag with nothing moved, and ends a resize with the current width saved. Other keys than Escape do not affect a drag. |

## Interactions with other systems

**Permissions.** The same for every role.

**Encryption.** Locked notes appear in the tree as "Untitled" ([locked records](../encryption/locked-records.md)).

**Offline and sync.** The sidebar shows no sync state. The [sync status](sync-status.md) in the footer bar does, for example "Synced 2 min ago · 3 waiting", "Offline · 3 waiting" ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Order, hidden links and width are kept on this device and are not synced. They are shared by every workspace on this device.

**History and undo.** None.

**Containers.** The workspace button opens the "Workspaces" dialog, which lists the workspaces and has a "New workspace" button.

**Archived and locked state.** Archived pages are not in the tree.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Each extension view adds a link after the built-in ones until the user moves it. Its context menu adds "Extension settings".

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** "Double-click opens in a new tab" and "Double-click speed" apply to link clicks.

## Edge cases

- A hidden link that is the current screen stays open.
- Width outside 200 to 480 is clamped. A saved width outside that range is ignored and 220 is used.
- The last visible link cannot be hidden.
- A link not in the saved order (a new extension view) goes after the ordered links.
- The 220 px default is not stored: resizing back to exactly 220 clears the saved width.

## Open questions and verification

- Product question: should sidebar order and hidden items sync across devices, or be kept per workspace?
- Not confirmed: what happens to a link drag when the window goes from wide to narrow or the workspace is switched during it; no code ends the drag in either case.
- Not confirmed: what a Ctrl, Cmd, Shift or Alt click on a link does in the desktop app.
- Kept tests: `clients/app/test/sidebar.test.tsx`; `clients/app/test/app.test.tsx` "keeps the sidebar order and hidden links the next time the app opens"; "opens the workspace menu and the palette from the shell".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
