# Memory tidy-ups

## Summary

The AI looks over the member's note titled "Memory" at night and suggests what to take out or change: a line that repeats another one, and a line that a newer note contradicts. In the same night it looks over the [facts from their notes](facts.md#tidy-up) and suggests to merge two that say the same, or to mark one as no longer true that a newer one replaced, also when there is no "Memory" note. Each suggestion is a [proposed change](proposed-actions.md) in [Needs you](../today/needs-you.md), with a reason and Undo. The note never changes by itself. It is off by default; the switch "Memory tidy-ups" is in Settings, Behaviour, under "Questions about you". Its hint reads "Sends lines of your notes and facts from them to your model. Once a night at most.", or "…, about 0.04 each time." with the most a night can cost once the member set a price per million tokens. Its tooltip says more of what is sent: "Sends lines of your Memory note and of your newer notes, and facts from your notes about you, people and projects, to your model, and suggests what to change."

## The simple case

The "Memory" note has the line "- Works at Acme as a designer". On Monday the member writes "First week at Globex, I left Acme for good." in the note "First week". The next morning Needs you has a card from "AI", "Edit “Memory”: “- Works at Globex as a designer”". It shows the line with "Acme" struck through and "Globex" added, "You moved to Globex." and a link to "First week". They press "Apply", and only that line changes.

## The interaction, event by event

### Starting

**When.** Once a night at most, between 02:00 and 08:00 on the workspace's clock. Nothing starts, and no model is asked, while "Pause all" is on, or once an AI limit is used up. The note is left out when neither it nor any note that may be read changed since the last look, and while five suggestions for it wait. The facts are left out as [their own page](facts.md#tidy-up) says.

**Repeated lines** need no model. Lines are compared without case, list marks and spaces around them, and the last copy is suggested for removal. Copies count only as items of one list under the same item, with nothing else between them, not even a blank line. So the same fact about two people stays, however their names are written. A copy that states a rule or a safety fact that the rest of the note doesn't state in the same way stays.

**Contradicted lines** need the member's model, which is asked once, after the repeated lines are saved. The switch, "Use AI", encryption and the number of members are looked at again right before. The server searches the up to 200 newest notes that changed since the last look, or since the line was written when that is later, and sends each line with its headings, the nearest text above it or its list, and the passages that share words with it, at most two notes a line. A suggestion holds only when the server finds that the note was sent for that line, that the quoted words are in it, and that they were written after the line. A daily note of an earlier day than the line never counts. The suggestion rewords the line, or takes it out when nothing true is left of it.

**Never sent.** A note that anywhere, in its title or on any line, touches a sensitive subject, by the list of words that [questions about you](questions-about-you.md) use; one marked as text from outside, such as a clip; one that another app, an extension or a service wrote in (a script with a full access token counts as the member); one that the change log doesn't show the member to have made, which is every note older than the 90 days that the log goes back; one with a word such as "password", "code" or "key" in its title; an archived note, a template, a draft and an agent's memory note. Lines with such a word are left out too, and so are what stands under such a heading, text or item, the rest of its paragraph or table, and the paragraph right after it. A secret with no such word near it can still be sent: in a second paragraph after the word, or in the next item of the same list, such as "gate 5512" below "Door codes" at the same level. There is no mark that keeps a single note from AI.

**Left alone.**

- A line that was edited in the last seven days. [Note history](../notes/note-history.md) keeps earlier texts of the note, not a date for each line. A line that those texts don't show to be a week old counts as new.
- Headings, code, quotes, tables, checkboxes, lines of a paragraph that has more than one, and a line with others nested under it.
- A line that states a rule or a safety fact, such as "Never" or an allergy. So is one that stands under a heading, text or item that does so, starts with "always", or has "avoid", "not", "no", "never", "don't", "must", "only", "rule", "limits" or "boundaries" anywhere, and one right after such an item or text. The model is not shown it.
- A line whose suggestion was dismissed or undone, until the line changes, also when the run was deleted in [AI history](ai-history.md).

