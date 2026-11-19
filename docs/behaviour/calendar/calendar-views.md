# Calendar views

## Summary

The Calendar screen (Ctrl+3) shows time as columns of days with a vertical hour axis. Events and scheduled tasks are drawn as blocks at their time. The user picks how many days to show (day, three days, week), moves backward and forward, and can fit the whole day into the pane. This document covers what the screen shows and how it changes. Making, editing and deleting events and scheduling tasks is in [calendar events](calendar-events.md).

The Calendar is a screen, so it opens in a tab or a pane like any other ([navigation](../foundations/navigation.md)).

## The simple case

The user presses Ctrl+3. The week they are in shows as seven columns with today marked and a line at the current time. They click "Today" to come back after browsing, click the arrows to move a week at a time, and choose "Week" or "Day" in the view switch to change how many days show.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Shown: screen opens
    Shown --> Loading: view, day or range changes
    Loading --> Shown: server answers
    Loading --> Shown: server unreachable (built from this device)
    Shown --> Shown: Fit day on or off
```

### Starting

The screen opens on today, in the mode that was last used on this device in this session (day, three days or week). The first time, it opens in week mode. If the pane is too narrow for the chosen mode, fewer days are shown: each day column needs about 80 px plus a 48 px hour gutter, and the screen drops from week to three days to one day until the columns fit. The chosen mode is kept; widening the pane brings the columns back.

The toolbar has "Today", back and forward arrows, the view switch, and a "Calendar actions" menu with "Fit day", "Autoplan", "Focus" and "New event" ([calendar events](calendar-events.md)).

### Ending at once

Opening the route that is already shown does nothing. Clicking "Today" when today is already in range only scrolls back to the current time.

### Becoming extended

Moving the arrows, "Today", or the view switch asks for events and tasks for the new range. The previous blocks stay on screen with a "Loading" state until the answer arrives.

### While extended

- The range asked for is at most 31 days. A longer range is cut by the server.
- Blocks are drawn on quarter-hour rows. Blocks that overlap share the width in lanes; short blocks are widened so their title is readable, and a free strip is left on the right so a new block can still be started there.
- The visible hours cover the workday set in preferences, widened to include any block outside it.
- A line marks the current time, only when it falls inside the rows shown.
- Weeks start on the workspace's week start preference.

### Finishing

The new range is shown. Each answer replaces what was drawn before. Ranges fetched are kept on this device; the last 12 are used when the server cannot be reached ([records and sync](../foundations/records-and-sync.md)).

"Fit day" is a switch in the "Calendar actions" menu (tip: "Fit the whole day in the pane"). On, the hour rows shrink so the whole visible day fits without scrolling. The choice is stored on this device only.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Day, three days, week | Number of columns. | Switching asks for the new range. |
| Pane too narrow | Fewer columns than chosen. | Resizing changes the count live. |
| "Fit day" on | Rows shrink to fit the pane. | Toggle applies at once. |
| Workday and week start preferences | Set the visible hours and the first column. | No effect on a screen already open until the preference arrives. |
| Encrypted calendar, key on this device | Sealed event titles show in plain. | No effect. |
| Encrypted calendar, no key | Sealed events show as locked ([locked records](../encryption/locked-records.md)). Not confirmed how they are drawn. | No effect. |
| Narrow window | Same, in the main view. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes an open event sheet ([calendar events](calendar-events.md)); otherwise no effect. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | The screen closes. Mode is remembered; "Fit day" is stored. The range and scroll position are not. | Same; the answer is dropped. |
| Switch workspace | The screen is rebuilt for the other workspace. | Same. |
| Window hidden or closed | No effect. | No effect. |
| Server unreachable | The calendar is built from the last fetched ranges and this device's tasks, with writes still waiting laid over it. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Locked events cannot show their text. | Same. |
| Changed elsewhere | Events and tasks changed elsewhere appear after the next sync (30 s or when the window is visible). | Same. |
| Deleted elsewhere | The block disappears. | Same. |
| Input changes | No effect. | No effect. |

After an interrupt the user is left on the same range, or on the screen they went to.

## Interactions with other systems

**Permissions.** Reading needs the calendar and tasks scopes for a token. Every member sees the same calendar.

**Encryption.** An encrypted calendar's events are decrypted on this device to be drawn. See [locked records](../encryption/locked-records.md) and the [privacy model](../../privacy-model.md).

**Offline and sync.** See Cancel and interrupt. A range never fetched on this device shows only tasks that have a time.

**Other devices and members.** Changes arrive through the change feed.

**History and undo.** No interaction.

**Containers.** Each workspace has its own calendar.

**Archived and locked state.** Locked events: see Encryption.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension records with a date can show as blocks; clicking one opens its record ([calendar events](calendar-events.md)).

**AI and MCP.** No interaction on the screen. The AI can propose events ([proposed actions](../ai/proposed-actions.md)).

**Notifications and webhooks.** No interaction.

**Preferences.** Workday hours, week start, and the local "Fit day" setting.

## Edge cases

- A block outside the workday widens the visible hours, so the axis can start before and end after the workday.
- Every block is drawn at least 18 px tall. Blocks sit side by side when their drawn heights overlap, so two back-to-back 5-minute blocks share the width. A block shorter than two lines or narrower than about 90 px shows only its title; its time stays in the hover title and the label read by screen readers. The time shown is always the real one.
- A range longer than 31 days returns only the first 31 days. The screen never asks for more.
- The mode is a module variable: it survives closing and reopening the screen but not reloading the app. Not confirmed on the desktop app across restarts.

## Open questions and verification

- Not confirmed: how events that cannot be decrypted are drawn.
- Not confirmed: whether the README's claim that events can be moved or resized by dragging is intended. The code only lets tasks be dragged onto the calendar; events cannot be moved or resized by drag ([calendar events](calendar-events.md)).
- Kept tests (`clients/app/test/calendar.test.ts`): "puts overlapping blocks in lanes and leaves separate ones full width"; "reuses a lane once the block in it has ended"; "draws short blocks at a readable height and puts them side by side when that height would reach the next block"; "sizes a block from its time, widens short ones to be readable and leaves a free strip on the right"; "places the current time only inside the rows shown"; "widens the visible hours to cover blocks outside the workday"; "finds the week start by the workspace's week start preference". Server: `test/integration/api_test.rb` "calendar returns events and tasks per day for a range".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
