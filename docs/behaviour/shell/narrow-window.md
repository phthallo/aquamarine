# Narrow window

## Summary

A window less than 768 px wide is a narrow window. The sidebar becomes a drawer that slides over the content, a top bar appears with a menu button, the pane labels and a search button, a round "Capture" button floats in the corner, and the panes are shown one at a time, picked from a row of labels in the top bar instead of being tiled. Widening the window back restores the tiled layout exactly, because the choice of pane is not saved.

Inside panes and dashboard cards, content adapts to the size of its own tile, not to the window. Tile sizes are in [panes and widgets](panes-and-widgets.md) and [today dashboard](../today/today-dashboard.md#modifiers). Narrow is a property of the window; compact is a property of a tile. A tile can be compact in a wide window.

## The simple case

The user shrinks the window below 768 px. The sidebar disappears and a bar appears at the top with a menu button and a search button, and a round "Capture" button floats in the corner. They tap the menu button: the sidebar slides in from the left over a dimmed screen. They tap "Lists"; the drawer closes and the main view shows Lists.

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
- The top bar holds, in order: the menu button ("Open sidebar"), the pane labels (only when there is more than one pane) and the search button ("Search and commands"). Each button is 44 px square. The workspace button is only in the drawer.
- The "Capture" button is a round floating button at the bottom right. It docks Today's tray at the bottom of the page ([quick capture](quick-capture.md)). It is hidden while a tray is shown, because that tray already has the write box, and while the docked AI panel or an AI card is open, so it does not cover their reply box and links. It is also hidden on Settings, while a dialog or sheet is open, and while a text field or the note editor has focus, so it does not cover a form's last field or button.
- The notifications bell is in the top bar, before the search button, with a badge of the unread count ("9+" past nine). It and the palette entry "Notifications" open the list as a full-screen sheet ([notifications](notifications.md)). The sidebar header has no bell on a phone.
- The More button's sheet lists, after AI and Focus, every sidebar entry that neither bar shows (Routines, Unscheduled, and each installed extension's views), whether or not the sidebar shows it, then Settings.
- The footer (sync status, running focus, Settings) stays at the bottom of the window ([sync status](sync-status.md)).
- With more than one pane, the top bar shows one label for the main view (named like the active tab) and one label per widget of every pane. The shown pane is underlined. Picking a label shows that pane, and for a widget label also selects that widget in its pane. Pane headers are hidden, so the labels are the only way to switch.
- The tab strip keeps working ([tabs](tabs.md)).

### Finishing

- Running a sidebar entry, a palette entry or a notification link closes the drawer and the notifications sheet.
- Removing the last widget of the shown pane returns to the main view.
- Escape closes the drawer first. It does not close anything else in the same press (a dialog or menu that is open handles Escape itself).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| One pane only (the main view) | No pane labels in the top bar. | Adding a widget makes the labels appear. |
| Several panes | Labels for the main view and every widget. | Removing widgets reduces them. |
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

- The code shows one pane at a time with a switcher (`clients/app/src/screens/workspace.tsx`, `Switcher`; `clients/app/src/styles/app.css` from line 214). [Navigation](../foundations/navigation.md#modifiers) now says the same.
- **Not confirmed:** whether the drawer closes when the window is widened while it is open.
- **Not confirmed:** which pane is shown after a workspace switch.
- Kept tests: `clients/app/test/responsive.test.tsx` the width table (the `it.each` at line 55, from 1000 px down to 419 px), "marks a tile short below 420px tall", "follows the tile when it is resized", "keeps everything on the bar outside a tile", "follows the tile it is moved into", "runs an action picked from the menu once", "keeps the last size while the tile has no layout". No kept test covers the 768 px drawer or the pane labels.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
