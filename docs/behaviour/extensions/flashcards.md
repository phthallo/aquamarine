# Flashcards

## Summary

Flashcards are the "Cards" tab of [Study](study.md). It reads flashcards from notes and schedules their reviews with FSRS-6. It also keeps cards that an MCP client or an agent adds, and cards pasted from an Anki text export.

| | |
|---|---|
| Scopes | `read:notes`, `write:notes` (the Anki import makes a note) |
| Reads as well | Study's `courses`, for the course of each deck |
| Collection | `cards`: the card's text, its deck, and its schedule |
| MCP tools | `flashcards_add`, `flashcards_list`, `flashcards_get`, `flashcards_update` |
| Command | "Review flashcards" |
| Widget | Flashcards due |

The code is an extension of its own, `community/flashcards`, named "Study cards" and marked `"partOf": "study"` ([parts](manage-extensions.md#parts)). It keeps its own token, because an extension that reads notes may not write tasks or events while notes are end-to-end encrypted, which Study does. Its records stay in `flashcards/cards` and its tools keep their names. Its addresses are `ext/flashcards` (the Cards tab) and `ext/flashcards/review`.

The extension's id is `flashcards`, not `cards`. The app's own stylesheet uses `card-*` classes, and an extension owns the classes named after its id.

## The simple case

In a note titled "Cell biology" the person writes `- Which enzyme unwinds DNA? :: Helicase`. They open Study, Cards, which lists the deck "Cell biology" with "1 due, 1 card". They press "Review 1" (or `r`). The card shows its question. They press "Show answer" (or Space), and the answer shows under a line with four buttons:

| Button | Key | Next review |
|---|---|---|
| Again | 1 | 1m |
| Hard | 2 | 6m |
| Good | 3 | 10m |
| Easy | 4 | 8d |

They press Good. The status note reads "Good, due in 10m", with Undo, and the review moves on. When nothing is left, it shows "Nothing due".

## The interaction, event by event

### Cards in notes

Every visit to the tab or the review reads the notes that changed since the last read; each is read once and then only when it changes. Lines inside fenced code and inline code are skipped. A leading list mark, number, checkbox or quote mark is dropped.

- **`question :: answer`**: a line with ` :: `, spaces on both sides, is one card. `std::io` is not one.
- **Cloze:** a line with `{{c1::answer}}` or `{{c1::answer::hint}}` is one card per number. The front shows that number's deletion as `[…]` or `[hint]` and the others as their answers. The back shows the whole line.
- A question written twice in one note is one card.

A card's deck is its note's title. Each card is one record, keyed by its note and a hash of its question, or for a cloze card of its line with the deletions emptied. Editing the answer, or the words inside a deletion, keeps the card's schedule. Editing the question starts a new card. A line removed from the note, or a note archived or deleted, deletes its cards.

### Decks and courses

The decks are grouped under their course, by name, and the ones without a course are under "Other decks". When no deck has a course there are no headings. A deck's menu has "Open note", for a deck read from a note, and "Move to a course". That opens a form with "Course", a list of the courses and "No course", which takes the deck out of its course.

The course keeps its decks in its `decks` field: the id of the note a deck is read from, so the deck stays in its course when the note is renamed or moved, or the id of one of its cards for a deck without a note. A deck is in one course. A deleted course leaves its decks under "Other decks" with their cards unchanged, and Undo puts them back.

### The queue

The review shows, in order:

1. learning and relearning cards that are due;
2. review cards that are due, oldest first;
3. new cards, oldest first, up to 20 a day, counting the cards started today.

Opening a deck reviews that deck only, and "Review N" on a course's page only the decks of that course.

### The schedule

The schedule is FSRS-6 with the default parameters of py-fsrs (`open-spaced-repetition/py-fsrs`, `fsrs/scheduler.py`): 21 weights, desired retention 0.9, a longest interval of 36,500 days, learning steps of 1 and 10 minutes, and a relearning step of 10 minutes. It has no fuzz, so the same rating at the same time always gives the same due time. A new card's first rating sets its stability to w[rating−1] and its difficulty from w[4] and w[5]. Then:

- **New and learning cards:**
  - Again goes back to the first step.
  - Hard waits halfway between the first two steps.
  - Good moves to the next step, or graduates after the last one.
  - Easy graduates at once.
- **Graduating:** a graduated card is due after its stability in days, rounded, at least 1.
- **Review cards:**
  - Again moves the card to relearning and counts a lapse.
  - Hard, Good and Easy set the next interval from the new stability.
- **Same-day reviews:** a second review on the same day uses FSRS's short-term stability.

Each button shows the wait its rating would give, as "10m", "6h", "39d", "2mo" or "1.2y".

Every rating saves at once. The status note's Undo puts back the card's schedule as it was and shows the card again.

### Import from Anki

"Import from Anki" asks for a deck name and Anki's "Notes in Plain Text" export:

- Fields are split by tab, or by the separator the `#separator:` header names.
- Other lines starting with `#` are skipped.
- HTML is removed, and `<br>` becomes a space.

Each note becomes one `- front :: back` line, or its cloze text. All the lines go into one new note titled with the deck name, and the cards come from that note. At most 2,000 cards go in one import. The note is the person's own: they delete or edit it like any note, which removes or changes its cards. Media and scheduling history are not imported.

### Cards added over MCP

`flashcards_add` stores a card with `front` and `back`, or `front` and `cloze` for a cloze card, and optionally `deck`. Every schedule field is optional, and a card without one is new. These cards have no note, so editing a note never removes them. Their deck is `deck`, or "Cards". This is how the planned Study agent (G39) drafts cards from a lecture note: either as `q :: a` lines in the note or through `flashcards_add`. `flashcards_list` shows `due` and `lapses`, so an agent can find weak cards for a practice quiz.

### Cards from a quiz

"Add wrong answers to Cards" at the end of a quiz that [the AI drew](../ai/ai-bar.md#finishing) makes a card of each question answered wrong: the question in front, the right answer and why on the back. They have no note, and their deck is the quiz's title. Undo deletes them.

## Design choice: the review screen

There was no reference screen. Three options were drawn in [the study pack options](../../design/study-pack/index.html) ([PNG](../../design/study-pack/options.png)):

- A: one card, Show answer, then four ratings with their next wait (Anki and Mochi);
- B: type the answer and check it (Quizlet's write mode);
- C: the due list with answers shown in place (RemNote's queue).

The pick is A:

- It has one focal point, the card.
- The waits on the buttons show the schedule instead of explaining it.
- It fits a 1/3 tile and a phone with no scrolling chrome.
- Space and 1 to 4 make it a keyboard-only loop.

B grades spelling rather than recall. C shows the next answers while the person is still reading the current card.

## Interactions with other systems

- **Encryption:** where notes are end-to-end encrypted, the `cards` collection has to be encrypted too before cards save (the extension holds `read:notes`). Card text is then sealed on the device like the note it came from.
- **AI:** none. The schedule is arithmetic on the device.

## Edge cases

- A collection holds at most 5,000 records, so a workspace has at most 5,000 cards.
- The day for the new-card limit is this device's day.
- A card with a very long line is cut to 4,000 characters.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/flashcards.test.ts`. It covers:
  - Flashcards becoming a part of Study: who gets Study turned on, who is asked, and that no record changes;
  - that Study gets no text of sealed cards, and that neither part comes back when an older app turned it off;
  - a deck's course after its note is renamed and after the course is deleted;
  - parsing, including code and cloze;
  - keeping a schedule across an answer edit;
  - the first-rating table;
  - relearning with the button waits worked out by hand from the FSRS-6 formulas, and Undo;
  - the Anki import.
- Contract case `extensions/study-pack` registers the manifest and calls `flashcards_add`.
