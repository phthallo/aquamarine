# Goals and Time

## Summary

Goals is a community extension (`community/goals`) with two tabs. "Goals" lists what the person is working towards. Each goal counts the tasks of one project, or of one tag, and the time spent on them this week against an optional weekly target. "Time" shows where the hours went by project and tag over a week, 30 days or 12 months. Both read the time report of the server. A weekly review note can be written from the Goals tab, and a Sunday workflow can add a "Next week" section to it.

| | |
|---|---|
| Scopes | `read:tasks`, `read:focus`, `write:notes` |
| Collections | `goals`, `reviews` |
| MCP tools | `goals_list`, `_get`, `_add`, `_update`; `goals_reviews`, `goals_new_review` |
| Workflow | "Weekly goals review" (`weekly_review`, Sundays at 18:00) |
| Widgets | Goals; Time this week |

Goals has no `read:notes`, so it can write a review note but never reads one back.

## The simple case

The person opens Goals and presses "New goal". They save "Finish the thesis" with Project "Thesis", 5 hours a week and Due 13 Mar. On Wednesday 10 Mar the list shows "Finish the thesis" with "1 of 2 tasks · 2h of 5h this week · Due in 3 days". The goal's page shows the open tasks, and beside them "1 of 2 tasks" with a bar and "Due in 3 days", and "2h of 5h this week" over a bar chart of the last 8 weeks. In Time, "This week" shows 2h 45m in total, 55m a day on average, and each project and tag with its hours.

## The interaction, event by event

### Paths

Goals tab:

| Path | Shows |
|---|---|
| `""` | Active goals, "Weekly review", and "Finished" |
| `new` | The goal form |
| `<goal>` | The goal's page |
| `<goal>/edit` | The goal form |

Time tab:

| Path | Shows |
|---|---|
| `""` | This week, Monday to today |
| `last-week` | The Monday to Sunday before this week |
| `30-days` | The last 30 days ending today |
| `year` | The last 365 days ending today |

A path that names a deleted goal shows "This goal was deleted" and a back link. The days and weeks are this device's, and weeks start on Monday.

### What a goal counts

- **Tasks:** with a project, the tasks of that project. With no project and a tag, the tasks that carry the tag, compared without regard to case. With both, only the project counts.
- **Time:** the minutes the time report gives that project, or with no project that tag, for the current week.
- **Hours a week:** an optional target. It is shown against the time.

### The time report

Both tabs and both widgets read `reports.time`, the server's `GET /reports/time`. It covers the dates from `from` to `to`, both included, at most 366 days. The report counts:

- the ended focus sessions that started in the range, by the workspace's local date;
- for a task done in the range that had no focus session in the range, the task's length instead (its own length, or the workspace's default when it has none).

Because of the second rule, no time is counted twice. A session with no task counts under "No project" and under no tag. A task counts once, under its project and under each of its tags, so the tags can add up to more than the total. Projects and tags come most minutes first. The extension passes only dates, and the report needs `read:tasks` and `read:focus`, both of which the extension holds. A token without `read:focus` is refused.

When the report can't be reached, the tabs and widgets still open and say so, as described below.

### The Goals tab

Active goals come first in their position, then by title, then "Weekly review", then "Finished" (done and dropped goals, with a count). Each row shows the title and a line of parts joined by " · ":

- "<done> of <all> tasks", when the goal has tasks;
- "<time> of <target> this week" when the goal has hours, a project or a tag, and the report is available, or "<time> this week" with no hours but a project or tag and some time this week. A goal with neither project nor tag shows no time;
- the due date, for a goal that isn't finished: "Due in 3 days", "Due today", "2 days overdue", or "Due 14 Mar" from 14 days out.

A finished goal's line starts with "Done" or "Dropped", followed by its other parts. A row with no parts reads "Nothing to count yet". With no goals the page reads "No goals yet" with "New goal". When every goal is finished it reads "Every goal is finished".

Time is written as "45m", "2h" or "2h 15m".

### The goal's page

The page has two columns. In a tile narrower than 720 px, and on a phone, they are one, the right one below the left. It follows the tile's width, not the window's. A part that has nothing to show is left out, and with nothing on the right the left column has the whole width.

Left:

