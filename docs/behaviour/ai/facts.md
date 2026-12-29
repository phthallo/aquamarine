# Facts from your notes

## Summary

When the member writes "I moved to Hobart" or "Ana Ruiz works at Acme" in a note, the assistant can later say so, with the day it was written and the note it is in. The server finds such lines by fixed rules, in English, and no model is asked. The facts are part of the answer of [`about`](about.md), for the assistant, workflows and MCP clients. No screen shows them, and there is no setting. Nothing here changes a note, a record or a task.

## The simple case

On Sunday the member writes "Ana Ruiz works at Acme" in the note "Lunch". On Monday they ask the assistant "Where does Ana work?". The assistant calls `about` with `Ana Ruiz` and gets, beside the connections:

```json
{ "relation": "works_at", "value": "Acme", "said_on": "2026-12-20", "quote": "Ana Ruiz works at Acme", "source": { "kind": "note", "id": "…", "title": "Lunch" } }
```

It answers that Ana works at Acme, as the note "Lunch" says. For what the member wrote about themselves, the record is `me`.

## The interaction, event by event

### Starting

**Which lines.** Only a line that the member wrote themselves, in the app, in a note. These don't count:

- lines that an AI run, a service, an extension, an MCP client or a token with scopes wrote;
- lines that came with an import, a copy of a note, a conflict copy, or an earlier version that was put back;
- headings, quotes, tables, code, checkboxes, and lines over 300 characters;
- the note "Memory", an agent's memory note, templates, drafts, canvases, and a note marked as text from outside, such as a clip;
- lines about health, money, religion and other [sensitive subjects](questions-about-you.md), or that may hold a password. This goes by a list of words, which is not complete.

A line that the member pastes from elsewhere looks like one they wrote.

**When.** A line is read once it was left alone for two minutes. Notes of the last 90 days that nobody and nothing else wrote in are read once as well, the newest 1,000 of each member.

### Finishing

**What counts as a fact.** One plain statement about the member ("I", "my") or about one person or project that the line links or names.

| About | Relations |
|---|---|
| The member or a person | `lives_in`, `works_at`, `job`, `studies_at`, `goes_to` (a gym, club or library), `commutes_by`, `habit_on` (something on a weekday), `away`, `birthday` |
| A project | `led_by`, `due_on`, `status` |

A line gives nothing when there is any doubt: a question, "if", "would", "maybe", "used to", "not", a plan, a joke mark, words in quotes, what someone else said, two people in one line, a name that fits two people, more words than the statement needs, or another sentence in the line that isn't such a statement, as in "I moved to Leeds. Big mistake." The same goes for a line under a heading or a title such as "Ideas", "Goals", "Interview" or "Lyrics", or one with a date or a year, such as "March 2019". The title of a daily note is no such date. In notes of a meeting, or under a person's name, "I" isn't taken for the member. A place, an employer or a school needs a capital letter.

A habit is one of a short list of everyday activities: sport, the gym, music, a language, a craft, volunteering, work, school and the like. Anything else on a weekday, such as an appointment, gives nothing.

A project with a name of one word has to be linked or called a project, as "Dinner is done" can be about any dinner.

**Unsure.** A fact found by a first name, a nickname or a name with a typing mistake has `unsure`. So has "moved to X" or "started at X", as X can be an app, a team or a shift. It is sure with a region after a comma ("moved to Hobart, Tasmania"), as "moved from Oslo to Hobart", or once another line of the same writer about the same person says "live in X" or "work at X". An unsure fact ends no other and marks none. The assistant is told to ask, or to say that it isn't sure, and never to propose a change from it.

**Dates.** `said_on` is the day the line was written. `from` and `to` come only from words in the line, such as "since 2024", "on 3 March" or "until Monday", or from the day of a daily note for something that changed on it. A date that doesn't exist, or is more than 100 years away, is no date.

**What holds now.**

- A person lives in one place, has one birthday, and a project has one lead, one due date and one status. Of those with a date, the one that began last holds, and the ones before it have `earlier`.
- A fact without a date never ends another one and is never ended by one. "I live in Sydney" in one note and "I live in Hobart" in another are both given, the last one written first. The day an ordinary note was written ends nothing. A daily note's day does.
- Something with an end ends nothing: "I'm living in Lisbon until 20 December" leaves the home as it is, during the stay and after it.
- Of two lines that were saved together, the lower one is the newer.
- A job that was left "in October" held until the last day of October, or until the day that was written.
- Someone can have two jobs, so both stay.
- A fact whose last day has passed has `earlier`. "Away until Monday" is gone on Tuesday. One that begins later has `coming`.
- Several lines that say the same are one fact, with the newest line as its source.

