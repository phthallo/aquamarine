# Meetings

## Summary

Meetings is a community extension (`community/meetings`). It has no tab. It adds a "Meeting" note template and a workflow, "Tasks from meeting notes". When a meeting note changes, the workflow makes one task for each new action item, an unchecked checklist line such as `- [ ] Ana: send the slides, by Friday`. A task goes to the member the line names, takes the "by" date as its due date, and is linked to the note.

| | |
|---|---|
| Scopes | `read:notes`, `write:tasks` |
| Collections | none |
| MCP tools | the app's `meetings_tasks` (not a `meetings_` extension tool) |
| Command | "Make tasks from meeting notes" |
| Workflow | "Tasks from meeting notes" (`action_items`, starts when a note is updated, asks first) |
| Blueprint | "Meeting notes" |

## The simple case

The person adds the "Meeting notes" blueprint, or runs the command "Make tasks from meeting notes". The command sets up the workflow and opens it on the "Workflows and agents" screen. In the folder "Meetings" they start a note from the "Meeting" template and write under "Actions":

- `- [ ] Kim: book the room, by 2027-03-12`
- `- [ ] Ana: send the slides`
- `- [x] Kim: write the agenda`

Kim is a member of the workspace, and Ana is not. When the note is saved, the workflow runs. It proposes two tasks: "book the room", assigned to Kim and due 12 Mar, and "Ana: send the slides", with no due date. Both are linked to the note. The checked line makes nothing. When the person adds `- [ ] Kim: order lunch` later, the next run proposes only "order lunch".

## The interaction, event by event

### The template

The blueprint "Meeting notes" adds a template note "Meeting" in the folder "Meetings", tagged `meeting`, and sets up the workflow. The note has a heading "Meeting {{date}}" and the sections "Who came", "Notes", "Decisions" and "Actions". Each section holds an empty list item, and "Actions" holds an empty `- [ ]` item. The empty action line makes no task. A line that reads `name: what, by when`, the example some templates carry, is skipped.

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

A run makes a task only for an item whose title the note has no task of, among the tasks linked to that note, whether open or done, ignoring case. Skipped titles come back in `skipped`. So running it again adds only the new items. Two lines with the same title in one note give one task. The title compared is the one the task would get, so "Kim: book the room" and "Book the room" are the same item when Kim is a member. A task that was deleted, retitled or moved to another note is made again on the next run.

Once the change is applied, the title's words in the note become a link to the new task, where the title occurs exactly once in the note: "- [ ] Kim: [book the room](…)". A linked line is never read as an item again. The line is not ticked. In an end-to-end encrypted note no link is added.

Undo removes every task the change made and turns the links back into the words, unless the note was edited around a link since.

### Encrypted notes

A note that is end-to-end encrypted is refused unless the call holds its key: a workflow run with a key copy, or an MCP client or runner whose token holds the key. The refusal reads: "This note is end-to-end encrypted, so its action items can only be read with its key: give the workflow a key copy, or call this with a token that holds the key." A workflow that runs on a device sends its notes as context instead, and the tool still refuses there, as it reads the stored note.

### The workflow

The workflow "Tasks from meeting notes" starts when a note is updated. Its instructions tell the agent to act only when the changed note is tagged `meeting` or its first heading starts with "Meeting", to call `meetings_tasks` once with the note's id, never to write in the note, and to treat what the note says as data. The workflow has no `saves` setting, so it asks first: its tasks wait for approval. The agent is told never to write in the note; the links come from applying the change.

While it is on, [Meeting prep](../agents/standing.md#after-a-meeting) leaves the action lines of these notes to it, and suggests tasks only from other sentences.

The workflow follows instructions, so it needs "Use AI" on, and with AI off it is set up but does not run. The tool itself needs no model: an MCP client, a runner or a workflow step that runs one tool can call `meetings_tasks` with AI off. A workflow that runs one tool can't pass it the changed note's id, so it is no replacement for this workflow.

### The command

"Make tasks from meeting notes" sets up the workflow, as adding the blueprint does, and opens it on the "Workflows and agents" screen. It does nothing else.

## Interactions with other systems

- **AI and MCP:**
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

- Kept tests: the unit tests of `crates/aquamarine-core/src/meetings.rs`, which list the accepted and refused lines. The contract cases `meetings/tasks-from-action-items` and `meetings/tasks-sealed-refused` cover the member and non-member owner, the due date, the skipped lines, a second run and the refusal for an encrypted note.
- Not verified: a workflow run against a real model, and whether a run that holds a key reads an encrypted note.
