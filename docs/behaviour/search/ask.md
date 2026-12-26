# Ask

## Summary

Ask answers a question from the user's notes, events and tasks. On the Search screen the user types a question and presses the Ask button; the server picks those whose text matches the question, sends their text to one of the asking member's own models, and the answer appears with what it came from. Ask needs "Use AI" on and a saved model, and the member can pick which model answers in [search answers](../settings/search-answers.md). It is separate from the AI bar ([ai bar](../ai/ai-bar.md)), though both use the member's models.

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

The Ask button shows only when the member's "Use AI" is on and the member has a model. The screen reads this from `/settings/ask` and reads it again when the device is back online. When "Use AI" is on and the member has no model, typing in the search box shows the line "Set up a model to get answers." with the link "Settings, Models" (`#/settings/models-and-tools/models`). When "Use AI" is off, neither the button nor the line shows. Pressing the button with text asks. Pressing a question under "Unanswered" asks it again (see Finishing); pressed with the keyboard, focus goes to the search box. Enter in the box then does nothing until the text or filters change, so a second or held Enter can't open a note over the answer. After an Ask that showed an error, from the button too, Enter asks the same question again until the text or filters change; a held Enter doesn't. A found note still opens with a click, or with the arrow keys and Enter. The button is disabled when the box is empty, while a question is in flight and while the device is offline, where its tooltip reads "Asking needs the server". Enter in the box asks too when the search is done and found nothing; pressed while the search runs, it waits for the results. When the server didn't answer the search and the results come from the device, Enter doesn't ask, but the button does. It asks once: a held key's repeats, and Enter while a question is in flight or over its answer, do nothing. With results, Enter opens the first one, and where the button doesn't show or is disabled, Enter with none does nothing ([search](search.md)).

### Ending at once

An empty box does nothing.

### Becoming extended

While the server works the button shows "Asking". Typing again is allowed and does not cancel the question; the answer shows when it arrives, even for text that has changed since. When a second question is asked from "Unanswered" meanwhile, only its answer shows, and the first still counts for the unanswered questions. When the same question is asked twice, a reply to the older one that arrives after the newer one's is ignored.

### While extended

The server chooses at most 8 sources: active notes, events and tasks that share a word with the question, ranked together, best match first, in the order that the assistant's `search` uses ([search](search.md)). An event is matched by its title and location, a task by its title and notes. The best event and the best task always have a place; past 3 events or 3 tasks, more of them only take places that nothing else fills. Of equal events the soonest one ahead goes first. Common words such as "the" and "what" don't count. Only the first 2,000 characters of a question are searched for; the model gets all of it. Archived notes, folders and sections are not used. A finished task, one marked won't do and one in an archived project are used, with their state. A skipped date of a repeating event and an event cancelled in a connected calendar are not on the calendar, so they are not used. A canvas is matched and sent by the text of its cards, group labels and connection labels, never its JSON. A note longer than 6000 characters is cut to that: the passages that match the question best are kept, then the note's start, with "…" where text was left out. If nothing matches, nothing is sent to the model.

With an event the model gets its day and time, its location and its description; with a repeating one, how it repeats and its next date, or its last when none is ahead. A date that was moved counts at its new time, with its own location and description, and is a source by itself only when its title or location differs from the event's. With a task it gets the state (open, finished and on which day, or won't do), the due day, the planned time, the project and the notes. Days and times are in the workspace's time zone, an all-day event's days in its own, and the model is told today's date there. A source with an event's or a task's text is cut to 6000 characters as a note is. Text that came from a connected calendar, a calendar feed or another service is marked `untrusted`, as a clip's is.

The text of a sealed note or event is not readable on the server, and the device does not supply it, so in an encrypted workspace it adds nothing ([privacy model](../../privacy-model.md)). Tasks are never sealed. The model is told to use only the notes, events and tasks given and to name them in square brackets. When they don't cover the question it writes a fixed marker, `AQUAMARINE_NOT_IN_NOTES`, alone on the first line. The server takes the marker out of the text and answers `unanswered: true`. The marker also counts in bold, italics or backticks, as a heading or a list item, in a block quote, square brackets, quotation marks or a code block, with all or some of its underscores escaped (`AQUAMARINE\_NOT\_IN\_NOTES`), and with text after it on its line; that text is kept and the marks around the marker are not. The line that opens a code block, and blank lines after it, don't count as the first line. A reply with nothing but the marker shows "Your notes don't answer this." Without the marker, or with one that is misspelt or later in the reply, the question counts as answered. The marker, escaped or not, is also taken out of the sources and the question before they are sent, so a note that holds it can't have it repeated. The answering model is the one set as `ask_model` when it is one of the member's own models; otherwise it is the one chosen under "Models" (the selected one, or the oldest). The request streams from the provider, so a long answer fails only when the provider stops sending, not after a fixed time.

### Finishing

The answer shows as formatted text above the search results, which stay visible under it. When nothing matched the search, "Nothing matches" is hidden while an answer shows. It is Markdown, shown without remote images. Where the model names one of the sources it was given in square brackets, as it is told to, the name shows without them, whether or not they had an answer. This holds for a title that has Markdown in it or goes on over a line's end. Names side by side get a comma between them: "[Craft][Fair notes]" shows as "Craft, Fair notes". Other square brackets stay, and so do those in code and those right after a word, as in "arr[0]". Under "Sources" the notes, events and tasks used are listed; clicking one opens it as in [search](search.md). Any change to the text or filters clears the answer.

**No answer.** When the sources don't cover the question, the model's words show with what it read under "Closest matches" in place of "Sources". When nothing matched, the server answers 422 "Nothing in your notes matched." with `unanswered: true`, and that message shows in place of an answer, with no sources. Below either, "Linked people" lists at most 3 people from the People extension: those the question names, then those the notes read link to. Archived people are left out, and a name that is only written in a note, not linked, doesn't count. They are found on this device, so encrypted people and notes count too. A heading with nothing under it is not shown.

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
- Kept tests: `clients/app/test/search.test.tsx` "asks once on Enter when nothing matches"; "doesn't ask on Enter when nothing matches and…"; "offers Ask only on a model of the member's own, and says where to add one while Use AI is on"; "keeps the results under an answer from the Ask button"; "lists the events and tasks an answer used, and opens each on a press"; "says nothing matches when there is no answer, and not under one"; the group "questions Ask can't answer". `clients/app/test/offline_keys.test.ts` "keeps unanswered for the session…"; "keeps the 20 newest unanswered questions…"; "takes a removed question off storage…". Server, `ask.rs` "only_a_first_line_that_starts_with_the_marker_says_unanswered", "an_event_has_its_time_in_the_workspaces_zone", "a_repeating_event_has_its_next_date" and "no_kind_takes_all_the_places"; `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/ask-key-moves-to-owner`; `ai/ask-own-model` (including the two 403 refusals and the 422 when nothing matches); `ai/ask-says-unanswered`; `ai/ask-finds-events-and-tasks`. The settings page is owned by [search answers](../settings/search-answers.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
