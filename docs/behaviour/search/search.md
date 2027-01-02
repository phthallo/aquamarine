# Search

## Summary

Search finds notes, tasks, projects, routines, calendar events, extension records and messages in channels by text. It is the Search screen, opened from the palette: the "Search" command, or the "Search everything for “<text>”" row that the palette shows under what the user has typed. The user types, results group by kind, and a click opens one. Pressing Enter in the box opens the first result, or asks the question when there is none and Ask is available. Filters narrow the results by type, tag, change date, task status and archived state. The Ask button, shown only when the workspace has answers turned on and a key saved, asks the notes, events and tasks a question, which is described in [ask](ask.md).

## The simple case

The user opens Search and types "budget". After a short pause the screen lists notes, tasks and projects containing "budget", each under its own heading with a count. They click a note and it opens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty: screen opens
    Empty --> Typing: first character or a filter
    Typing --> Waiting: pause under 250 ms
    Waiting --> Results: server answers
    Waiting --> Results: server unreachable (this device)
    Results --> Typing: more typing or a filter change
    Typing --> Empty: text and filters cleared
    Results --> [*]: result opened
```

### Starting

The screen opens with the box focused, placeholder "Search". While it has words, the cross at its end ("Clear search") empties it and keeps the focus. A route `search/<query>` opens with the query filled and searched at once. The palette hands over its query this way.

### Ending at once

Leaving the box empty, with no filter chosen, shows no results. Instead it shows:

- one chip for each of the Filter choices "Only notes", "Open tasks", "Changed this week" and "Archived", which applies that filter as "+ Filter" does;
- "Recent": the last 8 notes and tasks opened on this device that are still there (archived notes and deleted records drop out);
- "Searches": the last 5 searches on this device whose results were opened, by click or Enter. Clicking one searches it again;
- "Unanswered": the last 20 questions that Ask had no answer to ([ask](ask.md)).

These lists are kept per server and workspace on this device and never sent. Where notes are encrypted, the searches and questions are kept in memory only, so they last until the window closes. With nothing recent, only the chips show. Opening and leaving does nothing else.

### Becoming extended

Typing or changing a filter starts a search 250 ms after the last change. Each new change cancels the one waiting, and a slow answer to an older query never replaces the results of a newer one. Any answer shown from a question to Ask is cleared.

### While extended

- **Filters.** The search field, Ask, a chip for each filter, "+ Filter" and "Clear" are [one row](../tasks/task-filters.md#the-row). "+ Filter" opens a menu: "Type" (Notes, Tasks, Projects, Routines), "Tag" (only when some note or task has tags), "Changed" (today, this week, this month), "Task status" (Open tasks, Done tasks) and "Archived". Each choice becomes a chip such as "Only notes", "Tagged #garden", "Changed this week", "Open tasks" or "Archived". The chip's words open its choices and its × removes it. Under the choices of a tag, "Leave these out" turns it to "Not tagged #garden". "Clear" keeps the words typed. A filter with no text finds everything it allows; "Nothing matches these filters" shows when nothing does.
- **What matches.** The server matches note titles and bodies, task titles and notes, project names and other names, routine names, event titles and locations, and each enabled extension's records by the title field its manifest names and by their other names. Each word typed must be in the record, in any order, ignoring case, as a substring. Punctuation after a word (`,` `.` `;` `:` `!` `?`) is left out, so "dentist, friday" finds the same records as "dentist friday". A plural or possessive also finds the word without its ending, as a whole word: "stickers" finds "sticker", "boxes" finds "box", "parties" finds "party" and the other way round, and "printer's" finds "printer". That holds for words of English letters with at least three left, so not for "bus", "gas", "1990s" or other scripts, and not for "news", "canvas" and a few more that end in s and aren't plurals. In a word with a hyphen the last part changes: "follow-ups" finds "follow-up". A query with a word of more than 100 characters is searched only as typed. Quotation marks are searched for like any other character, so `"old stickers"` finds only records with the marks in them. A word without a letter or digit, such as "-", is left out too, unless the query has no other words. The words can be split between its title and its text, so "dentist friday" finds a note titled "Dentist" that says "moved to friday". A canvas is matched by the text of its cards and the labels of its groups and arrows. Only collections that can be mentioned (with `@` or `%`) are searched, and of each only the 500 most recently changed records. It returns at most 20 each of notes, tasks, events and records. Projects and routines have no limit. Folders and sections are not results. Events and records have no tags, status or archive, so a tag, task status or "Archived" filter leaves them out, as does a "Type" filter.
- **Close matches.** When nothing matches in any section, the same sections show what comes close, under the line "No exact matches". It is found and ordered by the rules of the assistant's `search` (AI and MCP, below), without search by meaning: other forms of a word ("budgeting" for "budget"), a near spelling of a word that no record of the section has ("buget"), or else a word that starts with the same five letters, and records with only some of the words. The filters, token scopes and archive state hold, each section has at most 20, and messages are not among them. A record without a code of the query ("COMP2511", "INV-2041", "2.50") is left out, so no other course or invoice shows for it; a code typed as two words ("COMP 2511") is two words. Names and words of up to four letters have no near spelling. Nothing is looked for when the query has fewer than two letters or only common words ("the", "and it"), or holds a link or a word of more than 100 characters. The app looks 500 ms after the answer without matches, and not for a single word of up to three letters; until it is done the screen shows neither line, and close matches of the words before stay. A row's line is around the words that matched, with the query's own words in bold. In the answer of `GET /search`, `close: true` says that these are close matches, and `close=0` asks for none. A second look that takes longer than 2 seconds finds nothing. With 5,000 notes of 3,300 characters it takes about 0.4 seconds.
- **Messages.** The server matches the text of messages in the [channels](../ai/channels.md) that are on, also of archived projects, and answers at most 20. A row has the author, the channel, the date and the line around the match. A press opens the message in its thread and marks it. "Changed" keeps those written since then, and the other filters leave messages out. Nothing is found while notes are encrypted, as channels are off then, and offline. No index helps, as for the other records: 100,000 messages of 250 characters add about 0.3 to 0.5 seconds to a search.
- **Order.** Results come best match first: the title is the query, then it starts with the query, then it holds it, then the text (or location, or another name of a project or record) holds it, then the title holds each word of the query separately, then the title and text hold them together, then the title and then both together with a word's other form. Equal matches go newest change first for notes and records, open before done and then newest change first for tasks, latest start first for events, and in their own order for projects and routines. This device's search orders the same way.
- **Dates.** A query that names a date, or part of one, also finds the daily notes on it, whose titles are YYYY-MM-DD: "december", "Dec", "decmber", "december 2026", "2026-12", "14 dec", "14th of December", "14/12", "14/12/2026", "monday", "mon 14 dec". They rank with titles that start with the query. A day and month in numbers that could each be the month ("3/4") read as the date format chosen in Settings says, and both ways when none was chosen. "may", "march", "mon", "wed", "sat" and "sun" on their own are searched only as words, and so is a year or a number alone. The server, the assistant's `search` tool and this device's search read the query with the same parser (aquamarine-core `dates/search.rs`).
- **Snippets.** When a note's body or a task's notes matched, the row shows one line of that text around the first match, with the match in bold, Markdown marks and frontmatter left out, a space for each edge of a table's cells, and "…" where it was cut. When only the separate words matched, the line is the part with the most of them, the shortest when several have as many, with each word in bold as the note has it, and there is no line when the title has them all. The line has at most 80 characters after the match, and before it 20, or more when less than 80 follow, up to 100 in all. A match of one or two Latin letters is bold only where a word starts with it, which includes the place right after a letter of another script ("讨论AI工具"), and the line is cut around such a place when the text has one. A row too narrow for the line leaves out its start first, so the match stays in view. A subtask's row says "in <parent task>". Archived items are left out unless the "Archived" filter is on, which also leaves out tasks.
- **Encrypted workspaces.** The server cannot read sealed note bodies and matches their titles only. This device searches the notes it has opened and adds those it finds to the results, the close matches too, which come before the server's. It doesn't search canvases. Sealed events are searched in this device's copy of the days it last fetched. End-to-end encrypted extension collections are not searched.
- **Headings.** Results show under "Notes", "Tasks", "Projects", "Routines" and "Events", then one heading per extension collection named after it ("Recipes"), then "Messages", each with a count. An event row shows its date and a record row when it last changed. When nothing matches or comes close, the screen says "Nothing matches “<query>”".
- **Opening events and records.** An event opens its editor, or its record when an extension owns it. A record opens in the extension view its manifest names, or else as any link to it does.
- **Enter.** It opens the first result: the first note, else the first task, else the first project (its task list), else the first routine, else the first event, else the first record, else the first message. If Enter is pressed while results are still loading, it acts when they arrive. With no results, or only close matches, it asks the text as a question when the server answered the search and the Ask button can be pressed ([ask](ask.md)), and does nothing otherwise. After a question under "Unanswered" was pressed it does nothing until the text or filters change, and after a failed Ask it asks again ([ask](ask.md)).
- **Project dots.** A project result shows a dot in the project's colour.
- **Ask.** The Ask button asks ([ask](ask.md)). It shows only when the workspace has answers turned on and a key saved, read from `/settings/ask` and read again when the device is back online. An answer shows above the results, which stay visible.
- **Dragging.** A note, project or routine row can be dragged out of the results, for example onto the page tree ([move a page](../notes/move-a-page.md)).

### Finishing

A result opens as any navigation does: a plain click waits out the double-click window and opens in the current tab; a second click opens a new tab ([navigation](../foundations/navigation.md)). A project result opens the task list filtered to that project at once. The route stays `search/<query>` in the tab it left.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Query from the palette | Opens searched. | Editing the text searches again. |
| Filter chosen | Searches again at once. | Removing the chip searches again. |
| Encrypted workspace, key on this device | Local decrypted results are added. | No effect. |
| Encrypted workspace, no key | Sealed notes match by title only. | No effect. |
| Token without a read scope | Results hold only the families the token reads. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No handler: it does nothing in the box. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | The screen closes; the text and filters are lost. | Same. A search in flight is dropped. |
| Switch workspace | Rebuilt for the other workspace. | Same. |
| Window hidden or closed | No effect. | The text is lost on close. |
| Server unreachable | Search runs over this device's records. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Sealed notes match by title only. | Same. |
| Changed elsewhere | Results are not refreshed until the next search. | Same. |
| Deleted elsewhere | A result for a deleted record can still show until the next search. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token sees only the families its read scopes allow, and no messages.

**Encryption.** See Edge cases and the [privacy model](../../privacy-model.md).

**Offline and sync.** Offline, search runs over this device's copy of notes (archived ones too, with the "Archived" filter), tasks, projects, routines and the events of the days it last fetched, and matches the same fields in the same order. Close matches are found there too, by the same code as on the server, in a worker beside the page (`clients/app/src/close_matches.ts`): about a second for 5,000 notes of 3,300 characters. Extension records are not searched offline, except the text of unread saved pages, which this device keeps ([Saved](../extensions/saved.md#offline)).

**Other devices and members.** Everyone in the workspace searches the same records.

**History and undo.** The last searches, unanswered questions and opened notes and tasks are kept on this device only (see Ending at once).

**Containers.** Search covers the current workspace only.

**Archived and locked state.** Archived records show only with the "Archived" filter ([delete and restore a page](../notes/delete-and-restore-a-page.md)). Locked notes cannot match by body.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Records of enabled extensions are searched by their title field and other names. A token sees an extension's records only with its read scope. A saved page and the note with its text are one result, under "Saved", which opens the note, also when only the text matches (`clients/app/src/saved_search.ts`). The palette shows it once too, as "Saved".

**AI and MCP.** Ask uses the same screen ([ask](ask.md)). The assistant's and MCP clients' `search` tool returns the same sections, without filters, but one shared word is always enough to match there, while this screen needs them all unless nothing has them. Order: the whole query in the title, then in the text, then titles that hold every word of it, then by how many of its words a record has, how rare they are and how close together. Equal matches go newest first, except that open tasks go before done ones, and projects and routines keep their own order. Each word also matches its other forms ("budgeting", "budget"), and "$1,975" matches "1975" and "COMP2511" matches "comp 2511". A misspelt word matches near spellings only when no record has the word itself. In Chinese, Japanese, Thai, Lao, Khmer, Burmese and Korean, a word of the query matches exactly as written, also in the middle of other text; words typed without a space between them count as one word. A date in the query finds that day's daily note, also inside a sentence. Each section holds at most 20 results; when the whole answer would pass 19,500 characters, long text in the results is shortened to the part that matches, and then the last results of the largest section are left out until it fits. The first result of each section always stays, and `cut` says what was shortened and how many were left out. Each of the first notes carries `passage`, the part that matched, and `heading`, the section it is in. When a word of the query matched nothing in any section and is in none of the results, `absent` names it as it was typed, at most 20 such words, each cut to 40 characters. Common words are not named, nor are words that can name a day or a month ("march", "tomorrow", "week"), the year beside one, a time of day ("9:30", "9 am"), or words in one of those languages written without spaces. `absent` also says what was not searched and may have the words: what the token can't read, what is end-to-end encrypted, archived notes, tags, event descriptions, records of an extension that is turned off, all but the newest 500 records of an extension's collection, and the fields of these records other than their names. Each note has a `match`: "exact" when it has every word of the query, common words aside, each code and number, and each quoted phrase as it is written, else "words". The plural, singular or possessive of a word counts. Another form ("budgeting" for "budget") or a near spelling doesn't, and numbers next to each other are separate words. A word of one letter must be there next to the same word ("vitamin A"), but not "I" or the article "a" ahead of another word ("find a plumber"). These common words must be there too: "not" and "no", "am" after a number, "US", "IT" and "ID" in capitals when the rest of the query isn't, and "May" and "Will" with a capital, unless they start the query ahead of another common word ("Will I get paid"). The note's own capitals don't count, so "US visa" is also exact on "tell us about the visa". A word or number with a sign must be there with it ("C#", "$5"), except for the "#" of a tag. A phrase in quotes, and a code of several parts such as "INV-2041/B", must be there with its words in a row, whatever marks are between them, and not as part of a longer number ("paid 5" is not in "Paid 5,000"). A daily note has the day it is for. When there are results and none in any section is exact, also with the fields that were not searched, `inexact` says so, and what was not searched in the same way as `absent`. For both, a result also has the words of its other fields that someone wrote or chose, such as its tags, description, place and names, and its own dates, such as a due date or the day of an event. Its id, its kind and the times it was made or changed don't count. When only words that name a day or a time are missing it is not sent, since a record can have these as its date. The model is told that a passage with the same in other words, or with the same number written another way, answers for a word in `absent`, and that for a code or a quoted phrase other words are not enough. The `notes_list` tool searches notes the same way when it is given a query, also among archived or starred notes, and its answer is made to fit in the same way. When it has `inexact`, `absent`, `meaning` or `cut` to say, it answers that and the notes as `items`, else the plain list.

**By meaning, for AI and MCP.** This is off unless the server's operator lists the workspace ([self-hosting](../../../crates/aquamarine-server/src/routes/docs/self-hosting.md)), and never on where notes are end-to-end encrypted. Then the notes of `search` and of `notes_list` with a query come in this order: at most 3 exact matches; the notes nearest in meaning up to place 7; the best 3 that share words and aren't there yet; the other exact matches; the rest by meaning; and last the rest that share words, up to as many notes as without it. Tasks, projects, routines, events and records, this screen and Ask stay as they are. A note that has its place by meaning, and isn't exact, has the `match` "meaning". It always has the nearest `passage`, cut to the same lengths with "…" where text is missing, and `read`, the call that reads the text around it: `notes_get` with the note's id and, where that leads to the passage, its heading. When nothing is exact, `inexact` also says that meaning gives only the nearest there are, that it wasn't found if the passages don't say it, and to search again in the words of the results. `absent` then says that a code, number or quoted phrase was not found, and that another word counts as found when a passage says the same in other words. Only the first 200 characters of the query are compared, as with words. When the server gets no answer about the query within a second, the search goes by words, and `meaning` says "Searched by words only, meaning is not available." While notes are still being prepared, `meaning` says how many of those searched are ready. A note is prepared about 2 minutes after its last change. Until then a passage that is no longer in the note isn't shown.

**Palette.** With nothing typed, the palette (Alt+K) lists the same "Recent" notes and tasks above its commands. Its server results include events, records and messages too. When neither this device nor the server has a match, close matches show as on the Search screen. The highlight stays on the row it was on, so Enter does what it does without them, and the first Down goes to the best one.

**Notifications and webhooks.** No interaction.

**Preferences.** No interaction.

## Edge cases

- A query of only spaces with no filter searches nothing.
- Each word is matched as a plain substring, so "bud" finds "budget", ranked under a note titled "Bud" or "Budget". Plurals that change the word ("shelves" for "shelf") don't match.
- Local search results can differ from the server's: they have no 20-result limit.
- A "Tag" filter lists the tags found on this device's notes and tasks only.

## Open questions and verification

- Not confirmed: whether a result for a deleted record can still show, and the screen's behaviour on a slow network beyond the 250 ms pause.
- Kept tests: `clients/app/test/search.test.tsx` "opens the first result on Enter, also when Enter comes before the results"; "asks once on Enter when nothing matches"; "doesn't ask on Enter when nothing matches and…"; "keeps the results under an answer from the Ask button"; "shows the filter chips, then recent notes, tasks and searches, while nothing is typed". `clients/app/test/search_filters.test.ts` (the filters and "archived keeps archived notes"). `clients/app/test/palette.test.tsx` "finds pages by scattered letters and hands the query to the full search"; "lists the notes opened on this device first while nothing is typed". `clients/app/test/store.test.js` "opens the daily note, a cached page and search from this device while the server is down"; "orders this device's search as the server does…"; "finds the daily notes the search … names, as the server does" (the table in `crates/aquamarine-core/src/dates/search_cases.json`, which `dates::search` tests too). Server, `crates/aquamarine-contract/tests/cases/workspace.rs`: `workspace/search-show`, `workspace/search-filters` (includes `archived=1`), `workspace/search-order`, `workspace/search-words` (the tables in `search_order.json`, close matches included, which `clients/app/test/search_order.test.ts` checks on the device too), `workspace/search-dates`, `workspace/search-events-and-records` and `workspace/search-trims-to-scopes` (events, records and close matches included).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
