# Task agents

## Summary

Standing agents in `community/agents/tasks/` that watch the member's tasks and time. Each one is a workflow whose tool step is a rule pass (`ai/workspace/task_agents.rs`): it needs no model, so it runs with AI off and sends nothing to a provider. A pass records each change it makes as a change of its run, with the workspace's own tools, so a run's changes are one set with an Undo for each, and the workflow's level decides whether they wait in Needs you. The passes are offered only to workflow tool steps; the in-app AI and MCP clients never see them.

| Agent | Starts | Tier | Needs AI |
|---|---|---|---|
| Stuck detector | Daily at 06:00 | Ask | Only for Split |
| Close-out | When the member goes away, and daily at 23:00 | Ask | No |
| Commitment catcher | Every hour | Suggest | No |
| Waiting-on | Daily at 09:00 | Ask | No |
| Best hours | Sundays at 18:00 | Suggest | No |
| Week defender | When an event is added, changed or deleted, and daily at 07:00 | Ask | No |

## Stuck detector

`tasks_find_stuck` flags the member's open tasks (theirs or no one's; not done, paused, snoozed, repeating or an extension's) that are stuck:

- **Moved:** changed 3 or more times in their due day or time. Moves are read from the change log, which keeps 90 days. Close-out's moves count too: a task moved to tomorrow three evenings running is stuck.
- **Idle:** 14 or more days past due and untouched for 14 days.

A flag whose task is no longer stuck goes. Needs you shows each flagged task as a card, by due date: the title, which opens the task, then "Moved 4 times" and "due 12 Dec" or "Overdue since 2 Dec", then:

- **Split** (the filled button): asks the member's model for 2 to 5 subtasks, the first a step of about 15 minutes. They wait as one change set of the Stuck detector, which takes the card's place. Hidden while AI is off, and for a subtask, which can't have subtasks.
- **Give to agent**: assigns the task to one of the member's agents.
- **Drop**: deletes the task, with Undo.
- **Keep**: the task is not stuck. It comes back after 3 more moves, or 14 days after Keep if it is still overdue and untouched.

Routes, for the member's own full session only:

- `GET /stuck_tasks`: `{stuck: [{task_id, title, parent_id, reason, moves, due_on, flagged_at, agent}]}`, oldest flag first, at most 50. `reason` is `moved` or `idle`; `agent` is `{id, name}` or null, and `parent_id` is null for a task that is no subtask.
- `POST /stuck_tasks/:task_id/keep`: 204, or 404 for a task not flagged.
- `POST /stuck_tasks/:task_id/split`: `{run_id, count}`. 403 with AI off; 422 with the reason when the model gave no subtasks, there is no model or the task is itself a subtask.

## Close-out

`tasks_close_out` runs once the workday is over: on a work day, at or after "Work ends", while the member is away or asleep. Each workday closes once, however often the member goes away that evening. It:

1. Looks at the member's open tasks due today or earlier, and those timed for today. At most 50; repeating tasks are left out. A task with a time moves to the same time tomorrow. A task with no time stays where it is. Due dates never change: only the member, or Study syncing an assessment, sets one.
2. Adds to tomorrow's daily note:

```markdown
## Close-out

Yesterday: 3 tasks done
Moved here: Call Sam, Book trains, Draft contract and 2 more
Slipped: Renew passport
First up: Call Sam
```

"Slipped" names the tasks with no time that were left, and is there only when there are some. "First up" is the first task already timed for tomorrow, else the first task moved. Task titles are escaped so nothing in them links, tags or formats.

A task whose time would be in the member's [hours without AI](../ai/proposed-actions.md#hours-without-ai) stays where it is, and the note doesn't name it. Week defender and Study's sessions look for time outside those hours.

Close-out starts on Ask, so the moves and the note wait as one set in Needs you. On Auto they are saved, each with its receipt and Undo. A task edited in the last 5 minutes is held until it goes idle (edit etiquette). Where notes are end-to-end encrypted, the note waits for one of the member's devices.

## Commitment catcher

`tasks_find_commitments` reads the notes the member edited since its last run that ended well, or in the last 25 hours for the first one, leaving out those edited in the last 2 minutes, which are still being written. A line that promises something to exactly one person in People becomes a task:

| Line | Task |
|---|---|
| `ill send maya the budget by friday` | "Send maya the budget", due Friday, linked to Maya |
| `Im gonna review Jordan's draft` | "Review Jordan's draft", linked to Jordan |
| `i promised to review sam's draft` | "Review sam's draft", linked to Sam |
| `promised sam to review his draft` | "Review his draft", linked to Sam |
| `told Maya I'd send the photos by fri` | "Send the photos", due Friday, linked to Maya |

