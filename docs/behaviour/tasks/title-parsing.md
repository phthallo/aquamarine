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

Parsing starts with a change to the title field of the task editor, for a new task or an existing one. Opening the dialog does not parse the saved title, and pressing Save does not parse an existing task's title that was not edited. A blank title is not parsed.

### Ending at once

If the title has not changed since it was last parsed, nothing is asked again. If the server cannot be reached, or refuses the request, nothing happens and the fields stay as they are for the user to fill by hand. There is no message.

### Becoming extended

Each keystroke discards the previous answer and restarts a 300 ms timer. When the user stops typing for 300 ms, the title is sent to the server. Pressing Save before the timer ends sends it at once and waits for the answer before saving, so a title typed and saved quickly still gets its fields.

### While extended

When the answer arrives and the title has not changed since it was sent, the editor fills fields. If the title has changed, the answer is dropped.

- A field is filled only if the answer has a value for it and the user has not set that field by hand in this dialog. Fields set by the control that opened the dialog count as set by hand ([task editor](task-editor.md#modifiers)).
- An existing task's fields do not count as set by hand. Typing a title with a date into an existing task replaces its due date unless the user changed the "Due" field in this dialog.
- Tags from the answer are added to the tags already in the field. Others are never removed.
- A field is never cleared. Deleting the word "tomorrow" from the title leaves the due date as it is. Each filled field can be changed by hand.
- The line "Saved as “<clean title>”" shows under the title when the clean title differs from what is typed.

### Finishing

On save, the clean title is saved if the latest answer matches the title as typed; otherwise the title is saved as typed. The words that were read are not kept in the title.

### What is read

The rules run in this order on the whole text. Each match is removed from the title. Capitals do not matter unless noted.

| Words | Result |
|---|---|
| "every monday" to "every sunday" (also "mondays") | Repeats weekly; due on the next such day |
| "every day", "daily", "every weekday", "weekdays", "every week", "weekly", "every month", "monthly" | Repeats daily, on weekdays, weekly or monthly ([recurrence](recurrence.md)) |
| "5pm", "at 5pm", "5:30 pm", "9am", "12am" | Clock time. 12am is midnight. |
| "at 9:30" | Clock time in 24 hours; needs "at" |
| "45m", "45 min", "45 mins", "45 minutes" | Length in minutes (1 to 3 digits) |
| "1.5h", "2 hr", "2 hrs", "2 hours" | Length in hours, turned into minutes |
| "!low", "!med", "!medium", "!high" | Priority 1, 2, 2, 3 |
| "!", "!!", "!!!" as a word by itself | Priority 1, 2, 3 |
| "#word" | The active project whose keyword or name (spaces as hyphens) is "word"; if none, the tag "word" |
| "2026-11-05" | Due date |
| "today", "tomorrow", "tmr", "tmrw" | Due date |
| "monday" to "sunday", also "on monday" and "next monday" | Due on the next such day, never today: on a Tuesday, "tuesday" means next Tuesday |
| "next week" | Due on the Monday of next week |
| "by 15", "due 15th" | Due on that day of this month, or of next month if it has passed. Days after 28 count as 28. |
| "@ the office", "@home" | Location, to the end of the line or the next comma. Needs a space or the start of the line before the "@", so an email address is left alone. |

A clock time without a date is today. A clock time with a date schedules the task on that date at that time. If a project has the keyword or name, its hashtag sets the project; a second project hashtag replaces the first. If everything in the title is read, the original text stays as the title: typing only "tomorrow" gives the title "tomorrow" and a due date.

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
- **Abbreviations are not read.** "tue", "5 Nov", "11/5" and "in 3 days" are left in the title.
- **Priority marks** need a space or the start before them. "Fix it!" is left alone, but "Fix it !" is priority 1.
- **A project keyword in capitals** matches; a tag keeps the capitals typed.
- **Two dates** in one title: the later rule in the table wins.
- **Several clock times:** the last one read wins.
- **Time zone of the clock time.** The server builds the time in the workspace time zone; the editor shows it on this device's clock. Not confirmed.
- **A line that is only fragments** keeps its text as the title.

## Open questions and verification

- **Looks like a bug (low): a title that is edited and still holds a day word is parsed.** A user who edits "Monday meeting notes" gets its due date set to the next Monday unless that field was set by hand in the dialog.
- **Product question:** should deleting a word from the title clear the field it filled? Today it does not.
- **Product question:** should an existing task's title edit replace its saved due date?
- Kept tests: server unit tests in `crates/aquamarine-server/src/routes/captures.rs`: `one_line_gives_duration_priority_tags_project_and_date`; `weekday_names_go_to_the_next_such_day`; `a_clock_time_schedules_the_task_on_its_day`; `every_weekday_name_repeats_weekly_from_the_next_such_day`; `a_place_after_an_at_sign_runs_to_the_end_of_the_line`; `priority_words_bangs_and_tags`; `hours_become_minutes_and_the_title_survives`; `a_day_word_inside_a_longer_word_stays_in_the_title`; `dates_by_number`. `clients/app/test/date_phrases.test.ts` "reads no day in a possessive" for the note parser. Contract case `tasks/parse`. `clients/app/test/task_editor.test.tsx` "fills fields from the parsed title and saves the cleaned title with the placement"; "parses the title before saving when Enter comes inside the debounce"; "keeps a field the person set by hand when the title parses later". The editor tests use a stand-in server that reads only "!high", "#tag", "@ place" and "tomorrow"; no kept test covers "next week", "by 15" or the ISO date.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
