# Week report

## Summary

The week report shows one week of work: focus time, flow sessions, tasks done, how much of the work hours were spent in flow, routines finished, and tables by day, by project and by routine run. It is the "This week" card on the cards layout of Today and the "This week" pane widget, and the server can also send it as a weekly email to each member who turned it on. The default timeline layout of Today does not show it ([Today](today-dashboard.md)). There is no separate report screen: the old route `report` opens Today.

The card reads the figures from the server, so it needs a connection. It shows the current week first and has buttons to step back and forward one week at a time. In the cards layout, the "This week" button in Today's header adds the card to the dashboard if it is missing and scrolls to it.

## The simple case

The user switches Today to the cards with "Show as cards" and clicks "This week" in its header. The week card is already on the dashboard, so the page scrolls to it. It reads "Week of 3 Nov" with ‹, "This week" and › buttons, then five figures: "2 h 40 min focused", "3 flow sessions (25 min+)", "11 tasks done", "18% of work hours in flow" and "2 routines finished". Bars show focus time for each day, with the busiest day highlighted. They click ‹ and the previous week loads.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Loading
    Loading --> Shown: server answers
    Loading --> Failed: request fails (message shown)
    Shown --> Loading: ‹, ›, "This week", or a sync finishes
    Failed --> Loading: ‹, ›, "This week", or a sync finishes
```

### Starting

The card reads the report when it is first shown, and again every time a sync finishes (so it follows the data), and each time the user picks another week. The week is chosen by a date; at first no date is sent and the server uses the current week in the workspace's timezone.

### Ending at once

The card's "This week" button is disabled while the card shows the current week as first opened. Clicking the header's "This week" when the card is on the dashboard only scrolls to it.

### Becoming extended

Clicking ‹ or › asks for the previous or next week. The figures on screen stay until the answer arrives.

### While extended

- "Week of <day> <month>" shows the first day of the week shown. The week starts on the day set in the "Week starts" preference (Monday or Sunday).
- "Previous week" and "Next week" (the ‹ and › buttons) are disabled until the first answer has arrived.
- If answers arrive out of order, only the latest request is shown.
- Stepping into a week with no data shows "Nothing recorded this week".

### Finishing

When the answer arrives, the card shows:

| Figure | Meaning |
|---|---|
| focused | Minutes of finished focus sessions that started in the week, shown as minutes or hours. "0 min" when none. |
| flow sessions (25 min+) | Finished focus sessions of at least 25 minutes. |
| tasks done | Tasks completed in the week. |
| of work hours in flow | Minutes of flow sessions divided by the work hours of the week's work days (from the "Workday" start, end and days preferences), as a rounded percentage. 0 when the week has no work days. |
| routines finished | Routine runs finished in the week. |

Below them:

- **By day.** One bar per day of the week, scaled to the day with the most focus time. The title of a bar reads "<focus> focused, <n> done". The peak day (most focus time, above zero) is highlighted. Each bar shows its minutes and the weekday.
- **By project.** Shown when tasks were done: project name, minutes (the tasks' lengths), and "<n> task" or "<n> tasks". Tasks without a project are listed as "No project". Sorted by minutes, largest first.
- **Routines.** Shown when routines were finished: icon and name, the day finished, and how long the run took.

A failed request shows the server's message in place of "Loading" until the next successful read.

## Weekly email

On Sundays, in each workspace that has finished onboarding, the server sends an email to each member who has "Weekly report, on Sunday" on (under "Email me" in settings; each member sets their own, and it is on by default). It is sent once, in the hour starting at 18:00 in the workspace's timezone. The job runs every hour at minute 10. The subject is "Your week: <n> flow sessions, <n> tasks done". The body gives the week's first day, the flow session, focused minute and task counts, a line per project, and a link that opens Today.

The email covers the week that ends on the sending Sunday. With "Week starts" on Monday, that is the week containing the sending date; with Sunday, it is the week that ended the day before (`crates/aquamarine-server/src/reports.rs`, `ending_week_day`).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Week starts Monday or Sunday | Decides the first day and the bars. | Changing the preference changes the next read. |
| Work days and hours | Decide the flow share. | Same. |
| Current week or past week | The card's "This week" button is disabled until the user steps. | Stepping changes it. |
| Timeline or cards layout | The timeline layout of Today has no week card. | "Show as cards" in Today's header menu; a "This week" pane widget works in any pane. |
| Offline | The card cannot read; it keeps the last figures on screen or shows "Loading" or the error. | The next read after reconnecting fills it. |
| Narrow window or compact card | Same figures in the card's width. | Follows the tile. |
| Encrypted workspace | Figures only; task titles are not shown. | No effect. |
| Weekly email off for this member (on by default) | No email for them. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. A read has no cancel. |
| Click outside | No effect. | No effect. |
| Navigate away | The card closes; nothing is kept. | A pending answer is ignored. |
| Switch workspace | The card reads the new workspace after the switch (not confirmed). | An old answer is ignored. |
| Window hidden or closed | Nothing to lose. | Same. |
| Server unreachable | The card shows the error message, or the last figures. | Same. |
| Signed out | The card is gone. | Same. |
| Key unavailable | No effect: the figures do not use note text. | No effect. |
| Changed elsewhere | The next sync triggers a read, so the figures follow. | Same. |
| Deleted elsewhere | A task deleted elsewhere drops out of the figures on the next read. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** An API token needs the workspace, tasks, focus and routines read scopes.

**Encryption.** Not confirmed whether project names are sealed in an encrypted workspace; the figures are not.

**Offline and sync.** Not available offline; see Modifiers.

**Other devices and members.** The figures are the whole workspace's: focus sessions, done tasks and routine runs of every member are counted. Only members who turned the email on get it.

**History and undo.** None.

**Containers.** One workspace's data.

**Archived and locked state.** The report does not filter on archived state. Not confirmed whether an archived done task can still be counted.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The same report is available through the API.

**Notifications and webhooks.** No notification record is made for the weekly report, though the server accepts one of that kind ([notifications](../shell/notifications.md)). The daily email (the "Today's summary, at the end of the workday" setting, off by default, set per member) is sent at the first 15-minute run at or after the workday's end and lists the day's done tasks, minutes in focus sessions and tasks still open.

**Preferences.** "Week starts", the "Workday" start, end and days, and the member's "Weekly report, on Sunday" and "Today's summary, at the end of the workday".

## Edge cases

- Focus sessions count on the day they started, even if they ended after midnight.
- Running sessions are not in the report.
- A week with only unfinished data shows "Nothing recorded this week".
- The email's link ends in the old route `report`, which opens Today.

## Open questions and verification

- The weekly email is on by default; the daily email is off by default (`crates/aquamarine-server/src/preferences.rs`, defaults). Both are member preferences.
- **Looks like a bug:** after stepping back to the current week with the card's "Next week" button, "This week" stays enabled, because it is disabled only while no week is chosen. Pressing it reloads the same week.
- Kept tests: contract cases `workspace/report-show`, `workspace/report-counts-week` and `settings/preferences-per-member` (a member turns the weekly email off without changing the owner's). The unit test `the_weekly_report_covers_the_week_ending_on_its_sunday` in `crates/aquamarine-server/src/reports.rs`. No client test covers the week card.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
