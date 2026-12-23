# Note suggestions

## Summary

While the user writes a note, the app sends the paragraphs that changed to the server, which proposes records the text describes: a task, an event, a note, a person or a link. Each proposal names the words it came from, the fields it would fill, and the fields the text does not state, which stay blank for the user to fill. Nothing is created until the user accepts a proposal, unless the user set that kind to Auto. Accepting creates the record through the normal routes. The server keeps no proposals ([proposed actions](proposed-actions.md) are a separate feature of the AI bar).

## The simple case

The user types "Call Sam about the lease". The server answers with a task over the whole sentence, titled "Call Sam about the lease", with the due date blank, and a person "Sam" over the name. One small violet ring shows in the right margin, level with the paragraph's first line. Nothing is drawn on the words, and clicking them only places the caret. Hovering the ring tints the words and names the proposals beside it: "Add task: Call Sam about the lease" and "Add person: Sam". Clicking it lists the two, and each opens its card or menu, with "Create task…" or "Add to People". The words of a suggestion are left out of the browser's spell check.

### The dot of a paragraph

- Every paragraph with suggestions has one dot, however many it has, whether the AI proposed them or the device found them. Every paragraph on screen with one shows its dot, wherever the caret is. The cells of a table row share one.
- With one suggestion the dot opens its card or menu. With several, all new tasks or events from the AI that are complete enough to add, it opens the grouped card. With any other mix it opens a list with a row for each and "Dismiss all". A name that several people have is one row, and its menu lists them. A second click on the dot closes what it opened.
- The accessible name says what each suggestion would do. For what the device found: "Link Ada Lovelace", "Tag #work", "Add event: Dentist, Tue 29 Dec, 09:00", "Add task: Call the landlord, due tomorrow". The days follow the date and time formats from Settings, and "no time" ends an event without one. The title is the one its card would have, and it is left out when there is none. With two days in one sentence, each takes the words beside it: "Dentist Tue 29 Dec at 9, haircut Fri" gives "Dentist" and "haircut". A day with no words of its own takes those of the nearest day. The AI's read the same way: "Add task: …", "Link to …", "Update task: …". Several are "2 suggestions: …; …". The number is never drawn.
- Hovering or focusing the dot shows the same names as a preview, one line for each. With at least 180 pixels free to the right of the text it stands in that margin beside the dot. With less, it stands below the paragraph. It never covers the paragraph's own text. It shows up to about 8 lines and scrolls for the rest, and it stays while it is pointed at. Clicking it or pressing Escape hides it.
- Each note, person, collection entry and tag is offered once in a note, at its first mention, and not after a link to it. Linking the first mention doesn't offer the next. A first name that several people share is offered once too, and a later mention that names one of them still has its own offer. In the paragraph being written in, a first mention waits there and no later one takes its place.
- Hovering or focusing the dot, or having its card open, tints the exact words it is about: violet for the AI's, grey for what the device found.
- Enter and Space open it as a click does, and Escape then returns to the dot. While the focus is on the dot, the arrow keys move through its open list, and a screen reader hears each row. Alt+Enter in the note opens the card of the words the caret is in, or else the nearest dot's in that paragraph.
- The dot is a hollow ring: violet, the AI's hue, when the paragraph has a proposal from the AI, and grey when the device found everything in it. A record whose words changed since it was added ("outdated", below) has a slightly larger ring, filled in its lower half. An agent's suggested change is a hollow diamond, so the two can be told apart on one line.
- With a [change mark](change-marks.md) on the same line, the dot keeps its place and the mark stands to its right.
- In a narrow pane and on a phone, the dot stands in the page's own side padding, with a touch area 24 pixels wide and 44 high. On a touch screen that padding is 24 pixels, and the area stays inside it, so a tap at the end of a line places the caret. The caret and the dots move no line of text.
- On an e-ink display the ring is ink-coloured, and the tint is an outline. A tap opens the card, so nothing needs hovering.
- The rich editor and the source editor show the same dots. Reading view shows no suggestions.

### Names and days found on the device

The device finds names and days without the AI, and their paragraph's dot offers them. A day opens the task or event card straight away, with When or Due open for input when it is blank, and a name opens its menu. A name or day inside the AI's task or event is not offered a second time.

A match needs evidence that the words mean it:
- A date in a sentence about the past is not offered: "nothing built since 21 december", "updated 23 december, 19:30", "on 21 december we moved the server". A month and day without a year that passed in the last 60 days isn't read as next year's either, unless the sentence reads as a plan ("dentist 21 december at 9", "renew the lease by 1 december").
- A note or entry whose name is a common word ("Home", "Work", "Ideas") is not offered each time that word appears, even with a capital inside a sentence. It is offered when the words point at it: in quotes, after "see", "link to" or "added to", before "note", "page" or "doc", or alone on its line for a name that is not a common word.

A weekday written just before a date ("Saturday 19 Dec", "Sat, 19 Dec", "Thu. 18 Dec", "sat 19/12", "Satruday 19 Dec") is one day. When the weekday is not that date's ("Friday 19 Dec" for a Saturday), the date is kept and its menu names the date followed by "(not the weekday written)". The task or event card's date chip reads "Sat 19 Dec · you wrote Friday", and a second chip, "or Fri 18 Dec", offers the day nearest the date that has the weekday written (two typed letters are enough: "thurs", "Satruday"). It always names the weekday, even for tomorrow. Choosing it moves the card to Friday 18 and the second chip to "or Sat 19 Dec", so either reading is one click away. Any other date picked drops both. Such a day is never added on Auto, by the app or by the AI: it stays offered until the person picks a reading.

### The line after a paragraph

