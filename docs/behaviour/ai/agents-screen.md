# Agents screen

## Summary

The Agents screen lists the agents the member made, each with a tier that says how much it may do without asking, what it watches, where it runs, what it did this week and how many tokens it used. One click on the tier control changes the tier, and the change can be undone. A row whose changes the member mostly threw away shows a warning and a link to lower the agent to Suggest. The head holds the member's daily interruption budget. A weekly report, written on Sunday evening, sums up each agent's week in a draft note.

The list holds the member's own agents only: agent users the member made, in name order. A workspace can have at most 10 agents. Agents belong to one member, so no other member sees them.

It lives at the route `agents`. The sidebar shows it in the More group after Workflows, and the command palette has an entry for it. Settings > Models and tools has an "Agents" row that opens it. A narrow window and a phone show the same screen in a stacked layout. The screen needs a full session: API tokens are refused. Counts and token sums come from the server and hold no record text, so the screen works the same in an encrypted workspace and with AI off.

## The simple case

The member opens Agents. The list shows "Link gardener" with a violet dot, a line "Keeps links between notes tidy · Server", the tier control with "Auto" pressed, "41 done · 3 waiting" and "12.4k tokens". The member undoes one of its changes in Activity. The agent moves from Auto to Ask, because an Undo of a change saved without asking is one step down. The member opens the screen again and sees "Ask" pressed.

Later the member decides the agent is too eager and clicks "Suggest" in its row. A notice reads "Link gardener set to Suggest" with "Undo". The agent's workflows stay on, they stop saving, and what they propose shows only as suggestion marks in notes ([change marks](change-marks.md)), no longer as cards in [Needs you](../today/needs-you.md).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Loading: screen opened
    Loading --> List: agents loaded
    Loading --> Failed: request fails
    Failed --> Loading: retry
    List --> Sheet: click an agent's name
    Sheet --> List: close
    List --> TierSet: click a tier (commit)
    Sheet --> TierSet: click a tier in the sheet (commit)
    TierSet --> List: Undo (commit)
    List --> List: edit the budget (commit)
