# Needs you

## Summary

"Needs you" is a part of Today. In a narrow pane it is Today's second tab; in a wide one its first two cards show above the day's note, and an arrow opens the page ([beside the timeline](#beside)). [The page](#page) lists every card and opens one of them; after a decision the next one opens by itself. It lists what waits for the member to decide, one card for each: messages to other people that the AI drafted, changes the AI or a workflow proposed (one card for each run), questions the AI asked that nobody answered, [sheets](#sheet) with a part that is still open, questions that the member's own outside agents asked in a [channel](../ai/channels.md#questions), the plans and the finished work of those agents (one card of each for a channel), questions an extension offers, [what the app asks by itself](asks-by-itself.md) before a date or after a quiet time, people an answer named, tasks the journal sweep found, entries waiting to be filed, workflows a journal entry asked for, and workflows that failures paused or that the member's AI limits stopped ([workflows](../workflows.md)). The cards show on today only.

The count is the number of cards: the people an answer named share one card and count once. The same count shows beside "Today" in the sidebar, beside "Today" in the phone's bottom navigation bar (as "Today 4", read out "Today, 4 need you") in the "Needs you" widget and after the name of Today's tab or heading. In the list of [channels](../ai/channels.md#the-screen) a channel has the number of the cards that are about it. The count shows nowhere else: Today's tray has no count of its own, a phone has no "changes to review" row above its bottom bar, and the More button carries no count. The count and the cards are built from what this device already holds, so they show with no request, except for those that come from the server's `GET /needs`: questions that a workflow or agent run or an outside agent asked, sheets, plans and finished work in channels, workflows a journal entry asked for, paused and stopped workflows, what the app asks by itself, and browser tasks that wait for an answer.

`GET /needs` also answers `left_off`: what AI runs read and chose not to propose ([left-off items](../ai/proposed-actions.md#left-off-items)). It waits for nothing, so it is in no count, no badge and neither "Needs you" widget. The page lists it [at its end](#left-off).

The proposed changes show with AI off too: a workflow tool step and a task agent's pass need no model, and reading what they proposed calls none.

Nothing here decides by itself. A card with no answer stays, and the count stays with it.

<a id="order"></a>**The order.** The page, the cards beside the timeline and the "Needs you" widget have one order, by fixed rules:

1. booking requests, the one that ends first at the top;
2. questions from the AI, a workflow or an agent, sheets, the plans and the finished work of a channel, browser tasks, and what an outside agent [asks access for](../ai/agent-access.md), the longest waiting first;
3. messages to other people: replies to a message somebody sent, then other messages and follow-ups;
4. stuck tasks by due date, those without one last;
5. what [asks by itself](asks-by-itself.md): the nearest date first, then questions about you and the Goal keeper's, the longest waiting first;
6. everything else: the change sets of the AI and of MCP clients, those of each agent and workflow, workflows to run, extension questions, people to add, tasks from the journal, entries to file, suggestions to answer, and two records that may be [the same person](../records/merge.md#the-card);
7. the fourth and later change sets of one agent or workflow.

Nothing is scored and nothing is learned. While the page is open its cards keep their places: a new one goes to the end of its kind (1 to 7), and one that Undo brings back takes its old place. The order is made anew at the next visit.

## The simple case

A workflow proposes two tasks. The sidebar shows "1" after "Today". The user opens Today, sees "Needs you 1" and presses the arrow beside it (in a narrow pane, the tab, then the row "Add 2 tasks", "From Morning triage"). The open card names "Morning triage" and has the title "Add 2 tasks", a row with a tick for each task, and "Add 2", "Dismiss" and "Why?". They press "Add 2". The tasks are added, the counts go, and the page shows "Added 2 tasks" with "Undo" over "Nothing needs you".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Timeline: open Today
    Timeline --> Page: the tab or the arrow, a widget, the Right arrow
    Page --> Timeline: the Timeline tab, the Left arrow, Back or Escape
    Page --> OtherDay: "Previous day" or "Next day"
    Timeline --> OtherDay: "Previous day" or "Next day"
    OtherDay --> Timeline: "Today", or the day arrows
    OtherDay --> Page: the "Needs you" tab or arrow
    Page --> Page: decide the open card (commit), Tomorrow (commit), Undo, another card
    Timeline --> Timeline: decide a card (commit), Reply or Answer turns the box
```

### Starting

<a id="beside"></a>**A wide pane** has the two columns of [Today](today-dashboard.md): 760 px wide or more, however short. It has no tabs. The right column starts with the heading "Needs you", the count ("99+" past 99) and an arrow, "Open Needs you".

- **Cards.** Under the heading are the first two cards [in order](#order). The second shows only where it fits whole. Each names who proposed it, except in a pane under 340 px tall. Long words end after two lines, and the page has the whole text. A question, and the words that a button sends or copies, a reply's draft and a follow-up, are never cut. No button is filled; the first one and every suggested answer are outlined. One card too tall for the column scrolls inside, with its buttons in view over the text, and keeps the height of its parts while the member types in the note's box.
- **In a short pane** one card shows, a reply without the message it answers and its link to the service. The day's note gives way to the card: first to its heading with its arrow and the write box, then to the write box alone. The write box is always at the bottom of the column. An entry that failed or that waits for an answer still shows. In a pane at most 260 px tall, what the card asks and its buttons share its first row, and the rest scrolls under them. While the note has given way, the line above the chips that says what the typed words will become is left out.
- **A card in use** keeps its place while new cards arrive: one that has the focus, whose draft is being edited or whose request runs. The new ones show in the count and on the page.
- **After a decision** the next card comes up, and one line above the cards says what was decided, with Undo where it can be taken back. The next decision's line takes its place. The focus, when it was in the card, goes to the card that takes its place, so that the next key decides that one, or else to Undo. Undo pressed with the keyboard puts the focus on the card that came back. A press within half a second of the cards changing does nothing.
- **The arrow** opens [the page](#page) across the pane, with a back arrow and the title "Needs you". The timeline and the note are hidden. The back arrow and Escape return to the timeline, with the focus on the arrow. Escape first goes to an open menu and to a field being typed in. It also leaves the page when it could not be loaded.
- **With no card**, but a workflow paused or stopped, the lines of the status section (part 3 below) show under the heading.
- **With nothing waiting** there is no heading, only the note. The heading stays while a line with Undo shows.
- **On another day** the heading, the count and the arrow show without cards. The arrow opens today's list.
- **Keys.** `A`, `D` and `E` act on a card beside the timeline only while the focus is in it. `J` and `K` don't move between these two.

The arrow, the tabs and a change of the pane's width keep the last Undo line, the ticks and what is typed. Links to Needs you, such as a widget's, open the page.

When the page's code could not be loaded, the timeline stays, and it is asked for again when the page opens and when the device is back online.

In a narrow pane and on a phone, also one on its side, the tab bar (a tab list labelled "Today") shows under the header on every day. On another day "Timeline" is the chosen tab, and "Needs you" returns to today and opens there. The tab bar follows the setting "Tabs" in Settings, Appearance. The user picks "Needs you" with a click, with the arrow keys, Home or End (which move the focus too), or by a widget's button. A question's line in the "Needs you" widget, and a "Needs an answer" row in the "Working now" widget, open the page at that card, or with the focus on Undo while its dismiss waits. These rows only open the card. Opening the page asks the server for waiting questions, page after page while there are more than 50. A failed request keeps the last answer and shows nothing. When only a later page fails, the ones that came show, with what the last answer had of the rest, and the next request asks for all of them again.

The tab chosen, or the page being open, is remembered for the session on this device, for every Today screen, not saved to the workspace. If the user leaves Today on "Needs you", it opens on "Needs you" next time. The day arrows choose "Timeline", so going to another day and back shows today's timeline.

<a id="page"></a>**The page** has the list and the open card.

- **Wide,** in a pane of at least 720 px, they are side by side and the first card is open. Each column scrolls on its own.
- **Narrow,** and on a phone, the list shows alone. A press on a row opens its card in the list's place. The card's buttons stay in view and its text scrolls above them, unless they would take more than half of the height, as they can with large text. "Back to the list" returns to it, where it was, with the focus on the card's row. A pane that gets narrow while the focus is in the list shows the list, with the focus where it was.
- **A row** has the mark of who asks, or for a change the icon of its record, the title cut at two lines, [the project](#project) on one line, and one plain reason: "Answer by 17:00", "Morning triage is waiting", "Priya is waiting for a reply", "No reply from Maya since Tue 3", "Due Thu 7", "Overdue since Sat 2", "Morning triage", "From your journal". The title of a change is its record's name, and for a set the first one's, with the number that wait after who proposes them: "Term planner, 3 to review". A booking request's time is its end, after which the row says "Time has passed". It says that somebody waits only for a run that goes on with the answer, and for a person whose message is the last one in the conversation. The service is asked for the conversation when the page opens; until it answers, the row says who drafted the message.
- <a id="project"></a>**The project** a card belongs to stands under its title, on the row, on the card here and beside the timeline, and in the widget. Its name is cut with an ellipsis. Nothing stands there for a card of no project. A project that is renamed shows its new name, an archived one keeps its line, and a deleted one has none.
  - A question, a plan or finished work of a [channel](../ai/channels.md) has the channel's project. General has none.
  - A follow-up, a stuck task and a reply that a task was made from have the task's own project, as Lists shows it. A subtask has none, unless it was given one.
  - A change has the project it names, or that of the task it names. A new subtask without a project of its own has its parent's. A task that moves from one project to another has none. A set has a project when all its changes have the same one. A change to a project itself has none, as its title names it.
  - An entry to file in a project has that project. A question about a task or a project has it too, unless its text has the project's name. A sheet has the project that its conversation was about. Other questions, browser tasks, workflows to run and suggestions have none: nothing they hold says which.
  - A card that names its project elsewhere doesn't repeat it: a channel's cards, and an outside agent's suggestion that lists the project it would set.
- **Over the card** are "Previous card", "2 of 6" and "Next card", then one line that says what was decided last, with "Undo" where it can be taken back. The card names its source, has all that it can be decided with, and "Tomorrow" under it.
- **After a decision** the card that takes its place opens, or else the last one, with the focus on its title. Undo opens the card that came back.
- **A card that arrives** never changes which one is open. One decided on another device goes and the next opens, but not while the member types in it or in its box: then it stays with its words and the reason.
- **At the end of the list** are the status lines (part 3 below) and [what was left off](#left-off).
- **Nothing waits:** "Nothing needs you", or "Overdue, 2 tasks" while the ["Overdue" link](today-dashboard.md#question-chip) counts some, with the last line and its Undo, and "1 back tomorrow" when some were put off.

**1. Change sets.** One change has its record's name as the card's title, once, then its value, its project unless the value names it, and who proposes it: "Return The Salt Road", "Due Tue 12 Jan, Errands", "From Library helper". Several have a title such as "Add 3 events", who proposes them, and [a row](../ai/proposed-actions.md#row) for each. Who proposes them is the agent, the workflow, the MCP client or "AI"; a booking request has "Booking request from <name>" over its title. A booking request has no "Why?", since its run is no conversation ([booking pages](../external/booking-pages.md)). A card of [memory tidy-ups](../ai/memory-tidy-ups.md) or [contradicting notes](../ai/contradicting-notes.md) shows each line as it is and as it would be, with the reason. One about an [old instruction](../ai/contradicting-notes.md#old-instructions) asks "Still true? “Keep Fridays free”", with "Keep" and "Remove", and then reads "Kept “Keep Fridays free”" or "Removed “Keep Fridays free”" with Undo. One about [a fact that may have changed](../ai/contradicting-notes.md#facts) is the same card with "Keep" and "Not any more", and goes after seven days. The sets of a workflow on "Suggest" show only as change marks. The Stuck detector's stuck tasks and Waiting-on's follow-ups have cards of their own.

**2. Questions and small suggestions**:

1. **A question the AI asked** in a conversation on this device: "AI asks", the question, one row for each suggested answer, and "Dismiss". A typed answer goes in [the box](#reply). <a id="in-a-conversation"></a>While that conversation is open on the same screen, in the card above Today's write box, a floating card or the AI chat widget, the question shows there only, right above the field that answers it. Needs you on that screen then has no card for it and leaves it out of the count beside its name. The same holds for a set of changes that the conversation's latest answer proposed. Other screens, devices and badges count it as before. When the conversation is closed, folded, replaced or hidden, such as by the page, the card is back at once, also offline.
2. **A question a workflow or agent run asked** that no conversation on this device holds: "<workflow's name> asks" (or "AI asks"), the question, its suggested answers and "Dismiss". An answer goes on with the conversation it was asked in. One to the [Goal keeper](../agents/standing.md#goal-keeper)'s question is kept with the goal and starts no run. A [question about the member](../ai/questions-about-you.md) has a link to what it is about; its answer is saved there, with Undo.

   <a id="reply"></a>**The box.** On the page Today's write box shows under a card only when the card is a question that takes a typed answer, the AI's or an extension's. It is already turned to that question, and its placeholder names who gets the answer: "Reply to Morning triage". Beside the timeline "Reply" on the card (or "Answer") turns the box to the question: the question shows over it, and Escape or ✕ gives it back to the note.

   What is typed belongs to its question. It is there again when its card is opened again, on another screen and after a switch of workspace, and never goes to another question or into the note. It is lost when the app closes or reloads, except for a question about an entry in today's note. An answer that isn't sent or saved stays in the box with the reason; when the box no longer shows the question, a notice says so, with "Open reply". When the question goes meanwhile, as another device answered it or its record was deleted, the box and the card keep the words and the reason, the card has "Discard", and only this device counts it. The same happens to words typed in the box when a suggested answer is pressed. "Dismiss" and "Discard" delete the words, "Dismiss" once its Undo is over. A question about an entry in today's note differs when it is answered elsewhere: sending the words goes on with the entry's conversation.

   A reply to a question about an entry in today's note that can't be sent stays in the box, under a line that says why, and the question stays here and at its entry: "Not sent: You're offline.", that "Use AI" is off, that the last answer is still being written, or, where notes are encrypted and the AI may not read them yet, "Choose Allow in Today, then answer again.". The box is the note's again once the AI has the reply, unless more was typed meanwhile, which is a second reply to the same question. When the AI got the reply but its run failed, the entry shows the error, the question waits again, and "Reply" or "Other" has the words. When the box has turned to something else by the time a reply is refused, a notice says so, with "Open reply". Each question has its own unsent words, which Escape keeps and the note's own draft never mixes with. They are kept on this device, sealed while notes are encrypted, so they are there after a reload and a switch of workspace too, and the box turns to the question again if it was there before.

   When no answer came to a send, because the connection was lost or the app was closed or reloaded, the app first asks the server whether it has the reply. A reply that it has shows under its entry and leaves the box, whether the AI is still reading it, has answered it or failed on it, and in the last case the words come back with that error. When the server doesn't have it, or can't be reached, the words come back to the box: "Not sent: the app closed before it went out.", or that the server can't be reached. The app asks again once it can reach the server, and takes the words back out of the box if they were sent, unless they were changed since. The same words sent again never make a second reply. A tab opened while another is still sending waits for that one.

   > Technical note: each reply is sent with an id that the device made (`context.sent_id`), and the server answers a second one with the same id with the run it has. An older server ignores the id.

   While Needs you shows the card beside the note, the entry has a row with the question, whose "Answer" leads to it: the card lights up and takes focus, and for a question without answers to pick from the cursor goes to the write box to type the reply. Where the card doesn't show (the Timeline tab, a phone, a card that has no room beside the timeline), the entry has the question with its answers and "Other". Each answer and what the AI says to it show under the entry, and "Reply" there goes on with the same conversation, on this device also after a reload that day. A reply stays under the entry it answered, whatever was written since, and the AI is told which of its messages it answers when that isn't its last. It answers no other entry's question: that one keeps waiting. A new entry in the same conversation does pass the question before it.
   <a id="channel-question"></a>**A question an outside agent asked** in a channel, for the member it is signed in for and nobody else, while it waits ([channels](../ai/channels.md#questions)). It is the card that the channel has: "Claude Code asks", or "Claude Code is waiting" once it said that it can't go on, the question, the reason, a quiet link such as "Water the beds in Garden" that opens the thread, where the work stands, a button for each choice with the suggested one first, or a row for each when the agent gave facts, "Reply" and "Dismiss". With a [sheet](../ai/channels.md#sheet) the page has it over the answers, and beside the timeline "Answer" opens the page. All of the agent's words are plain text, and only a row or the widget cuts them. A typed answer goes in [the box](#reply). When the task changed since the question was asked, the first press sends nothing, the card says what changed, and "Send anyway" sends it, a typed answer with the words that are in the box then. "Dismiss" is sent at once, and the agent hears of it. "Answered “…”" and "Dismissed “…”" have "Undo" until an agent has the answer, and Undo puts typed words back in the box. Answered, dismissed, withdrawn or undone in the channel, it goes or comes back here at once with the live stream open, and the other way round. It goes too when its 7 days are over, its task is deleted, its channel is turned off, its project is archived or notes are encrypted, and is back after the last three only if it still waits. Where its card in Needs you and its channel show on one screen, only the card has the buttons, and the channel has the link "Question in Needs you".

   <a id="channel-cards"></a>**A channel's plans and its finished work**, for the member whose agents these are and nobody else: the cards that [the channel has](../ai/channels.md#cards), one of each for a channel, with its name. The row of several says "Approve 3 plans" and "3 agents are waiting", or "3 finished tasks" and "Codex and Gemini CLI finished"; the row of one has the plan's step or the task's title, and "Codex is waiting" or "Codex finished". "Approved 3 plans" has "Undo" until an agent has read it, and "Moved “…” to Done" and "Sent “…” back to Codex" have it too, as has "Replied to Codex" after a reply that refuses a plan. "Reply" opens its own box in the row, as one card can have several tasks. "Tomorrow" puts off what the channel's card has: a plan or finished work that comes later brings the card back, with all that waits. The channel still shows it. The card goes while the channel is off, its project is archived or notes are encrypted. Where Needs you and the channel show on one screen, only the card here has the buttons.
   <a id="sheet"></a>**A sheet with open parts**, the AI's [answer to a plan](../ai/ai-bar.md#sheet): one row for a sheet, with its title and the questions that are open ("Which day? Who brings the table?"). On the page its card is the sheet itself. Beside the timeline the card has "Answer", which leads to the sheet in the day's note, opens it when it is folded and turns the [write box](../ai/ai-bar.md#sheet-box) to it, or to the card on the page when the sheet isn't on the screen. It goes when the last part is filled, here ("Answered “Plant fair”", with "Undo") or in the note; when the member's words in the conversation filled it; when all its days have passed; 7 days after the answer, as a question does; and with "Dismiss", which has "Undo". The sheet stays under its answer then. A later reply that opens a part again brings it back. While a question of the same answer waits, only the question is here.
3. **A workflow to run**, which a journal entry of the last 7 days asked for while no app was open. A workflow waits when it can no longer start by itself (after the day the entry was written on, or 15 minutes after it was written where that is later), when the entry's text was shared from another app, or when 20 other requests waited. Each workflow has one card, for the newest entry that asked for it, and there are at most 20. It shows the workflow's current name, "Asked today" or "Asked <day>", which opens the entry's note while this device has it, "Run" and a dismiss button. "Run" also starts a paused workflow, and the line then reads "Started “<name>”" with "Open workflow". Deleting the workflow removes the card.
4. **A question an extension offers**: "<Extension name> asks <question>", answered in [the box](#reply), a button "Not now" and a menu "<Extension name> questions" with "Stop asking". It shows also while a [question about the member](../ai/questions-about-you.md) waits. One of Personal shows once it has a place in [the limit](asks-by-itself.md) on what asks by itself.
5. **People to add**: one card of the People extension's proposals from an answer ([community extensions](../extensions/community-extensions.md)). Names typed in it stay while other cards are open.
6. **A task from the journal**: one the journal sweep found that was never made into a task. A task whose title matches an open task, up to case and outer spaces, is not listed, and "Add" on one made since the sweep drops the card instead. It shows the title, the quoted sentence, "Add" and a dismiss button. On the page, with two or more waiting, a menu "Tasks from your journal" on the card has "Add all 3" and "Dismiss all 3", which act on every one that waits, one after the other. One line then says "Added 3 tasks" or "Dismissed 3 tasks", and its Undo takes all of them back. When one can't be added, those before it stay added and the rest wait.
7. **An entry to file**, held while filing is set to Suggest: "<block title> in <place>", the entry, "Add" and a dismiss button. With two or more, a menu "Entries to file" has the same two actions, with "Filed 3 entries".
8. **A suggestion to answer**, kept from a note. It starts with what the button of the suggestion's card does and names the note: "Add task “Call the landlord” from Week", the same with "event", "person" or "note", or "Link “Trip budget” in Week" when the words would link to something that exists, an open task included, or "Tag “budget” in Week". The words are the suggestion's title or name, cut at 80 characters. The words as written show under it only when they say more than the whole title, such as "on friday". A suggestion whose only words are a day, a time or a blank is not listed, but the note still shows it. A number alone, such as "1984", is a name for a link or a note and a day for a task or an event. Different suggestions over the same words are separate cards, each dismissed on its own: tasks and events that differ in title, day or time, new people and notes that differ in name, and links and tags that differ in what they point to. The same suggestion kept twice is one card, and a dismiss removes every copy. Those that an older version stored follow the same rules. The card has "Open", which opens the note, and a dismiss button.

**3. Status.** One line for each agent, and for each plain workflow, that only needs knowing about, in small grey text with quiet links, 44 px high on a touch screen, and the web watches that fail.

- "Stopped at the AI limit" has "Limits", which opens Settings, AI. "Paused after 3 failed runs" has "Resume" and "Runs". Both have a quiet "Why?", which opens the last run's error on a line of its own. The link that a [failed run](../workflows.md#why-a-run-failed) has to a page in Settings stands after the error, such as "Reconnect".
- "2 held back" has "Show", which lists the sets the Reviewer held back as rows. Each opens like a card: its title, its changes, "Held back: <reason>" and "Restore", which makes it a card that waits. Held sets are left out of the count and the notification.

**A change-set card**, top to bottom: the title, the rows (a new task's has [what it came from](../tasks/task-views.md) under it), one row of actions, then the Reviewer's line ([proposed actions](../ai/proposed-actions.md)).

- **Title.** For one change, the change itself; one in another service ends with the service's name ("Create issue “Bug” in Linear"), and new instructions for a workflow read "Change the instructions of “Sprint planner”", with "Dismissed 5 times in 14 days" in the row above them. When every change is to one note, "Check N changes to <note title>", or "to a note" when this device doesn't have it. When every change is in one other service, "Check N changes in Linear". When every change adds something, what they add ("Add 2 tasks and 1 event"), also when the new tasks link to one note. Otherwise the changes by kind joined with a comma ("Add 2 tasks, edit 1 note"). For the changes of an outside client over its limit, [who wants to make how many](../ai/proposed-actions.md#many-changes).
- **Rows.** One for each change, with a tick on each when two or more wait. The first three show; so does each that archives, deletes, merges, publishes, unpublishes or removes something, that does something the app has no word for (an extension's "forget"), that has a warning, or that was refused, with its reason. "Show 23 more" shows the rest. On touch a row is at least 44 px high. One change alone has its title only, except an outside agent's suggestion, which shows [all that it would write](../ai/proposed-actions.md#suggestions-of-outside-agents). A change to another service, alone or in a set, shows all that is sent under it, by name and as plain text; one over 12 lines or 1,200 characters is cut, with "More". A sign that turns the text around it or can't be seen shows as its code, such as [U+202E]. The ticks are neutral (ink), not accent coloured. An update's row shows its new dates and title, which the server's summary only names: "Change task “Venue walkthrough”: due Mon 21 Dec, priority" instead of "…: due on, priority", with the date in the member's date format, the year when it isn't this one in the workspace's timezone, and "no due date" when cleared. An event's row shows its new times: "starts Tue 22 Dec 10:00". When only the date changes, the row is "Move “Venue walkthrough” to Mon 21 Dec": a task's due date, or an event that this device holds and that keeps its clock times and length. A repeating event names the day of its next occurrence and its repeat: "Move “Standup” to Tue 29 Dec, every week on Tue". One moved to a later day that its repeat doesn't fall on names the first day after that it does. An all-day one that is on today names today. A new all-day event names its days and no time, "Create event “Fair” on Sun 27 Dec", with the date format and year as above, also one proposed when summaries still gave a time. Other fields show only their names, in the app's words ("priority", "project" or "linked note") and never as a code or an id. A field the app has no word for, such as an extension's own, keeps its words. A change whose arguments the server no longer holds names its fields the same way, without values.
- **Changes with a row on the screen.** A change whose own row, slot or note shows on the same screen, such as a proposed event in the timeline beside the cards, is decided there. The card keeps the rows and buttons of the others, and has a link to it, such as "Show 1 event" ([one place](../ai/ai-bar.md#one-place)). When every change has a row, the card has its title and the link only, and `A` follows the link. The counts stay the same.
- **Actions.** The accept button (the verb that the ticked changes share and their number, "Add 2" or "Complete 26", else "Accept 2"; with no tick it is disabled. A one-change set has its own verb, such as "Add", which is "Move" where the title starts with it), "Dismiss" (no "all"), and "Why?" at the far end of the row.
- **A time that has passed.** When a proposed event, such as a booking request, ends while it waits, its card stays and says "Time has passed", on the set itself when some of its rows are folded (see [proposed actions](../ai/proposed-actions.md)). Once this is true of every change in the set, "Dismiss" is the main button and the accept button is quiet; both keep their places.
- **Reviewer's line.** Small and grey, after the actions. "Includes <agent>'s change." with "Restore" when the [Reviewer](../ai/reviewer.md) merged another agent's set into this one; "Reviewer: <reason>" when it only noted something. "Restore" separates the two sets.
- **People pages' talks** of one run are one card with a row each (summary, "Add", ✕).

**A reply card** holds one message to another person, drafted by the AI or a workflow for a connected service (today Slack and Gmail; [mail drafts](#mail-drafts) differ in the ways listed below). Each message has its own card and counts once. The first line names who drafted it. From top to bottom:

- **Title.** "Reply to Priya in #studio", "Reply to Priya in a direct message", "Reply in a thread in #studio" when the card can't tell who it answers, or "Message to #studio" for a new post. The names come from the service, so until it answers, and when its answer can't be read, the title is "Send a message in Slack". The name is the person the message is addressed to, or else the last author who isn't the member. Slack gives the member's own id with a sign-in; a connection made any other way has none, so its cards name only a person the message is addressed to.
- **Names.** In Slack a person has the name they show there (the display name), or their full name when they have set none, in the title, above each message, in the notices, in the line after sending and in the list. The card shows with the full names first and doesn't wait; the display names replace them once Slack has answered, one request for each of up to 20 people. The full names stay while "Look up people" is off for Slack, and when Slack doesn't answer within 10 seconds or in a form the server can't read. Whoever the reply's task names has that name on the card from the start. Two people with the same name in one conversation also have their full name, "alex (Alex Kim)", or Slack's id when that is the same too. A person with the member's own name is still the other person. A name has one line and at most 80 characters.
- **The message it answers**, the last one that isn't the member's, and any after it, each with its author ("You" for the member's own) and time, cut at four lines with "Show more", and "Show N earlier messages" above them. They are read from the service each time the card shows and are not saved. "Loading the conversation…" shows until then.
- **The draft**, under "You", in full.
- **Send**, **Edit**, **Dismiss**, and a quiet "Open in Slack" at the far end, which opens the conversation there. When the service names neither a person nor a channel, the card says "Slack didn’t say who this goes to." and "Open in Slack" is the main button in place of Send.

Send waits 5 seconds on this device. The card shows "Sending…" with "Undo", and nothing goes to the server until the wait ends. Undo brings the card back with its draft. Closing or reloading the tab, or losing the connection, during the wait cancels it, and the card stays. When the card goes out of sight during the wait, as when the member leaves the tab, a notice "Sending to Priya in #studio" with "Undo" takes its place until the wait ends. That notice has no close button, Escape and a swipe do nothing to it, and another notice shows above it instead of replacing it. Its Undo leaves "Not sent to Priya in #studio" with "Open", which opens the card. Ctrl/Cmd+Z during a wait cancels the newest waiting message before it undoes any other change. When focus was in the card, it stays there as the buttons change. A page that the system stopped during the wait, such as an app in the background, does not send either.

Then the server reads the conversation again and sends the text the card showed, once, whichever tab or device asked first.

| What happened | The card |
|---|---|
| Sent | "Sent to Priya in #studio" with "Edit or delete in Slack", which opens the message, until the next decision or the member leaves Today. |
| A newer message came | Not sent. The card shows the new messages and "Not sent. There’s a newer message.". "Edit" is the main button, with a quiet "Send anyway"; once the draft is edited, Send is the main button again. |
| The connection dropped during the wait | "Not sent. The connection dropped." and "Try again". |
| The service refused it or could not be reached before the send | "Not sent." with the reason, and "Try again". |
| The service did not answer the send | "Slack didn’t confirm this message, so it may have been sent. Check the conversation before you send it again.", with "Open in Slack", "Send again" and "Dismiss". Away from the tab, a notice says "Your message to Priya in #studio may not have been sent.". Nothing sends it again by itself. |
| The sign-in ended, or the service is off or disconnected | The reason, such as "Slack was disconnected.", and "Reconnect", which opens the service's page in Settings. After a send that this stopped, the reason starts with "Not sent.". |
| The conversation could not be read, also when an earlier reading still shows | The reason and "Try again", which reads it again and never sends. |
| It could not be read after an unconfirmed send | The unconfirmed text with the reason after it, and "Reload" (or "Reconnect") in place of "Send again". |
| Offline | "You’re offline." Send is off. |

Disconnecting the service in Settings dismisses the drafts that wait for it, and connecting it again does not bring them back. A card still open on a device says "Slack was disconnected." until the app loads again, also after the service is connected again.

Edit changes the text and nothing else, in place and also on a phone: "Save" keeps it on the server, for the member's other devices too, and "Restore draft" puts the AI's words back in the box, however often others were saved. Escape closes the box without saving. The recipient and the thread can't be edited. Text not saved yet is kept on this device for 30 days, sealed to this device's key where notes are encrypted (in memory only on a device with no lasting key, until the key can be read, or while this device's storage is full). A draft kept in memory is stored at the next chance, unless another window saved or cleared that draft since. When the AI's newer draft for the conversation takes this one's place, the words go on there.

<a id="reply-on-task"></a>**On its task.** A reply to a message that a task was made from belongs to that task, whichever was made first, unless the task is assigned to someone else. A message has one waiting draft: a newer one takes its place, but not once the member saved words of their own or it may have been sent.

- **Where it shows.** Today's Now card and the task's sheet show the reply, and Needs you and every count of it then leave it out. With the sheet open over the Now card, the sheet has it. Everywhere else, also in a narrow window while the tab "Needs you" shows, it is a card here. Rows of the task show only where it came from.
- **The card.** Under the title is the line that says who wrote where and when. Under it is the message, in quotation marks, cut at three lines with "Show all", and what was written after it. A message with no text, such as an image, reads "No text". Then comes the draft, with a pencil named "Edit", and "Send", the card's one filled button. A draft longer than four lines is cut, with "Show all" in it. One that is longer than the service takes says "Keep it under 5000 characters.", here and in Needs you, with "Edit" in place of "Send". On the Now card "Done" and a menu with "Start focus" and "Later today" are beside it. There is no "Dismiss", except after an unconfirmed send; the card in Needs you has it.
- **Sent.** Once Slack has confirmed the message, the server finishes the task as "Done" does, also when the tab was closed meanwhile, and a repeating task gets its next one. The notice "Sent to priyaprints in #studio" has "Undo", which opens the task again and says "Task reopened. The message stays sent.". The line after a send from Needs you has the same Undo. After any other outcome in the table above the task stays open. Saving a mail draft leaves it open too.
- **Finished another way.** Done, a list, an agent or Todoist closes the reply without sending it, also during the 5 seconds. Reopening the task brings it back with the member's words, or with the AI's, except when the member changed nothing in it and wrote in the conversation after the draft was made: then it goes once the conversation is read. Deleting the task closes the reply, and Undo brings both back. Dismissing the reply leaves the task.

<a id="mail-drafts"></a>**A mail draft** has the same card, and saving it puts a draft in the member's mailbox. Nothing in Aquamarine sends it.

- **Title.** "Reply to Priya Nair", or her address when the message has no name. The line under it has the address and the subject. Until Gmail answers, the title is "Save a draft in Gmail".
- **Save draft** in place of Send, with "Save anyway", "Save again", "Saving…" and "Not saved." for the matching texts above, and "Open in Gmail". It saves at once: there is no wait and no Undo, since the draft can be changed or deleted in Gmail.
- **Saved.** "Draft to Priya Nair saved" with "Open in Gmail", which opens the draft.
- **No answer.** "Gmail didn’t confirm this draft, so it may have been saved. Check for it there before you save it again.", with "Open in Gmail", "Save again" and "Dismiss". Away from the tab, a notice says "Your draft to Priya Nair may not have been saved.".
- **Refused.** The reason is one of four sentences of our own: "Gmail allows no more requests for now. Try again later.", "Gmail refused permission. Sign in to it again.", "Gmail refused this request." and "Gmail couldn’t be reached.". Google's own text is not shown or stored, since it can quote a message.
- **Who gets it.** The sender of the newest message that the member didn't write. The server reads the address, the subject and the message to answer from the thread at the moment of saving; the AI names only the thread. Others on the thread are not added. Google's tools don't show an address set for replies (Reply-To), so the draft goes to the sender.
- **Nobody to answer.** A thread with only the member's own messages, or whose sender has no plain address, reads "Gmail shows no message to answer in this thread.".

**One filled button.** The page has one filled (primary) button, the open card's accept. On a card whose time has passed it is "Dismiss" instead. On a question that an outside agent asked it is the choice that the agent suggests. A card that asks "Still true?" and any other question have none.

<a id="left-off"></a>**Left off.** The last row of the list, also under "Nothing needs you", is "5 left off": what AI runs read and chose not to propose. It starts closed on each visit, and a click opens the list, newest first. It doesn't show with nothing in the list, or while "Use AI" is off, also with an item already added: the server adds nothing then. Each row has the title in full, the reason under it and "Add", which is never the filled button.

| Reason | The row says |
|---|---|
| Not sure it is for the member | "Might not be for you" |
| For another person | "Mina was asked", or "Someone else was asked" when the run gave no name |
| Done | "Already done" |
| Repeats a record | "Same as “<the record's title>”". When this device can't read the record: "Already in your tasks", "Already in your calendar" or "Already in your notes". When the record was deleted: "Same as a deleted task", "Same as a deleted event" or "Same as a deleted note". When the run named no record: "Already exists". |

"Add" makes the task at once, and the row becomes "Added “<title>”" with "Undo", which gets the focus. While the request runs, the button is greyed and a press does nothing, also when the member left Today and came back. The added row keeps its height until the pane's width changes, so the next "Add" stays where it was. No notice repeats it. The row stays until the member leaves Today, but is not in the number, and with only added rows the heading is "Left off". When the last row goes while it has the focus, the heading takes the focus and stays until the focus leaves it, or, when a press elsewhere takes the focus, until after the click. An added row whose item is listed again, as another device undid it, has "Add" again. "Undo" deletes the task and brings the row back, with the focus on "Add", also when the connection drops before the list is read again. When an open task that is no subtask still has the title, as another device undid the item and added it again, the row goes and a notice says "You already have an open task with this title.", as "Add" does for such a title. `J`, `K` and the filled button skip these rows, and `A`, `D` and `E` do nothing while the focus is on one.

<a id="run"></a>**Tomorrow** hides the card until the next day starts in the workspace's timezone, which is the member's: there is no timezone of one's own, and brings [a channel's card](#channel-cards) back sooner when a plan or work comes to it. The card is then in no list and no count, either "Needs you" widget's or the one the assistant reads included. A card that can't wait that long has none: a booking request that ends before then, a question or a workflow to run whose 7 days end before then, a message being sent, the people an answer named, tasks from the journal and entries to file (kept for their day only), and suggestions to answer in an encrypted workspace (kept until the app closes). An extension's question has none, as "Not now" does the same, nor has "Same person?".

**10 minutes** is a clock for the page. Its button, over the list with two cards or more, turns into "8 min left" with a button to stop it, and after that "10 minutes are over". It changes nothing else, and ends when the page is left. In a narrow pane it shows over the open card too.

**The line after a decision** reads, for example, "Added 2 tasks", "Dismissed “…”", "Answered “…”" or "Back tomorrow: “…”"; several talks on one card are counted. An answer to the AI, a sent message, a started workflow, "Split", "Keep", "Give to agent" and "Mark sent" have a line without Undo, as they can't be taken back. "Drop" has its own notice with Undo. The next decision's line takes its place.

**A press within half a second** of the open card changing decides nothing, so that a double press decides one card. The same goes for a talk that leaves a card with others on it. "Undo" takes a single click at once, and a key after the half second. A key held down counts once. Each letter typed in that time, and each repeat of a held key, starts the half second again, so that words still being typed as an answer goes out decide nothing.

**Read out.** "2 of 6" and the last decision are each announced once. The minutes are not; that they are over is.

### Ending at once

Opening the page and leaving it decides nothing. Closing a card's "Why?" changes nothing.

### Becoming extended

- **"Why?".** Opens a line under the actions: the run's own reply; when it left none, "The workflow <name> proposed these." for a workflow's run, or what the member wrote, "You wrote: “<message>”", cut to three lines, for any other. With neither, as when the message was cleared because the workspace is encrypted, it says "The message for this change isn't kept." The run is fetched when the line is opened, and the line is empty while it loads. If that fails it says "Couldn't load this. Try again." and pressing "Why?" again fetches it again; otherwise pressing it again closes the line. An MCP client's change has no run, so it has no "Why?".
- **Ticks.** Unticking a change also unticks the changes that use what it makes; the button counts only the ticked ones ([proposed actions](../ai/proposed-actions.md)).
### While extended

<a id="keys"></a>**Keys.** On the page `J` and `K`, or the keys the member [chose](../settings/preferences.md) for "Next item" and "Previous item", open the next and the previous card, or in the narrow list move between its rows. `S` opens the next card too, `T` presses "Tomorrow", and Escape goes from the card to the list when narrow, then to the timeline. `A` presses the open card's accept button (the first suggested answer on a question), `D` "Dismiss", the ✕ or "Not now", and `E` opens the AI bar for a change set other than a booking request, and moves the focus to the box under a question. On a reply card `A` presses the main button ("Send", "Try again", "Reconnect" or "Open in Slack"), `E` "Edit" and `D` "Dismiss"; no key presses "Send anyway" or "Send again". In the box Escape moves the focus to the card. Any other key with Ctrl, Cmd or Alt is not taken, and neither is a key typed in a field. While the focus is on the row of a card that isn't open, `A`, `D`, `E` and `T` do nothing. The keys work from anywhere on Today's page while the page shows, but not from another pane or a dialog. Not confirmed on a phone.

The count and the cards follow the store: a proposal decided in the AI bar, a question answered there or a task added from the journal elsewhere changes them at once.

### Finishing

- **Accept on a change set.** Goes straight to the server as the AI bar's buttons do, with progress and failures on the card. Accepted changes become records. Undo takes back what was made, and the change does not wait again.
- **Dismiss.** Undo puts the item back. See "History and undo" for when the dismiss is sent.
- **A suggested answer.** Sends the answer as the next message of the conversation (for a question from a workflow or agent run, as a new run in its conversation) and the question leaves. It also leaves when a message in [another conversation](../ai/ai-bar.md#answered-elsewhere) answers it. An error shows as a status note and the question stays, also when the run that reads the answer fails.
- **"Not now" and "Stop asking".** "Not now" hides that question for today and counts the refusal for that extension; "Stop asking" marks the extension stopped, so it asks no more.
- **"Add" on a task or an entry.** Makes the task or files the entry; a failed write shows its error and the card stays. Undo deletes the task or takes the entry back out.
- **"Add" on a left-off row.** Needs the server, which makes one task however often it is asked. A request that fails shows a notice, and the row stays. When an open task has the title, the notice says "You already have an open task with this title." and the row goes, with the focus on a row beside it, or on "0 left off" when there is none. When the item is gone, it says "This is no longer in the list.".
- **"Undo" on a left-off row.** Refused with a notice once the task was edited, and the task stays.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Not today | The day's timeline shows, on a wide pane with the heading and count. | "Needs you" returns to today and opens there. |
| Count over 99 | The sidebar, the widget and the tab or heading read "99+". The tab's tooltip has the full number. | The number follows the cards. |
| One waiting | "1 needs you" in the widget. | No effect. |
| Narrow window | The same tab, in the Today screen. The phone's bottom bar shows the count beside "Today". | No effect. |
| Encrypted workspace | The same cards. A dismiss that the server would strip waits until its line goes (see History and undo). | No effect. |
| Scoped token | `GET /needs` is refused, so questions from workflows and agents are left out. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | From the card to the list when narrow, then to the timeline. | In the box, the focus goes to the card; beside the timeline, the box is the note's again. |
| Click outside | No effect. | No effect. |
| Navigate away | "Away" is another screen; the timeline is not. The tab choice is kept; nothing is decided. | A decision already sent completes. A dismiss still waiting is sent, and its line goes. |
| Switch workspace | The cards and the count are those of the new workspace; questions fetched earlier are dropped. | A decision in flight completes on the server, as in [proposed actions](../ai/proposed-actions.md#cancel-and-interrupt). A dismiss still waiting is sent first, and its line goes. |
| Window hidden or closed | Nothing is lost; the cards come from the store and the server. | A dismiss still waiting is sent (see History and undo for what is lost). |
| Server unreachable | Tomorrow is queued. The count stays, from what the device holds. Deciding a change set fails with an error. | Same. |
| Signed out | The tab closes with the shell. | Same. |
| Key unavailable | No interaction. | No interaction. |
| Changed elsewhere | A proposal decided on another device leaves the store with the next refresh; the card goes then, but not while it is typed in. | A decision on a card another device has decided fails with the server's message. Not confirmed. |
| Deleted elsewhere | The record a change names is gone: accepting fails and the change shows as failed. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Proposals and questions are the member's own AI's. `GET /needs` answers only a session with every scope; a scoped token gets 403 and the client leaves workflow and agent questions out of the count. No other member sees them.

**Encryption.** The cards show the summaries the server holds. Tasks the sweep found and entries to file come from this device's journal, which is read on the device. Suggestions to answer are kept on this device: in local storage where notes aren't encrypted, and in memory only where they are, so there they last until the window closes. Once this device knows that the notes are encrypted, the stored rows are deleted: when the app starts, for every workspace this device has recorded as encrypted, signed out too, and while it runs, when this window, another window or another device turned it on. A window that was open then still lists them, from memory. A row taken off the list leaves storage at once, also before this device knows, and until it knows no new row is stored. A note still open while the workspace is switched leaves its rows under its own workspace, not the one opened. The answers whose people can be added to People are kept the same way. Where notes are encrypted, so are left-off items: the device opens them, keeps them in memory only, and sends the title when the member adds one, because a task is not encrypted.

Tomorrow stores the kind of card and an id, never a title. For a suggestion to answer, which only this device has, it stores a short hash, and nothing where notes are encrypted. A member can put off up to 500 cards; the server refuses one more, and that card stays.

**Offline and sync.** The count and cards come from this device. Tomorrow and its Undo are queued like other writes, and the cards put off are kept on this device too, so none shows while the app starts. A Tomorrow that the server refuses brings the card back with the reason. One sent only after its day has come puts nothing off. Deciding a change set or answering a question needs the server and is not queued ([proposed actions](../ai/proposed-actions.md)). Adding a found task and filing an entry go through the usual writes. Adding a left-off item is not queued: the queue would keep the title of an encrypted one on this device in plain text.

**Other devices and members.** The proposals and questions are the member's across devices. Questions from `GET /needs` are fetched as the app starts and when Today shows. The live event `needs` has the app ask again when a question of the member's outside agents came, changed or ended. With the live stream open and AI on, a run that no thread on this device follows (a workflow run, an agent run or a booking request) asks for the waiting proposals and `GET /needs` again when it ends, as does a stream that may have missed notices, so the count and the cards change without a reload. A card put off, or taken back, on another device leaves or joins the list and the counts at once with the live stream open, else with the next `GET /needs`, which the app also asks for as it starts and as a day begins. The server forgets that a card was put off once it is decided, deleted or back. A left-off item added or undone on another device leaves or joins the list the same way. The app asks for `GET /needs` too after fetching everything again, when that passed over a change to a left-off item. An answer to `GET /needs` older than the one shown is dropped, and one asked for before something was added, undone, answered or dismissed here doesn't bring back what that changed. Without the stream, questions change when Today shows and proposals on the next workspace load.

**History and undo.** One line has the Undo of the last decision, until the next one or until Today is left. Undo of an added task, or of a filing that made a task, is refused while that task has a subtask, and the line stays ([quick capture](../shell/quick-capture.md)).

Every dismiss has the line "Dismissed “<title>”" with "Undo".

- **Change sets.** The dismiss is sent at once, and Undo asks the server to put the changes back to waiting (`POST /ai/actions/:id/reopen`, or the batch's "reopen"). The server refuses this after the dismiss stripped the change, so for those the dismiss waits instead: when the workspace has an encrypted extension collection, for a device run's change (`read_updated_at`), and for a change that writes a note this device encrypts.
- **AI questions, journal rows, entries to file, extension questions** ("Not now", the ✕) **and suggestions to answer** wait the same way. A dismissed AI question is marked on its run (`POST /ai/runs/:id/dismiss_question`), so it leaves the other devices too, and the AI gets no answer. Another device whose AI bar holds the conversation asks for the run again when its live notice arrives, and drops the question. An entry in today's note does the same with its question when this list no longer has it: an answer given on another device then shows under the entry on this one.
- **A waiting dismiss** is hidden at once, left out of the count on this device, and sent when the line goes: something else is decided, Today is left, or the window is hidden or closed (`pagehide`).
- **A waiting dismiss that fails**, such as one sent offline, puts the item back in the list and the count, with a notice. An AI question whose conversation was deleted, or a workflow whose entry was, goes with no notice.
- **Costs of waiting.** Until it is sent, other devices, the AI bar on other devices and their counts still show the item. The dismiss of an AI question or a workflow to run is sent even as the window closes. Another item's is lost if the window closes before the request completes, and the item shows again on the next load. The capture box on another device keeps showing a dismissed question until the app loads again there.
- **Self-tuning.** A dismiss that was sent may queue a self-tuning job for the agent. Undo puts the changes back, but the job stays queued.

**Containers.** Needs you belongs to one workspace; a switch rebuilds it.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension offers one question to Today. It, and the People extension's proposals, show here. An extension may stop offering after "Stop asking".

**AI and MCP.** Questions come from the AI bar, workflows, agents and MCP clients' proposals. The `GET /needs` page also lists proposals; the client counts those from its own store, and uses the route only for questions. An item of the route has `project`, with its `id` and `name`, by [the same rules](#project), and none where it belongs to no project. The route lists a question 7 days at most, only while its conversation has no later run, other than failed ones and replies to another run (`context.answers`), and the member has neither dismissed it nor [answered it in another conversation](../ai/ai-bar.md#answered-elsewhere); and proposals of tools that apply at once and of runs with no run id are left out. Changes to a connected service are listed by the app's rules: in the set of their run, also when its workflow is on Suggest, and a message to another person on its own, until its task is closed. The server can't tell which reply a task's card shows, so it lists that one too. A question that an outside agent asked in a channel has the kind `channel_question`, with the question as `GET /channels/questions` answers it. The plans and the finished work of a channel have the kinds `channel_plans` and `channel_check`, one item for each channel. An app or an Android widget from before any of these leaves it out; a newer widget has a row for each, also for a kind that it doesn't know. [The Android widget](../shell/android-share-and-widget.md#the-needs-you-widget) takes its count from this route, `GET /stuck_tasks` and `GET /follow_ups`. A set of one change comes with its `title` in the words the card uses, for that widget. This route, `GET /stuck_tasks` and `GET /follow_ups` leave out what the member put off, and this one lists it as `snoozed`.

**Notifications and webhooks.** No notification is made for a waiting card.

**Preferences.** The journal sweep reads "journal_sweep" ([quick capture](../shell/quick-capture.md)). Filing set to Suggest holds entries here.

**Where the count shows.**

- **The tab.** A quiet number after "Needs you" when something waits, "99+" past 99. On a wide pane the heading beside the timeline has it. The tab's tooltip and accessible name have it in words, such as "Needs you, 2 waiting" or "Needs you, 6 waiting from 3 agents".
- **The sidebar.** A quiet number after "Today". Read aloud as ", N need you".
- **The phone's bottom navigation bar.** The number after "Today" ("Today 4"), read out "Today, 4 need you".
- **The tray.** The note's tray carries no count, since the tab or heading above it does. It no longer lists extension questions, people proposals or found tasks.
- **The widget.** "Needs you" in the widget tray ([panes and widgets](../shell/panes-and-widgets.md)): a button "N need(s) you" and the first cards [in order](#order), as many as fit whole, each with its title, [its project](#project) and one plain reason, such as "Morning triage is waiting", "Priya is waiting for a reply", "Due Thu 7" or "From Morning triage". It says that somebody waits only when a run or a person does. Each opens its card; with none, "Nothing needs you". Its pane header has "Open Needs you".

## Edge cases

- The count is of decisions, not of changes. A change set counts once however many changes it holds, so a People pages run that names two people reads "Needs you 1", as the "Add 2 tasks" set above does. The people an answer named count once, as their one card. Found tasks and entries to file are each a card, so each counts once.
- A question stays 7 days, then it no longer counts.
- A set the AI bar and this page both show is the same set: deciding it in one removes it from the other.

## Open questions and verification

- **Not confirmed:** whether a card stays after its last change is accepted. The set is rebuilt from the proposals the store holds, so it should leave.
- **Not confirmed:** the keys on a phone.
- Kept tests: `clients/app/test/needs_you.test.tsx`:
  - the "changes of a client over its limit" suite
  - "loads the waiting changes with AI off"
  - the "Needs you beside the timeline" suite, whose "keeps what is typed with its question, through other cards, a narrow pane, an arrival, Undo and an answer from another device" covers the box, with `clients/app/test/today_preview.test.tsx` "the home page's Today has only the note beside the timeline, and loads no Needs you even when the app was left on it" and `clients/app/test/extensions.test.tsx` "shows Today's box under a question's card only, turned to it, and keeps the words with it"
  - "dismisses a question with Undo, and tells the server as the tab is left"
  - "brings a question back when its dismiss fails"
  - the "The open card" suite, with `clients/app/test/reply_card.test.tsx` "goes on to the next card once it is sent, with the draft in full and no Tomorrow meanwhile"
  - the "Needs you after a switch of workspace" suite
  - "drops a question whose chat was deleted"
  - replies from Today's box, unsent ones and answers given on another device: the "Today's write box" tests in `clients/app/test/ai_reopen.test.tsx`, `clients/app/test/capture.test.ts` "keeps an unsent reply sealed while notes are encrypted, makes no task of it, and reads it back", "doesn't call a reply unsent that another tab is still sending", "leaves a reply that another tab couldn't send to that tab" and "gives back a reply that another tab was sending as it closed", and contract cases `ai/a-reply-names-what-it-answers` and `ai/a-reply-sent-twice-makes-one-run`
  - "opens at the question that was clicked, also one that this device has yet to load"
  - a question in an open conversation: `clients/app/test/ai_reopen.test.tsx` "shows a question in the box's conversation with its answers and not in Needs you, until the conversation is closed" and `clients/app/test/ai_chat_widget.test.tsx` "has the buttons of its question and changes, but for a change with its own row, and Needs you has them once it closes"
  - "opens at a question it holds when mounted outside the page, without waiting for the server"
  - "moves between cards with J and K from the tab just clicked, and accepts the open one with A"
  - "shows the new values on a set's change lines, in the member's date format"
  - "shows a plain workflow paused after 3 failed runs as a status line, whose Resume turns it back on and Runs opens"
  - "loads a run only on Why?, which tells what the member wrote when there is no reply, and loads it again after a failure"
  - "names a booking page's request by who sent it, with the visitor's message as outside text, no Why? and no conversation to open"
  - "says when a request's time went by while it waited, and fills Dismiss without moving it"
  - "counts a proposed event's time as passed only once it is over and was still to come when proposed"
  - "reads a proposed event's times as the server does"
  - "shows a quiet line for each watched page that can't be read, whose Stop watching stops it"
  - "puts an agent's fourth set last, opens what the Reviewer held as a card, and leaves a Suggest workflow's out"
  - "leaves a Dismissed line with Undo for a dismissed set, which puts its changes back"
  - "holds the dismiss of a device run's change until its line goes, so Undo needs no server"
  - "shows each task Stuck detector flagged, where Split asks the model, Keep clears one, and Split goes with AI off"
  - "shows Waiting-on's drafted follow-up, where Copy copies the words and Mark sent clears it"
  - "shows each talk People pages found as its own row of one card, where Add logs it and ✕ dismisses it with Undo"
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

  `clients/app/test/live.test.ts` "drops a question from the AI bar once another device dismissed it". Contract cases (`crates/aquamarine-contract/tests/cases/activity.rs`): "needs/proposals-and-questions", "needs/tomorrow" and "needs/tomorrow-of-task-agents"; (`channels.rs` beside it): "channels/a-question-is-in-one-members-needs"; (`working.rs` beside it): "working/finished-with-a-dismissed-question"; (`crates/aquamarine-contract/tests/cases/ai.rs`): "ai/reopen-dismissed-change". The reply card: `clients/app/test/reply_card.test.tsx`, and the contract cases that start with "slack/reply" in `crates/aquamarine-contract/tests/cases/slack.rs` and with "mail/" in `mail.rs` beside it.
- **Not confirmed:** the reply card against the real Slack, including the form of its thread text, which the names, the messages and the link are read from. The same card against the real Gmail, including whether the saved draft's link opens the draft.

Verified against Aquamarine commit: Not yet verified against a running build.
