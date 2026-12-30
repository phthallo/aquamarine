# Facts from your notes

## Summary

When a note says "I moved to Hobart" or "Ana Ruiz works at Acme", the assistant can later say that a note from that day says so. The server finds such lines by fixed rules, in English, and no model is asked unless the member turns on ["Find facts in my notes"](#with-a-model). Both can be wrong, so each of these facts is unsure, and none changes or hides another. One that a newer line may have made untrue [has a mark](#possibly-out-of-date) for the assistant, and with "Contradicting notes" on the member can be asked about it: ["Still true?"](contradicting-notes.md#facts). The facts are part of the answer of [`about`](about.md), for the assistant, workflows and MCP clients. The app lists them as "From your notes", where the member can take out one that is wrong with "Not right". The rules have no setting. With ["Tidy up facts"](#tidy-up) on, the member is asked about facts that say the same and old ones. Nothing here changes a note, a record or a task.

## The simple case

On Sunday the member writes "Ana Ruiz works at Acme" in the note "Lunch". On Monday they ask the assistant "Where does Ana work?". The assistant calls `about` with `Ana Ruiz` and gets, beside the connections:

```json
{ "relation": "works_at", "value": "Acme", "unsure": true, "said_on": "2026-12-20", "quote": "Ana Ruiz works at Acme", "source": { "kind": "note", "id": "…", "title": "Lunch" } }
```

It answers that a note from 20 December, "Lunch", says that Ana works at Acme. For what the member wrote about themselves, the record is `me`.

On Ana's page in People, "From your notes" has the row "Works at", "Acme", with the link "20 Dec, Lunch" under it.

## The interaction, event by event

### Starting

**Which notes.** A note that was edited in the last 90 days is read as a whole. These are not:

- the note "Memory", an agent's memory note, templates, drafts, canvases, archived notes, and a note marked as text from outside, such as a clip;
- a note of more than 100,000 bytes, which is about 16,000 words of English, so that reading one note takes about a second in a workspace with 200 people;
- a note whose title is about health, money, religion or another [sensitive subject](questions-about-you.md).

**Whose lines.** Only lines that a member wrote in the app count. A line that an AI run, a service, an extension, an MCP client or a token with scopes wrote gives nothing, and the member's lines in the same note still do. The server compares the [versions](../notes/note-history.md) it keeps of the note with the last 90 days of changes. A line belongs to whoever first wrote its words in the note, whatever links, marks or time it has: to the member if only members wrote since the version before. When something else wrote in that time too, nobody can tell, and the line gives nothing. So a member's line stays theirs when a run links it, moves it or repeats it later, and a run's line stays the run's when a member links it, moves it or brings it back. When a line that can't state anything, such as a question, a quote or a checkbox, becomes a statement, the statement belongs to whoever made it one.

A line that a member wrote after such a line of something else can be that line, changed. Where that is unclear, it gives nothing, even if the member wrote it without having seen the other:

- when the two share more than two thirds of their words, as after a correction;
- when all words of one are in the other in the same order, as after a cut or an addition.

For the second, the name, or a word such as "he" or "his", that a line starts with doesn't count, if three words or more follow. So "Lee Park lives in Oslo" gives nothing after a run's "He lives in Oslo", "My brother lives in Oslo" or "Ana Ruiz lives in Oslo". Any other statement that a member types, also in place of a run's line, counts as theirs.

**What the member captured.** An entry that the member adds on Today, or in the capture box, is their line, also with the link that the app puts on a name. The time in bold before it is skipped, and the entries above it don't count as text it belongs to. An entry with another day's date after its time gives nothing.

**Which lines.** Of these, headings, quotes, tables, code, checkboxes and lines over 300 characters are left out. So are lines that are only a link to a page, as their words are its title, and lines about sensitive subjects, or that may hold a password. This goes by a list of words, which is not complete.

**"I".** A line about "I" counts only in a workspace that never had a second member, and only in a note that the member made in the last 90 days and that nothing else wrote in or changed. The first line of a captured entry gives nothing about "I", as it can be text shared from another app. When a second member joins, the facts about "I" are deleted, and none are found from then on, also after that member has left. The server can't tell who wrote a line that was pasted, imported or copied, so in a shared workspace such a line could make one member's words a fact about another. In a workspace that always had one member, such lines count as the member's own. The limit of 90 days keeps out text that an AI run, an MCP client or an extension wrote, such as a saved article that says "I".

**When.** A note is read once it was left alone for two minutes.

### Finishing

**What counts as a fact.** One plain statement about "I", or about one person or project that the line links or names.

| About | Relations |
|---|---|
| The member or a person | `lives_in`, `works_at`, `job`, `studies_at`, `goes_to` (a gym, club or library), `commutes_by`, `habit_on` (something on a weekday), `away`, `birthday` |
| A project | `led_by`, `due_on`, `status` |

A line gives nothing when it plainly states nothing: a question, "if", "would", "maybe", "used to", "not", a plan, a joke mark, words in quotes, what someone else said, two people in one line, a name that fits two people, more words than the statement needs, or another sentence in the line that isn't such a statement, as in "I moved to Leeds. Big mistake." The same goes for a line that the next one, or one nested in it, takes back ("Not really", "until yesterday", "no longer"), and for a line under a heading or a title such as "Ideas", "Goals", "Interview" or "Lyrics", or one with a date or a year, such as "March 2019". The title of a daily note is no such date, and neither is a year in a title when the line was written in that year: "Notes 2026" in 2026. In notes of a meeting, or below a line that is only a name, "I" isn't taken for the member. A place, an employer or a school needs a capital letter.

A habit is one of a short list of everyday activities: sport, the gym, music, a language, a craft, volunteering, work, school and the like. Anything else on a weekday, such as an appointment, gives nothing.

A project with a name of one word has to be linked or called a project, as "Dinner is done" can be about any dinner.

**Unsure.** Every fact from a note has `unsure`. The rules don't see that "I moved to Fastmail" is about an app, or that a note is an exercise in a language. The assistant is told to say "a note from 20 December says", never to give it as something it knows, and never to propose a change from it. What the member entered in People comes first in the answer, and the assistant is told that this and the memory note count above any note.

**Dates.** `said_on` is the day the line was written, as far as the note's earlier versions tell, or else the day of the note's last edit. `from` and `to` come only from words in the line, such as "since 2024", "on 3 March" or "until Monday", or from the day of a daily note for something that changed on it. A date that doesn't exist, or is more than 100 years away, is no date.

**Lines that disagree.** All are given, the newest first. "I live in Sydney" in one note and "I moved to Hobart" in a later one are two facts, and neither ends the other. Lines that say the same with the same dates are one fact, with the newest line as its source. A fact whose own last day has passed has `earlier`: "Away until Monday" has it on Tuesday. One that begins later has `coming`.

### With a model

The rules read "I moved to Hobart" and not "My new home is in Hobart". With the switch "Find facts in my notes", in Settings, Behaviour, under "Contradicting notes", the member's own model is asked about such lines at night. It is off by default, also for those who have "Contradicting notes" on. Its hint reads "Sends your notes to your model, about 12 requests a month.", with the server's own count for this member, and "Sends your notes to your model." while that loads or when it fails.

**When.** Once a night at most, between 02:00 and 08:00 on the workspace's clock, in one request of at most 40 lines and about 6,000 tokens, with at most 2,000 back. No request is made when no line is left to send, while "Pause all" is on, or once an AI limit is used up.

**What is sent.** Of each line its words, without the addresses of its links, whether "I" is the member, and the words in it for the one person and the one project it names. No title, no heading, no date and no other line of the note. A line is sent only when all of this holds:

- the rules have read its note and read nothing from it;
- it says "I" or "my", or names a person or project, as in [What counts as a fact](#finishing);
- it was written since 30 days before the switch was last turned on;
- it could be a statement. What the rules never take for one isn't sent: a question, a negation, a plan, a joke, a quote, a line under "Ideas" and the like. Neither is a line that speaks to someone ("you", "please", "ignore", "assistant") or starts a sentence with an order such as "Save" or "Answer";
- a line with the same words was never sent. So each line goes once, also when it is moved, copied to another note, or the switch is turned off and on again.

**Never sent.** All that [contradicting notes](contradicting-notes.md#starting) never sends, and lines that an AI run or anything else but a member wrote, by the same check as for the rules. "I" is never the member in a workspace that had a second member.

**What comes back** are facts of the relations above, each with the words of the line that say so. The server keeps one only when those words are in the line, name whom it is about, and have the value and its dates, and when the value is one that the rules would take: a place, an employer or a school with a capital letter, an everyday activity on a weekday. The line also needs a word for the relation, such as "home", "hired", "deadline" or "runs", said of that person or project: "I met Ana Ruiz at Acme" gives no `works_at`. What is over or only coming, a visit, "my brother", and a line with a date that the model left out give nothing. The server reads the dates itself. A fact is saved if its line is still there as it was sent, and if the switch is still on.

From then on it is a fact like those of the rules: in [the list](#the-list), in `about`, with ["Possibly out of date"](#possibly-out-of-date), "Still true?" and "Not right". It goes when its line is changed or deleted, and stays when the line only moves in its note. When the rules read the same relation from the line later, theirs takes its place.

**Two that can't both be true.** When the model says so of two facts of one request, about the same record and with the same relation, and not both have a start, `about` gives both with `disagrees_with`. The app doesn't show it, and nobody is asked.

**Off.** Turning the switch off keeps the facts that were found. When that happens while the model is asked, nothing is saved, and the lines count as sent.

**When it fails.** After an error, no answer or one that ran out of tokens, nothing is saved and no line counts as sent. The model is asked again on the third night after, or on the next one when the member changes the provider.

**Limits.** The request counts toward "Monthly token limit" and "Runs a day". When a limit has no room for all nightly looks, the one whose last night is longest ago goes first.

### Tidy up

With the switch "Tidy up facts", in Settings, Behaviour, under "Find facts in my notes", the member's own model compares facts at night and proposes in [Needs you](../today/needs-you.md) to merge two that say the same, or to retire an old one that a newer one replaced. It is off by default, for each workspace. Its hint reads "Sends facts from your notes to your model, about 4 requests a month.", with the server's own count, and "Sends facts from your notes to your model." while that loads or when it fails.

**When.** Once a night at most, between 02:00 and 08:00 on the workspace's clock. A plain check comes first: no model is asked while no fact is new since the last good pass, and none when a new fact has no other of its kind about the same person or project. Reading a note again doesn't make its facts new. Nothing starts either while ten proposals wait, while "Pause all" is on, or once an AI limit is used up.

**What is sent.** Up to ten groups of facts, at most about 6,000 tokens. A group has up to six facts of one relation about the member, one person or one project: the name, and of each fact its value, its day and its line. What [contradicting notes](contradicting-notes.md#starting) never sends stays out. Groups without room go the next night.

**What comes back** are only numbers of facts, so no word of a proposal is the model's. A fact is retired only for one that a line of a later day states, and never a habit, a gym or a time away, as there can be several.

**The card.** "Merge “Acme Pty Ltd” into “Acme” in the facts about Ana Ruiz", or "Retire “works at Acme” from the facts about you", with the reason below it, "“I live in Sydney” is no longer so since “I live in Hobart”.", and a link to the note of the one that stays. Several in one night are one card with a checkbox and the reason for each. The buttons are those of any proposed change. Nothing is applied by itself, also when agents are on Auto.

- **Merge** shows the two as one, with the value that stays and a link to each note. When the line with that value goes, the other fact shows again with its own.
- **Retire** puts the fact under "Earlier", as "Not any more" does.
- **Undo** has both facts as before.
- **Dismiss** is a [correction](corrections.md): the same proposal doesn't come back, whichever of the two would go.
- **Changed since.** The card goes when either line changes, when a member answers about either fact, or when the switch is turned off. That is no dismissal.

**Left alone.** Two people or projects are never merged. A fact that the member kept with "Keep", one they took out, one that is over or yet to begin, and all facts in a workspace that has another member or encrypted notes.

**When it fails.** The place that was read up to stays, so the facts go again on the next night, three times at most. The place is the start of the pass and moves together with the proposals being saved. A night that asked the model is a row "Tidy-up of facts" in [AI history](ai-history.md), and counts toward "Monthly token limit" and "Runs a day".

### Possibly out of date

A fact from an older line can stop being true when something else changes. `about` then gives it with [`maybe_outdated`](about.md#facts): since when, and because of what. It is worked out from the lines each time, with no model, and the app doesn't show it.

| After a change of | These may be out of date |
|---|---|
| `lives_in` | `goes_to`, `commutes_by`, `habit_on`, `works_at`, `studies_at` |
| `works_at` | `job`, `commutes_by`, `habit_on` |
| `studies_at` | `commutes_by`, `habit_on` |

- The two are about the same person. The newer line says that something happened ("moved to", "started at", "got a job at", "started studying at"), or gives another value than a line before it: "I live in Hobart" after "I live in Sydney". A first "I live in Hobart" marks nothing. Neither does the same place again: "I live in Sydney, Australia" after "I live in Sydney", or "I moved to Hobart" without a date where that was the last home already.
- The change came after the last line that states the older fact, and after the day that fact began, if it has one. The change is on the day that its line gives, or else on the day the line was written. So a gym written down two days after the move has no mark.
- When several lines give the new home, the first has the date. When there were several changes, the last counts, and an earlier home or job never comes up again once the model saw no reason to ask about the last.
- A line that says only that it was some weeks, months or years ago, such as "I moved to Hobart three years ago" or "last month", marks nothing, as nobody can tell from which day.
- A line with an end, such as "I live in Hobart until March" or "I left my job at Acme", marks nothing. A fact that ended has no mark.
- The mark goes with the newer line, when the member answers "Keep" to "Still true?", and when the model that was asked sees no reason to ask.

### The list

"From your notes" is in four places:

- on a person's page and on that of an organisation or place, as the last section of the side column, on a phone below "About". The rules find nothing about organisations and places yet, so theirs is never there;
- in a project's dialog, under a fold, closed at first, below the last field;
- in Settings, Behaviour, under "About me", with the facts about the member.

A row has a label, the value, and a link with the day the line was written and the note's name: "20 Dec, Lunch with Leo". The link opens the note and scrolls to the line. The "⋯" button has "Open note", which does the same, and "Not right". In a project's dialog with changes, both ways to the note ask "Discard changes?" first.

| Relation | Label | Once it ended |
|---|---|---|
| `lives_in` | Lives in | Lived in |
| `works_at` | Works at | Worked at |
| `job` | Works as | Worked as |
| `studies_at` | Studies at | Studied at |
| `goes_to` | Goes to | Went to |
| `commutes_by` | Gets to work | Got to work |
| `habit_on` | On Tuesdays, with its days | |
| `away` | Away, with its dates | Was away |
| `birthday` | Birthday | |
| `led_by` | Led by | Was led by |
| `due_on` | Due | Was due |
| `status` | Status | |

Facts that ended are under the fold "Earlier", closed at first. One that begins later says from when: "Acme, from 1 Feb". The first 8 rows show, and "Show more" adds 20 each time. Lines that say the same are one row, with the newest line. A fact to which the member answered ["Not any more"](contradicting-notes.md#facts) is under "Earlier" too, with the label for one that ended. When a later line says the same again, that one is a row of its own above.

A fact that only repeats what is typed on the same page isn't listed: a person's company, job or birthday, or a line of "About me" that states the same. One that ended is.

The page doesn't wait for the list. With no facts, or when the server can't be reached and the app has shown none of them since it was opened, there is no heading and no message.

**Not right.** The row goes at once, and "Fact removed" has "Undo". The fact is hidden in the list and in `about`, for everyone in the workspace. It stays hidden after an edit, when another note says the same, and when the line gets a date. For merged records it is hidden for each of them, also after the merge is undone. The note isn't touched. It counts over an answer to "Still true?", also a later "Undo" of that answer. The answer is deleted with the note that the row linked, and then another note that says the same shows again. When the server can't be reached, the row comes back with a message.

Only the member in the app can answer, never a token, an extension, an MCP client or the assistant. Any member may answer about a person or project.

### Undoing

"Undo" after "Not right" brings the fact back for everyone, as it was before, so one that was kept or ended is that again, also when the note was read again or a merge was made or undone meanwhile. After an edit, a note gives no facts until it was read again, two minutes after the last edit. Deleting the note deletes its facts. Archiving it hides them at once, and those of the rules are deleted within a minute or so. Restoring it brings them back if it was edited in the last 90 days.

## Modifiers

| Variant | Effect |
|---|---|
| Several members | Facts about a person or project are for everyone who can read the notes, and what one member takes out is out for all. There are none about "I". No model is asked: "Off because this workspace has other members." |
| Only one member is left | There are still none about "I". |
| End-to-end encrypted notes | There are no facts, and no list. No model is asked: "Off because your notes are encrypted." |
| End-to-end encrypted people | There are no facts about people, and no list. |
| No AI provider, or "Use AI" off | The rules find facts as well, for MCP clients. No model is asked. |
| A local model | No model is asked, as only the member's devices reach it. |
| Merged people or projects | Facts about each are facts about the one that was kept. Undo of the merge gives them back. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Closes the "⋯" menu, and its button has the focus again. |
| Click outside | No effect. | Closes the menu. |
| Navigate away | No effect. | Notes are read in the background. |
| Switch workspace | No effect. | Same. |
| Window hidden or closed | No effect. | Same. |
| Server unreachable | The note is sent, and read, once the server can be reached. | The server goes on with the notes it had not read when it stopped. |
| Signed out | No effect. | No effect. |
| Key unavailable | There are no facts where notes are encrypted. | Same. |
| Changed elsewhere | The note as it is now is read. | What was found in the earlier text is dropped, and the note is read again. |
| Deleted elsewhere | The facts of the note go with it. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Facts from notes need `read:notes`, and the record they are about needs its own scope.

**Encryption.** When notes become encrypted, the server deletes all facts and answers, the questions about them, what the model said of them, and which lines were sent, and runs that were told a fact lose it, as they do with [other records](about.md#interactions-with-other-systems). When it is turned off again, the notes are read as any others, and lines are sent only if they are written from then on.

**Offline and sync.** The server does the reading. Offline, the app shows a list that it had since it was opened, and "Not right" doesn't work.

**Other devices and members.** See Modifiers. A list that is open elsewhere changes when its page is next opened.

**History and undo.** Not in note history. A night that asked the model is a row "Facts in my notes" in [AI history](ai-history.md).

**Containers.** A note counts wherever it is filed.

**Archived and locked state.** An archived note gives no facts, and only those that a model found are kept, hidden, for when it is restored. An archived person or project keeps theirs.

**Workspace folder.** An edit there counts as the member's, whichever program made it.

**Publishing.** Facts and answers are never published.

**Extensions.** People come from the People extension. An extension's token with `read:notes` can ask `about`. The app draws the list in the pages of People and of Organisations and places, and their code never sees it.

**AI and MCP.** Only `about` gives facts, without those that a member took out. Exports have neither facts nor answers: the notes have the lines.

**Notifications and webhooks.** No interaction.

**Preferences.** "Timezone" says which day it is.

## Edge cases

- At most 3 facts of a line and 20 of a note are kept, and an answer looks at the newest 200.
- A note whose reading fails is tried again after 2 minutes, then after twice as long each time, up to a day and a half. The others don't wait for it: a note that failed is read after all that didn't.
- A note that a server without facts saved, as in a roll-back, is read again like any other.
- A person who is added or renamed is found in notes that are read from then on.
- A note that was made more than 90 days ago never gives a fact about "I", even when the member adds a new line to it.
- When this version is installed, the server looks for a second member who left before it: in who last edited each note, and in the last 90 days of changes. If neither names one, it can't tell that workspace from one that always had one member, and a line that the former member wrote can give a fact about the one who stayed, when it was copied into a note of theirs.
- A deleted person or project has no answer, so facts about them are given to nobody. The rows are deleted with the note, or when it is read again. A fact about a project that names a deleted person as its lead is given until then, as the note still says so.
- What something else wrote more than 90 days ago counts as the member's, as the log of changes doesn't go back further.
- When a member and something else both wrote in a note before this version was installed, within 10 minutes of each other, the lines of that time give nothing.
- Text about a person that the member pasted, or shared from another app to the capture box, counts as their line.
- The link finds its line for 3 seconds after the note opened. In a very long note in the source editor, a line far down isn't found, and the note opens at the top.
- A note without a name is "Untitled", and a day's note is "Daily note".
- Two members who take out the same fact at once leave one answer. The "Undo" of either brings it back.
- A line that is moved to another note loses what a model found in it, as it isn't sent again.
- A heading above a line that makes it no statement, such as "Ideas", takes away what a model found in it, also after the heading is gone.
- While a server from before the switch runs beside this one, it drops what a model found in a note that it reads again.
- At most 20 facts that a model found are kept of a note, and 3 of a line.
- Saving a note never waits for the rules. They run without a lock on the note.

## Open questions and verification

- Contract cases: `about/facts-about-a-member-are-only-theirs`, `about/a-runs-line-beside-a-captured-one`, `about/encryption-forgets-the-facts`, `about/a-line-gone-elsewhere-is-no-fact` and `about/a-hidden-fact-stays-hidden` in `crates/aquamarine-contract/tests/cases/about.rs`, `fact-look/sends-a-line-once` in `fact_look.rs`, and `fact-tidy/only-proposes` and `fact-tidy/a-failed-pass-is-tried-three-times` in `fact_tidy.rs`.
- How often a real model is right was not checked.
