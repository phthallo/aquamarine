# Time report

## Summary

The time report says where time went over a range of dates: the total minutes, the minutes of each day, and the minutes and task count of each project and each tag. It is built from ended focus sessions and from done tasks that have no session. The server serves it at `GET /reports/time`, MCP clients call it as `reports_time`, and extensions call it as `reports.time`. The Goals extension's Time tab and widgets read it.

| | |
|---|---|
| Route | `GET /reports/time?from=YYYY-MM-DD&to=YYYY-MM-DD` |
| Scopes | `read:tasks` and `read:focus` |
| MCP tool | `reports_time` with `from` and `to` |
| Extension API | `reports.time({ from, to })`, which needs `read:focus` and `read:tasks` and needs the server |

The report only reads. A write to `reports/time` is refused.

## The simple case

On Monday 14 Dec the person finishes a 50-minute focus session on "Essay", a task in the project Thesis (keyword thesis) tagged writing and uni. On Tuesday 15 Dec they tick off "Lab", a task of 30 minutes tagged uni, with no focus session. A request for 14 to 20 Dec answers:

- `minutes` 80, and `by_day` with 7 entries, of which 14 Dec is 50 and 15 Dec is 30;
- `by_project`: Thesis (keyword thesis, not archived) 50 minutes and 1 task, then "No project" 30 minutes and 1 task, with `project_id` null;
- `by_tag`: uni 80, then writing 50.

A request for 16 to 20 Dec answers `minutes` 0.

## The interaction, event by event

### The range

- `from` and `to` are dates written YYYY-MM-DD, and both days are included.
- With neither, the range is the last 7 days ending today. With only `to`, it is the 7 days ending that day. With only `from`, it ends today.
- A range covers at most 366 days.
- A date that isn't YYYY-MM-DD answers 400 `{ "error": "from must be YYYY-MM-DD" }` (or `to`). An empty value counts as not given.
- `from` after `to` answers 400 "from must not be after to".
- A range of more than 366 days answers 400 "A report covers at most 366 days".
- A token without `read:tasks` or without `read:focus` answers 403.

Over MCP, `reports_time` takes the same two dates and gives the same refusals as tool errors. It needs a token that holds `read:tasks` and `read:focus`.

### How minutes are counted

1. Every focus session that has ended and started inside the range counts its length. A session that started before the range, or has not ended, is not counted. A session counts entirely on the day it started.
2. A task done inside the range counts its length instead when none of its sessions is in the range. The length is the task's own duration, or when it has none the workspace's default task length (the `default_task_minutes` preference). It counts on the day it was done.
3. A task with a session in the range counts only through its sessions, so no time is counted twice.

Done subtasks count like other done tasks, each with its own length, so a done parent and its done subtasks all count. A session with no task counts under "No project" and under no tag.

Each task counts once, under its project, and under every tag it has. A task with two tags adds its minutes to both, so the tags can add up to more than `minutes`. The `tasks` count of a project is the number of different tasks that added time to it.

Each figure is rounded to whole minutes on its own, so the parts can differ from the total by a minute.

### Days and time zone

The range's days are the workspace's days in its time zone. A day begins at local midnight, and a session is placed on the local date of its start. `by_day` has one entry for every date in the range, with 0 on a day with no time. When no `to` is given, "today" is today in the workspace's time zone.

### The answer

```
{ from, to, minutes,
  by_day:     [{ date, minutes }],
  by_project: [{ project_id, name, keyword, archived, minutes, tasks }],
  by_tag:     [{ tag, minutes }] }
```

`by_project` and `by_tag` come with the most minutes first, and by name when equal. Time with no project has `project_id` null, the name "No project", `keyword` null and `archived` false.

Each project gets its own row, so two projects with the same name, such as an archived "Thesis" and a new one, give two rows. `keyword` is unique in a workspace and `archived` is true for an archived project; these tell such rows apart. When they don't either, the rows differ only by `project_id`.

## Interactions with other systems

- **Goals:** the Goals extension reads this report for the current week and for the last 8 weeks, and its Time tab reads it for each range. Offline it shows the connection message, as the report needs the server.
- **Workflows and AI:** the weekly goals review workflow calls `reports_time` for the last 7 days.
- **Tasks and focus:** the report does not change any task or session.

## Edge cases

- A session that runs past midnight counts wholly on the day it started.
- A task done in the range whose only session is outside the range counts its length in the range, as well as the session's time in its own range.
- A task with a session in the range and done after it counts only its sessions in the range.
- An unfinished session counts nothing.

## Open questions and verification

- Kept tests: the unit test `time_counts_each_task_once_under_its_project_and_each_of_its_tags` in `crates/aquamarine-server/src/reports.rs`, and a test of the default range and the 366-day cap in `crates/aquamarine-server/src/routes/reports.rs`. The contract cases `reports/time-by-project-and-tag`, `reports/time-refused` and `reports/time-mcp-tool` check the figures above, the 400s and 403, and the MCP tool.
- Not verified: a range that crosses a change of daylight saving time.
