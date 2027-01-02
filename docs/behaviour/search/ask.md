# Ask

## Summary

Ask answers a question from the user's notes, events and tasks. On the Search screen the user types a question and presses the Ask button; the server picks those that the question names by a day or a state, or whose text matches it, sends their text to one of the asking member's own models, and the answer appears with what it came from. Ask needs "Use AI" on and a saved model, and the member can pick which model answers in [search answers](../settings/search-answers.md). It is separate from the AI bar ([ai bar](../ai/ai-bar.md)), though both use the member's models.

## The simple case

The user has "Use AI" on and a saved model. The user types "what did we decide about pricing?" in Search and presses the Ask button. The button shows "Asking". After a few seconds a formatted answer appears, with a "Sources" list of the notes, events and tasks it used. A day the model writes as "2026-11-21" shows in the workspace's date format, "21 Nov" (with the year when it is not this year's), except in code, links, file names and times; the stored answer keeps the text as the model wrote it. AI bar replies and answers kept beside a note's words show days the same way.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Box
    Box --> Asking: Ask button, or Enter with no results
    Asking --> Answer: server answers
    Asking --> NoAnswer: the sources do not cover it, or nothing matched
    Asking --> NotSetUp: server refuses with 403
    Asking --> Failed: error or unreachable
    Answer --> Box: new text or filter
    NoAnswer --> Box: new text or filter
    NotSetUp --> NotSetUp: stays until the screen is rebuilt
```

### Starting

The Ask button shows only when the member's "Use AI" is on and the member has a model. The screen reads this from `/settings/ask` and reads it again when the device is back online. When "Use AI" is on and the member has no model, typing in the search box shows the line "Set up a model to get answers." with the link "Settings, Models" (`#/settings/models-and-tools/models`). When "Use AI" is off, neither the button nor the line shows. Pressing the button with text asks. Pressing a question under "Unanswered" asks it again (see Finishing); pressed with the keyboard, focus goes to the search box. Enter in the box then does nothing until the text or filters change, so a second or held Enter can't open a note over the answer. After an Ask that showed an error, from the button too, Enter asks the same question again until the text or filters change; a held Enter doesn't. A found note still opens with a click, or with the arrow keys and Enter. The button is disabled when the box is empty, while a question is in flight and while the device is offline, where its tooltip reads "Asking needs the server". Enter in the box, but not one that commits text being composed (an input method), asks too when the search is done and found nothing, or only [close matches](search.md); pressed while the search runs, it waits for the results. When the server didn't answer the search and the results come from the device, Enter doesn't ask, but the button does. It asks once: a held key's repeats, and Enter while a question is in flight or over its answer, do nothing. With results, Enter opens the first one, and where the button doesn't show or is disabled, Enter with none does nothing ([search](search.md)).

### Ending at once

An empty box does nothing.

### Becoming extended

While the server works the button shows "Asking". Typing again is allowed and does not cancel the question; the answer shows when it arrives, even for text that has changed since. When a second question is asked from "Unanswered" meanwhile, only its answer shows, and the first still counts for the unanswered questions. When the same question is asked twice, a reply to the older one that arrives after the newer one's is ignored.

### While extended

The server chooses at most 8 sources. First come those a question names by a day or a state:

- Events on, and open tasks due on, the days it asks about: today, tonight, this morning, this afternoon, this evening, tomorrow, the day after tomorrow, yesterday, the day before yesterday, last night, a weekday (see below), "in 2 days", a written date ("1 January 2027", "Jan 1", "2027-01-01", "1/1/2027"), this, next or last week, this, next or last weekend, and this month. "By" or "before" a day starts from today. A repeating event counts on its real dates, without skipped ones and with moved ones where they moved to.
- Tasks finished on those days, when the question looks back ("What did I do yesterday?", "Anything last week?") or says "finished", "done" or "completed". Tasks marked won't do are not among them.
- Open tasks due before today, for "overdue".
- All open tasks, for "open tasks", "tasks that are still open" and the like ("unfinished", "outstanding", "pending", "remaining", "undone"), unless the question also names a day or "overdue".

