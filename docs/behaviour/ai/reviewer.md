# Reviewer

## Summary

The Reviewer is a standing agent that looks at another agent's set of proposed changes when its run ends, before [Needs you](../today/needs-you.md) shows the set or a notification says it waits. It holds a set back when the set is stale or repeats one that already waits, and it can show a set inside an older one when the two do the same job. It never accepts or dismisses a change. Every hold is one click from Needs you and has an Undo in [Activity](../shell/activity.md).

A member has at most one Reviewer. It is installed from the standing agents in `community/agents/standing/reviewer.json` and appears on the [Agents screen](agents-screen.md) like any agent, with a tier. It starts on Auto.

The checks in the first pass use no AI and run with AI off. Only the overlap check calls a model.

## The simple case

Sorter proposes "Add task Call Maya". Its run ends, and Needs you shows one card, so the sidebar count is 1. Later Planner proposes "Add task call maya " in a run of its own. The Reviewer sees that every change in Planner's set already waits from Sorter and holds the set back. The count stays at 1 and no notification is sent for Planner's run.

Beside Planner's name in Needs you the member sees "1 held back" and a "Show" link. Pressing "Show" opens the held set in Planner's group: its title, then "Held back: Already waiting from Sorter." with "Restore". The member leaves it alone. The Reviewer's hold shows in Activity as "Held back Planner's changes: Already waiting from Sorter." with Undo.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Waiting: a run ends with changes waiting
    Waiting --> Held: stale or repeated, Reviewer on Auto
    Waiting --> Noted: stale or repeated, Reviewer on Ask or Suggest
    Waiting --> Checking: overlaps an older set, Reviewer on Auto
    Checking --> Merged: model says merge
    Checking --> Waiting: model says no, or the check is skipped
    Held --> Waiting: Restore or Undo in Activity
    Merged --> Waiting: Restore or Undo in Activity
    Held --> [*]: Accept or Dismiss
    Waiting --> [*]: Accept or Dismiss
