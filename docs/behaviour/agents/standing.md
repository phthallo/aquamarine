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

## Kept tests

- `crates/aquamarine-server/src/routes/agents.rs`: `the_index_matches_each_standing_agent_pack`.
- `crates/aquamarine-contract/tests/cases/presence.rs`: `presence/away-lists-held-notifications` (the brief line with AI on and off).
- `clients/app/test/agents.test.tsx`: "adds a standing agent with its workflows, at Ask, and stops offering it".
- `clients/app/test/welcome_back.test.tsx`: "puts the Daily brief line above the writers' lines, and shows the card for it alone".