A weekday is the next one, today included, and in a question that looks back the last one, today included: "What did I do on Friday?", "Who came on Friday?", "Have I seen Omar on Friday?". Where a question can mean either, both days count: "What was planned for Friday?", "What did we decide about lunch on Friday?", "Which tasks are done on Friday?". Each day goes by the nearest word before it that says which: "What did I do on Monday and what do I have on Friday?" is last Monday and next Friday. "Next Friday" is always ahead, a week later on a Friday, and "last Friday" is the one before today.

Days are in the workspace's time zone, weeks start as "Week starts" says, and "3/4" is read by the chosen date format, or both ways when none was chosen; without a year it counts only after "on" or "due". A date without a year is the next such day; when the question looks back, the last one counts too. Words that are only sometimes a date, such as "may", "march", "sat" and "sun", count only where they can be nothing else ("on 3 May", "on Sun?"), and a day in quotation marks is a name. "This morning" counts only where it is not part of a name ("this morning routine"), and "in 2 days" only when the question is about nothing else ("How much can I learn in 2 days?" names no day). A question that names events, or meetings or appointments, gets only events by day, and one that names tasks, or says "due" or "overdue", gets only tasks. Other ranges ("from Monday to Wednesday", "since Monday", "in March", "in two weeks") are not read as days.

Of these, the ones that also match the question's other words come first: "dentist on Friday" is the dentist on Friday. Then come the rest, events by time, open tasks by due day and finished ones by when they were finished, in turns. When the question has other words, 3 of the rest have a place before what the words find, so the dentist on another day is still found. The note, the event and the task that match the words best always have a place, however many fit the day or state. When some that fit the day or state are left out, the model is told how many, so that it doesn't call its list whole.

The other places go to active notes, events and tasks that share a word with the question, ranked together, best match first, in the order that the assistant's `search` uses ([search](search.md)). An event is matched by its title and location, a task by its title and notes. Past 3 events or 3 tasks, more of them only take places that nothing else fills. Of equal events the soonest one ahead goes first. Common words such as "the" and "what" don't count. Only the first 2,000 characters of a question are searched for; the model gets all of it. Archived notes, folders and sections are not used. A finished task, one marked won't do and one in an archived project are used, with their state. A skipped date of a repeating event and an event cancelled in a connected calendar are not on the calendar, so they are not used. A canvas is matched and sent by the text of its cards, group labels and connection labels, never its JSON. A note longer than 6000 characters is cut to that: the passages that match the question best are kept, then the note's start, with "…" where text was left out. If nothing matches, nothing is sent to the model.

**Questions of several parts.** A question is split only where both sides are clearly questions of their own, so one that could be read either way stays whole. After a question mark it is split when both sentences start with an asking word such as "what", "is", "wo" or "какой", known in English, German, French, Spanish, Italian, Portuguese, Dutch and Russian. At a semicolon, the end of a line or a joining word such as "and", with or without a comma before it, it is split only in English: what follows must be how, what, when, where or why with its verb before its subject ("When is the dentist, and what did we decide about the garden fence?"), and what comes before must be a question too, with no clause that starts with an asking word ("What did Ada say when Ben asked who paid and when is the party?" stays whole). A comma alone never splits, nor does a capital after the joining word, which may start a name ("Hello and How Are You"). So "the river and the mill", "What did Prof. Lee recommend?", a list of things ("the wifi password and the passport") and text in quotation marks stay whole. A question that doesn't say what it is about is no part. That is one that starts with a verb such as "can", "do" or "is" and has no name, "a", "the", "my" or "our" next ("Can you help me?", "Do you remember?", "Is it urgent?"), one with "he", "she", "it", "they" or a form of these ("and how long is it?"), and, after a question mark, one with a single word to search for and no name, "a", "the", "my" or "our" ("What happened?"). With a word such as "it" it belongs to the question before it, or to the next one when it comes first; any other belongs to the next one, or to the one before it when it comes last. When the record that matches a part best, or one that matches it equally well, is not among the 8, it takes the place of the weakest one that no other part needs, for at most 3 parts. The records of a day or a state, and the best note, event and task by words, keep their places. A part gets nothing when no record has at least a third of its words, by how rare they are. None of this, nor what the next two paragraphs say, applies to a question of one part: its 8 sources are the best matches, copies included, each with its text.