**Possibly out of date.** Someone who moved may have another gym. A fact that was last said before such a change has `maybe_outdated`, with the day of the change and what changed:

```json
{ "relation": "goes_to", "value": "gym: the one in Newtown", "said_on": "2026-05-04", "maybe_outdated": { "since": "2026-12-20", "because": "lives in Hobart" } }
```

| New | What it can upset |
|---|---|
| Home (`lives_in`) | `goes_to`, `commutes_by`, `habit_on`, `works_at`, `studies_at` |
| Employer (`works_at`) | `job`, `commutes_by`, `habit_on` |
| School (`studies_at`) | `commutes_by`, `habit_on` |

It counts as a change when the line says so ("moved to", "started at") or when an earlier line has another value. A first "I live in Hobart" is none. When several lines say the same, the first gives the day. A gym written down after the move has no mark. Something with an end, and anything unsure, marks nothing, and what is unsure gets no mark.

The mark is worked out for each answer and stored nowhere, so it goes when the newer line does. It is for the assistant only, which is told not to rely on such a fact, to say when it was said, and to change nothing for it. The member sees no mark and is asked nothing.

### Undoing

There is nothing to undo. Changing or deleting the line, or the note, takes its fact away at once, and the new line is read after two minutes. Archiving the note hides its facts, and restoring it brings them back.

## Modifiers

| Variant | Effect |
|---|---|
| Several members | Each member's own lines count. Facts about a person or project are for everyone who can read the notes. What a member wrote about themselves is only for them. A line that takes the place of one that the member isn't known to have written, or has most of its words, counts for nobody. That holds with one member too, and after the other one has left. |
| End-to-end encrypted notes | There are no facts. |
| End-to-end encrypted people | There are no facts about people. |
| No AI provider, or "Use AI" off | Facts are found as well, for MCP clients. |
| Merged people or projects | Facts about each are facts about the one that was kept. Undo of the merge gives them back. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen: there is nothing on a screen. | Same. |
| Click outside | Cannot happen, for the same reason. | Same. |
| Navigate away | No effect. | Lines are read in the background. |
| Switch workspace | No effect. | Same. |
| Window hidden or closed | No effect. | Same. |
| Server unreachable | The line is sent, and read, once the server can be reached. | The server goes on with the lines it had not read when it stopped. |
| Signed out | No effect. | No effect. |
| Key unavailable | There are no facts where notes are encrypted. | Same. |
| Changed elsewhere | The line as it is now is read. | Same. |
| Deleted elsewhere | The facts of the note go with it. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Facts from notes need `read:notes`, and the record they are about needs its own scope.

**Encryption.** When notes become encrypted, the server deletes all facts and what it kept about lines, and runs that were told a fact lose it, as they do with [other records](about.md#interactions-with-other-systems). When it is turned off again, only lines written from then on count.

**Offline and sync.** The server does the reading.

**Other devices and members.** See Modifiers. When a member leaves, what they wrote about themselves goes.

**History and undo.** Not in note history or AI history, as no model is asked.

**Containers.** A note counts wherever it is filed.

**Archived and locked state.** An archived note gives no facts. An archived person or project keeps theirs.

**Workspace folder.** An edit there counts as the member's own, whichever program made it.

**Publishing.** Facts are never published.

**Extensions.** People come from the People extension. An extension's token with `read:notes` can ask `about`.

**AI and MCP.** Only `about` gives facts. Exports don't have them: the notes do.

**Notifications and webhooks.** No interaction.

**Preferences.** "Timezone" says which day it is.

## Edge cases

- At most 3 facts of a line, 20 of a note and 5,000 of a member are kept. Then nothing new is.
- A line that moves under another heading keeps the day it was written. A line whose words change is new.
- "I moved from" one app or department "to" another is known by a short list only, so an unusual one can pass for a place.
- A note or a member whose reading fails is tried again after 2 minutes, then after twice as long each time, up to a day and a half. The others don't wait for it.
- After a server without facts saved a note, as in a roll-back, the note gives no facts until its lines were read again, a few minutes later.
- After the member renames a person, a line with the old name still counts for them when it was read before.
- Deleting a person or project deletes the facts about them.

## Open questions and verification

- Contract cases: `about/facts-about-a-member-are-only-theirs`, `about/encryption-forgets-the-facts` and `about/a-line-gone-elsewhere-is-no-fact` in `crates/aquamarine-contract/tests/cases/about.rs`.
