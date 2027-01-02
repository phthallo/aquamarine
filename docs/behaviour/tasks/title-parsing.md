# Title parsing

## Summary

When the user types a task title, the parser reads dates, clock times, repeats, lengths, priorities, tags, projects and places out of the words, removes those words from the title, and the task editor fills the matching fields. "Call mum tomorrow 5pm @ home #family" becomes the title "Call mum", due tomorrow, scheduled at 17:00, location "home", tag "family". The same rules read a line sent to quick capture, so a task made from capture, from the browser extension or from the task editor gets the same fields from the same words.

The rules are fixed text matching in `crates/aquamarine-core`. They do not use a language model and they do not learn. The app runs them on the device, built as WebAssembly, so the title is never sent to be read; the server runs the same code for capture and for `POST /parse`. Parsing in the task editor is described here step by step. The dialog itself is in [task editor](task-editor.md); how capture splits pasted text into tasks and makes them unscheduled tasks is in [unscheduled tasks](inbox.md). What else a typed line could be for (an event, a routine, a workflow, a filter or a move of many tasks) is under [Readings](#readings).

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
    Asked --> Ignored: title changed meanwhile (discard)
    Typing --> Asked: Save pressed inside the 300 ms
    Applied --> [*]
```

### Starting

Parsing starts with a change to the title field of the task editor, for a new task or an existing one. On an existing task the answer never replaces a value the task already has: it offers it instead (see below). Opening the dialog does not parse the saved title, and pressing Save does not parse an existing task's title that was not edited. A blank title is not parsed.

### Ending at once

If the title has not changed since it was last parsed, it is not read again.

### Becoming extended

Each keystroke discards the previous answer and restarts a 300 ms timer. When the user stops typing for 300 ms, the title is read. Pressing Save before the timer ends reads it at once and waits for the answer before saving, so a title typed and saved quickly still gets its fields. The first read after the app opens waits for the WebAssembly to load.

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
| "every monday" to "every sunday" (also "each", "mondays" and "mon") | Repeats weekly; due on the first such day, today included |
| "every mon and wed", "every mon-fri", "every tue to thu", "every other thursday" | Repeats on those days, or every second week; due on the first such day. "every mon-wed-fri" is three days. A misspelt day after "every" or "each" is read as the day that it is closest to ("every tuesdy and thursday"). |
| "standup mon-fri 9am", "bar work tue to sat 10am", "gym mon, wed and fri 7am": a range or a list of three or more days from a Monday or Tuesday, with a clock time in the line and no "every" | Repeats on those days, as "every mon-fri" does. The next two rows have the days that do not repeat. |
| "gym tues and thurs", "gym mon, wed and fri", "call ana mon or tue": a list of days that does not repeat | The days stay in the title. It is due on the next of them, never today, or on the other date in the line. "Gym next mon and wed" is due on the same day as "gym next mon". With "starting friday" or "from next week", it is due on the first of its days from then on. Both also apply to the next row. After "last" the days set no due date. A list does not repeat for the reasons in the next row, with "or", or in a question, so two days with a time do not repeat ("gym mon and wed 7am"). Days that each have a time stay in the title with their times, and one of them sets the due date and usually the time: "gym mon 7am and wed 8am" is due on Monday at 7:00. In "report due friday, monday call bank", only Friday is read. "Wed sat", "sun sat" and "sat mon" are also words, so they are a list only right before a clock time ("gym wed sat 9am"), and not after an "and", a name inside the line or a word such as "we" or "the": "sam and priya wed saturday 2pm" is due on Saturday, and "wed" stays in the title. |
| "conference mon-fri", "cabin thu-sun 5pm": a range of days that does not repeat | The days stay in the title. It is due on the first of them, or on the other date in the line ("camp mon-fri 12 jan"). A range does not repeat without a clock time, with fewer than three days, or from a day other than Monday or Tuesday. It also does not repeat after "next", "this" or "coming", with "this week", "last week", "past month" or the like in the line, with a word such as "conference", "trip", "training", "away", "day off", "finals", "open" or "worked", before "except", "but" or "not" with a day ("standup mon-fri 9am except wed"), or as in "move standup mon-fri to 9am". Days also do not repeat in a line that starts by asking to move, cancel, skip or book something ("cancel gym mon-fri 7am"), or by saying what was done ("ran mon-fri 7am"). With "this week", it is due on the first of its days that is left in the week, and with "last week" its days set no due date. This row is only for days joined by a dash: "move standup mon to fri 9am" is due on Friday. It does not cover a question or "last mon-fri". Days in quotes, code, square brackets or a web address, or joined to a longer word ("mon-fri.pdf"), stay in the title and set nothing. |
| "starting 12 jan", "from 12 jan" in a line with one of the repeats in this table, or "starting friday" right after the repeat | The first due day is the first day of the repeat on or after that date: "gym every monday starting 12 jan" is due on Monday 18 January when 12 January is a Tuesday. A date without a year that passed in the last two months has started the repeat already, so the first due day is the next of its days. "starts" and "beginning" work the same, and so do the short day names ("gym every day starting mon"), but for "from sun". An event is on the date itself. The words stay before "to" ("from tomorrow to 12 jan") and with a repeat that a task does not read: "water plants every other day starting 12 jan" keeps its whole title and is due on 12 January. |
| "until 12 dec", "until friday" after one of the repeats in this table, with only times, a length, a part of the day, a first day, tags, a priority or a place between them ("every tue 7am for 45 min until 12 dec"), or right before the repeat | The repeat ends on that day, which is not a due date. "till", "through", "ends", "ending", "finishing", "up to" and common misspellings of "until" work the same. After other words, an end counts only when nothing but those details follows it ("every tue gym with sam until friday"), and words other than "until" and "till" then need a date. An end before the first date stays in the title. In a line with a repeat, "until", "through", "ends" or "except" with a day anywhere else stays in the title and sets no due date: "walk through friday market every week" is "walk through friday market". The words also stay after a repeat that a task does not read ("every other day until 12 jun"). "for 10 weeks" stays in the title. |
| "every day", "daily", "every weekday", "every week day", "weekdays", "every week", "weekly", "every month", "monthly" | Repeats daily, on weekdays, weekly or monthly ([recurrence](recurrence.md)). "daily", "weekly" and "monthly" before the thing they describe are part of its name and stay in the title: "run my weekly review", "monthly invoice to Sam". Before a chore they repeat it: "weekly clean the bathroom". So they do at the start of a line with a time and no day ("daily meds 8am", but not "weekly review friday 4pm"), and before "morning", "evening" or "online" at the end ("take meds daily morning"). |
| "remind me to", "reminder to", "remember to", "don't forget to" at the start, also with "please" or "can you" before it, a day or time inside it ("remind me tomorrow to") or a typo | Nothing: the words leave the title, so "remind me tomorrow to call the venue" is "call the venue", due tomorrow. "remember the milk" and "remind me that…" stay whole. |
| "at 24:00" | Midnight at the end of the day, which is 00:00 of the next: "gym friday at 24:00" is Saturday at 00:00, and "gym every friday at 24:00" repeats on Saturdays as an event |
| "45m", "45 min", "45 mins", "45 minutes" | Length in minutes (1 to 3 digits). A "for" before a length goes with it, unless the "for" belongs to the words after the length: "pay for 2 hours parking" is "pay for parking". Of two, one goes: "book room for 2 hours for party" is "book room for party". |
| "1.5h", "2 hr", "2 hrs", "2 hours" | Length in hours, turned into minutes |
| "!low", "!med", "!medium", "!high" | Priority 1, 2, 2, 3 |
| "!", "!!", "!!!" as a word by itself | Priority 1, 2, 3 |
| "#word" | The active project whose keyword, name or other name (spaces as hyphens) is "word"; if none, the tag "word" |
| "5pm", "at 5pm", "5:30 pm", "3p", "9:30a", "12am" | Clock time. 12am is midnight; "13pm" is not a time. |
| "at 9:30", "15:00", "@ 9:30" | Clock time; a one-digit hour from 1 to 6 is afternoon ("at 2:30" is 14:30), "02:30" is as written |
| "@ 5", "3ish", "at 3" at the end of a clause or before a day | Clock time; 1 to 7 is afternoon or evening |
| "3.30pm", "3.30 am" | Clock time. "3.30" without "am" or "pm" may be a price or a version, so it is not a time. |
| "15h30", "at 9h30", "fri 10h30" | Clock time. "2h30" and "10h30" without "at" or a day beside them may be a length, so they are not times, and nor is a number after "for". |
| "at 1500", "fri 0930" | Clock time. Without "at", the number must start with a zero and follow a day, because "1500" may be an amount. After "at" it must end its clause or come before a day, and the words before it must not be about a price ("sell the bike at 1500"). |
| "3 o'clock", "3 oclock", "half past 3", "half 3" | Clock time, and "half 3" is half past three. Without "am" or "pm", 1 to 7 is afternoon or evening. "Half 3" without "past" must end its clause or come before a day ("half 3 apples"). |
| "noon", "midday", "midnight" | Clock time |
| "2-4pm", "11am to 12:30pm" | Clock time at the start of the range, and its length unless the line names one. Without "am" or "pm", the start is read as a single time is and the end is the first such time after it: "2-3:30" is 14:00 to 15:30, "10-2:30" is 10:00 to 14:30 and "22-6:30" ends the next morning. An hour over 12 or with a zero first is as written, and so is the start before such an end ("6:00-14:00"). A task that the server reads from a capture (browser extension, integrations) gets only the start. After "to", a number without minutes, am or pm ends a range only after a time with am or pm and before the end of the line, a comma, a day or a word such as "with" ("2pm to 4 friday", not "5pm to 3 clients"), and never after "at" ("text at 5pm to 3"). In a line that asks to move, change or cancel something ("shift the review 3pm to 4pm"), "to" gives a new time, so it makes no range |
| "2026-11-05" | Due date |
| "december 4th", "4 dec", "the 4th of december", "dec 4, 2027" | Due on that day, the next one from today unless a year is written. "may" and "march" need an ordinal, "of", a year, a capital after the day ("12 May"), "on", "by" or "due" before them, or a clock time after them ("12 may 9am"). |
| "11/20", "20/11", "20/11/2027" | Due date, read in the order of the user's date format; with no format chosen, only when one part is over 12. "1/2" to "3/8" are fractions. |
| "today", "tdy", "tomorrow", "tmr", "tmrw" | Due date |
| "last night", "last nite", "lastnight", "last-night", "yesterday", "yday", "yest", "yesterday evening", "the other night", "the other day", also with a typo | Nothing: a task is not planned for a day already gone. The words stay in the title, and so does a clock time that goes with them. An event reads them, and [readings](#readings) says when a time goes with them. |
| "eod", "end of day", "eow", "end of the week", "eom", "end of month" | Due today, this Friday (today on a Friday), or the last day of the month |
| "monday" to "sunday", "tue", "tues", "weds", "thu", "thur", "thurs", "fri", also with "on", "next" or "nxt" | Due on the next such day, never today: on a Tuesday, "tuesday" means next Tuesday |
| "mon", "wed", "sat", "sun" | The same, only after "on", "next", "by", "due", "before", "until" and the like, before a clock time, as "wed.", or as a line's label ("mon: gym") |
| "fridy", "tomorow", "2moro", "on saterday" | A day written with a typo; counts only when no day is written correctly |
| "next week", "nxt wk" | Due on the Monday of next week |
| "in 3 days", "in a week", "in two wks" | Due that many days or weeks from today |
| "by 15", "due 15th" | Due on that day of this month, or of next month if it has passed. Days after 28 count as 28. |
| "@word" | The active project whose keyword, name or other name (spaces as hyphens) is "word"; the words after it stay in the title |
| "@ the office", "@home" | Location, to the end of the line or the next comma, or the project whose full name that is. Needs a space or the start of the line before the "@", so an email address is left alone. |

A clock time without a date schedules the task today and sets no due date, unless the time goes with a day already gone. A day with a clock time sets the due date and schedules the task on that day at that time, however the two are written ("tomorrow 7pm", "7pm tomorrow", "at 7pm, tomorrow"). If a project has the keyword or name, its hashtag sets the project; a second project hashtag replaces the first. A word that only leads to the date is taken out of the title with it: "by", "due", "on", "this" before a weekday, "for" when the date ends the title, and "to" after a word such as "moved". "library books back by monday" gives "library books back", and "moved the plumber to friday" gives "moved the plumber". After "until", "till", "before", "after", "from", "starting", "starts", "beginning", "no later than" and a "to" or "for" that stays, the date stays in the title too, and is still set: "don't pay the invoice until friday", "essay before friday", "start diet from monday", "move the plumber to friday". Brackets around the date go too, and so does the comma or dash before a word that was taken out at the end of the title. The word stays when it belongs to the rest of the title, as in "stand by friday", "log on tomorrow", "turn the heating on tomorrow", "lights on 5pm", "what to look for tomorrow" and "rent is due friday". If everything in the title is read, the original text stays as the title: typing only "tomorrow" gives the title "tomorrow" and a due date.

Capture applies the same rules to each line ([unscheduled tasks](inbox.md)). The browser extension and Slack capture use capture too.

### Readings

A single line that starts with what was done ("finished my weekly review, felt good", "just booked the dentist") scores at most 60 for every reading, unless it is a filter, so the composer writes it to the journal. A plan after a comma or the end of a sentence, with a day still ahead, keeps its score: "forgot milk, buy tomorrow", "did sam reply? chase friday". "sat" is Saturday in a line with a time ("sat 5pm dentist"), except after "I" or "we" ("I sat with mum at 5pm").

What was arranged can still be ahead. With a clock time, a line that starts or ends with "booked", "scheduled", "confirmed" or a similar word is an event: "booked plumber friday 3pm", "plumber booked for friday 3pm". One that starts with something to do is a task: "check the hotel is booked tomorrow 5pm". With a day and no time it is read as if it were not arranged yet: "booked plumber friday" is a task, and "booked dentist friday" is an event on that day, as "dentist friday" is. A line that starts with "told", "asked", "texted" or a similar word is a plan only when it names both a day ahead and a time: "told sam lunch friday 1pm".

A line that says something existing changed, and names it, has a request to the assistant as its first reading, at 90: "the choir rehearsal moved to thu 7 jan 5pm", "dentist fri cxl", "rehearsal thu 5pm instead of wed". The words are moved, rescheduled, postponed, pushed back, brought forward, cancelled, called off, "now at" and "instead", also misspelt or as "resched" and "cxl". An event followed by another sentence that is not about it, or by what somebody owes or promised, has the journal as its first reading, at 90: "dentist fri 3pm. need milk", "choir fri 4pm, nora owes me the forms". The line's other readings keep their scores, for a member without the AI. These lines get neither:

- one that asks for the change, or tells someone of it: "cancel gym friday", "tell sam the gym is cancelled friday";
- one in which the word describes something or is in a name: "postponed exam thu 9am", "refund for cancelled flight fri", "The Cancelled Show fri 8pm", "instead of gym: swim fri 6pm";
- one that names nothing that changed ("moved it to friday"), isn't sure ("if gym is cancelled"), ends in "?" (only for a change), or is about a day already gone ("class at 9 yesterday was cancelled");
- an event followed by its address or by more about it: "dentist fri 3pm. 12 mill st", "party sat 8pm. bring wine";
- a task box, several lines, or more than 100 words.

In the readings, a task or an event of several sentences is named by the one that gives its day, and has the others in `notes`: "call mum friday. I need to tell her about the baby". The title that the task editor and capture read keeps every sentence.

The same parser also says what else a typed line could be for, as a list of readings, each with a score from 0 to 100, highest first. Close readings are all kept, for the composer to offer as choices. No screen shows them yet; `POST /parse` answers them as `readings`, and the app reads them on the device with `readings` in `clients/app/src/quick_parse.ts`. The code is `crates/aquamarine-core/src/dates/intent.rs`.

| Reading | Read from | Example | Gives |
|---|---|---|---|
| Task | Every line; always one of the readings | "call mum tomorow 5pm" | The fields above, one task for each line capture would make, or for each deadline in a single line |
| Event | A day, a time or a repeat, ranked higher with words such as lunch, meeting, dentist or class, and higher again with a time range, which alone makes it the first choice ("label the shelf 12:00 to 13:15") unless the line has a priority or a member's "@name", ends in "?", is about a past day, names another time or length too ("study 45 min 2-4pm") or asks to move, change or cancel something. A day that something is due by ("meeting notes by friday") ranks it below the task | "lunch with sam friday 12:30" | Title, date, time, length, repeat rule, place, tags, project |
| Routine | The word "routine" (also misspelt), or three or more steps with lengths | "bedtime rutine on weekdays at 9pm - brush teeth 2 min then read for 20 minutes" | Name, days, time, steps with their minutes |
| Workflow | A repeat or a time with work for the AI after it; "every 2 hours"; "when a task is completed", "whenever I add a note" and other changes | "evry friday at 4pm send me a recap" | The start in the workflow form's fields, and the rest as instructions |
| Filter | "show", "find", "list", "what's" and the like followed only by things to filter on, or a line of only those ("overdue tasks") | "shwo me tasks due this week #work" | The task filter's fields: status, tag, project, first and last day, lowest priority, text |
| Move | "move", "push", "reschedule", "postpone", "bump" and the like, with "all", "everything" or something to filter on, and a day, a project or "by a week" after it | "push everything due today to tomorrow" | The filter, and the day, project or number of days to move by |
| Request | "summarise", "compare", "explain", "translate", "draft", "find", "search", "tell me", "show me" or "give me" with words after it that make it a request to the assistant, when no other reading but a filter is surer than a plain line; or a line that says something existing changed. English only | "compare these two quotes" | Nothing more |
| Journal | An event with something else written after it. English only | "dentist fri 3pm. need milk" | Nothing more |

- In the write box of another day's page, a task or an event that names no day is on that page's day, at the time in the line if it has one: "gym at 5pm" typed on Tomorrow is tomorrow at 17:00. A day in the words is counted from the real today, so "today", "tonight", "friday" and "every friday" mean the same on every page. "every weekday" and "every mon and wed" are on the first such day from the real today. "today's slides" and "tonight's game" name no day. The chips name the day.
- In the write box and in the offers for pasted lines, a task or an event that repeats counts today only while its time is still ahead, or when it has no time: "gym every tuesday 7am" typed on Tuesday afternoon starts next Tuesday. `POST /parse` and the task and event editors give today.
- An event that repeats starts on its first meeting whose start and end both exist on the clock: when the clocks go forward over 02:30 on Sunday, "every sunday 2:30am" starts a week later. An hour that the clocks repeat is read as its first time, and the event keeps its length on the clock.
- A line that is only one thing to move ("move milk to tomorrow") is a task, not a move.
- An event with "last night" or "yesterday" is dated the day before. With a clock time in the line, the past day counts only when the time goes with it: the two stand together ("dinner last night 7pm"), only who or where is between them ("dinner last night with sam 7pm"), or one of them starts a line of one statement ("last night: dinner with sam 7pm"). Otherwise the time is today's and the past day stays in the title ("call mum at 5pm, missed her call yesterday", "was sick yesterday, 3pm doctor"). The same holds when a word such as "booked", "moved", "cancelled" or "said" stands before the second of the two, because the past day may be when that was done ("yesterday booked dentist 3pm", "3pm dentist booked yesterday").
- With a past day and no clock time ("dinner with sam last night was so good"), Event is offered but not picked, so the line goes to the journal. The same goes for a bare hour in a line that says how it went ("dinner at 7 last night was amazing").
- After "last night", a clock time from 5 to 11 without am or pm is in the evening, 12 is midnight and 1 to 4 is after midnight, so "last night 2:30" is today at 02:30. "Yesterday evening at 4" is 16:00. A time with "am" is today's: "last night 5am" is today at 05:00.
- "The other night" gives no date, and a clock time beside it stays in the title. The composer's Event chip then shows today, the day the event is saved on.
- A coming day, "today", "tonight" or "this evening" in the same line wins over a past one. A past day is not the event's day when it is in quotes (`watch "Yesterday"`) or only describes something ("the photos from last night", "timesheet for yesterday", "yesterday's email").
- A single line gives several tasks when each of its parts, between commas, semicolons, "and" or "&", names something and a day of its own from today on: "essay due next friday, stats quiz 12 jan". A "then" at the start of a part is dropped: "call mum friday, then book flights monday". "Mon", "wed", "sat" and "sun" count as days at the end of a part when another part has a clearer day: "essay fri, quiz wed". "SAT" in capitals is the exam, not a day. The line is never cut inside a date ("essay jan 12, 2027"), quotes, code, a web address, (…), […] or [[…]]. The reading then scores 80 and lists the words of each part in `parts`. A line over 14 words with a part over 8 words reads as prose and scores 55, so it goes to the journal: "mum is flying in on friday for a week, and dad is driving up on monday with the dog".
- When every one of those parts reads as an event, the line gives several events as well: "physics exam 12 jan, chem exam 14 jan", "lunch with sam friday, dinner with ana saturday". The events take the score that the tasks would have, 80 or 55, and the tasks score at most 60, so the write box picks the events and still offers the tasks. Each event is on the same day as the task of its part. A line that mixes the two ("essay friday, physics exam 12 jan") gives tasks. So does a line with a part that starts with something to do, such as "study", "revise", "book" or "buy": "book dentist friday, buy birthday card monday". Alone, "book dentist friday" still reads as an event.
- A part after a comma or semicolon that belongs to the one before it stays with it, so that a repeat keeps its end: "yoga every tuesday, until 12 feb, essay friday" is two tasks. Such a part starts with a word such as "except", "until", "if", "while", "she" or "her", names only more days ("gym every mon, wed and fri", "gym mon, wed, fri 7am with ana"), or says only when to start, end, skip, return or remind: "yoga every tuesday, ends 12 feb", "flight to perth 12 jan, back 19 jan", "call the dentist friday, remind me thursday".
- These lines stay one task:
  - a part has no day, or only a day: "milk and eggs friday", "gym monday and wednesday", "gym 5pm, dinner 7pm";
  - every part after the first belongs to it: "essay due friday, not monday", "call mum friday, she flies out monday", "book sam friday and ana monday";
  - the day of a part may be no day: it is in quotes, code, brackets or a web address, or in a name ("Black Friday", "14 Monday Lane", "Tuesday Weld");
  - a part asks to move, cancel, skip or book something, and the next part starts with nothing to do, as its words may be for both: "cancel gym friday and yoga monday";
  - a part goes on in another sentence, or tells something about something to do: "call mum friday, sam's flight is monday";
  - the line is a question, a filter, a move, or tells what was done;
  - the line is a bullet or a task box, is added with `aq add`, or is pasted into a note.

  After a longer part, a single word is a task of its own only when it is a known thing to do or has "due" beside it: "pay rent friday and laundry monday", but not "book sam friday, ana monday".
- The parts of a split line share two things:
  - A label of up to four words before ": " belongs to every part until the next label: "CS220: essay friday, quiz monday" gives "CS220: essay" and "CS220: quiz". A label can't name a day or time, end in "re", or stop inside quotes or brackets. A label of several words can't start with something to do, so "call mum: ask about flights friday, pay rent monday" shares nothing. A label's own words don't make a part an event ("wedding: flowers friday, cake monday" gives tasks), and they don't count towards the 8 words of a long part.
  - A verb for reaching someone, such as "email", "call", "text", "meet" or "visit", also belongs to the next part when that part only names someone: "email sam friday, ana monday" and "email sam friday and ana monday" both give "email sam" and "email ana". The part names someone when it is one word, or one word after "the", "my", "your" or a title such as "uncle" or "dr", that is not a known thing to do: "call mum friday, laundry monday" gives "call mum" and "laundry". Two words with capitals ("Ana Lee") name someone too. A single word of six or more letters that ends in "-ing" is a thing to do. A word that the app doesn't know as a thing to do gets the verb too.
- A suggested length tapped while the line was one task ("Use 2 h") is not given to the tasks of a line that became several.
- A weekday that is not the written date's ("Fri 19 Nov" when 19 Nov is a Thursday) gives a second task reading on the weekday's date, one point lower.
- A numeric date such as "4/12" with no date format chosen gives two more task readings, one for each order, the nearer date first.
- A line over 14 words that is one task, or a line ending in "?", scores lower as a task, so that prose and questions can go to the journal or to the AI.
- An "@name" that names a member is taken out before the line is read, as for a task.

### Words for a list's filter

A second reading turns a line into the filter of a list of tasks, of notes or of one collection's records, for [making a live list](../notes/live-lists.md#making-one). It runs only on the device, in `crates/aquamarine-core/src/dates/filter_words.rs` (`clients/app/src/filter_words.ts`), and the "Filter" row above stays as it is.

It gives the source, the filter as a [saved view](saved-views.md) keeps it, and every run of words that it did not use, with its place in the line. Words that change nothing ("show", "the", "and") are not named.

- "This week" and the like are the filter's [days that move](task-filters.md#days-that-move). "Due" before a day means the due date. A day that would be another date tomorrow ("Friday", "in 3 days", "last week") and a date with a time are not used.
- Projects, tags, folders, collections and choices are found by their whole name, in any capitals, the longest first. A project or folder goes before a tag of the same name, unless the line has "tag garden" or "#garden". A name that two projects have is not used.
- A typo is not guessed at, but for "tomorrow".
- "Not done" and "not planned" are statuses. Any other "not", "don't show", "hiding", "without", "except", "to be" or "before this week" is not used, together with what it is about.
- A part has one value, so the second of two projects is not used, and neither is "or".
- "Low priority" is not used without "and up", as the filter always shows the priorities above too.
- "All tasks" includes done ones. Without it or a status, the status is "Not done".
- "About" takes the words in quotes after it, or the rest of the line, as the text that a task contains. A list of notes or records has no such text.
- "My" is not used in a workspace with other members, where [whose tasks a list shows](task-views.md) is a choice of its own.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New task | Every field is open to parsing, except those the control that opened the dialog set. | A field the user edits is protected from then on. |
| Existing task | Every field is open to parsing, including ones with saved values. | Same. |
| Project hashtag | Active projects only. An archived project's keyword gives a tag instead. | No effect. |
| Offline | Same; the title is read on the device. | No effect. |
| Encrypted workspace | Same; the title is read on the device and not sent. | No effect. |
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
| Server unreachable | No effect; the title is read on the device. | Saving still works and is queued. |
| Signed out | The dialog goes with the session. | Same. |
| Key unavailable | Cannot happen. Titles of tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | No effect. | No effect on the typed title. |
| Deleted elsewhere | No effect. | No effect. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can parse. An API client that calls `POST /parse` needs the scope that reads tasks, even though the call is a POST.

**Encryption.** The app reads the title on the device, so it is not sent to be parsed, in an encrypted workspace too. Tasks are not encrypted.

**Offline and sync.** Parsing works offline. Everything it fills in is saved like any other field.

**Other devices and members.** No interaction until the task is saved.

**History and undo.** No undo. A field the parse filled is changed by hand.

**Containers.** A hashtag chooses a project by its keyword, name or other names ([projects](projects.md)).

**Archived and locked state.** Archived projects are not matched.

**Workspace folder.** No interaction. A line typed in a task list file in the workspace folder is not parsed ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** Extensions that call the parse endpoint need the scope that reads tasks.

**AI and MCP.** No interaction. Parsing does not call a model.

**Notifications and webhooks.** No interaction. Parsing creates nothing.

**Preferences.** The workspace time zone decides what "today" and "tomorrow" mean and the zone of a clock time. The date format decides how "4/12" is read.

## Edge cases

- **A day word inside another word.** A day word followed by an apostrophe and a letter ("tomorrow's", "Friday’s", "next week's") is left in the title and sets no date. A closing quote after it ("'call mum tomorrow'") still counts. A title that starts with a weekday ("Monday meeting notes") has the weekday read as a due date.
- **An impossible date** ("2026-02-30", "late at 24:30") is left in the title and sets nothing.
- **Priority marks** need a space or the start before them. "Fix it!" is left alone, but "Fix it !" is priority 1.
- **A project keyword in capitals** matches; a tag keeps the capitals typed.
- **Two dates** in one title: the first one written correctly wins and the other stays in the title.
- **Several clock times:** the one next to the day wins, or else the first one.
- **Time zone of the clock time.** The time is built in the workspace time zone, on the device as on the server; the editor shows it on the workspace's clock too.
- **A line that is only fragments** keeps its text as the title.

## Open questions and verification

- **Looks like a bug (low): a title that is edited and still holds a day word is parsed.** A user who edits "Monday meeting notes" gets its due date set to the next Monday unless that field was set by hand in the dialog.
- Kept test in `crates/aquamarine-core/src/dates/filter_words.rs`: "names_every_word_it_does_not_use".
- Kept tests: `clients/app/test/task_editor.test.tsx` "renaming an existing task with a date in the title keeps its due date and offers the new one" (a table of phrasings: "on Saturday", "by sat", "next week", "tmrw"); "puts a field back when its fragment is deleted from the title, unless it was set by hand". unit tests in `crates/aquamarine-core/src/dates.rs` (task lines; the words before a date in `the_words_that_lead_to_a_date_leave_the_title_with_it` and `a_date_stays_in_the_title_after_a_word_that_needs_it`; days already gone in `an_event_last_night_is_dated_the_evening_before` and `a_time_beside_words_that_name_no_past_day_stays_today`; `a_repeat_word_that_describes_a_noun_stays_in_the_title`; `words_that_ask_for_a_reminder_are_not_in_the_title`; days joined into a range or a list in `a_day_range_with_a_time_repeats_and_any_other_stays_whole` and `a_list_of_days_with_a_time_repeats_and_any_other_stays_whole`) and `crates/aquamarine-core/src/dates/phrases.rs` (the day and time rules, shared with note suggestions); `a_parse_answers_in_the_workspace_zone_with_project_ids` in `crates/aquamarine-server/src/routes/captures.rs`. Contract case `tasks/parse`. Readings: the table `crates/aquamarine-core/src/dates/intent_cases.json`, read by the core test, by `parse_readings_match_the_shared_table` in `routes/captures.rs` and by `clients/app/test/intent_readings.test.ts` on the WebAssembly build, so the server and the device answer the same; "the Event chip" in that last file checks that the chip shows the day the event is saved on. What was done: `a_line_that_tells_what_was_done_is_not_read_as_a_plan` in `intent.rs`. Another day's page: `a_line_that_names_no_day_is_on_the_day_of_its_page` in `crates/aquamarine-core/src/dates/intent.rs`, and "a line typed on another day's page" in `intent_readings.test.ts`. `clients/app/test/task_editor.test.tsx` "fills fields from the parsed title and saves the cleaned title with the placement"; "parses the title before saving when Enter comes inside the debounce"; "keeps a field the person set by hand when the title parses later". The editor tests read titles with the real parser on the WebAssembly build.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
