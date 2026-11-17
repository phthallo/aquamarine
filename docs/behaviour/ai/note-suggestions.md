# Note suggestions

## Summary

While the user writes a note, the app sends the paragraphs that changed to the server, which proposes records the text describes: a task, an event, a note, a person or a link. Each proposal names the words it came from, the fields it would fill, and the fields the text does not state, which stay blank for the user to fill. Nothing is created until the user accepts a proposal, unless the user set that kind to Auto. Accepting creates the record through the normal routes. The server keeps no proposals ([proposed actions](proposed-actions.md) are a separate feature of the AI bar).

## The simple case

The user types "Call Sam about the lease". The server answers with a task over the whole sentence, titled "Call Sam about the lease", with the due date blank and the label "task · due ___", and a person "Sam" over the name. The editor underlines the words with a dashed, lighter line. Underlined words are left out of the browser's spell check, so a name has one underline, not two. The plan label after the paragraph reads "task · add due date": the app shows each ___ in the server's label as "add" and the missing field. Clicking the underline opens a menu with "Create task…" and "Add to People".

The plan label is shown while the caret is in the paragraph. Each part names one underline, for example "event · Fri · add time" for "on friday", or "link Ada Lovelace". A day inside the AI's task or event is named once, by the AI's part. Clicking a task or event part opens the same card as "Create task…" or "Create event…" on its underline, with When or Due already open for input when the part says "add" a day, time or date. Clicking any other part opens the underline's menu. The label is hidden from screen readers; Alt+Enter on the underline opens the same menu.

Where the plan label and the lines after a paragraph ("checking…", "Added automatically · Undo", "Added 3 tasks · Undo") appear depends on the width of the editor's pane, not the window:
- 1,000 pixels or wider, which leaves at least 180 pixels beside the 720-pixel page: in the empty margin to the left of the text, right-aligned against it and level with the paragraph's first line, one under another when a paragraph has several. They move with the paragraph when it scrolls or reflows, and the text column keeps its width.
- Narrower, including phones: inline after the paragraph's text.

They work the same in both places, in the rich and the source editor.

## The interaction, event by event

### Starting

AI must be on and a provider chosen ([models and servers](models-and-servers.md)). "Check with AI" in Settings > AI must also be on. It is per device and separate from "Suggestions while writing". It is disabled when Use AI is off.

The app sends changed paragraphs at settle points: Enter, the end of a sentence, or a 4-second pause. The pause counts only when no match is still being typed at the caret. Dictation is not built, so it has no settle point.

A paragraph is not sent when:
- it was already there when the note opened;
- its text was already answered (answers are kept on the device by the paragraph's text);
- it is under 12 characters, or under 3 when it sits under other lines (see below);
- it is a line ending in ":" with lines under it, which is read only as context for them;
- it is a checked item ("- [x] call Sam") or a struck-out line ("~~call Sam~~"). These get no underlines from the device either, and the server proposes nothing for them.

The app sends at most 8 paragraphs of at most 2,000 characters, closest to the caret first, with the matches it already shows. A match on a collection entry that also goes as a candidate is left out of those, so the server can answer that the words are that entry.

The app also sends up to 20 candidate records: up to 10 entries from the user's content collections whose name appears in the paragraphs (People entries as kind "person", others as kind "record" with their collection's name, such as "Recipes"), then open tasks and events on the device within 14 days of a day named in the paragraphs, plus records sharing title words. Entries of a collection that is encrypted while notes are not are never sent. The server can then answer that a suggestion is the same thing as a candidate (`same_as`, with a likelihood), and give suggestions about the same thing a shared `group`.

### The lines above and the note's day

A paragraph is read with the lines it sits under:
- the headings above it, nearest last;
- a line ending in ":" right above it, or above the list or lines it starts. A blank line ends it;
- for a nested bullet, the bullets it is nested in.

These go with the paragraph as its context, at most 300 characters, keeping the nearest lines when there are more. The model reads them but quotes only the paragraph. The same text under other lines is a different paragraph, so it is asked again.

Under "next week i need to:", "pay rent" is a task due next week (its Monday), and "call the landlord friday" is due Friday of next week. The device's own date underlines follow the same rule. The line ending in ":" gets no task or event of its own while lines sit under it.

Relative dates are read from the note's own day when it has one: a daily note's date title, else a `date:` in its properties. In the daily note for Tuesday 10 November, "tomorrow" is 11 November whatever day it is now. The app sends that day as `anchor_date`.

### Shorthand dates and times

