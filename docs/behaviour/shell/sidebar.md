# Sidebar

## Summary

The sidebar is the column on the left of the app. From top to bottom it holds the links "Today", "Calendar", "Lists" and, once there is someone to talk to, "Channels" ([when](#edge-cases)), then under an "Extensions" heading "Collections" and one link for each extension view that isn't in Collections, and the note actions above the page tree. On the desktop the screens are a column of icons with the Notes panel beside it, under the [header row](#the-header-row). At the top of the panel are "New note", joined to a "More new items" menu (Note, Daily note, Canvas, Section), and a "New folder" button at the right. The icon column sits on the window's dark frame, with the current screen's icon on a lighter circle; the Notes panel is a rounded panel beside it. In the drawer the "Notes" heading carries the same three buttons, as icons. Favourite notes are listed above the tree. Only "Today" shows a count: a quiet number after its label for what waits for the member in Today's "Needs you" tab ("99+" past 99; nothing at zero; read aloud as ", N need you"), taken from this device's data ([needs you](../today/needs-you.md)). The sync status is not in the sidebar; it is in the footer bar along the bottom of the window. Six more built-in links, "Routines", "Unscheduled", "Notes", "Focus", "Activity" and "Search", are hidden until the user shows them. There is no "Projects" link; projects are in "Lists". The user can reorder the links by dragging or from their context menu, hide some, and resize the column. The order, hidden links and width belong to the member and sync across their devices. On a narrow window (under 768 px) it becomes a drawer. The drawer leaves out "Search and commands", "Capture" and the four links that the bottom bar already has; its "Edit" mode still lists those links, so their order and visibility can be set for the desktop sidebar. The page tree is described in [page tree](../notes/page-tree.md); this document covers the links, favourites, their order, hiding, width, the drawer, the workspace button and the header row.

## The header row

On the desktop a row runs along the top of the window, over the sidebar and the tabs. From left to right it holds the logo, the path (the workspace button, then the folders and the name of the open note or screen), the search field in the middle of the window, and:

- **The next event today,** by name, with "in 25 min" in its last hour and "at 15:00" before that. The day and the time follow the member's time zone and time format. All-day events and events this device can't open are left out. When several start together it reads "Standup and 1 more". A press opens Calendar on today and, for one event, the event. For an event made from an extension's record it opens that record instead. The tooltip gives the time and every name. It goes when no event is left to start today.
- **The focus session,** while one runs or its task is paused: the task's title (or "Focus") and the time left by the second, or "2:00 over" past its end. It is a link to the [Focus screen](../focus/focus-sessions.md), and its tooltip and spoken name start with "Focus:". "Pause focus" beside it pauses the task, which then stays in the same place with "Paused" instead of the time, a grey dot, and "Resume focus" on the same button. Resuming starts a new session on the task. The paused task links to its last session. It goes when the task is done, put off to Someday, resumed elsewhere or deleted, when a session starts on something else, and at the end of the day. "Remove from header" takes it away sooner, on this device, with Undo: it is in the item's menu, which a right-click, a hold on touch or the keyboard's menu key opens. The second click of a double click does nothing. A session without a task has "Stop focus" instead, and goes when stopped. On an e-ink screen the time is in whole minutes.
- **"Widgets",** which opens the widget tray ([panes and widgets](panes-and-widgets.md)).
- **"Notifications",** the bell ([notifications](notifications.md)).

The search field keeps its place and width whatever shows beside it. When the row is short of room both names shorten, and once there is no room for two short names the event goes, or beside a paused task that task's name does, then the word "Paused", and on touch the dot, which leaves "Resume focus". The two buttons always show. While a pane is full screen it covers the row, and the Tab key skips the row; the search key leaves full screen and goes to the field. A narrow window has no header row; the bell is in its [top bar](narrow-window.md).

## The simple case

The user drags "Calendar" onto the top half of "Today". "Calendar" sits above "Today", and the order is the same the next time the app opens, on this device or on another device signed in as the same member. They drag the column's right edge to make it wider; the width is saved the same way.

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
- **Press on a link** may become a drag after 5 px. A link can be dropped into a pane.
- **Hover or keyboard focus on an icon** in the desktop icon column shows its name in a tooltip to the right of it: each screen and extension view, and "Add extensions". The first tooltip waits 300 ms; moving to the next icon while one shows, or within 300 ms of it hiding, shows the next at once. A touch shows none. Each icon keeps its accessible name.
- **"New note", "Note" and "Canvas" in its menu, and "New folder"** (and the palette's "New note" and "New folder") create the item in the current folder: the folder or section last focused in the tree, or the folder of the note last focused there; otherwise the folder of the note open in the active pane; otherwise the top level. A new item never goes inside a note. The folder it goes in opens. A new note opens in the editor; a new folder shows in the tree with its name field focused. Ctrl/Cmd+N is "Capture" and is not affected. "Section" always goes at the top level.
- **Click on a favourite note** opens it ([page tree](../notes/page-tree.md)). A note with no title shows as "Untitled"; one with no icon shows a star.
- **Right click on a link** opens its context menu: "Open in new tab", "Move up", "Move down", "Hide", "Show hidden" (a submenu listing the hidden links, present only when some are hidden; "Routines", "Unscheduled", "Notes", "Focus", "Activity" and "Search" are listed there until shown) and, on an extension view's link, "Extension settings". "Move up" is disabled on the first link, "Move down" on the last, and "Hide" when only one link is visible.
- **Press on the right edge** (the "Resize sidebar" handle) starts a resize. The handle is the sidebar's last Tab stop. Double-clicking the handle sets the width back to 220 px. With the handle focused, Left and Right change the width by 16 px and save it.
- **Workspace button** at the top (the workspace name, cut short when it does not fit; tooltip and accessible name "Switch workspace: <name>", with ", pending invitation" added to the name while one waits) opens the workspace menu under it, or the "Workspaces" sheet in a narrow window ([workspaces](../start/workspaces.md)). On the desktop it starts the path in the header row.
- **Ctrl+1 to Ctrl+4** (Cmd on macOS) in the desktop app, and **Alt+1 to Alt+4** in the web app, open "Today", "Calendar", "Lists" and "Notes" in that fixed order, whatever order the sidebar shows. Other digits do nothing, and "Routines" has no key. The palette shows these keys on its "Go" rows. On a Mac in the web app, Option plus a digit types a character, so the keys act only outside text fields.
- **Narrow window.** The "Open sidebar" button in the bar at the top opens the drawer.

- **"Collections"** opens the [Collections screen](../extensions/collections.md). It is there when an extension that is on gives a collection a `listing`, and comes first in its section until the user moves it. The view that the listing names is reached from its tab there and has no link, so a new extension with a listing leaves the sidebar as it is. "Show in sidebar" in the "⋯" menu of that tab's page, or "Show hidden" here, gives the view a link of its own, with the collection's name and icon; "Hide" removes it. "Collections" is the current link on its own screen and on a listed view that has no link.
- **"More"** (an ellipsis) ends the desktop icon column when the icons don't fit the window's height. It opens a menu beside it with the links that have no icon there, by name, and "Add extensions" last. The current screen's icon always stays in the column. The drawer lists every link and scrolls.

### Ending at once

A release under 5 px is a click. A resize released without movement saves the width it started with. Escape during a drag moves nothing.

### Becoming extended

A drag begins at 5 px: the link is dimmed in place and a label with its name follows the pointer. A resize follows the pointer with the width clamped between 200 and 480 px (default 220).

### While extended

- **Drag.** Another link shows a line above or below it, depending on which half of it the pointer is over. The dragged link cannot be dropped on itself. A link can also be dropped into a pane. Escape or a pointer cancel ends the drag. Other keys do not affect the drag.
- **Task drag.** A task dragged from a task list onto "Today" or, when shown, "Unscheduled" highlights that link; no other link takes a task.
- **Resize.** The content beside the sidebar resizes with it. Escape does not end a resize.

### Finishing

- **Drop on a link.** The dragged link moves before or after it. The new order is saved as `order` in the `sidebar` preference. That preference belongs to the member in this workspace, so it syncs to the member's other devices and other members do not see it. Hidden links are saved as `hidden` in the same preference. The five optional links are saved the other way round: `shown` holds the ones the user has shown. The write goes through the outbox like other preferences ([records and sync](../foundations/records-and-sync.md)).
- **Show or hide an optional link.** "Routines", "Unscheduled", "Notes", "Focus", "Activity" and "Search" are chosen from "Show hidden" and appear in the sidebar; "Hide" removes one again. "Unscheduled" opens "Lists" filtered to unscheduled tasks ([unscheduled tasks](../tasks/inbox.md)); the others open their screens.
- **Drop a task on "Today".** A task with no scheduled time becomes due today; a scheduled task moves to today and keeps its time of day. A done task is not changed.
- **Drop a task on "Unscheduled".** A scheduled task is unscheduled; its due date stays. An unscheduled or done task is not changed.
- **Resize.** On release (or pointer cancel) the width is saved in the `sidebar` preference. Resizing back to 220 px removes the saved width.
- **Drawer.** On a narrow window opening a screen closes the drawer; so do Escape and a click on the dimmed content.

The click after a drag is ignored so the dragged link does not also open.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain click | Opens in the current tab after the double-click window. With "Double-click opens in a new tab" off, opens at once. | A second click opens a new tab. |
| Click with Ctrl, Cmd, Shift or Alt | The app's click rules do not apply; the link's own default behaviour does. What that is in the desktop app and each browser is not confirmed. | No effect. |
| Narrow window | Drawer; the resize handle is hidden. | Opening a screen closes it. |
| Hidden link | Not shown in the sidebar. Shown again from "Show hidden" in any link's context menu. "Routines", "Unscheduled", "Notes", "Focus", "Activity" and "Search" start hidden. The palette has "Go" rows for "Notes", "Focus", "Activity", "Search" and "Unscheduled" but none for "Routines", which is reached from the "Lists" screen's "Routines" button, a routine's row, or by showing the link. | No effect. |
| Web app | Same, with Alt+1 to Alt+4 for the screens. | No effect. |
| Several workspaces | The workspace menu lists them, the current one first and checked. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the drawer on a narrow window. | Ends a drag with nothing moved. A resize is not ended by Escape and continues until release. |
| Click outside | A click on the dimmed content closes the drawer. | Not applicable. |
| Navigate away | The drawer closes. | A drag is not ended by navigation; it continues until release, Escape or pointer cancel. |
| Switch workspace | The new workspace shows the member's own `sidebar` preference for it. | Not confirmed whether a drag survives the switch. |
| Window hidden or closed | Nothing to keep. | An unfinished drag or resize is not saved. |
| Server unreachable | No effect on the sidebar; the footer bar's sync status shows "Offline, N changes waiting". A change to the order waits in the outbox. | No effect. |
| Signed out | Returns to sign-in; the saved order is on the server and comes back after the next sign-in. | Same. |
| Key unavailable | Locked notes show in the tree as "Untitled". | No effect. |
| Changed elsewhere | The tree updates; so do link order, hidden links and width when the member changed them on another device. A change made elsewhere takes effect after the next preference sync. | No effect. |
| Deleted elsewhere | A page row disappears from the tree and from the favourites. An extension view removed elsewhere loses its link. | No effect on a link drag. |
| Input changes | No effect. | A pointer cancel ends a drag with nothing moved, and ends a resize with the current width saved. Other keys than Escape do not affect a drag. |

## Interactions with other systems

**Permissions.** The same for every role.

**Encryption.** Locked notes appear in the tree as "Untitled" ([locked records](../encryption/locked-records.md)).

**Offline and sync.** The sidebar shows no sync state. The [sync status](sync-status.md) in the footer bar does, for example "Synced 2 min ago, 3 changes waiting", "Offline, 3 changes waiting" ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Order, hidden links and width sync across the member's devices. Other members of the workspace keep their own.

**History and undo.** None, except for a task dropped on a link ([drag tasks](../tasks/drag-tasks.md)).

**Containers.** The workspace button opens the workspace menu (a sheet in a narrow window), which lists the workspaces and ends with "New workspace…", "Workspace settings", and for those allowed "Rename workspace…" and "Delete workspace…".

**Archived and locked state.** Archived pages are not in the tree.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Each extension view that no listing names adds a link after the built-in ones until the user moves it. Its context menu adds "Extension settings". For workspace owners and admins the "Extensions" heading shows even with no extension installed, and its list ends with a muted "Add extensions" link to Settings, Extensions; the demo has neither. The link isn't listed in "Edit" mode and can't be moved or hidden.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** "Double-click opens in a new tab" and "Double-click speed" apply to link clicks.

## Edge cases

- "Channels" is left out while the user is alone in the workspace, no agent is connected (an outside one that may change tasks, or their own on Auto), no channel holds a message and no project's channel is on. It is then neither among the links, nor in "Edit" or "Show hidden", nor in the phone's bottom bar. It appears by itself when another member joins, an outside agent connects, or a channel is first used; for an own agent set to Auto, the next time the app starts or comes back. Once it was shown in a workspace it stays there for that member, on all their devices: `shown` in the `sidebar` preference holds `channels`. An order that was saved with "Channels" in it, or "Channels" as the only link left, keeps it too, and a user who hid it doesn't get it back. The [palette](command-palette.md) finds "Channels" and "Connect an agent" all the same, and every link to a channel opens it. The server says it in `GET /me` (`account.channels`), which is saved on the device, so nothing changes while the app loads or offline. A workspace opened on a device for the first time shows it once the server has answered. A server older than the app doesn't say it, and "Channels" shows.
- A hidden link that is the current screen stays open.
- Width outside 200 to 480 is clamped. A saved width outside that range is ignored and 220 is used.
- The last visible link cannot be hidden.
- A link not in the saved order (a new extension view) goes after the ordered links.
- The 220 px default is not stored: resizing back to exactly 220 clears the saved width.

## Open questions and verification

- Not confirmed: what happens to a link drag when the window goes from wide to narrow or the workspace is switched during it; no code ends the drag in either case.
- Not confirmed: what a Ctrl, Cmd, Shift or Alt click on a link does in the desktop app.
- Kept tests: `clients/app/test/sidebar.test.tsx` "leaves optional links out until they are shown, and saves that choice as a preference"; `clients/app/test/collections.test.tsx` "stands in the sidebar for every listed view, until its menu gives one a link of its own"; `clients/app/test/app.test.tsx` "keeps the sidebar order and hidden links the next time the app opens"; "puts extension tabs under their own heading and keeps each section's order apart"; "lists favorite notes in the sidebar above the note tree"; "opens the workspace menu and the palette from the shell"; "binds Alt+1 to 4, Alt+N and ? in the web app, where the browser keeps Ctrl+digit".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
