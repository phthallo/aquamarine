# Questions about you

## Summary

The AI asks the member one question about their life, work or collections by itself, such as "Who is the Kitchen redo for?", at most once a day. It shows in [Needs you](../today/needs-you.md) as any other question, and nowhere else. The answer is saved where it belongs, with Undo, and starts no run. It is on for a member who has "Use AI" on and a model; the switch "Questions about you" is in Settings, Behaviour, under "Aquamarine asks about".

Questions that a job in hand needs, those of an AI conversation or a workflow, are not these. The question takes a place in [the limit](../today/asks-by-itself.md) on all that asks by itself.

## The simple case

The member wrote about the project "Kitchen redo" in two notes, and the project has no note of its own. The next morning Needs you shows "AI asks", "Who is the Kitchen redo for?", the buttons "For my parents" and "For the two of us", "Reply" and "Dismiss". They press "For my parents". The project gets a note with that line, and "Saved to Kitchen redo" with "Undo" takes the card's place.

## The interaction, event by event

### Starting

**When.** The server looks once a day for each member, from 09:00 to 20:00 on the workspace's clock. It asks nothing in a member's first 24 hours, before they have five notes changed in the last 30 days, while "Pause all" is on, or once an AI limit is used up. A question sends no notification.

**Pace.** At most one a day and three in seven days, and none while one waits or while the limit on [all that asks by itself](../today/asks-by-itself.md) is reached. After a question that was left until it went come at least three days without one. Two dismissals in a row stop the questions for a week, and each further pair doubles that, up to 8 weeks. An answer ends the count. While they are stopped, the switch is off with "Paused until Friday 8 January, after 2 dismissals", and turning it on starts them again. A member of several workspaces has one pace for all of them.

**What about.** The server first picks up to five things that the member's own recent notes mention, in at least two notes each, and that have a gap. Those in the most notes come first, and tasks and events that repeat come after everything else:

| Thing | Gap | Where the answer goes |
|---|---|---|
| A person of the People extension | "How you met", "What they are to you" and the notes are all empty | "How you met" |
| A place of the "Orgs and places" extension | No notes | Its notes |
| A project | No note, or an empty one. One without a note is left out while another note has its name. | The project's note, made when missing |
| An empty note | Its text | The note |
| A task or event of the member's own that repeats | | The member's "Memory" note |

With none, no model is asked. Otherwise the member's model is asked once: it chooses one of them and words the question, with two to four answers when those are the likely ones. It can also find nothing worth asking. "Yes", "No", "Other", "Not sure" and one that touches a sensitive subject are never among the answers.