The device's underlines and the server both read the shorthand of notes:
- days: "tmrw", "tmr", "tdy", "fri", "tue", "tues", "weds", "thu", "thurs", "next wk", "eod" (today), "eow" (Friday this week), "eom" and "end of month" (the month's last day), "in 2 days", "in 3 wks". "mon", "wed", "sat" and "sun" are also words, so the device reads them only after "on", "next", "this", "by" or "due". "tom" is often a name, so only the server reads it, when the model names it as the date;
- times: "3p", "3pm", "3:30p", "15:00", "@ 5" (1 to 7 is afternoon or evening: "@ 5" is 17:00), "noon", "midnight". "fri am" and "fri pm" name the day only;
- ranges: "2-4pm" and "9–10:30" give an event its start and end. Without am, pm or minutes ("pages 2-4") it is not a time;
- numeric dates: "11/20" is read in the order of the date format chosen in Settings. Without a chosen format only a date that can be read one way counts ("20/11" but not "4/5"). "1/2" and other small fractions are left alone.

### Shorthand and several things in one paragraph

The model is told how notes are written:
- "w/" (with), "re" or "re:" (about), "b4" (before), "asap", "mtg" (meeting), "appt" (appointment), "fu" or "f/u" (follow up). Titles are written out in full words.
- A line starting with "TODO", "todo" or "[ ]" is a task. The device also treats a date on a "TODO" line as a task's due date.
- "greg -> send slides", "greg → send slides" and "greg to send deck by fri" are tasks titled as what the person does ("Greg sends slides"), with the person as a separate suggestion.
- Under "Attendees:" or "Present:", each name is a person. Under "Action items:", "AIs:" or "Next steps:", each line is a task.
- Something already done ("met with greg yesterday", "called mum") gives no task or event, at most the people in it.
- A name written in lower case ("greg") that is someone in People is that person. Words naming an entry of another collection ("wings" for the recipe "Hot wings") are a link to it.
- A paragraph about several things gets a suggestion for each, each underlining its own words. "I have a meeting next week with the design team, and on Saturday I'm cooking wings with Greg. There's also an apartment inspection next Wednesday with Alice for Bob." gives three events and three people.

In a workspace whose notes are encrypted, "Check with AI" is off by default and must be turned on before paragraphs are sent. Turning it on asks first and names every host that receives text, for example "Paragraphs are sent to Claude (api.anthropic.com) and to your decision model (api.typesafe.ai)." The device keeps the hosts the user agreed to; when a host is added later, such as a decision model set up after the opt-in, the switch turns off and nothing is sent until the user agrees again. No candidates are sent. The device guesses "same as" itself: same day and two shared title words (or a one-word title), or every word of a title of two or more words. Only the server's answer links on its own under Auto. Without the opt-in the server refuses.

### Becoming extended

- A small, cheap model first scores each paragraph for each kind of record. Only paragraphs that score at least 0.5 for some kind are sent to the user's model, which proposes the records.
- When the user set a decision model in Settings > AI, it scores the paragraphs instead, in one request. It is on once the user saves a key or their own base URL. Two API formats are supported:
  - TypeSafe System One (default base URL `https://api.typesafe.ai`, model `jev-1.14.0`). Gateways that serve it unchanged work by base URL: OpenRouter `https://openrouter.ai/api`, Vercel AI Gateway `https://ai-gateway.vercel.sh/typesafe`, Pydantic AI Gateway `https://gateway-us.pydantic.dev/proxy/typesafe`.
  - Cloudflare Clef on Workers AI (base URL `https://api.cloudflare.com/client/v4/accounts/<account id>`, model `clef`, a Cloudflare API token as the key).
- The key is optional, so an endpoint that needs none works. The base URL follows the same rules as a provider's: https only, and no private or local address unless the server allows private hosts. If the decision model fails or takes over 10 seconds, the cheap model scores the paragraphs for that request. If it flags none of the paragraphs, the cheap model scores them too, and its scores are used. In a workspace whose notes are encrypted, the decision model gets text only under the same opt-in as the user's model.
- The user's model is told to leave out anything the text does not say. The server checks its answer as well: a proposal must quote words from the paragraph, a date is kept only when words in the paragraph state that day, and a link only when its address is in the text. A field it drops becomes a blank.
- Every proposal has a short `title` in `fields`, at most 60 characters, named by the model rather than copied from the sentence; a person's title is their name. A longer title is dropped and "title" is listed in `blanks`.
- Proposals with a confidence under 0.35 are dropped, as are proposals over words the app already shows as a match.

### Matching records the app has

- For each proposal with candidates of its kind (or, for a link, a note or a collection entry), the server decides whether it is one of them or a new record. Without a decision model the user's model answers this in the same request that proposes the records. With one, the decision model decides in one more request for all of them.
- A proposal that is a candidate with a probability of at least 0.5 has `same_as: {id, p}`. An id the app did not send is dropped.
- Proposals in one answer about the same thing share a `group` ("g1", "g2"): the same `same_as` id, or the same kind, no two different days, and more than half the words of the shorter title in common. A proposal about nothing else has no `group`.

### While extended

- A paragraph the server has already read today with the same context, note day, provider, model, decision model and candidates is answered from memory, without asking a model. A restart forgets these answers.
- A user can make 30 requests that reach a model per minute. Past that the server answers "Too many suggestion requests. Try again in a minute."
- A quiet status after the paragraph says "checking…", "nothing found" or "checking paused". "nothing found" fades out 2 seconds after it appears (it disappears at once when the system asks for reduced motion) and shows again while the pointer is over its paragraph. Hovering "nothing found" shows which model sorted the paragraphs and how many were flagged, proposed and kept, or "Answered from memory". It never shows note text.
- Suggestions about the same thing (one group) collapse to one proposal. Every mention is underlined and opens the same menu. A day or time named twice in one paragraph, in sentences that give the same title, opens the first one's menu. Suggestions said to be the same existing record collapse across paragraphs too.

### Ending at once

Dismiss hides a proposal. Ignoring one changes nothing. A proposal never creates a record by itself, except for a kind set to Auto (see Autonomy).

## The menu on an underline

- Task or event: "Create task…" or "Create event…" opens a small card under the underline, not the full sheet. It has an editable title, When (event) or Due (task), With (people matched or already linked in that paragraph, linked to the record; a task or event made by Auto gets the same people) and Note (this note, linked). A field that is not known shows ___, which can be clicked to fill. Add creates the record directly and, once the server has the record, replaces the clause the title came from with a link to it, as Link does for an existing record (below). The words are left as they are when they changed in the meantime, or when the server does not have the record within 10 seconds (for example while offline). More… opens the full task or event sheet prefilled. Esc closes the card.
- Several at once: when the AI proposes two or more new tasks or events for the lines under one line ending in ":" (or under one heading), each of their menus also has "Create 4 tasks for next week…", naming the counts and the day that line gives ("Create 3 tasks and 1 event for friday…"), or the line's own words when it gives no day ("Create 2 tasks from Groceries…"). It opens one card with the summary, a row per record with a checkbox, its title and its day, and "Add 4", counting the checked rows. Only records that could be added on their own are listed: a task needs a title, an event a title and a time. Add makes each checked record as Add on its own card would. Esc closes the card.
- After Add, Link, Tag or "Link to …", a line after the paragraph reads "Added · Undo", "Linked · Undo" or "Tagged · Undo" for 8 seconds, or until the paragraph is edited again. Undo puts the original words back, takes off the record any people the link moved onto it and, after Add, removes the record.
- Title: the AI's short title when it has one. Otherwise the sentence around the day or time phrase, with the phrase and the word tying it in ("for", "on", "at") removed, list markers and a leading "so", "and" or "then" dropped, cut near 60 characters at a word. If nothing sensible is left, the title is blank, not a guess.
- Same as an existing record: the card and menu say "Same as: <title> · <day and time>". Link replaces the whole clause the title came from with a link to that task or event, named by its title, and is the primary action when linking is worth more than creating. "Link to <title>" also appears at the top of the menu. People and other collection entries linked in those words are added to the record's linked records (a task's With people) instead: "meet with [@Alice](aquamarine:people/<id>) on friday" becomes "[Meet Alice](aquamarine:aquamarine/task-<id>)", and the task is linked to Alice. Other links in the words, such as a [[wikilink]], stay after the task's link. Undo after Auto puts the words back and takes the added people off the record. Words already linked to a task or event are not offered as a new one.
- A name inside a task's words: "meet with alice on friday" gets two underlines, the task over the whole line and the person over "alice". When the server names the People entry, its underline replaces the device's own on the same words, and with links set to Auto the name is linked first while the task underline stays. Linking the task then moves Alice onto it. With no Alice in People, the person underline offers "Add to People".
- Entries the words may name: "Link to Greg (People)" or "Link to Hot wings (Recipes)", up to 3, the one the server named first, then People entries whose name matches in any case. Link writes the collection's link, such as "[@Greg](aquamarine:people/<id>)", in place of the words. The device underlines a People name written in lower case too, unless the name is also an everyday word ("will", "may", "mark"), and a name typed after a collection's prefix ("@greg", "%wings").
- Person: "Add to People" creates a People record and links the words. It comes after any Link. A person is never created on its own while someone in People may be them. "Add to People" is left out when a People entry cannot be made from a name alone. Person suggestions are hidden without the People extension unless they match an entry. Other collections are only linked to, never added to.
- Link or note: "Link to <note>" writes a [[wikilink]] to an existing note. "Create note" makes the note first and links it, and is left out when an entry of a collection matches.
- Every menu has "Find related", which searches notes and tasks on the device, up to 5, and says "Nothing related on this device" when none match. When AI may be used for this note, it also has an "Ask about this…" box that sends the words and the question to the AI bar.