```

### Starting

The review runs as an agent's workflow run ends, inside the same step that counts the run's changes for the "N changes to review" notification. It runs first, so held sets are left out of that count.

It happens only when all of these hold:

- The run reached done. Failed runs, replays and retries are not reviewed.
- The run belongs to one of the member's agents. A run of the Reviewer's own is never reviewed, and neither is a run of an agent on Suggest.
- The member has a Reviewer that is not Off. With no stored tier, the Reviewer's workflows decide: all disabled or none is Off, any enabled one that saves is Auto, otherwise Ask.
- The run left changes waiting. A change an agent saved without asking, a change waiting for the edit etiquette, and a change from a remote MCP server are not part of the set.
- The run has no review yet.

Only whole sets are reviewed. The Reviewer never holds part of a set.

### The rule pass

The rule pass needs no AI. It looks at the run's set first for staleness, then for a repeat. The first reason found is the one kept.

1. **Stale.** A change in the set is about a note, task or event, and since the run started:
   - the record was deleted: "The note was deleted.", "The task was deleted." or "The event was deleted.";
   - the note was archived: "“Sponsor packets” was archived." for a note, or "The note was archived.";
   - someone other than an agent changed the record: "“Sponsor packets” changed after Sorter proposed this."

   The title shows when the workspace's notes are not end-to-end encrypted and the title is not blank. Otherwise the line names the kind, "The task changed after Sorter proposed this."
2. **Duplicate.** An older waiting set from another run already has every change in this set. Changes compare by tool and arguments, with object keys in any order, and with titles and names trimmed and case-folded. The reason is "Already waiting from Sorter." It names the agent that proposed the older set. If several older sets repeat it, the newest one is named.

Older sets that count are the member's waiting sets: not held, not saved without asking, not from the Reviewer and not from an agent on Suggest.

### The overlap check

A set overlaps an older one when it shares a record with it but is not a repeat. Two changes share a record when they change the same existing record, or when both create a record of the same kind with the same title, trimmed and case-folded. A repeat wins over an overlap, and the newest overlapping set is the one checked.

An overlap is checked only when the Reviewer is on Auto. The server queues a job, `ReviewOverlapJob`. When it runs it checks again, and does nothing when any of these is true:

- AI is off for the member.
- The member paused background work.
- The workspace's notes are end-to-end encrypted.
- The member's Reviewer already sent 20 checks today (counted from midnight). A check counts when it is sent, so a failing model still uses it up.
- Either set was decided in the meantime, or the newer set already has a review.
- No model is available. It uses the Reviewer's own model, or else the member's chosen one.

Otherwise the job sends the summaries of the two sets, 100 lines at most, to the model. The model answers whether the newer set does the same job as the older one and gives a one-line reason. A reason is cut at the first line break and at 120 characters, with "…" at the end when cut. When the answer is not a merge, or the request fails, nothing happens and both sets stay as they were.

On a merge, the newer set is held and shows inside the older set's card. The card carries the line "With Planner's changes: Both move Budget's due date." naming the agent of the newer set. Both sets are decided together by the older card's buttons.

With AI off, overlapping sets stay as they are.

### The tier

| Tier | What the Reviewer does |
|---|---|
| Auto | Holds stale and repeated sets and merges overlapping ones. Each is its own saved change with Undo. |
| Ask | Holds nothing. A card the rule pass found something about shows "Reviewer: <reason>". |
| Suggest | Same as Ask. |
| Off | Nothing. |

On Ask and Suggest the finding is stored with no hold, and the overlap check does not run.

### Finishing

On Auto each hold is the Reviewer's own applied change (`needs_hold`), filed under a run of its first workflow. In Activity it shows as the Reviewer's with Undo, and on the Agents screen it counts in the Reviewer's done, undone and kept share like any change of an agent.

"Restore" on a held card and "Undo" in Activity do the same: they delete the hold. The set waits in Needs you again and counts again. Putting a set back does not lower the Reviewer's tier, unlike undoing a change an Auto agent saved without asking ([agents screen](agents-screen.md#what-moves-a-tier)).

The Reviewer never accepts or dismisses a change. A held set is decided by the member after "Restore", with the card's usual buttons ("Add" or "Accept all", and "Dismiss"). On a card that shows a merged set, the accept button and "Dismiss" decide the changes of both sets, and "Restore" on the card's "Includes <agent>'s change." line separates the merged set into its own card again.

## What Needs you shows

- Agents' sets are grouped by agent. Each group has the agent's name under a violet dot. Sets of no agent come first, with no heading and no held line: the AI, MCP clients and workflows with no agent.
- A group shows 3 sets, then "+N more". At the foot of the group, in the same row, a quiet line reads "Reviewer held back N" with a link button "Show" that turns into "Hide". It has no badge and no pill.
- A held card says why: "Already waiting from Sorter." with "Restore" beside it, then the usual card.
- A merged set shows inside the older set's card, never in the held list.
- A Suggest agent's sets no longer show as cards. They show only as [change marks](change-marks.md).
- The server's `GET /needs` count, the app's Needs you count and the notification leave held sets out. The Agents screen's "waiting" count and the weekly report still count them.

## Installing it

- `POST /settings/agents` with `slug: "reviewer"` and a name. A member has one agent for each slug, so a second answers 422 "You already have this agent". An agent made with a slug gets no assigned-tasks workflow.
- The pack's workflow, "Review waiting changes", through `POST /workflows` with `agent_id`.
- `PUT /agents/{id}/tiers` with `auto`.

The workflow has no starts. It saves, runs on the server and has no tool. The Reviewer's reviews do not run through it: they happen as other agents' runs end. The workflow exists so the Reviewer's changes have a place in Activity and on the Agents screen.

## Why Auto is the default

Standing agents start on Ask. The Reviewer starts on Auto, for these reasons:

- It never accepts or dismisses anything. All it does is move a set out of Needs you until the member asks to see it.
- Every hold is one click from Needs you ("Show", then "Restore") and has an Undo in Activity.
- On Ask its own holds would need asking. Each would be a card in Needs you, and cutting the cards in Needs you is the reason it exists.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Tier | Auto holds and merges. Ask and Suggest add a reason line only. Off does nothing. | Changing the tier affects later runs. Holds already made stay held. |
| AI off for the member | The rule pass runs and the overlap check is skipped. | No effect. |
| Background work paused | The overlap check does not run. | No effect. |
| Encrypted workspace | The rule pass runs. Reasons name the kind, not the title. The overlap check does not run. | No effect. |
| Daily limit | After 20 overlap checks in a day, none run until the next day. | No effect. |
| Narrow screen | The same group, line and cards. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Nothing to cancel. | Nothing to cancel. |
| Click outside | No effect. | No effect. |
| Navigate away | Nothing is decided. Whether "Show" stays open is not confirmed. | A "Restore" already sent completes. |
| Switch workspace | The groups are those of the new workspace. | A "Restore" in flight completes on the server. |
| Window hidden or closed | Holds are stored on the server and stay. | A "Restore" already sent completes. |
| Server unreachable | The groups stay as the device holds them. | "Restore" fails and shows its error. The set stays held. |
| Signed out | Needs you closes with the shell. | Same. |
| Key unavailable | Reasons are plain text with no record title when notes are encrypted. | No interaction. |
| Changed elsewhere | A hold or a restore made on another device shows after the next refresh. | "Restore" on a hold already undone elsewhere fails with the server's message. Not confirmed. |
| Deleted elsewhere | A record deleted after the review does not change the hold. Nothing reviews the set again. | Accepting the set fails and the change shows as failed. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** The Reviewer belongs to one member and reviews only that member's agents' sets. Installing and changing it needs a full session. API tokens are refused on agent routes.

**Encryption.** In a workspace with end-to-end encrypted notes, reasons leave out titles and no summary is sent to a model. The overlap check is skipped.

**Offline and sync.** Reviews happen on the server. "Restore" goes straight to the server and is not queued.

**Other devices and members.** A hold is stored on the server, so every device of the member sees it. Other members do not see the Reviewer.

**History and undo.** Each hold on Auto is a receipt in Activity with Undo. Undo deletes the hold and the set waits again.

**Containers.** No interaction.

**Archived and locked state.** An archived note makes a set stale.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The overlap check uses the Reviewer's own model, or else the member's chosen one. Sets from MCP clients and the AI are not reviewed: only runs of the member's agents are.

**Notifications and webhooks.** A held set is left out of the "N changes to review" notification, and a run whose whole set is held sends none. A set put back sends no notification now.

**Preferences.** AI on or off, background work paused, the model, and the Reviewer's tier.

## Edge cases

- Putting a set back does not review it again. Nothing re-reviews a set that was put back.
- The pack's workflow has no starts. "Run now" on it starts an ordinary agent run with the workflow's instructions, which reviews nothing.
- A stale reason is found from the first stale change in the set. A set with one deleted record and one repeated change gets the stale reason.
- A change that names no existing record and no title, such as a create with no title, cannot overlap.
- A set that repeats an older waiting set of the same agent is a duplicate too, and the reason names that agent.
- A repeat of a set the member already decided is not a duplicate, since only waiting sets count.
- With the Reviewer on Ask, a repeated set still waits and shows "Reviewer: Already waiting from Sorter." on its card.

## Why this layout

Two options were drawn at 1280 and 390 px wide.

- **A.** A quiet text line, "Reviewer held back N · Show", in the group's foot, sharing the row with "+N more".
- **B.** A full-width dashed row that opens and closes.

A was picked. B's box reads as one more card and competes with the cards that need a decision. A keeps the status in the periphery, which matches the reference screen `docs/design/proactive-agents/g-needs-you.png`.

## Open questions and verification

- The overlap model call's token use is not recorded on the Agents screen's cost.
- A held duplicate stays held if the set it repeats is later dismissed. Nothing releases it.
- `GET /needs` items leave merged sets out of the older set's listed actions. The app reads proposals from `GET /ai/actions`, so the card is right in the app.
- Nothing re-reviews a set after "Restore".
- If the review fails with a database error, the error is logged and the whole step is rolled back, including the notification for that run. Not confirmed in the product.
- A Reviewer with no workflow files its holds under no workflow, so they may not count on the Agents screen. Not confirmed.
- Not covered by a listed test: the "Hide" button, the narrow layout, a merge through a real model, and the daily limit.
- Tests: `crates/aquamarine-server/src/routes/ai/reviewer.rs` unit tests (same, overlap and apart sets, the tier, the merge reason); contract case `reviewer/holds-repeated-and-stale-sets` in `crates/aquamarine-contract/tests/cases/reviewer.rs`; `clients/app/test/needs_you.test.tsx` "Needs you with agents and the Reviewer".
- Main code: `crates/aquamarine-server/src/routes/ai/reviewer.rs`, `routes/needs.rs` (`waiting_sql`), `routes/workflows.rs` (`ended`, `count_and_notify`), `routes/members.rs` (`create_agent`), migration `20261219200000_create_review_holds.sql`, `clients/app/src/needs.ts`, `clients/app/src/screens/needs_you.tsx`, `community/agents/standing/reviewer.json`.

Drafted from the code on 2026-12-20. Not yet checked in the running product.
