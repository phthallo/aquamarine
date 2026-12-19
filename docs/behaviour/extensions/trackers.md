# Trackers

## Summary

Trackers is a community extension (`community/trackers`) with a "Trackers" tab for anything the person counts or rates each day, such as water, sleep, reading or mood. Each tracker has a kind, and optionally a unit and a goal per day or per week. The tab logs a value in one tap, draws the last 30 days (or 12 weeks) against the goal, and counts the streak of periods that met it. A tracker set to "Ask in Today" asks for the day's value in Today until it is logged.

| | |
|---|---|
| Scopes | none |
| Collections | `trackers`, `months` |
| MCP tools | `trackers_list`, `_get`, `_add`, `_update`; `trackers_months`, `_new_month`, `_log_month` |
| Widget | Trackers |

Trackers needs no scope, because it reads and writes only its own records.

## The simple case

The person opens Trackers and presses "New tracker". They save "Water" with kind Count, unit "glasses", goal 8, "Goal is" At least, "Goal per" Day. The list shows "Water" with "0 glasses of 8 glasses a day", a small chart of the last 14 days and a "+1" button. They press "+1" twice. The status note reads "Water: 2 glasses" with Undo, and the row reads "2 glasses of 8 glasses a day". They press the row. The tracker page shows the stats "Today 2 glasses", "30-day total 2 glasses" and "Streak 0 days", a bar chart of the last 30 days and a "Logged" list with today.

## The interaction, event by event

### Paths

| Path | Shows |
|---|---|
| `""` | Every tracker with today's value, a chart of the last 14 days and a quick control; archived trackers under "Archived" |
| `new` | The tracker form |
| `<tracker>` | The tracker page |
| `<tracker>/edit` | The tracker form |
| `<tracker>/<YYYY-MM-DD>` | The form for that day's value |

A path that names a deleted tracker shows "This tracker was deleted" and a back link.

### Kinds

| Kind | Label | Value |
|---|---|---|
| `count` | Count | A number that goes up. The quick control is "+1". |
| `number` | Number | Any amount, such as 7.5 hours. The quick control is "Log" or "Change", which opens the day's form. |
| `check` | Done or not | 1 for done, 0 for not done. The quick control is a checkbox. |
| `scale` | 1 to 5 | A rating. Its period value is the mean of the logged days, not the total. |

Values show with the unit, rounded to two decimals ("7.5 hours"). A check shows "Done" or "Not done".

### The list

Rows follow the tracker's position, then its name. A new tracker takes the next position after the existing ones, archived or not. Each row shows the goal line, or "Not logged today" with no goal and no value today, or today's value with no goal. The chart is hidden when the tile is 360 px wide or narrower. With no trackers the page reads "No trackers yet" with "New tracker". When every tracker is archived it reads "Every tracker is archived" above the "Archived" section. Archived rows have no quick control.

### The goal line

With a goal, the line reads "4 of 8 glasses a day" or "4 km of 10 km a week". An "At most" goal reads "3 of at most 8 glasses a day". A check reads "1 of 1 a day", counting the days done. A weekly line counts from Monday to today. A day that has not been logged counts as 0.

### Logging

- **"+1" on a count:** adds 1 to today's value, or sets 1 when nothing is logged. The status note reads "<name>: <value>".
- **The checkbox on a check:** ticking sets today to 1 and unticking sets it to 0, so an unticked day is logged as "Not done" and is not cleared.
- **The day's form:** "Log today" or "Change today" on the tracker page, "Log" or "Change" on a number's row, and any row of the "Logged" list open the form for one day. A count takes a whole number from 0 up, a scale a whole number from 1 to 5, a number any value, and a check a choice of "Not logged", "Done" or "Not done". Saving an empty value clears that day, and the status note reads "Cleared <date>". Otherwise it reads "<name>: <value>". A value that is not a number gives "Enter a number" and keeps the form. A scale outside 1 to 5 gives "Enter a whole number from 1 to 5", a count that is not a whole number of 0 or more gives "Enter a whole number, 0 or more", and a check that is not Done or Not done gives "Choose Done or Not done". Each shows as an error status note and keeps the form.

Every log has Undo, which puts the day back to the value it had, or clears it if it had none.

Values live in `months` records, one per tracker per month, with `values` keyed by day of the month. The first value in a month creates the record. Clearing the last day of a month deletes the record. A value outside -1,000,000 to 1,000,000 fails to save. Days are this device's days.

### The tracker page

The header shows the name, the kind and the goal line. It has "Log today" (key `l`), "Edit" (key `e`), "Archive" or "Restore" and "Delete tracker". Under it:

