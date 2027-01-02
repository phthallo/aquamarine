# Preferences

## Summary

Preferences are the choices about how the app looks, how clicks behave, when the workday is, what is emailed and whether Ask is on. They are edited on the Settings screen. Every control saves the moment it is changed; there is no Save button. The change shows at once and is sent to the server in the background ([records and sync](../foundations/records-and-sync.md)).

This document also owns the Settings screen itself: its fourteen tabs and how they are reached. The other settings documents link here for that.

| Heading | Tabs | Owning documents |
|---|---|---|
| "You" | "General", "Appearance", "Workday" | This document; the theme editor on "Appearance" is in [theme](theme.md) |
| "AI" | "Behaviour", "Models and tools", "History" | [AI bar](../ai/ai-bar.md), [models and servers](../ai/models-and-servers.md), [note suggestions](../ai/note-suggestions.md), [AI history](../ai/ai-history.md); workflows have their own screen ([workflows](../workflows.md)); the Search answers page is in [search answers](search-answers.md) |
| "Workspace" | "Workspace", "Tags", "Integrations", "Extensions", "Data" | [members](members.md), [tags](tags.md), [connections](connections.md), [webhooks](webhooks.md), [manage extensions](../extensions/manage-extensions.md), [workspaces](../start/workspaces.md) |
| "Account" | "Sign-in and devices", "Encryption", "About" | [passkeys and devices](passkeys-and-devices.md), [sign out](../start/sign-out.md); "About" is described below |

Preferences come in two kinds, and the server decides which kind a key is (`MEMBER_KEYS` in `crates/aquamarine-server/src/preferences.rs`).

- **Each member's own**, which follow that member to every device and change nothing for anyone else: theme, accent, font, density, text size, panels, tabs, widgets, start page, task view, custom CSS and its extension switch, the two double-click settings, the Tasks filter, the pane layout, the Today dashboard, the sidebar's link order, hidden links and width, the theme colours, the theme style, saved themes, the two report emails, the model that answers on the Search page (`ask_model`), the "Notifications" group: event reminders, quiet hours and the daily digest, and the workflow limits and "Pause all".
- **The workspace's**, which every member sees with the same value: the workday fields (Start, End, Days, Time zone, Clock, Dates, Week starts, Link style, Focus length, Default task length), "Tasks from the journal" and the integration sync interval.

Every member can change their own. Only the owner and admins can change the workspace's; a plain member sees those controls greyed out under "Only the workspace owner and admins can change these." ([members](members.md) for roles).

Settings is reached from the sidebar's gear (title "Settings"), the palette ("Settings", and "Settings: General", "Settings: Appearance" and so on for each tab), or the route `settings`, `settings/<tab>` and `settings/<tab>/<subpage id>`. It works offline, because preferences are saved on this device first.

## The simple case

The user opens Settings and clicks the "Workday" tab. As the owner, they change "Focus length" from 25 to 40 and press Tab. The field keeps 40, and the change is queued and sent in the background. Nothing else on the screen changes and no note shows. The next focus session they start without a length runs 40 minutes. They click the "Tue" box under "Days"; it ticks at once and the same save happens.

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

