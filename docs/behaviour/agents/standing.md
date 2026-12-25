# Standing agents

## Summary

Five standing agents in `community/agents/standing/` do routine work for the member: sort the inbox, sum up the time away, prepare and recap meetings, summarise clipped pages, and find time for tasks due soon. Each is an agent user with one or two workflows. The member adds one from the "Ready-made" tab of [Workflows and agents](../workflows.md#the-ready-made-tab), and its workflows start on Ask: every change they make waits in Needs you until the member moves them to Auto.

| Agent | Kind | Starts | Changes |
|---|---|---|---|
| Inbox sorter | tasks | Daily at 07:00, and when the member goes away | Moves inbox tasks to a project and sets a due day it reads from the task |
| Daily brief | notes | When the member comes back | None: its reply shows in Activity while "While you were away" is on |
| Meeting prep | people | 15 minutes before an event starts; 5 minutes after it ends | A "Prep" section in the event's note; a "Recap" section and proposed follow-up tasks |
| Clip summariser | research | A note is made | A "Summary" section at the top of a note in Saved |
| Deadline watcher | tasks | Daily at 08:00 | A scheduled time for each task due in the next 3 days that has none |

All five need AI. With AI off they don't run, and the Daily brief line doesn't show.

## Adding one

The tab and what "Add" does there are in [workflows](../workflows.md#the-ready-made-tab). "Add" makes the agent user with the pack's slug and adds each of its workflows at the level the pack names. If any step fails, the agent and the workflows already added are removed and the server's sentence shows. The five standing agents start on Ask; the Reviewer and some research agents name another level in their files ([research agents](research.md), [Reviewer](../ai/reviewer.md)).

`GET /agents` answers `slug`, `kind` and `description` for it from `community/agents/index.json`; an agent added by hand has them null.

## Daily brief

The workflow starts when the member comes back. Its reply is one line of at most 120 characters naming the thing that matters most now. `GET /presence/away` answers the first line of the newest finished run's reply since the member went away as `brief`, cut to 200 characters, while the member has AI on. [Activity](../shell/activity.md) shows it above the list while "While you were away" is on. The run's reply is also in the [Working now](../today/working-now.md) widget's "Recently finished".

## Encrypted notes

A standing agent reads what its workflow reads. Where notes are end-to-end encrypted, its run goes where any workflow's does: on the member's device when one is open, on their runner, with the key copy they gave the server, or it waits until one of those is there ([background runs](../workflows.md)). The Daily brief is told to say how many records wait instead of guessing at them.

## Offering Auto

A workflow that the member has on Ask, and whose changes the member keeps accepting, is offered Auto. It is the mirror of [Self-tuning](../ai/agents.md#self-tuning) and works for any workflow of the member's, with an agent or without (`ai/auto_offer.rs`).

**When.** The member accepted every change in 5 change sets of the workflow, each from a different run, in the last 14 days. A set counts once its 24 hours of Undo have passed with every change still applied, so the offer comes a day after the fifth accept at the earliest. No change of the workflow may have been dismissed or undone in those 14 days. Sets from asks in place, from replays, and changes the workflow saved itself don't count, and neither does a [left-off item](../ai/proposed-actions.md#left-off-items) that the member added, also once it is undone. A sent notification is not a change, so a run that only sent one is not a set. With AI off the offer still comes: it reaches no model.

**Never offered.** A workflow whose tools may reach other people or delete a record stays on Ask; the member can still move it under "Changes". The tools are judged as the workspace declares them: another service's tools, fetching web pages and publishing a note send something out, and a tool named `*_delete` or an extension's tool with the action `delete` deletes. A workflow is never offered when:

- it has a remote server or fetches web pages;
- one of its tool steps is such a tool, or is another service's;
- any change it ever made used such a tool or went to another service.

A model step (instructions) is not judged by the tools the model is handed, because the model is given every one of the workspace's own tools. Even on Auto, a run's deletes, publishing and changes to another service still wait in Needs you, so Auto doesn't let the workflow do them without asking.

**The offer.** One change in Needs you, in the group of the agent or the workflow: "You accepted all of Tidy the day's changes 6 times in 2 weeks. Let it save without asking?", naming the workflow, with "Turn on Auto" (the card's accept) and "Dismiss". It has no "Why?" link: the title says why. It always waits for the member, and a workflow has one offer at a time.

- **Turn on Auto** sets the workflow's level, as "Changes" does. It is refused, with "Tidy the day's level was changed since.", when the workflow is no longer on Ask. Only the member's own signed-in app may accept it. Undo puts the level back.
- **Dismiss** leaves the line "You can turn on Auto in Workflows" with a link that opens the workflow, and "Undo". A dismissed offer, or an accepted one that was undone, isn't made again for 60 days. Sets before the last offer never count again.
- An Undo of one of the workflow's changes while the offer waits takes the offer away.

**After switching.** The workflow's form reads "Auto since 21 Dec". The first run after the workflow went to Auto that saves changes sends a notification, "Tidy the day saved 3 changes without asking", "Each has Undo in Activity.", with "Back to Ask". After an undo it says so instead, for example "1 of 3 undone.". "Back to Ask" sets the workflow to Ask, with a notice "Tidy the day set to Ask" and Undo, and marks the notification read; a read notification has no button. Later runs send nothing, as Auto changes never notify.

## Kept tests

- `crates/aquamarine-server/src/routes/agents.rs`: `the_index_matches_each_standing_agent_pack`.
- `crates/aquamarine-contract/tests/cases/presence.rs`: `presence/away-lists-held-notifications` (the brief line with AI on and off).
- `clients/app/test/workflows_and_agents.test.tsx`: "adds a ready-made workflow with its agent, at Ask, and marks it added".
- `clients/app/test/activity.test.tsx`: "shows the Daily brief line above the changes made while you were away".
- `crates/aquamarine-contract/tests/cases/agents.rs`: `agents/auto-offer` (the trigger, the 24 hours of Undo, the 60 quiet days, Undo of the offer, the one notice of the first run on Auto, and workflows that publish, fetch or send out). `ai/workflows-run-now` keeps a saving run's `events_delete` waiting.
- `crates/aquamarine-server/src/routes/ai/auto_offer.rs`: `a_set_counts_once_its_undo_has_run_out`.
- `clients/app/test/needs_you.test.tsx`: "shows the offer of Auto in its agent's group with Turn on Auto, and a dismissed one points to its workflow".
- `clients/app/test/notifications.test.tsx`: "carries Back to Ask, which sets that workflow to Ask, and Undo puts Auto back".