- **Stats:** "Today" (or "This week" for a weekly goal), "30-day total" (or "30-day mean" for a scale), and "Streak" when there is a goal. "None yet" shows where nothing is logged.
- **Chart:** the last 30 days, or the last 12 weeks for a weekly goal, as bars for a count or a check and as a line for a number or a scale. A day with no value draws as 0.
- **Logged:** the last 14 logged days, newest first, each opening that day's form. With none it reads "Nothing logged yet".

The streak counts the periods in a row that met the goal, ending with the current period. While the current period has not met the goal yet, it counts back from the one before. A period with nothing logged has not met the goal, which includes an "At most" goal. A streak counts at most 3,660 periods.

### The form

The form has Name (required, up to 80 characters), Kind, Unit (up to 20), Goal, "Goal is" (At least or At most), "Goal per" (Day or Week), "Ask in Today until it is logged" and Question (up to 160). An empty name shows "Give the tracker a name." and keeps the form. Saving a new tracker opens its page with "Added <name>". Saving an edit shows "Saved".

### The check-in in Today

A tracker with "Ask in Today", not archived and with nothing logged today, asks its question in Today's tray. The question is the Question field, or "<name> today (<unit>)?" ("<name> today?" without a unit or for a check). Trackers are asked one at a time, in list order. The input hint is "Yes or no", "1 to 5" or "A number".

The extension reads the answer as follows:

| Kind | Reads | Examples |
|---|---|---|
| `check` | Starts with yes, y, yep, yeah, done, did, 1 or true: done. Starts with no, n, nope, not, didn't, did not, 0 or false: not done. | "yes, after lunch" is done; "Nope" is not done |
| `count` | "none", "nothing" or "zero" is 0. Otherwise the first number in the text. A negative number is not read. | "about 7 glasses" is 7; "none today" is 0; "-2" is not read |
| `number` | As a count, and a negative number is allowed. A comma counts as a decimal point. | "7,5 hours" is 7.5 |
| `scale` | As a number, and only 1 to 5 is read, rounded to a whole number. | "4/5" is 4; "9" is not read |

An answer that can't be read asks again as "<question> <hint>, please." and logs nothing. A read answer logs today's value and asks the next tracker, if any. Logging today in the tab also ends the question, and so does archiving or deleting the tracker. Today's tray drops the question once nothing is left to ask. Answering in Today has no Undo of its own, and the value can be changed in the tab. A sync that changes nothing does not ask the same question again.

### Archiving and deleting

"Archive" hides the tracker from the main list, stops its question and keeps its values. The status note reads "Archived <name>" and has Undo. "Restore" does the reverse. "Delete tracker" deletes the tracker and all its months at once, without asking, and shows "Deleted <name>" with Undo. Undo brings back the tracker and its months with their ids.

### The widget

"Trackers" lists up to six active trackers with the same line as the list, and has no controls. With none it reads "No trackers yet".

## Design choice: one record per month

A year of daily values for one tracker would be 365 records, and a collection holds at most 5,000. One record per tracker per month makes that 12 records a year. A day is then one update to one record.

## Interactions with other systems

- **AI and MCP:**
  - An MCP client with `write:extensions` or `write:extensions:trackers` adds and changes trackers with `trackers_add` and `trackers_update`. `ask: true` starts the check-in.
  - To log a day, a client reads the month with `trackers_months` (filter `tracker_id` and `month`). It sets the day with `trackers_log_month`, sending the whole `values` map with the days it had and the new or changed ones. When no record exists it uses `trackers_new_month`.
  - Capture sends a number the person logs to these tools.
- **Today:** the check-in is the only link. The tab does not add tasks or events.

## Edge cases

- `trackers_log_month` replaces the month's `values` with the map it is given, so a day left out of the map is removed.
- Two `months` records for one tracker and month, from two `trackers_new_month` calls, are both read. The tab writes to the first it finds.
- A tracker with a goal and no period uses a day.
- Day labels ("8 Mar", "Monday 8 March") follow the workspace's date format, never the device's locale.
- A day is this device's day, so the same moment logged on a device in another time zone can land on another date.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/trackers.test.ts`. It covers one record per month with Undo, the check-in answer table, asking in turn, a weekly goal with its streak, and deleting with Undo. The contract case `extensions/trackers-entities-goals` checks that the manifests register, what the schemas refuse, and the MCP tools.
- Not verified: the check-in answered in the Today screen itself. The test reads the offered rows and answers them through the host.
