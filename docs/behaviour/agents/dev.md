# Dev agents

## Summary

Three standing agents in `community/agents/dev/`. Two follow the draft pull requests that the coding runner opens for tasks ([code changes on a runner](../ai/coding-on-runners.md)): the runner adds a "Draft PR: <address>" line to a task's notes, and these agents work from that line. The third lists the week's finished work. A member who has one of them is also offered [three note templates](#templates).

| Agent | Runs on | Starts | Level | Needs AI |
|---|---|---|---|---|
| Dev log | Server | Every hour | Ask | No |
| Pull requests | A runner with coding on | Every hour | Ask | No |
| What I shipped | Server | Fridays at 16:00 | Ask | No |

The plan's row (G39) names no level, so each starts on Ask: every change is a proposal the member accepts or dismisses in Needs you.

## Dev log

`dev_log` is a rule pass (`ai/workspace/dev_agents.rs`) that runs with AI off. It reads the member's tasks, and the unassigned ones, completed in the last 48 hours, at most 100. A task counts when its notes have a line starting "Draft PR:" followed by an https address; the first such line is used.

For each one it proposes `notes_append` on the daily note of the day the task was completed, on the workspace's clock. The text is the line `aq log` writes in that note's Journal section (`note_write::journal`):

- **Stamp:** the time the task was completed, `**HH:MM**`, with seconds added when the Journal already has an entry in that minute. Two lines in one run get stamps of their own.
- **Words:** "Done: [<task title>](<address>)". Square brackets in the title become spaces, so the title can't break the link.
- **Name:** in a workspace with other members, the member's name after the stamp, as `aq log` signs entries.

The text is sent as `## Journal` followed by the entry, so `notes_append` adds it at the end of the note's Journal section, or adds the section at the end of the note when it has none. The daily note is made when missing. A unit test checks that this lands where `journal::with_entry` puts it.

A pull request whose address any earlier line of the agent holds is never logged again, whether that line waits, was accepted or was dismissed. In a workspace whose notes are end-to-end encrypted the server can't write the daily note, so the pass proposes nothing and says the dev log waits for a device.

## Pull requests

`dev_pull_requests` is a workflow of one tool that runs on a device, with no model, also with AI off. Only a runner reads GitHub, so its due runs are listed for runners and never for an open app. A run:

1. The server offers the runner the addresses on the "Draft PR:" lines of the member's open tasks, and the unassigned ones: at most 10 tasks, those changed last first (`pull_requests` in the run's offer).
2. A runner with coding on reads each one as `pull_request_status` does, and sends what it read with the run's one step. One it may not read, or GitHub doesn't answer for, is left out.
3. When a pull request is merged, the server completes its task with `tasks_complete`. The Dev log then logs it on its next run.
4. When it is open and its checks are failing, the server proposes "Fix CI on <branch>" with `tasks_create`, its notes naming the address and up to 5 failing checks. It makes none while an open task has that title in any case, and none while its last one waits, or after it was dismissed, deleted or marked as won't do. Once that task is done, checks that fail again get a new one.

The reply reads "1 pull request merged. 1 pull request with failing checks. 1 pull request could not be read.", or "Nothing new on pull requests." A task it proposed to complete once is not proposed again. On a runner without coding the run changes nothing and replies "This needs a runner set up for code changes.". "Run now" waits for a runner that was seen in the last 30 minutes; with none, an open app takes the run and it gives that reply.

What GitHub answers is used only as names in a task: one line each, the branch in the title, which shows no Markdown, and each check as code in the notes, cut to 200 characters for a branch and 80 for a check.

An installed Pull requests agent moved to the tool with the update. One whose instructions its owner had changed, or that holds a key copy, stays as it was: a workflow with instructions, which needs a model and `pull_request_status`.

## What I shipped

`dev_shipped` is a rule pass that runs with AI off. Like every agent on the "Ready-made" tab, it is not there until the member adds it. It adds one section to the weekly note ([weekly notes](../notes/daily-note.md#weekly-notes)), or to today's daily note while the week has no note, since the server never makes a weekly note:

```markdown
## What I shipped

- [Fix login](https://github.com/owner/repo/pull/7)
- Water the plants
- [Tidy docs](https://github.com/owner/repo/pull/8)
```

- **Tasks:** those finished this week, the member's and the unassigned ones, in the order they were finished, at most 100. Subtasks are left out. A task with a pull request links it. In other titles, whatever would link, tag or format is escaped.
- **Dev log lines:** then the "Done: [title](address)" lines in the Journals of the week's daily notes whose pull request no task above has.
- **The week** starts on the "Week starts" day, on the workspace's clock. What is finished after the run is not added.
- **Once a week.** When the weekly note or one of the week's daily notes has the section, or the agent proposed it before, whatever became of it, the run replies "This week is written already." and writes nothing.
- **An empty week** writes nothing: "Nothing finished this week."
- **Several members:** the heading has the member's name, "What I shipped · Kim", and only the dev log lines they signed count, so each member has a section of their own.

Where notes are end-to-end encrypted it proposes nothing and says it waits for a device.

## Templates

"New note from template" offers "Decision record", "Incident" and "Postmortem" under "Dev", below the member's templates and those of extensions, while the member has one of the agents above (`clients/app/src/importers/dev_templates.ts`). They are headings only. Picking one makes a note with that title and those headings at the top level and opens it. One is left out once the member has a template of their own with its title. The group shows when the member's agents are read, so it is not there offline.

## Not built

- **D1 (GitHub issues as tasks):** not built. Without it the agent can't sort new issues, so "new issues sorted" in the plan's G39 row is left out. It needs a way to read a repository's issues into the workspace first.
- **D7 (dev log):** built here as the Dev log agent, on the Journal section `aq log` already writes. There is no separate dev log note.

## Design choice: where the pull request is read

1. **The server reads GitHub:** it holds no GitHub token, and giving it one would let every server pass reach the member's repositories.
2. **The runner reads GitHub (picked):** the runner already holds a token and an allowlist for `code_change`. `pull_request_status` reuses both, reads only, and answers fixed fields, so no other text from GitHub reaches the run.

## Kept tests

- `cargo test -p aquamarine-server --lib dev_agents`: the "Draft PR:" line table, the appended entry landing where `aq log` puts it, a title that can't break the link, and every Dev pack running a Dev pass, on the server or a runner.
- Contract case `audience-agents/dev-log`: a Journal line for each completed task with a pull request, none for an open task or one with no pull request, the accepted line in the daily note, no repeats, and a dismissal that sticks. Once daily notes are sealed, a new pull request gets the "waits for a device" reply and no line.
- Contract case `audience-agents/pull-requests`: the step as a runner sends it, with AI off: one completion and one "Fix CI on" task, no repeats while they wait or once dismissed, none where an open task has the title, and nothing without a runner's read.
- Contract case `audience-agents/what-i-shipped`: nothing in an empty week, one section with the finished tasks and the dev log lines, and none on a second run, also after the week gets a note.
- Contract case `audience-agents/ai-off-passes-call-no-model`: with AI off and a provider selected, the Dev log, Study and Studio passes each propose a change and send nothing to the provider.
- The runner's tests for `pull_request_status`, listed in [code changes on a runner](../ai/coding-on-runners.md#kept-tests).