"checking…", "Added automatically", "Added 3 tasks", "Dismissed" and the like stand after the paragraph's last word when that line has room for them, all but "checking…" and "nothing found" with an Undo button. They cover no text and move none, and a click beside their buttons places the caret as on an empty line. Without room, an Undo is behind the paragraph's dot: its list starts with "Added automatically: <title>" (or "Added 3 tasks: <title>, <title>, <title>") and "Undo", and a paragraph without a dot gets one. "checking…" and "nothing found" are left out without room.

- An Undo shows for 30 seconds, and longer while it or its dot is pointed at or focused, or its list is open. Then the Undo of what the person did goes. The Undo of what Auto did moves behind the dot and stays there until the note closes.
- An edit of the same paragraph moves its Undo behind the dot at once, away from the caret. An edit in another paragraph changes nothing.
- A screen reader hears "Added automatically: <title>" once, whether the line is drawn or behind the dot.

### The margin

With at least 180 pixels free to the right of the text, a mistake and an answer kept beside the note have a row in that margin, to the right of any dots. A menu or card, a dot's included, opens in the margin beside the line. With less room the row is a small grey dot, which is left out on a line that has a suggestion's dot. The card takes the margin's width, up to 256 pixels, and its buttons wrap onto more lines when it is narrow. It stays open while the note scrolls. With less room, the menu or card closes on scroll. A dot's opens under its paragraph, or above it when the window has no room below, and covers the paragraph only when neither has room. Any other opens under its line. In a window under 640 pixels it opens along the bottom.

## The interaction, event by event

### Starting

AI must be on and a provider chosen ([models and servers](models-and-servers.md)). "Check with AI", a switch in the group "While writing" (line "Set per device.") in Settings, Behaviour, must also be on. It is per device and separate from "Suggest names and dates", which works without AI. "Check with AI" is disabled when "Use AI" is off. A second switch, "Point out mistakes", is disabled until "Check with AI" is on; it sends paragraphs to be checked for wrong facts once the caret leaves them, and the underlines it adds can be dismissed like suggestions.

The app sends changed paragraphs at settle points: Enter, the end of a sentence, or a 4-second pause. The pause counts only when no match is still being typed at the caret. Dictation is not built, so it has no settle point.

A paragraph is not sent when:
- it was already there when the note opened;
- its text was already answered (answers are kept on the device by the paragraph's text);
- it is under 12 characters, or under 3 when it sits under other lines (see below);
- it is a line ending in ":" with lines under it, which is read only as context for them;
- it is a checked item ("- [x] call Sam") or a struck-out line ("~~call Sam~~"). These get no suggestions from the device either, and the server proposes nothing for them.

The app sends at most 8 paragraphs of at most 2,000 characters, closest to the caret first, with the matches it already shows. A match on a collection entry that also goes as a candidate is left out of those, so the server can answer that the words are that entry.

The app also sends up to 20 candidate records: up to 10 entries from the user's content collections whose name appears in the paragraphs (People entries as kind "person", others as kind "record" with their collection's name, such as "Recipes"), then open tasks and events on the device within 14 days of a day named in the paragraphs, plus records sharing title words. Entries of a collection that is encrypted while notes are not are never sent. The server can then answer that a suggestion is the same thing as a candidate (`same_as`, with a likelihood), and give suggestions about the same thing a shared `group`.

### The lines above and the note's day

A paragraph is read with the lines it sits under:
- the headings above it, nearest last;
- a line ending in ":" right above it, or above the list or lines it starts. A blank line ends it;
- for a nested bullet, the bullets it is nested in.

These go with the paragraph as its context, at most 300 characters, keeping the nearest lines when there are more. The model reads them but quotes only the paragraph. The same text under other lines is a different paragraph, so it is asked again.

Under "next week i need to:", "pay rent" is a task due next week (its Monday), and "call the landlord friday" is due Friday of next week. The days the device finds follow the same rule. The line ending in ":" gets no task or event of its own while lines sit under it.

Relative dates are read from the note's own day when it has one: a daily note's date title, else a `date:` in its properties. In the daily note for Tuesday 10 November, "tomorrow" is 11 November whatever day it is now. The app sends that day as `anchor_date`.

### Shorthand dates and times

