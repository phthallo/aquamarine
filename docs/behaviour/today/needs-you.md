# Needs you

## Summary

"Needs you" is a part of Today. In a narrow pane it is Today's second tab; in a wide one its first two cards show above the day's note, and an arrow opens the full list ([beside the timeline](#beside)). It lists what waits for the member to decide, one card for each: messages to other people that the AI drafted, changes the AI or a workflow proposed (one card for each run), questions the AI asked that nobody answered, questions an extension offers, people an answer named, tasks the journal sweep found, entries waiting to be filed, workflows a journal entry asked for, and workflows that failures paused or that the member's AI limits stopped ([workflows](../workflows.md)). The cards show on today only.

The count is the number of cards: the people an answer named share one card and count once. The same count shows beside "Today" in the sidebar, beside "Today" in the phone's bottom navigation bar (as "Today 4", read out "Today, 4 need you") in the "Needs you" widget and after the name of Today's tab or heading, and nowhere else: Today's tray has no count of its own, a phone has no "changes to review" row above its bottom bar, and the More button carries no count. The count and the cards are built from what this device already holds, so they show with no request, except for those that come from the server's `GET /needs`: questions that a workflow or agent run asked, workflows a journal entry asked for, paused and stopped workflows, and browser tasks that wait for an answer.

`GET /needs` also answers `left_off`: what AI runs read and chose not to propose ([left-off items](../ai/proposed-actions.md#left-off-items)). It waits for nothing, so it is in no count, no badge and neither "Needs you" widget. The tab lists it [at its end](#left-off).

A bar at the top of the tab has the number of cards, "6 waiting", and "10 minutes", which starts [the ten-minute run](#run): the same cards, one at a time. The number leaves out the workflows that are paused or stopped, which are status lines and no cards, though the other counts have them.

The proposed changes show with AI off too: a workflow tool step and a task agent's pass need no model, and reading what they proposed calls none.

Nothing here decides by itself. A card with no answer stays, and the count stays with it.

<a id="order"></a>**The order.** The cards beside the timeline, the ten-minute run and the "Needs you" widget have one order, by fixed rules:

1. booking requests, the one that ends first at the top;
2. questions from the AI, a workflow or an agent, and browser tasks, the longest waiting first;
3. messages to other people: replies to a message somebody sent, then other messages and follow-ups;
4. stuck tasks by due date, those without one last;
5. everything else: the change sets of the AI and of MCP clients, those of each agent and workflow, workflows to run, extension questions, people to add, tasks from the journal, entries to file and suggestions to answer;
6. the fourth and later change sets of one agent or workflow.

## The simple case

A workflow proposes two tasks. The sidebar shows "1" after "Today". The user opens Today and sees "Needs you 1". They press the arrow beside the heading "Needs you" (in a narrow pane, the tab). Under the open heading "Morning triage" (the workflow's name), one card reads "Add 2 tasks", a row with a tick for each task, and one row of actions: "Add 2", "Dismiss" and "Why?". They press "Add 2". The tasks are added, the card and the counts go, and the tab shows "Nothing needs you".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Timeline: open Today
    Timeline --> NeedsYou: the tab or the arrow, a widget, the Right arrow
    NeedsYou --> Timeline: the Timeline tab, the Left arrow, or on a wide pane Back or Escape
    NeedsYou --> OtherDay: "Previous day" or "Next day"
    Timeline --> OtherDay: "Previous day" or "Next day"
    OtherDay --> Timeline: "Today", or the day arrows
    OtherDay --> NeedsYou: the "Needs you" tab or arrow
    NeedsYou --> NeedsYou: decide a card (commit)
    NeedsYou --> Run: "10 minutes" or "Keep going"
    Run --> Run: decide a card (commit), Skip, Tomorrow (commit), Undo
    Run --> NeedsYou: Escape, Stop, the last card, or a decision after ten minutes
    NeedsYou --> Away: Answer or Reply on a question
    Away --> Timeline: the box answers, or Cancel
```

### Starting

<a id="beside"></a>**A wide pane** has the two columns of [Today](today-dashboard.md): 760 px wide or more, however short. It has no tabs. The right column starts with the heading "Needs you", the count ("99+" past 99) and an arrow, "Open Needs you".

- **Cards.** Under the heading are the first two cards [in order](#order), also when their group is folded in the list. The second shows only where it fits whole. Each names who proposed it, except in a pane under 340 px tall. Long words end after two lines, and the full list has the whole text. A question, and the words that a button sends or copies, a reply's draft and a follow-up, are never cut. No button is filled; the first one and every suggested answer are outlined. One card too tall for the column scrolls inside, with its buttons in view over the text, and keeps the height of its parts while the member types in the note's box.
- **In a short pane** one card shows, a reply without the message it answers and its link to the service. The day's note gives way to the card: first to its heading with its arrow and the write box, then to the write box alone. The write box is always at the bottom of the column. An entry that failed or that waits for an answer still shows. In a pane at most 260 px tall, what the card asks and its buttons share its first row, and the rest scrolls under them. While the note has given way, the line above the chips that says what the typed words will become is left out.
- **A card in use** keeps its place while new cards arrive: one that has the focus, whose draft is being edited or whose request runs. The new ones show in the count and the full list.
- **After a decision** the next card comes up, and one line above the cards says what was decided, with Undo where it can be taken back. The next decision's line takes its place. The focus, when it was in the card, goes to the card that takes its place, so that the next key decides that one, or else to Undo. Undo pressed with the keyboard puts the focus on the card that came back. A press within half a second of the cards changing does nothing.
- **The arrow** opens the full list across the pane, with a back arrow and the title "Needs you". The cards are in two columns. The timeline and the note are hidden. The back arrow and Escape return to the timeline, with the focus on the arrow. Escape first goes to an open menu, to a field being typed in and to the ten-minute run. It also leaves the page when the list could not be loaded.
- **With no card**, but a workflow paused or stopped, the lines of the status section (part 3 below) show under the heading.
- **With nothing waiting** there is no heading, only the note. The heading stays while a line with Undo shows.
- **On another day** the heading, the count and the arrow show without cards. The arrow opens today's list.
- **Keys.** `A`, `D` and `E` act on a card beside the timeline only while the focus is in it. `J` and `K` don't move between these two.

The arrow, the tabs and a change of the pane's width keep the Undo lines, the ticks and what is typed in a reply. Links to Needs you, such as a widget's, open the full list.

When the list's code could not be loaded, the timeline stays, and it is asked for again when the full list or the tab opens and when the device is back online.

In a narrow pane and on a phone, also one on its side, the tab bar (a tab list labelled "Today") shows under the header on every day. On another day "Timeline" is the chosen tab, and "Needs you" returns to today and opens there. The tab bar follows the setting "Tabs" in Settings, Appearance. The user picks "Needs you" with a click, with the arrow keys, Home or End (which move the focus too), or by a widget's button. A question's line in the "Needs you" widget, and a "Needs an answer" row in the "Working now" widget, open the tab with that question in view and focused, or with the focus on Undo while its dismiss waits. These rows only open the question; "Dismiss" is on its card. Opening the tab asks the server for waiting questions. A failed request keeps the last answer and shows nothing.

The tab chosen, or the full list being open, is remembered for the session on this device, for every Today screen, not saved to the workspace. If the user leaves Today on "Needs you", it opens on "Needs you" next time. The day arrows choose "Timeline", so going to another day and back shows today's timeline.

The page has three parts, top to bottom.

**1. Decisions.** First come the change sets that neither an agent nor a workflow made: the AI bar's, MCP clients' and booking requests'. Each is a card whose first line names its source (the MCP client's name, "AI", or "Booking request from <name>"). These stay ungrouped and all of them show; none fold, so a booking request, which has a time to answer by, is never hidden. A booking request has no "Why?", since its run is no conversation ([booking pages](../external/booking-pages.md)). A card of [memory tidy-ups](../ai/memory-tidy-ups.md) or [contradicting notes](../ai/contradicting-notes.md) shows each line as it is and as it would be, with the reason. One about an [old instruction](../ai/contradicting-notes.md#old-instructions) asks "Still true? “Keep Fridays free”", with "Keep" and "Remove", and then reads "Kept “Keep Fridays free”" or "Removed “Keep Fridays free”" with Undo. Then come the AI's questions (1 and 2 below), so that older suggestions don't hide one just asked. Then comes one group for each agent and one for each plain workflow (one with no agent), in the order of each one's first item. The questions in part 2, People's included, are never grouped.

**2. Questions and small suggestions**, in this order:

1. **A question the AI asked** in a conversation on this device: "AI asks", the question, one button for each suggested answer, "Reply", which [turns Today's write box](#reply) to the question, and "Dismiss". <a id="in-a-conversation"></a>While that conversation is open on the same screen, in the card above Today's write box, a floating card or the AI chat widget, the question shows there only, right above the field that answers it. This list then has no card for it and leaves it out of the count beside "Needs you", and with no other card "Needs you" goes as when nothing waits. The same holds for a set of changes that the conversation's latest answer proposed. Other screens, devices and badges count it as before. When the conversation is closed, folded, replaced or hidden, such as by the full list, the card is back at once, also offline. A conversation has no "Dismiss" for its question: close it first.
2. **A question a workflow or agent run asked** that no conversation on this device holds: "<workflow's name> asks" (or "AI asks"), the question, its suggested answers, "Reply" and "Dismiss". An answer goes on with the conversation it was asked in. One to the [Goal keeper](../agents/standing.md#goal-keeper)'s question is kept with the goal and starts no run. A [question about the member](../ai/questions-about-you.md) has a link to what it is about; its answer is saved there, with Undo.

   <a id="reply"></a>**"Reply"** on any question the AI asked turns Today's write box to it: the question shows over the box, the next message answers it and stays out of the note, and Escape or ✕ gives the box back to the note, with what was typed for the note. In a tile too small to show the box, "Reply" opens a field in the card with "Send" and "Cancel" (Escape). What is typed stays with its question until it is saved, also after "Cancel", when "Reply" is pressed on another question, on another screen or after a switch of workspace, but not after the app closes or reloads, except for a question about an entry in today's note. An answer that isn't sent or saved stays in the box with the reason. When Today's box no longer shows the question, a notice says so, with "Open reply". When the question goes meanwhile, as another device answered it or its record was deleted, the box and the card keep the words and the reason, the card has "Discard", and only this device counts it. The same happens to words typed in the box when a suggested answer is pressed. A box that has the focus stays on such a question until the user leaves it, also when nothing is typed yet. Once the box is the note's again, only "Reply" turns it back. "Dismiss" and "Discard" give the box back to the note and delete the words, "Dismiss" once its Undo is over. A question about an entry in today's note differs when it is answered elsewhere: the words stay in the box with no reason and no "Discard", and sending them goes on with the entry's conversation.

   A reply to a question about an entry in today's note that can't be sent stays in the box, under a line that says why, and the question stays here and at its entry: "Not sent: You're offline.", that "Use AI" is off, that the last answer is still being written, or, where notes are encrypted and the AI may not read them yet, "Choose Allow in Today, then answer again.". The box is the note's again once the AI has the reply, unless more was typed meanwhile, which is a second reply to the same question. When the AI got the reply but its run failed, the entry shows the error, the question waits again, and "Reply" or "Other" has the words. When the box has turned to something else by the time a reply is refused, a notice says so, with "Open reply". Each question has its own unsent words, which Escape keeps and the note's own draft never mixes with. They are kept on this device, sealed while notes are encrypted, so they are there after a reload and a switch of workspace too, and the box turns to the question again if it was there before.

   When no answer came to a send, because the connection was lost or the app was closed or reloaded, the app first asks the server whether it has the reply. A reply that it has shows under its entry and leaves the box, whether the AI is still reading it, has answered it or failed on it, and in the last case the words come back with that error. When the server doesn't have it, or can't be reached, the words come back to the box: "Not sent: the app closed before it went out.", or that the server can't be reached. The app asks again once it can reach the server, and takes the words back out of the box if they were sent, unless they were changed since. The same words sent again never make a second reply. A tab opened while another is still sending waits for that one.

   > Technical note: each reply is sent with an id that the device made (`context.sent_id`), and the server answers a second one with the same id with the run it has. An older server ignores the id.

   While this list shows the card, the entry has one line, "Question in Needs you", that leads to it. Where the card doesn't show (the Timeline tab, a phone, a card that has no room beside the timeline), the entry has the question with its answers and "Other". Each answer and what the AI says to it show under the entry, and "Reply" there goes on with the same conversation, on this device also after a reload that day. A reply stays under the entry it answered, whatever was written since, and the AI is told which of its messages it answers when that isn't its last. It answers no other entry's question: that one keeps waiting. A new entry in the same conversation does pass the question before it.
3. **"Workflows to run"**: workflows that a journal entry of the last 7 days asked for while no app was open, and that wait for the member. A workflow waits when it can no longer start by itself (after the day the entry was written on, or 15 minutes after it was written where that is later), when the entry's text was shared from another app, or when 20 other requests waited. Each workflow has one row, for the newest entry that asked for it, and there are at most 20 rows. A row shows the workflow's current name, "Asked today" or "Asked <date>" in the workspace's date format, "Run" and a dismiss button. While the entry is still in a note on this device, "Asked <date>" opens that note. "Run" also starts a paused workflow. The row then reads "Started “<name>”" with "Open workflow", which gets the focus, until Today is left. Deleting the workflow removes the row. A question from a browser task comes after these rows.
4. **A question an extension offers**: a small card "<Extension name> asks <question>" with "Answer", a button "Not now" and a menu "<Extension name> questions" with "Stop asking". It shows also while a [question about the member](../ai/questions-about-you.md) waits.
5. **People to add**: one card of the People extension's proposals from an answer ([community extensions](../extensions/community-extensions.md)). Once shown, it stays mounted so its "Added" line and Undo outlive the proposal.
6. **"Tasks from your journal"**: tasks the journal sweep found that were never made into tasks. A task whose title matches an open task, up to case and outer spaces, is not listed, and "Add" on one made since the sweep drops the row instead. Each row shows the title (the quoted sentence is its tooltip), "Add" and a dismiss button labelled "Dismiss <title>".
7. **"Entries to file"**: entries held unfiled while filing is set to Suggest. Each row reads "<block title> in <place>", with "Add" and a dismiss button.
8. **"Suggestions to answer"**: note suggestions kept to answer later. Each row starts with what the button of the suggestion's card does and names the note: "Add task “Call the landlord” from Week", the same with "event", "person" or "note", or "Link “Trip budget” in Week" when the words would link to something that exists, an open task included, or "Tag “budget” in Week". The words are the suggestion's title or name, cut at 80 characters. The words as written show under it only when they say more than the whole title, such as "on friday". A suggestion whose only words are a day, a time or a blank is not listed, but the note still shows it. A number alone, such as "1984", is a name for a link or a note and a day for a task or an event. Different suggestions over the same words are separate rows and cards, each dismissed on its own: tasks and events that differ in title, day or time, new people and notes that differ in name, and links and tags that differ in what they point to. The same suggestion kept twice is one row and one card, and a dismiss removes every copy. Rows that an older version stored follow the same rules. A row has "Open", which opens the note, and a dismiss button.

**3. Status.** After a line comes the status section: one line for each agent, and for each plain workflow, with nothing to decide but a status (its name and its status), and the web watches that fail.

**A change-set card**, top to bottom: the title, the rows, one row of actions, then the Reviewer's line ([proposed actions](../ai/proposed-actions.md)).

- **Title.** For one change, the change itself; one in another service ends with the service's name ("Create issue “Bug” in Linear"), and new instructions for a workflow read "Change the instructions of “Sprint planner”", with "Dismissed 5 times in 14 days" in the row above them. When every change is to one note, "Check N changes to <note title>", or "to a note" when this device doesn't have it. When every change is in one other service, "Check N changes in Linear". When every change adds something, what they add ("Add 2 tasks and 1 event"), also when the new tasks link to one note. Otherwise the changes by kind joined with a comma ("Add 2 tasks, edit 1 note"). For the changes of an outside client over its limit, [who wants to make how many](../ai/proposed-actions.md#many-changes).
- **Rows.** One for each change, with a tick on each when two or more wait. The first three show; so does each that archives, deletes, merges, publishes, unpublishes or removes something, that does something the app has no word for (an extension's "forget"), that has a warning, or that was refused, with its reason. "Show 23 more" shows the rest. On touch a row is at least 44 px high. One change alone has its title only, except an outside agent's suggestion, which shows [all that it would write](../ai/proposed-actions.md#suggestions-of-outside-agents). The ticks are neutral (ink), not accent coloured. An update's row shows its new dates and title, which the server's summary only names: "Change task “Venue walkthrough”: due Mon 21 Dec, priority" instead of "…: due on, priority", with the date in the member's date format, the year when it isn't this one in the workspace's timezone, and "no due date" when cleared. An event's row shows its new times: "starts Tue 22 Dec 10:00". When only the date changes, the row is "Move “Venue walkthrough” to Mon 21 Dec": a task's due date, or an event that this device holds and that keeps its clock times and length. A repeating event names the day of its next occurrence and its repeat: "Move “Standup” to Tue 29 Dec, every week on Tue". One moved to a later day that its repeat doesn't fall on names the first day after that it does. An all-day one that is on today names today. A new all-day event names its days and no time, "Create event “Fair” on Sun 27 Dec", with the date format and year as above, also one proposed when summaries still gave a time. Other fields show only their names, in the app's words ("priority", "project" or "linked note") and never as a code or an id. A field the app has no word for, such as an extension's own, keeps its words. A change whose arguments the server no longer holds names its fields the same way, without values.
- **Changes with a row on the screen.** A change whose own row, slot or note shows on the same screen, such as a proposed event in the timeline beside the cards, is decided there. The card keeps the rows and buttons of the others, and has a link to it, such as "Show 1 event" ([one place](../ai/ai-bar.md#one-place)). When every change has a row, the card has its title and the link only, and `A` follows the link. The counts stay the same.
- **Actions.** The accept button (the verb that the ticked changes share and their number, "Add 2" or "Complete 26", else "Accept 2"; with no tick it is disabled. A one-change set has its own verb, such as "Add", which is "Move" where the title starts with it), "Dismiss" (no "all"), and "Why?" at the far end of the row.
- **A time that has passed.** When a proposed event, such as a booking request, ends while it waits, its card stays and says "This time has passed.", on the set itself when some of its rows are folded (see [proposed actions](../ai/proposed-actions.md)). Once this is true of every change in the set, "Dismiss" is the main button and the accept button is quiet; both keep their places.
- **Reviewer's line.** Small and grey, after the actions. "Includes <agent>'s change." with "Restore" when the [Reviewer](../ai/reviewer.md) merged another agent's set into this one; "Reviewer: <reason>" when it only noted something. "Restore" separates the two sets.
- **"Undo all"** shows beside the actions when two or more changes are applied.
- **People pages' talks** show as one row each (summary, "Add", ✕) instead of a card.

**A reply card** holds one message to another person, drafted by the AI or a workflow for a connected service (today Slack and Gmail; [mail drafts](#mail-drafts) differ in the ways listed below). Each message has its own card and counts once. A workflow's card is in its group; the others come first among the ungrouped ones. From top to bottom:

- **Title.** "Reply to Priya in #studio", "Reply to Priya in a direct message", "Reply in a thread in #studio" when the card can't tell who it answers, or "Message to #studio" for a new post. The names come from the service, so until it answers, and when its answer can't be read, the title is "Send a message in Slack". The name is the person the message is addressed to, or else the last author who isn't the member. Slack gives the member's own id with a sign-in; a connection made any other way has none, so its cards name only a person the message is addressed to.
- **The message it answers**, the last one that isn't the member's, and any after it, each with its author ("You" for the member's own) and time, cut at four lines with "Show more", and "Show N earlier messages" above them. They are read from the service each time the card shows and are not saved. "Loading the conversation…" shows until then.
- **The draft**, under "You", in full.
- **Send**, **Edit**, **Dismiss**, and a quiet "Open in Slack" at the far end, which opens the conversation there. When the service names neither a person nor a channel, the card says "Slack didn’t say who this goes to." and "Open in Slack" is the main button in place of Send.

Send waits 5 seconds on this device. The card shows "Sending…" with "Undo", and nothing goes to the server until the wait ends. Undo brings the card back with its draft. Closing or reloading the tab, or losing the connection, during the wait cancels it, and the card stays. When the card goes out of sight during the wait, as when the member leaves the tab, a notice "Sending to Priya in #studio" with "Undo" takes its place until the wait ends. That notice has no close button, Escape and a swipe do nothing to it, and another notice shows above it instead of replacing it. Its Undo leaves "Not sent to Priya in #studio" with "Open", which opens the card. Ctrl/Cmd+Z during a wait cancels the newest waiting message before it undoes any other change. When focus was in the card, it stays there as the buttons change. A page that the system stopped during the wait, such as an app in the background, does not send either.

Then the server reads the conversation again and sends the text the card showed, once, whichever tab or device asked first.

| What happened | The card |
|---|---|
| Sent | "Sent to Priya in #studio" with "Edit or delete in Slack", which opens the message, until the member leaves Today. |
| A newer message came | Not sent. The card shows the new messages and "Not sent. There’s a newer message.". "Edit" is the main button, with a quiet "Send anyway"; once the draft is edited, Send is the main button again. |
| The connection dropped during the wait | "Not sent. The connection dropped." and "Try again". |
| The service refused it or could not be reached before the send | "Not sent." with the reason, and "Try again". |
| The service did not answer the send | "Slack didn’t confirm this message, so it may have been sent. Check the conversation before you send it again.", with "Open in Slack", "Send again" and "Dismiss". Away from the tab, a notice says "Your message to Priya in #studio may not have been sent.". Nothing sends it again by itself. |
| The sign-in ended, or the service is off or disconnected | The reason, such as "Slack was disconnected.", and "Reconnect", which opens the service's page in Settings. After a send that this stopped, the reason starts with "Not sent.". |
| The conversation could not be read, also when an earlier reading still shows | The reason and "Try again", which reads it again and never sends. |
| It could not be read after an unconfirmed send | The unconfirmed text with the reason after it, and "Reload" (or "Reconnect") in place of "Send again". |
| Offline | "You’re offline." Send is off. |

Disconnecting the service in Settings dismisses the drafts that wait for it, and connecting it again does not bring them back. A card still open on a device says "Slack was disconnected." until the app loads again, also after the service is connected again.

Edit changes the text and nothing else: "Done" saves it and "Restore draft" brings back the saved text. The recipient and the thread can't be edited. Text not saved yet is kept on this device for 30 days, sealed to this device's key where notes are encrypted (in memory only on a device with no lasting key, until the key can be read, or while this device's storage is full). A draft kept in memory is stored at the next chance, unless another window saved or cleared that draft since. On a phone, Edit opens a sheet with "Cancel" and "Done".

<a id="mail-drafts"></a>**A mail draft** has the same card, and saving it puts a draft in the member's mailbox. Nothing in Aquamarine sends it.

- **Title.** "Reply to Priya Nair", or her address when the message has no name. The line under it has the address and the subject. Until Gmail answers, the title is "Save a draft in Gmail".
- **Save draft** in place of Send, with "Save anyway", "Save again", "Saving…" and "Not saved." for the matching texts above, and "Open in Gmail". It saves at once: there is no wait and no Undo, since the draft can be changed or deleted in Gmail.
- **Saved.** "Draft to Priya Nair saved" with "Open in Gmail", which opens the draft.
- **No answer.** "Gmail didn’t confirm this draft, so it may have been saved. Check for it there before you save it again.", with "Open in Gmail", "Save again" and "Dismiss". Away from the tab, a notice says "Your draft to Priya Nair may not have been saved.".
- **Refused.** The reason is one of four sentences of our own: "Gmail allows no more requests for now. Try again later.", "Gmail refused permission. Sign in to it again.", "Gmail refused this request." and "Gmail couldn’t be reached.". Google's own text is not shown or stored, since it can quote a message.
- **Who gets it.** The sender of the newest message that the member didn't write. The server reads the address, the subject and the message to answer from the thread at the moment of saving; the AI names only the thread. Others on the thread are not added. Google's tools don't show an address set for replies (Reply-To), so the draft goes to the sender.
- **Nobody to answer.** A thread with only the member's own messages, or whose sender has no plain address, reads "Gmail shows no message to answer in this thread.".

**Agent and workflow groups.** Each group has a heading: a chevron, a dot for an agent (a blank of the same width for a workflow, so the names line up), and the agent's or workflow's name in bold. A plain workflow's sets of every run share its group. The heading is a button that opens and folds the group. Inside a card of a group there is no source line, since the heading names the agent or workflow. The sets of a workflow on "Suggest" show only as change marks.

- **Open or folded.** The first group with something to decide starts open. Every other group starts folded, also one that comes later. While the tab stays open, a decision, an Undo or a sync opens or folds no group, with one exception: a Dismiss in the ten-minute run opens the card's group, so that its Undo shows, unless the member folded that group. With no card left to act on, `A` or `D` opens the next one ([keys](#keys)). Once no group is left, the first to come starts open. A folded heading also shows the title of the first item waiting and, when two or more wait, how many (a plain number; screen readers hear ", N waiting").
- **Order.** While the tab stays open, groups keep the order they first showed in, and one that comes later goes after them. As the tab opens, the groups with stuck tasks come first, then those with follow-ups. Stuck tasks or follow-ups that arrive while the tab is open put a new group last all the same, and it is first the next time the tab opens. A group that went, as its last card was decided, comes back in its place. A set with another agent's change [merged into it](../ai/reviewer.md) stays in its own group.
- **Remembered.** Which groups the member opened or folded is kept on this device (local storage), for each agent and each workflow (by its name), and stays as the member left it on the next visit. Nothing is kept for a group the member never opened or folded. It is not synced.
- **Inside an open group.** The Stuck detector's stuck tasks and Waiting-on's follow-ups come first. Then come the change sets, three of them, and a quiet link "Show N more" that shows the rest. Only a group hides sets this way; ungrouped sets never do. Then come the group's lines for what was accepted or dismissed, each with Undo where it can be taken back.
- **Status beside the name.** Small and grey, with quiet links. "Stopped at the AI limit" has "Limits", which opens Settings, AI. "Paused after 3 failed runs" has "Resume" and "Runs". "N held back" has "Show" and "Hide", which open the Reviewer's held sets inside the group; each shows its title, "Held back: <reason>" and "Restore". Held sets are left out of the count and the notification. A paused or stopped workflow has a quiet "Why?" too, which opens its last run's error on a line of its own and closes it again. In the lines with nothing to decide, these links are 44 px high on a touch screen. For a paused workflow, the link that a [failed run](../workflows.md#why-a-run-failed) has to a page in Settings stands after the error, such as "Reconnect".

**One filled button.** The page has one filled (primary) button: the accept of the card in focus, or of the first card when none has focus. On a card whose time has passed it is "Dismiss" instead. A card about an old instruction and a question from the AI have none. Every other accept is outlined. The filled button moves as focus moves (`J`, `K`, Tab, a click).

The small suggestions ("Tasks from your journal", "Entries to file", "Suggestions to answer", "Workflows to run") show 3 rows, then a quiet link "Show N more" that shows the rest. With two or more rows waiting, the heading of "Tasks from your journal" and "Entries to file" has "Add 3" and "Dismiss all", which act on every waiting row, one after the other. A row once added or filed stays in its place as a quiet line, "Added “<title>”" or "Filed “<title>” in <place>", with "Undo", which deletes the task or takes the entry back out of the place it was filed.

With nothing waiting the tab shows "Nothing needs you".

<a id="left-off"></a>**Left off.** The last row of the tab, also under "Nothing needs you", is "5 left off": what AI runs read and chose not to propose. It starts closed on each visit, and a click opens the list, newest first. It doesn't show with nothing in the list, or while "Use AI" is off, also with an item already added: the server adds nothing then. Each row has the title in full, the reason under it and "Add", which is never the filled button.

| Reason | The row says |
|---|---|
| Not sure it is for the member | "Might not be for you" |
| For another person | "Mina was asked", or "Someone else was asked" when the run gave no name |
| Done | "Already done" |
| Repeats a record | "Same as “<the record's title>”". When this device can't read the record: "Already in your tasks", "Already in your calendar" or "Already in your notes". When the record was deleted: "Same as a deleted task", "Same as a deleted event" or "Same as a deleted note". When the run named no record: "Already exists". |

"Add" makes the task at once, and the row becomes "Added “<title>”" with "Undo", which gets the focus. While the request runs, the button is greyed and a press does nothing, also when the member left Today and came back. The added row keeps its height until the pane's width changes, so the next "Add" stays where it was. No notice repeats it. The row stays until the member leaves Today, but is not in the number, and with only added rows the heading is "Left off". When the last row goes while it has the focus, the heading takes the focus and stays until the focus leaves it, or, when a press elsewhere takes the focus, until after the click. An added row whose item is listed again, as another device undid it, has "Add" again. "Undo" deletes the task and brings the row back, with the focus on "Add", also when the connection drops before the list is read again. When an open task that is no subtask still has the title, as another device undid the item and added it again, the row goes and a notice says "You already have an open task with this title.", as "Add" does for such a title. `J`, `K` and the filled button skip these rows, and `A`, `D` and `E` do nothing while the focus is on one.

<a id="run"></a>**The ten-minute run.** "10 minutes" shows with two cards or more. It replaces the list, the status lines and "left off" with one card, the first [in order](#order), whether or not its group is folded. The bar then reads "2 of 6", "8 min left" and has a Stop button. The card has what it has in the list, with the agent's or workflow's name above its title, as there is no heading.

- **Which cards.** Every card of parts 1 and 2 above, those behind "Show N more" too. The cards are the ones that waited when the run started. One that comes later waits for the list. One decided on another device is left out, so "2 of 6" becomes "2 of 5".
- **Skip** goes on to the next card and leaves this one in the list.
- **Tomorrow** hides the card until the next day starts in the workspace's timezone, which is the member's: there is no timezone of one's own. The card is then in no list and no count: not the tab's, the sidebar's, the phone bar's, either "Needs you" widget's or the one the assistant reads.
- **No Tomorrow** on a card that can't wait that long: a booking request that ends before then, a question or a workflow to run whose 7 days end before then, a message being sent, the people an answer named, tasks from the journal and entries to file (kept for their day only), and suggestions to answer in an encrypted workspace (kept until the app closes). An extension's question has none, as "Not now" does the same.
- **The last decision** shows under the buttons with "Undo", such as "Added 2 tasks", "Dismissed “…”", "Skipped “…”" or "Back tomorrow: “…”". Several talks on one card are counted: "Skipped 3 talks". So are talks with other changes: "Skipped 3 changes". Undo of a dismiss, Skip or Tomorrow brings the card back. Undo of an accepted change takes back what it made, and the change does not wait again. An answer, a sent message, a started workflow, "Split", "Keep", "Give to agent" and "Mark sent" have a line without Undo, as they can't be taken back. "Drop" has its own notice with Undo.
- **After ten minutes** the card stays until it is decided. Then the list is back, and its button reads "Keep going", which starts ten more minutes with the cards that wait.
- **At the end** the list is back with the last decision and its Undo under the bar, except after Skip. With no card left the tab reads "Nothing needs you", with "1 back tomorrow" when some were put off.
- **Focus** goes to the title of the next card, and as the run ends to the button that starts one.
- **A press within half a second** of the card changing does nothing, so that a double press decides one card. The same goes for a talk that leaves a card with others on it, and for the list as the run ends. "Undo" takes a single click at once, and a key after the half second. A key held down counts once, in the run and in the list.
- **Read out.** The bar announces "2 of 6" and not the minutes. The minutes change once a minute, with nothing else drawn again.

### Ending at once

Opening the tab and leaving it decides nothing. Closing a card's "Why?" changes nothing.

### Becoming extended

- **"Why?".** Opens a line under the actions: the run's own reply; when it left none, "The workflow <name> proposed these." for a workflow's run, or what the member wrote, "You wrote: “<message>”", cut to three lines, for any other. With neither, as when the message was cleared because the workspace is encrypted, it says "The message for this change isn't kept." The run is fetched when the line is opened, and the line is empty while it loads. If that fails it says "Couldn't load this. Try again." and pressing "Why?" again fetches it again; otherwise pressing it again closes the line. An MCP client's change has no run, so it has no "Why?".
- **Ticks.** Unticking a change also unticks the changes that use what it makes; the button counts only the ticked ones ([proposed actions](../ai/proposed-actions.md)).
- **"Answer" on an extension question.** The note shows, if it was hidden, and its write box turns to that question until it is answered or cancelled: its label reads "Answer: <question>", with the extension's placeholder or "Answer", and a Cancel.

### While extended

<a id="keys"></a>**Keys.** On the tab, `J` focuses the next card and `K` the one before (the first card when none is focused), or the keys the member [chose](../settings/preferences.md) for "Next item" and "Previous item"; `A` presses the accept button of the card in focus (or of the first card when none is focused): the accept button on a change set ("Add 2", or for a set of one change its own verb, such as "Add"), the first suggested answer on a question, "Answer" on an extension question, "Add" on a row; `D` presses "Dismiss" on a change set or an AI question, the ✕ on a row or "Not now" on an extension question; focus then moves to the Undo of the line that says what was decided, after `A` on a change set too. When no card shows and folded groups have something to decide, `A` or `D` decides nothing: it opens the first of them, as a click on its heading does, and moves the focus to its first card. The next press acts on that card, but not one within half a second or a key held down. `E` opens the AI bar for a change set other than a booking request and presses "Reply" on a question, which moves the focus to Today's write box. On a reply card `A` presses the main button ("Send", "Try again", "Reconnect" or "Open in Slack"), `E` "Edit" and `D` "Dismiss"; no key presses "Send anyway" or "Send again". While an agent heading has focus, the Up and Down arrows move focus between agent headings; Enter or Space opens or folds the focused group. In a run `S` presses "Skip", `T` "Tomorrow" and Escape "Stop", without Shift and once for each press. Any other key with Ctrl, Cmd or Alt is not taken, and neither is a key typed in a field. The keys work from anywhere on Today's page while the tab shows, the tab just clicked included, but not from another pane or a dialog. Not confirmed on a phone.

The count and the cards follow the store: a proposal decided in the AI bar, a question answered there or a task added from the journal elsewhere changes them at once.

### Finishing

- **Accept on a change set.** Goes straight to the server as the AI bar's buttons do, with progress and failures on the card. Accepted changes become records; the card leaves with its last waiting change. A quiet line says what was done, such as "Added 2 tasks", with "Undo" where it can be taken back, at the end of the agent's group until the member leaves Today. When the card had the focus, "Undo" gets it. Undo takes back what was made, and the change does not wait again.
- **Dismiss.** Every dismiss leaves a quiet line "Dismissed “<title>”" with "Undo" in the item's place, until the member leaves Today. For change sets the line sits at the end of the agent's group. After a dismiss, Undo gets focus. Undo puts the item back. See "History and undo" for when the dismiss is sent.
- **A suggested answer.** Sends the answer as the next message of the conversation (for a question from a workflow or agent run, as a new run in its conversation) and the question leaves. An error shows as a status note and the question stays, also when the run that reads the answer fails.
- **"Not now" and "Stop asking".** "Not now" hides that question for today and counts the refusal for that extension; "Stop asking" marks the extension stopped, so it asks no more.
- **"Add" on a row.** Makes the task or files the entry; a failed write shows its error and the row stays. The dismiss removes the row and leaves a Dismissed line.
- **"Add" on a left-off row.** Needs the server, which makes one task however often it is asked. A request that fails shows a notice, and the row stays. When an open task has the title, the notice says "You already have an open task with this title." and the row goes, with the focus on a row beside it, or on "0 left off" when there is none. When the item is gone, it says "This is no longer in the list.".
- **"Undo" on a left-off row.** Refused with a notice once the task was edited, and the task stays.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Not today | The day's timeline shows, on a wide pane with the heading and count. | "Needs you" returns to today and opens there. |
| Count over 99 | The sidebar, the widget and the tab or heading read "99+". The tab's tooltip has the full number. | The number follows the cards. |
| One waiting | "1 needs you" in the widget. | No effect. |
| Narrow window | The same tab, in the Today screen. The phone's bottom bar shows the count beside "Today". | No effect. |
| Encrypted workspace | The same cards. A dismiss that the server would strip waits until its Dismissed line goes (see History and undo). | No effect. |
| Scoped token | `GET /needs` is refused, so questions from workflows and agents are left out. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Stops a run. On a wide pane it closes the full list. No effect on the tab. | Gives the write box back to the note while it answers a question. |
| Click outside | No effect. | No effect. |
| Navigate away | "Away" is another screen; the timeline is not. The tab choice is kept; nothing is decided. A run ends. | A decision already sent completes. A dismiss still waiting is sent, and the Dismissed lines go. |
| Switch workspace | The cards and the count are those of the new workspace; questions fetched earlier are dropped. A run ends. | A decision in flight completes on the server, as in [proposed actions](../ai/proposed-actions.md#cancel-and-interrupt). A dismiss still waiting is sent first, and the Dismissed lines go. |
| Window hidden or closed | Nothing is lost; the cards come from the store and the server. | A dismiss still waiting is sent (see History and undo for what is lost). |
| Server unreachable | Tomorrow is queued. The count stays, from what the device holds. Deciding a change set fails with an error. | Same. |
| Signed out | The tab closes with the shell. | Same. |
| Key unavailable | No interaction. | No interaction. |
| Changed elsewhere | A proposal decided on another device leaves the store with the next refresh; the card goes then. | A decision on a card another device has decided fails with the server's message. Not confirmed. |
| Deleted elsewhere | The record a change names is gone: accepting fails and the change shows as failed. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Proposals and questions are the member's own AI's. `GET /needs` answers only a session with every scope; a scoped token gets 403 and the client leaves workflow and agent questions out of the count. No other member sees them.

**Encryption.** The cards show the summaries the server holds. Tasks the sweep found and entries to file come from this device's journal, which is read on the device. Suggestions to answer are kept on this device: in local storage where notes aren't encrypted, and in memory only where they are, so there they last until the window closes. Once this device knows that the notes are encrypted, the stored rows are deleted: when the app starts, for every workspace this device has recorded as encrypted, signed out too, and while it runs, when this window, another window or another device turned it on. A window that was open then still lists them, from memory. A row taken off the list leaves storage at once, also before this device knows, and until it knows no new row is stored. A note still open while the workspace is switched leaves its rows under its own workspace, not the one opened. The answers whose people can be added to People are kept the same way. Where notes are encrypted, so are left-off items: the device opens them, keeps them in memory only, and sends the title when the member adds one, because a task is not encrypted.

Tomorrow stores the kind of card and an id, never a title. For a suggestion to answer, which only this device has, it stores a short hash, and nothing where notes are encrypted. A member can put off up to 500 cards; the server refuses one more, and that card stays.

**Offline and sync.** The count and cards come from this device. Tomorrow and its Undo are queued like other writes, and the cards put off are kept on this device too, so none shows while the app starts. A Tomorrow that the server refuses brings the card back with the reason. One sent only after its day has come puts nothing off. Deciding a change set or answering a question needs the server and is not queued ([proposed actions](../ai/proposed-actions.md)). Adding a found task and filing an entry go through the usual writes. Adding a left-off item is not queued: the queue would keep the title of an encrypted one on this device in plain text.

**Other devices and members.** The proposals and questions are the member's across devices. Questions from `GET /needs` are fetched when Today shows. With the live stream open and AI on, a run that no thread on this device follows (a workflow run, an agent run or a booking request) asks for the waiting proposals and `GET /needs` again when it ends, as does a stream that may have missed notices, so the count and the cards change without a reload. A card put off, or taken back, on another device leaves or joins the list and the counts at once with the live stream open, else with the next `GET /needs`, which the app also asks for as it starts and as a day begins. The server forgets that a card was put off once it is decided, deleted or back. A left-off item added or undone on another device leaves or joins the list the same way. The app asks for `GET /needs` too after fetching everything again, when that passed over a change to a left-off item. An answer to `GET /needs` older than the one shown is dropped, and one asked for before something was added, undone, answered or dismissed here doesn't bring back what that changed. Without the stream, questions change when Today shows and proposals on the next workspace load.

**History and undo.** [The run](#run) has one line with Undo for its last decision. In the list, a change set's "Undo all" shows for two or more applied changes. A single applied change has no Undo on the card; the line that says what was accepted has it. A found task added or an entry filed keeps a line with "Undo" in its group. Undo of an added task, or of a filing that made a task, is refused while that task has a subtask, and the line stays ([quick capture](../shell/quick-capture.md)).

Every dismiss leaves a "Dismissed “<title>”" line with "Undo" until the member leaves Today.

- **Change sets.** The dismiss is sent at once, and Undo asks the server to put the changes back to waiting (`POST /ai/actions/:id/reopen`, or the batch's "reopen"). The server refuses this after the dismiss stripped the change, so for those the dismiss waits instead: when the workspace has an encrypted extension collection, for a device run's change (`read_updated_at`), and for a change that writes a note this device encrypts.
- **AI questions, journal rows, entries to file, extension questions** ("Not now", the ✕) **and suggestions to answer** wait the same way. A dismissed AI question is marked on its run (`POST /ai/runs/:id/dismiss_question`), so it leaves the other devices too, and the AI gets no answer. Another device whose AI bar holds the conversation asks for the run again when its live notice arrives, and drops the question. An entry in today's note does the same with its question when this list no longer has it: an answer given on another device then shows under the entry on this one.
- **A waiting dismiss** is hidden at once, left out of the count on this device, and sent when the line goes: Today is left, or the window is hidden or closed (`pagehide`).
- **A waiting dismiss that fails**, such as one sent offline, puts the item back in the list and the count, with a notice. An AI question whose conversation was deleted, or a workflow whose entry was, goes with no notice.
- **Costs of waiting.** Until it is sent, other devices, the AI bar on other devices and their counts still show the item. The dismiss of an AI question or a workflow to run is sent even as the window closes. Another item's is lost if the window closes before the request completes, and the item shows again on the next load. The capture box on another device keeps showing a dismissed question until the app loads again there.
- **Self-tuning.** A dismiss that was sent may queue a self-tuning job for the agent. Undo puts the changes back, but the job stays queued.
- **No Undo.** People proposals (People to add) have no Undo.

**Containers.** Needs you belongs to one workspace; a switch rebuilds it.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension offers one question to Today. It, and the People extension's proposals, show here. An extension may stop offering after "Stop asking".

**AI and MCP.** Questions come from the AI bar, workflows, agents and MCP clients' proposals. The `GET /needs` page also lists proposals; the client counts those from its own store, and uses the route only for questions. The route lists a question 7 days at most, only while its conversation has no later run, other than failed ones and replies to another run (`context.answers`), and the member has not dismissed it; and proposals of remote servers (messages to other people included), of tools that apply at once and of runs with no run id are left out. The Android widget takes its count from this route, so a waiting message is not in it. A set of one change comes with its `title` in the words the card uses, for that widget. This route, `GET /stuck_tasks` and `GET /follow_ups` leave out what the member put off, and this one lists it as `snoozed`.

**Notifications and webhooks.** No notification is made for a waiting card.

**Preferences.** The journal sweep reads "journal_sweep" ([quick capture](../shell/quick-capture.md)). Filing set to Suggest holds entries here.

**Where the count shows.**

- **The tab.** A quiet number after "Needs you" when something waits, "99+" past 99. On a wide pane the heading has it. The tab's tooltip and accessible name have it in words, such as "Needs you, 2 waiting" or "Needs you, 6 waiting from 3 agents".
- **The sidebar.** A quiet number after "Today". Read aloud as ", N need you".
- **The phone's bottom navigation bar.** The number after "Today" ("Today 4"), read out "Today, 4 need you".
- **The tray.** The note's tray carries no count, since the tab or heading above it does. It no longer lists extension questions, people proposals or found tasks.
- **The widget.** "Needs you" in the widget tray ([panes and widgets](../shell/panes-and-widgets.md)): a button "N need(s) you" and the first cards [in order](#order), up to 4, each with its title and one plain reason, such as "Morning triage is waiting", "Priya is waiting for a reply", "Due Thu 7" or "From Morning triage". It says that somebody waits only when a run or a person does. Each opens Today on "Needs you"; with none, "Nothing needs you". Its pane header has "Open Needs you".

## Edge cases

- The count is of decisions, not of changes. A change set counts once however many changes it holds, so a People pages run that names two people reads "Needs you 1", as the "Add 2 tasks" set above does. The people an answer named count once, as their one card. Found tasks and entries to file are each decided on their own row, so each counts once.
- A question stays 7 days, then it no longer counts.
- A "Group" of two or more rows adds them in order and stops at the first error.
- A set the AI bar and this tab both show is the same set: deciding it in one removes it from the other.

## Open questions and verification

- **Not confirmed:** whether a card stays after its last change is accepted. The set is rebuilt from the proposals the store holds, so it should leave.
- **Not confirmed:** the keys on a phone.
- Kept tests: `clients/app/test/needs_you.test.tsx`:
  - the "changes of a client over its limit" suite
  - "loads the waiting changes with AI off"
  - the "Needs you beside the timeline" suite, with `clients/app/test/today_preview.test.tsx` "the home page's Today has only the note beside the timeline, and loads no Needs you even when the app was left on it" and `clients/app/test/extensions.test.tsx` "shows the note under the Needs you tab only while its box answers a question"
  - "dismisses a question with Undo, and tells the server as the tab is left"
  - "brings a question back when its dismiss fails"
  - the "The ten-minute run" suite, with `clients/app/test/reply_card.test.tsx` "goes on to the run's next card once it is sent, with the draft in full and no Tomorrow meanwhile"
  - the "Needs you after a switch of workspace" suite
  - "drops a question whose chat was deleted"
  - replies from Today's box, unsent ones and answers given on another device: the "Today's write box" tests in `clients/app/test/ai_reopen.test.tsx`, `clients/app/test/capture.test.ts` "keeps an unsent reply sealed while notes are encrypted, makes no task of it, and reads it back", "doesn't call a reply unsent that another tab is still sending", "leaves a reply that another tab couldn't send to that tab" and "gives back a reply that another tab was sending as it closed", and contract cases `ai/a-reply-names-what-it-answers` and `ai/a-reply-sent-twice-makes-one-run`
  - "opens at the question that was clicked, also one that this device has yet to load"
  - a question in an open conversation: `clients/app/test/ai_reopen.test.tsx` "shows a question in the box's conversation with its answers and not in Needs you, until the conversation is closed" and `clients/app/test/ai_chat_widget.test.tsx` "has the buttons of its question and changes, but for a change with its own row, and Needs you has them once it closes"
  - "opens at a question it holds when mounted outside the page, without waiting for the server"
  - "moves between cards with J and K from the tab just clicked, and accepts the card in focus with A"
  - "shows the new values on a set's change lines, in the member's date format"
  - "shows a plain workflow paused after 3 failed runs as a status line, whose Resume turns it back on and Runs opens"
  - "loads a run only on Why?, which tells what the member wrote when there is no reply, and loads it again after a failure"
  - "names a booking page's request by who sent it, with the visitor's message as outside text, no Why? and no conversation to open"
  - "says when a request's time went by while it waited, and fills Dismiss without moving it"
  - "counts a proposed event's time as passed only once it is over and was still to come when proposed"
  - "reads a proposed event's times as the server does"
  - "shows a quiet line for each watched page that can't be read, whose Stop watching stops it"
  - "groups agents' sets under their name, three and Show N more, keeps what the Reviewer held behind a status link, and leaves a Suggest agent's out"
  - the "keeps the groups as they first showed while the tab is open" suite, which covers `A` and `D` with every open group finished
  - "leaves a Dismissed line with Undo for a dismissed set, which puts its changes back"
  - "holds the dismiss of a device run's change until its line goes, so Undo needs no server"
  - "puts the tasks Stuck detector flagged first in its group, where Split asks the model, Keep clears one, and Split goes with AI off"
  - "shows Waiting-on's drafted follow-up in its group, where Copy copies the words and Mark sent clears it"
  - "shows each talk People pages found as its own row, where Add logs it and ✕ dismisses it with its own Undo"
  - the "Suggestions to answer" suite, whose "once notes are encrypted" cases cover the stored rows, with `clients/app/test/pages.test.tsx` "files what is left of an encrypted note under its own workspace when it closes after a switch to a plain one", "names the AI's suggestions kept for Needs you by what Add would do, and leaves out one that is only a date", "names %s for Needs you by its card's button" and "keeps one of two tasks on the same day when the other is dismissed in Needs you, also once its sentence is edited"
  - "makes one task of two presses, says so in the row alone, and Undo takes it back, with the focus on what took the button's place"
  - "keeps the row and says why when the request fails, queues nothing, and makes one task when the answer was lost"
  - "says that an open task has the title, or that the item is gone, and drops the row"
  - "follows what another device adds and undoes"
  - "lets go of one added here that another device undid and added again"
  - "keeps an Add and an Undo when GET /needs answers what it was asked before them"
  - "drops a GET /needs answer older than the one shown, and uses the only one when a newer request fails"
  - "counts only what can still be added, and hides an added one too while AI is off"
  - "keeps the focus in the row when an open task has the title, also of the last one, so A decides no card"
  - "greys Add while its request runs, also after the tab was left, and sends one request"
  - "keeps the empty heading through a press elsewhere, so the page moves after the click"
  - "lists an item whose title only a subtask has, also after Undo"
  - "keeps the task when it was edited after the add, and says why"
  - "shows nothing of it in the workspace switched to while the request ran"
  - "opens a sealed title here, sends it with the add, and keeps none of it on the device before that"
  - the "the title of one change" suite, whose table (`clients/app/test/change_titles.json`) the server's titles are tested with too.

  `clients/app/test/live.test.ts` "drops a question from the AI bar once another device dismissed it". Contract cases (`crates/aquamarine-contract/tests/cases/activity.rs`): "needs/proposals-and-questions", "needs/tomorrow" and "needs/tomorrow-of-task-agents"; (`working.rs` beside it): "working/finished-with-a-dismissed-question"; (`crates/aquamarine-contract/tests/cases/ai.rs`): "ai/reopen-dismissed-change". The reply card: `clients/app/test/reply_card.test.tsx`, and the contract cases that start with "slack/reply" in `crates/aquamarine-contract/tests/cases/slack.rs` and with "mail/" in `mail.rs` beside it.
- **Not confirmed:** the reply card against the real Slack, including the form of its thread text, which the names, the messages and the link are read from. The same card against the real Gmail, including whether the saved draft's link opens the draft.

Verified against Aquamarine commit: Not yet verified against a running build.
