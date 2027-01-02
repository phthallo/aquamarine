# Working now

## Summary

"Working now" is a widget ([panes and widgets](../shell/panes-and-widgets.md)) that lists what is running for the member: AI runs and workflow sessions that wait for their next run. Each row has an icon for who runs it, the title, how far the run is, its latest step, and a "Stop" button. Under them are the last few runs that ended. On Today's timeline, a task an AI works on shows "<writer> is on it" in its meta and in the Now row; the timeline lists no runs.

The list comes from the server (`GET /api/v1/working`). It needs a full session; a scoped token gets 403.

## The simple case

The user has the "Working now" widget in a pane and asks the AI bar to plan next week. The widget has one row: a chat bubble, "Plan next week", "2 changes, just now", an outline "Stop" button and a moving bar. The user does nothing. When the run ends, the row goes, and "Plan next week" is the first row under "Recently finished".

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

The widget shows as many rows as fit its tile, and "+N more" for the rest. Each row has:

- an icon for who runs it, with a text name for screen readers: a chat bubble for the member's own question ("You asked"), a robot for an agent, a flow chart for a workflow;
- the title: what was asked of the AI, or the task or note a workflow or an agent works on, else the workflow's name; a daily note is named as its day ("18 Dec"); a long title is cut with an ellipsis;
- after the title, where there is room: "run 3" for a session, "on <device>", and the name of the workflow or the agent where the title is not that name;
- how far along it is, on one line: "4 changes, 2 min", or "next run 16:00" for a waiting session; a fact with no room is left out;
- an outline "Stop" button;
- its step lines: the latest one in the widget, cut with an ellipsis; up to 20 in the sheet, with "N earlier" before them when there are more. While a run uses a tool, the last line says what it is doing, such as "Searching Gmail…", in the same words as [the answer card](../ai/ai-bar.md). Between tools the sheet's last line is "Working…"; the widget shows the last change there, or "Working…" before the first one. A change names its fields in the same words as [Needs you](needs-you.md). A narrow tile leaves the step lines out;
- a moving bar while it runs; on e-ink and under reduced motion the word "Running" is there instead.

"+N more" below the rows opens a sheet "Working now" with every row, "Show more", and the last runs that ended under "Recently finished". The title opens what the run is on.

A [browser task](../browser-extension/browser-tasks.md) shows "finding sites", "ready to open", "2 of 4 sites", "needs you" or "paused", and one step line with the site at work. It has a moving bar only while steps are being taken or the sites are chosen. Its title opens the task in a sheet.

A refresh changes a row in place: the focus in it and its bar stay as they are.

A task an AI works on shows "<writer> is on it" in its timeline meta and in the Now row, with the widget or without it. The list is read while the widget or Today's "Timeline" tab shows.

### Ending at once

Looking at the widget changes nothing. Opening a title and coming back leaves the rows as they are.

### Becoming extended

"Stop" shows the row as stopping and calls `POST /api/v1/working/:id/stop`.

### While extended

The row stays until the server answers. The list keeps refreshing.

### Finishing

The server cancels the run and the row goes. When a row that holds the focus goes, the focus moves to the row after it, else to the one before it. It goes to the row and not to its "Stop" button. After the widget's last running row it goes to the first finished one, and after its last finished row to the first running one. When a session's "No changes" row is replaced by one with a result, or the other way round, the focus goes to the session's new row. When this device drives a run of the member's local model, the request to the model that is in flight is aborted too.

The list refreshes when the server's live stream ([records and sync](../foundations/records-and-sync.md)) tells of a change: a run started, ended, was stopped or began another step, a change was proposed, made or decided, a session's next run was set or cleared, or a browser task took a step. Changes within 0.3 seconds are read with one request. The text of a reply being written causes no refresh. The list also refreshes when the stream opens, when the server may have dropped notices, after "Run now", and when the app becomes visible.

While no stream is open, or the server's stream does not send these notices, the list refreshes every 4 seconds while something runs and every 30 seconds otherwise. The same timer tries again after a failed refresh. Refresh pauses while the app is hidden.

## The tile

Running and finished rows share four columns: the icon, the title, the result (150 px wide) and the time. The title of a finished row without a result takes that room too. These widths, and the two limits below, grow with the text on e-ink. A running row has how far along it is in the third column and "Stop" in the fourth. Where the list is 420 px wide or less (476 px on e-ink), in a tile or in the sheet on a phone, there is no time column and the third is 130 px wide: "Stop" and "Show all" start on the same left edge as the results, how far along a run is goes under its title, and a second line leaves out "and 1 more". A widget that narrow also leaves out the steps and the line "From <agent>". In a tile under 360 px wide (408 px on e-ink) the result goes under the title, in place of the second line, and only a red result keeps that line, after it: "Failed" and then the error. "Stop" is to the right of both lines. A title there takes two lines before it is cut, and the facts after it are left out. The widget has a button that opens Today.

