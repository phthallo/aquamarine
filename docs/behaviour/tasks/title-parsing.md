# Title parsing

## Summary

When the user types a task title, the server reads dates, clock times, repeats, lengths, priorities, tags, projects and places out of the words, removes those words from the title, and the task editor fills the matching fields. "Call mum tomorrow 5pm @ home #family" becomes the title "Call mum", due tomorrow, scheduled at 17:00, location "home", tag "family". The same rules read a line sent to quick capture, so a task made from capture, from the browser extension or from the task editor gets the same fields from the same words.

The rules are fixed text matching. They do not use a language model and they do not learn. Parsing in the task editor is described here step by step. The dialog itself is in [task editor](task-editor.md); how capture splits pasted text into tasks and makes them unscheduled tasks is in [unscheduled tasks](inbox.md).

## The simple case

The user opens a new task and types "Write the notes 45m !! #work tomorrow". After a short pause the "Duration" field reads 45 min, "Priority" reads "Medium priority", "Project" shows the project whose keyword is "work", and "Due" shows tomorrow's date. Under the title a line reads "Saved as “Write the notes”". The user presses Enter. The task is saved with the clean title and those fields.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Typing: title changes
    Typing --> Waiting: 300 ms timer starts, earlier answer forgotten
    Waiting --> Typing: another keystroke (timer restarts)
    Waiting --> Asked: 300 ms with no keystroke
    Asked --> Applied: answer arrives and title is unchanged (commit)
    Asked --> Ignored: title changed meanwhile, or the server cannot be reached (discard)
    Typing --> Asked: Save pressed inside the 300 ms
    Applied --> [*]
