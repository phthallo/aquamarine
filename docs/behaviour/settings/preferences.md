# Preferences

## Summary

Preferences are the workspace's choices about how the app looks, how clicks behave, when the workday is, what is emailed and whether Ask is on. They are edited on the Settings screen, in the tabs "Appearance", "General", "Notifications" and "AI". Every control saves the moment it is changed; there is no Save button. The change shows at once and is sent to the server in the background ([records and sync](../foundations/records-and-sync.md)).

This document also owns the Settings screen itself: its eleven tabs and how they are reached. The other settings documents link here for that. The "Theme" tab is in [theme](theme.md), "Tags" in [tags](tags.md), "AI" also holds the key row in [ask key](ask-key.md), "Account" in [passkeys and devices](passkeys-and-devices.md), "Integrations" in [connections](connections.md) and [webhooks](webhooks.md), and "Workspace" in [members](members.md) and the start documents ([workspaces](../start/workspaces.md), [sign out](../start/sign-out.md)).

Preferences belong to the workspace, not to the person. Every member of a workspace reads and writes the same set, on every device. That includes the theme, the start page, the task view, the click settings, the pane layout and the Today dashboard. One member changing "Density" changes it for all of them within 30 seconds. Any member can change any preference.

Settings is reached from the sidebar's gear, the palette ("Settings", and "Settings: Appearance" and so on for each tab), or the route `settings` and `settings/<tab>`. It works offline, because preferences are saved on this device first.

## The simple case

The user opens Settings and clicks the "Workday" tab. They change "Focus length" from 25 to 40 and press Tab. The field keeps 40, and the change is queued and sent in the background. Nothing else on the screen changes and no note shows. The next focus session they start without a length runs 40 minutes. They click the "Tue" box under "Days"; it ticks at once and the same save happens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Shown
    Shown --> Dirty: type in a text, number, time or CSS field
    Dirty --> Shown: focus leaves or Enter (commit)
    Shown --> Shown: click a segment, option, swatch or box (commit at once)
    Shown --> Shown: choose in a drop-down (commit at once)
    Shown --> Reverted: server refuses the write
    Reverted --> Shown: control goes back, error note
