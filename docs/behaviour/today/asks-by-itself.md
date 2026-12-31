# What Aquamarine asks by itself

## Summary

Before a birthday, a term, an exam, a trip, a renewal or a holiday, when someone close or a goal or project has gone quiet, and in a new month or year, [Needs you](needs-you.md) has a card with one question, its reason and up to three answers. An answer makes a task, an event, a goal, a note or courses, with Undo. Fixed rules find the moment, so it works with "Use AI" off. With AI on and a model, the model words the question and suggests answers from the member's own notes.

All that asks by itself has one limit: two cards a day and six in seven days. The switches are in Settings, Behaviour, under "Aquamarine asks about", and are on by default.

## The simple case

It is Friday 1 January. The People extension has Maya Torres with a birthday on 8 January. Needs you shows "Plan something for Maya’s birthday?", "Maya Torres", "Maya’s birthday is on Friday 8 January. You last talked on 17 October." and the buttons "Meet on Saturday at 11:00", "Call on Friday" and "Buy a gift by Wednesday". The member presses the first. The calendar gets "Meet Maya", and "Added the event “Meet Maya” on Saturday 9 January at 11:00" with "Undo" takes the card's place.

## The interaction, event by event

### Starting

**When.** The server looks once a day for each member, from 08:00 to 20:00 in the workspace's timezone, not in a member's first 24 hours and not while "Pause all" is on. Nobody is asked who hasn't opened the app for three days, so nothing piles up; they are asked again within an hour of coming back. While a card waits, the server looks again each hour and takes the card back once there is a plan, which is no dismissal.

**What about.** The nearest date comes first, and what has no date last.