A conversation that waits for an answer has not finished: its row, "Needs an answer", stands right under the running rows, above "Recently finished", in the widget and in the sheet. At least one shows, and the ones with no room count in "+N more".

Under these, the heading "Recently finished" lists the last runs that ended, those with changes to review first and then the latest first, as many as fit the room left. A tile 280 px tall or more keeps room for one of them while work runs. With nothing running the list has the tile to itself and shows at least one row. "Show all" beside the heading opens the sheet when some are left out. Where no finished row fits under the running rows, the heading and "Show all" show alone, if that line fits.

The widget is blank until the first answer. When that request fails it reads "Working now didn't load", with "Try again". With nothing running and nothing finished in the last 7 days it reads "Nothing running". After a good answer, a failed refresh leaves the last rows.

A finished row has the icon and the title of a running row, the result, and when the run ended ("5 min ago"). The result is the first of these that applies:

1. "Tries again in 5 min", in bold, when it failed and the server runs it once more;
2. "Failed", in bold red;
3. "Needs an answer", in bold, when it ended with a question to the member that is in "Needs you";
4. "In Needs you" while changes it proposed have [a card there](needs-you.md#one-place), or "2 to review" while others are not decided, in bold, with ", 1 failed" when a change could not be made;
5. "1 failed", or "2 changes, 1 failed" when others were made, in bold red, when a change could not be made;
6. "Stopped";
7. "Waiting for a device", when it made a change that a device has yet to save;
8. "3 changes";
9. "Dismissed", when the member dismissed a change or discarded the draft note it made, and none is left; undoing the discard brings back "1 change";
10. "Undone", when its changes were all undone;
11. "Notified you", when it changed nothing but sent the member a notification;
12. nothing, when it changed nothing.

The [Runs tab](../workflows.md#the-runs-tab) uses the same words for one run, and "No changes" for one that changed nothing. A row here counts a workflow's whole session.

A workflow's session is one row that counts the changes of all its runs. A conversation is one row with its first message as the title and the result of its latest one: after a dismissed change, a follow-up that changes nothing has no result. A day's journal entries share one conversation, so their row has the latest entry as its title, also after a reply to that entry's question. Changes from earlier questions are counted only while they are still to review. A run that failed has a second line with the cause (the error's first line, or "Step 2 stopped: …" without what the steps before it gave), and then "In Needs you" or "2 to review" when it also left changes to decide: "No model key. In Needs you". Where the line is short, the error is cut and the words after it stay whole. A run with a card in Needs you has the card's title as its second line, and "and 1 more" for a second card. Another run with changes has a second line that names the first one to review, else the first that failed, else the first that a device has yet to save, else the first one made: "Dentist: place to Harris Street, and 1 more". Before it stands "In Needs you. ", "2 to review. ", "1 failed. " or "In Needs you, 1 failed. " on a row that reads "Needs an answer". A row that reads "2 changes, 1 failed" has "Stopped. " or "Waiting for a device. " there when that is so too. A stopped run that changed nothing has "Notification sent" or "2 notifications sent" on its second line. Other rows have one line. The AI's reply is not shown.

A workflow's runs that left nothing (no change made, failed or to review, no notification, no question and no retry to come) are one row at the place of the latest, with "×3" beside the workflow's name. Those that read "Dismissed" are another such row, those that read "Undone" another, and those that failed with the same cause and left nothing another.

Pressing the row of a conversation whose card is open on this screen puts the cursor in that card's reply field. Otherwise a row that reads "Needs an answer" opens Today's "Needs you" tab with that question in view and focused; the question is dismissed there, not on the row. Pressing a row that reads "In Needs you" opens [the card](needs-you.md#one-place). Pressing another row of a workflow or an agent opens that workflow with its runs, and at the run when it failed. The row of a failed [browser task](../browser-extension/browser-tasks.md) opens the task in a sheet. Another AI run's row opens its conversation when this device has it, else Settings, History, where the whole conversation is open with that run in view.

## The server

`GET /api/v1/working` lists the member's running AI runs (updated in the last 15 minutes), their browser tasks that have not ended, and waiting workflow sessions, newest first. It answers `count`, `items` and a `next` cursor, and on the first page `finished`. Each item has:

| Field | Meaning |
|---|---|
| `kind` | `run`, `workflow`, `session` or `waiting`. |
| `writer` | `{kind, name}` with kind `ai`, `workflow` or `agent`. |
| `title` | The prompt's first line cut to 120 characters, or the workflow's name. |
| `at` | When the run started, or when a waiting session's next run is due. |
| `target` | The note asked in or the task handed on; else the task or note asked about; for a workflow, the first task or note whose change started it. |
| `ran_on` | The device the run ran on. |
| `run_number` | The run's number, for sessions. |
| `next_at` | The next run, for a waiting session. |
| `steps` | The latest 20 change summaries, oldest first. |
| `step_count` | The number of steps in all. |
| `step` | What a run is doing now, such as "Searching Gmail". |
| `browser` | On a browser task only: its state, its sites with their last steps, and what waits for the member. |

`finished` holds up to 10 runs that ended in the last 7 days, the latest first: the last of each conversation or session, one for all of a workflow's that left nothing, one for all of a workflow's with a change that was dismissed and none left, one for those whose changes were all undone, and one for all of a workflow's that failed with the same error and left nothing. Left out are a workflow's tries on past notes, booking requests, failed runs that a second run took over, records of changes made without a run, and captures that only started a workflow, once that workflow has a later run. The server does not store which run a capture started, so any later run of that workflow counts, also one that its schedule started. A capture that stays in the daily note, got a reply, linked words or changed something is listed. Each has:

| Field | Meaning |
|---|---|
| `id`, `writer`, `title`, `target` | As for a running item. `id` is the last run's. |
| `group_id` | The id of the conversation or the session. It stays the same when that runs again, so the row keeps the focus. |
| `status` | `done`, `failed` or `stopped`. |
| `at` | When the run ended. |
| `workflow_id` | The workflow it was a run of, or null. |
| `runs` | How many conversations or sessions the item stands for. Over 1 only for a workflow's that left nothing. |
| `asks` | True when the run ended with a question to the member that is in "Needs you". |
| `retrying` | True when the run failed and the server runs it once more within 5 minutes. |
| `made` | How many changes it made, with those that the app saves without asking. For a workflow's session, this and the counts below are of all its runs in the 7 days. For a conversation, they are of its last run. |
| `saving` | How many of `made` a device has yet to save. |
| `undone`, `dismissed` | How many of its changes were undone, and how many the member dismissed. |
| `failed` | How many of its changes could not be made. |
| `sent` | How many notifications it sent the member. `made` leaves them out. |
| `proposed` | How many other changes it proposed that are not decided, with those of a conversation's earlier runs. |
| `waiting` | How many of its changes wait for a review in "Needs you". The changes of a workflow on Suggest are not counted, as they show where they apply, except those to another service. |
| `cards` | The cards that these are on, by the id in the card's key. |
| `change` | `{tool, remote, summary}` of the first change in `proposed`, else of the first in `failed`, else of the first in `saving`, else of the first in `made`, else null. The summary names an update's fields in the app's words and is then cut to 120 characters. |
| `summary` | The cause of a failed run, cut to 120 characters, else empty. |

`GET /api/v1/live` sends the event `working` with no contents to the member's full sessions when the answer changed, with AI on or off. Its `ready` event has `working: true` for a session that gets them.

`POST /api/v1/working/:id/stop` cancels the run. Given a workflow's id, it ends the workflow's session. It also clears a session's next run and drops sealed text held for it. It answers 404 when nothing was running. Both routes need a full session; tokens get 403.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Touch screen | Rows, "Stop" and "plan note" are at least 44 px high, and the whole row beside the buttons opens the record. | No effect. |
| Narrow window or phone | No time column. | No effect. |
| E-ink | "Running" in place of the moving bar, and finished rows 56 px high. | No effect. |
| Reduced motion | "Running" in place of the moving bar. | No effect. |
| Scoped token | The routes are refused. | No effect. |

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

**Encryption.** The title, the steps and a finished run's named change are the summaries the server holds. A finished run whose text the server no longer holds has the writer's name as its title. "Stop" drops sealed text the server held for a session.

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

**Preferences.** No preference changes the rows.

## Edge cases

- A run with no update for 15 minutes is no longer listed, except a browser task, which can wait for the member. No notice is sent for this, so its row can stay up to 5 minutes longer, until the stream opens again.
- A run that started and ended between two refreshes shows under "Recently finished".
- Turning on encryption clears the text of older runs, which can count as their last change: they can then show as finished just now.
- A waiting session shows no moving bar.

## Design choices

The columns have fixed widths, so every title is cut at the same point and the results share a left edge at both sizes. A running row uses the same columns, so a row keeps its place when its run ends. The reply is left out because it repeats what the named change says.

## Open questions and verification

- Contract cases: `working/running-runs-with-steps-and-target`, `working/last-finished-runs`, `working/finished-with-a-dismissed-question`, `working/finished-with-a-failed-change`, `working/stop-ends-a-run-and-its-session`, `live/working-notice-for-its-member`.

Verified against Aquamarine commit: Not yet verified against a running build.
