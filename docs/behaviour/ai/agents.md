# Agents working together

This document covers how a member's agents work together: Handoffs, Self-tuning and Ask in place. For the list of agents, the levels of their workflows and the weekly report, see [workflows and agents](../workflows.md#the-agents-tab).

## Handoffs

### Summary

A handoff lets one agent give a task to another of the same member's agents, with a written plan. The receiving agent starts working on the task at once. Only a run of an agent's workflow can hand a task on. An MCP client that calls the tool, whatever its token allows, gets "Only an agent's run can hand a task on." and nothing is read or changed. The member's own assistant and MCP clients do not get the tool.

The handoff is a change with a receipt in [Activity](../shell/activity.md) and follows the level of the workflow that hands the task on. A change an agent makes starts a workflow only by a tag it adds (see [a record gets a tag](../workflows.md)), so the handoff is the only other way one agent's work starts another's.

### The simple case

Sorter is working through a task "Book venue". It decides Planner should finish it and calls `tasks_hand_off` with the task, "Planner" and a plan. The task is now assigned to Planner. Sorter's plan goes into a note "Book venue" in System/Handoffs, under a section "Sorter to Planner". Planner's assigned-tasks workflow starts. Its prompt says Sorter handed the task on, includes the note's text and asks Planner to add to the note with `notes_append`.

In [Working now](../today/working-now.md), Planner's row names the task and has a line "From Sorter · plan note". "plan note" opens the note. Activity shows "Hand task Book venue to Planner".

### The interaction, event by event

#### Starting

The tool is `tasks_hand_off {id, agent, plan}`. `agent` is the receiving agent's name or user id. It must be one of the same member's agents. Nothing is written until every check below passes.

The handoff is refused, and nothing changes, when the receiving agent:

- has no assigned-tasks workflow (the one with a `task_assignee` condition);
- runs on a device;
- is off or paused;
- is held back by clock conditions;
- is already running. The answer is "<Name> is working on something else. Try again in a few minutes."

#### Limits

- A chain has at most 2 handoffs (A to B, B to C). A third is refused: "This work was already handed on twice. Finish the task yourself, or say in its notes what you need from the owner."
- Handing back to an agent already in the chain is refused: "That agent already had this work earlier in the handoff. ..."
- A chain whose runs keep failing stops at the workflow's own failure pause. 3 failed runs in a row pause it.
- From an agent's run, `tasks_update` or `tasks_create` naming another agent as assignee is refused: "To give a task to another agent, use tasks_hand_off with a plan."

#### The level

The handoff follows the [level](../workflows.md#what-moves-a-level) of the workflow that hands the task on.

| Tier | What happens |
|---|---|
| Auto | The handoff is saved at once and the receiving run starts. |
| Ask | The handoff waits in Needs you. The run starts when the member accepts. |

#### The plan note

All handoffs in one chain share one plan note in System/Handoffs, titled after the task. Each handoff appends a section "## <From> to <To>" with its plan. Where notes are end-to-end encrypted there is no plan note, and the run is told only who handed it on.

#### Finishing

Undo in Activity gives the task back to its previous assignee. If the run it started has not begun yet, Undo cancels that run. A run that has already begun goes on, and Undo does not stop it.

A handoff writes no notifications of its own.

### Edge cases

- A receiving agent that is busy refuses the handoff instead of queueing it. The handing agent can retry later or finish the task itself.
- On Ask, nothing changes until the member accepts. Every check runs again at that point, so a handoff accepted later can still be refused, and the change then shows as failed with the reason.
- Undo after the receiving run began gives the task back to its previous assignee while the receiving agent's run goes on.

## Self-tuning

### Summary

Self-tuning is a team agent the member installs from the agents gallery. When the member keeps dismissing one workflow's changes, it proposes new instructions for that workflow. The proposal always waits in Needs you, whatever its workflow's level, and the Auto offer never covers it.

### The simple case

Over a week the member dismisses five change sets from the agent Inbox sorter. The title names the agent, or the workflow when no agent owns it. Needs you then shows a card from "Tune dismissed workflows" titled "Change the instructions of “Inbox sorter”". Under the title it says "Dismissed 5 times in 14 days", then the old and new instructions are shown line by line in mono: removed lines start with − on a red tint and are struck through, and added lines start with + on a green tint. Accept saves the new instructions. Dismiss leaves the workflow as it was.

### The interaction, event by event

#### What starts a tuning

Dismissing a change checks the workflow whose run made it. A tuning is queued when all of these hold:

- in the last 14 days, the member dismissed changes from 5 or more of the workflow's runs, and took none of the changes in those runs;
- the workflow has instructions only: not a fixed tool or steps, not an extension's workflow, not a proposal, and not Self-tuning's own;
- no tuning proposal for the workflow is waiting, and none was made in the last 14 days. Only dismissals after the last tuning count.

The job does nothing when the member has no Self-tuning agent, when its workflow is Off, or when background work is paused.

#### What it proposes

- **AI on:** Self-tuning's model (the member's chosen model when it has none) gets the workflow's instructions and the kinds of change dismissed, with counts, such as "new tasks (4), task edits (2)". It never gets the text of the records. It answers with the full new instructions, using the cheap model and at most 600 output tokens.
- **AI off,** or when the model's answer is empty, unchanged or too long: a rule line is added after the instructions, such as "Propose fewer of these; 5 were dismissed: new tasks (4), task edits (2)."

