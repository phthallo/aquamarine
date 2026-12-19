# Needs you

## Summary

"Needs you" is the second tab of Today. It lists what waits for the member to decide, one card for each: changes the AI or a workflow proposed (one card for each run), questions the AI asked that nobody answered, questions an extension offers, people an answer named, tasks the journal sweep found, and entries waiting to be filed. Today has two tabs, "Timeline" and "Needs you", shown on today only. "Needs you" carries the count of what waits.

The count is the number of cards: the people an answer named share one card and count once. The same count shows beside "Today" in the sidebar, beside "Today" in the phone's bottom navigation bar (as "Today 4", read out "Today, 4 need you") and in the "Needs you" widget, and nowhere else: Today's tray has no count of its own, a phone has no "changes to review" row above its bottom bar, and the More button carries no count. The count and the cards are built from what this device already holds, so they show with no request, except for questions that a workflow or agent run asked, which come from the server's `GET /needs`.

The proposed changes show with AI off too: a workflow tool step and a task agent's pass need no model, and reading what they proposed calls none.

Nothing here decides by itself. A card with no answer stays, and the count stays with it.

## The simple case

A workflow proposes two tasks. The sidebar shows "1" after "Today". The user opens Today and sees the tab "Needs you" with the count "1". They open the tab. One card reads "Morning triage" (the workflow's name) with "Why?", the heading "Add 2 tasks", a tick on each task, "Add all" and "Dismiss all". They press "Add all". The tasks are added, the card goes, the count goes, and the tab shows "Nothing needs you".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Timeline: open Today
    Timeline --> NeedsYou: the tab, the tray link, a widget, the Right arrow
    NeedsYou --> Timeline: the Timeline tab, the Left arrow
    NeedsYou --> NeedsYou: decide a card (commit)
    NeedsYou --> Away: Answer on an extension question
    Away --> Timeline: the box answers, or Cancel
```

### Starting

The tab bar (a tab list labelled "Today") shows under the header on today only. Other days show the day without tabs. The user picks "Needs you" with a click, with the Right arrow from "Timeline" (and the Left arrow back; the arrows move focus too), or by a widget's button. Opening the tab asks the server for waiting questions. A failed request keeps the last answer and shows nothing.

The tab chosen is remembered for the session on this device, for every Today screen, not saved to the workspace. If the user leaves Today on "Needs you", it opens on "Needs you" next time. On another day the tabs are hidden and that day shows; the choice is kept.

Cards come in this order, then the groups:

1. **Proposed changes**, one card for each AI run, workflow or MCP client. The card names where they came from (the workflow's name, the MCP client's name, or "AI") with a "Why?" link, then the set: a heading by what the changes do ("Add 2 tasks"), a tick on each waiting change when there are two or more, and "Accept"/"Add all" (the shared verb), "Dismiss all", and "Undo all" when two or more are applied ([proposed actions](../ai/proposed-actions.md)). A booking page's request is named "Booking request from <name>" instead, with no "Why?", since its run is no conversation ([booking pages](../external/booking-pages.md)).
2. **A question the AI asked** in a conversation on this device: "AI asks", the question, one button for each suggested answer, and "Reply", which opens the AI bar.
3. **A question a workflow or agent run asked** that no conversation on this device holds: "<workflow's name> asks" (or "AI asks"), the question and its suggested answers. It has no "Reply".
4. **A question an extension offers**: a small card "<Extension name> asks <question>" with "Answer", a button "Not now" and a menu "<Extension name> questions" with "Stop asking".
5. **People to add**: one card of the People extension's proposals from an answer ([community extensions](../extensions/community-extensions.md)). Once shown, it stays mounted so its "Added" line and Undo outlive the proposal.
6. **"Tasks from your journal"**: tasks the journal sweep found that were never made into tasks. Each row shows the title (the quoted sentence is its tooltip), "Add" and a dismiss button labelled "Dismiss <title>".
7. **"Entries to file"**: entries held unfiled while filing is set to Suggest. Each row reads "<block title> in <place>", with "Add" and a dismiss button.

Among the proposed changes (1), sets from the member's agents are grouped by agent under the agent's name, three sets and then "+N more". When the [Reviewer](../ai/reviewer.md) held sets back from an agent, the group ends with "Reviewer held back N" and "Show" or "Hide". Held sets are left out of the count and the notification. A held card says why and has "Restore". A card that shows another agent's merged set has "Restore" too, which separates the two. A Suggest-tier agent's sets show only as change marks.

A group shows 3 rows, then a link "<n> more" that shows the rest. With two or more rows waiting, its heading has "Add all" and "Dismiss all", which act on every waiting row, one after the other. A row once added or filed stays in its place as a quiet line, "Added “<title>”" or "Filed “<title>” in <place>", with "Undo", which deletes the task or takes the entry back out of the place it was filed.

With nothing waiting the tab shows "Nothing needs you".

### Ending at once

Opening the tab and leaving it decides nothing. Closing a card's "Why?" changes nothing.

### Becoming extended

- **"Why?".** Opens a line under the source: the run's own reply, fetched when it is opened, or "The workflow <name> proposed these." when the run left no reply and a workflow made it, or "The AI didn't say why.". While the reply loads the line is empty. Pressing it again closes it.
- **Ticks.** Unticking a change also unticks the changes that use what it makes; "Add all" then reads "Accept <n>" ([proposed actions](../ai/proposed-actions.md)).
- **"Answer" on an extension question.** The tray's write box turns to that question: its label reads "Answer: <question>", with the extension's placeholder or "Answer", and a Cancel.

### While extended

**Keys.** On the tab, `J` focuses the next card and `K` the one before (the first card when none is focused); `A` presses the accept button of the card in focus (or of the first card when none is focused): the accept button on a change set ("Add all", or for a set of one change its own verb, such as "Add"), the first suggested answer on a question, "Answer" on an extension question, "Add" on a row; `D` presses "Dismiss all" on a change set, "Not now" on an extension question or a row's dismiss button, and does nothing on an AI question; `E` opens the AI bar for a change set other than a booking request and presses "Reply" on a question. Keys with Ctrl, Cmd or Alt, and keys typed in a field, are not taken. The keys work from anywhere on Today's page while the tab shows, the tab just clicked included, but not from another pane or a dialog. Not confirmed on a phone.

The count and the cards follow the store: a proposal decided in the AI bar, a question answered there or a task added from the journal elsewhere changes them at once.

### Finishing

- **Accept or Dismiss on a change set.** Goes straight to the server as the AI bar's buttons do, with progress and failures on the card. Accepted changes become records; the card leaves with its last waiting change.
- **A suggested answer.** Sends the answer as the next message of the conversation (for a question from a workflow or agent run, as a new run in its conversation) and the question leaves. An error shows as a status note and the question stays.
- **"Not now" and "Stop asking".** "Not now" hides that question for today and counts the refusal for that extension; "Stop asking" marks the extension stopped, so it asks no more.
- **"Add" on a row.** Makes the task or files the entry; a failed write shows its error and the row stays. "Dismiss" removes the row.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Not today | No tabs; the day shows. The chosen tab is kept. | No effect. |
| Count over 99 | The tab, the sidebar and the widget read "99+". | The number follows the cards. |
| One waiting | "1 needs you" in the widget. | No effect. |
| Narrow window | The same tab, in the Today screen. The phone's bottom bar shows the count beside "Today". | No effect. |
| Encrypted workspace | The same cards. | No effect. |
| Scoped token | `GET /needs` is refused, so questions from workflows and agents are left out. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the tab. | Not confirmed whether Escape cancels an answer to an extension question in the box; its Cancel does. |
| Click outside | No effect. | No effect. |
| Navigate away | The tab choice is kept; nothing is decided. | A decision already sent completes. |
| Switch workspace | The cards and the count are those of the new workspace; questions fetched earlier are dropped. | A decision in flight completes on the server. |
| Window hidden or closed | Nothing is lost; the cards come from the store and the server. | Same. |
| Server unreachable | The count stays, from what the device holds. Deciding a change set fails with an error. | Same. |
| Signed out | The tab closes with the shell. | Same. |
| Key unavailable | No interaction. | No interaction. |
| Changed elsewhere | A proposal decided on another device leaves the store with the next refresh; the card goes then. | A decision on a card another device has decided fails with the server's message. Not confirmed. |
| Deleted elsewhere | The record a change names is gone: accepting fails and the change shows as failed. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Proposals and questions are the member's own AI's. `GET /needs` answers only a session with every scope; a scoped token gets 403 and the client leaves workflow and agent questions out of the count. No other member sees them.

**Encryption.** The cards show the summaries the server holds. Tasks the sweep found and entries to file come from this device's journal, which is read on the device.

**Offline and sync.** The count and cards come from this device. Deciding a change set or answering a question needs the server and is not queued ([proposed actions](../ai/proposed-actions.md)). Adding a found task and filing an entry go through the usual writes.

**Other devices and members.** The proposals and questions are the member's across devices. Questions from `GET /needs` are fetched when Today shows. With the live stream open and AI on, a run that no thread on this device follows (a workflow run, an agent run or a booking request) asks for the waiting proposals and `GET /needs` again when it ends, as does a stream that may have missed notices, so the count and the cards change without a reload. Without the stream, questions change when Today shows and proposals on the next workspace load.

**History and undo.** A change set's "Undo all" shows for two or more applied changes. A single applied change has no Undo on the card. The People card shows its own Undo. A found task added or an entry filed keeps a line with "Undo" in its group. "Dismiss" on a question or a row has no Undo.

**Containers.** Needs you belongs to one workspace; a switch rebuilds it.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension offers one question to Today. It, and the People extension's proposals, show here. An extension may stop offering after "Stop asking".

**AI and MCP.** Questions come from the AI bar, workflows, agents and MCP clients' proposals. The `GET /needs` page also lists proposals; the client counts those from its own store, and uses the route only for questions. The route lists a question 7 days at most, only while no later run of its conversation exists; and proposals of remote servers, of tools that apply at once and of runs with no run id are left out.

**Notifications and webhooks.** No notification is made for a waiting card.

**Preferences.** The journal sweep reads "journal_sweep" ([quick capture](../shell/quick-capture.md)). Filing set to Suggest holds entries here.

**Where the count shows.**

- **The tab.** "Needs you" with the count after it, when above zero.
- **The sidebar.** A quiet number after "Today". Read aloud as ", N need you".
- **The phone's bottom navigation bar.** The number after "Today" ("Today 4"), read out "Today, 4 need you".
- **The tray.** The tray under the timeline carries no count, since the tab above it does. It no longer lists extension questions, people proposals or found tasks.
- **The widget.** "Needs you" in the widget tray ([panes and widgets](../shell/panes-and-widgets.md)): a button "N need(s) you" and the first 4 lines (a change set's source and summary, or a question's text), each opening Today on "Needs you"; with none, "Nothing needs you". Its pane header has "Open Needs you".

## Edge cases

- The count is of decisions, not of changes. A change set counts once however many changes it holds, so a People pages run that names two people reads "Needs you 1", as the "Add 2 tasks" set above does. The people an answer named count once, as their one card. Found tasks and entries to file are each decided on their own row, so each counts once.
- A question stays 7 days, then it no longer counts.
- A "Group" of two or more rows runs "Add all" in order and stops at the first error.
- A set the AI bar and this tab both show is the same set: deciding it in one removes it from the other.

## Open questions and verification

- **Looks like a bug (low):** on the card the changes' own rows carry no Undo, and the set's Undo shows only for two or more applied changes, so one change accepted from a set of two has no Undo here (`clients/app/src/screens/needs_you.tsx`, `ui/change-set.tsx`).
- **Not confirmed:** whether a card stays after its last change is accepted. The set is rebuilt from the proposals the store holds, so it should leave.
- **Not confirmed:** the keys on a phone.
- Kept tests: `clients/app/test/needs_you.test.tsx` "shows one card per run's changes and per question, as many as the count says"; "moves between cards with J and K from the tab just clicked, and accepts the card in focus with A"; "shows %i as %j" (`countLabel`). `clients/app/test/phone_shell.test.tsx` "counts waiting changes once, on Today's Needs you tab, with no row above the bottom bar and no count on More". Contract case (`crates/aquamarine-contract/tests/cases/activity.rs`): "needs/proposals-and-questions".

Verified against Aquamarine commit: Not yet verified against a running build.
