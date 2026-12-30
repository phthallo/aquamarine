# Contradicting notes

## Summary

The AI compares what the member wrote lately with older lines of their other notes at night, and suggests a change when two of them contradict each other. The suggestion changes one line of the older note. Each is a [proposed change](proposed-actions.md) in [Needs you](../today/needs-you.md), with a reason and Undo. No note ever changes by itself. The same look asks whether an [old instruction](#old-instructions) or [what a note says about someone](#facts) is still true. It is off by default; the switch "Contradicting notes" is in Settings, Behaviour, under "Memory tidy-ups". Its hint reads "Once a night at most.", or "Once a night at most, about 0.02 each time." with the most a night can cost once the member set a price per million tokens. Its tooltip says what is sent: "Sends lines of your notes that may contradict each other to your model, and suggests what to change. Also asks about old instructions that a newer note contradicts."

The note "Memory" is not part of this, as [memory tidy-ups](memory-tidy-ups.md) cover it.

## The simple case

The note "Car" has the line "- The insurance renews in March". On Monday the member writes "Moved the car insurance to June, renews then every year" in the note "Admin". The next morning Needs you has a card from "AI", "Edit “Car”: “- The insurance renews in June”". It shows the line with "March" struck through and "June" added, "The car insurance moved to June." and a link to "Admin". They press "Apply", and only that line changes.

## The interaction, event by event

### Starting

**When.** Once a night at most, between 02:00 and 08:00 on the workspace's clock. Nothing starts, and no model is asked, when no note that may be read changed since the last look, while three suggestions wait, while "Pause all" is on, or once an AI limit is used up.

**Pairs.** The server picks them without a model. It takes up to 500 lines that the member wrote since the last look, or in the last 30 days for the first one, from the 200 newest notes that changed. It holds them against the lines of their 1,000 newest notes. Two lines of different notes are a pair when they share at least two telling words, one of them in the lines themselves and the others also in the titles, headings and text they stand under. A word is telling when few notes have it. Without a pair no model is asked, unless there is an [old instruction](#old-instructions) or [a fact](#facts) to ask about.

**The call** goes to the member's model, once. The switch, "Use AI", encryption and the number of members are looked at again right before. Each older line goes with its note's title, what it stands under and a day it was there, and with at most two newer passages of up to 300 characters, each with its note's title, date and what it stands under.

**Which text is newer** is settled for each line by [note history](../notes/note-history.md), not by the date of the note. The older line must have been there at a time when the newer words were not in their note yet. Nothing is suggested when history doesn't show that, when the words were in the newer note before and came back, when another note had the same words earlier, or when the newer note is a daily note of an earlier day than the line.

**What is no contradiction.** The model is told to leave out a plan that changed state, two different people or things, two dates of something that repeats, an opinion, a quote, a draft beside a final text, a value that was true at another time where the note says so, and anything it is not sure about.

**Checks.** The server drops an answer unless the quoted words are in one line of the note that was sent for that older line and are newer than it. The new line can't have a word that is in neither text, apart from common ones such as "the". It can't have a number, date or name put together from both either: "3 June" doesn't come from "3 March" and "June". It keeps the links and tags of the old line and gets no others, and it keeps at least half of what the old line is about.

**Never sent.** For both notes of a pair, all that memory tidy-ups [never send](memory-tidy-ups.md#starting): a note that touches a sensitive subject anywhere, text from outside, a note that another app, an extension or a service wrote in, one that the change log doesn't show the member to have made, which is every note older than 90 days, one with a word such as "password" in its title, an archived note, a template, a draft and an agent's memory note. Lines with such a word are left out too, and so are the lines around one, [with the same limits](memory-tidy-ups.md#starting). What the member's own assistant wrote counts as written by the member. There is no mark that keeps a single note from AI.

**Left alone.**

- Every line of a daily note, as it says what was true on its day. A daily note can be the newer text.
- What memory tidy-ups [leave alone](memory-tidy-ups.md#starting): a line that was edited in the last seven days; headings, code, quotes, tables, checkboxes, lines of a longer paragraph and a line with others nested under it; and a line that states a rule or a safety fact, or stands under one.
- A line that is in its note twice, or is over 300 characters.
- A pair whose suggestion was dismissed or undone, until one of its two texts changes, also when the run was deleted in [AI history](ai-history.md).

At most three suggestions wait at once.

### The card

It is the card of [memory tidy-ups](memory-tidy-ups.md#the-card). A single one is titled "Edit “Car”: “<the new line>”", with a line over 80 characters cut. More are one card, "Edit 2 lines", each with a checkbox. The title of a single one and each reason end with the nearest heading and the nearest text above the line, where it has them, and the reason also names the note: "(in “Car”, under “Costs”)". Under it is the whole line, with what goes struck through and what comes in marked, then what changed in one short sentence, with a link to the newer note. For a published note the reason then says "“Car” is published.". "Why?" says which setting it comes from. The margin of the open note doesn't show it.

### Finishing

- **Accept** changes that line. Every other character of the note stays, and the newer note is not changed.
- **Undo** puts the note back, as for any change to a note.
- **Dismiss** leaves the pair alone until one of its two texts changes: the older line, or what the newer note says. Only words written in the newer note after the suggestion can bring it back. Undo of a dismiss puts the suggestion back, unless three others wait: "Three changes to contradicting notes already wait."
- **Changed since.** The suggestion goes when Needs you is opened after the line changed, stands under another heading or text, has something nested under it or became part of a rule, after anything in the newer note changed, or after either note was renamed. It also goes when the older note was published since. One accepted from a window that still showed it is refused: "This note changed after the update read it." When the older line still says the same, the next look compares it with the newer note again. When a note was edited while the model was asked, or the switch was turned off meanwhile, nothing is suggested, and the two texts are compared again only once the newer one changes.

### Old instructions

"Instructions" in Settings reach the model as orders, without dates, so one that stopped being true is still followed. The instruction "Keep Fridays free" is four months old. Last week the member wrote "Started the Friday shift at the library, every week" in the note "Library". The next morning Needs you has a card "Still true? “Keep Fridays free”", with "You work at the library on Fridays now.", a link to "Library", and the buttons "Keep" and "Remove", in that order and neither of them filled. The title has the whole line, however long. The instruction only goes when the member presses "Remove".

- **Until the member answers**, the instruction is followed as before, and nothing sent to a model says how old it is, apart from this look. No answer means that it stays.
- **Remove** takes out that line with its line break. Every other character stays. A line then says "Removed “Keep Fridays free”" with "Undo", beside the timeline, in the full list and on the phone, and "Undo" has the focus unless another card takes it. **Undo** puts it back in its place, which counts as "Keep". It is refused once the instructions were edited: "This was edited after the change, so undo would lose that edit." When it was the only line, the default instructions apply, as after clearing the field.
- **Keep** leaves the line, and counts as confirming it that day. Undo of it brings the question back. The line isn't asked about again until its words change or, 90 days later, another note contradicts it.
- **Changed since.** After any change to the instructions, or to the note's text or title, the question goes when Needs you is opened. "Remove" from a window that still showed it is refused: "Your instructions or the note changed since this was asked."

**Which lines.** A line whose words were saved or kept at least 90 days ago. Lines that were there when this came count from that day. Moving a line, or changing its case, spaces or list mark, keeps its date. Only what was written lately is held against it: since the last look, or in the week before it for a line that just turned 90 days old. The default instructions and those of an [agent](../settings/members.md) are not looked at.

**One at a time.** Instructions belong to the person and apply in all their workspaces, so one question waits at most, in any of them, about an instruction or [a fact](#facts). It is only in the workspace whose note it cites, and an answer there settles it in all.

**Never sent and never asked about.** The server recognises these lines by their words, mostly English ones, with a few in German, French, Spanish, Dutch and Italian. So a line in unusual words can still be sent and asked about. The model is also told never to pick one of them, and to pick nothing when it isn't sure. Nothing is removed unless the member presses "Remove".

- A line on health, an allergy, a diet, safety, money, privacy, who the member is, a secret or [another sensitive subject](questions-about-you.md).
- A line on what the AI deletes, clears, sends, tells others, shares or has to ask before, such as "Check with me before booking" or "Only suggest changes".
- A ban, such as "Never book meetings before 10", "No meetings on Fridays" or "Hands off my calendar", as it may be what the AI must never do. What the member says they never do themselves is a habit and can be asked about: "I never work on Fridays". One with "you", or on eating, drinking or taking something, is left out again.
- A line under a heading or text that has any of these words, and one in a script other than Latin.
- The lines after one that has any of these words and starts its paragraph or has one or two words, up to a blank line or a heading, in a list as in plain text. One further down a list leaves out only itself. One that stands alone without a full stop, such as "Things to avoid", also leaves out the next paragraph or list of two or more lines. After a lead such as "Never:", "**Never**" or "My allergies" it is all up to the next lead or heading, and after a line with "these", "following" or "below" all up to the next heading. An ordinary line among them is left out too.
- A line there twice, one of fewer than three words or over 300 characters, and part of a longer text. Lines right below each other count as one text unless each starts with a capital letter and the one before it ends what it says.

It goes with the one call of the night, after the pairs of notes, and only where they leave room. While three suggestions for notes wait there is no look, so no question either.

### Facts

The note "Week" from May has the line "My gym is the one in Newtown". In December the member writes "I moved to Hobart on 20 December" in the note "Moving house". The gym is then [possibly out of date](facts.md#possibly-out-of-date), though the two lines share no word. The next morning Needs you has a card "Still true? “My gym is the one in Newtown”", with "You moved to Hobart on 20 December.", a link to "Moving house", which opens that note at the sentence, and the buttons "Keep" and "Not any more", in that order and neither of them filled. The title has the whole line.

- **Keep** settles it. The fact is no longer marked as possibly out of date, and is never asked about again. A line then says "Kept “My gym is the one in Newtown”" with "Undo", which brings the question back.
- **Not any more** ends the fact. It moves under "Earlier" in ["From your notes"](facts.md#the-list), and `about` gives it as earlier. No note is changed. A line then says "Not any more: “My gym is the one in Newtown”" with "Undo", after which the fact is as before, and isn't asked about again. When a later line says the same, that line counts anew.
- **No answer.** The card goes after seven days and never comes back. The fact keeps its mark for the assistant.
- **Changed since.** The card goes once either line, or the newer note's title, was changed, either note was archived, deleted, or got something that is [never sent](#starting), the fact was taken out with "Not right", or a newer line says it again. An edit elsewhere in the notes leaves it. A button pressed in a window that still showed it changes nothing: "This note changed after the update read it." One that went isn't asked about again either.

**The text** says what the newer line does. With a date it is "You moved to Hobart on 20 December.", "Ana Ruiz started at Acme in March." or "You started studying at Leeds University on 1 December.". Without one, or when the line only says how things are, it names the day it was written: "You live in Hobart, says your note from 20 December."

**Which facts.** Those about the member and about people that have the mark, the newest change first, where both lines may be sent. At most three go with the call of the night, after the pairs of notes and before the instructions, each as its line and the newer one, with the titles and dates of their notes. The model only says which are likely no longer true, with a quote that has to be in the newer line. One that it leaves out loses its mark, and one with another quote keeps it and is not asked about. The older line can be in a daily note too. Each fact is sent once for each change. When several are doubtful, the next one is asked about on a later night, without another call.

**Never asked twice.** Not when the member was asked about the fact before, in any note that states it, also when the run was deleted in AI history, or the note it was asked about was deleted and another one states the fact. A line that a suggested change of a note was about, waiting or decided, isn't asked about as a fact, and one that was asked about as a fact gets no suggested change until its text changes. The same goes for an instruction that states the same fact. When a line fits both on one night, as two lines about one person mostly do because they share the name, it goes as a pair of notes, and as a fact at the next look.

## Modifiers

| Variant | Effect |
|---|---|
| "Contradicting notes" or "Use AI" off | Nothing is looked at. Suggestions that wait go, which is no dismissal. |
| Workspace with more members | Off: "Off because this workspace has other members." |
| End-to-end encrypted notes | Off, as the server can't read them: "Off because your notes are encrypted." |
| A local model | Nothing is looked at, as only the member's devices reach it. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. |
| Click outside | No effect. | No effect. |
| Navigate away | The suggestions wait. | The change is saved. |
| Switch workspace | They wait in their workspace. | The change is saved. |
| Window hidden or closed | No effect. | The change is saved. |
| Server unreachable | The card stays. | The change fails with a notice and still waits. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Cannot happen: there are no suggestions where notes are encrypted. | Same. |
| Changed elsewhere | The suggestion goes. | It is refused, as above. |
| Deleted elsewhere | With either note archived or deleted, the suggestion goes. | It is refused, as above. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Each member's own choice, with their own model and key. Tokens with scopes and MCP clients don't see the suggestions. A full access token can do what the member can: read the questions and suggestions, answer them and undo that.

**Encryption.** When notes become encrypted, waiting suggestions and questions go, and the server clears what they were made from ([privacy model](../../privacy-model.md)).

**Offline and sync.** The server does the looking. Deciding needs the server.

**Other devices and members.** The card goes on every device once it is decided.

**History and undo.** A night that asked the model is a row "Contradicting notes" in [AI history](ai-history.md). A question about an instruction or a fact is a row of its own with that name. It is not in [Working now](../today/working-now.md).

**Containers.** A note counts wherever it is filed.

**Archived and locked state.** An archived note is not looked at.

**Workspace folder.** An edit there counts as any other.

**Publishing.** Published notes are read and can get a suggestion, which says that the note is published. The public page is a copy, so it shows the change once the member publishes the note again ([publishing](../../publishing.md)).

**Extensions.** No interaction. The contradiction check of the [notes agents](notes-agents.md) is another feature, which uses no model.

**AI and MCP.** This is a job of its own, no workflow.

**Notifications and webhooks.** No notification is sent.

**Preferences.** A night that asks the model counts toward "Monthly token limit" and "Runs a day", apart from memory tidy-ups. When a limit has no room for all nightly looks, the one whose last night is longest ago goes first. It sends at most about 6,000 tokens and gets at most 2,000 back.

## Edge cases

- When the model fails, it is asked again on the third night after, or on the next one when the member changes the provider, and reads the same notes again. A first look that failed reads the last 30 days before the new one.
- An instruction needs only one telling word in common with the new line. A night on which nothing else would be asked can so ask the model about an instruction alone.
- What was written while an instruction was younger than 90 days, more than a week before the look at which it turned that old, is not held against it. Nor is what was written while another question waited.
- An app from before the questions about facts titles their card "Mark “My gym is the one in Newtown” as no longer true", with the buttons "Accept" and "Dismiss". The Android widget has that title too.
- An app from before this feature titles the card "Remove “Keep Fridays free” from your instructions", with the reason and the buttons "Accept" and "Dismiss".
- Pairs that don't fit in one message are not read on a later night unless one of their texts changes again.
- A line that turns a week old is compared with what was written since, at the next look.
- A contradiction in words that the older line doesn't share is not found.
- Note history keeps at most one version in ten minutes. A line added within ten minutes after another edit may not count as new.
- When an old statement is only corrected, such as a typing mistake, history shows it as new.
- Rules, safety facts and the names of months and days are known by English words only.

## Open questions and verification

- How often a real model is right was not checked.
- Contract cases: `crates/aquamarine-contract/tests/cases/note_conflicts.rs`, `old_instructions.rs` and `fact_doubts.rs`.