## Autonomy

Settings > AI > Suggestions has Off, Suggest or Auto for each kind: links, tasks, events, notes and people. The default is Auto for tasks and Suggest for the others. A note's … menu in its toolbar has "Suggestions in this note": As in Settings, Suggest only (never automatic), or Off. Off also hides the device's own underlines of that kind. The user's setting always wins.

A suggestion is shown only when how likely it is to be wanted, times what it is worth, outweighs the cost of interrupting. That cost is higher mid-sentence than at a settle point. Auto applies a suggestion only when the same value also outweighs the cost of undoing it. Undoing costs rise in this order: link, note, person, task, event. Accepts and skips per kind on this device move the likelihood.

Auto links words to a collection entry only when the server named that entry. Auto adds a new person to People only when the server's confidence is at least 0.85, and never while someone in People may be them.

Auto applies only away from the paragraph being typed, and only with the fields it needs. While an edited paragraph waits for its new answer it keeps the earlier underlines that still fit its words, but Auto makes no record from them. A task or event made on Auto replaces its words with a link to it, under the same rule as Add. The record shows "Added automatically · Undo" after its paragraph until that paragraph is edited again, which keeps the record. Undo removes the record and puts the original words back in place of its link.

Tasks are also made on Auto from the device's own underlines, so this works with AI off and in an encrypted workspace. A day the device finds is a task's due date, not an event, when its sentence reads as a to-do:
- an open checkbox;
- a sentence that starts with an instruction ("call the landlord on friday", "I need to renew the lease on friday"), more so in a list item or under a line ending in ":".

