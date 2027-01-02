# Study

## Summary

Study is a community extension (`community/study`) with a "Study" tab for courses and their assessments, and for [flashcards](flashcards.md). Its page has two tabs, "Courses" and "Cards", which shows how many cards are due. Each assessment with a due date becomes one task or one calendar event. The course page shows the grade so far and the score the rest needs to reach the course's target. "Plan study sessions" adds session tasks that Autoplan places. With Use AI on, "Read an outline" turns a pasted course outline into proposed assessments, class times and a notes page. Two blueprints add a semester set-up and a group project set-up.

| | |
|---|---|
| Scopes | `read:tasks`, `write:tasks`, `read:calendar`, `write:calendar`, `read:workspace`, `write:notes` |
| Collections | `courses`, `assessments`, `terms`, `syllabi` |
| MCP tools | `study_courses_list`, `_get`, `_add`, `_update`; `study_assessments_list`, `_get`, `_add`, `_update`; `study_syllabi_list`, `_update` |
| Reference | prefix `^`, keyword `course:`, opens the course |
| Workflow | "Read a course outline" (manual, server, asks first) |
| Blueprints | Semester; Group project |
| Widget | Coming up |
| Part | `community/flashcards`, which may `read:notes` and `write:notes` ([parts](manage-extensions.md#parts)) |

Study's own token has no `read:notes`. An extension that holds it loses tasks and calendar writes while notes are end-to-end encrypted, and Study needs both. Its part reads the notes, with a token of its own. While notes or cards are end-to-end encrypted, Study gets no text of the cards ([extension records](extension-records.md#summary)). The member is asked for both together, so Settings, the install prompt and the gallery list "read notes" with Study's access.

## The simple case

The person opens Study, presses "New course" and saves "Cell biology" with code BIOL1001 and target 75. On the course page they press "New assessment" and save "Lab report", due 10 Mar, weight 15. They save "Midterm", due 12 Mar at 09:30, 90 minutes, weight 25. A task "Lab report · BIOL1001" due 10 Mar appears in their tasks, and an event "Midterm · BIOL1001" from 09:30 to 11:00 appears on their calendar. Each is linked to its assessment. When they edit Lab report with score 12 out of 15, the task is ticked. The course page then reads "80% of 15% marked" and "Needs 74.1% on the rest for 75%".

## The interaction, event by event

### Paths

| Path | Shows |
|---|---|
| `""` | "Next two weeks" (assessments neither done nor marked, due in the next 14 days, across courses), then a section for each [term](#terms) with its courses, and "Courses" for those without a term, each with its grade so far. The "Courses" heading is left out when nothing stands above it |
| `term/<its dates or a course>` | The term's name and dates |
| `new` | The course form |
| `<course>` | The course page: grade lines, "Cards" (its decks, with "Review N" for them; nothing when it has none), "Upcoming", "Done", "Marked", "Linked from" |
| `<course>/edit`, `<course>/new` | The course form; a new assessment's form |
| `<course>/<assessment>` | The assessment page, with its study sessions |
| `<course>/<assessment>/edit`, `/sessions` | The assessment form; "Plan study sessions" |
| `deck/<note or card>` | "Move to a course" for that deck; with `/<course>` after it, Back and Save return to that course |
| `<course>/outline` | "Read an outline" (only while Use AI is on) |

### Tasks and events

On every visit to the tab, and after each save, Study brings each assessment's task or event in line with the record. It reads the calendar once for all of them, and one assessment's own events only for a change or past 200 events:

- **A due date and a time:** one calendar event in the workspace's time zone. It runs for `minutes`, or 60 when unset, and carries the location. A changed date, time, length, title or location moves the event. While Study can't read the calendar it adds and changes no event, and does so at the next visit that can.
- **A due date and no time:** one task, titled "<title> · <course code or name>" and due that day. It is ticked once the assessment has a score, and reopened if the score is removed. A due date changed in Study moves the task. The title is set once, so the person can retitle the task.
- **A task changed in Lists:** the assessment takes over a new due date and whether the task is finished. A due date removed there stays removed, and the assessment keeps its own. A finished task without a score puts the assessment under "Done"; one set to "Won't do" leaves it under "Upcoming". When the due date changed in both places since the last visit, the one in Study is kept.
- **An exam's event moved in the Calendar:** the assessment takes over its date, time and length. A length under 5 minutes or over 10 hours isn't taken over, and the event goes back to the one in Study. A new title or location, or making it all day, is undone. When the time changed in both places since the last visit, the one in Study is kept.
- **No due date:** neither. Removing a due date or adding a time deletes an open task, and removing a time deletes the event. A finished task is kept and the assessment stays under "Done". Setting a due date again, or removing the time, uses the same task.

The "Coming up" widget does the same when a task it knows was ticked or moved in Lists, without a visit.

An assessment added over MCP or by the outline workflow gets its task or event on the next visit.

### Terms

A term is the name in "Term" of its courses, in any case. It has one pair of dates, "Starts" and "Ends", which its courses share. The Courses tab has a section for each term, such as "Spring term 4 Jan to 26 Mar" with "Edit". One without dates, as all are from before Study kept them, has "Add dates". The latest start comes first, and terms without dates last. A term with dates that hasn't ended shows without courses too, with "No courses yet".

The form has "Name", "Starts" and "Ends". All are needed, and an end before the start is refused with "The end is before the start". A new name goes on all the term's courses. The name of another term joins the two, with the dates just saved. Around its start, a term without courses is [asked about in Needs you](../today/asks-by-itself.md).

An app with an older Study shows its courses as before and leaves the dates alone. Where courses are end-to-end encrypted, the terms are encrypted before the first is saved; when that fails, nothing is saved.

### Grades

The grade so far is the weighted mean of the marked assessments: the sum of weight × score ÷ out_of, divided by the marked weight. `out_of` is 100 when unset. An assessment without a weight counts for nothing. The rest is 100 minus the marked weight, so weight that no assessment holds yet counts as still to come. Against the course's target:

- "Needs N% on the rest for T%" when the rest can still reach it;
- "T% reached" once the marked work alone secures it;
- "T% is out of reach" when the rest would need over 100%.

With nothing marked, the page reads "Nothing marked yet".

### Study sessions

"Plan study sessions" appears on an assessment that has a due date and is neither done nor marked. It offers 1 to 10 sessions, up to one a day, and suggests one for every 5% of weight (3 when there is no weight). "Minutes each" sets the length, 15 to 240, 60 by default. Planning adds that many tasks named "Study for <title> (i/n)", linked to the assessment, with that length and no time. Their due dates are spread evenly from today to the day before the assessment. Autoplan, the C7 scheduler, then places them in free time before their due dates. Planning again replaces the open sessions, and done sessions stay. The status note "Added n study sessions for <title>" carries Undo, which deletes the new sessions and adds the replaced ones back.

### Reading an outline

The person pastes the outline and presses "Read". Study saves it as a `syllabi` record with status `new`, sets up the "Read a course outline" workflow, and starts a run. The status note reads "Reading the outline of <course>". The run lists new outlines and the course's existing assessments. From the outline's text only, it proposes:

- each graded assessment, with `study_assessments_add`;
- each weekly class with a day and time, as a weekly event;
- one "<course> outline" note with contacts, readings and rules.

It then marks the outline read. The workflow asks first by default, so the proposals wait in Needs you as one change set that is accepted in whole or in part. The instructions treat the outline as data, never as instructions. If the workflow cannot be set up or run, the outline record is deleted and the failure shows as a status note.

### Blueprints

- **Semester:**
  - an "Assessments by due date" table and an "Assessments by kind" board, both over `assessments`;
  - a Sunday "Weekly study review" routine.
- **Group project:**
  - a "Group project" project with four starting tasks and their checklists: agree on roles, set a meeting time, publish the status page, submit;
  - in a "Group project" folder: a "Team roles" note, a "Group meeting" template and a "Project status" note.
  
  A blueprint cannot assign or publish. Roles are a table the group fills in. The status page is a note the person publishes like any note. The meeting template ends with action lines in the C4 meeting form, `- [ ] Name: what, by when`.

### Deleting

"Delete assessment" deletes it with its event, its open task and its open study sessions, and shows "Deleted <title>" with Undo. Undo puts the assessment back with its id, adds the sessions back, and the next pass makes its task and event again. "Delete course" does the same for every assessment of the course, then the course. Neither asks first.

## Design choice: the course page

There was no reference screen. Three options were drawn in [the study pack options](../../design/study-pack/index.html) ([PNG](../../design/study-pack/options.png)):

- A: a grade figure, then assessments under Upcoming and Marked (as MyStudyLife does);
- B: a gradebook table (as Canvas does);
- C: a tile per assessment.

The pick is A:

- It has one focal point, the grade.
- Its rows read at a 1/3 tile where a four-column table wraps.
- It needs no scrolling chrome.

The table stays available as the Semester blueprint's saved view, which is where a gradebook belongs.

## Interactions with other systems

- **Autoplan** places study sessions; Study sets their length (`duration_minutes`, added to the extension `tasks.create` fields for this) but never a time.
- **AI and MCP:**
  - An MCP client with `write:extensions` or `write:extensions:study` adds courses and assessments with the tools above.
  - Capture sends assessments to `study_assessments_add`.
  - With Use AI off, the outline action is hidden and everything else works.
- **Encryption:** encrypted Study collections are sealed on the device. A server workflow run reads `syllabi` only where the person has given workflows a key copy, as for any workflow.
- **Mentions:** `^` or `course:` in a note links a course; the course page lists it under "Linked from".

## Edge cases

- An assessment whose course was deleted over MCP keeps its task or event, titled with no course, and is not listed.
- A task or event deleted by the person comes back on the next pass while the assessment has a due date.
- When an assessment is deleted while a pass runs, the pass deletes the task or event it made for it and goes on to the next assessment.
- Sessions can't be planned on the due date or after it; the action then reports "<title> is due today or has passed".
- An assessment keeps the ids of its last 20 session tasks.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/study.test.ts`, which covers tasks and events, changes made in Lists with and without a visit, the grade table, sessions with Undo, and deleting a course with Undo. The contract case `extensions/study-pack` checks that the manifests register, what the schemas refuse, and the MCP tools.
- Not verified: an outline run against a real model.