The promise can be written "I'll", "ill", "I will", "I'm going to", "gonna", "I promised to", "I need to", "I should", "let me", "imma" and close spellings. The person may come first: "promised Sam to …", "told Sam I'd …" or "told Sam that I would …"; then the rest of the line names no one else. Names match in any case, by full name, first name, nickname or a whole other name, and a name of 5 or more letters with one letter wrong still matches. These lines are left: questions, headings, quotes, code, tables and checklist items; lines naming no one or two people; negations ("I won't"); and lines where someone else promises ("Will Maya send it", "she'll call").

The task quotes the promise, so on Suggest it waits as a suggestion on that line of the note, with Add; on Ask it waits in Needs you. Once it is added, the words of its title become a link to it and the rest of the line stays: "Good call. I'll draft the brief for Jordan by friday" becomes "Good call. I'll [Draft the brief for Jordan](…) by friday" ([where the link goes](../ai/proposed-actions.md)). Links and bold or other marks in the promise are left out of the title. Each line is read once, so a dismissed task does not come back. In a line that links to a task, only the text after the last such link is read, so a promise that has its task is not found again, and one written after it is. A line whose task title matches an open task, up to case and outer spaces, makes none, so editing a line after its task was added does not add it again. Notes and People records that are end-to-end encrypted are not read.

## Waiting-on

`tasks_draft_follow_ups` drafts a follow-up for each of the member's paused tasks linked to someone in People, once the task has been paused and untouched for 3 days. It writes from a template, with no model:

> Hi Maya, just checking in on "Contract back from Maya". Any news?

The draft shows in Needs you, on a card from Waiting-on: the task, "Waiting on Maya Okafor", the words, then **Copy** (filled) and **Mark sent**. Nothing is ever sent from Aquamarine. Mark sent logs a message with the person in People (sealed on the device where People is encrypted), and a new follow-up comes only after the task waits 3 more days. Resuming or finishing the task drops its draft.

The draft is not written into the person's note: it is a message the member may never send, and People keeps what happened, which Mark sent records.

Routes, for the member's own full session only:

- `GET /follow_ups`: `{follow_ups: [{id, task_id, title, person_ref, person, text, created_at, agent}]}`, oldest first. `person` is the person's name, or null where their record is sealed.
- `POST /follow_ups/:id/sent`: 204, or 404 for one already sent or not theirs.

## Best hours

`tasks_best_hours` finds the member's best 2 hours of the day from the last 28 days, on the workspace's clock. Each half hour scores the minutes of the member's focus sessions in it, plus 15 for each task finished in it (theirs or no one's). The 2 hours with the highest score win, the earliest on a tie. A session left running counts for at most 3 hours. Sessions with no member, from before sessions recorded one, count as the member's in a workspace of one. With fewer than 8 sessions and done tasks, or all of them on fewer than 3 days, the member has no best hours, and any found before are cleared.

Today's timeline shows them while they are ahead or running: a line at their start, "Best hours, until 11:00", and the timeline's line turns green from there to the last row that starts before they end. The home page's Today shows a sample band. Nothing is changed or proposed. [Autoplan and Replan](../tasks/autoplan.md#best-hours) put a long task into them first.

- `GET /best_hours`: `{best_hours: {start: "09:00", end: "11:00"}}`, or `{best_hours: null}` before any are found. For the member's own full session only.

## Week defender

`events_defend_focus` keeps the member's weekly focus time on the calendar. The member sets it in Settings, Workday, "Focus time a week" (`focus_floor_hours`, 0 to 40 hours, default 6, 0 is off). It is each member's own setting, so a plain member can change it.

Each run adds up this week's Focus blocks: events titled "Focus" (any case), with each occurrence of a repeating one, from the start of the week (`week_start`) to its end. Blocks the member made count the same as the agent's. While they come to less than the weekly focus time, the run proposes one `events_create` named "Focus":

- It goes in the first free stretch of 60 minutes or more in the member's work hours on a work day, from now to the end of the week. Events and scheduled tasks are busy time. All-day events are not.
- It lasts what the week still needs, at least 1 hour and at most 2 hours, and never longer than the free stretch.
- One at a time: while a block this agent proposed still waits in Needs you, a run proposes nothing.
- A block the member declined or undid keeps the agent off that day for the rest of the week.

The pack starts on Ask, so the block waits in Needs you. Accepting it adds the event as a change by the AI, and the AI's changes start no workflow, so an accepted block does not start Week defender again. The next run comes on the member's next calendar change or at 07:00.

Where calendar events are end-to-end encrypted, their titles can't be read, and the run proposes nothing.
