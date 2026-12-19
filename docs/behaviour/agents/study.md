# Study agents

## Summary

Three standing agents in `community/agents/study/` help a student: flashcards from lecture notes, a practice quiz before each exam, and times for study sessions. Each one is a workflow whose tool step is a rule pass (`ai/workspace/study_agents.rs`). They need no model, so they run with AI off and send nothing to a provider. A pass records each change it makes with the workspace's own tools, so the changes wait in Needs you as one set per run, each with Undo. The passes are offered only to workflow tool steps; the in-app AI and MCP clients never see them.

| Agent | Starts | Tier | Needs AI |
|---|---|---|---|
| Lecture flashcards | Every hour | Ask | No |
| Exam practice | Daily at 07:00 | Ask | No |
| Study sessions | Daily at 07:30 | Ask | No |

The plan's row for these agents (G39) names no tier, so each starts on Ask: every change is a proposal the member accepts or dismisses. The Agents screen changes the tier.

A change an agent proposed before is never proposed again, whatever became of it. A dismissed card, quiz or session time stays dismissed. The passes compare against the agent's earlier changes (`ai_actions`), so they keep no state of their own.

## Lecture flashcards

`lecture_flashcards` reads the notes changed in the last 7 days, but not in the last 2 minutes, at most 200. Templates, drafts and archived notes are left out. A note is a lecture note when:

- **its title or its folder's name** reads as lectures: "Lecture 4", "BIOL1001 lectures", "Lec 3", "lec3", "Tutorial 2", "Seminar 1", "Class notes". One slip is allowed in "lecture" ("Lectrue 5"). "Lecturer" is a person and doesn't count, and "tutorial" counts only with a number after it;
- **or it is tagged** `#lecture` or `#lectures`, in its text or in the `tags:` line of its front matter.

In a lecture note, outside front matter and code blocks, a line that defines a term becomes a card `term :: definition`:

| Line | Card |
|---|---|
| `Osmosis: water moving across a membrane` | `Osmosis :: water moving across a membrane` |
| `- **ATP** - the energy carrier of the cell` | `ATP :: the energy carrier of the cell` |
| `Entropy is defined as the disorder of a system` | `Entropy :: the disorder of a system` |
| `Homeostasis refers to keeping a steady inner state` | `Homeostasis :: keeping a steady inner state` |

The term and definition can also be joined by an em dash, an en dash, `=` or "means". The term is 1 to 5 words and the definition 3 or more. These lines are not cards:

- a heading, quote, table row or checkbox;
- a line that holds a link, a card (`::`) or a cloze;
- a term that is a question, starts with a digit ("10:30 - start"), or labels the note's details, such as Date, Room, Reading, Due or Agenda;
- a term the note already has a card for.

Each note gets at most 10 cards a run. They are proposed with `notes_upsert` as items of the note's "Flashcards" section, which is added when missing. The Flashcards extension reads them as cards once the change is accepted. The reply counts the cards and notes, then "N encrypted notes skipped." for sealed notes changed in the same 7 days. The server can't read sealed notes, so it can't tell which of them are lectures.

## Exam practice

`exam_practice_quiz` reads the events of the next few days. An event 1 to 3 days away, on the workspace's clock, is an exam when:

- **its title reads as one:** "Exam", "Examination", "Final", "Finals", "Midterm", "mid-term", "Mid term", "midsem", "Mid-semester", with one slip allowed ("exma", "Midtrem", "fianl");
- **or it is a Study assessment's event** (`extension_id` study) whose assessment has kind `exam`, when the server can read that record.

"Final" doesn't count before draft, cut, version, presentation, round, match, game, episode and the like, or after semi, quarter, grand or cup. "Finale", "finally" and "midterm elections" don't count. "Test" and "quiz" are left out: "test" names too many other things, and a quiz needs no practice quiz.

For each exam the agent proposes a task with `tasks_create`:

- **Title:** "Practice quiz: " and the exam's name, which is the assessment's title when there is one, else the event's title.
- **Notes:** "For <exam> on <weekday day month>."
- **Due:** 3 days before the exam, or today when that day has passed.
- **Length:** 45 minutes.
- **Link:** the Study assessment (`study/<id>`), when the event has one.

The title and notes together name the exam, so one exam gets one quiz. Sealed events are skipped and counted ("N encrypted events skipped.").

## Study sessions

`book_study_sessions` places tasks with Autoplan's scheduler (C7, `tasks::plan`), on the work days and free time Autoplan uses. It reads the member's open tasks (theirs or no one's) that have no time, are not paused and are not past due, when they are:

- a Study session: a title starting "Study for " and a link to a Study record; Study names the sessions it plans this way;
- or a practice quiz: a title starting "Practice quiz: ".

It places them in the next 14 days, today included, and proposes each time with `tasks_update` (`scheduled_at` and `duration_minutes`). A time the agent proposed earlier that still waits is kept where it is, so two runs never offer the same slot twice. A task the scheduler can't fit gets no proposal; the next run tries again.

## Design choice: rule passes, not instructions

Each agent could have been a workflow with instructions for the member's model. Two options were weighed:

1. **Instructions:** the model reads lecture notes and writes better cards, and reads exam titles in any phrasing. Each run spends tokens, needs AI on, and sends note text to a provider.
2. **Rule passes (picked):** fixed rules for lecture notes, definitions and exam titles, tested against tables of messy input. They run with AI off and every hour without cost. A definition written as a full sentence ("Osmosis is how water...") is missed.

Option 2 follows the plan's "cheap first" rule. An AI step can be added later for the notes the rules flag.

## Kept tests

- `cargo test -p aquamarine-server --lib study_agents`: the exam title, lecture note and definition tables, and every Study pack running a Study pass.
- Contract cases `audience-agents/study-lecture-cards`, `audience-agents/study-exam-practice` and `audience-agents/study-sessions`. Each case proposes, runs again to check that nothing repeats, dismisses a change, and runs once more to check that the dismissal sticks. The first two also count a sealed note or event.
- Contract case `audience-agents/ai-off-passes-call-no-model`: with AI off and a provider selected, each Study pass proposes a change and sends nothing to the provider.
