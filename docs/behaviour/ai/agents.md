# Agents working together

This document covers how a member's agents work together: Handoffs, Self-tuning, Ask in place and Edit with an agent. For the list of agents, the levels of their workflows and the weekly report, see [workflows and agents](../workflows.md#the-agents-tab).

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

## Edit with an agent

### Summary

"Edit with an agent" in the note's menu asks one of the member's agents to edit the whole note while they keep writing in it. Its changes go into the note line by line, without a yes, because the member asked for them. Each has an Undo, and "Undo all" takes back the rest. An agent asked about selected text still waits for a yes ([ask in place](#ask-in-place)).

The item shows with Use AI on, for a note with text that is on the server, isn't locked and isn't a canvas, when the member has an agent that [ask in place](#starting) offers too. It is gone while an agent edits the note. Where notes are end-to-end encrypted it isn't there: the server can only put back the whole earlier text of a sealed note, so undoing one line would take the member's words with it.

### The simple case

Kim opens "Library bake sale" and chooses "Edit with an agent". She types "Make this clear enough to send to the volunteers", leaves Writer chosen and presses "Start" (or Ctrl+Enter). Above the note, in place of the edited time, stands "Writer is working" with "Stop". She writes on under "Volunteers". Above her, the line about the tables takes a light violet tint with a violet cursor at its end, and a moment later reads as Writer wrote it. Her own line stays where it is on the screen. When Writer is done the line above the note reads "Writer made 4 changes" with "Undo all".

### What becomes of a change

The app sends `POST /agents/{id}/asks {page_id, edit: true, ask}`. The run gets the note's text as the server has it, at most 400,000 characters, and the tools an ask in place gets. The note's text is given as text to edit, not as instructions. The agent is told to keep a line's files, pictures and links unless the member asks to remove them. Only its changes to lines of this note (`notes_replace_line`, `notes_insert_after`) go in by themselves. Any other change it proposes waits, as an ask's does. So do all of them once the run has read a web page, a picture or encrypted data, or writes to a published note after encrypted data.

- **The note is open.** The server holds the change for the app, which puts it in once typing pauses for 0.3 s, or after 2 s. It never goes in while an input method is open, or while the member selects or drags with the pointer. The caret, the selection and the member's undo list stay: Ctrl+Z never takes back a change of the agent.
- **The caret is in its paragraph.** The change waits until the caret leaves. When the run ends first, it stays beside the paragraph as a [suggestion mark](change-marks.md) with "Update line" and "Ignore".
- **The member writes in its paragraph.** The paragraph stays theirs, and the change waits beside it, also when they had written there before the agent came to it. Words added after the line are in the agent's version too. When the line itself was changed there is no version that keeps the member's words, and the change is dropped.
- **The note is closed,** or the window is hidden. The server saves the changes, also those it held.
- **Two devices, or another member.** The app in which the edit was started decides. After 10 seconds without a decision, another one of the member's that has the note open does. Text typed on any of them is merged by line.

"Stop" ends the run. What it has changed stays, with its Undo, and what was held is dropped. Nothing of a stopped edit goes in later, also when the note is closed. When the server is killed the line says "is working" until a server gives the run up, within 6 minutes of one running again, unless the member presses "Stop". An edit that failed isn't tried again by itself.

### Undo

- Undo of one change puts back its line and leaves the rest of the note, also after the member wrote elsewhere in it, after a reload, on another device and once the note was moved or archived. While what the agent wrote isn't in the note as it left it, the mark says "You edited this since" and has no Undo.
- "Undo all" undoes the changes of the last edit, newest first, and says how many it couldn't: "3 of 4 changes undone. …".
- The line above the note, with "Undo all", stays for 24 hours after the edit. After that the changes are behind the "Changes" button, as others are.

### On a phone

The line takes the place of Star, Publish and Writing mode, which are in the note's menu meanwhile, so that the text doesn't move. On an e-ink phone it takes the place of "Add property" too. The changes are in the "Changes" sheet.

### Edge cases

- The whole note is refused when it is empty ("The note has no text to edit.") or too long.
- A line that is in the note twice can't be changed. The agent is told so and can name another.
- When the edit changes nothing, a notice reads "<Name> suggested no changes".
- An agent does one thing at a time: "<Name> is working on something else. Try again in a few minutes."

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

Edit with an agent: `crates/aquamarine-server/src/routes/ai/note_edits.rs`, `crates/aquamarine-core/src/note_agents/in_place.rs`, `clients/app/src/screens/note_agent.tsx`, `clients/app/src/editor/take_rich.ts` and `note_edit.ts`. Contract case `agents/edit-an-open-note`. Vitest `clients/app/test/take_rich.test.ts`: text from outside goes in to the byte, leaves the caret and is on neither side's undo list.

MCP and extensions: `routes/agents.rs` (`for_client`, `ask_from_outside`), `routes/ai/endpoint.rs`, `routes/mcp_oauth.rs` (the fourth box), `clients/app/src/extensions/enhance.ts` and `host.ts` (`marksKind`). Contract cases `agents/asked-from-outside` and `mcp/oauth-sign-in`.
