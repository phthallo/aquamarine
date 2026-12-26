# Standing agents

## Summary

Five standing agents in `community/agents/standing/` do routine work for the member: sort the inbox, sum up the time away, prepare meetings and suggest decisions and tasks after them, summarise clipped pages, and find time for tasks due soon. Each is an agent user with one or two workflows. The member adds one from the "Ready-made" tab of [Workflows and agents](../workflows.md#the-ready-made-tab), and its workflows start on Ask: every change they make waits in Needs you until the member moves them to Auto.

| Agent | Kind | Starts | Changes |
|---|---|---|---|
| Inbox sorter | tasks | Daily at 07:00, and when the member goes away | Moves inbox tasks to a project and sets a due day it reads from the task |
| Daily brief | notes | When the member comes back | None: its reply shows in Activity while "While you were away" is on |
| Meeting prep | people | 15 minutes before an event starts; 5 minutes after it ends | A "Prep" section in the event's note; lines for the note's "Decisions" section, and tasks ([below](#after-a-meeting)) |
| Clip summariser | research | A note is made | A "Summary" section at the top of a note in Saved |
| Deadline watcher | tasks | Daily at 08:00 | A scheduled time for each task due in the next 3 days that has none |

All five need AI. With AI off they don't run, and the Daily brief line doesn't show.

## Adding one

The tab and what "Add" does there are in [workflows](../workflows.md#the-ready-made-tab). "Add" makes the agent user with the pack's slug and adds each of its workflows at the level the pack names. If any step fails, the agent and the workflows already added are removed and the server's sentence shows. The five standing agents start on Ask; the Reviewer and some research agents name another level in their files ([research agents](research.md), [Reviewer](../ai/reviewer.md)).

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

- `crates/aquamarine-contract/tests/cases/meetings.rs`: `meetings/suggests-and-keeps-newer-text`, `meetings/suggests-nothing-twice`, `meetings/dismissed-stays-dismissed`, `meetings/remembers-when-added-again`, `meetings/removed-while-accepting`, `meetings/keeps-line-endings`, `meetings/no-note-no-model`, `meetings/moved-cancelled-and-repeating`, `meetings/two-members-at-one-meeting` and `meetings/two-notes-and-action-lines`.
- `crates/aquamarine-core/src/meetings.rs`: `a_note_with_only_a_template_or_prep_has_nothing_written`, `finds_where_the_words_of_a_note_are`, `a_decision_is_listed_only_in_the_same_words`, `knows_a_meeting_note`, `two_quotes_of_one_note_are_the_same_where_they_overlap` and `finds_an_earlier_quote_in_an_edited_note`.
- `crates/aquamarine-core/src/note_write/log.rs`: `a_note_keeps_how_its_lines_end` and `an_inserted_line_shows_as_written`.
- `crates/aquamarine-server/src/routes/ai/existing_records.rs`: `titles_are_similar_when_one_has_the_words_of_the_other`.
- `clients/app/test/change_detail.test.ts`: "is the words of a note that a task is suggested from" and "is a line suggested for a note, and the words it comes from".
- `crates/aquamarine-server/src/routes/agents.rs`: `the_index_matches_each_standing_agent_pack`.
- `crates/aquamarine-contract/tests/cases/presence.rs`: `presence/away-lists-held-notifications` (the brief line with AI on and off).
- `clients/app/test/workflows_and_agents.test.tsx`: "adds a ready-made workflow with its agent, at Ask, and marks it added".
- `clients/app/test/activity.test.tsx`: "shows the Daily brief line above the changes made while you were away".
- `crates/aquamarine-contract/tests/cases/agents.rs`: `agents/auto-offer` (the trigger, the 24 hours of Undo, the 60 quiet days, Undo of the offer, the one notice of the first run on Auto, and workflows that publish, fetch or send out). `ai/workflows-run-now` keeps a saving run's `events_delete` waiting.
- `crates/aquamarine-server/src/routes/ai/auto_offer.rs`: `a_set_counts_once_its_undo_has_run_out`.
- `clients/app/test/needs_you.test.tsx`: "shows the offer of Auto in its agent's group with Turn on Auto, and a dismissed one points to its workflow".
- `clients/app/test/notifications.test.tsx`: "carries Back to Ask, which sets that workflow to Ask, and Undo puts Auto back".
