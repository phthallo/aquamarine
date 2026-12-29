# Facts from your notes

## Summary

When a note says "I moved to Hobart" or "Ana Ruiz works at Acme", the assistant can later say that a note from that day says so. The server finds such lines by fixed rules, in English, and no model is asked. The rules can be wrong, so each of these facts is unsure, and none changes or hides another. The facts are part of the answer of [`about`](about.md), for the assistant, workflows and MCP clients. No screen shows them, and there is no setting. Nothing here changes a note, a record or a task.

## The simple case

On Sunday the member writes "Ana Ruiz works at Acme" in the note "Lunch". On Monday they ask the assistant "Where does Ana work?". The assistant calls `about` with `Ana Ruiz` and gets, beside the connections:

```json
{ "relation": "works_at", "value": "Acme", "unsure": true, "said_on": "2026-12-20", "quote": "Ana Ruiz works at Acme", "source": { "kind": "note", "id": "…", "title": "Lunch" } }
```

It answers that a note from 20 December, "Lunch", says that Ana works at Acme. For what the member wrote about themselves, the record is `me`.

## The interaction, event by event

### Starting

**Which notes.** A note that was edited in the last 90 days is read as a whole. These are not:

- a note in which an AI run, a service, an extension, an MCP client or a token with scopes wrote, as far as the last 90 days of changes tell;
- the note "Memory", an agent's memory note, templates, drafts, canvases, archived notes, and a note marked as text from outside, such as a clip;
- a note whose title is about health, money, religion or another [sensitive subject](questions-about-you.md).

**Which lines.** In the other notes, headings, quotes, tables, code, checkboxes and lines over 300 characters are left out. So are lines about sensitive subjects, or that may hold a password. This goes by a list of words, which is not complete.

**"I".** A line about "I" counts only in a workspace with exactly one member, and only in a note that this member made in the last 90 days and that no other member changed. With a second member, no line gives a fact about "I", and those found before are given to nobody. Lines that the member pasted, imported or copied count as their own: the server can't tell them apart.

**When.** A note is read once it was left alone for two minutes.

### Finishing

**What counts as a fact.** One plain statement about "I", or about one person or project that the line links or names.

| About | Relations |
|---|---|
| The member or a person | `lives_in`, `works_at`, `job`, `studies_at`, `goes_to` (a gym, club or library), `commutes_by`, `habit_on` (something on a weekday), `away`, `birthday` |
| A project | `led_by`, `due_on`, `status` |

A line gives nothing when it plainly states nothing: a question, "if", "would", "maybe", "used to", "not", a plan, a joke mark, words in quotes, what someone else said, two people in one line, a name that fits two people, more words than the statement needs, or another sentence in the line that isn't such a statement, as in "I moved to Leeds. Big mistake." The same goes for a line that the next one, or one nested in it, takes back ("Not really", "until yesterday", "no longer"), and for a line under a heading or a title such as "Ideas", "Goals", "Interview" or "Lyrics", or one with a date or a year, such as "March 2019". The title of a daily note is no such date. In notes of a meeting, or below a line that is only a name, "I" isn't taken for the member. A place, an employer or a school needs a capital letter.

A habit is one of a short list of everyday activities: sport, the gym, music, a language, a craft, volunteering, work, school and the like. Anything else on a weekday, such as an appointment, gives nothing.

A project with a name of one word has to be linked or called a project, as "Dinner is done" can be about any dinner.

**Unsure.** Every fact from a note has `unsure`. The rules don't see that "I moved to Fastmail" is about an app, or that a note is an exercise in a language. The assistant is told to say "a note from 20 December says", never to give it as something it knows, and never to propose a change from it. What the member entered in People comes first in the answer, and the assistant is told that this and the memory note count above any note.

**Dates.** `said_on` is the day the line was written, as far as the note's earlier versions tell, or else the day of the note's last edit. `from` and `to` come only from words in the line, such as "since 2024", "on 3 March" or "until Monday", or from the day of a daily note for something that changed on it. A date that doesn't exist, or is more than 100 years away, is no date.

**Lines that disagree.** All are given, the newest first. "I live in Sydney" in one note and "I moved to Hobart" in a later one are two facts, and neither ends the other. Lines that say the same with the same dates are one fact, with the newest line as its source. A fact whose own last day has passed has `earlier`: "Away until Monday" has it on Tuesday. One that begins later has `coming`.

### Undoing

There is nothing to undo. After an edit, a note gives no facts until it was read again, two minutes after the last edit. Deleting the note deletes its facts. Archiving it hides them at once, and they are deleted within a minute or so. Restoring it brings them back if it was edited in the last 90 days.

## Modifiers

| Variant | Effect |
|---|---|
| Several members | Facts about a person or project are for everyone who can read the notes. There are none about "I". |
| Only one member is left | Lines about "I" count again, but not in notes that a former member made or changed. |
| End-to-end encrypted notes | There are no facts. |
| End-to-end encrypted people | There are no facts about people. |
| No AI provider, or "Use AI" off | Facts are found as well, for MCP clients. |
| Merged people or projects | Facts about each are facts about the one that was kept. Undo of the merge gives them back. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen: there is nothing on a screen. | Same. |
| Click outside | Cannot happen, for the same reason. | Same. |
| Navigate away | No effect. | Notes are read in the background. |
| Switch workspace | No effect. | Same. |
| Window hidden or closed | No effect. | Same. |
| Server unreachable | The note is sent, and read, once the server can be reached. | The server goes on with the notes it had not read when it stopped. |
| Signed out | No effect. | No effect. |
| Key unavailable | There are no facts where notes are encrypted. | Same. |
| Changed elsewhere | The note as it is now is read. | Same. |
| Deleted elsewhere | The facts of the note go with it. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Facts from notes need `read:notes`, and the record they are about needs its own scope.

**Encryption.** When notes become encrypted, the server deletes all facts, and runs that were told a fact lose it, as they do with [other records](about.md#interactions-with-other-systems). When it is turned off again, the notes are read as any others.

**Offline and sync.** The server does the reading.

**Other devices and members.** See Modifiers. When a member leaves, what they wrote about themselves goes.

**History and undo.** Not in note history or AI history, as no model is asked.

**Containers.** A note counts wherever it is filed.

**Archived and locked state.** An archived note gives no facts, and none are kept of it. An archived person or project keeps theirs.

**Workspace folder.** An edit there counts as the member's, whichever program made it.

**Publishing.** Facts are never published.

**Extensions.** People come from the People extension. An extension's token with `read:notes` can ask `about`.

**AI and MCP.** Only `about` gives facts. Exports don't have them: the notes do.

**Notifications and webhooks.** No interaction.

**Preferences.** "Timezone" says which day it is.

## Edge cases

- At most 3 facts of a line and 20 of a note are kept, and an answer looks at the newest 200.
- A note whose reading fails is tried again after 2 minutes, then after twice as long each time, up to a day and a half. The others don't wait for it. After three failed tries it is read last, one such note a minute.
- A note that a server without facts saved, as in a roll-back, is read again like any other.
- A person who is added or renamed is found in notes that are read from then on.
- A note that is older than 90 days, or that another member changed, never gives a fact about "I", even when the member adds a new line to it.
- Deleting a person or project deletes the facts about them.

## Open questions and verification

- Contract cases: `about/facts-about-a-member-are-only-theirs`, `about/encryption-forgets-the-facts` and `about/a-line-gone-elsewhere-is-no-fact` in `crates/aquamarine-contract/tests/cases/about.rs`.