**Rules.** When three [corrections](corrections.md#a-rule) agree, the day's question is whether to make them a rule: "Never suggest the task “Water the ferns” again, on any day?", with "Yes" and "No". No model is asked, so it counts toward no AI limit. The card says "Saved", with "Undo". Another answer than yes or no is refused: "Answer yes or no".

**Never asked.** Something that the "Memory" note, "About me" or the AI instructions name; a person or project that a note [states a fact](facts.md) about; something asked about before, answered or dismissed, also when the member deleted the run; and the same question in other words. Something named in a note of the workspace that anywhere, in its title or on any line, touches health, money, religion, politics, sexuality, conflict, death, a password or something told in confidence. That is any note, also one that somebody else wrote or changed, an old one or a clip, and its text is not sent. The server knows those by a list of words, mostly English with some in other languages, Japanese included. The list is a partial guard: a note that uses other words gets past it. The model is told the subjects too, but sees only the lines it is sent. Quoted lines, lines with a web address, clips, notes that another member, a connected service, an extension or an MCP client changed, and records from outside are never a reason to ask. Neither is a note, or a task or event that repeats, that the change log doesn't show the member to have made, which is every one older than the 90 days that the log goes back.

**Never sent.** A line that looks like it holds a secret, from a note, the "Memory" note or "About me": 12 or more digits in a row, also with spaces or hyphens between them, but not those of the id in a link to a record, or "password", "passcode", "passphrase", "pw", "pin", "login", "secret", "key", "token" or "code", also in the plural, with a colon or "=" after it. Of the "Memory" note and "About me", every line with one of these words is left out, also without a colon, or with "パスワード" or "暗証番号", and so is the next line when the word ends its line. A secret written in another way is not recognised.

### The card

It is the card of a question that a workflow asked. A typed answer goes in Today's write box ([Needs you](../today/needs-you.md#reply)). The name of what it is about is a link in the question, or on a line "About <name>" when the question doesn't name it. In a workspace with more members, a question whose answer goes on a record has the line "Everyone here can read your answer.", on the card and over the box.

### Finishing

- **An answer** is added at the end, as the member wrote it: as a paragraph, or in the "Memory" note as "- Evening swim: The quiet". Nothing that is there is changed or cut. "Saved to <place>" with "Undo" shows until Today is left. No other question follows it.
- **Undo** takes the line out again, and a note that was made for it, and the question waits as before. When the line was edited meanwhile: "The answer was edited since, so change it where it is."
- **No room.** When the "Memory" note would pass 2,000 characters, the most that goes whole with every request, or "About me" its limit, the card says "Not saved. Your Memory note is full." with "Open it", and so does the line over the box. "Reply" has the answer, on every device, until the question goes.
- **The question went meanwhile.** When what is typed was not saved and the question goes, the box and the card keep the words and the reason, "This question no longer waits for an answer." or what the server said to "Send", and the card has "Discard" in place of its other buttons. It counts in Needs you on this device only.
- **Dismiss** is as for any question. One left for seven days goes and counts as dismissed, also one whose answer had no room.

## Modifiers

| Variant | Effect |
|---|---|
| "Questions about you" or "Use AI" off | No question. One that waits goes, which is no dismissal, so it can come again. |
| Workspace with more members | Each member has their own questions from their own notes, which nobody else sees. There is no "Memory" note, so an answer about the member goes in their "About me". |
| End-to-end encrypted notes | Off, as the server can't read what the member wrote already. The switch says "Off because your notes are encrypted." |
| Another encrypted collection | Its records are not asked about. |
| A local model | No question, as only the member's devices reach it. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Gives the box back to the note. "Reply" turns it to the question again, with the words. |
| Click outside | No effect. | No effect. |
| Navigate away | The question waits. | The box has the question and the words on the way back. |
| Switch workspace | The question waits in its workspace. | Same. |
| Window hidden or closed | No effect. | What was typed is lost. |
| Server unreachable | The card stays. | The answer stays in the box, with the reason over it. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Cannot happen: there are no questions where notes are encrypted. | Same. |
| Changed elsewhere | Answered on another device, the card goes. | The card stays with the words. A second answer is refused: "This question was already answered or dismissed." |
| Deleted elsewhere | The question goes with its record, also with an archived one, which is no dismissal. One merged into another is asked about as that one. | The card stays with the words. The answer is refused: "What this was about was deleted." |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Encryption.** When any collection becomes encrypted, the server clears the words of all questions and answers and keeps only the ids of what was asked about ([privacy model](../../privacy-model.md)).

**History and undo.** Each time the model was asked is a row "A question about you" in [AI history](ai-history.md), with the question, "Nothing to ask today." or what failed. It can't be answered there. It is not in [Working now](../today/working-now.md).

**Extensions.** A tracker's daily question, which the member turned on, keeps its own pace: neither kind hides or delays the other. Personal's questions count in the same limit.

**Preferences.** The model's calls count toward "Monthly token limit" and "Runs a day" ([workflows](../workflows.md)). A call sends at most about 9,000 characters and gets at most 600 tokens back.

## Edge cases

- Names are found in any script. Where a script has no spaces between words, such as Japanese, a name counts inside other text.
- A name that is also a common English word, such as Will or Rose, counts only with its capital letter and not at the start of a line or sentence.
- A project named with one word that starts with a capital letter, such as Home, counts only where the notes write it as the project does: "home" is not the project.
- When an answer is undone after a newer question came, both wait.
- An older app answers in a new conversation. That counts as an answer, but saves nothing on the record.

## Open questions and verification

- How good a real model's questions are was not checked.
- Contract cases: `crates/aquamarine-contract/tests/cases/member_questions.rs`. The longer pauses, the member's own day and the size of the message: the unit tests in `src/routes/ai/member_questions.rs`. The card: `clients/app/test/needs_you.test.tsx`.
