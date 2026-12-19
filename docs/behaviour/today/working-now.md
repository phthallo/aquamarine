# Working now

## Summary

"Working now" is a section above Today's timeline that lists what is running for the member: AI runs and workflow sessions that wait for their next run. It shows only while something runs. Each row names the writer and the title, how far the run is, its latest steps, and a "Stop" button. A task an AI works on shows "<writer> is on it" in its timeline meta and in the Now row. A widget "Working now" shows the same rows in a tile.

The list comes from the server (`GET /api/v1/working`). It needs a full session; a scoped token gets 403.

## The simple case

The user asks the AI bar to plan next week and goes to Today. On the Timeline tab, above the timeline, a section "Working now" has one row: a violet dot, "AI" and "Plan next week", the line "run 1 · 2 changes · just now", an outline "Stop" button and a moving bar. Under it are two step lines. The user does nothing. When the run ends, the row goes, and the section goes with it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Hidden: nothing runs
    Hidden --> Running: a run or a waiting session appears
    Running --> Running: refresh (4 s)
    Running --> Stopping: Stop
    Stopping --> Running: the run is still going
    Stopping --> Hidden: the server cancels the run (commit)
    Running --> Hidden: the run ends
```

### Starting

The section shows on Today's "Timeline" tab, above the timeline, only while something runs. It holds up to 3 rows. Each row has:

- the writer's dot: violet for AI and agents, teal for workflows;
- the writer and the title;
- a line like "run 3 · 4 changes · 2 min", or "just now", plus "on <device>"; a waiting session shows "next run 16:00" instead;
- an outline "Stop" button;
- a moving bar while it runs (a solid line on e-ink, still under reduced motion);
- up to 3 step lines, with "N earlier" before them when there are more, the latest in bold while the run goes.

"+N running" below the rows opens a sheet "Working now" with every row and "Show more". The title opens what the run is on.

A task an AI works on shows "<writer> is on it" in its timeline meta and in the Now row.

### Ending at once

Looking at the section changes nothing. Opening a title and coming back leaves the rows as they are.

### Becoming extended

"Stop" shows the row as stopping and calls `POST /api/v1/working/:id/stop`.

### While extended

The row stays until the server answers. The list keeps refreshing.

### Finishing

The server cancels the run and the row goes. When this device drives a run of the member's local model, the request to the model that is in flight is aborted too.

The list refreshes every 4 seconds while something runs and every 30 seconds otherwise. It pauses while the app is hidden.

## The widget

"Working now" is a widget ([panes and widgets](../shell/panes-and-widgets.md)). It shows as many rows as fit the tile. Under 420 px wide the rows are compact: the meta line is above the title and the steps are left out. With nothing running it reads "Nothing running". It has a button that opens Today.

## The server

`GET /api/v1/working` lists the member's running AI runs (updated in the last 15 minutes) and waiting workflow sessions, newest first. It answers `count`, `items` and a `next` cursor. Each item has:

| Field | Meaning |
|---|---|
| `kind` | `run`, `workflow`, `session` or `waiting`. |
| `writer` | `{kind, name}` with kind `ai`, `workflow` or `agent`. |
| `title` | The prompt's first line cut to 120 characters, or the workflow's name. |
| `at` | When the run last changed. |
| `target` | The task asked about; else the note; else the first task or note the run changed. |
| `ran_on` | The device the run ran on. |
| `run_number` | The run's number, for sessions. |
| `next_at` | The next run, for a waiting session. |
| `steps` | The latest 20 change summaries, oldest first. |
| `step_count` | The number of steps in all. |

`POST /api/v1/working/:id/stop` cancels the run. Given a workflow's id, it ends the workflow's session. It also clears a session's next run and drops sealed text held for it. It answers 404 when nothing was running. Both routes need a full session; tokens get 403.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Touch screen | "Stop" is 44 px high. | No effect. |
| Narrow window or phone | The same rows, with the meta line above the title. | No effect. |
| E-ink | A solid line in place of the moving bar. | No effect. |
| Reduced motion | The bar is still. | No effect. |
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

**Encryption.** The title and steps are the summaries the server holds. "Stop" drops sealed text the server held for a session.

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

- With more than 3 rows, the first 3 show and "+N running" opens the rest.
- A run with no update for 15 minutes is no longer listed.
- A waiting session shows no moving bar.

## Design choices

The design screen draws only the desktop row. The compact tile and the phone rows follow the same row with the meta line above the title, chosen for one focal point.

## Open questions and verification

- Contract cases: `working/running-runs-with-steps-and-target`, `working/stop-ends-a-run-and-its-session`.

Verified against Aquamarine commit: Not yet verified against a running build.