The user opens Settings. It opens on the tab named in the route (`settings/workday` opens "Workday"; the route is the tab's name in lower case, with spaces as hyphens, so `settings/models-and-tools` opens "Models and tools"). A route with a name that is no tab leaves the tab that was last shown. With no tab in the route it opens on the tab last used since the app started, or "General" the first time. Clicking a tab changes the panel but not the route. Each tab's panel starts with the tab's name as a heading.

The tab list is a vertical set of tabs under the four headings above. Down or Right moves to the next tab, Up or Left to the previous, and both wrap around from the last tab to the first and back. The page scrolls as a whole and the list stays in view beside the settings; on e-ink the list scrolls away with the page. In a wider window, a pane less than 640 px wide or 600 px high has the list above the settings, with one line for each heading. A phone-width window or a compact tile has no tab list, only the list of sections and the back button to it. The pane is the one scroll area, with its scroll bar at the pane's edge, and a row is at most 680 px wide in every layout.

In the main view the address follows the tab and subpage shown, as `#/settings/<tab>` or `#/settings/<tab>/<subpage>`, so a section can be linked to and comes back on reload, and Back returns to the one before. A Settings pane keeps its own address. Each tab or subpage opens scrolled to its top.

### Subpages

Some tabs show rows that each open a subpage, a page of its own inside the Settings panel, for a panel that is too long or busy to sit on the tab. A row reads the subpage's name and ends in a right-pointing chevron.

| Tab | Subpage (route id) |
|---|---|
| "General" | "Keyboard shortcuts" (`keyboard-shortcuts`) |
| "Appearance" | "Colours and shape" (`colours`), "Saved themes" (`saved-themes`), "Custom CSS" (`custom-css`) |
| "Models and tools" | "Models" (`models`), "Decision model" (`decision-model`), "Web search" (`web-search`), "MCP servers" (`mcp-servers`), "Search answers" (`search-answers`) |
| "Integrations" | "Webhooks" (`webhooks`), below the integrations and calendar feeds |
| "Sign-in and devices" | "MCP clients" (`mcp-clients`) |
| "About" | "Diagnostics" (`diagnostics`), under the heading "Developer" |

The route `settings/<tab>/<subpage id>`, for example `settings/integrations/webhooks`, opens the subpage directly. An id that is not one of the tab's subpages opens the tab. The old `settings/workflows` addresses open the Workflows screen ([workflows](../workflows.md)).

In the wide layout, opening a subpage replaces the panel's title with a breadcrumb, "<tab> > <subpage>", and moves focus to the tab's name in it. Pressing the tab's name in the breadcrumb goes back to the tab, as does picking any tab in the list. Going back puts focus on the row that opened the subpage. Escape also goes back, unless focus is in a text field, a drop-down or an editable area, where Escape keeps its own meaning. On a phone or in a compact tile the header has a "Back" button beside the heading, which is the subpage's name while one is open. The button then returns to the tab, and from the tab to the list of sections.

### Keyboard shortcuts

The page lists the app's shortcuts under "App", "Go to", "Lists" and "Notes", and the commands of installed extensions under "Extensions". The keys belong to the member and follow them to every device. Menus, tooltips, the palette and the `?` window show the member's keys.

- **Change.** Pressing a row's keys turns them into a field that takes the next key press. Escape or "Cancel" leaves the keys as they were.
- **Turn off.** "Turn off" is beside the field, and the row then reads "Off". "Search and commands" has no "Turn off", because it opens the palette, which reaches everything else.
- **Keys in use.** The row says which shortcut has the keys and offers "Replace", which turns that one off. One that had them as its usual keys gets them back when they are free again. The keys of "Search and commands" can't be taken. A shortcut under "Lists" and one under "Notes" can have the same keys.
- **Refused keys.** In the web app, keys that the browser keeps are refused ("The browser uses Ctrl+T. Press other keys."). So are keys with a fixed use, such as Ctrl+C, the arrow keys and Tab. A shortcut under "Notes" needs Ctrl or Alt (⌘, ⌥ or ⌃ on a Mac).
- **Another device.** Keys that can't work on the device in use, such as Ctrl+T in a browser, fall back there to the shortcut's usual keys.
- **Reset.** A changed row has a button that puts its usual keys back. "Reset all" does it for every shortcut and offers Undo.

In text, Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z always undo and redo typing. The "Undo" and "Redo" rows change only the keys that work outside text.

### Paging in lists

A list of entries on a settings tab or subpage shows 8 entries a page. This covers the lists of members, passkeys, apps and tokens, tags, integrations and calendars, workflows, webhooks and custom domains, and the AI conversations under "History". Under a list longer than 8 entries a pager shows "<first>–<last> of <total>" (for example "9–16 of 20") with the buttons "Previous page" and "Next page". "Previous page" is disabled on the first page and "Next page" on the last. Deleting entries keeps the page in range: removing the only entry on the last page shows the page before it. A workflow named in the route opens on the page that holds it.

### Ending at once

Opening a field and leaving it with the same value sends nothing. Choosing the segment that is already chosen sends nothing either.

### Becoming extended

A segment, drop-down, tick box, colour swatch or day box commits the instant it is used, so there is no extended phase. A text, number, time or CSS field becomes dirty with its first change. Nothing is sent until it commits. The setting keeps its old value everywhere else until then.

### While extended

Typing edits the field. The field takes the keyboard, so single-letter shortcuts do not act.

### Finishing

A text, number, time or CSS field commits when focus leaves it or, for a single-line field, on Enter. All controls then do the same:

1. The new value shows on this device at once, in every screen that reads it.
2. One write is queued. A burst of changes folds into the one write still waiting, so dragging or retyping does not send one request each ([records and sync](../foundations/records-and-sync.md)).
3. When the server accepts it, nothing visible changes.
4. When the server refuses it, the control goes back to the server's value and an error note shows the reason for 6 seconds. A refusal drops the whole waiting write, so other changes folded into it are reverted too.

The server refuses a write with a value outside the lists and ranges below, and refuses a workspace preference from anyone who is not an owner or admin.

A number field is brought inside its minimum and maximum before it is sent: typing 3 into "Focus length" saves 5 and shows 5. Text that is not a number saves nothing and the saved value comes back. A time field cleared and left sends an empty value, which the server refuses.

### The fields

Defaults are the server's. A new workspace may differ where onboarding set a value ([profile and onboarding](../start/profile-and-onboarding.md)).

**"General" tab.** Rows in this order. Rows marked "workspace" are greyed out for a plain member.

| Label | Control | Choices or range | Default | What it changes |
|---|---|---|---|---|
| Start page | Drop-down | Today, Calendar, Lists, Notes, Routines | Today | The screen a new tab opens on (Ctrl+T, "+", the palette's "New tab") and the screen at launch when no layout is saved ([navigation](../foundations/navigation.md)). |
| Task view | Drop-down | List, Kanban, Grid, Planner, Skyline, Stream, Workload, Matrix, Calendar | List | The view the main Tasks screen opens in. Choosing a different view on that screen also writes this setting, so the last view picked there becomes the member's new default. |
| Time zone (workspace) | Search picker | Every zone the browser knows, plus "UTC" and the current zone | UTC | The time zone of the workspace on the server: the planner, the reports and the hour the emails are sent in. |
| Formats (workspace): Clock | Segments | 24-hour, 12-hour | 24-hour | How times are written, for example on the calendar. |
| Formats (workspace): Dates | Drop-down | 4 Nov 2026, Nov 4 2026, 04/11/2026, 11/04/2026, 2026-11-04 | 4 Nov 2026 | How dates are written. The choices are fixed examples, not today's date. |
| Week starts (workspace) | Segments | Monday, Sunday | Monday | The first day of calendar weeks and of the week report. |
| Link style (workspace) | Drop-down | Wikilinks [[Note]], Markdown links [text](note.md) | Wikilinks [[Note]] | Hint: "How links to notes are written. Links already in notes stay as they are." How the editor and the AI write new links to notes ([links and backlinks](../notes/links-and-backlinks.md#starting)). Both kinds are read as links either way. |
| Double-click opens in a new tab | Switch | on or off | off | Hint: "A single click then waits a moment before it opens." The rules are in [actions and input](../foundations/actions-and-input.md#starting). |
| Double-click speed | Number, "ms" | 150 to 800 | 225 | How long a single click waits for a second one. Shown only while the switch is on. |
| Quick search key (desktop app) | Key field, "Turn off" | A key with Ctrl, Alt, Shift or Super | Alt+Space | The key that opens and closes the launcher from any app, as `aquamarine --launcher` does ([command palette](../shell/command-palette.md)). |
| Quick capture key (desktop app) | Key field, "Turn off" | A key with Ctrl, Alt, Shift or Super | Off | The key that opens the launcher on Write, as `aquamarine --capture` does. Pressed again there, it closes it. |
| Use Google for voice, or Apple (web app) | Switch | on or off | not shown | Whether the [write box](../shell/composer.md#speaking) may use the browser's speech service. Kept in this browser for the person and workspace. Shown only after the user has agreed to that service in the write box. Off takes the answer back, so the next press of "Speak" asks again. The row then stays until the user leaves the page or somebody else signs in, and is disabled while it isn't known who is signed in. |
| Speech model (desktop app on Linux) | Button | Remove | not shown | Shows how much disk space the [write box](../shell/composer.md#speaking)'s speech model takes. Shown only while the model, or a part of it, is on this computer. Remove deletes it at once, with the note "Speech model removed", and the next press of "Speak" offers the download again. |
| Server opens links you add | Switch | on or off | not shown | Whether the server may open a link kept in [Saved](../extensions/saved.md#permission-to-read-where-notes-are-encrypted) or put on a [canvas](../notes/canvas.md#reading-a-links-page) to read the page's text and picture. Kept on this device for the person and workspace. Shown only after the user has answered that question. |

The two keys are kept on this device. Pressing keys in a field sets them. A key that another app holds is refused with "<key> is taken by another app", and one that the other row has with "<key> is taken by Quick search" or "<key> is taken by Quick capture"; the field keeps the key it had. The refusal shows under the field until either key is set. On Wayland no app can hold a key for the whole desktop, so one row, "Quick search and capture keys", takes the place of both. It shows the Hyprland lines that bind the two commands and place the launcher's window, with "Copy".

The "Time zone" control is a button that opens a list with a search field. The user types part of a city or region name, or an offset such as "sydney", "new york" or "gmt+10", and the list narrows. Up and Down move through the list and Enter picks the highlighted zone. Zones that Chromium lists by an old name (for example Asia/Calcutta) also match their current name ("Kolkata").

**"Appearance" tab.** Five rows, then the theme presets, then four subpage rows. On a phone (a touch screen at most 720 px wide) "Panels" is hidden.

| Label | Control | Choices | Default | What it changes |
|---|---|---|---|---|
| Font | Segments | Sans, Serif, Mono | Sans | The app's font family. |
| Density | Segments | Comfortable, Compact | Comfortable | Row and control spacing. |
| Text size | Segments | Default, Large, Larger | Default | The size of all text in the app: Large is 1.15 times and Larger 1.3 times the default ([theme](theme.md#interactions-with-other-systems)). |
| Panels | Segments | Separate, Joined | Separate | Separate draws each pane as a rounded panel with a gap between them. Joined draws the panes as one panel with 1 px lines between them. The panes, dividers, dragging and saved layout are the same in both. Below 768px the panes are shown one at a time either way. Stored as `rounded` and `flush`. |
| Tabs | Segments | Text, Tiles | Text | How the tabs of a page look, in the app and in extensions. Text is one row of names with a line under the chosen one; names that don't fit go into a "More" menu, and the chosen tab stays in the row. Tiles is a grid of equal columns, at least two, with an icon beside each name; on Lists, a collection and a tag's page it is one row with "More", as in Text. On a phone with a touch screen, tiles that would take more than two lines take one line that scrolls sideways, except on e-ink. The launcher's tabs are always Text. |

Under the heading "Theme" are the theme presets ([theme](theme.md)). There is no control for the "theme" and "accent" preferences themselves: the preset sets the theme and the accent, and the "Accent" colour override, on the "Colours and shape" subpage, changes the accent. A last group headed "Customise" has four subpage rows: "Colours and shape", "Saved themes", "Custom CSS" and "E-ink display". The first two hold the rest of the theme editor. "Custom CSS" holds a field labelled "CSS" (hint "Loads after the theme's colours.") and the switch "Apply it to extension views and widgets"; all of these are described in [theme](theme.md). Custom CSS is each member's own, and any member can change it.

**"Workday" tab.** The first four rows are workspace preferences and are greyed out for a plain member.

| Label | Control | Range | Default | What it changes |
|---|---|---|---|---|
| Hours: Start | Time | any time | 09:00 | The start of the working day: where the calendar's day view scrolls to, and where the planner starts placing tasks. |
| Hours: End | Time | any time | 17:00 | The end of the day for the planner, and the time the daily summary email is sent after (see below). |
| AI doesn't schedule between | Two times, with "and" between | any two different times, or empty | empty | Each member's own choice, so not greyed out for a plain member. While both times are set, AI puts a task time or a timed event between them only when the member named that time or accepts it, every day, in the workspace's time zone ([proposed actions](../ai/proposed-actions.md#hours-without-ai)). A second time earlier than the first is on the next day. Off while either is empty. While both are the same, "Choose two different times" is under the label and nothing is saved until one of them changes. |
| Days | Seven one-letter toggles in a row, M to S, each named "Monday" to "Sunday" | any set | Monday to Friday | The days that count as work days in the week report. |
| Focus length | Number, "min" | 5 to 240 | 25 | The length of a focus session started without a length, when the task has none. |
| Default task length | Number, "min" | 5 to 240 | 30 | The length counted for a task that has none, in the planner and in Today's planned time. |
| Focus time a week | Number, "h" | 0 to 40 | 6 | Each member's own choice, so not greyed out for a plain member. The hours of Focus blocks Week defender keeps on the calendar each week; 0 is off ([task agents](../agents/tasks.md)). |
| Notifications: On this device | Switch | on or off | off until the device gives leave | Web and Android apps, and kept on this device. Shows system notifications here ([notifications](../shell/notifications.md)). |
| Notifications: Event reminders | Select | Off, When it starts, 5, 10, 15 or 30 min before, 1 hour before | 10 min before | Each member's own choice. When an event's reminder comes, for every event that the member chose no reminder for ([notifications](../shell/notifications.md)). |
| Notifications: Quiet hours | Switch | on or off | off | Each member's own choice. Holds notifications back between the two times below. |
| Notifications: Quiet from | Two times, "From" and "Until", with "to" between | any times | 22:00 to 07:00 | Shown only while "Quiet hours" is on. An "Until" earlier than "From" ends the next day; two equal times hold nothing. |
| Notifications: Daily digest | Switch | on or off | off | Each member's own choice. Holds notifications that are not reminders for one digest a day. |
| Notifications: Digest at | Time | any time | 08:00 | Shown only while "Daily digest" is on. |
| Behaviour: Upcoming dates; People, goals and projects; New years and months | Switches | on or off | on | Each member's own choice of what [asks by itself](../today/asks-by-itself.md). Two dismissals in a row pause a kind: its switch is off with "Paused until …, after 2 dismissals", and turning it on ends the pause. |
| Behaviour: Questions about you | Switch | on or off | on | Each member's own choice. Off and greyed out while "Use AI" is off or notes are end-to-end encrypted ([questions about you](../ai/questions-about-you.md)). |
| Behaviour: Memory tidy-ups | Switch | on or off | off | Each member's own choice. The hint reads "Sends lines of your notes and facts from them to your model. Once a night at most.", with the most it can cost once a price is set: "…, about 0.04 each time." Off and greyed out while "Use AI" is off, notes are end-to-end encrypted or the workspace has other members ([memory tidy-ups](../ai/memory-tidy-ups.md)). |
| Behaviour: Contradicting notes | Switch | on or off | off | Each member's own choice. The hint reads "Once a night at most.", with the most it can cost once a price is set: "Once a night at most, about 0.02 each time." It also asks about old instructions that a newer note contradicts. Off and greyed out while "Use AI" is off, notes are end-to-end encrypted or the workspace has other members ([contradicting notes](../ai/contradicting-notes.md)). |
| Behaviour: Find facts in my notes | Switch | on or off | off | Each member's own choice. The hint reads "Sends your notes to your model, about 12 requests a month.", with the server's own count for the first month, and without it while that loads or fails. Off and greyed out as "Contradicting notes" is ([facts](../ai/facts.md#with-a-model)). |
| Models and tools: Runs a day | Number, "runs" | 0 to 1000 | 0 | Each member's own choice, under "Workflow usage". 0 is no limit. The hint ends with today's use, such as "Today: 3 runs, 12,400 tokens." ([workflows](../workflows.md)). |
| Workflows header: Pause all | Switch | on or off | off | Each member's own choice. Stops everything but the member from starting their workflows ([workflows](../workflows.md)). |
| Email: Today's summary at the end of the workday | Switch | on or off | off | Each member's own choice. |
| Email: Weekly report on Sunday | Switch | on or off | off | Each member's own choice. |

The "Notifications" rows sit in their own group headed "Notifications", between the workday rows and "Email", and are not greyed out for a plain member. Their times are read in the workspace's time zone, as there is no time zone per member. What they do is in [notifications](../shell/notifications.md).

The two "Email" rows sit in their own group headed "Email", below the rows above, and are not greyed out for a plain member. The daily summary goes to each member who switched it on, at the first check at or after "End" in the workspace's time zone. The server checks every 15 minutes, so an "End" of 17:30 sends between 17:30 and 17:45. The weekly report goes to each member who switched it on, on Sunday in the 18:00 hour, workspace time. Slack's plan for the next day is posted at the same time as the daily summary, whether or not anyone ticked the box.

**"Integrations" tab.** The row "Sync every" (number, "min", 5 to 120, default 15) sets how long the server waits before polling a connected provider again ([connections](connections.md)). It is a workspace preference. Below the integrations, a row opens the "Webhooks" subpage ([webhooks](webhooks.md)).

**"Behaviour" tab.** In order: the AI switch, layout and instructions ([models and servers](../ai/models-and-servers.md)), and under "About me" what the member's notes say about them ([facts](../ai/facts.md#the-list)) and the switches "Memory tidy-ups", "Contradicting notes" and "Find facts in my notes"; the group "While writing" (line "Saved on this device.") with three switch rows, "Suggest names and dates", "Check with AI" and "Point out mistakes"; the group "Suggestion kinds" with one row for each of Links, Tasks, Events, Notes, People and Filing journal entries, each a segmented control of Off, Suggest and Auto, where Auto's tooltip reads "Applies these without asking" ([note suggestions](../ai/note-suggestions.md)), and after "Filing journal entries" the rows "Tasks from the journal" and "Offer Auto after"; and the group "Sending out" with "Send or publish after reading outside text" and "Send or publish after reading encrypted notes" ([proposed actions](../ai/proposed-actions.md#outside-text-and-sending-out)). The past AI conversations are on the "History" tab ([AI history](../ai/ai-history.md)). The row "Tasks from the journal" (drop-down: Off, 17:00, 18:00, 19:00, 20:00, 21:00, 22:00; default 18:00; hint "Needs a model. From this time, Capture lists to-dos in the day's journal that aren't tasks yet.") is greyed out, with the tooltip "Turn on Use AI first.", while "Use AI" is off. Capture reads it to list to-dos the day's journal mentions that are not tasks yet ([quick capture](../shell/quick-capture.md)). It is a workspace preference, so a plain member sees it greyed out with the hint "Only the workspace owner and admins can change this."

In an encrypted workspace, up to two kinds of switch row follow "Check with AI", each shown once the user has chosen "Allow" for it, for each host. They are kept on this device for the person and workspace.

| Label | What it changes |
|---|---|
| Send what I write to <provider> | Whether the AI gets what the user writes in the [write box](../shell/composer.md), folder and note titles, workflow names, the names of records and the note text that a question is about. |
| Send my answers to <provider> to find people | Whether the AI gets the text of an answer in Today's tray, to find the people named in it. |

Off takes the permission back in every tab, so the next use asks again, also after an earlier "Not now". A question to the AI that still waits, and "Try again" on an earlier one, go without the encrypted text. With the first row off, the capture box on this Android phone sends nothing until the app opens. Turning a row on again first shows what is sent and the host, with "Turn on" and "Cancel". A row that was turned off stays until the user leaves the page. A host that no provider uses any more is named by its address, and two rows with the same name show their hosts as hints.

**"Models and tools" tab.** The tab holds only rows that open subpages: "Models", "Decision model", "Web search", "MCP servers" and "Search answers". Each list is on its own subpage ([models and servers](../ai/models-and-servers.md), [note suggestions](../ai/note-suggestions.md)). The "MCP servers" subpage starts with the line "Servers your AI calls. Apps that reach this workspace are under MCP clients.", where "MCP clients" links to that subpage of "Sign-in and devices"; the "MCP clients" subpage links back the same way ("Apps that reach this workspace. The servers your AI calls are under MCP servers.").

**"Models and tools" tab, "Search answers" subpage.** The line "Answers Search questions from your notes, events and tasks." comes first. Then, with "Use AI" off, "Turn on Use AI under Behaviour to get answers."; with "Use AI" on and no models, "Set up a model under Models to get answers."; otherwise the row "Model that answers", a select whose first option is "Same as Models (<chosen model's name>)" (blank value) followed by one option "<name>, <model>" per model. Choosing saves `ask_model`, each member's own preference: the id of one of the member's own models, or blank. An id that is not one of the member's own models is ignored. The server refuses a value that is neither blank nor a UUID with 422 "Ask model is invalid". Every member can change it. Ask works only when "Use AI" is on and the member has a model ([search answers](search-answers.md), [ask](../search/ask.md)).

**"About" tab.** It changes no preference. It shows the "Client" and "Server" versions ("Loading" until the server answers, "Unreachable" if it does not). On the web app, when the server's version differs from the page's, a row "The server has a different version" offers "Reload". On the desktop app, a server newer than the app shows "The server is newer than this app" with a "Download" button that opens the server's `/download` page. Under "Sync" a row named after the server's address shows the sync state as its hint ("Offline", "Syncing", or "Synced <time>", with ", N waiting to send" when writes are queued) and a "Sync now" button that reads "Syncing" and is disabled while a sync runs. Under the heading "Developer" one row opens the "Diagnostics" subpage, which holds "Copy diagnostics" and "Recent failures", then a "This device" group. That group lists what the browser or WebView reports: the user agent, the Chromium version ("not Chromium" elsewhere), `devicePixelRatio`, the window size (updated on resize), the media features `hover`, `any-hover`, `pointer`, `any-pointer`, `update`, `prefers-reduced-motion` and `monochrome` (bits per pixel, 0 on a colour screen), and whether `color-mix()`, `:has()` and container queries are supported. In the Android app it adds the device's manufacturer, brand, model, device, hardware, Android API level, the WebView package and version, and whether the system has an `eink` service with a full-refresh method (looked up, never called). Under it, "Pen test" is an area that draws what the pen or a finger does and lists the last 8 pointer events with their pointer type, pressure, buttons and number of coalesced events; "Clear" empties both. Last comes a "Handwriting test" text field, which saves nothing. "MCP clients" is the last row of the "Sign-in and devices" tab ([MCP server](../external/mcp-server.md)). The decision model is on the "Models and tools" tab, and the extension sources are in the "Sources" group at the end of the "Extensions" tab ([manage extensions](../extensions/manage-extensions.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Keyboard or pointer | Tab and Space or Enter move between and choose segments; arrow keys do not. | No effect. |
| Dragging a number spinner | Each step commits as it is made; steps fold into the waiting write. | No effect. |
| Narrow window | At phone width or in a compact tile there is no tab list: a list of sections opens each one, and the "Back" button returns to it. In a wider window, a pane less than 640 px wide or 600 px high has the tab list above the settings. | No effect. |
| Web app | Same. | No effect. |
| Desktop app | Same. The "Workspace" tab shows the folder row; the other tabs do not differ. | No effect. |
| Encrypted workspace | Same. Preferences are not encrypted. | No effect. |
| Plain member | The workspace's preferences are greyed out; the member's own work. | No effect. |
| Owner or admin | Every control works. | No effect. |
| Token scope | A token needs `write:settings` to change preferences and `read:workspace` to read them. | No effect. |
| A preference write still queued | The control shows the queued value, not the server's. | A server answer in between does not undo it. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | On a subpage, Escape goes back to its tab unless focus is in a text field, drop-down or editable area. Otherwise the Settings screen does not handle Escape. A menu or drop-down that is open closes. | A dirty field is not reverted by Escape; its text stays and commits when focus leaves. |
| Click outside | No effect. | Commits the field (it loses focus). |
| Navigate away | By click: focus leaves first, as Click outside. By keyboard shortcut while a field has focus: the screen closes with the field. Whether the text commits is not confirmed. | Same. |
| Switch workspace | The screen is rebuilt for the other workspace. | The typed text is lost. A change already committed but still queued is kept on this device and sent when that workspace is next opened ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | Hiding the window moves focus out of the field and commits it. Closing or reloading loses typed text; a committed change still queued is kept on this device and sent next time. |
| Server unreachable | No effect. | Commit works; the change shows, waits in the outbox and is sent when the server is back. |
| Signed out | The app returns to sign-in. | The text is lost; a queued change is kept on this device for the same person's next sign-in ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Key unavailable | Cannot happen. Preferences are not encrypted. | Cannot happen. |
| Changed elsewhere | The control shows the new value after the next sync. A change still queued on this device keeps this device's value until it is answered. | The control may be redrawn with the other value while the user is typing. Not confirmed. |
| Deleted elsewhere | Cannot happen for preferences. If the workspace itself is deleted by its owner, the next sync fails. What the user sees is not confirmed. | Same. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Settings screen, or the screen they went to, with each setting either at its old or its new value.

## Interactions with other systems

**Permissions.** Every member changes their own preferences. Only the owner and admins change workspace preferences; the server refuses a write that would change one from anyone else with "Only workspace admins can do that.", and refuses the whole write, member preferences in it included. The app then sends each preference in the refused write on its own, so only the refused ones are lost. A token acts as its user, so the user's role applies, and it needs `write:settings`.

**Encryption.** No interaction. Preferences, including the theme and the custom CSS, are stored readable by the server.

**Offline and sync.** Changes are saved on this device, queued and sent when the server is reachable. A preference changed on another device arrives through the change feed, which causes the settings to be read again. Queued preference changes are laid over the server's values until sent, so a control does not flicker back ([records and sync](../foundations/records-and-sync.md)). The settings read again after a write was answered are not taken if they were asked for before that answer, since they can hold the value the write replaced; the open tab, which is saved as a preference on each move, would otherwise jump back one screen. A change from another device in such a read arrives with the next one.

**Other devices and members.** A member's own preferences are shared by all of that person's devices and by no one else. Workspace preferences are shared by every member. The last write wins; there is no conflict check.

**History and undo.** No undo and no history. To go back, the user sets the old value again.

**Containers.** Both kinds are kept per workspace: a member's own preferences in one workspace do not carry to another. A new workspace, or a new member, starts with the defaults above. Switching workspace shows the other workspace's values.

**Archived and locked state.** No interaction.

**Workspace folder.** On the desktop app the appearance settings (theme, accent, font, density, text size, panels, colour overrides, style, saved themes, clock, week start, start page) and the custom CSS are written into the workspace folder's `.aquamarine` folder after every sync, and the layout to `layout.json`. Edits made to those files are not read back.

**Publishing.** No interaction. A page's publisher's theme is copied when the page is published ([publishing](../notes/publishing.md)).

**Extensions.** Extensions can read the workspace's time zone. Font, density, text size, panels, tabs and the theme apply to extension views and widgets; custom CSS applies only if the switch "Apply it to extension views and widgets" is on ([theme](theme.md)).

**AI and MCP.** The member's "Use AI" switch and `ask_model` decide which model Ask uses. An MCP client with `write:settings` can change any preference its user may change.

**Notifications and webhooks.** The two report emails are switched under "Email" on the "Workday" tab, by each member for themselves. Changing a preference writes to the change feed so other devices read it; no webhook fires for it.

**Preferences.** This document is the preferences.

## Edge cases

- **Time zone not on the server's list.** The picker lists the browser's zones. A zone the server does not know is refused, the picker goes back, and an error note shows. Not confirmed for any particular zone.
- **Workday end with minutes.** The daily summary goes out at the first check at or after "End", so "17:30" sends between 17:30 and 17:45.
- **Two members, two opinions.** For a workspace preference, the last owner or admin to change it decides it for the others, who see it change on their next sync. A member's own preferences never change for anyone else.
- **Task view.** Switching view on the Tasks screen writes the "Task view" setting, so the General drop-down shows the last view used.
- **Number fields.** A value outside the range is moved to the nearest limit before it is sent. An emptied or non-numeric field restores the saved value without sending.
- **An empty time field.** Clearing "Start" sends an empty value; the server refuses it and the field returns to the old time.
- **A mixed write.** Changes made in a burst are sent as one write. When the server refuses it, as it does a plain member's write that holds a workspace key, the app sends each key on its own: the member's own preferences are saved, the workspace key goes back, and the error note shows once.

## Open questions and verification

- **Not confirmed:** whether a field being typed in is redrawn by a change arriving from the feed; what the user sees when the workspace is deleted while Settings is open; whether the browser extension's options page still shows preferences (`clients/extension` has no copy of `preference_fields.js` now).
- Nothing compares the option lists in `clients/app/src/preference_fields.js` with the lists in `crates/aquamarine-server/src/preferences.rs`.
- Kept tests: `clients/app/test/settings.test.tsx` "gives every preference a control on some tab"; "opens on the tab named in the route"; "saves a change as soon as it is made"; "locks workspace settings for a plain member and lets the owner set roles". `clients/app/test/timezone_picker.test.tsx` "narrows the list by city words or offset, and Enter picks the highlighted zone". `clients/app/test/live.test.ts` "keeps a preference the server answered after the /me was asked for". `clients/app/test/store.test.js` "folds a burst of preference changes into one write without flickering back" and "keeps a member's own preference folded into a write the server refuses for a workspace key" belong to [records and sync](../foundations/records-and-sync.md). Server: `crates/aquamarine-contract/tests/cases/settings.rs` cases "settings/preferences-per-member" and "settings/workspace-settings-managed-by-admins-only"; the unit test `stored_values_are_cast_like_rails_and_missing_ones_default` in `crates/aquamarine-server/src/preferences.rs`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
