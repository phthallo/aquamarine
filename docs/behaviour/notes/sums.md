# Sums in notes

## Summary

A line of a note that is one calculation as a whole gets its answer at the end of the line, worked out on the device. Values in a section are totalled at the end of its heading or ":" line. It works with AI off and in encrypted workspaces. Nothing leaves the device except the request for the daily currency rates, which carries no note text. The note's text changes only when the user presses Tab to write an answer in.

## The simple case

The user types `25*18+120`. A quiet `= 570` shows after the line. They type `5 km in mi =` and stop with the caret after the `=`: ` 3.11 mi` shows in grey after the caret. Tab writes ` 3.11 mi` into the line.

## What counts as a calculation

The whole line must read as one, after a list marker, a checkbox or a quote marker. A sentence with a number in it ("buy 3 apples", "we spent 25 + 18 on lunch") gets nothing.

- Arithmetic: `+`, `-`, `*`, `x`, `×`, `/`, `÷`, `^` and brackets. `-2^2` is -4.
- Percentages: `250 + 15%` is 287.5, `250 - 10%` is 225, `15% of 200` and `200 * 15%` are 30.
- Numbers are read with the device's separators: `1,250` is 1250 and `2,5` is 2.5 on an English device, `1.250` is 1250 and `2,5` is 2.5 on a German one. A separator before exactly three digits groups them; otherwise it is the decimal mark. `5k` is 5000.
- Units of one kind, converted with `in`, `to`, `as` or `into`: length (mm to mi), weight (mg to stone), volume (ml, l, tsp, tbsp, cups, fl oz, pints, quarts, gallons), time (s to weeks), energy (kcal, kJ) and temperature (°C, °F, kelvin). `5km to miles`, `20 C in F`, `2 h + 30 min` (2.5 h). Cups and spoons follow the device's region: a cup is 250 ml in Australia, New Zealand, South Africa and Canada, and 236.59 ml elsewhere; an Australian tablespoon is 20 ml.
- Ounces: `oz` is weight or fluid by the other side, so `8 oz in g` is 226.8 g and `8 oz in ml` 236.59 ml. `fl oz` is always fluid. `8 oz * 2`, with nothing to say which, shows nothing.
- Currencies, by ISO code (`120 EUR in AUD`, `120 eur to aud`) or symbol (`€`, `£`, `¥`, `₹` and others). `$` is the dollar of the device's region (AUD in Australia), else USD. Amounts in different currencies are added in the first one's currency.
- Dates: `today + 10 days`, `fri + 3 weeks`, `tomorrow - 2 days`, `today + 1 month`, `today + 2 years`, and `dec 25 - today` (52 days). The day is read like the date underlines read it (see [note suggestions](../ai/note-suggestions.md)). A month or year without the day ends on its last day, as repeats do: `jan 31 + 1 month` is 28 February.
- Times between places: `3pm sydney in london` (04:00 on 3 November 2026, or 4:00 am with the 12-hour clock), `9:30am new york to los angeles`, `15:00 utc in perth`, and `9am in tokyo` from the device's own time zone. The time needs am, pm or minutes. Places are the cities in the time zone names the device knows ("perth", "new york"), UTC and GMT, and a few cities that name no zone (San Francisco, Seattle, Boston, Washington, Miami, Beijing, Delhi, Mumbai, Bangalore, Wellington, Canberra). The day is today, so daylight saving follows today's date, and the answer names the weekday when the day there differs (`11pm london in tokyo` is 08:00 Wed). An unknown place shows nothing. The time gets no date underline and no event suggestion, since the line is a calculation and not a plan.
- Countdowns: `days until dec 25` and `until dec 25` (52 days), `till fri`, `days until today` (0 days), `weeks until nov 12` (1 week 2 days) and `days since nov 1`. A day without its year counts to the next such day, or since the last one, and a weekday since last week's (`days since fri`). A countdown to a day already gone, a count since a day still to come (`days since tomorrow`, `since next week`), a past word the date underlines don't read (`since yesterday`), a day with a time (`until fri 3pm`) and a sentence (`wait until friday to call`) show nothing.

An answer with a unit shows two decimals at most (`3.11 mi`); a plain number up to six (`0.333333`). A number of 15 digits or more is shown with an exponent (`1.219326e+17`). A currency is shown the device's way for that currency (`A$198.00` on an American device).

A line that only states an amount (`$4.50`, `2 h`, `350 kcal`) shows nothing, since there is nothing to work out.

A line that ends in `=` may start with a label: words with a `:` or without one, before the first number or amount. `Total: 4 + 6 + 5 =`, `Total 4 + 6 + 5 =` and `rent: $1,200 * 12 =` offer the answer of what follows the label. Without the `=` such a line is a sentence and shows nothing, and `Total: $4.50 =` shows nothing, like `$4.50 =`.

## Named values

A line that is one word of two letters or more, `=`, and an amount or a sum names that value: `rent = $1,200`, `people = 4`, `run = 5 km`, `trip = villa + flights`. Lines below it in the same note may use the name in a sum, in any case: `rent * 12` shows `= $14,400.00`, `$100 / people` shows `= $25.00` and `run in mi` shows `= 3.11 mi`.