When the instructions would pass 4,000 characters, nothing is proposed. A rule-line proposal reached no model, so the member can accept it with AI off. One the model wrote needs AI on, as other AI changes do.

#### Accepting and undoing

Accept saves the instructions the way the workflow editor does. The old settings are kept as a [version](../workflow-history.md), and copies of keys the workflow held are deleted. Accept is refused when the workflow's instructions changed after the proposal was made, or when the workflow is no longer instructions-only.

Undo in Activity puts the old instructions back, also as a new version. Undo is refused when the instructions were edited after the accept.

### Edge cases

- Dismissing a whole set queues the check once for each change, and the job runs at most once per workflow.
- When Self-tuning is on Suggest, its proposal still shows in Needs you, because it has no note to show in.

## Ask in place

### Summary

The member selects text in a note, types `@` and picks one of their agents. The agent runs its own instructions on the selection. What it proposes waits beside the selection as [change marks](change-marks.md): an edit to a line, or new text to insert below it. Nothing is saved until the member accepts it.

### The simple case

Kim selects the paragraph "We need a **hall** for 60." and types `@`. The selection stays, and a list of her agents opens at it. She types "wr" and presses Enter on Writer. The list becomes one line, "Ask Writer (optional)". She types "plainer" and presses Enter. Writer's run shows in [Working now](../today/working-now.md), on the note. When it ends, a hollow diamond sits by the paragraph. Its popover shows the line as Writer would write it, with "Update line" and "Ignore".

### The interaction, event by event

#### Starting

- `@` over a selection works in the rich and the source editor, typed or from a phone keyboard. The `@` is not typed into the note.
- The list shows only the member's own agents that have an instructions workflow on the server. Agents whose workflows are rules or fixed steps, such as Link gardener, are left out, and so are the Reviewer and Self-tuning, whose instructions the server runs itself. Typing filters the list; Backspace on an empty filter or Escape closes it.
- After a pick, the field "Ask <Name> (optional)" takes the focus. Enter asks, also with the field empty, which runs the agent's instructions alone. Escape or clicking away closes it and asks nothing.
- `@` with no selection still makes a task for the agent, as before.

The app sends `POST /agents/{id}/asks {page_id, block_from, block_to, ask}`. `block_from` and `block_to` are the note's blocks (paragraphs, headings, lists, quotes and code) that the selection spans, counted as change marks count them. The server reads those lines from the saved note, so no note text is sent, and the run gets them exactly as the note has them. Edits not yet saved are not part of the ask.

#### The run

The agent's first instructions workflow starts, the way "Run now" starts it: also when it is paused, and outside its clock conditions. The run is told the note's title and id, the selected lines and the member's words, and is asked to answer only with `notes_replace_line` (rewrite one of the lines) or `notes_insert_after` (add text below one of them).

Whatever the workflow's level, every change the run makes waits as a proposal, and none of them shows in Needs you. The Reviewer does not hold them back. When the run ends, it sends no notification, and a failed ask doesn't count toward the workflow's failure pause. Dismissing an ask's change doesn't count toward Self-tuning. The run counts in the agent's week on the Agents tab like any other.

#### The answer

The app waits for the run and then reloads the note's marks.

- **An edit** shows as a hollow diamond on the block. The popover shows the new line, with "Update line" and "Ignore".
- **New text** shows as a hollow diamond on the block of the line it goes below. The popover shows it as a draft card with "Insert below" (filled) and "Discard". Insert below adds the text after the end of that paragraph or list, set apart by blank lines.
- **On a phone,** or a note too narrow for the margin, the changes button lists them, each with the same two buttons.

When the run fails, a notice gives its reason. When it ends with no change, the notice reads "<Name> suggested no changes".

#### Refusals