- **Header:** the title, "Done" or "Dropped" for a finished goal, "Mark done" (or "Make active" for a finished goal), and a menu with "Edit" (key `e`), "Drop goal" (only while active) and "Delete goal".
- **The next step** that the [Goal keeper](../agents/standing.md#goal-keeper) suggests, below.
- **Open tasks:** a row for each open task, up to 50, with the full count when there are more. The app draws the rows: its own tick, the title, which opens the task, and the due date. Ticking is the app's own, with its Undo, the question about a blocked task, and offline, so the extension has no `write:tasks`. On a touch screen the tick and the switch below take a tap on 44 px, and the titles stand further from the ticks to make room. A goal whose tasks are all done, or that has none, has no list.
- **No project and no tag:** "Link a project or a tag to count its tasks and time" with "Edit", where the open tasks would be.

Right:

- **Progress:** "3 of 7 tasks" with a bar, and the due date as the list words it. A finished goal's reads "Due 13 Mar".
- **Time:** "1h of 3h this week", or "1h this week" with no hours, over a bar chart of the last 8 weeks, the current week to date. It is left out when no time was logged in them and the goal has no hours, and when any of the 8 weekly reports can't be fetched.
- **Goal keeper:** its switch, below.
- Why it matters, and the project's link, or with no project the tag.

#### The next step

While the switch is on and a suggestion waits, a card shows one: what to do as its title ("Mark out the corners of the raised bed", "Order the seeds by 8 Jan"), why, "Add task" or "Set due date" (the page's one filled button), "Dismiss", and "1 more" when another waits. They come in the order they were made. After a choice one line says "Task added", "Due date set" or "Dismissed", with "Undo", which has the focus, and the next step takes the card's place. Undo of a dismiss puts the step back, unless a run could not suggest it now: the goal is finished, deleted, encrypted or has no project or tag, its switch is off, its task is finished or has a due date, or two others wait. A note then says why, such as "Two suggestions already wait for this goal." Undo of an added one takes the task or the day back and reads "Undone": that step doesn't come again.

They are the same changes as in [Needs you](../today/needs-you.md), accepted and undone the same way. A decision in one place shows in the other, on every device. One accepted in both at once is made once, and the other press says "This change was already applied." A step whose task was finished, deleted or given a due date meanwhile can't be accepted, with the reason in a note. A new task goes to the project or tag that the goal has when the step is accepted, not the one it had when the step was suggested, unless the member put it elsewhere in Needs you.

#### The switch

"Goal keeper" is off for every goal at first. The switch is the member's own: another member doesn't see it. Turning it on the first time adds the agent, as "Add" does in [Ready-made](../workflows.md#the-ready-made-tab). A second goal, or a second device at the same moment, adds no second agent and no second workflow. Where another member has it already, this member's gets another name, such as "Lee's goal keeper". Turning it on also starts a paused workflow again, and adds an agent that was removed. Off hides what waits for the goal, here and in Needs you, and on shows it again.

Under the switch one line says how it stands:

| Line | When |
|---|---|
| "Suggests next steps once a day, with your AI model" | Off |
| "Checked today at 07:00", "Checked 24 Dec at 07:00" | On, with its last check, also one that asked no model because nothing had changed |
| "Not checked yet" | On, before the first check |
| "Couldn't check today at 07:00" | The last check failed |
| "Paused in Workflows", "Goal keeper was removed", "All background work is paused" | The member paused or removed it elsewhere. The switch shows off. |
| "AI is off" with "Open settings", "No AI model" with "Add a model" | The switch shows off |
| "Can't read end-to-end encrypted goals" | No switch |
| "Needs a connection" | Offline. The switch and the step's buttons don't work, and tasks can still be ticked. |

"Earlier suggestions" opens a list of at most five, newest first, each with "Added", "Dismissed" or "Your answer".

A finished goal, and one with no project and no tag, has neither the step nor the switch.

### The goal form

The form has "Goal" (required, up to 200 characters), Project, Tag ("Used when there is no project"), "Hours a week", Due and "Why it matters" (up to 2,000). Project lists only projects. The pickers send their choices joined by commas, and the form keeps the first project reference and the first tag, without a leading `#`. A record of another kind in Project, which an app of version 0.1.11 or older still lists, shows "Only a project can be chosen here." An empty "Goal" shows "Write the goal." An "Hours a week" of 0 or less shows "More than 0, or leave it empty". Each keeps the form with what was typed. A new goal opens its page with "Added <title>", an edit shows "Saved". An emptied field is removed.

### Done, dropped and deleted

"Mark done" and "Drop goal" set the status, and "Make active" clears it. What the Goal keeper had waiting for the goal is withdrawn when it is finished or deleted; making it active again doesn't bring that back, but the next check can suggest it again. Removing the extension withdraws it for every goal. The goals and their switches stay, and are looked at again once the extension is back. Undo of "Delete goal" brings the goal back with the Goal keeper off. The status note reads "Done: <title>", "Dropped <title>" or "<title> is active again", and has Undo, which sets the status it had. "Delete goal" deletes at once, without asking, and shows "Deleted <title>" with Undo, which brings the goal back with its id and tags.

### The weekly review note

Under "Weekly review" the page shows a link to this week's note, "Week of 8 March 2027", or "Not written for this week yet" with a "Write" button and a link to the last week's note, when there is one.

"Write" creates a note titled "Weekly review, week of 8 March 2027" and a `reviews` record with the week's Monday and the note's id. The status note reads "Wrote this week's review". The body is Markdown:

- a line "Week of <date>, <time> logged." when the report is available;
- for each active goal, a heading with its title, its progress line, and a ticked line "- [x] <task>" for each of its tasks done since Monday;
- "Time by project", with each project's hours, when the report has any. An archived project's name is followed by "(archived)".

It is written once for a week. When a `reviews` record for the week exists, "Write" is hidden and, if called, shows "This week's review is already written" and creates nothing. The extension never reads the note, so it never writes over what the person or the workflow added to it. Deleting the note does not remove the record, so that week's review is not written again.

### The weekly goals review workflow

When the server has AI available, the section shows a checkbox "Add a "Next week" section with AI on Sundays". It is ticked while the workflow is set up and enabled. Ticking it sets up the "Weekly goals review" workflow and shows "The weekly review gets a Next week section on Sundays". Unticking pauses it and shows "Paused the Sunday Next week section". Neither has Undo. With AI off for the workspace, the checkbox is not shown.

The workflow runs on Sundays at 18:00. It has no `saves` setting, so it asks first, and its changes wait for approval. Its instructions tell the agent to:

1. read the goals, the review records and the last 7 days of the time report, and the tasks of each active goal;
2. when a review note exists for this week's Monday, add a "Next week" section to it;
3. otherwise create "Weekly review, week of <Monday>" with one short section per goal (tasks done, hours against the target) and record it with `goals_new_review`;
4. write at most three plain lines under "Next week": a goal that got no time, a goal behind for its due date, and the one open task that would move a goal most;
5. use only numbers the tools returned.

### The Time tab

A menu in the page's header, "Range", has "This week", "Last week", "30 days" and "12 months". Choosing one replaces the last range in the history, so Back leaves the page. With a report, the tab shows:

- stats "Total", "A day on average" (the total divided by the days in the range) and "Tasks";
- a bar chart by day, or by week when the range is longer than 31 days;
- "By project", with each project's hours and tasks, and "By tag" when any task had a tag. A project's line also shows its keyword ("#thesis") and "Archived" when it is archived, so two projects with the same name can be told apart: "#thesis · 2 tasks" and "Archived · 1 task".

With no minutes it reads "No focus sessions or done tasks this week", or "... in this range" for the other ranges. When the server can't be reached it reads "Time needs a connection to your server".

### Offline

The goal list and the goal pages show the tasks alone, with no time. The review note is written without its time lines. The Time tab and the Time widget show the connection message.

### The widgets

"Goals" lists up to six active goals with their progress line. With none it reads "No goals yet". "Time this week" shows the total, a small chart by day and the top three projects, each with its keyword and "Archived" when those apply. It reads "No time logged this week" with no minutes and "Time needs a connection to your server" offline.

## Design choice

Options were drawn in [the trackers and goals options](../../design/trackers-goals/index.html).

## Interactions with other systems

- **Tasks and focus:** the extension reads tasks with `read:tasks` and the time report with `read:focus`. It writes nothing to them.
- **Notes:** `write:notes` lets it create the review note.
- **AI and MCP:**
  - An MCP client with `write:extensions` or `write:extensions:goals` adds and changes goals with `goals_add` and `goals_update`. `goals_update` with `status` done or dropped finishes a goal, and null makes it active.
  - A client with `read:tasks` and `read:focus` reads the same report with the `reports_time` tool, with `from` and `to` dates, and gets the last 7 days with none.
  - Capture sends a goal the person states to `goals_add`.
- **Goal keeper:** the app draws its parts of the page (`ui.part`), so the extension never sees a suggestion and can't accept one. An app without `ui.part`, such as 0.1.11, shows the open tasks as links, and neither the next step nor the switch.
- **Projects:** a project reference has the form `aquamarine/project-<id>`, from `projects_list`.

## Edge cases

- The report's dates are in the workspace's time zone, and the extension's weeks and days are this device's.
- A done task that has no length counts the workspace's default length in the report.
- The review note's title always uses the English form "8 March 2027". The date inside the note, the link text, the Due dates and the chart labels follow the workspace's date format ("8 March 2027" or "March 8, 2027"; "08/03/2027", "03/08/2027" or "2027-03-08" for the numeric formats), never the device's locale.
- Deleting the review note leaves its `reviews` record, so that week's review can't be written again.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/goals.test.ts`. It covers the next step, the switch and its states, a name or a workflow that is there already, the task rows, the page in an app without `ui.part`, progress from a project or a tag, the review note written once with its body, the offline case, what Project lists, saving and refusing a goal, the line on a goal with no project and no tag, done with Undo, the four Time ranges and the dates sent. The contract cases `reports/time-by-project-and-tag`, `reports/time-refused` and `reports/time-mcp-tool` check the report, its refusals and the `reports_time` tool. `extensions/trackers-entities-goals` checks that the manifests register, what the schemas refuse, and the MCP tools.
- Not verified: a "Weekly goals review" run against a real model.
