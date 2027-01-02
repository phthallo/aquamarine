# Narrow window

## Summary

A window less than 768 px wide is a narrow window. The sidebar becomes a drawer that slides over the content, a top bar appears with a menu button, the shown screen's name, the notifications bell, a search button and a More button, a bottom bar holds Today, Lists, Channels, Capture, Calendar and Notes, and the panes are shown one at a time, picked from the name in the top bar instead of being tiled. The content runs to the screen's edges with no panel frame. Widening the window back restores the tiled layout exactly, because the choice of pane is not saved.

Inside panes and dashboard cards, content adapts to the size of its own tile, not to the window. Tile sizes are in [panes and widgets](panes-and-widgets.md) and [today dashboard](../today/today-dashboard.md#modifiers). Narrow is a property of the window; compact is a property of a tile. A tile can be compact in a wide window.

## The simple case

The user shrinks the window below 768 px. The sidebar disappears, a bar appears at the top with a menu button, the screen's name and a search button, and a bar appears at the bottom with the main screens. They tap the menu button: the sidebar slides in from the left over a dimmed screen. They tap "Lists"; the drawer closes and the main view shows Lists.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Wide
    Wide --> Narrow: window under 768 px
    Narrow --> Wide: window 768 px or more
    Narrow --> DrawerOpen: menu button
    DrawerOpen --> Narrow: Escape, tap on the dimmed area, run an entry
    Narrow --> PaneShown: pick a label in the top bar
```

### Starting

The window becomes narrow when its width drops under 768 px, by resizing, by rotating a device, or by opening it narrow. The change is immediate; nothing is lost.

### Ending at once

Tapping the dimmed area closes the drawer without choosing anything.

### Becoming extended

The drawer opens with the menu button, labelled "Open sidebar". It slides in over 200 ms (no slide when the system asks for reduced motion). The sidebar is at most 300 px wide, and no more than 85% of the window.

### While extended

- The sidebar's side-resizer is hidden.
- The top bar holds, in order: the menu button ("Open sidebar"), the shown screen's name, the notifications bell, the search button ("Search and commands") and the More button. Each button is 44 px square. The workspace button is only in the drawer. A narrow window without a touch screen has Back and Forward first in the bar, and below 600 px only Back. This is the same in a browser tab, the installed web app and the desktop app. E-ink mode has them too. On other phones the system's own Back closes what is open on top, then steps through the history ([navigation](../foundations/navigation.md)).
- An open note is named "Notes" in the bar; the note's title is its page's own heading. A page heading that only repeats the bar's name (such as "Today" on today's timeline, or an extension view's name) is kept for screen readers but not shown. A heading that adds to it, such as a date range or a settings section, is shown smaller.
- The content has no panel frame: no gap, border or rounded corners around it. List rows are at least 44 px tall. With large text or browser zoom the bottom bar takes a second row, so no name in it is cut.
- In the Android app the app's colours run behind the system's status and navigation bars. Bars, sheets, dialogs, notes, and the sign-in and setup screens keep their text and buttons clear of both, and of a camera cutout when the phone is held sideways. While the keyboard is open it covers the navigation bar, so no room is kept for that. A tablet in the wide layout does the same around the whole window.
- The bottom bar holds Today, Lists, Channels, Capture, Calendar and Notes. Channels is left out, and the others take its room, while the [sidebar leaves it out](sidebar.md#edge-cases). Capture docks Today's tray at the bottom of the page ([quick capture](quick-capture.md)).
- The notifications bell has a badge of the unread count ("9+" past nine). It and the palette entry "Notifications" open the list as a full-screen sheet ([notifications](notifications.md)).
- The More button's sheet starts with the sidebar's Extensions section, in the same order: "Collections", the collections that have a link of their own, and the other extension views ([sidebar](sidebar.md)). Under a line come AI, Focus, Activity, "Workflows and agents", Routines, Unscheduled and Settings, then the open tabs, sync status and Sign out.
- Sync problems show as a strip under the top bar ([sync status](sync-status.md)); there is no footer.
- With more than one pane, the screen's name in the top bar opens a menu with one entry for the main view (named like the active tab) and one per widget of every pane. Picking an entry shows that pane, and for a widget also selects that widget in its pane. Pane headers are hidden, so the menu is the only way to switch. Under a line the menu has the shown widget's own header buttons: "View settings" ("Conversation" in AI chat) and the one that opens its full screen, such as "Open list". Its settings open under the name, and closing them gives the focus back to the name.
- Beside the name, an "x" labelled "Close <widget name>" closes the shown widget. Nothing closes a whole pane with several widgets at once.
- The tab strip keeps working ([tabs](tabs.md)).

### Finishing

- Running a sidebar entry, a palette entry or a notification link closes the drawer and the notifications sheet.
- Removing the last widget of the shown pane returns to the main view. After the "x", the focus goes to the name in the top bar, or to the screen's heading when no other pane is left.
- Escape closes the drawer first. It does not close anything else in the same press (a dialog or menu that is open handles Escape itself).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| One pane only (the main view) | The top bar shows the screen's name as plain text. | Adding a widget turns the name into the pane menu. |
| Several panes | The name opens a menu with the main view and every widget. | Removing widgets reduces it. |
| E-ink mode | Back and Forward come first in the top bar. | Follows the setting. |
| Window widened to 768 px or more | Tiled layout returns with the saved sizes. | Same; the drawer is closed by the layout change (not confirmed). |
| Tile compact, medium or full | Decided by the tile's width, not the window's. | Follows the tile when it is resized. |
| Short tile (under 420 px tall) | Marked short. | Follows the tile. |
| Web app and desktop app | Same. | No effect. |
| Touch or pointer | Same controls. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the drawer. | Same. |
| Click outside | Tapping the dimmed area closes the drawer. | Same. |
| Navigate away | Closes the drawer when a sidebar entry or palette entry is run. | Same. |
| Switch workspace | The drawer closes; the new workspace's layout opens, with its first pane shown. | Same. |
| Window hidden or closed | The drawer state and the shown pane are not saved; they are back at the main view the next time. | Same. |
| Server unreachable | No effect on the layout. | No effect. |
| Signed out | The shell is gone. | Same. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | A layout from another device changes the labels; the shown pane stays if it still exists. | Same. |
| Deleted elsewhere | No effect. | No effect. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** None.

**Encryption.** None.

**Offline and sync.** None. The layout is the same preference whether the window is wide or narrow.

**Other devices and members.** The same saved layout is used on the phone-width window of another device; only the way it is shown differs.

**History and undo.** None.

**Containers.** The shown pane resets to the main view when the workspace changes (not confirmed).

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Extension widgets and views appear in the labels like any widget.

**AI and MCP.** None.

**Notifications and webhooks.** See the bell note above.

**Preferences.** None. The 768 px threshold is fixed.

## Edge cases

- A narrow window under a tiled layout does not change the saved layout; widening shows it again.
- A rename field in the sidebar tree may be closed by Escape together with the drawer ([rename a page](../notes/rename-a-page.md#edge-cases)).
- The top bar is shown at all widths under 768 px, even with one pane.

## Open questions and verification

- The code shows one pane at a time with a switcher (`clients/app/src/screens/workspace.tsx`, `Switcher`; `clients/app/src/styles/app/chrome.css`, `.workspace.narrow`). [Navigation](../foundations/navigation.md#modifiers) now says the same.
- **Not confirmed:** whether the drawer closes when the window is widened while it is open.
- **Not confirmed:** which pane is shown after a workspace switch.
- Kept tests: `clients/app/test/responsive.test.tsx` the width table (the `it.each` at line 55, from 1000 px down to 419 px), "marks a tile short below 420px tall", "follows the tile when it is resized", "keeps everything on the bar outside a tile", "follows the tile it is moved into", "runs an action picked from the menu once", "keeps the last size while the tile has no layout". No kept test covers the 768 px drawer or the pane labels.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
