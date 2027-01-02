# Standing agents

## Summary

Six standing agents in `community/agents/standing/` do routine work for the member: sort the inbox, sum up the time away, prepare meetings and suggest decisions and tasks after them, summarise clipped pages, find time for tasks due soon, and suggest the next step for goals. Each is an agent user with one or two workflows. The member adds one from the "Ready-made" tab of [Workflows and agents](../workflows.md#the-ready-made-tab), and its workflows start on Ask: every change they make waits in Needs you until the member moves them to Auto.

| Agent | Kind | Starts | Changes |
|---|---|---|---|
| Inbox sorter | tasks | Daily at 07:00, and when the member goes away | Moves inbox tasks to a project and sets a due day it reads from the task |
| Daily brief | notes | When the member comes back | None: its reply shows in Activity while "While you were away" is on |
| Meeting prep | people | 15 minutes before an event starts; 5 minutes after it ends | A "Prep" section in the event's note; lines for the note's "Decisions" section, and tasks ([below](#after-a-meeting)) |
| Clip summariser | research | A note is made | A "Summary" section at the top of a note in Saved |
| Deadline watcher | tasks | Daily at 08:00 | A scheduled time for each task due in the next 3 days that has none |
| Goal keeper | tasks | Daily at 07:00 | A task, or a due date for one, for each goal it is switched on for ([below](#goal-keeper)) |

All six need AI. With AI off they don't run, and the Daily brief line doesn't show.

## Adding one

The tab and what "Add" does there are in [workflows](../workflows.md#the-ready-made-tab). "Add" makes the agent user with the pack's slug and adds each of its workflows at the level the pack names. When someone in the workspace has the pack's name or its first word, the server gives the agent a free one: "Lee's goal keeper", or "Reviewer-Lee" when Lee has an agent whose name starts with "Lee's" already. If any step fails, the agent and the workflows already added are removed and the server's sentence shows. The six standing agents start on Ask; the Reviewer and some research agents name another level in their files ([research agents](research.md), [Reviewer](../ai/reviewer.md)).

`GET /agents` answers `slug`, `kind` and `description` for it from `community/agents/index.json`; an agent added by hand has them null.

## Daily brief

The workflow starts when the member comes back. Its reply is one line of at most 120 characters naming the thing that matters most now. `GET /presence/away` answers the first line of the newest finished run's reply since the member went away as `brief`, cut to 200 characters, while the member has AI on. [Activity](../shell/activity.md) shows it above the list while "While you were away" is on. The run's reply is also in the [Working now](../today/working-now.md) widget's "Recently finished".

## After a meeting

Five minutes after an event ends, the Meeting prep workflow "Decisions and tasks after meetings" reads the notes that the event links and suggests, in Needs you, decisions that the note's "Decisions" section doesn't have, and tasks for blockers and follow-ups. For a note "Planning" with the sentences "We take Hall B for the fair. The permit is stuck at the city office." two changes wait:

- "Add entries to “Planning”: “Decisions”", under it the new line "Hall B is the venue" and "from “We take Hall B for the fair.”";
- the task "Call the city office", under it "linked to Planning, from “The permit is stuck at the city office.”".

What counts as a decision or a follow-up is in the workflow's instructions, which the member can edit. The server holds a run that starts after an event, with "Run now" or with "Try on this record" to these rules, whatever the instructions or the note say (`ai/meeting_notes.rs`). They don't hold for a run that begins another way, such as at a daily time the member adds to the workflow: it has every note tool and needs no quote.

- **When it runs.** Only for an event that links a note with something written in it. Headings, the empty lines of a template and what Meeting prep wrote in the "Prep" section don't count. Any other line in "Prep" is the person's and counts, also one typed right below the prepared lines or a prepared line that they changed. The server knows the prepared lines from the accepted changes of the workspace's workflows. Without such a note no run starts and no model is asked. A template, an archived note, a canvas and an encrypted note don't count either. "Run now" takes the events that ended in the last 24 hours, and "Try on this record" the chosen event; without a note they answer "No meeting that ended in the last day has a note with text."
- **It only adds.** The run can read, add one line at a time to "Decisions" and make tasks. It has no other change, no web and no other service. An accepted line goes after the last line of the section, or before the first one of a later day when it starts with a day, such as "10 May" or "10. May". It shows as written: a start that Markdown would read as a mark, such as "10. Mai", "1)", "+", "#", ">", "[ ]" or "```", gets a backslash in the note's text ("- 10\. Mai"), as in the editor, and so does formatting inside the line, such as bold, code, a wikilink or HTML: `**Hall B**` is saved as `\*\*Hall B\*\*` and shows its stars, as on the card. A note without the section gets one at its end. The note is read when the member accepts, so what was written since the suggestion stays, and a line that the section has by then is refused with "The note already has this decision.". Only the same words count, whatever their case, spacing, list marks and end punctuation: with another number, name or date, or with a "not", it is a new line, also beside one for the same day. A task links the note, and its sentence in the note stays as it is, without a link.
- **Each quotes the note.** A change without a sentence that the note has word for word, once, is refused, and so is one from a prepared line in "Prep".
- **Nothing twice.** A sentence that led to a suggestion that waits, was accepted, was dismissed or was undone leads to no second one in a later run, also when the change is worded another way or the quote takes more or less of the sentence. Two quotes count as the same when they share a word at the same place in the note, so another part of the sentence ("We take Hall B" and "Sam books the bus") can still lead to a suggestion. So can the same words in another place, such as a second "Approved.": the sentences before and after tell which one was quoted, and when they don't, nothing is suggested. When the note was edited since, the sentence is the one with the same words, or else the one that shares the most words with it, over half of the longer. In such an edited sentence a quote counts as the same while one runs on in the other: "We take Hall B" stays away after "in May" became "in June", and "We take Hall C for the fair" is new. A task isn't suggested when the note has one with that title, open or done, or when the sentence's line links a task already. When two members were at one meeting, each gets suggestions of their own. Whoever accepts second is refused with "The note already has this decision." when the section has the same words, and with "The note already has this task." when the note has a task with that title, or one accepted from the same sentence whose title holds every word of the other's ("Call the city office" and "Call the city office about the permit"), small words such as "the" aside. Two tasks of one sentence can both be accepted. A decision or task that the other member's suggestion words quite differently can't be told from a new one, so it is added.
- **Action lines.** In a note that "[Tasks from meeting notes](../extensions/meetings.md)" reads, its checklist lines are left to that workflow while anyone in the workspace has it on.
- **Nothing to suggest.** No card and no notification, and nothing in the [left-off list](../ai/proposed-actions.md#left-off-items). The run is in the workflow's runs.

A moved event counts at its new end, a deleted one or a skipped day of a repeating event doesn't, and a repeating event starts a run each time. When an event links two notes, each suggestion goes to the note its sentence is in.

An agent keeps the instructions it was added with. One whose workflow is still named "Recap after meetings" asks for a "Recap" section, which it can't write any more: remove it and add it again.

Meeting prep still knows after that, note by note, which sentences led to a suggestion that was accepted, dismissed or undone, and which lines it wrote in "Prep", also one whose box was ticked or whose list mark was changed since. A suggestion that still waited goes with the agent and can come again. A note forgets this when it is deleted for good or when notes become end-to-end encrypted, and a member's decisions go when they leave the workspace.

## Goal keeper

The Goal keeper looks once a day at the goals of the [Goals extension](../extensions/goals.md#the-switch) that the member switched it on for, and suggests what moves each one on. The switch adds the agent when it isn't there. It can also be added from the "Ready-made" tab, and then does nothing until a goal's switch is on. Its workflow is "Goal keeper", on Ask. What a good step is, is in the workflow's instructions, which the member can edit. The server holds every run to the rules here, whatever the instructions or the text of a goal say (`routes/goal_keeper.rs`), except a run for a task assigned to the agent.

- **Which goals.** Those whose switch is on, that are active, have a project or a tag, and that the server can read. No other goal is read: the run gets the goals, their open tasks, the last five done ones, the titles suggested before and the member's answers in its prompt, and has no tool that reads anything. At most 10 goals a run; the rest come first the next day. Goals are in no other run's context.
- **No model when nothing changed.** Before a run starts, each goal is compared with what the last good check saw: its fields, its tasks, the answers, whether a task has now waited two weeks and whether the goal has now been quiet for a week. With no difference in any goal, no run is made and no model is asked, and "Checked" moves on. On Auto, a task that a run added or gave a due date is no difference until someone changes it or it has waited two weeks. "Run now" then answers "No goal with Goal keeper on has changed since the last check." A goal with two suggestions waiting isn't looked at either. After a failed check the goals are read again.
- **What it suggests.** A next task, in the goal's project or with its tag; a smaller first step of a task that has waited two weeks, untouched and not paused, snoozed, blocked, planned for later or another member's; or a due date for a task that has none. Never a time in the calendar. At most two wait for a goal, and a run makes at most five.
- **Nothing twice.** One that waits, was dismissed or was undone doesn't come back: not under a title that has the same words, not as another first step of that task, and not as another due date for it. That holds for the goal, also when it gets another project or tag, for every goal with the same project or tag, and after the agent was removed and added again.
- **The question.** After 7 days without a done task, focus time or an answer, in the workspace's time zone, a goal with no step to suggest can get one question in Needs you: "Nothing has moved on “Learn the cello” for a week. What comes next?", with up to three answers, "Reply" and "Dismiss". While one waits, for any goal, no other is asked. The question and the suggestions of a run each take a place in [the limit](../today/asks-by-itself.md) on what asks by itself, unless the member pressed "Run now" or the workflow is on Auto. Without a place no run is made, and the goals are looked at the next day. The answer is kept with the goal for that member and given to later runs. It starts none. A dismissed question, or one left for 7 days, isn't asked again until something moves.
- **When the goal gets another project or tag.** A new task that waits goes there too, also in Needs you, unless the member put it elsewhere. The step then stays away from goals with either one.
- **Undo of a dismiss** follows the same rules: the goal is active, can be read and has its switch on, and at most two wait. Otherwise it answers why not.
- **Withdrawn.** What waits for a goal goes when the goal is done, dropped or deleted, loses its project and tag, its task was finished or given a day by the next check, or the Goals extension is removed.
- **One workflow.** The agent has one daily workflow. The server refuses a second, also when two windows add it at once.
- **Notes.** The run gets the agent's own memory note, when it has text, and the member's "Memory" note, as other runs do. It has no tool to write to either.
- **A failed check.** A run that failed because the server stopped or the model could not be reached runs again once, 5 minutes later ([workflows](../workflows.md)). The goal reads "Couldn't check" until then.
- **Encrypted goals.** The server can't read an end-to-end encrypted goal, so there is no run for it, on the server or on a device, and its page says so. When goals become encrypted, the server clears what it kept of them: suggestions that weren't added, reasons, questions, answers and the runs' text. Encrypted notes and events change nothing, as a run reads neither.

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

**The offer.** One change in Needs you, under the name of the agent or the workflow: "You accepted all of Tidy the day's changes 6 times in 2 weeks. Let it save without asking?", naming the workflow, with "Turn on Auto" (the card's accept) and "Dismiss". It has no "Why?" link: the title says why. It always waits for the member, and a workflow has one offer at a time.

- **Turn on Auto** sets the workflow's level, as "Changes" does. It is refused, with "Tidy the day's level was changed since.", when the workflow is no longer on Ask. Only the member's own signed-in app may accept it. Undo puts the level back.
- **Dismiss** leaves the line "You can turn on Auto in Workflows" with a link that opens the workflow, and "Undo". A dismissed offer, or an accepted one that was undone, isn't made again for 60 days. Sets before the last offer never count again.
- An Undo of one of the workflow's changes while the offer waits takes the offer away.

**After switching.** The workflow's form reads "Auto since 21 Dec". The first run after the workflow went to Auto that saves changes sends a notification, "Tidy the day saved 3 changes without asking", "Each has Undo in Activity.", with "Back to Ask". After an undo it says so instead, for example "1 of 3 undone.". "Back to Ask" sets the workflow to Ask, with a notice "Tidy the day set to Ask" and Undo, and marks the notification read; a read notification has no button. Later runs send nothing, as Auto changes never notify.

## Offering to always allow a tool

One tool of one connected service can get the same kind of offer, with the same rules (`ai/tool_offer.rs`): 5 accepted changes of that tool from different runs in 14 days, each a day old, none dismissed or undone, one offer at a time and none for 60 days after "Keep asking". Here runs of a workflow on Auto and of the assistant count too, since such a change always waited for the member.

**Which tools.** Those that the list of services marks (`offered` in `ai/catalog.rs`): nobody else sees what a call makes, and it deletes nothing, whatever its arguments. Today that is saving a Gmail draft. A tool that sends, comments, invites, publishes or deletes, a tool of a server added by its address, and one that the list doesn't mark are never offered.

**The offer.** A card in Needs you under the agent or workflow of the last accepted change: "Always allow saving Gmail drafts?", "You accepted the last 5.", "Always allow" and "Keep asking". It is in the notifications too, as the offer of Auto is.

- **Always allow** adds the tool to the member's own connection and nothing wider. Only the member's signed-in app may accept it, never a token. Undo, the switch "Save drafts" on the service's page, or a new sign-in to the service, which can be another account, makes the tool ask again. That row is a switch only while the tool is allowed, and reads "Always asks" otherwise.
- **After that** a draft is saved without asking, in chats and in workflows on every level. The run reads the thread again first, as the card does. A draft that can't be saved waits in Needs you, and so does a second one of the same run in the same thread.
- **It still asks** once the run has read outside text, also when "Send or publish after reading outside text" is "Allow", unless all of that text came from the same service. "Block" blocks it, and so does what blocks sending after encrypted notes.
- A dismissed draft, and disconnecting the service, take a waiting offer away.

## Kept tests

- `crates/aquamarine-contract/tests/cases/meetings.rs`: `meetings/suggests-and-keeps-newer-text`, `meetings/suggests-nothing-twice`, `meetings/dismissed-stays-dismissed`, `meetings/remembers-when-added-again`, `meetings/removed-while-accepting`, `meetings/no-note-no-model`, `meetings/moved-cancelled-and-repeating`, `meetings/two-members-at-one-meeting` and `meetings/two-notes-and-action-lines`.
- `crates/aquamarine-contract/tests/cases/goal_keeper.rs`: `goal-keeper/off-by-default-and-within-limits`, `goal-keeper/no-model-when-nothing-changed`, `goal-keeper/nothing-twice`, `goal-keeper/one-question`, `goal-keeper/withdrawn-hidden-and-refused`, `goal-keeper/paused-removed-and-failed`, `goal-keeper/encrypted-goals-keep-no-text`, `goal-keeper/accepted-after-the-project-changed`, `goal-keeper/own-tasks-are-no-change`, `goal-keeper/two-members`, `goal-keeper/one-workflow`, `goal-keeper/finished-as-it-is-switched-off`, `goal-keeper/answered-as-goals-are-encrypted`, `goal-keeper/undo-of-a-dismiss` and `goal-keeper/memory-note`.
- `clients/app/test/extensions/goals.test.ts` under "a goal's next step and keeper", and `clients/app/test/needs_you.test.tsx` "keeps a typed reply to a goal's question with the goal, and starts no run".
- `crates/aquamarine-core/src/meetings.rs`: `a_note_with_only_a_template_or_prep_has_nothing_written`, `finds_where_the_words_of_a_note_are`, `a_decision_is_listed_only_in_the_same_words`, `knows_a_meeting_note`, `two_quotes_of_one_note_are_the_same_where_they_overlap` and `finds_an_earlier_quote_in_an_edited_note`.
- `crates/aquamarine-core/src/note_write/log.rs`: `a_note_keeps_how_its_lines_end` and `an_inserted_line_shows_as_written`.
- `crates/aquamarine-server/src/routes/ai/existing_records.rs`: `titles_are_similar_when_one_has_the_words_of_the_other`.
- `clients/app/test/change_detail.test.ts`: "is the words of a note that a task is suggested from" and "is a line suggested for a note, and the words it comes from".
- `crates/aquamarine-server/src/routes/agents.rs`: `the_index_matches_each_standing_agent_pack`.
- `crates/aquamarine-contract/tests/cases/presence.rs`: `presence/away-lists-held-notifications` (the brief line with AI on and off).
- `clients/app/test/workflows_and_agents.test.tsx`: "adds a ready-made workflow with its agent, at Ask, and marks it added".
- `crates/aquamarine-contract/tests/cases/agents.rs`: `agents/auto-offer` (the trigger, the 24 hours of Undo, the 60 quiet days, Undo of the offer, the one notice of the first run on Auto, and workflows that publish, fetch or send out). `ai/workflows-run-now` keeps a saving run's `events_delete` waiting.
- `crates/aquamarine-contract/tests/cases/mail.rs`: `mail/always-allow-is-offered`, and `crates/aquamarine-core/src/labels.rs`: `a_tool_allowed_by_an_offer_asks_after_text_from_anywhere_else`.
- `clients/app/test/needs_you.test.tsx`: "shows the offer of Auto with Turn on Auto, and a dismissed one points to its workflow".
- `clients/app/test/notifications.test.tsx`: "carries Back to Ask, which sets that workflow to Ask, and Undo puts Auto back".
