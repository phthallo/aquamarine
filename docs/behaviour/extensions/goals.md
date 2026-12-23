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

The person opens Goals and presses "New goal". They save "Finish the thesis" with Project "Thesis", 5 hours a week and Due 13 Mar. On Wednesday 10 Mar the list shows "Finish the thesis" with "1 of 2 tasks · 2h of 5h this week · Due in 3 days". The goal's page shows the stats "Tasks done 1 of 2", "This week 2h of 5h" and "Due 13 Mar", a progress bar, a bar chart of the last 8 weeks and the open tasks. In Time, "This week" shows 2h 45m in total, 55m a day on average, and each project and tag with its hours.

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

The header shows the title, "Done" or "Dropped" for a finished goal, and these actions: "Mark done" (or "Make active" for a finished goal), "Edit" (key `e`), "Drop goal" (only while active) and "Delete goal". Under it:

- the project link, or with no project the tag;
- stats: "Tasks done", when there are tasks; "This week", with a project or tag; and "Due", with the days left as its hint while the goal is active;
- a progress bar of the tasks with its percentage;
- a bar chart of the last 8 weeks of time, the current week to date;
- "Why it matters", when written;
- "Open tasks", up to 10 links, with the full count. It reads "Every task is done" or "No tasks yet" when there are none.

A goal with no project and no tag shows "Link a project or a tag to count its tasks and time" with "Edit". If any of the 8 weekly reports can't be fetched, the "This week" stat and the chart are left out.

### The goal form

The form has "Goal" (required, up to 200 characters), Project, Tag ("Used when there is no project"), "Hours a week", Due and "Why it matters" (up to 2,000). The pickers send their choices joined by commas, and the form keeps the first project reference and the first tag, without a leading `#`. An empty "Goal" shows "Write the goal." An "Hours a week" of 0 or less shows "More than 0, or leave it empty". Either keeps the form. A new goal opens its page with "Added <title>", an edit shows "Saved". An emptied field is removed.

### Done, dropped and deleted

"Mark done" and "Drop goal" set the status, and "Make active" clears it. The status note reads "Done: <title>", "Dropped <title>" or "<title> is active again", and has Undo, which sets the status it had. "Delete goal" deletes at once, without asking, and shows "Deleted <title>" with Undo, which brings the goal back with its id and tags.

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

The goal list and the goal pages show the tasks alone, with no time and no "This week" stat. The review note is written without its time lines. The Time tab and the Time widget show the connection message.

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
- **Projects:** a project reference has the form `aquamarine/project-<id>`, from `projects_list`.

## Edge cases

- The report's dates are in the workspace's time zone, and the extension's weeks and days are this device's.
- A done task that has no length counts the workspace's default length in the report.
- The review note's title always uses the English form "8 March 2027". The date inside the note, the link text, the Due dates and the chart labels follow the workspace's date format ("8 March 2027" or "March 8, 2027"; "08/03/2027", "03/08/2027" or "2027-03-08" for the numeric formats), never the device's locale.
- Deleting the review note leaves its `reviews` record, so that week's review can't be written again.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/goals.test.ts`. It covers progress from a project or a tag, the review note written once with its body, the offline case, saving and refusing a goal, done with Undo, the four Time ranges and the dates sent. The contract cases `reports/time-by-project-and-tag`, `reports/time-refused` and `reports/time-mcp-tool` check the report, its refusals and the `reports_time` tool. `extensions/trackers-entities-goals` checks that the manifests register, what the schemas refuse, and the MCP tools.
- Not verified: a "Weekly goals review" run against a real model.
