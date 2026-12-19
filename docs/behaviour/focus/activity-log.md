# Activity log

## Summary

The activity log records which app has the active window on a computer, while the person has turned it on. It runs in the desktop app only, is off by default, and is kept in the app's data folder on that computer. It never goes to the server, another device, an extension or a model. Today shows the time per app so far today, and a finished focus session shows the apps used during it.

## The simple case

The user opens Settings › Workday. Under "Activity log", "Record the active window on this computer" reads "Off", with "Not synced or sent anywhere." under it. They pick "Apps". The app checks the active window every 15 seconds from then on, including while the window is closed to the tray. At 11:00 Today's timeline starts with a line "On this computer · 2 h 10 min" at the time of the first recorded window. Clicking it opens a list: "Code 1 h 30 min", "Firefox 40 min". After a 40-minute focus session, its card under "Recent" reads "Done after 40:12" and under it "Code 32 min, Firefox 8 min".

## The interaction, event by event

### Turning it on and off

"Record the active window on this computer" is a select with three values:

| Value | What is kept |
|---|---|
| Off (default) | Nothing new. What was kept stays until cleared. |
| Apps | The app's name (the window class on Linux, the process name on macOS) with start and end times. |
| Apps and window titles | The same, plus the window title. |

Going from "Apps and window titles" to another value asks "Delete the window titles kept so far?" ("The time per app stays.", "Delete titles"). Confirming deletes every kept title from the file; cancelling leaves the select as it was.

"Clear activity log" shows below the select while anything is kept. It asks "Clear the activity log?" ("Deletes every app and window title kept on this computer.", "Clear") and deletes the file. There is no undo.

The switch is stored on the computer, not in the synced preferences, so turning it on on one computer never starts recording on another. The log belongs to the account that turned it on. Another account signed in to the same app sees the select as "Off" and nothing on Today or Focus. If that account turns it on, the earlier account's log is deleted first.

Where the desktop gives no way to read the active window, the hint reads "Not available on this desktop." and the select is disabled while it is "Off".

### Recording

Every 15 seconds the app reads the active window, outside the webview, so recording goes on while the window is hidden in the tray:

- **Linux, Hyprland:** the compositor's socket (`activewindow`). A focused lock screen (`hyprlock`) or an empty workspace counts as away.
- **Linux, X11 sessions:** `xprop` on the root window's `_NET_ACTIVE_WINDOW`. Needs `xprop` installed.
- **macOS:** the frontmost app's name, through System Events. Titles are not read there (they need the Accessibility permission).
- **Windows, GNOME and KDE on Wayland, others:** not available.

A sample with the same app (and title, when titles are kept) as the last one stretches the current span. A different window ends it and starts a new one. Nothing is recorded while the person is away: on Linux when logind's `LockedHint` or `IdleHint` is set for the session, on macOS after 5 minutes without input. A sample more than 45 seconds after the last one (after a suspend) ends the span at the last sample, so sleep is not counted. Where the desktop sets neither hint, time away from the computer counts toward the last window.

Spans older than 30 days are deleted at start-up and once a day. The open span is written down every minute, so a crash loses at most a minute.

### Today

On today's timeline, the first row is "On this computer · <total>" at the time of the first span today, when at least one app had a minute or more. It reads again every minute. Clicking it opens the apps, most time first; apps under a minute are left out. With titles kept, each app lists its three longest titles under it. Other days show no activity line.

### Focus sessions

A finished session's card (`focus/<id>`, opened from a row under "Recent") shows up to three apps used between its start and end, most time first, under "<Done|Stopped|Paused> after <time>".

## Modifiers

| Variant | Effect |
|---|---|
| Web app and Android app | No setting, no Today line, nothing on the focus card. |
| Another account on the same computer | Sees "Off" and no activity. |
| Encrypted workspace | No effect: the log is not workspace data. |
| Workspace switch | The same log shows in every workspace of the account. |
| Signed out | Recording goes on; nothing shows until the same account signs in. |

## Cancel and interrupt

| Event | Effect |
|---|---|
| App quit or crash | The open span is kept as of its last checkpoint. |
| Computer asleep | The span ends at the last sample before sleep. |
| Screen locked | Recording pauses where the desktop sets `LockedHint` (Linux) or after 5 minutes idle (macOS). |
| Setting turned off | The open span is closed; nothing more is recorded. |

## Interactions with other systems

**Privacy.** The log is two files in the app data folder (`activity/log.jsonl`, `activity/open.json`) and a settings file, created readable by this user only. No request, sync entry, crash report, export, workspace folder file or AI context includes it. See [privacy model](../../privacy-model.md#5-paths-where-plaintext-reaches-the-server-or-a-third-party).

**Proactive agents.** `activeMinutesByHour` in `clients/app/src/activity_log.ts` gives active minutes per hour of the day in the workspace's zone, without app names or titles, for "Best hours" (G26). It answers an empty list, never an error, on the web, with the log off or empty, or when the log can't be read.

**Permissions.** The Tauri capability `activity` lets only the main window call the four commands.

## Design choice

Three options were drawn for Today: a folded line at the top of the timeline, a row per app among the done tasks, and a stacked bar in the tray. The folded line won. It keeps the user's tasks and events as the timeline's content and the activity one quiet line, like the "Earlier" line; rows per app would outnumber the tasks on most days, and a bar needs a legend and colours that carry meaning alone.

The switch is per computer rather than a member preference: a synced preference would start recording on every desktop the member signs in to. Titles are a separate value because they can name private documents.

## Open questions and verification

- **Not confirmed:** whether hypridle sets logind's `IdleHint`; without it, idle time on Hyprland counts as the last window.
- **Not built:** Windows, and Wayland desktops other than Hyprland.
- Kept tests: `clients/app/test/activity_log.test.ts` "cuts spans to the range and sums minutes per app, with its top titles"; "counts active minutes per hour in the workspace's zone, split at the hour". `clients/app/src-tauri/src/activity.rs` tests: span merging, gaps and away, titles, 30-day retention, file mode 0600 and clearing.
