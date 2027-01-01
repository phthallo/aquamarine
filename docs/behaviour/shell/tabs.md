# Tabs

## Summary

The tab strip sits above the main view. Each tab shows one screen at one route, with its own filter where the screen has one. The user opens, switches, reorders and closes tabs with the strip, the keyboard, or by opening a screen with a double click. [Navigation](../foundations/navigation.md#finishing) owns how a screen opens in a tab (single click, double click, modifiers); this document owns the strip itself: names, ordering, closing, the "+" button and what is saved.

The tabs and the active tab are saved with the panes as the `layout` preference, 400 ms after the last change, and sync like any preference ([navigation](../foundations/navigation.md#finishing)).

## The simple case

The strip shows "Today" and "Lists". The user clicks "+". A third tab opens on their start page, becomes active, and its screen shows. They press Ctrl+W: the tab closes and the one to its left becomes active.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Active: click a tab, Ctrl+Tab, Ctrl+Shift+Tab, arrows on a tab
    Idle --> Opened: "+", Ctrl+T, double click on a link
    Idle --> Closed: x, Ctrl+W, middle click, Delete on a tab
    Idle --> Dragging: press and move past the drag threshold
    Dragging --> Idle: Escape or drop in place (nothing moved)
    Dragging --> Reordered: drop between tabs
    Dragging --> Docked: drop onto a pane (see panes and widgets)
```

### Starting

- **Click on a tab** makes it active.
- **"+"** (labelled "New tab"; on desktop its tooltip adds "(Ctrl+T)") or, on desktop, **Ctrl+T** opens a new tab on the "Start page" preference, Today when it is empty. The palette row "New tab" does the same.
- **Ctrl+W** (desktop only), the tab's **x** (labelled "Close <tab name>"), a **middle click** on the tab, or **Delete** on a focused tab closes it.
- The tabs are one Tab stop, the active one. **Left** and **Right** on it open the tab before or after it and wrap around; **Home** and **End** open the first and the last. The focus stays on the tabs, also when Delete closes one.
- **Ctrl+Tab** and **Ctrl+Shift+Tab** (desktop only) move to the next and the previous tab, and wrap around.
- In the web app the browser keeps Ctrl+T, Ctrl+W and Ctrl+Tab, so the app binds none of these; use the "+" button, the x, a middle click or Delete.
- Opening a screen by double click, or by any entry that asks for a new tab, adds a tab at the end ([navigation](../foundations/navigation.md#while-extended)).

### Ending at once

Clicking the tab that is already active does nothing. A press on a tab without moving 5 px is a click ([actions and input](../foundations/actions-and-input.md)).

### Becoming extended

A press on a tab that moves past the drag threshold starts a drag of that tab. The tab's name travels with the pointer.

### While extended

The drop position inside the strip is chosen by the pointer against the middle of each tab. A tab dragged over a pane is a docking drag; that part belongs to [panes and widgets](panes-and-widgets.md#while-extended).

### Finishing

- **Drop between tabs** moves the tab there. The active tab stays the same tab, even if its number changed.
- **Drop on the tab's own place** changes nothing.
- **Open** adds the tab at the end and makes it active. An exception: opening a tab with a filter, when an open tab has the same route and the same filter keys, retargets that tab to the new filter and makes it active instead of adding another. So clicking through days or tags changes one tab. Two filters with different keys (for example a date range and a tag) are different tabs.
- **Show in the current tab** (a single click, a key or the palette) switches to another tab when that tab already shows the same route with no filter, and leaves the current tab as it was ([navigation](../foundations/navigation.md#ending-at-once)). A double click with "Double-click opens in a new tab" on still adds a tab. Launching or reloading the app at an address that a saved tab other than the saved active one already shows does the same once the layout arrives: that tab becomes active, with the setting off or on.
- **Close** removes the tab. If the closed tab was before the active one, the active tab keeps its tab. If it was the active one, the tab now in its place becomes active, or the last tab when it was the last. Closing the only tab replaces it with Today.
- **Reopen** (Ctrl+Shift+T on desktop, or "Reopen closed tab" in the [command palette](command-palette.md)) opens the tab closed last at the end, with its route and filter, and makes it active. The last 10 closed tabs are kept for this window only, and not saved.

The saved layout is written after 400 ms with no further change.

**Tab names.** The name comes from the route and updates when the data changes:

| Screen | Name |
|---|---|
| A note | Its title, "Note" when it has none yet, "New note" for a new one. Other screens use these names: "Today", "Calendar", "Lists", "Routines", "Notes", "Settings", "Focus", "Search". |
| A routine run | The routine's name, "Routine" if unknown |
| A tag | "#" and the tag |
| Lists with a tag filter | "#" and the tag |
| Lists filtered to unscheduled tasks | "Unscheduled" |
| Lists filtered to a project | The project's name, "Project" if unknown |
| Lists filtered to a date | The date |
| Lists, no filter | "Lists" |
| An extension view | The view's name. When the extension isn't installed on this device, its name in the extension index, "Extension" if unknown or blank |
| Other screens | The screen's name |

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl or Cmd with W, T or Tab | Acts at once in the desktop app. Not bound in the web app. | No effect. |
| Click on a tab inside the double-click window of an earlier click | The earlier open runs first ([navigation](../foundations/navigation.md#while-extended)). | No effect. |
| Narrow window | The strip and its tabs are the same; panes are shown one at a time ([narrow window](narrow-window.md)). | No effect. |
| Web app | Same, without the keyboard shortcuts above. | No effect. |
| Old routes (`inbox`, `projects`, `project/<id>`, `report`, `notifications`) | Shown with the name of the screen that replaced them. | No effect. |
| "Start page" preference | Decides what "+" and Ctrl+T open. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the strip. | Cancels a tab drag; nothing moves. |
| Click outside | No effect. | Not applicable: a drag ends on release. |
| Navigate away | The active tab's route changes; no tab is added. | A drop that has not finished is cancelled. |
| Switch workspace | The other workspace's saved tabs and active tab open once they load. Nothing from the old strip is saved into the new workspace. | Same. |
| Window hidden or closed | A change in the last 400 ms may not be saved. | A drag is cancelled; the order stays as it was. |
| Server unreachable | The strip works; the saved layout is queued like any preference. | Same. |
| Signed out | The strip is gone. | Same. |
| Key unavailable | A tab on a locked note stays and opens to a message. | Same. |
| Changed elsewhere | The layout from another device replaces this strip only when this device has no unsaved layout change and no divider drag is in progress. The screen open here stays open with its filter, and its tab is the active one. If the other strip has no tab for it, it takes the place of that strip's active tab in this window. Nothing is saved until the user next changes the layout here. | Same. |
| Deleted elsewhere | A tab on a deleted note keeps its place and shows "This page was deleted." | Same. |
| Input changes | No effect. | A pointer cancel ends the drag with nothing moved. |

## Interactions with other systems

**Permissions.** Tabs belong to the member; no role changes them.

**Encryption.** The saved layout holds routes with ids, not titles.

**Offline and sync.** Works offline. The layout write waits in the outbox.

**Other devices and members.** The `layout` preference is the member's own, so the strip follows them across their devices and other members have their own ([navigation](../foundations/navigation.md#interactions-with-other-systems)). Tabs, panes and widgets changed in one window arrive in the others that are open, but each window keeps its own screen and its own active tab.

**History and undo.** A closed tab cannot be reopened. Not confirmed whether the interface has a way to restore one; none was found.

**Containers.** Each workspace has its own tabs and its own active tab.

**Archived and locked state.** A tab on an archived note opens it; one on a locked note shows a message.

**Workspace folder.** The layout is mirrored to `.aquamarine/layout.json` in the workspace folder.

**Publishing.** No interaction.

**Extensions.** Extension views open in tabs and are named by the extension.

**AI and MCP.** No interaction.

**Notifications and webhooks.** A followed notification opens its route in the current tab ([notifications](notifications.md)).

**Preferences.** "Start page", "Double-click opens in a new tab", "Double-click speed" and the saved `layout`.

## Edge cases

- Closing the only tab leaves Today, not the start page ([navigation](../foundations/navigation.md#edge-cases)).
- A saved tab on a route that no longer exists opens Today in that tab.
- Old routes in saved tabs are replaced when the tab is read: `inbox` becomes Lists filtered to unscheduled tasks, `projects` becomes Lists, `project/<id>` becomes Lists filtered to that project, `report` and `notifications` become Today. Moved Settings addresses open where they moved to: `settings/members` and `settings/members-and-folder` become `settings/workspace`, `settings/about/webhooks` becomes `settings/integrations/webhooks`, and `settings/models-and-tools/workflows` and `settings/models-and-tools?workflow=<id>` become `settings/workflows` (keeping `?workflow=<id>`). The same replacement applies to a link or typed address, which is replaced in the history.
- A layout saved with fewer or malformed parts is repaired when read: a default layout is filled in and the malformed parts are dropped.
- When the saved active tab names a route and the app is launched without a route, the saved active tab opens.

## Open questions and verification

- **Looks unintended:** closing the only tab opens Today rather than the start page (also in [navigation](../foundations/navigation.md#open-questions-and-verification)).
- **Not confirmed:** whether a tab can be restored after closing.
- Kept tests: `clients/app/test/workspace.test.js` "opens, switches and closes tabs, reporting each change"; "saves a local tab's filter and view in the layout"; "opens the saved active tab when launched without a route"; "opens the other workspace's saved active tab after a switch and saves nothing into it"; "keeps two open windows on their own screens as each opens another, and saves nothing back"; "takes tabs and widgets from another window while its own filtered list stays open". `clients/app/test/layout.test.js` "opens and closes tabs, keeping one open"; "retargets an open tab with the same route and filter keys instead of adding one"; "resizes within limits and reorders tabs"; "fills in a default layout and drops malformed parts"; "reopens tabs saved on screens merged into Today and Tasks"; "reopens a tab saved on the old Settings address %s at %s". `clients/app/test/shell_routes.test.tsx` "switches to that tab instead of copying it into the current one, with double-click new tab %s"; "switches to that tab when the app opens at its address, with double-click new tab %s". The drop-onto-a-pane tests are listed by [panes and widgets](panes-and-widgets.md#open-questions-and-verification).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
