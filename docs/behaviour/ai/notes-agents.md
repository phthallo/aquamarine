# Notes agents

## Summary

Six standing agents look after notes without a model: the link gardener, the contradiction check, the distiller, template spotting, the merge finder, and homes and tags. Each is a workflow whose one tool is a rule pass, so it runs with "Use AI" off, and no note text reaches an AI provider. A pass reads the notes, on the server or for encrypted notes on a device, and proposes changes in its run's change set. What it proposes shows as a suggestion mark in the note's margin ([change marks](change-marks.md)) or as a card in [Needs you](../today/needs-you.md), depending on the kind of change and the workflow's level ([workflows](../workflows.md#what-moves-a-level)).

The packs are in `community/agents/notes/` and listed in `community/agents/index.json`. Installing a pack as an agent is not part of this work.

## The agents

| Agent | Pack | Starts | Tier it starts on | What it proposes | Where it shows |
|---|---|---|---|---|---|
| Link gardener | `link-gardener` | Every hour | Auto | A plain-text mention of another note's title or alias, or of a person or project, made a link | Exact ones are saved and listed behind the note's Changes button. Near ones are suggestion marks. |
| Contradiction check | `contradiction-check` | Daily at 06:00 | Suggest | A line whose day has passed, or a "to be decided" line that a newer note settles | Suggestion marks |
| Distiller | `distiller` | Sundays at 17:00 | Ask | Daily-note lines added to the note they link or tag, under "From daily notes" | Needs you, then the note's Changes button |
| Template spotting | `template-spotting` | Every 6 hours | Ask | A template made from three or more notes with the same headings | Needs you |
| Merge finder | `merge-finder` | Daily at 03:00 | Ask | Two notes, or two open tasks, merged into one | Needs you |
| Homes and tags | `homes-and-tags` | Sundays at 17:30 | Ask | A folder and links for a note with neither, and near-duplicate tags merged | Needs you |

The plan puts template spotting on Suggest. Suggest keeps proposals out of Needs you and shows them only as marks on the note they change, and a new template changes no note, so the pack starts on Ask so that the offer can be seen.

## The link gardener

Each run reads the notes changed since its last run (the last day, on the first run).

- **What it links.** The first plain-text mention of each other note's title or alias. Daily notes, templates, drafts, archived notes and the note itself are not targets. A name shorter than 3 characters is never linked.
- **People and projects.** Also the first mention of a person in People by name, nickname or other name, and of a project by name or other name. The link is the one the editor writes: `[@Priya Shah](aquamarine:people/<id>)`, `[Garden plan](aquamarine:aquamarine/project-<id>)`, over the words as written when they are another name of it. A name that is part of a longer one, a file name or an address ("Priya Shah-Jones", "BIO214.pdf") is left alone. A person is linked only by a name of two words or more, so never by a first name alone. A project's one-word name counts only with a digit or a capital inside it ("BIO214", "iPhone"), since any other may be an everyday word ("Home"). A name that another person, project or note has too links to neither person nor project; the note's own link stays as below. Archived people and projects, and a project's own note, get no such link. The server reads and links no person while People is end-to-end encrypted. A pass that a device runs links them where that device has the key.
- **Exact.** The title or alias as written, with its case, as a whole word, where no other note has the same name. The line is saved at once as a link, `[[Venue options]]`, unless the member set the agent to Ask or Suggest. With the workspace's link style set to Markdown, the link is `[Venue options](Folder/Venue%20options.md)`.
- **Near.** A different case, a plural ("Budgets" for "Budget"), one letter off for a name of 5 letters or more with the same first letter ("Caterng" for "Catering"), or a name two notes share. A one-word name needs a capital, so "the budget" is not "Budget". The line waits as a suggestion mark at every level. Its popover reads the reason ("Close to “Catering”"), what it would do ("Link “Caterng” to Catering"), "Link" and "Ignore".
- **Never** inside code, quotes, headings, frontmatter, links, web addresses or tags, nor in an indented line or a line the note holds twice.
- **Limits.** At most 10 links a note in 24 hours, and one link per line in a run. A link it proposed once for a note is never proposed again for that note, whether it was saved, undone, ignored, removed by the member or still waits.

## The contradiction check

Each run reads the notes changed in the last 30 days.