| Moment | From | When | Not when |
|---|---|---|---|
| A birthday | People | 1 to 7 days before. Again on the day, unless the first card was answered or dismissed. | An event in the days to a week after it, or a task, is with that person or has their name |
| A term | Study's [terms](../extensions/study.md#terms). Without one near that day, an event such as "Spring term starts". Study must be on. | 7 days before its start to 7 days after | The term has a course |
| An exam | An exam in Study, or an event with "exam" or "midterm" in its title | 1 to 10 days before | It has study sessions, or a task names it |
| A trip | An event with "trip", "flight", "travel" or "vacation" in its title, or one of several whole days with a place | 1 to 7 days before | A task names it, or has the word "pack" |
| A renewal | Subscriptions that renew twice a year or less, or an event with a word such as "renewal" or "expires" | 1 to 7 days before | The subscription has a reminder, or reminders off, or a task names it |
| A holiday | A whole-day event of a calendar feed with "holiday" or "holidays" in its name, or of the member's own with "holiday" in its title. Never a country or religion. | 1 to 7 days before | The member has another event on that day |
| Someone gone quiet | People marked as close, 60 days after the last logged talk, or with "Get in touch every", after those days | Any day | No talk was ever logged, a plan in the next 30 days, or a birthday in the next 14 |
| A goal or project gone quiet | A goal with a project or tag after 21 days, a project with an open task after 28 | Any day | One of its tasks has a day to come. A goal that the [Goal keeper](../agents/standing.md#goal-keeper) looks after is left to it. |
| A new year | The Goals extension | 1 to 14 January | A goal was added since 18 December |
| A new month | | On its first 3 days; January only without Goals | Three open tasks have a day in the rest of it |

A month and a year are asked about once the member has been there for a week and the workspace has five tasks and notes. A birthday on 29 February is on 1 March in other years, as in People. A birthday needs no year.

**Never.** Nobody archived, and nobody whose record, logged talks, or any note of the workspace, or task or event of these weeks by its title, that has their name touches death or conflict. A card that waits goes once that is so. That goes by a list of words, mostly English, so a note that uses other words gets past it. When notes can't be read, nobody is asked about.

**The limit.** Two cards a day and six in seven days, in the workspace's timezone, for one member over all their workspaces. It counts these cards, [questions about you](../ai/questions-about-you.md), the question and the suggestions of the [Goal keeper](../agents/standing.md#goal-keeper), what the nightly looks at notes propose ([memory tidy-ups](../ai/memory-tidy-ups.md), [contradicting notes](../ai/contradicting-notes.md)), the offers of Auto, of always allowing a tool and of new instructions, and the questions of the Personal extension. What comes before the day's look for dates leaves one place free. What finds no place waits for another day. Replies, booking requests, stuck tasks, follow-ups, questions of a run that the member started and a tracker's "Ask in Today" don't count.

### The card

The title, [the project, person or extension](needs-you.md#project) it is of, the reason, the answers, "Reply" beside the timeline, and "Dismiss". For a term the answers are up to three rows with a tick, the weekly events that begin with the term first, and one button, "Add 2 courses". When a model worded it, "AI asks" stands over it, and its words are shown as plain text only.

A birthday on its day also sends [a notification](../shell/notifications.md), "Maya’s birthday is today". Nothing else here does.

### Finishing

- **An answer** makes what its button says. The line names it, with "Undo".
- **A typed answer** becomes a task for the day before, or on the day for a birthday or holiday; a course for a term, a goal for a year, and a task due at the end of the month for a month. For a person gone quiet the task is for the next Saturday or Sunday, and for a goal or project it has no date and goes in the project or gets the tag.
- **Undo** deletes what was made, and the card is back, once.
- **Dismiss** ends that moment for good. After the second one of a kind in a row, the line adds "Upcoming dates are paused until Friday 8 January.": a week, and twice as long after each further pair, up to 8 weeks. Undo takes that back too. An answer ends the count.
- **Left alone,** a card goes when its day is over: a birthday's on the day, a term's a week after the start, one without a date after a week. That is no dismissal.
- **It could not be made,** such as with Goals off on this device: the card stays, and a notice says why.

### The switches

"Upcoming dates", "People, goals and projects", "New years and months" and "Questions about you". Off, the cards of that kind go, and are back if they still wait when it is on again. While a kind is paused its switch is off with "Paused until Friday 8 January, after 2 dismissals", and turning it on ends the pause. On that Friday cards can come again.

## Modifiers

| Variant | Effect |
|---|---|
| "Use AI" off, a local model, or an AI limit used up | The fixed words. A year and a month have no answers to press, only "Reply". |
| Workspace with more members | Each member has their own cards, limit and switches. |
| Any end-to-end encrypted collection | The server can't look, so the app does while it is open, with the same rules and the same limit, at any hour and also in a member's first 24 hours. What asks by itself besides these cards always leaves one place a day free. No model is asked. No notification is sent. |
| A device without the key | It looks for nothing and shows none of these cards. |

> Technical note: such a device sends the server only a key such as `birthday:<record id>:2027`, and draws the card itself. Another device finds the same moment and draws the same card.

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Gives the box back to the note. "Reply" turns it to the card again, with the words. |
| Click outside | No effect. | No effect. |
| Navigate away | The card waits. | The box has the words on the way back. |
| Switch workspace | The card waits in its workspace. | Same. |
| Window hidden or closed | No effect. | What was typed is lost. |
| Server unreachable | The card stays. | Nothing is made. The answer stays in the box, with the reason over it. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | No card shows. | Same. |
| Changed elsewhere | Answered or dismissed on another device, the card goes. | A second answer is refused before it makes anything: "This question was already answered or dismissed." |
| Deleted elsewhere | The card goes at the next look. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A full session only: no token reads or answers these cards.

**Encryption.** When a collection becomes encrypted, the server deletes the words of all cards and keeps their keys ([privacy model](../../privacy-model.md)).

**Offline and sync.** Deciding on a card needs the server. What an answer makes is queued like anything made here.

**Extensions.** Goals, Study, People and Subscriptions are read only while the member has them on. An older Study has no terms with dates.

**Preferences.** The model's call counts toward "Monthly token limit" and "Runs a day", and is a row "A card in Needs you" in [AI history](../ai/ai-history.md).

## Edge cases

- Two people with the same first name are called by their full names.
- A meeting is offered at 11:00, at 15:00 when that is taken, and not at all when both are.
- With many birthdays, the nearest days take the places; close people come first on the same day.

## Open questions and verification

- How good a real model's words are was not checked.
- The rules: the unit tests in `crates/aquamarine-core/src/moments.rs`. The limit and the cards: `crates/aquamarine-contract/tests/cases/asks.rs`.