```

### Starting

Opening the screen loads the member's agents, a page at a time until none are left. Switching workspace loads the list again and closes an open sheet. While loading, or when loading failed, the screen shows the load state with a retry.

Each row has, from left to right:

- A violet dot, the writer hue for agents, the same as the agent mark in [change marks](change-marks.md).
- The agent's name, a button that opens the sheet.
- A "watches" line: the standing agent's description, otherwise the names of its workflows, otherwise "No workflows yet". After it, separated by " · ", comes where the agent runs: "Server", "Your devices", or both ("Server and Your devices"). Only enabled workflows count, so an agent that is off shows no place. The line is cut off with an ellipsis when it is too long, and its title attribute holds the full text.
- The tier control: a segmented control with Off, Suggest, Ask and Auto. It is outlined, and only the pressed option is tinted.
- This week: "41 done · 3 waiting", or "Nothing this week".
- Tokens used: "12.4k tokens" (or "950 tokens" below 1,000, or "No tokens" for none). When the member set prices per million tokens in Settings > Models and tools, the text adds ", about 0.04", or ", about <0.01" for a smaller amount.

With more than 8 agents the rows are grouped by the kind of the standing agent they were installed from, each group under a small heading, groups in name order and "Other" last. With 8 or fewer there are no headings.

The head holds the title "Agents", the "Interruptions a day" number field, and a "Pause all" switch. The switch appears only once the server has the member preference `background_paused`, which another work package adds.

### The tiers

| Tier | Its workflows | What happens to its changes |
|---|---|---|
| Off | Disabled. | Nothing runs. |
| Suggest | Enabled, do not save. | Proposals stay out of Needs you and show only as suggestion marks where they apply. |
| Ask | Enabled, do not save. | Proposals wait in Needs you. |
| Auto | Enabled, save each change. | Each change is saved with Undo. |

Until the member sets a tier, the agent has none stored, and the row shows the tier its workflows amount to. All workflows disabled (or none) is Off. All enabled ones saving is Auto. None of the enabled ones saving is Ask. A mix leaves no segment pressed, and the sheet says "Some of its workflows save without asking and some don't."

### Ending at once

Opening the screen and leaving changes nothing. Clicking the segment that is already pressed sets the same tier again: the workflows are made to match it, and the notice and its Undo still show.

### Becoming extended

A tier change is a command that waits for the server. While it runs, that agent's tier controls (in its row and in the sheet) are disabled. The pointer gesture is one click: no drag, no menu.

### While extended

Nothing else is open. The rest of the screen stays usable, and another agent's tier can be changed meanwhile.

### Finishing

- **A tier change.** The server stores the tier, sets each workflow's enabled and saves flags to match, and answers the agent's row with what it held before. The row updates and a notice reads "<name> set to <Tier>" with "Undo". "Undo" puts back the earlier tier and each workflow's enabled and saves exactly as they were. If no tier was set before, none is set again.
- **Add an agent.** Below the list, each standing and research agent the member hasn't added has a row with its name, its description and an outlined "Add" button. "Add" installs it on its pack's tier ([standing agents](../agents/standing.md)); the list loads again and a notice reads "<name> added, set to <Tier>". The section is gone once every one is added.
- **Lower to Suggest.** A link in the row, using the same path as clicking "Suggest", with the same notice and Undo.
- **Opening the sheet.** Clicking the name opens a sheet titled with the agent's name. From top to bottom it holds: the tier control and a one-line explanation of the tier ("Doesn't run.", "Its changes wait as suggestions where they apply.", "Its changes wait in Needs you.", "Saves its changes, each with Undo. An Undo moves it back to Ask."); Watches; Runs on ("Nowhere while off" when it has no place); Model, when the agent has one; This week ("41 done, 98% kept, 1 undone, 3 waiting, 0 dismissed" with each count shown only when it is not zero, and "kept" only when something was decided); Used (tokens and cost, as in the row); a Workflows list; "Changes in Activity"; and, at the foot, "Open memory note" when the agent has one. Each workflow in the list is a link that opens it on the Workflows screen, with " · off" after a disabled one. "Changes in Activity" opens [Activity](../shell/activity.md). "Open memory note" opens the agent's memory note. On a phone the sheet takes the whole height.
- **The budget field.** "Interruptions a day" takes a whole number from 0 to 20 and saves when the member leaves the field after a change. A blank or non-numeric value goes back to the saved one. A number above 20 becomes 20, a negative one becomes 0, a fraction is rounded. The default is 3.
- **Pause all.** Flipping the switch saves the member preference `background_paused`. What it stops is defined by the work package that adds it.

### Low kept

An agent's share kept for the week is (done minus undone) over (done plus dismissed), as a whole percent. "Done" counts changes saved and changes saved then undone. Changes still waiting do not count. When at least 4 changes were decided this week and fewer than 50% were kept, and the agent is not on Off or Suggest, the row shows "N% kept" in the warning colour and a "Lower to Suggest" link. An agent with no tier pressed also gets the warning.

An agent on Auto has a second line under its watch line, "Auto since 21 Dec": the day it last moved to Auto from another tier, in the workspace's zone and date format. Setting Auto again keeps the day. Any other tier takes the line away, and the Undo of a tier change puts back the day it held.

### What moves a tier

The member's click is the only thing that moves an agent up: on a tier here, or on "Turn on Auto" in the offer of Auto in Needs you, which sets the tier as this screen does ([standing agents](../agents/standing.md#offering-auto)). Undoing a change that an Auto agent saved without asking moves the agent to Ask, one step down. With no tier set, only the workflow that saved that change stops saving. An Undo of a change the agent only proposed, or of one it saved while the member had it on Ask, moves nothing.

## The interruption budget

Each day, from midnight to midnight in the member's time zone, background work may interrupt the member as many times as the "Interruptions a day" number says. An interruption is one system notification shown on the member's devices.

- Only `workflow_review` notifications count: a workflow run's changes waiting in Needs you. Changes saved without asking never notify, so they never interrupt. Reminders, digests and other kinds do not count.
- A notification held for quiet hours or the digest spends the budget when it is released, unless it was bundled into a digest, which spends nothing.
- Over budget, the notification is still listed in the notifications popover and its card is still in Needs you, but it is marked quiet, and no device shows it as a system notification.
- With 0, every such notification is quiet.
- The server keeps interruptions for 8 days.

Planned: once the held-notification reason column lands (another work package), over-budget notifications are held with the reason "budget" for the member's brief, and no longer only marked quiet.

## The weekly agent report

On Sunday from 18:00 in the workspace's time zone, a job that runs every 15 minutes writes one report for each member who has agents.

- The report is a draft note titled "Week to 20 December 2026" (the Sunday's date) in System/Agents/Weekly. The member keeps or discards it like any draft ([drafts](drafts.md)).
- It has a section for each agent that did anything in the last 7 days, named after the agent, with a line such as "41 done · 98% kept · 1 undone · 12.4k tokens". "Kept" shows only when something was decided, "undone" and "waiting" only when not zero. A final section "Kept under half" names the agents the screen would warn about, using the same rule (at least 4 decided, under 50% kept).
- It sends the notification "Agents this week" with a one-line summary such as "46 done by 2 agents · 1 kept under half", which opens the note.
- It counts only and uses no AI, so it is written with AI off.
- In a workspace whose notes are end-to-end encrypted, no note is written, and the notification opens the Agents screen.
- A member who deleted the note does not get it again that week. A member with no agent activity that week gets no note and no notification.
- The notification is not a `workflow_review` notification, so it takes none of the budget.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Tier | Off, Suggest, Ask or Auto, or none pressed when workflows disagree. | A click sets it. "Undo" in the notice restores it. |
| Pointer, keyboard | Click or press on a segment; the segments are buttons. | No effect. |
| Number of agents | Over 8: grouped by kind with headings. | Adding or removing agents changes it on the next load. |
| Narrow screen | Screen container under 760 px: each row stacks, the watch line wraps, the tier control sits on its own line. | Resizing switches between the layouts. |
| Phone | The sheet takes the whole height. | No effect. |
| Prices set | Token text adds ", about N". | No effect. |
| Pause all available | The switch shows once the server has `background_paused`. | No effect. |
| Encrypted workspace | Counts show as usual. The report notification opens the screen, with no note. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sheet when it is open. The screen has nothing else to cancel. | Cannot happen. A tier change is one click and has no state to leave. |
| Click outside | Closes the sheet like any sheet. A change in the budget field is saved on leaving the field. | A tier change already sent still completes. |
| Navigate away | The screen goes, the sheet with it. Nothing is lost. | A tier change already sent completes on the server. Its notice and Undo stay for their usual time. |
| Switch workspace | The list loads again for the new workspace and an open sheet closes. | Same. |
| Window hidden or closed | Nothing changes. | A tier change already sent completes on the server. |
| Server unreachable | Loading shows the error and a retry. A loaded list stays shown. | The tier change fails and shows an error, the row keeps its old tier. Nothing is queued. The same holds for "Undo" and "Lower to Suggest". |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Cannot happen. The screen holds counts and names, with no record text. | Cannot happen. |
| Changed elsewhere | The list does not refresh by itself. Another device's tier change shows after a reload of the screen. A tier changed elsewhere is overwritten by the next click, which sets all of the agent's workflows. | Same. |
| Deleted elsewhere | The agent stays listed until the screen loads again. | A tier change answers "not found" and shows an error. |
| Input changes | No effect. | No effect. |

The member is left with the list as it was, or with the new tier shown and the notice offering "Undo".

## Interactions with other systems

**Permissions.** The screen needs a full session and shows only the member's own agents. API tokens are refused on these routes. A member who is not the agent's owner cannot read or change it.

**Encryption.** No interaction in the list: it holds counts, names and token sums only. In a workspace with end-to-end encrypted notes the weekly report writes no note, and its notification opens this screen.

**Offline and sync.** Loading, tier changes and Undo go straight to the server and are not queued. A failed one shows an error and changes nothing.

**Other devices and members.** A tier is stored on the server, so every device of the member sees it after loading the screen. Other members do not see the agent.

**History and undo.** A tier change has a notice with "Undo", which restores the tier and each workflow's enabled and saves flags exactly. Undoing, in [Activity](../shell/activity.md) or in [proposed actions](proposed-actions.md), a change an Auto agent saved without asking moves the agent to Ask. Nothing moves an agent up.

**Containers.** The screen is not part of the page tree. Agents belong to the workspace and to one member in it.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction. The weekly report is a draft note and reaches the workspace folder as any note does.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** This document. A tier decides whether an agent's workflows run and whether they save, wait in Needs you or show only as suggestion marks ([change marks](change-marks.md), [proposed actions](proposed-actions.md), [workflows](../workflows.md)). The counts come from the changes the agent's workflows' runs made or proposed. The weekly report needs no AI.

**Notifications and webhooks.** The interruption budget limits which `workflow_review` notifications show as system notifications. The weekly report sends "Agents this week". Webhooks: no interaction.

**Preferences.** `interruption_budget` (0 to 20, default 3), `background_paused` (from another work package), the member's time zone for the budget's day, the workspace's time zone for the report, and the token prices in Settings > Models and tools.

## Edge cases

- An agent with no workflows shows "No workflows yet", no place, and Off. Clicking another tier stores that tier but changes no workflow.
- The member can make mixed workflows with no tier pressed, and then clicking any tier sets all of them.
- A workspace with more than 8 agents groups them, so with 9 or 10 agents the headings show. Agents with no standing-agent kind go under "Other", last.
- A quiet week shows "Nothing this week" and "No tokens". The weekly report leaves such an agent out.
- The kept percentage ignores waiting changes. An agent with 3 changes saved and 1 waiting shows 100% kept.
- The [Reviewer](reviewer.md) is listed like any agent. Each set it holds back counts as one change it saved, and each "Restore" counts as undone. Sets it holds back from other agents still count in their "waiting".
- If the report job does not run between 18:00 and midnight on Sunday in the workspace's time zone, no report is written for that week.
- The budget field accepts 0, which makes every `workflow_review` notification quiet.
- An empty list shows "No agents yet" and a link, "Add one in Workspace settings", which opens Workspace settings where agents are added.

## Why this layout

Three layouts were drawn and option A was picked. It takes one click to change a tier and has no filled buttons: the segmented control is outlined and only the pressed option is tinted. A detail sheet, not a side column, keeps the table at full width. Option B, a quiet list with a tier menu, took two clicks for each change and repeated outlined buttons. Option C hid the stats and the low-kept warning from the list.

## Open questions and verification

- Pause all: what it stops, and its place in the head, wait for the work package that adds `background_paused`. The switch is absent until then.
- Held with the reason "budget": waits for the held-notification reason column (another work package). Today an over-budget notification is only marked quiet.
- The list is loaded once per visit and per workspace switch. Whether it should refresh from the change feed is open.
- Whether an Undo that moves an agent from Auto to Ask should show a notice on the Agents screen or in Activity is not decided. Today nothing says so at the time.
- Not covered by a listed test: the screen's rendering at 760 px and on a phone, the sheet's contents, and the report's notification. The server's unit tests in `crates/aquamarine-server/src/routes/agents.rs` cover tier from workflows and the kept share. Those in `crates/aquamarine-server/src/routes/agent_report.rs` cover the report's body, the low-kept rule and the Sunday 18:00 timing.
- Main code: `clients/app/src/screens/agents.tsx`, `clients/app/src/agents.ts`, `clients/app/src/styles/agents.css`, `clients/app/src/reminder_alerts.ts` (quiet notifications are not shown), `crates/aquamarine-server/src/routes/agents.rs`, `agent_report.rs`, `notifications.rs` (`interrupt`), `needs.rs` (`waiting_sql`), migrations `20261219170000_create_interruptions.sql` and `20261219180000_add_agent_tier_to_users.sql`.

Drafted from the code on 2026-12-19. Not yet checked in the running product.
