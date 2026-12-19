# Agents working together

This document covers how a member's agents work together: Handoffs (built), Self-tuning and Ask in place (not built yet). For one agent's tier, share and report, see the [agents screen](agents-screen.md).

## Handoffs

### Summary

A handoff lets one agent give a task to another of the same member's agents, with a written plan. The receiving agent starts working on the task at once. Only a run of an agent's workflow can hand a task on. The member's own assistant and MCP clients do not get the tool.

The handoff is a change with a receipt in [Activity](../shell/activity.md) and follows the handing agent's tier. A change an agent makes never starts a workflow, so the handoff is the only way one agent's work starts another's.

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

#### The tier

The handoff follows the handing agent's [tier](agents-screen.md#what-moves-a-tier).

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

Not built yet.

## Ask in place

Not built yet.

## Not built

The extension manifest `agents` key, for packs that ship agents, is not built. It is planned for a later work package.

Handoffs were checked in the running product on 2026-12-20 (contract case `agents/handoffs`, and Working now driven at 1280 and 390).

Main code: `crates/aquamarine-server/src/routes/ai/workspace/handoff.rs`, `routes/workflows.rs` (`hand_off`, `Trigger::HandedOff`), `routes/working.rs`, `clients/app/src/ui/work-row.tsx`.
