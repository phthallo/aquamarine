# Notes agents

## Summary

Four standing agents look after notes without a model: the link gardener, the contradiction check, the distiller and template spotting. Each is a workflow whose one tool is a rule pass, so it runs with "Use AI" off, and no note text reaches an AI provider. A pass reads the notes the server can read and proposes changes in its run's change set. What it proposes shows as a suggestion mark in the note's margin ([change marks](change-marks.md)) or as a card in [Needs you](../today/needs-you.md), depending on the kind of change and the agent's tier ([agents screen](agents-screen.md)).

The packs are in `community/agents/notes/` and listed in `community/agents/index.json`. Installing a pack as an agent is not part of this work.

## The agents

| Agent | Pack | Starts | Tier it starts on | What it proposes | Where it shows |
|---|---|---|---|---|---|
| Link gardener | `link-gardener` | Every hour | Auto | A plain-text mention of another note's title or alias made a link | Exact ones are saved, each with a change mark. Near ones are suggestion marks. |
| Contradiction check | `contradiction-check` | Daily at 06:00 | Suggest | A line whose day has passed, or a "to be decided" line that a newer note settles | Suggestion marks |
| Distiller | `distiller` | Sundays at 17:00 | Ask | Daily-note lines added to the note they link or tag, under "From daily notes" | Needs you, then a mark on the note |
| Template spotting | `template-spotting` | Every 6 hours | Ask | A template made from three or more notes with the same headings | Needs you |

The plan gives template spotting the Suggest tier. Suggest keeps proposals out of Needs you and shows them only as marks on the note they change, and a new template changes no note, so the pack starts on Ask so that the offer can be seen.

## The link gardener

Each run reads the notes changed since its last run (the last day, on the first run).

- **What it links.** The first plain-text mention of each other note's title or alias. Daily notes, templates, drafts, archived notes and the note itself are not targets. A name shorter than 3 characters is never linked.
- **Exact.** The title or alias as written, with its case, as a whole word, where no other note has the same name. The line is saved at once as a link, `[[Venue options]]`, unless the member set the agent to Ask or Suggest. With the workspace's link style set to Markdown, the link is `[Venue options](Folder/Venue%20options.md)`.
- **Near.** A different case, a plural ("Budgets" for "Budget"), one letter off for a name of 5 letters or more with the same first letter ("Caterng" for "Catering"), or a name two notes share. A one-word name needs a capital, so "the budget" is not "Budget". The line waits as a suggestion mark at every tier. Its popover reads the reason ("Close to “Catering”"), what it would do ("Link “Caterng” to Catering"), "Link" and "Ignore".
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

## The reply and Activity

A pass's run reply reads "2 saved, 1 waiting for you.", or "Nothing to change.". Where notes are end-to-end encrypted it adds "N encrypted notes skipped.". Every proposal is a change in the run's change set, with Undo in [Activity](../shell/activity.md).

## Modifiers

| Variant | Effect |
|---|---|
| Tier Off | The workflow is off. Nothing runs. |
| Tier Suggest | Nothing is saved, and nothing shows in Needs you. Line suggestions and distiller offers show as marks on their note. A template offer changes no note, so it shows nowhere; the pack starts on Ask for that reason. |
| Tier Ask | Nothing is saved. Line suggestions show as marks. Distiller and template offers wait in Needs you. |
| Tier Auto | Exact links, distiller entries and templates are saved. Near links and line updates still wait as marks. |
| AI off | No change. The passes use no model. |
| Encrypted notes | Sealed notes are skipped and counted in the reply. |
| Link style | Wikilinks or Markdown links, as the workspace writes them. |
| Narrow note, phone | No margin, so the Changes button stays while a suggestion waits, even one seen on another device. Its sheet lists each suggestion with its reason and its own "Link" or "Update line" and "Ignore" buttons. |

## Interactions with other systems

**Edit etiquette.** A saved link waits while its note is open or was edited in the last 5 minutes, as any agent's write does ([proposed actions](proposed-actions.md#edit-etiquette)).

**Change marks.** Line suggestions are hollow rings on the line they name. The popover and the sheet use the agent's words: "Link" or "Update line", "Ignore", and the notices "Linked", "Updated", "Ignored".

**Needs you.** A change marked margin-only (near links and line updates) never shows there. The other proposals follow the agent's tier.

**Encryption.** The server cannot read sealed notes, so it skips them. The same rules are in `aquamarine-core` and exported by the wasm build, so that a device can run them later. Running the passes on a device is not built yet.

**MCP.** The passes are not MCP tools. `notes_replace_line` is a tool of the app's own AI only.

## Edge cases

- A line that occurs twice in a note is never changed: the change names its line by text.
- A line changed after a suggestion was made can't be updated: accepting it fails with "The line is no longer in the note."
- A note renamed after a link was proposed is linked again under its new title, once.
- Tasks, events and People are not linked. Only notes and their aliases are.

## Open questions and verification

- Not built: running the passes on a device for sealed notes, and linking people and projects.
- Core variant tables: `crates/aquamarine-core/src/note_agents/` (links, stale, distil, templates, overlap).
- Server unit tests: `crates/aquamarine-server/src/routes/ai/rule_passes.rs`, including that every pack in `community/agents` is indexed and its workflows name real tools and starts.
- Contract cases in `crates/aquamarine-contract/tests/cases/notes_agents.rs`: `notes-agents/exact-links-save-and-near-ones-wait-in-the-margin`, `notes-agents/a-newer-linked-note-settles-a-tbd-line`, `notes-agents/three-notes-with-one-structure-offer-a-template`.
- Vitest `clients/app/test/note_marks.test.tsx`: "decides a notes agent's line suggestion from its row, in its own words".
- Mockups and the choice between them: `docs/design/notes-agents/`.