At most five suggestions for the note wait at once. Those about facts don't count toward them.

**Facts.** What is sent of them, and what is suggested, is in [Tidy up](facts.md#tidy-up). They go in a request of their own, after the one about the note.

### The card

All suggestions of one night for the note are one card, and those about facts are another. A single one is titled "Edit “Memory”: “<the new line>”" or "Remove “<the line>” from “Memory”", with a line over 80 characters cut; more are titled "Check 2 changes to Memory", each with a checkbox. The title of a single one and each reason end with the nearest heading and the nearest text above the line, where it has them: "(under “House rules”)". That shows a rule that the words above miss. Under it is the whole line, with what goes struck through and what comes in marked, then the reason. For a repeated line that is "Same as an earlier line here". For a contradicted line it is what changed in one short sentence, with a link to the newer note. "Why?" says which setting it comes from. The margin of the open "Memory" note doesn't show them.

### Finishing

- **Accept** changes that line or takes it out with its line break. Every other character of the note stays.
- **Undo** puts the note back, as for any change to a note.
- **Dismiss** leaves the line alone until it changes. Undo of a dismiss puts the suggestion back, unless five others wait: "Five changes to your Memory note already wait."
- **Changed since.** When the line changed, stands under another heading or text, has something nested under it or became part of a rule, or when anything in the newer note changed, the suggestion goes when Needs you is opened. One accepted from a window that still showed it is refused: "This note changed after the update read it." A repeated line can come again on another night. A contradicted one comes again only once the newer note changes again, as that note counts as read. The same holds when the "Memory" note was edited while the model was asked, or the switch was off in between.

## Modifiers

| Variant | Effect |
|---|---|
| "Memory tidy-ups" or "Use AI" off | Nothing is looked at. Suggestions that wait go, which is no dismissal. |
| Workspace with more members | Off, as such a workspace has no "Memory" note: "Off because this workspace has other members." |
| End-to-end encrypted notes | Off, as the server can't read the note: "Off because your notes are encrypted." |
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
| Deleted elsewhere | With the "Memory" note or the newer note archived or deleted, the suggestion goes. | It is refused, as above. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Each member's own choice, with their own model and key. Tokens and MCP clients don't see the suggestions.

**Encryption.** When notes become encrypted, waiting suggestions go, and the server clears what they were made from ([privacy model](../../privacy-model.md)).

**Offline and sync.** The server does the looking. Deciding needs the server.

**Other devices and members.** The card goes on every device once it is decided.

**History and undo.** A night that asked the model or suggested something is a row "Memory tidy-up" in [AI history](ai-history.md), and one for the facts "Tidy-up of facts". It is not in [Working now](../today/working-now.md).

**Containers.** The "Memory" note counts wherever it is filed.

**Archived and locked state.** An archived "Memory" note is not looked at.

**Workspace folder.** An edit there counts as any other.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** [Workflow](../workflows.md) runs still can't change the "Memory" note. This is a job of its own.

**Notifications and webhooks.** No notification is sent.

**Preferences.** A night that asks the model counts toward "Monthly token limit" and "Runs a day". It makes at most two requests, one about the note and one about facts, and each sends at most about 6,000 tokens and gets at most 2,000 back.

## Edge cases

- When the model fails, repeated lines are still suggested. The model is asked again on the third night after, or on the next one when the member changes the provider, and reads the same notes again.
- Passages that don't fit in one message are not read on a later night unless their note changes again.
- A line that turns a week old is compared with the notes written since, at the next look.
- A newer note that shares no word with a line is not found.
- Rules and safety facts are known by English words only.
- An app from before this feature shows a removal by its title only, which names the line and what it stands under.

## Open questions and verification

- How often a real model is right was not checked.
- Contract cases: `crates/aquamarine-contract/tests/cases/memory_tidy.rs` and `fact_tidy.rs`.
