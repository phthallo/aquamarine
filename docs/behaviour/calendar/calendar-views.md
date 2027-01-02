# Calendar views

## Summary

The Calendar screen (Alt+2 in the web app, Mod+2 in the desktop app) shows time as columns of days with a vertical hour axis. Events and scheduled tasks are drawn as blocks at their time. An event block is filled, with a bar down its left edge, in its feed's or first coloured tag's colour (blue when it has none). A task block is outlined in its project's colour, else its first coloured tag's (grey when it has none), and starts with a tick that marks it done without opening it; the rest of the block opens the task. Tasks in the all-day row look and tick the same way. Tasks that are due that day, except one whose time is on that day, and all-day events, sit in a row above the hours. A task planned for another day so shows twice: at its time, and on the day it is due. Each item takes one line, cut short with "…" when it is long. A day shows at most three: all-day events first, then proposed all-day events, then due tasks. When a day has more, a "+N more" button sits under the three (its screen-reader name is "N more all-day items on <day>"); it opens a list of all of that day's all-day items under the day's date. Clicking an item there opens it as in the row. The row is as tall as its fullest day, for every day. The user picks how many days to show (day, three days, week), moves backward and forward, fits the whole day into the pane, and can show the calendar in another timezone. This document covers what the screen shows and how it changes. Making, editing and deleting events and scheduling tasks is in [calendar events](calendar-events.md).

The Calendar is a screen, so it opens in a tab or a pane like any other ([navigation](../foundations/navigation.md)).

## The simple case

The user presses Alt+2. The week they are in shows as seven columns with today marked and a line at the current time. They click "Today" to come back after browsing, click "Previous week" or "Next week" to move a week at a time, and choose "Week", "3 days" or "Day" in the "View" switch to change how many days show.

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