- **A day that has passed.** "due Friday", "by fri", "this Thursday", "next Monday", "tomorrow" and "next week", with common typos ("Fridy", "tmrw", "2moro"), read from the day the note was written. A weekday needs a word before it that points ahead, such as due, by, on, this, next, until or before, so "Pizza Friday" is left alone. The day is known for a daily note and for a note made and last changed on the same day. Otherwise relative days are not read. The suggestion writes the date in place of the phrase: "due Fri 4 Dec", with the reason "Friday was 4 Dec".
- **A line a newer note settles.** "Venue: TBD", "venue - tbc?", "**Date**: to be confirmed", "Caterer = not sure yet" or "???", when a note that it links to, or that links to it, changed after it and says "Venue: Town Hall", "Venue confirmed: Town Hall", "The venue is Town Hall" or "Venue booked at Town Hall". One letter off in the name is allowed for names of 5 letters or more. The suggestion writes the value in place of "TBD", with the reason "Newer: Venue confirmed (12 Dec)".
- Each suggestion is a suggestion mark with "Update line" and "Ignore". A line is suggested once, whatever the member decides. Done tasks ("- [x]") are left alone.

## The distiller

Each Sunday it reads the last 7 days' daily notes. A line that links to a note (`[[Spring hackathon]]`, a Markdown link to its file, an alias) or carries its title as a tag (`#spring-hackathon`) becomes an entry for that note: the line without its list marker, the link turned into its words, and a link back to its day, as in "- Called Priya about Spring hackathon venue ([[2026-12-10|10 Dec]])". A line of fewer than 2 words once the link is taken out is skipped. All of a note's entries are one proposal to add them under "From daily notes", which leaves out entries the section already has. A note with a proposal still waiting gets no second one. At most 20 entries a note.

## Template spotting

Each run reads the notes changed in the last 90 days. Notes with two or more headings that match, ignoring case, punctuation, numbers and day and month names, form a group. Three or more notes in a group make an offer: a note titled after the first heading ("Standup template"), whose body is the headings of the newest note with its date written as `{{date}}`, marked as a template ([templates](../notes/templates.md)). A structure that an existing template has, or that was offered once, is not offered again.

## The merge finder

Each run compares the notes changed since its last run (every note, on the first run) with the 2,000 notes changed most recently, and the open tasks likewise. Daily notes, templates, drafts, archived and encrypted notes are left out, and so are repeating and done tasks.

- **Same title.** The same words with case, punctuation and spacing aside ("Venue options", " venue OPTIONS.", "Venue: options"), with at most one word written another way: a plural ("Party idea", "Party ideas") or, for a word of 5 letters or more with the same first letter, one letter off ("Venue optoins"). Different numbers never match ("Week 1 notes", "Week 2 notes"), and neither do short words a letter apart ("Call mum", "Call mom"; "Fix bug A", "Fix bug B").
- **Text inside another.** 80% or more of one note's runs of five words are in the other, for a note of 20 words or more. Case and punctuation don't count.
- **Which stays.** The note that holds the other; otherwise the older one. For tasks, the older one.
- **Notes merge** (`notes_merge`). The note that stays gets the other's lines it doesn't have yet, after its own text: a line it already has (list marker, case and punctuation aside), the other's frontmatter and a first heading that repeats a title stay behind, and a code block moves whole. It also gets the other's tags, its folder when it has none, and the tasks attached to it. Links to the merged note in other notes (`[[Hall booking]]`, `[[Hall booking|the booking]]`, `[[Hall booking#Prices]]`, embeds and Markdown links to its file) point at the note that stays, with the words the reader sees kept. The merged note is archived.
- **Tasks merge** (`tasks_merge`). The task that stays gets the other's notes lines, tags and subtasks; tasks that waited on the other wait on it; time blocks and focus sessions move to it. It also gets the other's due date, planned time, length, reminder, project, assignee, priority and source note, each only when it has none, and the other's linked records. Where both have a value, it keeps its own. Its repeat, the tasks it waited on, its parent task, snooze, pause, location, category and time taken never move, and linked records move up to the limit of 20. The change names each value of the other task that is lost, and so does the result of the merge. A member who read the reminder for a time on one of the tasks isn't reminded of that time again, after the merge or after Undo. The other task is deleted, not completed, so it doesn't count as done. A task that has subtasks can't be merged into a subtask, its own included, as subtasks are one level deep ([subtasks](../tasks/subtasks.md)), and no such merge is proposed.
- **The card.** "Merge “Hall booking” into “Hackathon plan”: 1 line moves, 1 link changes", or "nothing new to move". Task cards read "Merge task “book venue.” into “Book venue”". Where the date, repeat, project or assignee of the two differ, each task shows its own: "Merge task “Pay rent” (due Mon 28 Dec, repeats monthly) into “Pay rent” (no date, doesn't repeat)". Where one of them is closed, it says "already done" or "marked won't do". What the merge drops follows: "Drops: priority high, reminder 1 hour before". A value that both tasks have is not dropped, and a merge that drops nothing has no such words. Two weekly repeats on different days name the day that goes: "repeat every week on Mon". Of several blockers it names two and counts the rest, and a linked note is "the linked note", without its title. Times are in the workspace's time format. The app writes the days in the member's date format, with the year when it isn't this year; the server's sentence, which a notification shows, always has the year. A change proposed before the app named these stays as it was written.
- **When it asks.** The merge finder's own merges follow the workflow's level (see Modifiers). A merge that the assistant proposes always waits for the member, also in a capture and in a workflow that saves at once.
- **Limits.** At most 20 merges a run. A pair proposed once is never proposed again, whatever became of it. A published note is not merged into another.