| Case | Answer |
|---|---|
| AI is off | 403 "Turn on Use AI in Settings > Behaviour first." |
| Notes are end-to-end encrypted | The app runs the ask itself ([below](#encrypted-notes)). `POST /agents/{id}/asks` answers 409 and makes no run. |
| The agent has no askable workflow, or isn't the member's | 404 |
| The agent's workflow is already running | 409 "<Name> is working on something else. Try again in a few minutes." |
| The blocks are not in the note, or span more than 8,000 characters | 422 |
| The ask has more than 500 characters | 422 |

Asks share the member's AI rate limit with other runs.

### Edge cases

- A line that occurs twice in the note, or that was edited before Accept, can't be changed: Accept fails with "The line is in the note more than once." or "The line is no longer in the note."
- The run is asked for changes to the note only. If it proposes a change to another record anyway, that change waits only in that record's own marks, never in Needs you.
- A canvas has no lines, so an ask in one is refused.

### Encrypted notes

Where notes are end-to-end encrypted, the server can't read the selection, so the open app runs the ask. `POST /agents/{id}/asks/device {page_id, block_from, block_to}` starts the same run, with the same limits, and answers the agent's instructions. The app adds the lines, the member's words and, for a member alone in the workspace, the memory note, and asks the member's model itself. That text goes to the model's provider and never to the server.

The agent is offered only `notes_replace_line` and `notes_insert_after`, because the arguments of any other tool would tell the server what the note says. The app refuses a change to a line that isn't selected. It sends each other change sealed with the notes' key (`POST /ai/runs/{id}/asked_changes`), and the change waits in the margin as above. Accepting one encrypts the note on the device; Undo puts the earlier encrypted text back. AI history shows the run without the member's words.

- The app reads the lines from the note as the editor shows it, so edits not yet saved are part of the ask.
- A device without the notes' key says so and starts nothing.
- When the app closes in the middle, the changes sent so far stay, and the run fails after 15 minutes. Until then the agent answers that it is working on something else.
- In a browser, a model on the member's own computer can't be reached, and the notice says "Could not reach" its address.

## From MCP clients and extensions

### MCP

An MCP client sees the member's agents with `agents_list`: each one's id, name, kind, `level` and `can_ask`. `level` is the level its workflows share, and null when they differ. `can_ask` is true for an agent with a workflow that has the start "An outside client asks". That is a different list from the `@` list of ask in place.

`ask_agent {agent, input}` needs `run:workflows`, which the member ticks at sign-in. It starts the agent's first workflow with that start, as `workflows_run` would: `input` is data for the run, not instructions, a workflow that runs one tool takes none, and the workflow runs at most once in 5 minutes and 24 times in 24 hours. It answers `run_id`. Until the member allows the client for that workflow, the run reaches only what the client's scopes reach and its changes wait for the member, even on Auto. An agent with no such workflow, another member's agent and an id that is no agent all get the same refusal, so a client can't tell them apart. An extension's token and a token that carries keys are refused.

No MCP tool changes a workflow's level or accepts a change. Neither tool is offered to the app's own runs, so an agent can't ask another agent this way.

### Share what I'm working on

The OAuth consent page has a fourth box, "Share what I'm working on", unticked by default. Ticked, the token gets `read:workspace` and Share context is on for it, so `context_now` answers at once. Unticked, the client gets neither: `context_now` is refused for the missing scope and REST answers 403 on `/presence`. Turning Share context on later in Settings doesn't add the scope, so `context_now` stays refused for that token; the member signs the client in again instead.

### ui.marks in extension views

`ui.marks(recordId, { kind, empty })` shows a note's, task's or event's marks in an extension view: who made each change, its summary, "Saved" or "Waiting", and when. The app fills the list in, and only for an extension whose scopes read that kind of record. The extension never sees the list, nor a change's arguments or the text it replaced. Rows have no buttons; the member decides on the record itself. Extension records have no marks yet, so the list is empty for them.

## Not built

The extension manifest `agents` key, for packs that ship agents, is not built. It is planned for a later work package.

Handoffs were checked in the running product on 2026-12-20 (contract case `agents/handoffs`, and Working now driven at 1280 and 390).

Main code: `crates/aquamarine-server/src/routes/ai/workspace/handoff.rs`, `routes/workflows.rs` (`hand_off`, `Trigger::HandedOff`), `routes/working.rs`, `clients/app/src/ui/work-row.tsx`.

Ask in place: `crates/aquamarine-server/src/routes/ai/workspace/in_place.rs`, `routes/agents.rs` (`POST /agents/{id}/asks`), `routes/workflows.rs` (`ask_in_place`, `Trigger::AskedInPlace`), `clients/app/src/screens/reference_picker.tsx`, `clients/app/src/agent_tasks.ts`, `clients/app/src/screens/note_marks.tsx`. Contract case `agents/ask-in-place`.

MCP and extensions: `routes/agents.rs` (`for_client`, `ask_from_outside`), `routes/ai/endpoint.rs`, `routes/mcp_oauth.rs` (the fourth box), `clients/app/src/extensions/enhance.ts` and `host.ts` (`marksKind`). Contract cases `agents/asked-from-outside` and `mcp/oauth-sign-in`.