```

### Starting

Parsing starts with a change to the title field of the task editor, for a new task or an existing one. On an existing task the answer never replaces a value the task already has: it offers it instead (see below). Opening the dialog does not parse the saved title, and pressing Save does not parse an existing task's title that was not edited. A blank title is not parsed.

### Ending at once

If the title has not changed since it was last parsed, nothing is asked again. If the server cannot be reached, or refuses the request, nothing happens and the fields stay as they are for the user to fill by hand. There is no message.

### Becoming extended

Each keystroke discards the previous answer and restarts a 300 ms timer. When the user stops typing for 300 ms, the title is sent to the server. Pressing Save before the timer ends sends it at once and waits for the answer before saving, so a title typed and saved quickly still gets its fields.

### While extended

When the answer arrives and the title has not changed since it was sent, the editor fills fields. If the title has changed, the answer is dropped.

- A field is filled only if the answer has a value for it and the user has not set that field by hand in this dialog. Fields set by the control that opened the dialog count as set by hand ([task editor](task-editor.md#modifiers)).
- Renaming an existing task never overwrites a field it already holds. When the answer has a different value for one, a chip under the title offers it with the old value, as in "Due Sat 7 Nov, was Fri 6 Nov", and a "Use" button. "Use" sets the field and turns the offer into a filled chip.
- On an existing task, each field the answer filled shows as a chip under the title, with × to put the field back as it was. A field put back with × is not filled again while the dialog is open.
- Tags from the answer are added to the tags already in the field. Others are never removed.
- Deleting a parsed word from the title puts back the field it filled, unless that field was then set by hand. The same goes for returning an existing task's title to its saved text.
- The clean title is saved only when every field the answer read went into its field. While an offer is unused, or after a chip's ×, the title is saved as typed, so the words stay.
- The line "Saved as “<clean title>”" shows under the title when the clean title will be saved and differs from what is typed.
- A new task has no chips: its fields fill as described above.

### Finishing

On save, the clean title is saved if the latest answer matches the title as typed; otherwise the title is saved as typed. The words that were read are not kept in the title.

### What is read

The rules run in this order on the whole text. Each match is removed from the title. Capitals do not matter unless noted. Days and clock times are read by the same rules note suggestions use (`crates/aquamarine-core/src/dates/phrases.rs`).

| Words | Result |
|---|---|
| "every monday" to "every sunday" (also "mondays") | Repeats weekly; due on the next such day |
| "every day", "daily", "every weekday", "weekdays", "every week", "weekly", "every month", "monthly" | Repeats daily, on weekdays, weekly or monthly ([recurrence](recurrence.md)) |
| "at 24:00" | Midnight at the end of the day |
| "45m", "45 min", "45 mins", "45 minutes" | Length in minutes (1 to 3 digits) |
| "1.5h", "2 hr", "2 hrs", "2 hours" | Length in hours, turned into minutes |
| "!low", "!med", "!medium", "!high" | Priority 1, 2, 2, 3 |
| "!", "!!", "!!!" as a word by itself | Priority 1, 2, 3 |
| "#word" | The active project whose keyword or name (spaces as hyphens) is "word"; if none, the tag "word" |
| "5pm", "at 5pm", "5:30 pm", "3p", "9:30a", "12am" | Clock time. 12am is midnight; "13pm" is not a time. |
| "at 9:30", "15:00", "@ 9:30" | Clock time; a one-digit hour from 1 to 6 is afternoon ("at 2:30" is 14:30), "02:30" is as written |
| "@ 5", "3ish", "at 3" at the end of a clause or before a day | Clock time; 1 to 7 is afternoon or evening |
| "noon", "midday", "midnight" | Clock time |
| "2-4pm", "11am-12:30pm" | Clock time at the start of the range |
| "2026-11-05" | Due date |
| "december 4th", "4 dec", "the 4th of december", "dec 4, 2027" | Due on that day, the next one from today unless a year is written. "may" and "march" need an ordinal, "of", a year, or "on", "by" or "due" before them. |
| "11/20", "20/11", "20/11/2027" | Due date, read in the order of the user's date format; with no format chosen, only when one part is over 12. "1/2" to "3/8" are fractions. |
| "today", "tdy", "tomorrow", "tmr", "tmrw" | Due date |
| "eod", "end of day", "eow", "end of the week", "eom", "end of month" | Due today, this Friday (today on a Friday), or the last day of the month |
| "monday" to "sunday", "tue", "tues", "weds", "thu", "thur", "thurs", "fri", also with "on", "next" or "nxt" | Due on the next such day, never today: on a Tuesday, "tuesday" means next Tuesday |
| "mon", "wed", "sat", "sun" | The same, only after "on", "next", "by", "due", "before", "until" and the like, before a clock time, as "wed.", or as a line's label ("mon: gym") |
| "fridy", "tomorow", "2moro", "on saterday" | A day written with a typo; counts only when no day is written correctly |
| "next week", "nxt wk" | Due on the Monday of next week |
| "in 3 days", "in a week", "in two wks" | Due that many days or weeks from today |
| "by 15", "due 15th" | Due on that day of this month, or of next month if it has passed. Days after 28 count as 28. |
| "@word" | The active project whose keyword or name (spaces as hyphens) is "word"; the words after it stay in the title |
| "@ the office", "@home" | Location, to the end of the line or the next comma, or the project whose full name that is. Needs a space or the start of the line before the "@", so an email address is left alone. |

A clock time without a date schedules the task today and sets no due date. A day with a clock time sets the due date and schedules the task on that day at that time, however the two are written ("tomorrow 7pm", "7pm tomorrow", "at 7pm, tomorrow"). If a project has the keyword or name, its hashtag sets the project; a second project hashtag replaces the first. If everything in the title is read, the original text stays as the title: typing only "tomorrow" gives the title "tomorrow" and a due date.

Capture applies the same rules to each line ([unscheduled tasks](inbox.md)). The browser extension and Slack capture use capture too.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New task | Every field is open to parsing, except those the control that opened the dialog set. | A field the user edits is protected from then on. |
| Existing task | Every field is open to parsing, including ones with saved values. | Same. |
| Project hashtag | Active projects only. An archived project's keyword gives a tag instead. | No effect. |
| Offline | No parsing; fields are filled by hand. | No effect. |
| Encrypted workspace | Same; the title goes to the server in plain text ([privacy model](../../privacy-model.md)). | No effect. |
| Member (not owner) | Same. | No effect. |
| Token scope | A client using the API needs a scope that reads tasks. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the dialog; nothing parsed is kept. | Same; an answer still arriving is ignored. |
| Click outside | Closes the dialog. | Same. |
| Navigate away | Cannot happen; the dialog is modal. | Same. |
| Switch workspace | Cannot happen with the dialog's keyboard focus. Not confirmed. | Not confirmed. |
| Window hidden or closed | Nothing to keep. | The pending timer and answer are lost. |
| Server unreachable | No parse; the user fills fields by hand. | An answer that fails is ignored. Saving still works and is queued. |
| Signed out | The dialog goes with the session. | Same. |
| Key unavailable | Cannot happen. Titles of tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | No effect. | No effect on the typed title. |
| Deleted elsewhere | No effect. | No effect. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can parse. An API client needs the scope that reads tasks, even though the call is a POST.

**Encryption.** The title is sent to the server in plain text to be parsed, in an encrypted workspace too. Tasks are not encrypted.

**Offline and sync.** Parsing needs the server and is not queued. Everything it fills in is saved like any other field.

**Other devices and members.** No interaction until the task is saved.

**History and undo.** No undo. A field the parse filled is changed by hand.

**Containers.** A hashtag chooses a project by its keyword or name ([projects](projects.md)).

**Archived and locked state.** Archived projects are not matched.

**Workspace folder.** No interaction. A line typed in a task list file in the workspace folder is not parsed ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Extensions that call the parse endpoint need the scope that reads tasks.

**AI and MCP.** No interaction. Parsing does not call a model.

**Notifications and webhooks.** No interaction. Parsing creates nothing.

**Preferences.** The workspace time zone decides what "today" and "tomorrow" mean and the zone of a clock time.

## Edge cases

- **A day word inside another word.** A day word followed by an apostrophe and a letter ("tomorrow's", "Friday’s", "next week's") is left in the title and sets no date. A closing quote after it ("'call mum tomorrow'") still counts. A title that starts with a weekday ("Monday meeting notes") has the weekday read as a due date.
- **An impossible date** ("2026-02-30", "late at 24:30") is left in the title and sets nothing.
- **Priority marks** need a space or the start before them. "Fix it!" is left alone, but "Fix it !" is priority 1.
- **A project keyword in capitals** matches; a tag keeps the capitals typed.
- **Two dates** in one title: the first one written correctly wins and the other stays in the title.
- **Several clock times:** the one next to the day wins, or else the first one.
- **Time zone of the clock time.** The server builds the time in the workspace time zone; the editor shows it on the workspace's clock too.
- **A line that is only fragments** keeps its text as the title.

## Open questions and verification

- **Looks like a bug (low): a title that is edited and still holds a day word is parsed.** A user who edits "Monday meeting notes" gets its due date set to the next Monday unless that field was set by hand in the dialog.
- Kept tests: `clients/app/test/task_editor.test.tsx` "renaming an existing task with a date in the title keeps its due date and offers the new one" (a table of phrasings: "on Saturday", "sat", "next week", "tmrw"); "puts a field back when its fragment is deleted from the title, unless it was set by hand". unit tests in `crates/aquamarine-core/src/dates.rs` (task lines) and `crates/aquamarine-core/src/dates/phrases.rs` (the day and time rules, shared with note suggestions); `a_parse_answers_in_the_workspace_zone_with_project_ids` in `crates/aquamarine-server/src/routes/captures.rs`. Contract case `tasks/parse`. `clients/app/test/task_editor.test.tsx` "fills fields from the parsed title and saves the cleaned title with the placement"; "parses the title before saving when Enter comes inside the debounce"; "keeps a field the person set by hand when the title parses later". The editor tests use a stand-in server that reads only "!high", "#tag", "@ place" and "tomorrow"; no kept test covers "next week", "by 15" or the ISO date.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