The device and the server both read the shorthand of notes:
- days: "tmrw", "tmr", "tdy", "fri", "tue", "tues", "weds", "thu", "thurs", "next wk", "eod" (today), "eow" (Friday this week), "eom" and "end of month" (the month's last day), "in 2 days", "in 3 wks". "mon", "wed", "sat" and "sun" are also words, so the device reads them only where they read as a date (see below). "tom" is often a name, so only the server reads it, when the model names it as the date;
- times: "3p", "3pm", "3:30p", "15:00", "@ 5" (1 to 7 is afternoon or evening: "@ 5" is 17:00), "noon", "midnight". "fri am" and "fri pm" name the day only;
- ranges: "2-4pm" and "9–10:30" give an event its start and end. Without am, pm or minutes ("pages 2-4") it is not a time;
- numeric dates: "11/20" is read in the order of the date format chosen in Settings. Without a chosen format only a date that can be read one way counts ("20/11" but not "4/5"). "1/2" and other small fractions are left alone;
- month names: "december 4th", "Dec 4", "dec 4, 2027", "4th december" and "the 4th of december" are dates. Without a year it is the next such day. "may", "march" and "mar" count as months only with an ordinal ("may 4th"), with "of", with a year, or after "on", "by", "due", "until", "till" or "before". "finish the report by december 4th" is a task due 4 December;
- "h:mm" with a single-digit hour from 1 to 6 and no am or pm ("2:30") is afternoon;
- a day and a time written apart in one clause are one date when at most 3 words sit between them and none of those words is "and", "then" or "or", and no punctuation sits between. "mondy standup 9am" is Monday 09:00.

### Typos, other word orders and to-dos

Notes are written fast, so the device reads days, names and to-dos with typos too. A suggestion covers the words as written, typo included, and the note's text is never changed. A title made from the sentence leaves out the day phrase and keeps the writer's own case, so "call landlord fridy" gives "call landlord"; no capital is added.

- Days: "fridy", "firday", "tomorow", "thrusday", "on saterday" and other words one letter off a day or "tomorrow" (two for words of seven letters or more, such as "wednsday") are read as that day, as are "2moro", "2morrow", "tmrrw", "wensday" and "nxt" for "next". A typo must keep the first letter, and a word as close to two days is left alone. Real words near a day are never read as one: "sundae", "sundry", "Frida", plurals such as "fridays" and "mondays".
- "mon", "wed", "sat" and "sun" count as days only after "on", "next", "nxt", "this", "by", "due", "before", "b4", "until" or "till", before a time ("wed 3pm", "sat @ 5") or a date ("sat 19 dec", "sun, dec 20", "sat 19/12"), written with a full stop ("dentist wed."), or as a line's label ("mon: gym"). "the sun was out", "sat on the couch", "money" and "wedding" get nothing.
- Times: "3 pm", "3ish" and "at 3ish" (1 to 7 is afternoon or evening), and "at 3" when it ends its clause or a day follows ("drinks friday at 3", "meet at 3 tmrw"). "at 3 tables" is not a time. "by the 20th" is a due day like "by 20th". "eod" counts as a deadline, so "send deck eod" is offered as a task, unlike "today" alone.
- Not plans: a day in a question ("should i call the landlord fri?"), a maybe or an "if" ("if it rains friday", "maybe someday"), or something already done ("called the landlord fri", "met greg on friday", anything with "yesterday", "last week" or "ago") is not offered. "booked", "scheduled", "arranged", "confirmed" and similar still state a plan: "booked dentist fri 3pm" is an event. Only the clause with the day counts as done or not: "the dentist was full and can see me friday at 3pm" and "was sick today, doctor friday at 9am" are plans.
- To-dos: besides "TODO" and "[ ]", a line is a to-do, so its day is a due date, when it says "need to" (or "need 2"), "gotta", "have to", "must", "should", "dont forget", "remember to", "pls", "please", "asap", "tbd" or "due", with or without apostrophes, or when a clause starts with an errand ("call", "email", "pay", "book", "send", "fix", "renew", "f/u" and similar) and the line names no time ("pay rent fri", "landlord - call him fri"). With a time it stays an event ("call bob 3pm"). "you must be joking", "should have called" and "i have to say" are not to-dos, nor is a question or something already done. A title drops words like "gotta", "need to", "pls" and "dont forget": "gotta ring the landlord friday" gives "Ring the landlord".
- Names: a People or other collection entry written with one typo is offered too, ranked after an exact match: "lunch with alcie" offers Alice, "call Alic" offers Alice, "hot wigns" offers the recipe Hot wings. Both the typed word and the name must be four letters or more and start with the same letter. One word counts only when written with a capital mid-sentence, or for a person after a word like "with", "w/", "call", "ask", "email" or "and"; names of several words need no more. A word that is itself the start of a known name, or an everyday word, is never read as another name, so "my brain hurts" does not offer Brian and "a slice" does not offer Alice. Such a match is only offered: it is not added to a task's or event's people, not sent as a match the server should leave out, and Auto never links it. A person the AI proposes whose name is one typo from someone in People is never added to People by Auto.
- People by first name: a People entry is also matched by its first name ("Alice" for Alice Chen), or by its surname after a title ("Dr Patel"). Written with a capital it is offered with normal confidence. In lower case it is offered only when the setting allows lower-case names.
- To-dos without a day: a list item or line that reads as a to-do (marked "TODO" or "[ ]", an errand verb, or "need to"-style wording) is offered as a task with the due day blank, and under Auto it is added. In a list where most items are to-dos, the other plain items in the same run are offered too, with lower confidence. When Auto adds several tasks in one pass, the Undo of one line, "Added 3 tasks", undoes all of them.
### Task or event

The device and the AI prompt follow the same rule:
- A plan with a clock time is an event.
- Without a time, "meet", "see" or "catch up with" someone on a day is a task due that day.
- Without a time, an appointment or occasion word makes it an all-day event: dentist, doctor, appt, class, lecture, lesson, flight, exam, party, birthday, wedding, reservation, dinner, concert, conference, offsite, interview, gym, standup, trip, holiday and similar.
- A line marked as a to-do ("TODO", "[ ]") is always a task.

The server accepts a `starts_at` with a date only for an all-day event.

### What kind of note it is

The device reads the note's title and lines to guess what kind of note it is. The kinds, as the menu names them: study notes; lecture or class notes; a story or script; notes from a game session; notes on a paper or article; a how-to guide; history or a timeline; lyrics or a poem; a transcript; a template or reusable checklist; a pasted email or message; a collection of quotes; a workout plan; notes on code or test cases; a recipe. In such a note tasks and events are not suggested, with these exceptions:
- Lines in the writer's own voice still count: "I need to", "remind me", "TODO" lines, and items under headings like "To do", "Action items" or "This week". In a story, game session, transcript, lyrics, quotes, paper or email note, "I" is someone else and does not count.
- In a pasted email, tasks and events are suggested but never added on their own. A line asking the writer ("Please send me the guest list by thursday") is suggested. The sender's own plans ("I will call the venue on monday") are not.
- In lecture or class notes, a workout plan and a game session, a line with an upcoming date (an exam date, the next session) is suggested as the writer's own and never added on its own.
- Steps of a how-to, a recipe, a template or a numbered list are not errands.

In any kind of note, each section is read on its own:
- Lines under record headings (Agenda, Decisions, Notes, Discussion, Summary, Recap, Done, Ideas, Questions, FYI and similar) are not suggested as tasks.
- Questions, "maybe" and "someday" lines, cancelled or postponed plans, and "@name can you…" requests to others are not suggested.
- Other people being away ("Gary out thu + fri", "she's going on leave dec 14") is not suggested.
- A day already past gets no task or event suggestion.
- A task whose title matches an open top-level task, up to case and outer spaces, is neither proposed nor added on Auto, by the AI or by the app's own to-do reading. A proposal that links the words to an existing record still shows, and "Create task…" from a menu still makes one.
- Auto adds a record only where the note reads as the writer's own plans.

The note's … menu has a Suggestions submenu with Automatic (the default), Always and Off, and the current choice shows after the item in quiet text. Where Automatic is holding tasks and events back, that text reads "Paused" and Automatic carries the reason under it, such as "Looks like study notes". A pasted email still gets suggestions, never added on their own, so it is not paused. Always suggests tasks and events in such a note as usual, never added without asking; auto still needs the writer's own voice. A note set to "Suggest anyway" before this submenu reads as Always.

The server reads the same way. The model is told notes are informal and to read what the writer means, spell titles and names correctly, and keep the writer's spelling in its quote. When its quote still differs from the paragraph in case, spacing, punctuation or one typo in a word of four letters or more (at most one such word in three), the proposal is placed on the paragraph's words as written; of several places the one with fewest differences wins. A short word must match, so "call Pam" is not "call Sam". Date words with a typo, or written as meant ("friday" for "fridy"), state the same day.

### Shorthand and several things in one paragraph

The model is told how notes are written:
- "w/" (with), "re" or "re:" (about), "b4" (before), "asap", "mtg" (meeting), "appt" (appointment), "fu" or "f/u" (follow up). Titles are written out in full words.
- A line starting with "TODO", "todo" or "[ ]" is a task. The device also treats a date on a "TODO" line as a task's due date.
- "greg -> send slides", "greg → send slides" and "greg to send deck by fri" are tasks titled as what the person does ("Greg sends slides"), with the person as a separate suggestion.
- A person is someone the writer knows or deals with. A name the model does not recognise counts even with no context ("Priya got the promotion", or a bare list of names). A musician, author, politician or other public figure whom the writer only mentions is left out, whether the model recognises the name or the words show it ("listening to Mereba's new album"). A character in a story or game is always left out, one the writer made up included. A public figure already in People is still linked.
- Under "Attendees:" or "Present:", each name is a person. Under "Action items:", "AIs:" or "Next steps:", each line is a task.
- Something already done ("met with greg yesterday", "called mum") gives no task or event, at most the people in it.
- A name written in lower case ("greg") that is someone in People is that person. Words naming an entry of another collection ("wings" for the recipe "Hot wings") are a link to it.
- A paragraph about several things gets a suggestion for each, about its own words. "I have a meeting next week with the design team, and on Saturday I'm cooking wings with Greg. There's also an apartment inspection next Wednesday with Alice for Bob." gives three events and three people.

In a workspace whose notes are encrypted, "Check with AI" is off by default and must be turned on before paragraphs are sent. Turning it on asks first and names every host that receives text, for example "Paragraphs are sent to Claude (api.anthropic.com) and to your decision model (api.typesafe.ai)." The device keeps the hosts the user agreed to; when a host is added later, such as a decision model set up after the opt-in, the switch turns off and nothing is sent until the user agrees again. No candidates are sent. The device guesses "same as" itself: same day and two shared title words (or a one-word title), or every word of a title of two or more words. Only the server's answer links on its own under Auto. Without the opt-in the server refuses.

### Becoming extended

- A small, cheap model first scores each paragraph for each kind of record. Only paragraphs that score at least 0.5 for some kind are sent to the user's model, which proposes the records.
- When the user set a decision model in Settings, Models and tools, on the "Decision model" subpage (the second row, after "Models"), it scores the paragraphs instead, in one request. The subpage opens with the line "A small, fast model that classifies your notes and decides when to suggest, before your main model runs. Without one, your main model's provider does it. Used in encrypted workspaces only when you allow AI there." With none set it shows a row "No decision model" and a "Set up decision model" button. It is on once the user saves a key or their own base URL, and its row then shows "In use". Two API formats are supported:
  - TypeSafe System One (default base URL `https://api.typesafe.ai`, model `jev-1.14.0`). Gateways that serve it unchanged work by base URL: OpenRouter `https://openrouter.ai/api`, Vercel AI Gateway `https://ai-gateway.vercel.sh/typesafe`, Pydantic AI Gateway `https://gateway-us.pydantic.dev/proxy/typesafe`.
  - Cloudflare Clef on Workers AI (base URL `https://api.cloudflare.com/client/v4/accounts/<account id>`, model `clef`, a Cloudflare API token as the key).
- The key is optional, so an endpoint that needs none works. The base URL follows the same rules as a provider's: https only, and no private or local address unless the server allows private hosts. If the decision model fails or takes over 10 seconds, the cheap model scores the paragraphs for that request. If it flags none of the paragraphs, the cheap model scores them too, and its scores are used. In a workspace whose notes are encrypted, the decision model gets text only under the same opt-in as the user's model.
- The user's model is told to leave out anything the text does not say. The server checks its answer as well: a proposal must quote words from the paragraph, a date is kept only when words in the paragraph state that day, and a link only when its address is in the text. A field it drops becomes a blank.
- With each request the app sends a note hint: the note's title (at most 200 characters), up to 20 tags (each at most 60 characters) and the device's kind label (at most 60 characters; a longer one is ignored). In an encrypted workspace the hint holds only the kind label; the title and tags stay on the device.
- The model is told to propose only the writer's own tasks and events, to follow the task-or-event rule above and the month-and-day reading, and to allow for voice-to-text slips: "to morrow", "for pm" for 4 pm, spelled-out numbers, and "no wait" self-corrections, where the last version is kept.
- Its answer carries a free-text `note_kind` (at most 60 characters) and, for each suggestion, an `owner` score from 0 to 1 for whether the paragraph is the writer's own plan. An `owner` of at least 0.8 counts as the writer's own. A lower score lowers the suggestion's weight, and below 0.5 tasks and events are hidden.
- When the AI has answered for the note, the menu reason uses its label: "Looks like <label>, so only your own tasks and events are suggested here."
- Every proposal has a short `title` in `fields`, at most 60 characters, named by the model rather than copied from the sentence; a person's title is their name. A longer title is dropped and "title" is listed in `blanks`.
- Proposals with a confidence under 0.35 are dropped, as are proposals over words the app already shows as a match.

### Matching records the app has

- For each proposal with candidates of its kind (or, for a link, a note or a collection entry), the server decides whether it is one of them or a new record. Without a decision model the user's model answers this in the same request that proposes the records. With one, the decision model decides in one more request for all of them.
- A proposal that is a candidate with a probability of at least 0.5 has `same_as: {id, p}`. An id the app did not send is dropped.
- Proposals in one answer about the same thing share a `group` ("g1", "g2"): the same `same_as` id, or the same kind, no two different days, and more than half the words of the shorter title in common. A proposal about nothing else has no `group`.

### While extended

- A paragraph the server has already read today with the same context, note day, provider, model, decision model and candidates is answered from memory, without asking a model. A restart forgets these answers.
- A user can make 30 requests that reach a model per minute. Past that the server answers "Too many suggestion requests. Try again in a minute."
- A quiet status after the paragraph says "checking…", "nothing found" or, after an error other than a rate limit, "AI didn't answer". "nothing found" fades out 2 seconds after it appears (it disappears at once when the system asks for reduced motion). Neither takes clicks.
- Suggestions about the same thing (one group) collapse to one proposal. Its dot is at the first mention, and every mention is tinted with it. A day or time named twice in one paragraph, in sentences that give the same title, opens the first one's menu. Suggestions said to be the same existing record collapse across paragraphs too.

### Ending at once

Dismiss hides a proposal, and the dismissal is stored on the server for that note and person (the last 200 are kept), so a dismissed suggestion stays dismissed on every device. A dismissal is about what was proposed, not the exact words, and the device decides this without asking the AI:

- A person, link or note stays dismissed in the note, whatever happens to the sentence. A first name counts as the full name, and a typo in a name of 5 or more letters is the same name.
- A person who is not in People, once dismissed, stays dismissed in the member's other notes too, for the same whole name. Adding them to People shows links to them again in those notes.
- A task or event stays dismissed while the sentence says the same thing: typos fixed, words added, removed or reordered, the line moved or split, or the day taken out. It comes back when the sentence names a new day or time, or when the action, the person or most of the words are different. A typo counts only in words of 5 or more letters, so lunch with Tim is not lunch with Tom. One word covers a longer text that starts with it, such as "dentist friday" and "dentist friday about the crown", unless the word is only an action: "call friday" does not cover "call the bank friday". "Will" and the months that are also names count as names after a word such as "call" or "with". A similar line written beside the dismissed one is a plan of its own, also when the dismissed one has been edited since: the line closer to the dismissed words is the dismissed one.
- Dismissing the AI's proposal also hides the device's own match on the same words, and the reverse.
- Dismissals from before this, which kept only the words, are compared by those words.

A dismissal made offline, or in a note that is not on the server yet, holds on the device at once and is sent when the server can be reached and has the note. It waits in memory, so closing or reloading the app before then loses it. Dismissals made on other devices are read again when the connection returns, and on coming back to the window after 5 minutes or more.

After a dismissal, a line after the paragraph reads "Dismissed" with an Undo button for 30 seconds, and "Dismiss all" has one line and one Undo for the lot ("Dismissed 3 suggestions"). For a person who is not in People the line says "Dismissed in all notes". A screen reader hears the same text with the words that were dismissed.

The note's … menu, Suggestions, History lists the note's dismissals, and the people dismissed in other notes whom this note names, each with "Show again". That takes back every dismissal that hides the same suggestion. Deleting a note deletes its dismissals. Ignoring a suggestion changes nothing. A proposal never creates a record by itself, except for a kind set to Auto (see Autonomy).

## The menu of a suggestion

- Task or event: "Create task…" or "Create event…" opens a small card where the menu was (see above), not the full sheet. It has an editable title, When (event) or Due (task), With (people matched or already linked in the same sentence, linked to the record; a name that several entries match adds nobody; a task or event made by Auto gets the same people) and Note (this note, linked). A field that is not known shows ___, which can be clicked to fill. Add creates the record directly and, once the server has the record, replaces the clause the title came from with a link to it, as Link does for an existing record (below). The words are left as they are when they changed in the meantime, or when the server does not have the record within 10 seconds (for example while offline). More… opens the full task or event sheet prefilled. Esc closes the card.
- Several at once: when the AI proposes two or more new tasks or events for the lines under one line ending in ":" (or under one heading), each of their menus also has "Create 4 tasks for next week…", naming the counts and the day that line gives ("Create 3 tasks and 1 event for friday…"), or the line's own words when it gives no day ("Create 2 tasks from Groceries…"). It opens one card with the summary, a row per record with a checkbox, its title and its day, and "Add 4", counting the checked rows. Only records that could be added on their own are listed: a task needs a title, an event a title and a time. Add makes each checked record as Add on its own card would. Esc closes the card.
- After Add, Link, Tag or "Link to …", a line after the paragraph reads "Added", "Linked" or "Tagged" with an Undo button for 30 seconds (see "The line after a paragraph"). Undo puts the original words back, takes off the record any people the link moved onto it and, after Add, removes the record.
- Title: the AI's short title when it has one. Otherwise the sentence around the day or time phrase, with the phrase and the word tying it in ("for", "on", "at") removed, list markers and a leading "so", "and" or "then" dropped, cut near 60 characters at a word. If nothing sensible is left, the title is blank, not a guess.
- Same as an existing record: the card and menu say "Same as <title>, <day and time>". Link replaces the whole clause the title came from with a link to that task or event, whose text is the clause as written (the note's words are never rewritten; the editor's pill shows the record's current name), and is the primary action when linking is worth more than creating. "Link to <title>" also appears at the top of the menu. People and other collection entries linked in those words are added to the record's linked records (a task's With people) instead: "meet with [@Alice](aquamarine:people/<id>) on friday" becomes "[meet with @Alice on friday](aquamarine:aquamarine/task-<id>)", and the task is linked to Alice. Other links in the words, such as a [[wikilink]], stay after the task's link. Undo after Auto puts the words back and takes the added people off the record. Words already linked to a task or event are not offered as a new one.
- A name inside a task's words: "meet with alice on friday" gets two proposals under one dot, the task over the whole line and the person over "alice". When the server names the People entry, its proposal replaces the device's own match on the same words, and with links set to Auto the name is linked first while the task's proposal stays. Linking the task then moves Alice onto it. With no Alice in People, the person's proposal offers "Add to People".
- Entries the words may name: "Link to Greg (People)" or "Link to Hot wings (Recipes)", up to 3, the one the server named first, then People entries whose name matches in any case. Link writes the collection's link, such as "[@Greg](aquamarine:people/<id>)", in place of the words. The device offers a People name written in lower case too, unless the name is also an everyday word ("will", "may", "mark"), and a name typed after a collection's prefix ("@greg", "%wings").
- Person: "Add to People" creates a People record and links the words. It comes after any Link. A person is never created on its own while someone in People may be them. "Add to People" is left out when a People entry cannot be made from a name alone. Person suggestions are hidden without the People extension unless they match an entry. Other collections are only linked to, never added to.
- Link or note: "Link to <note>" writes a [[wikilink]] to an existing note, or a Markdown link to its file, `[words](Folder/Note.md)`, when Settings, General, "Link style" is Markdown links ([links and backlinks](../notes/links-and-backlinks.md)). Note writes the AI makes itself follow the same setting: the server rewrites the model's `[[Title]]` as a Markdown link before the write is proposed. "Create note" makes the note first and links it, and is left out when an entry of a collection matches.
- Every menu has "Find related", which searches notes and tasks on the device, up to 5, and says "Nothing related on this device" when none match. When AI may be used for this note, it also has an "Ask about this…" box. It sends the words and the question as a quick question to the AI. The answer does not go to the AI panel: it is kept as a comment on the note, under the paragraph, with a dismiss button. A note keeps at most 100 such answers per person; past that a status note says "A note keeps at most 100 answers. Dismiss one first." The comment is sealed with the note when notes are encrypted, but the quote, question and reply also stay in plain in the AI run history ([AI history](ai-history.md)). The box is not offered in an encrypted workspace until "Check with AI" is on, and not for a note not yet saved.

## Autonomy

Settings › Models and tools, the group "Suggestion kinds", has one row for each kind: Links, Tasks, Events, Notes, People and Filing journal entries. Each row is a segmented control of Off, Suggest, Ask and Auto. Ask's tooltip reads "Keeps unanswered ones in Needs you" and Auto's "Applies these without asking". The choices are the member's `suggest_tiers` preference, so they follow the member to every device; a choice an older build kept on the device is moved into the preference once and removed from the device. The default is Auto for tasks and for filing, and Suggest for the others. Ask shows a suggestion as Suggest does; one still unanswered when its note closes (or the window closes) is listed in Today's Needs you on this device, under "Suggestions to answer", with Open (goes to the note, where it shows again) and a dismiss button (dismissed in the note on every device). Where the notes are encrypted that list is kept in memory only. "Filing journal entries" decides what happens when the capture chat proposes filing an entry into another note: Auto files it at once, Suggest and Ask hold it for the user to confirm, and Off files nothing.

The trust ladder: the group's last row, "Offer Auto after" (`trust_after`, default 10, 0 never), sets how many accepts of a kind in a row, with no Undo or dismissal between them, earn an offer. The count (`streak` in `GET /suggestion_decisions/counts`) follows the member across devices. At that count the done line after an accept, such as "Added", gains the button "Do this without asking" after Undo, once per run of accepts and only while the kind is Suggest or Ask. Taking it sets the kind to Auto. Nothing else ever raises a tier. An Undo of something Auto applied, from the done line, the editor's own undo, or the capture chat's undo of a filing, sets that kind to Ask. The offer and the per-kind rows were picked over a badge on the Settings row and a notice after the accept: the done line is where the person is looking, and a notice would interrupt. A note's … menu in its toolbar has Suggestions: Automatic follows these rows, Always also suggests in a note that reads as a template or study notes, and Off shows nothing in that note, what the device finds included. The menu shows Suggestions only while suggestions while writing or Check with AI is on. A row set to Off here stays off in every note.

A suggestion is shown only when how likely it is to be wanted, times what it is worth, outweighs the cost of interrupting. That cost is higher mid-sentence than at a settle point. Auto applies a suggestion only when the same value also outweighs the cost of undoing it. Undoing costs rise in this order: link, note, person, task, event. Accepts and skips per kind move the likelihood; the counts are read from the server once per session, so they follow the user across devices.

Auto links words to a collection entry only when the server named that entry. Auto adds a new person to People only when the server's confidence is at least 0.85, and never while someone in People may be them.

Auto applies only away from the paragraph being typed, and only with the fields it needs. While an edited paragraph waits for its new answer it keeps the earlier proposals that still fit its words, but Auto makes no record from them. A task or event made on Auto replaces its words with a link to it, under the same rule as Add; the link's text is the words exactly as typed ("- [ ] merge the lazy chunk" becomes "- [ ] [merge the lazy chunk](aquamarine:aquamarine/task-<id>)"), while the task's title may be capitalised ("Merge the lazy chunk"). Every open checkbox line is a to-do, so on Auto each one under a lead-in is made, not only the ones the AI proposed. The record shows "Added automatically" and Undo after its paragraph (see "The line after a paragraph"). Undo removes the record and puts the original words back in place of its link.

Auto and a person never act on the same words:

- Once a suggestion's card or menu has been opened, Auto leaves that sentence alone, also after the card is closed without a choice. The suggestion stays until the person answers it. Editing the sentence makes it a new suggestion, which Auto may add.
- From the moment a record is being made, by Auto or by Add, until its link is written, those words show no other suggestion for a task or event. If the link can't be written, for example while offline, they show none until the task is finished or the record is removed. The same words written again for another day, as "team lunch on friday" is a week later, get their suggestion. In a note that has stayed open since an AI suggestion in it was added, the AI doesn't propose the same words again until the note is reopened.
- An open card closes when its words are gone or have become a link, for example because the note is open in a second window that added the record. A screen reader then hears "Already added". The card stays open if the person has changed its title. If the words are then a link to a task or event, Add says "Already in Lists" (or "Already in Calendar") and adds nothing.
- Add makes no second record when an unfinished one of the same kind was already made from those words for the same day, or when a task of the same title was added since the card opened. It says "Already in Lists" (or "Already in Calendar") and links the words to that record. The grouped card leaves such rows out and says how many it added. A title that the person typed is added even so, unless the words are already a link.
- When a record can't be made, Add says so. After a failure on Auto, the suggestion shows again and waits for the person.
- Auto acts only in the window where a line is written. A line that arrives from another window, another device or an AI edit is suggested, never added on its own.

The editor's own undo (Ctrl+Z) does the same to a task made on Auto while the note is open: when the undo takes the task's link out, the task is removed, the line goes, and a notice says "Removed 1 task · Undo" (or "Removed 2 tasks" after undos in a row). The notice's Undo makes the tasks again and links the words to them. A redo (Ctrl+Shift+Z) that puts a link back also makes its task again, and the link then points at the new task. Rewriting the linked words by typing doesn't remove the task. The undo removes only a task that is still as Auto made it: open, with the same title and dates, no notes or subtasks, and not moved into a project. A task the person has ticked or changed since, or one this device hasn't loaded, stays, loses only the link, and gets no notice.

Tasks are also made on Auto from the days the device finds, so this works with AI off and in an encrypted workspace. A day the device finds is a task's due date, not an event, when its sentence reads as a to-do:
- an open checkbox;
- a sentence that starts with an instruction ("call the landlord on friday", "I need to renew the lease on friday"), more so in a list item or under a line ending in ":".

A question, a sentence in the past tense ("called the landlord on friday") or other prose stays an event suggestion. The task is made only with a title and a day, in a paragraph written since the note opened, once the caret has left it, and not while text is being composed. Its title is the sentence without the day phrase; the day is the due date and a time, when given, is the scheduled time. It gets the people named or linked in its paragraph, as a task the AI proposes does. When the AI has a task or event over the same words, the AI's decides. When an existing task or event is more likely what the words mean, the day's menu offers Link instead. After Undo the same title and day are not made again in that note, and Auto makes nothing more from that paragraph while it reads the same, from the device or the AI; the day stays offered.

The dot of such a sentence reads "Add task: Call the landlord, due Fri 25 Dec" rather than "Add event: …".

Under a line ending in ":" (or a heading) with several to-dos, such as "next week i need to:" and three list items, the kind's setting decides:
- Auto: each item Auto would make on its own is made, due on the day the line names when the item names none. Instead of a line after each item, one line after the last of them reads "Added 3 tasks" ("Added 2 tasks and 1 event"), and its Undo removes them all and puts their words back. The grouped card is offered only for the items left over.

A checklist ("- [ ]" items one after another) with no lead-in or heading above it is grouped the same way under Auto: its open boxes are all made into tasks, ticked boxes are left alone, and one line after the last task made reads "Added 3 tasks", also when the items were typed one at a time. Each item is made once the caret leaves it, and the line counts it in. A paragraph between two checklists makes them two, each with its own line. Undo removes all of a checklist's tasks, and they are not made again from the same words.
- Suggest: nothing is made; each item's menu offers the grouped card ("Create 3 tasks for next week…") above "Create task…", and an item's dot opens the grouped card.

## Changed after accepting

For a task or event made from an AI suggestion, the device remembers the words and what the record held. Words that became a link are no longer read by the AI, so this applies only where the words stayed text. If the words are edited later and the AI proposes different fields, the line gets a half-filled dot ("outdated"). Its menu shows "Update task" or "Update event" with each change as "field: old → new", or "Keep as is". A field the user changed by hand on the record is never overwritten. In an encrypted workspace this memory is kept only until the app reloads.

## Values

A note can ask the AI for one value per line, such as the calories of each food or the cost of each purchase. Turn it on in the note's ⋯ → "Values on each line", which offers Off, Budget, Calories, Protein, Time log, Estimates, Prices and "Custom…". "Custom…" asks what to estimate in one line ("caffeine in mg") and an optional goal ("400 mg a day"); with a preset on, "Set a goal…" adds the goal. The choice is kept in the note's frontmatter as `values: calories`, `values: "calories; goal: 2000 kcal"` or `values: "custom: caffeine in mg"`, so it reaches the workspace folder and Obsidian keeps it. The item shows only while Check with AI is on.

- Every line gets a value except headings, lines ending in ":" with lines under them, lines of one character, and lines that already have one from the calculator (a sum, or an amount like `$4.50`). Lines already in the note are asked about too, since turning values on is the request.
- Lines go to the model in groups of up to 8, two seconds after typing stops, never the line with the caret. Each line goes with the lines it sits under, as for suggestions. An answered line is not sent again in the same session.
- A value shows at the end of its line in italics with a "~", for example `~450 kcal`. It is an estimate and does not count in totals.
- Clicking it opens a card with the line, the number in an editable box with its unit beside it, "Confirm" and "Not this". "More options" holds "Insert as text" and "Remember this value". The box takes a sum too (`2*90`).
- "Confirm" keeps the value, or the number typed over it, for the line; it then shows without the "~" and counts in totals. "Not this" hides the line's value. Both are kept on the server with the note's other suggestion decisions, sealed in an encrypted workspace, so every device shows the same. A line keeps one decision, changed in place when it is decided again. Changing the line's words or the lines it sits under makes it a new line.
- "Insert as text" writes ` — 450 kcal` at the end of the line and counts it without showing the value twice.
- "Remember this value" keeps the value for these words on this device, so the same line in any note of the workspace that tracks the same thing (calories, a custom prompt) gets it without asking the model, and confirms it. It is not offered in a workspace whose notes are end-to-end encrypted, since it would keep the words in plain storage.
- Turned-down values are listed in ⋯ → Suggestions → History with "Show again". Confirmed values are not listed, and line values never count toward the per-kind counts that decide autonomy.
- The model gets a fixed prompt for values and the note's request in the user message. It never adds up: totals are worked out on the device (see [Sums in notes](../notes/sums.md)).

## Refusals

| Situation | Answer | Editor |
|---|---|---|
| AI is off | 403 "Turn on Use AI in Settings > Behaviour first." | AI layer off until the note is opened again, no message |
| No provider | 422 "Add an AI provider in Settings > Models and tools first." | Same as 403 |
| More than 8 paragraphs, one over 2,000 characters, a context over 300 characters, an `anchor_date` that is not a date, a note title over 200 characters, or more than 20 tags or a tag over 60 characters | 422 | Same as 403 |
| A values request with an unknown preset, a custom one without a prompt, a prompt over 200 characters or a goal over 100, or either on more than one line | 422 | Values pause for 30 seconds |
| More than 20 candidates, or one without an id, a known kind or a title, or a "record" without a collection | 422 "Candidates are too many (maximum is 20)", or what is wrong with the candidate | Same as 403 |
| Encrypted notes without the opt-in | 409 "Notes in this workspace are encrypted, so they are not sent to a model." | Same as 403 |
| Over 30 model requests a minute | 429 | Checking pauses for a minute and shows nothing, then goes on |
| The provider fails, or any other error | 502 with the provider's error | Checking pauses for 30 seconds. "AI didn't answer" and a Settings button show after the paragraph, or behind its dot without room, with the error on hover or in the dot's list. Settings opens Settings › Models and tools |

## Open questions and verification

- Not confirmed: the screen after a refusal other than the pauses above, and whether "Point out mistakes" shares the 30-request limit with suggestions.
- Kept tests: `clients/app/test/suggest_subject.test.ts` (which edits keep a suggestion dismissed, and people dismissed across notes). `clients/app/test/suggestions.test.ts` (finding suggestions, when one shows, sentences about the past, common words, the lines above a paragraph, messy notes). `clients/app/test/suggest_ai.test.ts` (the policy, titles, "same as", updating an accepted record, and `AiSuggester`, including "checks a paragraph for mistakes once, after the caret leaves it or the writer pauses"). Contract cases in `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/suggestions-from-a-local-model`, `ai/suggestion-refusals`, `ai/suggestions-labelled-by-decision-model`, `ai/suggestions-without-decision-model`, `ai/suggestions-labelled-by-clef-without-key`, `ai/decision-model-refusals`, `ai/decision-model-test`, `ai/suggestion-references` and `ai/suggestions-in-prose`; and in `pages.rs`, `pages/suggestion-decisions` and `pages/suggestion-decisions-sealed`. `clients/app/test/pages.test.tsx` "says on the card's date which weekday was written when it is not the date's". `clients/app/test/pages.test.tsx` "says what Auto added once, and keeps its Undo behind the paragraph's dot". `clients/app/test/suggest_after.test.ts` (where a line has room after a paragraph's last word); `clients/app/script/drive.mjs steady <text>` checks in a browser that no line moves when the caret enters a paragraph. `clients/app/test/suggest_apply.test.tsx` "the dot of the AI's proposals" (a press on the words opens nothing, the dot opens the card in both editors, one dot for two proposals on a line) and "the people on a new task's card". `clients/app/test/pages.test.tsx` "leaves the words of an open card to the person, so Add makes the only task", "adds nothing on Auto from a line written elsewhere", "keeps Auto off a line whose card was opened, when the same day is written above it", "offers nothing more from a day whose task, under another title, waits to be sent" and "leaves out of the grouped card's Add a task made elsewhere since it opened, and says so". No kept test covers where the rows and dots stand in the right margin or the "Ask about this…" comments from the screen. Values: the "estimates a value per line" case in `clients/app/test/pages.test.tsx`, the "values setting" table in `clients/app/test/line_values.test.ts`, the unit tests in `crates/aquamarine-server/src/routes/ai/values.rs`, and the value row in `pages/suggestion-decisions`. Checklist to tasks: "on Auto makes a task of every checklist item under a lead-in, titled and linked by the words as typed" and the table "on Auto makes a task of every open box of a checklist typed item by item, under one Undo line per checklist" in `clients/app/test/pages.test.tsx`.
- Not done: the Markdown export does not append confirmed values yet (the server writes the zip and does not read line values).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
