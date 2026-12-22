# Working now

## Summary

"Working now" is a section above Today's timeline that lists what is running for the member: AI runs and workflow sessions that wait for their next run. It shows only while something runs. Each row names the writer and the title, how far the run is, its latest steps, and a "Stop" button. A task an AI works on shows "<writer> is on it" in its timeline meta and in the Now row. A widget "Working now" shows the same rows in a tile, with the last few runs that ended under them.

The list comes from the server (`GET /api/v1/working`). It needs a full session; a scoped token gets 403.

## The simple case

The user asks the AI bar to plan next week and goes to Today. On the Timeline tab, above the timeline, a section "Working now" has one row: a violet dot, "AI" and "Plan next week", the facts "2 changes" and "just now", an outline "Stop" button and a moving bar. Under it are two step lines. The user does nothing. When the run ends, the row goes, and the section goes with it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Hidden: nothing runs
    Hidden --> Running: a run or a waiting session appears
    Running --> Running: the server tells of a change
    Running --> Stopping: Stop
    Stopping --> Running: the run is still going
    Stopping --> Hidden: the server cancels the run (commit)
    Running --> Hidden: the run ends
```

### Starting

The section shows on Today's "Timeline" tab, above the timeline, only while something runs. It holds up to 3 rows. Each row has:

- the writer's dot: violet for AI and agents, teal for workflows;
- the writer and the title: what was asked of the AI, or the task or note a workflow or an agent works on, else the workflow's name;
- how far along it is, as separate facts on one line: "run 3" for a session, "4 changes", "2 min" or "just now", and "on <device>"; a waiting session shows "next run 16:00" instead; a fact with no room is left out;
- an outline "Stop" button;
- a moving bar while it runs; on e-ink and under reduced motion there is no bar, and "Running" is the first fact;
- up to 3 step lines, with "N earlier" before them when there are more, the latest in bold while the run goes.

"+N more" below the rows opens a sheet "Working now" with every row, "Show more", and the last runs that ended under "Recently finished". The title opens what the run is on.

When Today opens and the first answer comes after the timeline is drawn, the work it adds doesn't push the timeline down. "Working now" shows as a line with a chevron at the right of the Timeline and Needs you tabs, and a press shows the rows. A late [Welcome back](welcome-back.md) card shares the line: "Since yesterday 22:40, AI working". Work that starts after that answer adds its row at once.

A [browser task](../browser-extension/browser-tasks.md) shows "finding sites", "ready to open", "2 of 4 sites", "needs you" or "paused", and one step line with the site at work. It has a moving bar only while steps are being taken or the sites are chosen. Its title opens the task in a sheet.

A refresh changes a row in place: the focus in it and its bar stay as they are.

A task an AI works on shows "<writer> is on it" in its timeline meta and in the Now row.

### Ending at once

Looking at the section changes nothing. Opening a title and coming back leaves the rows as they are.

### Becoming extended

"Stop" shows the row as stopping and calls `POST /api/v1/working/:id/stop`.

### While extended

The row stays until the server answers. The list keeps refreshing.

### Finishing

The server cancels the run and the row goes. When a row that holds the focus goes, the focus moves to the row after it, else to the one before it. It goes to the row and not to its "Stop" button. In the widget, after the last running row it goes to the first finished one. When this device drives a run of the member's local model, the request to the model that is in flight is aborted too.

The list refreshes when the server's live stream ([records and sync](../foundations/records-and-sync.md)) tells of a change: a run started, ended or was stopped, a change was proposed, made or decided, a session's next run was set or cleared, or a browser task took a step. Changes within 0.3 seconds are read with one request. The text of a reply being written causes no refresh. The list also refreshes when the stream opens, when the server may have dropped notices, after "Run now", and when the app becomes visible.

While no stream is open, or the server's stream does not send these notices, the list refreshes every 4 seconds while something runs and every 30 seconds otherwise. The same timer tries again after a failed refresh. Refresh pauses while the app is hidden.

## The widget

"Working now" is a widget ([panes and widgets](../shell/panes-and-widgets.md)). It shows as many rows as fit the tile, and "+N more" for the rest. Under 640 px wide the rows are compact: the title is above the facts and the writer, and the steps and the line "From <agent>" are left out. Wider, a row shows its latest step. It has a button that opens Today.

Under the running rows, the heading "Recently finished" lists the last runs that ended, the latest first, as many as fit the room left. A tile 280 px tall or more keeps room for one of them while work runs. With nothing running the list has the tile to itself and shows at least one row. "Show all" beside the heading opens the sheet when some are left out. Where no finished row fits under the running rows, the heading and "Show all" show alone, if that line fits. Today's section does not list finished runs.

The widget is blank until the first answer. When that request fails it reads "Working now didn't load". With nothing running and nothing finished in the last 7 days it reads "Nothing running". After a good answer, a failed refresh leaves the last rows.

A finished row has two lines. The first is the title, by the same rule as a running row's, and when the run ended ("5 min ago"). The second is what came of it, after the name of the agent or the workflow where the title is not that name. What came of it is the first of these that applies:

1. "Failed: " and the first line of the error, or "Failed, 2 changes to review" while changes it made wait for a review, in bold red;
2. "2 changes to review", in bold;
3. "Stopped";
4. the first line of the reply;
5. "3 changes made", or "Done" when it made none.

Pressing a workflow's or an agent's row opens that workflow with its runs. An AI run's row opens Today's "Needs you" tab while changes wait, else its conversation when this device has it, else Settings, History.

## The server

`GET /api/v1/working` lists the member's running AI runs (updated in the last 15 minutes), their browser tasks that have not ended, and waiting workflow sessions, newest first. It answers `count`, `items` and a `next` cursor, and on the first page `finished`. Each item has:

| Field | Meaning |
|---|---|
| `kind` | `run`, `workflow`, `session` or `waiting`. |
| `writer` | `{kind, name}` with kind `ai`, `workflow` or `agent`. |
| `title` | The prompt's first line cut to 120 characters, or the workflow's name. |
| `at` | When the run last changed. |
| `target` | The note asked in or the task handed on; else the task or note asked about; for a workflow, the first task or note whose change started it. |
| `ran_on` | The device the run ran on. |
| `run_number` | The run's number, for sessions. |
| `next_at` | The next run, for a waiting session. |
| `steps` | The latest 20 change summaries, oldest first. |
| `step_count` | The number of steps in all. |
| `browser` | On a browser task only: its state, its sites with their last steps, and what waits for the member. |

`finished` holds up to 10 runs that ended in the last 7 days, the latest first, one for each conversation or session. Left out are a workflow's tries on past notes, booking requests, failed runs that a second run took over, and records of changes made without a run. Each has:

| Field | Meaning |
|---|---|
| `id`, `writer`, `title`, `target` | As for a running item. |
| `status` | `done`, `failed` or `stopped`. |
| `at` | When the run ended. |
| `workflow_id` | The workflow it was a run of, or null. |
| `made` | How many changes it made. |
| `waiting` | How many of its changes wait for a review in "Needs you". The changes of a workflow on Suggest are not counted: they show where they apply. |
| `summary` | The first line of the error of a failed run, else of the reply, cut to 120 characters. |

`GET /api/v1/live` sends the event `working` with no contents to the member's full sessions when the answer changed, with AI on or off. Its `ready` event has `working: true` for a session that gets them.

`POST /api/v1/working/:id/stop` cancels the run. Given a workflow's id, it ends the workflow's session. It also clears a session's next run and drops sealed text held for it. It answers 404 when nothing was running. Both routes need a full session; tokens get 403.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Touch screen | "Stop" and "plan note" are 44 px high, and the whole first line beside "Stop" opens the record. | No effect. |
| Narrow window or phone | The same rows, with the title above the facts and the writer. | No effect. |
| E-ink | "Running" in place of the moving bar. | No effect. |
| Reduced motion | "Running" in place of the moving bar. | No effect. |
| Not today | The Timeline tab of another day shows no section. | No effect. |
| Scoped token | The routes are refused, and the section does not show. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sheet when it is open. | Same. |
| Click outside | Closes the sheet. | Same. |
| Navigate away | The list is kept and refreshes again on return. | The stop completes on the server. |
| Switch workspace | The list is that of the new workspace. | A stop in flight completes on the server. |
| Window hidden or closed | Refresh pauses. A run goes on in the server. | The stop completes on the server. |
| Server unreachable | The last list stays. | "Stop" fails and the row stays. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | No interaction. | No interaction. |
| Changed elsewhere | A run stopped or ended elsewhere leaves with the next refresh. | The stop answers 404 and the row goes. |
| Deleted elsewhere | The row goes with the next refresh. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** The member sees only their own runs. Full sessions only; tokens get 403.

**Encryption.** The title and steps are the summaries the server holds. A finished run whose text the server no longer holds has the writer's name as its title and "Done" in place of the reply's line. "Stop" drops sealed text the server held for a session.

**Offline and sync.** The list needs the server. Offline, the last list stays.

**Other devices and members.** A run started on another device shows here, with "on <device>". Another member's runs are not listed.

**History and undo.** "Stop" cannot be undone. Changes a run already made stay and keep their own receipts in [Activity](../shell/activity.md).

**Containers.** Per workspace.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension's workflow shows as a workflow row.

**AI and MCP.** The rows are the AI's runs and workflow sessions ([proposed actions](../ai/proposed-actions.md), [workflows](../workflows.md)).

**Notifications and webhooks.** No notification is made for a row.

**Preferences.** No preference changes the section.

## Edge cases

- With more than 3 rows, the first 3 show and "+N more" opens the rest.
- A run with no update for 15 minutes is no longer listed, except a browser task, which can wait for the member. No notice is sent for this, so its row can stay up to 5 minutes longer, until the stream opens again.
- A run that started and ended between two refreshes shows under "Recently finished".
- Turning on encryption clears the text of older runs, which can count as their last change: they can then show as finished just now.
- A waiting session shows no moving bar.

## Design choices

The design screen draws only the desktop row. The compact tile and the phone rows follow the same row with the title first, as a finished row has it, so a row looks the same before and after its run ends.

## Open questions and verification

- Contract cases: `working/running-runs-with-steps-and-target`, `working/last-finished-runs`, `working/stop-ends-a-run-and-its-session`, `live/working-notice-for-its-member`.

Verified against Aquamarine commit: Not yet verified against a running build.