- A line that names a plain amount shows nothing. A line that names a sum, or uses other names, shows its answer (`trip = villa + flights` shows `= 3,250`), and Tab writes it in after a trailing `=` as for any sum. The line still names the value with its answer written in.
- A name holds from its line down. Above that line it means nothing, and a later line with the same name replaces it from there on.
- A name on its own (`rent`) and a sentence with a name in it (`we pay rent * 2`) show nothing.
- A word the calculator already reads is not a name: a unit (`km`), a currency code (`eur`), `in`, `to`, `as`, `into`, `of`, `that`, or a day (`friday`). One letter is not a name either, since `x` means times.
- `that` stands for the answer or amount of the line with text above it, blank lines skipped: `5 km` then `that in mi` shows `= 3.11 mi`, and `25*4` then `that / 5` shows `= 20`. After a heading, a sentence or a line with no value, `that` means nothing. A line that uses `that` counts in no total, like any line that uses a name.
- In totals, a line that names an amount counts like any amount (`rent = $1,200` and `power = $90` under `Bills:` total `$1,290.00`). A line that uses a name counts in no total, so a section never adds a value twice. A name for a plain number (`people = 4`) is not an amount and is not added up.

## Nothing is shown for

- a bare number, a date or a time (`42`, `2026-12-11`, `11/20`, `2-4pm`, `9-10:30`, `fri 3pm`, `next friday`). Day and time phrases are left to the date underlines;
- two numbers of three digits or more joined by `-` without spaces (`555-1234`, `1990-2000`), and numbers with a leading zero (`0412 345 678`), which are phone numbers, years or codes;
- a range of an amount, written with a dash and no spaces (`2-3 cups`, `$5-10`, `20–25 min`). `10-4` with no unit is still 6, and `5km-3km` still 2 km;
- a version (`1.2.3`), an unknown unit (`5 parsecs`), units of two kinds (`5 km in kg`), a plain number converted to a unit (`5 in cm`), temperatures on two scales added or taken away (`20 C + 5 F`);
- division by zero;
- a currency without a rate, and any currency conversion before the device has rates;
- inline code, a code block, a link or wikilink, a table row and a heading;
- a line already answered (`2 + 2 = 4`), which still counts in totals, so writing an answer in with Tab leaves them as they were.

## The answer after "="

A line ending in `=` (with or without a space after it) offers its answer as grey text after the caret while the caret is at the end of that line. Tab writes it in, with a space after the `=` when there was none. Any other key turns it down: the answer is not offered again for that line until the caret leaves it or the line stops ending in `=`. Nothing else writes text. With the caret elsewhere, such a line shows its answer without another `=`. While text is being composed (an input method), Tab does nothing special.

## Where the answer shows

After the line's text in the editor's quiet small style, in both the rich and the source editor. In a pane 1,000 pixels or wider it stands at the right edge of the text column, level with the line, so it never meets the plan label in the left margin or the underline rows in the right one. In narrower panes and on phones it follows the line's text.

## Totals

Values in a note are added up by the device, never by a model. A value is a calculation's answer, a line that only states an amount (`- $4.50`, `2 h`, `350 kcal`), or an AI value once it is confirmed (see "Values" in [note suggestions](../ai/note-suggestions.md)). Days (`today + 10 days`) and countdowns (`days until dec 25`) are not added up.

- Sections follow the lines a value sits under, as note suggestions read them: the nearest heading, line ending in ":" or bullet ending in ":" above it. A blank line ends the section of a ":" line, even where its list goes on after the blank line. A heading's section runs to the next heading of its level or higher.
- A section with two values or more gets its total at the end of its heading or ":" line, for example `Expenses:  $22.00`. Values with the same unit are added; others are listed side by side (`3.5 h` and `1,025 kcal`, `€25.00` and `$13.00`, set apart by space). Units are not converted for a total, so `2 h` and `30 min` stay apart. Minus amounts subtract.
- Clicking a total lists its lines, each with its value, over any AI card. Clicking it again closes the list, and so does scrolling the total out of view.
- The note's totals show as one quiet row above its first line when values with a unit sit in more than one section, or in a section and outside any. Plain numbers (answers without a unit) count only in their section's total, since sums in different places of a note are rarely one quantity.

## Checklist counts

A heading or ":" line with two or more checkbox items in its section shows how many are ticked at the end of the line, in the same quiet style as a total: `## Packing  1/3`. Hovering it shows "1 of 3 ticked". Sections follow the same rules as totals, so a blank line ends a ":" line's section and each sub-heading counts its own items. Plain bullets and struck-out lines are not items, and a checklist with no heading or ":" line above it shows nothing. The count changes as boxes are ticked, shows with "Work out sums" off, and writes nothing to the note.

## Currency rates

The device asks the server for `GET /rates` the first time a line names a currency and it has no rates, and again once its rates are 6 hours old. The server fetches the European Central Bank's daily reference rates at most every 6 hours and keeps them; the device keeps the last rates it got. Offline, those are used. Hovering a currency answer shows "Rates from <date>". With no rates at all, currency conversions show nothing; amounts in one currency still add up.

## Setting

Settings, Assistant, Behaviour, "While writing", "Work out sums": on by default, kept per device. It is separate from "Suggest names and dates" and from "Check with AI".

## Open questions and verification

- Not built: dates read from the note's own day (`today` is always the device's today).
- Kept tests: `clients/app/test/line_values.test.ts` (the calculation tables: arithmetic, units, currencies, dates, lines that are not calculations, the answer after `=`; the named values table, with names that are refused, and the totals of named values; the checklist counts table; and the totals table: sections, blank lines, nested bullets, mixed units and currencies, the note's row), the "works out a sum" case in `clients/app/test/pages.test.tsx` (both editors, a section's total and its lines, a checklist's count, Tab and turning the answer down), and the ECB file in `crates/aquamarine-server/src/routes/rates.rs`.