## Homes and tags

Each Sunday it looks for notes with no home and tags written two ways.

- **No home.** A note at least 7 days old at the top level, with no links to or from it and no tags. Its closest notes are those that share at least 3 words that say what a note is about (3 letters or more, not common words, plurals folded) and a fifth of those words. The folder that at least 2 of its 5 closest notes share, and more of them than any other folder, is proposed with `notes_move` ("Move “Hackathon catering” into Events"). Its 3 closest notes are proposed as a line added to its end with `notes_append`, "Related: [[Hackathon venue]], [[Hackathon judges]]", written as Markdown links when the workspace writes those. A note with nothing close gets nothing. At most 20 notes a run, and a note is proposed once.
- **Tags written two ways.** Tags that differ only in case, `-`, `_`, `.` or spaces ("to-read", "toread", "To Read"), a plural ("meeting", "meetings"; "party", "parties") or, for tags of 5 letters or more with the same first letter, one letter ("projcet"). Tags whose digits differ stay apart ("q1", "q2"), as do short ones ("work", "word"). Of each group, the tag on the most records stays, the oldest on a tie. Each other one gets a `tags_merge`: "Merge tag “#meeting” into “#meetings”: 1 record". Merging tags every record with the tag that stays, rewrites `#meeting` in note text, frontmatter and task titles, and deletes the other tag. A pair is proposed once.

## Merges and Undo

One Undo on a merge puts back everything it changed: the note that stayed, every note whose link was rewritten, the moved tasks, and the merged note, out of the archive. Undoing a task merge brings the deleted task back with its id, tags and subtasks, and tasks wait on it again. If the task it repeats, or one it waited on, was deleted since, it comes back without that link. Undoing a tag merge makes the tag again with its colour, its records and the text it had. If any of those was edited after the merge, Undo is refused with "This was edited after the change, so undo would lose that edit.", and nothing is undone.

## Other members' records

The merge finder, and homes and tags, leave alone a note or task that another member of the workspace edited in the last 24 hours: no merge or home is proposed for it, and a tag on one of them is not merged. The next run after the day is over proposes it.

## The reply and Activity

A pass's run reply reads "2 saved, 1 waiting for you.", or "Nothing to change.". Each task merge that it saved and that dropped something follows: "Merged task “Book venue” into “Book venue”. Drops: priority high." Where notes are end-to-end encrypted it reads "Nothing to change." until one of the member's devices has run the pass and found something, and the merge finder's adds "N encrypted notes skipped.". Every proposal is a change in the run's change set, with Undo in [Activity](../shell/activity.md).

## Modifiers

| Variant | Effect |
|---|---|
| Tier Off | The workflow is off. Nothing runs. |
| Tier Suggest | Nothing is saved, and nothing shows in Needs you. Line suggestions and distiller offers show as marks on their note. A template offer changes no note, so it shows nowhere; the pack starts on Ask for that reason. |
| Tier Ask | Nothing is saved. Line suggestions show as marks. Distiller, template, merge, home and tag offers wait in Needs you. |
| Tier Auto | Exact links, distiller entries, templates, merges, homes and tag merges are saved. Near links and line updates still wait as marks. |
| AI off | No change. The passes use no model. |
| Encrypted notes | A device of the member runs the passes, but for merging notes and tags (see Encryption below). Where notes are end-to-end encrypted, `notes_merge` and `tags_merge` are not offered at all, since the server can't rewrite the text. |
| Link style | Wikilinks or Markdown links, as the workspace writes them. |
| Narrow note, phone | No margin, so the suggestions show only behind the Changes button. Its sheet lists each suggestion with its reason and its own "Link" or "Update line" and "Ignore" buttons. |

