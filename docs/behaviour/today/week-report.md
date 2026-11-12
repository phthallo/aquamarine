# Week report

## Summary

The week report shows one week of work: focus time, flow sessions, tasks done, how much of the work hours were spent in flow, routines finished, and tables by day, by project and by routine run. It is the "This week" card on the Today dashboard, and the server can also send it as a weekly email. There is no separate report screen: the old route `report` opens Today.

The card reads the figures from the server, so it needs a connection. It shows the current week first and has buttons to step back and forward one week at a time. The "This week" button in Today's header adds the card to the dashboard if it is missing and scrolls to it ([today dashboard](today-dashboard.md)).

## The simple case

The user clicks "This week" in Today's header. The week card is already on the dashboard, so the page scrolls to it. It reads "Week of 3 Nov" with ‹, "This week" and › buttons, then five figures: "2 h 40 min focused", "3 flow sessions (25 min+)", "11 tasks done", "18% of work hours in flow" and "2 routines finished". Bars show focus time for each day, with the busiest day highlighted. They click ‹ and the previous week loads.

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

Clicking "This week" while already on the current week does nothing: the button is disabled then.

### Becoming extended

Clicking ‹ or › asks for the previous or next week. The figures on screen stay until the answer arrives.

### While extended

- "Week of <day> <month>" shows the first day of the week shown. The week starts on the day set in the "Week starts" preference (Monday or Sunday).
- ‹ and › are disabled until the first answer has arrived.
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

On Sundays, for each workspace that has "Email the weekly report on Sunday" on and has finished onboarding, the server sends each member an email once, in the hour starting at 18:00 in the workspace's timezone. The job runs every hour at minute 10. The subject is "Your week: <n> flow sessions, <n> tasks done". The body gives the week's first day, the flow session, focused minute and task counts, a line per project, and a link that opens Today.

The email is made from the report for the week that contains the sending date. With "Week starts" on Sunday, that is the week that begins on the day it is sent, so the email covers a week that has just started. Looks like a bug; see Open questions.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Week starts Monday or Sunday | Decides the first day and the bars. | Changing the preference changes the next read. |
| Work days and hours | Decide the flow share. | Same. |
| Current week or past week | "This week" is disabled on the current week. | Stepping changes it. |
| Offline | The card cannot read; it keeps the last figures on screen or shows "Loading" or the error. | The next read after reconnecting fills it. |
| Narrow window or compact card | Same figures in the card's width. | Follows the tile. |
| Encrypted workspace | Figures only; task titles are not shown. | No effect. |
| Weekly email off (it is on by default) | No email. | No effect. |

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

**Other devices and members.** The figures are the whole workspace's, not one member's. Not confirmed whether focus sessions are per member. Every member gets the email.

**History and undo.** None.

**Containers.** One workspace's data.

**Archived and locked state.** Done tasks that were archived afterwards are not in the figures (not confirmed).

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The same report is available through the API.

**Notifications and webhooks.** No notification record is made for the weekly report, though the server accepts one of that kind ([notifications](../shell/notifications.md)). The daily email ("Email tomorrow's plan at the end of the workday") is sent in the hour that begins at the workday's end and lists tasks done and minutes in focus sessions for the day.

**Preferences.** "Week starts", the "Workday" start, end and days, "Email the weekly report on Sunday", "Email tomorrow's plan at the end of the workday".

## Edge cases

- Focus sessions count on the day they started, even if they ended after midnight.
- Running sessions are not in the report.
- A week with only unfinished data shows "Nothing recorded this week".
- The email's link ends in the old route `report`, which opens Today.

## Open questions and verification

- **Looks like a bug (medium, not confirmed):** the weekly email for an account whose week starts on Sunday is built on a Sunday for the week starting that Sunday, so it holds almost no data (`app/jobs/weekly_report_job.rb:7`, `app/models/week.rb`).
- The weekly email is on by default; the daily email is off by default (`app/models/account/preferences.rb:35-36`).
- **Not confirmed:** whether sessions and tasks of all members or only the signed-in user's are counted.
- Kept tests: server `test/integration/api_test.rb` "report sums the week's focus, tasks and routines". No kept client test covers the week card, the emails or the two report jobs.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
