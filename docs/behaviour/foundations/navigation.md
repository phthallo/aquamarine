# Navigation

## Summary

Navigation decides which screen the user sees and where. It has three levels. The start-up gates decide whether the user sees the app at all or one of the set-up screens. Inside the app, the window has one main view with a tab strip; each tab shows one screen at one route. Around the main view, panes hold widgets. This document owns the gate order, the list of screens and routes, how tabs open and close, and what "navigate away" means for every other document.

## The simple case

The user opens the app. It shows the screen in the tab that was active last time, or their start page (Today by default). They click Lists in the sidebar: the current tab shows Lists. They turn on "Double-click opens in a new tab" and double-click Calendar: a new tab opens on Calendar and becomes active. They press Ctrl+W (desktop app): that tab closes and the one before it becomes active.

## The interaction, event by event

The action is one navigation: from the input that asks for a screen to the screen being shown.

```mermaid
stateDiagram-v2
    [*] --> Gate
    Gate --> Setup: no server chosen
    Gate --> SignIn: no session
    Gate --> Profile: new identity
    Gate --> Workspaces: no workspace chosen
    Gate --> Folder: desktop, workspace has no folder
    Gate --> Onboarding: new workspace, or member who just joined
    Gate --> Shell: all of the above settled
    Shell --> Waiting: click on a sidebar entry or link
    Waiting --> Shell: window ends (current tab shows it)
    Waiting --> Shell: second click (new tab shows it)
    Shell --> Shell: keyboard, palette, modified click (current tab, at once)
```

### Starting

**The gates.** On launch and after every change of session or workspace, the app shows the first of these that applies:

1. Choose a server (no server address yet).
2. Sign in (no valid session).
3. Profile (a new identity, for example from GitHub, with no name yet).
4. Choose a workspace (signed in, none chosen; one workspace is chosen automatically).
5. Choose a workspace folder (desktop app only, when this workspace has no folder on this device).
6. Onboarding (a workspace that has not finished onboarding, or a member who joined after it did and has not done or skipped their own step). Until the server's first answer says which, a loading screen shows in place of the app.
7. The app.

A gate is left only by completing it. Signing out or a 401 answer returns to the sign-in gate from anywhere; in the web app, which the server serves at `/<workspace>/app`, it sends the browser to the server's own sign-in page (`/session/new`) with the current screen as `return_to`, and a second loss within 30 seconds shows the client's own gate instead. Each gate has its own document under `start/`.

**Screens and routes.** Inside the app every screen has a route:

| Screen | Route | Reached from |
|---|---|---|
| Today | `today` | Sidebar, Ctrl+1 (Alt+1 in the web app) |
| Lists | `tasks`, `tasks/<view>`, `tasks/view/<id>` (a [saved view](../tasks/saved-views.md)) | Sidebar, Ctrl+3 (Alt+3); the palette's "Unscheduled" and project rows, the Unscheduled counts and project chips open it filtered |
| Calendar | `calendar` | Sidebar, Ctrl+2 (Alt+2) |
| Routines | `routines`, `routines/<id>` (a run, or its Start view); `routines/<id>/start` (from a Start button, replaced by `routines/<id>`) | The sidebar once shown, the "Routines" button on Lists, a routine row. No key and no palette "Go" row. |
| Notes | `pages` | Ctrl+4 (Alt+4), the palette, the sidebar once shown |
| A note | `page/<id>`, `page/new` | Page tree, favourites, links, palette, search |
| Focus | `focus`, `focus/<id>` | A task, the palette, the sidebar once shown |
| Search | `search`, `search/<query>` | Palette, the sidebar once shown |
| A tag | `tag/<name>`, `tag/<name>/view/<id>` (a saved view) | A tag chip |
| Collections | `collections`, `collections/<extension>/<collection>/<id>` (a saved view of a collection) | Sidebar, palette |
| Saved views | `view` (the list), `view/<id>` | The palette, Lists' "⋯" menu |
| Settings | `settings`, `settings/<tab>` | Sidebar, palette |
| An extension view | `ext/...` | Sidebar, palette |