The header shows the range, which takes the room that is left (the full date in day mode; without the year in a compact pane, and wherever the title beside the actions would otherwise push them onto a second row, such as an 1180 px tablet), and a chip "Shown in <timezone>" when a timezone was picked for this calendar. Then come the "View" switch (Day, 3 days, Week), a "View" menu (tooltip "View options") with the check item "Fit day in pane" and "Timezone: <zone>", the day, "3 days" or week stepper ("Previous week", "Today", "Next week"), and the header actions "Autoplan", "Focus", "Weekly note", "Calendars" and "New event" ([calendar events](calendar-events.md)). "Weekly note" folds into "More actions" at the same widths as "Calendars"; it opens the weekly note of the week holding the first day shown ([daily note](../notes/daily-note.md#weekly-notes)). Each day's head shows a small note button in its corner when an active note titled with that day's date exists on this device (a template by that title does not count); it is labelled "Daily note for <full date>" and opens the note. A day without a daily note shows nothing there. In a compact pane "Today" and the view modes move into the "View" menu ("Go to today"), and as the pane narrows "Autoplan", "Focus" and "Calendars" fold into a "More actions" menu. At every width the arrows come before "More actions" and "New event", so "⋯" and "+" are at the right end.
"Timezone: <zone>" opens a "Timezone" dialog ("The timezone this calendar is shown in, on this device.") with a picker and, once another zone is picked, "Use the workspace timezone (<zone>)". The choice is kept on this device only (`calendar_zone`) and follows the device, for travel. Without a choice the calendar uses the workspace's timezone, or the device's if that is not set. Days, hours, the current-time line and new events use the zone shown. So does a question asked from this screen: the times in the changes that the assistant proposes are times in that zone, and a new event that it proposes is saved in it. A reply sent from this screen uses the zone shown then, also in a conversation that started on another screen or in another zone; one sent from elsewhere keeps the zone of the conversation's first message. What earlier messages proposed keeps its times. An event that it moves keeps its own zone. The repeat days, last day and skipped days of a repeating event are days in the event's own timezone: the assistant reads them so and they are saved as it names them ([calendar events](calendar-events.md)). An all-day event is on the days named, whatever the zone, also when the event moved is itself still a proposal.

"Calendars" opens a "Calendars" dialog that lists the connected calendar providers, each with its status ("Synced <time>.", "Not synced yet.", an error) and, for the owner and admins, "Sync now" once connected; "Not connected" or "Not set up on this server" otherwise, with a link to "Settings, Integrations" to connect or disconnect. "Sync now" shows the note "Sync started" ([integrations](../external/integrations.md)).

"Focus" starts a focus session on the task scheduled now and opens Focus, or opens Focus to pick a task when none is ([focus sessions](../focus/focus-sessions.md)). "Autoplan" draws a preview of the days shown: dashed blocks over the calendar and a bar "Autoplan preview" with a count ("<n> blocks", "<k> of <n> blocks", or "No task fits the free time"), "<n> left for later", "Cancel" and an add button. Clicking a dashed block takes it out of the plan or puts it back. Escape, "Cancel" or showing other days drops the preview ([autoplan](../tasks/autoplan.md)).

### Ending at once

Opening the route that is already shown does nothing. Clicking "Today" when today is already in range only scrolls back to the current time.

### Becoming extended

Moving the arrows, "Today", or the view switch asks for events and tasks for the new range. The previous blocks stay on screen until the answer arrives. The first time, before any answer, the screen shows "Loading", or the error with "Try again".

### While extended

- The range asked for is at most 31 days. A longer range is cut by the server.
- Blocks are drawn on quarter-hour rows. Blocks that overlap share the width in lanes; short blocks are widened so their title is readable, and a free strip is left on the right so a new block can still be started there. Overlapping blocks that don't fit side by side are behind a "+N" button, which opens a list of them. When the calendar refreshes, an open "+N" or "+N more" list stays open, and a block that didn't change keeps the keyboard focus.
- The visible hours cover the workday set in preferences, widened to include any block outside it and, when today is among the days shown, the current hour.
- **Keys.** The blocks are one Tab stop: the one last focused, or the first. Up and Down go to the block before or after it on that day, all-day items first and then by time. Left and Right go to the block nearest in time on the next day that has any. Home and End go to the day's first and last. "+N" is a stop at its time, and Enter opens its list. On an e-ink display only the blocks of the hours shown are stops. Enter opens the block; a task's tick and a proposal's buttons are not stops of their own, except on a proposed all-day event. During a drag the keys are the drag's ([drag and drop](../foundations/drag-and-drop.md)).
- A line marks the current time on today's column. It passes under the blocks, and its dot stays over them.
- A block with room for one line shows its time after the title, or the title alone when it is under 140 px wide.
- Weeks start on the workspace's week start preference.

### Finishing

The new range is shown. Each answer replaces what was drawn before. Ranges fetched are kept on this device; the last 12 are used when the server cannot be reached ([records and sync](../foundations/records-and-sync.md)).

"Fit day in pane" is on by default. On, the hour rows shrink so the whole visible day fits without scrolling; an hour never shrinks below 8 px, and when hours are too short to label they merge into rows of 2, 3, 4 or 6 hours. The choice is stored on this device only (`calendar_fit_day`).

In week view the "View" menu also has the check item "Week starts on the day shown", off by default. On, the week is the seven days from the day shown instead of the calendar week, so "Today" shows today and the six days after it, and the stepper moves seven days at a time. The choice is stored on this device only (`calendar_rolling_week`).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Day, three days, week | Number of columns. | Switching asks for the new range. |
| Pane too narrow | Fewer columns than chosen. | Resizing changes the count live. |
| "Fit day in pane" on (default) | Rows shrink to fit the pane. | Toggle applies at once. |
| Another timezone picked | The calendar draws and fetches days in that zone. | The picker applies at once. |
| Compact pane | "Today" and the view modes are in the "View" menu. | Resizing moves them. |
| Workday and week start preferences | Set the visible hours and the first column. | No effect on a screen already open until the preference arrives. |
| Encrypted calendar, key on this device | Sealed event titles show in plain. | No effect. |
| Encrypted calendar, no key | Sealed events show as locked ([locked records](../encryption/locked-records.md)). Not confirmed how they are drawn. | No effect. |
| Narrow window | Same, in the main view. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes an open event sheet ([calendar events](calendar-events.md)) or an Autoplan preview, after any open AI card; otherwise no effect. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | The screen closes. Mode is remembered; "Fit day in pane" and the timezone are stored. The range and scroll position are not. | Same; the answer is dropped. |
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

**History and undo.** No interaction, except that dropping a task on a slot can be undone ([drag tasks](../tasks/drag-tasks.md)).

**Containers.** Each workspace has its own calendar.

**Archived and locked state.** Locked events: see Encryption.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension records with a date can show as blocks; clicking one opens its record ([calendar events](calendar-events.md)).

**AI and MCP.** The AI's proposed events and moves show as dashed blocks with accept and skip buttons, which always show and never cover the title or the time. A block with no room for them has none, and a press on it opens them with the whole title. The event a proposal moves or deletes is struck through where it is now. For one [moved date](../ai/proposed-actions.md) of a repeating event, only that date is. A proposed event that repeats is drawn on each day it falls on, and accepting or dismissing any of those blocks decides the whole event. When an answer has more than one proposal, a bar over the bottom of the grid decides them together, and the grid doesn't move when it appears. Its buttons decide only the changes of the newest answer ("Add 2", "Dismiss"). Its label opens a list of the changes, each with its day, time and how it repeats. When proposals of earlier answers still wait, the bar says how many ("1 more from earlier"), its buttons leave those alone, and its list shows the others under "From earlier", each with its own buttons. An event of the days shown whose buttons show nowhere on the screen, because its block is too small or it is behind "+2 more", has a row with its own buttons on the bar ([proposed actions](../ai/proposed-actions.md)).

**Notifications and webhooks.** No interaction.

**Preferences.** Workday hours, week start, "Timezone", and the local "Fit day in pane" and calendar timezone settings.

## Edge cases

- A block outside the workday widens the visible hours, so the axis can start before and end after the workday.
- A task with [several times](../tasks/task-editor.md#several-times) has a block for each, which reads "14:00, 2 of 3". Dragging or ticking a block changes that time only.
- Every block is drawn at least 18 px tall. Blocks sit side by side when their drawn heights overlap, so two back-to-back 5-minute blocks share the width. A block whose 18 px would run past the end of the hours shown is moved up to end there, and so is the start of an event that goes on past midnight; its lane is the one of where it is drawn. On a touch screen a block is drawn 44 px tall where there is room, but no lower than the start of the next one or the end of the day, and blocks sit side by side only when their times overlap; one too short for a line of its text counts as long as that line is high, and is moved up if it would run past the end of the hours shown, so its title is always whole. With the e-ink look a block is drawn in the same way with any pointer, and 48 px tall. A task cut short by the next one has no tick to press: a tap opens it. A block shorter than two lines or narrower than about 90 px shows only its title; its time stays in the hover title and the label read by screen readers. The time shown is always the real one.
- A range longer than 31 days returns only the first 31 days. The screen never asks for more. The .ics export in Settings and the dates behind Needs you cards need more, so the app asks for those in parts.
- The mode is a module variable: it survives closing and reopening the screen but not reloading the app. Not confirmed on the desktop app across restarts.

## Open questions and verification

- Not confirmed: how events that cannot be decrypted are drawn.
- Kept tests (`clients/app/test/calendar.test.ts`): "puts overlapping blocks in lanes and leaves separate ones full width"; "draws a short block late in the day up against the end of the column, beside the one it then overlaps"; "widens the visible hours to cover blocks outside the workday"; "widens the visible hours to the current hour %s" (late at night, early in the morning, inside the workday, in the zone shown); "places clicks, blocks, the current time and a parsed date on the wall clock of the zone shown"; "finds the week start by the workspace's week start preference". Server contract cases `calendar/show-range` and `calendar/all-day-zones`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