**Copies.** For a question of several parts, a note, event or task whose text is the same as that of a better match is left out, and the next match has its place. So is an older version: one whose lines are the first lines of a better match that was changed later, when the lines after them have no number, no capital letter (which may start a name or a day), no letter of a script without capitals and no word that says no, and the better match has at most 6000 characters. The title must be the same to the letter, apart from "Copy of" before it or "(copy)" or "(conflict copy)" after it. The dates and the state must be the same too, and text from outside is never a copy of the user's own. Records with only a title are never copies, and those a question names by a day or a state always stay. The best 50 matches, the best of each part and the first 50 records of a day or a state are compared.

**How much of each.** For a question of several parts, the best 5 give their text, first the best one for each part. So do the others that match at least half as much of the question as the best match does, those the question names by a day or a state, those that a copy was left out for, and any with at most 1,000 characters. Any other gives one line: the day a note was last changed, or what is said below about an event or a task except its text, then the passage that matches best, at most 240 characters, with "…" when there is more.

With an event the model gets its day and time, its location and its description; with a repeating one, how it repeats, its dates on the days asked about (at most 7, and how many more), its previous date and its next date, or its last when none is ahead. Skipped dates are left out. A date that was moved counts at its new time. The location and description are those of the first date asked about, else of the next, else of the last; another date with a location of its own names it beside its time. A moved date is a source by itself only when its title or location differs from the event's. With a task it gets the state (open, and until when it is snoozed; finished, and on which day and at what time; or won't do), the due day, the planned time, the project and the notes. Days and times are in the workspace's time zone, an all-day event's days in its own, and the model is told today's date there. A source with an event's or a task's text is cut to 6000 characters as a note is. Text that came from a connected calendar, a calendar feed or another service is marked `untrusted`, as a clip's is. Titles, locations and project names are sent on one line of at most 300 characters, with double quotes as single ones and angle brackets as "‹" and "›", and a tag in a text that would open or close a source is broken with a backslash, so no text can pass for another source.

The text of a sealed note or event is not readable on the server, and the device does not supply it, so in an encrypted workspace it adds nothing ([privacy model](../../privacy-model.md)). Tasks are never sealed. The model is told to use only the notes, events and tasks given and to name them in square brackets. It is also told which words of the question matched nothing and are in none of the sources, and what was not searched ([search](search.md)), so that it says what isn't covered and doesn't give a near match as the answer. A source that says the same in other words, or shows the same number written another way, covers such a word; for a code or a quoted phrase other words are not enough. Words that name a day or a state are not among them. When they don't cover the question it writes a fixed marker, `AQUAMARINE_NOT_IN_NOTES`, alone on the first line. The server takes the marker out of the text and answers `unanswered: true`. The marker also counts in bold, italics or backticks, as a heading or a list item, in a block quote, square brackets, quotation marks or a code block, with all or some of its underscores escaped (`AQUAMARINE\_NOT\_IN\_NOTES`), and with text after it on its line; that text is kept and the marks around the marker are not. The line that opens a code block, and blank lines after it, don't count as the first line. A reply with nothing but the marker shows "Your notes don't answer this." Without the marker, or with one that is misspelt or later in the reply, the question counts as answered. The marker, escaped or not, is also taken out of the sources and the question before they are sent, so a note that holds it can't have it repeated. The answering model is the one set as `ask_model` when it is one of the member's own models; otherwise it is the one chosen under "Models" (the selected one, or the oldest). The request streams from the provider, so a long answer fails only when the provider stops sending, not after a fixed time.

### Finishing

