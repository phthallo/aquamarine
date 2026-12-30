# Corrections

## Summary

When the member dismisses, undoes or changes something that the assistant proposed, that is a correction. It is kept for the member, and every surface checks it before the next proposal: [note suggestions](note-suggestions.md), agents and [workflows](../workflows.md), the chat, [capture](../shell/quick-capture.md), [facts](facts.md), and suggestions of [MCP clients](proposed-actions.md). The same thing is not proposed again, in other words neither. Settings, Behaviour lists the corrections below "About me", each with "Remove".

## The simple case

A note says "Call Sam about the lease". The app suggests a task, and the member dismisses it. At night an agent reads the note and would propose "Call Sam re: lease". It is left out, and the agent's answer ends "Left out 1 suggestion that you refused before."

## The interaction, event by event

### Starting

| The member | What is refused |
|---|---|
| dismisses a suggestion in a note, or a proposed change | The task, event, note, person or change, as it was proposed |
| presses "Undo" on a change that was accepted or saved by itself | The same |
| changes a proposed task, event or record before accepting it | Each value they replaced, for that record, and nothing else |
| says "Not right" about a [fact](facts.md#the-list) | The value, for that person or project |

These are no corrections: an Undo that the app makes by itself, or that another member makes; a change that goes because its note changed or its switch was turned off; the answers "Keep" and "Not any more" to ["Still true?"](contradicting-notes.md#facts); Undo of a [left-off item](proposed-actions.md) that the member added, which waits in its list again; a dismissed [move of one date](proposed-actions.md) of a repeating event, as its two halves say nothing alone; the words that the member changed in a message before sending it; and a dismissed step of a routine, as the next run is another one.

### Checking

- **The same thing.** In its own note, a task or event is the same while it says the same, by the rules of [dismissed suggestions](note-suggestions.md): words fixed, added, left out or in another order. Anywhere else, only the order, small words such as "the", plurals, accents and one word in five may differ. So "Call Sam" refused says nothing about "Call Sam about the lease". Another day or time, another person or another action is another thing. A person or a new note is the same by the whole name. Another new record, such as a gift, is the same by its name, its days and the records it names. A change of a record is the same when it sets only values that were refused for it, or all of those that were refused together.
- **Something new in a connected service.** A dismissed change about a message, an issue or a mail says nothing about another one, nor about [something new](../workflows.md) in the same one, even with the same title. A [rule](#a-rule) does.
- **Only that thing.** A correction about one task says nothing about others like it, unless it is made a [rule](#a-rule).
- **What the member asks for is done.** In the chat and in capture, a proposal goes ahead when the member's own message names it, also when they refused it before. Where the words don't name it, the assistant may make the call again if that is what the person asked for. A workflow's fixed step is the member's own choice and is never left out.
- **Left out.** The app shows nothing for it. The answer of the run ends with how many it left out. An MCP client is told "The person doesn't want this suggestion, so don't make it again.", without what was refused or when.

### A rule

When three corrections agree, [Questions about you](questions-about-you.md) asks once whether to make it a rule, in place of that day's question. The question has the rule in full, with "Yes" and "No":

| Three times | Question |
|---|---|
| The same task or event, on different days | Never suggest the task “Water the ferns” again? |
| Different changes of one record | Never suggest a change to the task “Dentist” again? |
| One value for different records | Never suggest the project “Garden” for tasks again? |

"Yes" keeps the rule. "No" is final for that rule, and so is a dismissal, or a question left until it goes. "Undo" has the question wait again. No question is asked about a value that is one record's own, such as a title, a text or a day, or about a sensitive subject. No model words it.

### The list

"Corrections (12)" is a fold in Settings, Behaviour, below "About me", closed at first, with their number. In it are the rules first and then the newest. A row says what was refused, and "Rule" or the day. Its ✕, "Remove", asks first, and then it can be suggested again. A rule that was removed is not asked about again. Eight rows show at a time. With none there is no fold and no text.

A correction from a note is also in that note's … menu, Suggestions, History, with "Show again".

### Undoing

Undo of a dismissal takes the correction back, and so do "Show again" and Undo of "Not right".

## Modifiers

| Variant | Effect |
|---|---|
| Several members | Each has their own. Nobody sees that another member refused anything. |
| A token | Sees none, but for one with `read:notes`: what the member did with the suggestions of a note, without what is about a change of the assistant's. |
| End-to-end encrypted notes | A correction about a note's words is sealed by the device that made it, and each device leaves out a new change to an encrypted note itself. The server keeps those about tasks and other records that are not encrypted. There are no questions about rules. |
| A run that read encrypted data | Its changes leave no correction on the server. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Closes the question "Remove …?". |
| Click outside | No effect. | Same. |
| Navigate away | No effect. | Same. |
| Switch workspace | Corrections are of one workspace. | Same. |
| Window hidden or closed | No effect. | No effect. |
| Server unreachable | There is no list. | "Remove" fails with a notice, and the row stays. |
| Signed out | No effect. | No effect. |
| Key unavailable | A sealed row reads "Encrypted". | Same. |
| Changed elsewhere | The list is read when it opens. | A row that is gone already can't be removed. |
| Deleted elsewhere | A correction goes with the record it is about, and one from a note with the note. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Encryption.** When notes become encrypted, the server deletes the corrections that are on no note, and the device seals the others. When another collection becomes encrypted, those about its records are deleted.

**History and undo.** Deleting a run in [AI history](ai-history.md) keeps its corrections.

**AI and MCP.** The model is told only that a proposal was refused before, not what else was.

**Preferences.** Corrections don't count toward how often suggestions of a kind are taken, which moves [Auto](note-suggestions.md#autonomy).

## Edge cases

- At most 1,000 corrections about no note are kept, and the oldest go first. Rules stay.
- Merged records count as the one that was kept.
- Of a text over 500 characters the start is kept, with a digest that tells whether another is the same.
- A browser task's results are not checked.
- Memory tidy-ups and contradicting notes also keep their own marks of the lines they asked about.
- In a workspace with encrypted notes, a run's answer doesn't count what a device left out.

## Open questions and verification

- Contract cases: `corrections/*` in `crates/aquamarine-contract/tests/cases/corrections.rs`. What counts as the same: `clients/app/test/suggest_subject.test.ts`, which runs the shared rules.
