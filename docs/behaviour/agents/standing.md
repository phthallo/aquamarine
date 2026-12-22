# Standing agents

## Summary

Five standing agents in `community/agents/standing/` do routine work for the member: sort the inbox, sum up the time away, prepare and recap meetings, summarise clipped pages, and find time for tasks due soon. Each is an agent user with one or two workflows. The member adds one from "Add an agent" at the foot of the Agents screen ([Agents screen](../ai/agents-screen.md)), and it starts on Ask: every change it makes waits in Needs you until the member moves it to Auto.

| Agent | Kind | Starts | Changes |
|---|---|---|---|
| Inbox sorter | tasks | Daily at 07:00, and when the member goes away | Moves inbox tasks to a project and sets a due day it reads from the task |
| Daily brief | notes | When the member comes back | None: its reply is the welcome-back card's first line |
| Meeting prep | people | 15 minutes before an event starts; 5 minutes after it ends | A "Prep" section in the event's note; a "Recap" section and proposed follow-up tasks |
| Clip summariser | research | A note is made | A "Summary" section at the top of a note in Clippings |
| Deadline watcher | tasks | Daily at 08:00 | A scheduled time for each task due in the next 3 days that has none |

All five need AI. With AI off they don't run, and the Daily brief line doesn't show.

## Adding one

"Add an agent" lists every standing and research agent the member hasn't added, each with its name, its one-line description and an "Add" button. "Add" makes the agent user with the pack's slug, adds each of its workflows as an imported workflow file is read (paused, `saves` and `fetches` off), then sets the pack's tier, which turns the workflows on. The row leaves the list, the agent shows above with its tier, and a notice reads "<name> added, set to Ask". If any step fails, the agent and the workflows already added are removed and the server's sentence shows. The five standing agents start on Ask; the Reviewer and some research agents name another tier in their files ([research agents](research.md), [Reviewer](../ai/reviewer.md)).

An added agent's row shows its pack's description as what it watches, and it is grouped under its pack's kind when the workspace has more than 8 agents. `GET /agents` answers `slug`, `kind` and `description` for it from `community/agents/index.json`; an agent added by hand has them null.

## Daily brief

The workflow starts when the member comes back. Its reply is one line of at most 120 characters naming the thing that matters most now. `GET /presence/away` answers the first line of the newest finished run's reply since the member went away as `brief`, cut to 200 characters, while the member has AI on. The [welcome-back card](../today/welcome-back.md) shows it above the writers' lines.

## Encrypted notes

A standing agent reads what its workflow reads. Where notes are end-to-end encrypted, its run goes where any workflow's does: on the member's device when one is open, on their runner, with the key copy they gave the server, or it waits until one of those is there ([background runs](../workflows.md)). Changes a waiting run saves later are counted on the welcome-back card. The Daily brief is told to say how many records wait instead of guessing at them.

## Offering Auto

An agent the member has on Ask, and whose changes the member keeps accepting, is offered Auto. It is the mirror of [Self-tuning](../ai/agents.md#self-tuning) and works for any agent of the member's, standing or made by hand (`ai/auto_offer.rs`).

**When.** The member accepted every change in 5 change sets of the agent, each from a different run, in the last 14 days. A set counts once its 24 hours of Undo have passed with every change still applied, so the offer comes a day after the fifth accept at the earliest. No change of the agent may have been dismissed or undone in those 14 days. Sets from asks in place, from replays, and changes the agent saved itself don't count. With AI off the offer still comes: it reaches no model.

**Never offered.** An agent whose tools may reach other people or delete a record stays on Ask; the member can still move it in Settings, Agents. The tools are judged as the workspace declares them: another service's tools, fetching web pages and publishing a note send something out, and a tool named `*_delete` or an extension's tool with the action `delete` deletes. An agent is never offered when:

- one of its workflows has a remote server or fetches web pages;
- a tool step of its workflows is such a tool, or is another service's;
- any change it ever made used such a tool or went to another service.

A model step (instructions) is not judged by the tools the model is handed. Every agent has one, the workflow for tasks assigned to it, and the model is given every one of the workspace's own tools. Even on Auto, a run's deletes, publishing and changes to another service still wait in Needs you, so Auto doesn't let the agent do them without asking.

**The offer.** One change in Needs you, in the agent's group: "You accepted all of Close-out's changes 6 times in 2 weeks. Let it save without asking?", with "Turn on Auto" (the card's accept) and "Dismiss". It has no "Why?" link: the title says why. It waits whatever the agent's tier, and an agent has one offer at a time.

- **Turn on Auto** sets the tier as Settings, Agents does (`PUT /agents/:id/tiers`): the agent goes to Auto and its workflows save. It is refused, with "Close-out's tier was changed since.", when the agent is no longer on Ask. Only the member's own signed-in app may accept it. Undo puts back the tier and every workflow's switches as they were.
- **Dismiss** leaves the line "You can turn on Auto in Settings → Agents" with a link to the Agents screen and "Undo". A dismissed offer, or an accepted one that was undone, isn't made again for 60 days. Sets before the last offer never count again.
- An Undo of one of the agent's changes while the offer waits takes the offer away.

**After switching.** The agent's row on the Agents screen reads "Auto since 21 Dec" ([Agents screen](../ai/agents-screen.md)). The first run after the agent went to Auto that saves changes sends a notification, "Close-out saved 3 changes without asking", "Each has Undo in Activity.", with "Back to Ask". "Back to Ask" sets the agent to Ask as the Agents screen does, with a notice "Close-out set to Ask" and Undo, and marks the notification read; a read notification has no button. Later runs send nothing, as Auto changes never notify.

## Kept tests

- `crates/aquamarine-server/src/routes/agents.rs`: `the_index_matches_each_standing_agent_pack`.
- `crates/aquamarine-contract/tests/cases/presence.rs`: `presence/away-lists-held-notifications` (the brief line with AI on and off).
- `clients/app/test/agents.test.tsx`: "adds a standing agent with its workflows, at Ask, and stops offering it".
- `clients/app/test/welcome_back.test.tsx`: "puts the Daily brief line above the writers' lines, and shows the card for it alone".
- `crates/aquamarine-contract/tests/cases/agents.rs`: `agents/auto-offer` (the trigger, the 24 hours of Undo, the 60 quiet days, Undo of the offer, the one notice of the first run on Auto, and agents that publish, fetch or send out). `ai/workflows-run-now` keeps a saving run's `events_delete` waiting.
- `crates/aquamarine-server/src/routes/ai/auto_offer.rs`: `a_set_counts_once_its_undo_has_run_out`.
- `clients/app/test/needs_you.test.tsx`: "shows the offer of Auto in its agent's group with Turn on Auto, and a dismissed one points to Settings, Agents".
- `clients/app/test/agents.test.tsx`: "says since when an agent on Auto has been on it, in the workspace's date format".
- `clients/app/test/notifications.test.tsx`: "carries Back to Ask, which sets the agent to Ask as the Agents screen does, and Undo puts Auto back".