## Interactions with other systems

**Edit etiquette.** A saved link waits while its note is open or was edited in the last 5 minutes, as any agent's write does ([proposed actions](proposed-actions.md#edit-etiquette)).

**Change marks.** Line suggestions are hollow diamonds on the line they name. The popover and the sheet use the agent's words: "Link" or "Update line", "Ignore", and the notices "Linked", "Updated", "Ignored".

**Needs you.** A change marked margin-only (near links and line updates) never shows there. The other proposals follow the workflow's level.

**Encryption.** The server cannot read sealed notes. It starts each pass at its time as anywhere else, and leaves it for the member's app, which runs the same rules on the notes it opened: at its next check, every minute in the desktop app and every 5 minutes in a browser, or when it is next open. Nothing is switched on for this. When the app was closed over several times, only the latest is run, over the notes changed since the last one that found something. The first device that found something sends it, sealed, and its changes then wait or are saved as described above, with Undo and marks. Any other device is refused and shows the same changes. A pass that finds nothing sends nothing.

A device waits until all its notes are open, and until it can open what the agent proposed before, so that no link is proposed twice. A line that changed meanwhile is left as it is. The Reviewer does not look at these changes, as their run has ended by then.

Merging two notes and merging two tags are not proposed: both rewrite the text of every other note that has the link or the tag, in one step that one Undo puts back, and only the server can do that. Two tasks are merged as anywhere, since tasks are not encrypted.

**MCP.** The passes are not MCP tools. `notes_replace_line`, `notes_merge`, `tasks_merge` and `tags_merge` are tools of the app's own AI only.

**Reviewer.** Merge, home and tag changes go through the [Reviewer](reviewer.md) like any agent's set: a merge whose surviving note or task was archived, deleted or edited by a member since the run gets the Reviewer's stale reason, and is held back when the Reviewer is on Auto.

## Edge cases

- A line that occurs twice in a note is never changed: the change names its line by text.
- A line changed after a suggestion was made can't be updated: accepting it fails with "The line is no longer in the note."
- A note renamed after a link was proposed is linked again under its new title, once.
- Tasks and events are not linked.

## Open questions and verification

- Not built: merging notes and tags on a device for sealed notes.
- Contract case for sealed notes: `notes-agents/encrypted-notes-are-read-by-one-device-that-seals-its-changes`. Client cases: `clients/app/test/device_passes.test.ts`. The rules over a set of notes: `crates/aquamarine-core/src/note_agents/passes.rs`.
- Core variant tables: `crates/aquamarine-core/src/note_agents/` (links, stale, distil, templates, overlap, merge: titles, tags, moved lines, rewritten links, homes).
- Contract cases for G17 and G20: `notes-agents/a-note-inside-another-merges-and-undo-restores-every-note`, `notes-agents/tasks-with-one-title-merge-and-undo-brings-the-deleted-task-back`, `notes-agents/a-note-another-member-just-edited-is-not-merged`, `notes-agents/a-homeless-note-gets-a-folder-and-links`, `notes-agents/near-duplicate-tags-merge-and-undo-splits-them-again`, `notes-agents/a-merged-task-keeps-the-other-ones-date-project-and-assignee`, `notes-agents/a-merge-in-a-capture-waits-and-tells-equal-titles-apart`, `notes-agents/a-task-merge-names-every-value-it-drops`, `ai/undo-merge-after-linked-tasks-are-gone`.
- Server unit tests: `crates/aquamarine-server/src/routes/ai/rule_passes.rs`, including that every pack in `community/agents` is indexed and its workflows name real tools and starts.
- Contract cases in `crates/aquamarine-contract/tests/cases/notes_agents.rs`: `notes-agents/exact-links-save-and-near-ones-wait-in-the-margin`, `notes-agents/a-newer-linked-note-settles-a-tbd-line`, `notes-agents/three-notes-with-one-structure-offer-a-template`.
- Vitest `clients/app/test/note_marks.test.tsx`: "decides a notes agent's line suggestion from its row, in its own words".
- Mockups and the choice between them: `docs/design/notes-agents/`.