A question, a sentence in the past tense ("called the landlord on friday") or other prose stays an event suggestion. The task is made only with a title and a day, in a paragraph written since the note opened, once the caret has left it, and not while text is being composed. Its title is the sentence without the day phrase; the day is the due date and a time, when given, is the scheduled time. It gets the people underlined or linked in its paragraph, as a task the AI proposes does. When the AI has a task or event over the same words, the AI's decides. When an existing task or event is more likely what the words mean, the underline offers Link instead. After Undo the same title and day are not made again in that note, and Auto makes nothing more from that paragraph while it reads the same, from the device or the AI; the underline stays.

In the plan label the day of such a sentence reads "task · due Fri" rather than "event · Fri · add time".

Under a line ending in ":" (or a heading) with several to-dos, such as "next week i need to:" and three list items, the kind's setting decides:
- Auto: each item Auto would make on its own is made, due on the day the line names when the item names none. Instead of a line after each item, one line after the last of them reads "Added 3 tasks · Undo" ("Added 2 tasks and 1 event"), and its Undo removes them all and puts their words back. The grouped card is offered only for the items left over.
- Suggest: nothing is made; each item's menu offers the grouped card ("Create 3 tasks for next week…") above "Create task…", and clicking an item's task or event part in the plan label opens the grouped card.

## Changed after accepting

For a task or event made from an AI suggestion, the device remembers the words and what the record held. Words that became a link are no longer read by the AI, so this applies only where the words stayed text. If the words are edited later and the AI proposes different fields, the underline gets a dot ("outdated"). Its menu shows "Update task" or "Update event" with each change as "field: old → new", or "Keep as is". A field the user changed by hand on the record is never overwritten. In an encrypted workspace this memory is kept only until the app reloads.

## Refusals

| Situation | Answer | Editor |
|---|---|---|
| AI is off | 403 "Turn on AI in Settings > AI first." | AI layer off until the note is opened again, no message |
| No provider | 422 "Add an AI provider in Settings > AI first." | Same as 403 |
| More than 8 paragraphs, one over 2,000 characters, a context over 300 characters, or an `anchor_date` that is not a date | 422 | Same as 403 |
| More than 20 candidates, or one without an id, a known kind or a title, or a "record" without a collection | 422 "Candidates are too many (maximum is 20)", or what is wrong with the candidate | Same as 403 |
| Encrypted notes without the opt-in | 409 "Notes in this workspace are encrypted, so they are not sent to a model." | Same as 403 |
| Over 30 model requests a minute | 429 | Checking pauses for a minute, "checking paused" |
| The provider fails | 502 with the provider's error | Checking pauses for 30 seconds, "checking paused" |