Older routes still open the screen that replaced them: `inbox` opens Lists filtered to the status "Unscheduled", `projects` opens Lists, `project/<id>` opens Lists filtered to that project, `report` and `notifications` open Today. There is no separate Unscheduled or Projects screen; they are part of Lists, where projects are listed and edited ([projects](../tasks/projects.md)). An unknown route, such as `lists`, opens Today, and the address and the tab change to Today too. The sidebar's "Unscheduled" link, when shown, opens Lists filtered to unscheduled tasks.

In the web app the route shows in the address bar after `#/`, so a route can be bookmarked and the browser's Back and Forward move between routes in the current tab. The desktop app has no address bar.

**Keys by build.** The desktop app binds Ctrl/Cmd+1 to 4 for Today, Calendar, Lists and Notes, Ctrl/Cmd+N for capture (Today's tray docked under the page), Ctrl/Cmd+T, W and Tab for tabs, and Ctrl/Cmd+R for a sync. A browser keeps those keys, so the web app binds Alt+1 to 4 and Alt+N instead, and `?` opens the list of shortcuts in both builds. Tab and sync keys have no web binding. The palette opens with Alt+K (Cmd+K on macOS) in both ([actions and input](actions-and-input.md#starting)).

### Ending at once

Opening the route the current tab already shows does nothing. Opening a route that another tab shows without a filter switches to that tab, so one screen is never open in two such tabs; the current tab keeps what it showed. In the web app this also applies to Back and Forward. Keyboard navigation, palette entries, and clicks with a modifier key open at once in the current tab ([actions and input](actions-and-input.md#starting)).

### Becoming extended

A plain click on a navigation target waits out the double-click window before the current tab changes. During that window nothing on screen changes.

### While extended

A second click on the same target inside the window cancels the wait and opens a new tab. A click on anything else ends the wait: the first target opens in the current tab first.

### Finishing

The tab shows the new screen. The screen it showed before is closed: anything that screen held only on screen (an unsent field, a scroll position) is gone, and screens that save on close (the page editor) save first. A note page left blank and never typed in is discarded when the user leaves it.

**Tabs.**

- A new tab opens at the end of the strip and becomes active. Ctrl+T (desktop app), the + button and the palette's "New tab" open one on the start page.
- Opening a task list with a filter in a new tab, when an open tab has the same route and a filter with the same keys (the values may differ), retargets that tab to the new filter and switches to it instead of opening another ([tabs](../shell/tabs.md)).
- Ctrl+W (desktop app), the tab's × button, a middle click on the tab, or Delete on a focused tab closes it. The tab to its left becomes active if the closed tab was active and last; otherwise the tab now in its place. Closing the only tab replaces it with Today.
- Ctrl+Tab and Ctrl+Shift+Tab (desktop app) move to the next and previous tab, wrapping around.
- Tabs can be dragged to reorder them and dropped into panes. See the tabs and panes documents.

**Saved layout.** The tabs, the active tab and the panes are saved as the member's own `layout` preference 400 ms after the last change, and sync like any preference, to the member's other devices only. On launch without a route, the saved active tab opens. A layout arriving from another device replaces this device's layout only when this device has no unsaved layout change and no pane or divider is being dragged.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ctrl, Cmd, Shift or Alt held on a click | Opens at once in the current tab. | No effect. |
| Double click | Opens in a new tab (preference on). | Cannot happen: the second click is what ends the wait. |
| "Double-click opens in a new tab" off | Every click opens at once in the current tab; double clicks open nothing more. | No effect. |
| "Start page" preference | New tabs, and launch with no saved layout, open on it (Today, Tasks, Calendar, Pages or Routines). | No effect. |
| Narrow window | One pane at a time, picked with a switcher in the top bar; dividers are hidden and the sidebar is a drawer ([narrow window](../shell/narrow-window.md)). | No effect. |
| Web app | Routes appear in the address bar; Back and Forward work in the current tab. Alt+1 to 4 and Alt+N replace the Ctrl/Cmd keys; no tab keys. | No effect. |
| Desktop app | A workspace folder gate appears for a workspace without a folder. | No effect. |
| Switch workspace | The other workspace's saved layout and active tab open once it loads. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the drawer in a narrow window; otherwise no effect. | No effect: the waiting open still runs. |
| Click outside | No effect. | The waiting open runs first, then the new click. |
| Navigate away | This is navigation. | The waiting open runs first, then the new navigation. |
| Switch workspace | All screens close; the new workspace's layout opens. | The waiting open may run against the new workspace's tab. Not confirmed. |
| Window hidden or closed | The layout is saved if its 400 ms delay has passed; a change in the last 400 ms may be lost. | Same. |
| Server unreachable | Screens open from this device's copy. | No effect. |
| Signed out | Returns to the sign-in gate. | Same. |
| Key unavailable | A locked note opens and says it cannot be read on this device. | No effect. |
| Changed elsewhere | A layout from another device replaces this one unless this device has an unsaved change. | Same. |
| Deleted elsewhere | A note opened by route that no longer exists shows "This page was deleted." | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Screens are the same for every role. Settings sections that need the owner are described in their own documents.

**Encryption.** Locked notes open to a message instead of their content. Routes and tab names never carry note text to the server, except the saved layout, which holds routes (ids), not titles.

**Offline and sync.** Every screen opens offline from this device's copy.

**Other devices and members.** The layout is the member's own preference: a layout change reaches the member's other devices signed in to the workspace, not other members' ([preferences](../settings/preferences.md)).

**History and undo.** Back and Forward buttons move through the routes opened in this window, in the web app and the desktop app. They sit beside the sidebar button, and first in the top bar of a narrow window without a touch screen. In a browser they follow the same history as the browser's own Back and Forward, and Back is off on the first screen after opening the app, signing in or switching workspace. There is no other navigation history.

In a browser, its own Back closes what is open on top first: a dialog, a sheet, a menu, the drawer, the header's search list, a phone's search or docked tray. One press closes one of them, and the screen and the address stay. Text that would be lost asks "Discard changes?" first, with "Discard" and "Keep editing". The next Back goes back, and Forward still works. Back held down to jump several entries closes everything that is open and goes to the chosen one, unless something asks first; then the jump is dropped. This also holds on the first screen, where the app is not left while something is open. With no page before the app, one more Back is then needed to leave it. A pane in full screen does not count as open on top.

**Containers.** Each workspace has its own layout and its own saved active tab.

**Archived and locked state.** An archived note opened by route opens; a removed one shows "This page was deleted."

**Workspace folder.** The layout is mirrored to `.aquamarine/layout.json` in the workspace folder.

**Publishing.** No interaction.

**Extensions.** Extension views have routes under `ext/` and open in tabs like any screen.

**AI and MCP.** The AI bar opens over the current screen and does not change the route.

**Notifications and webhooks.** A notification's link opens its route in the current tab.

**Preferences.** "Start page", "Double-click opens in a new tab", "Double-click speed", and the saved `layout`.

## Edge cases

- Closing the last tab leaves one tab on Today, not the start page.
- A saved layout that names a route that no longer exists opens Today in that tab.
- Screens other than the start-page candidates load on first visit, so the first visit to Routines, Focus or Settings may show an empty view briefly.

## Open questions and verification

- Closing the only tab opens Today rather than the start page. Looks unintended; confirm.
- Whether a waiting single-click open can land in the new workspace after a switch inside the 225 ms window is not confirmed.
- Kept tests: `clients/app/test/workspace.test.js` "opens, switches and closes tabs, reporting each change"; "opens the saved active tab when launched without a route"; "opens the other workspace's saved active tab after a switch and saves nothing into it"; `clients/app/test/app.test.tsx` gate and click tests, "binds Alt+1 to 4, Alt+N and ? in the web app, where the browser keeps Ctrl+digit", "sends the web app to the server's sign-in page on sign-out, set to come back to the same screen", "keeps the server's page address when it sets the route, so a reload finds the page"; `clients/app/test/shell_routes.test.tsx` "opens the Tasks list with its filter, again when asked for twice, and leaves the history". Contract case "site/web-app" (`crates/aquamarine-contract/tests/cases/site.rs`) covers the web app's route.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
