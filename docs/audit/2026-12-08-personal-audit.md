# Personal extension audit, 2026-12-08

Scope: `community/personal/` (manifest and `main.js`), the daily update in `clients/app/src/extensions/host.ts`, `POST /ai/personal_summary`, and where Personal meets notes, People, the assistant, Workflows, search and the graph. Read on main at `a5610b5b`. `community/personal` is the same on `feat/today-undo-check`, `feat/event-when-fields` and `feat/factories`. No unmerged branch fixes any of these findings.

The owner's brief: Personal should "work fluidly with the existing tools and Aquamarine philosophy". The main finding is that Personal is a closed system. Its pages, relationships, briefing and daily job copy what notes, People, the assistant's memory note and Workflows already do. None of these copies connects to the original.

UI findings were not rendered. There is no local dev server with a signed-in account, so the UI findings come from the code and the shipped CSS (`app.css` `.personal-*`, `.ext-*`). Treat them as unchecked.

## Must fix

1. **Undo after Delete brings the record back under a new id.** Every `~` link in notes, every page `refs` entry and every calendar link to it then reads "Unavailable". The cause is `community/personal/main.js:414`, which calls `records.create(collection, restored, { tags })` without the old id. Fix: keep `found.record.id` in `deleted` and pass `{ id }`, which `records.create` accepts for exactly this case (`docs/extensions/api.md:126`).
2. **The assistant never sees the briefing.** The briefing's tool says "Read it first", but the in-app agent loads only the note titled "memory" into its prompt (`crates/aquamarine-server/src/routes/ai/agent.rs:2092-2109` on main). The briefing reaches it only when the model happens to call `personal_briefing`. The user ends up keeping two "about me" texts, and only one of them works. Fix: make them one text (mockup section 3). A related problem: `memory()` reads the note's body from the server. In an end-to-end encrypted workspace that body is null, so the memory note never reaches the assistant there either.
3. **Relationships are kept in two places.** People has `how_met` and person-to-person `relationships` (`community/people/manifest.json`, `people` schema). Personal keeps a second record per person with `kind`, `since` and `summary`. People cannot read Personal's records, so a person's People page shows the Personal relationship only as one row in "Linked from". The relationship page's title is the kind ("best friend"), not the person's name (`main.js:240`). Fix: one home for it (mockup section 2).

## Should fix

4. **Personal pages are not notes, so they miss every note tool.** The body is a plain textarea (`main.js:285-301`) drawn by a private Markdown renderer (`main.js:88`). There is no editor, no `@`/`%`/`~` picker while writing, no wikilinks, no workspace-folder Markdown file (so no Obsidian), no app search (`screens/search.tsx` lists notes, tasks and routines only), no publishing, no history and no AI suggestions. Fix: store pages as notes (mockup section 1).
5. **The daily update is a second automation system.** It is hard-coded to the official Personal extension (`host.ts:962-1110`). It has its own device-local switch, so two devices with it on both run it every day, and its own status line. Workflows on main already run jobs on a schedule, with "ask first" and the encrypted-note path. Fix: run it as a workflow (mockup section 4).
6. **`sources` is not in the manifest's `links`.** A note that a page was written from therefore doesn't show that page in its backlinks or in the graph widget. The cause is `community/personal/manifest.json`, whose `links` names `pages.refs` only. Fix: add `sources`. This becomes unnecessary if pages become notes and link their sources in the body.
7. **Project and theme pages can't link a project or a routine.** `ui.recordPicker` and `ui.recordLink` cover notes, tasks, events and extension records only (`docs/extensions/api.md:164`). A "Health" theme page can't point to the "Morning" routine, and a project page can't point to the app's project. Fix: add `aquamarine/project-<id>` and `aquamarine/routine-<id>` refs to the picker and the link.
8. **The UI is hand-built where the SDK has components.** Personal builds its own forms, list and a separate delete page (`deleteView`, `main.js:258`), while the app's pattern is `ui.confirm` with Undo, and `ui.form`, `ui.list` and `ui.html` exist. Personal also has no workspace tags, which People and Recipes have through `ui.tagPicker`. Fix: rebuild on the SDK components. If pages become notes, only the index view is left to build.

## Opinionated

- The index ends in a "Daily updates" block with a paragraph about privacy (`main.js:166-180`). That is status in the centre of the screen, which goes against the standing hierarchy rule (`visual-hierarchy-unobtrusive-ui`). Show it as a muted line instead, and put the switch where its automation lives.
- A sidebar tab of AI-written pages sits near the "no separate AI pages" decision (`ai-enhances-existing-ui`). It survives because the person writes and reads these pages too, but the more Personal leans on notes, the less it is an AI page.
- The sections are fixed to theme, year and project. With pages as notes, a note's `category` or a tag can carry them, and the user can add their own.
- App-wide, not Personal only: the search screen doesn't list extension records at all (People, Recipes or Personal).