The answer shows as formatted text above the search results, which stay visible under it. When nothing matched the search, "Nothing matches" is hidden while an answer shows. It is Markdown, shown without remote images. Where the model names one of the sources it was given in square brackets, as it is told to, the name shows without them, whether or not they had an answer. This holds for a title that has Markdown in it or goes on over a line's end. Names side by side get a comma between them: "[Craft][Fair notes]" shows as "Craft, Fair notes". Other square brackets stay, and so do those in code and those right after a word, as in "arr[0]". Under "Sources" the notes, events and tasks that the answer names in square brackets are listed, or all that the model was given when it names none of them. Line breaks, the kind of quotation marks, and Markdown's backslashes and marks for bold, italics, code and struck text make no difference. Neither do upper and lower case, but for a few letters: a title with "ß", "İ" or a Greek "ς" at a word's end is not found when the answer writes it as "SS", "i" or "Σ". When two sources have the name, both are listed. The longest title that fits counts, so "[Plan B]" is not the note "Plan". Each name needs its own brackets: "[Plan; Trip]" and "[Plan, Trip]" name neither, so an answer with "[Plan; Trip]" and "[Trip]" lists only "Trip". Clicking one opens it as in [search](search.md): an event that an extension owns opens its record there, and a subtask opens the task it is under. Any change to the text or filters clears the answer.

**No answer.** When the sources don't cover the question, the model's words show with all that it was given under "Closest matches" in place of "Sources". When nothing matched, the server answers 422 "Nothing matched." with `unanswered: true`, and that message shows in place of an answer, with no sources. Below either, "Linked people" lists at most 3 people from the People extension: those the question names, then those the notes read link to. Archived people are left out, and a name that is only written in a note, not linked, doesn't count. They are found on this device, so encrypted people and notes count too. A heading with nothing under it is not shown.

**Unanswered questions.** A question with no answer is kept on this device, at most 20 for each server and workspace, newest first, the same words in any case once. It is kept as the last searches are ([search](search.md)): never sent, and in memory only where notes are encrypted. Before anything is typed, Search lists them under "Unanswered". Pressing one asks it again. "Start a note" on its row opens a new note titled with the question; a title is cut to 200 characters, and the note then holds the whole question. "Remove" takes it off the list, with Undo, and focus goes to "Remove" in the next row, or in the row before when it was the last. When the list is empty, focus goes to the search box after a removal with the keyboard. A question also leaves the list when it is answered, and Undo of an earlier removal in the same window doesn't bring it back. Offline, or without a model or "Use AI", the rows show but can't be pressed; the two actions still work. An error, a refusal or a failed model neither adds nor removes a question.

When the member's "Use AI" is off, the server answers 403 "Turn on Use AI in Settings > Behaviour first."; when the member has no model, it answers 403 "Set up a model to get answers." On a 403 the screen reads `/settings/ask` again, so the Ask button goes away and the line "Set up a model to get answers." shows if it applies. This happens only when the setting changed after the screen read it, because the button is otherwise not shown. A blank question is refused with 422 "Ask something first." A person can ask at most 20 questions a minute; past that the server answers 429 and the screen shows "Too many questions. Try again in a minute." Other failures show the provider's message in place of the answer, worded as in the AI bar, for example "<name> rejected the key." The answer is not kept; leaving the screen loses it.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| "Use AI" on, a model saved | Asks. | No effect. |
| "Use AI" on, no model | No Ask button; the line "Set up a model to get answers." shows while typing. | No effect. |
| "Use AI" off | No Ask button and no line. | No effect. |
| Token with `read:notes` | May ask. Without it, refused. Events are used only with `read:calendar`, tasks only with `read:tasks`, and a task's project is named only with `read:projects`. | No effect. |
| Encrypted workspace | Sealed notes and events add nothing. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No handler. | No handler. |
| Click outside | No effect. | No effect. |
| Navigate away | Screen closes; answer lost. | The request may finish on the server; the answer is not shown, but a question with no answer is kept. |
| Switch workspace | Rebuilt. | Rebuilt. The answer is dropped: neither workspace shows it or keeps the question. |
| Window hidden or closed | No effect. | The answer is lost on close. |
| Server unreachable | Cannot ask. | An error shows. |
| Signed out | Returns to sign-in. | Same. The answer is dropped, and the question is not kept. |
| Key unavailable | Sealed notes and events add nothing to the context. | Same. |
| Changed elsewhere | Sources are read when asked. | Same. |
| Deleted elsewhere | No effect. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Everyone in a workspace reads the same notes, events and tasks, so Ask uses all of them and never another workspace's. Any member may ask once "Use AI" is on and they have a model. Each member's questions run on their own models; no workspace key exists. A workspace key saved before this change moved to the workspace's owner as their own Anthropic model, named "Anthropic", with the workspace's old model, and became their model that answers (migration `20261214100000`, contract case `ai/ask-key-moves-to-owner`). An owner who already had an Anthropic model kept theirs, and the workspace key was dropped.