```

### Starting

The user opens Settings. It opens on the tab named in the route (`settings/general` opens "General"; names are matched without regard to case). The old routes `settings/preferences` and `settings/workday` open "General", and `settings/search-answers` opens "AI". With no tab in the route it opens on the tab last used since the app started, or "Appearance" the first time. Clicking a tab changes the panel but not the route.

The tab list is a vertical set of tabs. Down or Right moves to the next tab, Up or Left to the previous, and both wrap around.

The eleven tabs sit under three headings: "You" ("Appearance", "Theme", "General", "Notifications", "AI"), "Workspace" ("Workspace", "Tags", "Integrations", "Data") and "Account" ("Account", "About"). In a narrow window each heading starts a line of its tabs.

### Ending at once

Opening a field and leaving it with the same value sends nothing. Clicking the segment that is already chosen sends the same value again; the server accepts it and nothing changes.

### Becoming extended

A segment, drop-down, tick box, colour swatch or day box commits the instant it is used, so there is no extended phase. A text, number, time or CSS field becomes dirty with its first change. Nothing is sent until it commits. The setting keeps its old value everywhere else until then.

### While extended

Typing edits the field. The browser's own limits apply to number fields (the arrows stop at the minimum and maximum), but typing a value outside the range is allowed. The field takes the keyboard, so single-letter shortcuts do not act.

### Finishing

A text, number, time or CSS field commits when focus leaves it or, for a single-line field, on Enter. All controls then do the same:

1. The new value shows on this device at once, in every screen that reads it.
2. One write is queued. A burst of changes folds into the one write still waiting, so dragging or retyping does not send one request each ([records and sync](../foundations/records-and-sync.md)).
3. When the server accepts it, nothing visible changes.
4. When the server refuses it, the control goes back to the server's value and an error note shows the reason for 6 seconds. A refusal drops the whole waiting write, so other changes folded into it are reverted too.

The server refuses a write with a value outside the lists and ranges below. A number field cleared and left becomes 0, which the server refuses for every number setting except "Break length". The browser's min and max are not enforced on typing.

### The fields

Defaults are the server's. A new workspace may differ where onboarding set a value ([profile and onboarding](../start/profile-and-onboarding.md)).

**Appearance tab.** "Theme" and "Accent" have no control here: the theme is set by the presets on the Theme tab and the accent by its colour overrides ([theme](theme.md)). "Custom CSS" and its extension switch are on the Theme tab too.

| Label | Control | Choices | Default | What it changes |
|---|---|---|---|---|
| Font | Segments | Sans, Serif, Mono | Sans | The app's font family. |
| Density | Segments | Comfortable, Compact | Comfortable | Row and control spacing. |
| Panels | Segments | Flush, Rounded | Flush | Hint: "Rounded draws the sidebar and each pane as a separate panel with rounded corners." |
| Widgets | Segments | Separate panes, Inside the main panel | Separate panes | Inside the main panel keeps the same panes, dividers and drag-to-tile, but draws them on the main panel's background with no borders, gaps or header fills between them, so the widgets read as part of the main panel. Below 768px the panes are shown one at a time either way. The saved layout is the same in both modes. |
| Start page | Drop-down | Today, Tasks, Calendar, Pages, Routines | Today | The screen a new tab opens on (Ctrl+T, "+", the palette's "New tab") and the screen at launch when no layout is saved ([navigation](../foundations/navigation.md)). |
| Task view | Drop-down | List, Kanban, Grid, Planner, Skyline, Stream, Workload, Matrix, Calendar | List | The view the main Tasks screen opens in. Choosing a different view on that screen also writes this setting, so the last view picked there becomes the new default for the workspace. |

**General tab.** The workday fields come first, then the click fields.

| Label | Control | Range | Default | What it changes |
|---|---|---|---|---|
| Start | Time | any time | 09:00 | The start of the working day: where the calendar's day view scrolls to, and where the planner starts placing tasks. |
| End | Time | any time | 17:00 | The end of the day for the planner. Also the hour the daily report email is sent in (see below). |
| Days | Boxes "Mon" to "Sun" | any set | Monday to Friday | The days that count as work days in the week report. |
| Timezone | Drop-down | the browser's zone list, with "UTC" and the current zone added if missing | UTC | The time zone of the workspace on the server: the planner, reports and the hour emails are sent in. Underscores are shown as spaces. |
| Clock | Segments | 24-hour, 12-hour | 24-hour | How times are written, for example on the calendar. |
| Dates | Drop-down | 4 Nov 2026, Nov 4 2026, 04/11/2026, 11/04/2026, 2026-11-04 | 4 Nov 2026 | How dates are written. The choices are fixed examples, not today's date. |
| Week starts | Segments | Monday, Sunday | Monday | The first day of calendar weeks and of the week report. |
| Focus length | Number, "min" | 5 to 240 | 25 | The length of a focus session started without a length, when the task has none. |
| Break length | Number, "min" | 0 to 60 | 5 | No reader found. See Open questions. |
| Default task length | Number, "min" | 5 to 240 | 30 | The length counted for a task that has none, in the planner and in Today's planned time. |
| Show the inbox count on Today until it is empty | Tick box | on or off | off | No reader found. See Open questions. |
| Double-click opens in a new tab | Tick box | on or off | on | Hint: "A single click then waits a moment before it opens." The rules are in [actions and input](../foundations/actions-and-input.md#starting). |
| Double-click speed | Number, "ms" | 150 to 800 | 225 | How long a single click waits for a second one. |

**Notifications tab.**

| Label | Control | Range | Default | What it changes |
|---|---|---|---|---|
| Email tomorrow's plan at the end of the workday | Tick box | on or off | off | Sends the daily report email to every member, once, in the hour that "End" falls in. The email lists the day's finished tasks and focus minutes. See Open questions. |
| Email the weekly report on Sunday | Tick box | on or off | on | Sends the weekly report email to every member on Sunday in the 18:00 hour, workspace time. |
| Remind me when a routine has to start to finish on time | Tick box | on or off | on | A notification "<routine>: start now to finish by HH:MM" when a routine with a finish-by time is due today and its predicted start arrives. |
| Halfway cue during routine steps | Tick box | on or off | on | No reader found. Each routine has its own "Halfway cue" box. See Open questions. |
| Sync integrations every | Number, "min" | 5 to 120 | 15 | How long the server waits before polling a connected provider again ([connections](connections.md)). |

**AI tab, "Search answers" section.** Below the AI settings: "Answer questions about this workspace with Claude" (tick box, default off), "Model" (text, default `claude-opus-5-5`; letters, digits, `.`, `_` and `-` only, at most 80 characters), then the key row in [ask key](ask-key.md). Ask works only when the box is ticked and a key is saved ([ask](../search/ask.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Keyboard or pointer | Arrow keys on a segment group do not move between segments; Tab and Space or Enter do. Accent swatches are not on this screen. | No effect. |
| Dragging a colour or number spinner | Each step commits as it is made; steps fold into the waiting write. | No effect. |
| Narrow window | Same screen; the tab list is above or beside the panel as the layout allows. Not confirmed. | No effect. |
| Web app | Same. | No effect. |
| Desktop app | Same. The "Workspace" tab shows the folder row; the other tabs do not differ. | No effect. |
| Encrypted workspace | Same. Preferences are not encrypted. | No effect. |
| Member, owner or admin | Same for all. No preference is limited to the owner. | No effect. |
| Token scope | A token needs `write:settings` to change preferences and `read:workspace` to read them. | No effect. |
| A preference write still queued | The control shows the queued value, not the server's. | A server answer in between does not undo it. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | The Settings screen does not handle Escape. A menu or drop-down that is open closes. | A dirty field is not reverted by Escape; its text stays and commits when focus leaves. |
| Click outside | No effect. | Commits the field (it loses focus). |
| Navigate away | By click: focus leaves first, as Click outside. By keyboard shortcut while a field has focus: the screen closes with the field. Whether the text commits is not confirmed. | Same. |
| Switch workspace | The screen is rebuilt for the other workspace. | The typed text is lost. A change already committed but still queued is also lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | Hiding the window moves focus out of the field and commits it. Closing or reloading loses typed text; a committed change still queued is kept on this device and sent next time. |
| Server unreachable | No effect. | Commit works; the change shows, waits in the outbox and is sent when the server is back. |
| Signed out | The app returns to sign-in. | The text is lost; a queued change is lost. |
| Key unavailable | Cannot happen. Preferences are not encrypted. | Cannot happen. |
| Changed elsewhere | The control shows the new value after the next sync. A change still queued on this device keeps this device's value until it is answered. | The control may be redrawn with the other value while the user is typing. Not confirmed. |
| Deleted elsewhere | Cannot happen for preferences. If the workspace itself is deleted by its owner, the next sync fails. What the user sees is not confirmed. | Same. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Settings screen, or the screen they went to, with each setting either at its old or its new value.

## Interactions with other systems

**Permissions.** There is no role check: every member can change every preference. The server checks that a token has `write:settings`.

**Encryption.** No interaction. Preferences, including the theme and the custom CSS, are stored readable by the server.

**Offline and sync.** Changes are saved on this device, queued and sent when the server is reachable. A preference changed on another device arrives through the change feed, which causes the settings to be read again. Queued preference changes are laid over the server's values until sent, so a control does not flicker back ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** All members and all of the person's devices share these values. The last write wins; there is no conflict check.

**History and undo.** No undo and no history. To go back, the user sets the old value again.

**Containers.** Preferences belong to the workspace. A new workspace starts with the defaults above. Switching workspace shows the other workspace's values.

**Archived and locked state.** No interaction.

**Workspace folder.** On the desktop app the appearance settings (theme, accent, font, density, panels, colour overrides, preset, saved themes, clock, week start, start page), the layout and the custom CSS are written into the workspace folder's `.aquamarine` folder after every sync. Edits made to those files are not read back.

**Publishing.** No interaction.

**Extensions.** Extensions can read the workspace's time zone. Font, density, panels and the theme apply to extension views and widgets; custom CSS applies only if the Theme tab's switch is on ([theme](theme.md)).

**AI and MCP.** The "Model" and tick box under "Search answers" are what the Ask page uses. An MCP client with `write:settings` can change any preference.

**Notifications and webhooks.** The three emails and the routine reminder are switched here. Changing a preference writes to the change feed so other devices read it; no webhook fires for it.

**Preferences.** This document is the preferences.

## Edge cases

- **Timezone not on the server's list.** The drop-down lists the browser's time zones. A zone the server does not know is refused, the drop-down goes back, and an error note shows. Not confirmed for any particular zone.
- **Workday end with minutes.** The daily report goes out in the hour of "End": with "17:30" it is sent from 17:00, before the workday ends.
- **Two members, two opinions.** Because the values are shared, the last member to change a setting decides it for the others, who see it change on their next sync.
- **Task view.** Switching view on the Tasks screen writes the "Task view" setting, so the Settings drop-down shows the last view used.
- **Number fields.** The minimum and maximum are hints for the arrows only. Typing 3 into "Focus length" shows 3, then the server refuses it, the field returns to its old value and an error note shows.
- **An empty time field.** Clearing "Start" sends an empty value; the server refuses it and the field returns to the old time.

## Open questions and verification

- **Looks like a bug: three settings do nothing.** "Break length", "Show the inbox count on Today until it is empty" and "Halfway cue during routine steps" are saved but nothing in the client or the server reads them. Today always shows the inbox count; each routine's own "Halfway cue" box decides its cue; no break is timed. Expected: either they act or they are not shown.
- **Looks like a bug: "Email tomorrow's plan" sends today's summary.** The daily email's subject and body list the day's finished tasks and focus minutes. The tomorrow's plan is only posted to Slack. Expected: the label matches the email.
- **Looks like a bug: the report hour ignores minutes.** The daily email goes out at the hour of "End", so an End of 17:30 sends at 17:00.
- **Looks like a bug: emails go to every member.** The two report emails are workspace settings and are sent to all members; a member cannot switch them off for themselves.
- **Looks like a bug: no role check on preferences.** Any member can change the workspace's theme, layout and click settings for everyone. `app/controllers/api/v1/me_controller.rb` has no check. Product question: whether look and layout should be per person.
- The code stores `layout` in the workspace's preferences (`app/models/account/preferences.rb`), so members share one layout. [Navigation](../foundations/navigation.md) now says so.
- **Not confirmed:** whether a field being typed in is redrawn by a change arriving from the feed; the narrow-window arrangement of the tab list; what the user sees when the workspace is deleted while Settings is open.
- Kept tests: `clients/app/test/settings.test.tsx` "shows every preference on its group's tab"; "opens on the tab named in the route"; "saves a change as soon as it is made". Server: `test/models/account_preferences_test.rb` "defaults apply until a value is written"; "values are cast and saved in the preferences column"; "unknown choices are rejected"; "work window uses the workspace time zone". `test/clients/preference_fields_test.rb` "the extension carries the same preference fields as the shared module"; "every preference has a field in the clients"; "the field options match the model's lists". The `api_test.rb` preference tests belong to the API documents; `store.test.js` "folds a burst of preference changes into one write without flickering back" belongs to [records and sync](../foundations/records-and-sync.md).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
