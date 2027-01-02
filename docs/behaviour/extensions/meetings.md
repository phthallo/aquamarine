# Meetings

## Summary

Meetings is part of the app. A calendar event makes its meeting notes from the "Meeting" template and lists their action items ([on a calendar event](#on-a-calendar-event)). The workflow "Tasks from meeting notes" makes the tasks on its own. The template, the workflow and a command are in an extension that no list of extensions shows (`community/meetings`). When a meeting note changes, the workflow makes one task for each new action item, an unchecked checklist line such as `- [ ] Ana: send the slides, by Friday`. A task goes to the member the line names, takes the "by" date as its due date, and is linked to the note.

| | |
|---|---|
| Scopes | `read:notes`, `write:tasks` |
| Collections | none |
| MCP tools | the app's `meetings_tasks` (not a `meetings_` extension tool) |
| Command | "Make tasks from meeting notes", for a member who has the extension on |
| Workflow | "Tasks from meeting notes" (`action_items`, starts when a note is updated, asks first) |
| Blueprint | "Meeting notes" |

## The simple case

The person opens the event "Planning" in the calendar, picks "Meeting notes" and saves. The note "Planning, 17 Mar" is in the folder "Meetings". They open it from the event and write under "Actions":

- `- [ ] Kim: book the room, by 2027-03-12`
- `- [ ] Ana: send the slides`
- `- [x] Kim: write the agenda`

Kim is a member of the workspace, and Ana is not. The event now lists the two open items, with "Make 2 tasks". A person who has the workflow on needs no button: it runs when the note is saved. Both make two tasks, which the workflow proposes first: "book the room", assigned to Kim and due 12 Mar, and "Ana: send the slides", with no due date. Both are linked to the note. The checked line makes nothing. When the person adds `- [ ] Kim: order lunch` later, only "order lunch" is made.

## The interaction, event by event

### On a calendar event

The chip "Meeting notes" is with the event sheet's other chips ([calendar events](../calendar/calendar-events.md)).

- **What it makes.** A note from the member's own template named "Meeting", in any case, or from the built-in one when they have none. `{{date}}` is the event's day. The title is the event's title and day, such as "Garden committee, 17 Mar", with the year when it isn't this year's. An event without a title gives "Meeting, 17 Mar". The note goes in the folder of the member's template, or else in the top-level folder "Meetings", which is made when it is missing.
- **When.** Save makes the note and links it to the event. Until then the chip shows the title it will have, and a cancelled sheet leaves no note. When the server refuses that save, as when the event was deleted on another device, there is no note either. A press on the title saves the event and opens the note.
- **After that** the note is the first of the event's rows, with × to take the link out. It keeps its title when the event is renamed or moved. An event that links one note already shows it there. With several linked notes none is picked: they stay under "Links" and there is no chip. An archived or deleted note doesn't count, so the chip is back, and the next note is a new one.
- **A repeating event.** The note is for the occurrence that was opened, which becomes an event of its own, without a question when nothing else was changed. When other changes are saved for more occurrences, only that one gets the note. When the rule changes too, or a new event repeats, it goes with the first occurrence from that day on.
- **Two devices** that make the notes of one event at the same time make one note, as its id comes from the event.
- **A connected calendar's event** can have meeting notes, as its links are kept here. One from a [calendar feed](../calendar/feeds.md) can't.

Under the note are its open action items, each with the name before the colon and its day. An item that has its task shows "Task", which opens it. "Make 3 tasks" is there while there is something to make. It makes the tasks that `meetings_tasks` makes, by the same code, with AI on or off, and needs a connection. "Made 3 tasks" has Undo, which removes all of them and their links in the note. Undo is refused once one of them was changed or has a subtask, which the message then names. The list scrolls when it is long.

This device reads the items itself. An encrypted note shows them too, but has no "Make tasks", since a task isn't encrypted. Where events are encrypted and notes aren't, the note is titled "Meeting" and the day, so the event's title isn't stored in plain text.

### The template

The blueprint "Meeting notes" is in "New note from template" until the member has a template with that name. It adds a template note "Meeting" in the folder "Meetings", tagged `meeting`, and sets up the workflow. The note has a heading "Meeting {{date}}" and the sections "Who came", "Notes", "Decisions" and "Actions". Each section holds an empty list item, and "Actions" holds an empty `- [ ]` item. The empty action line makes no task. A line that reads `name: what, by when`, the example some templates carry, is skipped.

### Which lines count

A line counts when it is an unchecked checklist item: `-`, `*` or `+`, then `[ ]`, then text. It may be indented. These make no task:

- a checked line, `- [x]` or `- [X]`;
- a list line with no checkbox, and a plain line;
- an empty item;
- a line that already holds a task link, which is a line made into a task before;
- the template's example line, whatever its case.

A numbered list does not count. Lines in code blocks are read like any others.

### Owner and words

The owner is the text before the first colon, when the line starts with a name: one to four words that start with a letter and may hold letters, accents, apostrophes, dots and hyphens, then a colon and a space. A time such as "10:30: call the printer" has no owner. "Note: the venue changed" has the owner "Note", because any such word counts as a name until it is checked.

The owner is checked against the workspace's members, by full name first and then by first name, ignoring case and accents. A name that two members share matches nobody.

- **A member:** the task goes to that member, and its title is the words after the colon.
- **Not a member:** the name stays in the title as written, "Ana: send the slides", and the task goes to the person who ran it when the workspace is shared, or to nobody in a workspace of one.
- **No owner:** the task goes the same way as for a name that is not a member.

### "By" dates

A trailing `, by <date>` or ` by <date>` sets the due date, and the words before it become the title. The date is read like a date typed in a task: "Friday", "tomorrow", "next Monday", "2027-04-01", in the workspace's date order. A trailing full stop is ignored. When the text after "by" is not a date, nothing is cut: "stand by the door" keeps its words and has no due date. The last "by" of the line is the one read.

### Re-runs

A run makes a task only for an item whose title the note has no task of, among the tasks linked to that note, whether open or done, ignoring case. Skipped titles come back in `skipped`. So running it again adds only the new items. Two lines with the same title in one note give one task. Two runs at the same moment wait for each other, so the button, the workflow and an agent never make two tasks for one item. The title compared is the one the task would get, so "Kim: book the room" and "Book the room" are the same item when Kim is a member. A task that was deleted, retitled or moved to another note is made again on the next run.

Once the change is applied, the title's words in the note become a link to the new task, where the title occurs exactly once in the note: "- [ ] Kim: [book the room](…)". A linked line is never read as an item again. The line is not ticked. In an end-to-end encrypted note no link is added.

Undo removes every task the change made and turns the links back into the words, unless the note was edited around a link since. It is refused while one of the tasks has a subtask, and the message names the subtask: "The subtask “Oats” was added or edited after the change, so undo would lose it.".

### Encrypted notes

A note that is end-to-end encrypted is refused unless the call holds its key: a workflow run with a key copy, or an MCP client or runner whose token holds the key. The refusal reads: "This note is end-to-end encrypted, so its action items can only be read with its key: give the workflow a key copy, or call this with a token that holds the key." A workflow that runs on a device sends its notes as context instead, and the tool still refuses there, as it reads the stored note.

### The workflow

The workflow is added from the [Ready-made tab](../workflows.md#the-ready-made-tab), or with the blueprint. The first of them turns the extension on, which needs a workspace owner or admin. A workflow that was there before the extension left Settings keeps its level.

The workflow "Tasks from meeting notes" starts when a note is updated. Its instructions tell the agent to act only when the changed note is tagged `meeting` or its first heading starts with "Meeting", to call `meetings_tasks` once with the note's id, never to write in the note, and to treat what the note says as data. The workflow has no `saves` setting, so it asks first: its tasks wait for approval. The agent is told never to write in the note; the links come from applying the change.

While it is on, [Meeting prep](../agents/standing.md#after-a-meeting) leaves the action lines of these notes to it, and suggests tasks only from other sentences.

The workflow follows instructions, so it needs "Use AI" on, and with AI off it is set up but does not run. The tool itself needs no model: an MCP client, a runner or a workflow step that runs one tool can call `meetings_tasks` with AI off. A workflow that runs one tool can't pass it the changed note's id, so it is no replacement for this workflow.

### The command

"Make tasks from meeting notes" sets up the workflow, as adding the blueprint does, and opens it on the "Workflows and agents" screen. It does nothing else.

## Interactions with other systems

- **AI and MCP:**
  - The event's button sends `POST /pages/:id/action_items`, and its Undo `POST /pages/:id/action_items/undo`. Neither is in the list of what AI and clients changed.
  - An MCP client calls `meetings_tasks` with a `page_id`, with a token that holds `write:tasks` and `read:notes`. It answers `page_id`, `created` (the new tasks) and `skipped` (the titles left out). The tool itself does not check the tag or the heading, so it works on any note.
- **Tasks:** each task is linked to the note, so the note's page shows them.
- **Encryption:** as above.

## Edge cases

- A line with a name that is not a member, such as "Note: the venue changed", keeps the name in the title.
- A "by" with text that is not a date is part of the title.
- A task the person retitles is made again on the next run.
- A line such as "Ana:" with nothing after the colon has no owner, and its title is "Ana:". A line whose words are empty after the "by" part is removed makes no task.
- A title that occurs twice in the note gets no link; a re-run still skips it by title.

## Open questions and verification

- Kept tests: the unit tests of `crates/aquamarine-core/src/meetings.rs`, which list the accepted and refused lines. The contract case `meetings/tasks-from-the-event` has the event's button and the tool on one note, and Undo. The contract cases `meetings/tasks-from-action-items` and `meetings/tasks-sealed-refused` cover the member and non-member owner, the due date, the skipped lines, a second run and the refusal for an encrypted note.
- Not verified: a workflow run against a real model, and whether a run that holds a key reads an encrypted note.