**Encryption.** Sealed notes and events do not reach the model.

**Offline and sync.** Needs the server. The unanswered questions are on this device and show offline.

**Other devices and members.** No shared history.

**History and undo.** Only questions with no answer are kept, on this device. Removing one can be undone.

**Containers.** Current workspace only.

**Archived and locked state.** Archived notes are not used. Locked notes add nothing.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** "Linked people" come from People while it is on.

**AI and MCP.** Ask uses the member's models from "Models" ([models and servers](../ai/models-and-servers.md)), the same ones as the AI bar, with the same provider error messages.

**Notifications and webhooks.** No interaction.

**Preferences.** The member's "Use AI" switch and `ask_model`, which model answers ([search answers](../settings/search-answers.md)).

## Edge cases

- Ask sends the text of notes, events and tasks to the member's chosen model provider whenever it is used.
- A long question can match nothing because one of its words is in no note, even when other words match. Wording that differs from the note's ("cost" for "pricing") does not match. The user then sees the 422 message, not an answer, and the question is kept as unanswered.
- Several questions in a row each spend the member's own key; the limit is 20 a minute per person.

## Open questions and verification

- Not confirmed: what a sealed note contributes to the notes the server picks.
- Kept tests: `clients/app/test/search.test.tsx` "asks once on Enter when nothing matches"; "doesn't ask on Enter when nothing matches and…"; "offers Ask only on a model of the member's own, and says where to add one while Use AI is on"; "keeps the results under an answer from the Ask button"; "lists the events and tasks an answer used, and opens each on a press"; "opens an answer's event that an extension owns in its record, and a subtask in its task"; "shows a source's name without brackets as the server sends it to the model"; the group "questions Ask can't answer". `clients/app/test/offline_keys.test.ts` "keeps unanswered for the session…"; "keeps the 20 newest unanswered questions…"; "takes a removed question off storage…". Server, `ask.rs` "only_a_first_line_that_starts_with_the_marker_says_unanswered", "an_event_has_its_time_in_the_workspaces_zone", "a_repeating_event_has_its_dates_around_now", "an_answer_names_its_sources_by_their_titles_in_brackets" and "no_title_or_body_opens_or_closes_a_source"; `ask/copies.rs` "a_copy_differs_in_no_number_date_name_or_negation"; `crates/aquamarine-core/src/note_search.rs` "a_question_is_split_only_where_each_side_asks_something" and "a_part_finds_its_own_best_records"; by hand, on Postgres, `search_quality.rs` "ask_gives_the_model_what_answers_each_part"; `crates/aquamarine-core/src/dates/asked.rs` "a_question_names_days_and_states_but_not_by_words_that_only_look_like_them"; `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/ask-key-moves-to-owner`; `ai/ask-own-model` (including the two 403 refusals and the 422 when nothing matches); `ai/ask-says-unanswered`; `ai/ask-lists-named-sources`; `ai/ask-finds-events-and-tasks`; `ai/ask-picks-by-date-and-state`; `ai/ask-picks-by-real-dates`; `ai/ask-looks-back`; `ai/ask-covers-each-part`. The settings page is owned by [search answers](../settings/search-answers.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
