# People agents

## Summary

People pages (`community/agents/people/people-pages.json`) reads the member's notes for people in People and proposes when they last talked. It needs no model, so it runs with AI off. Its tier is Ask: each entry waits in Needs you.

| Agent | Starts | Tier | Needs AI |
|---|---|---|---|
| People pages | Every hour, and 10 minutes after each event ends | Ask | No |

## What it reads

Each run reads the notes the member edited between 25 hours and 2 minutes ago. A note edited in the last 2 minutes is still being written, so the next run reads it. In a workspace of one, the server records no editor for a note, so every note counts as the member's.

Within a note it reads the lines of prose. Headings, quotes, code blocks, indented code, tables, checkbox items, questions and front matter are skipped, and so is inline code.

## Who a line mentions

A line mentions a person when it has:

- their full name, or their first name or nickname, in any case, with or without a possessive `'s` or `’s`;
- their first name with one typo, for names of 5 or more letters: the same first letter, written with a capital and not at the start of a sentence;
- `@` and their first name, or a link to their record (`people/<id>`, as `[@Maya](aquamarine:people/<id>)` writes it).

A first name that two people share names neither of them. Writing the full name settles it.

First names that are also ordinary words, such as Will, Mark, May, Rose and An, count only when written with a capital and not at the start of a sentence. "Will call the bank" mentions no one, while "Talked to Will" does. A month name used as a date, as in "in May" or "May 3", mentions no one either. Day and month names never match a name by a typo, so "Friday" isn't Frida.

A capitalised word inside a sentence that is one typo from a name still matches. "the Party plan" mentions Patty.

## What it proposes

For each person a note mentions, it proposes a People interaction (`people_log_interaction`):

| Note | Kind | Day | Topic |
|---|---|---|---|
| A meeting's note: the event links the note, or the note links the event | `met` | The event's day | The event's title, or the note's when the event is encrypted |
| A daily note | `talked` | The note's date | The line, cut to 8 words |
| Any other note | `talked` | The day the note was edited | The note's title, or the line when it has none |

The interaction links the note (`aquamarine/note-<id>`) and has the topic as its summary. A note for a meeting on a later day is prep, so it proposes nothing yet.

It proposes at most one interaction for a person each day, and at most 10 a run. It proposes nothing when People already has an interaction with that person on that day. Each proposal is recorded in `people_mention_lines` twice: by person and day, and by note and person. A dismissed proposal therefore never comes back, whether from a later run, an edit to the note, or another note on the same day.

## Needs you

Each proposal is one row under the agent's name:

> Maya Chen · last talked about: budget, 18 Dec   **Add**   ✕

Add logs the interaction, and the person's page then shows it in "Last talked". ✕ dismisses it. A decided row leaves the list; Activity keeps the Undo. A and D act on the row in focus.

## Encryption

The server can't read end-to-end encrypted notes or People records. The run leaves them out and its line counts them: "1 talk to log. Skipped 1 encrypted note and 1 encrypted person."
