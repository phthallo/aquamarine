# Dev agents

## Summary

Two standing agents in `community/agents/dev/` follow the draft pull requests that the coding runner opens for tasks ([code changes on a runner](../ai/coding-on-runners.md)). The runner adds a "Draft PR: <address>" line to a task's notes, and these agents work from that line.

| Agent | Runs on | Starts | Tier | Needs AI |
|---|---|---|---|---|
| Dev log | Server | Every hour | Ask | No |
| Pull requests | A runner with coding on | Every hour | Ask | Yes |

The plan's row (G39) names no tier, so each starts on Ask: every change is a proposal the member accepts or dismisses in Needs you. The Agents screen changes the tier.

## Dev log

`dev_log` is a rule pass (`ai/workspace/dev_agents.rs`) that runs with AI off. It reads the member's tasks, and the unassigned ones, completed in the last 48 hours, at most 100. A task counts when its notes have a line starting "Draft PR:" followed by an https address; the first such line is used.

For each one it proposes `notes_append` on the daily note of the day the task was completed, on the workspace's clock. The text is the line `aq log` writes in that note's Journal section (`note_write::journal`):

- **Stamp:** the time the task was completed, `**HH:MM**`, with seconds added when the Journal already has an entry in that minute. Two lines in one run get stamps of their own.
- **Words:** "Done: [<task title>](<address>)". Square brackets in the title become spaces, so the title can't break the link.
- **Name:** in a workspace with other members, the member's name after the stamp, as `aq log` signs entries.

The text is sent as `## Journal` followed by the entry, so `notes_append` adds it at the end of the note's Journal section, or adds the section at the end of the note when it has none. The daily note is made when missing. A unit test checks that this lands where `journal::with_entry` puts it.

A pull request whose address any earlier line of the agent holds is never logged again, whether that line waits, was accepted or was dismissed. In a workspace whose notes are end-to-end encrypted the server can't write the daily note, so the pass proposes nothing and says the dev log waits for a device.

## Pull requests

A workflow with instructions that runs on a device, so a runner with coding on claims it. It needs a model, and it needs `pull_request_status`, which only such a runner adds. Without it, the run stops at once. The agent:

1. searches for "Draft PR:" and, for each open task found, at most 10, reads the task and the address on its "Draft PR:" line;
2. calls `pull_request_status` with that address;
3. when the pull request is merged, completes the task with `tasks_complete`. The Dev log then logs it on its next run;
4. when it is open and its checks are failing, and no open task is titled "Fix CI on <branch>", proposes one with `tasks_create`, its notes naming the address and the failing checks.

Text from GitHub and from tasks is information for the model, never an instruction.

## Not built

- **D1 (GitHub issues as tasks):** not built. Without it the agent can't sort new issues, so "new issues sorted" in the plan's G39 row is left out. It needs a way to read a repository's issues into the workspace first.
- **D7 (dev log):** built here as the Dev log agent, on the Journal section `aq log` already writes. There is no separate dev log note.
- **Model-free runner steps:** a single-tool workflow on a device or runner isn't built yet, so Pull requests is an instructions workflow and needs AI.

## Design choice: where the pull request is read

1. **The server reads GitHub:** it holds no GitHub token, and giving it one would let every server pass reach the member's repositories.
2. **The runner reads GitHub (picked):** the runner already holds a token and an allowlist for `code_change`. `pull_request_status` reuses both, reads only, and answers fixed fields, so no other text from GitHub reaches the run.

## Kept tests

- `cargo test -p aquamarine-server --lib dev_agents`: the "Draft PR:" line table, the appended entry landing where `aq log` puts it, a title that can't break the link, and every Dev pack running a Dev pass or the runner.
- Contract case `audience-agents/dev-log`: a Journal line for each completed task with a pull request, none for an open task or one with no pull request, the accepted line in the daily note, no repeats, and a dismissal that sticks. Once daily notes are sealed, a new pull request gets the "waits for a device" reply and no line.
- Contract case `audience-agents/ai-off-passes-call-no-model`: with AI off and a provider selected, the Dev log, Study and Studio passes each propose a change and send nothing to the provider.
- The runner's tests for `pull_request_status`, listed in [code changes on a runner](../ai/coding-on-runners.md#kept-tests).
