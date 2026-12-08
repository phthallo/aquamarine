# Personal extension rework: plan

Audit: `docs/audit/2026-12-08-personal-audit.md`. Mockups: https://claude.ai/artifact/GCHVfC251iiZ13Km3xJfc2.

## Goal

Personal stops being a closed system:

- Its pages are ordinary notes, so they get the editor, the `@`/`%`/`~` pickers, search, workspace-folder Markdown files, history and encryption.
- The Personal tab is an index over those notes.
- What a person is to the user lives on their People record.
- The briefing is the note titled "memory", which the assistant reads on every turn, in encrypted workspaces too.
- The daily update is a workflow that the Personal extension sets up. It is listed apart from the user's own workflows, and the user is warned before pausing it.

The owner picked **1C** and **2A** and asked for **4B** with one change on 2026-12-08: extensions may set up workflows, which are kept separate from user workflows, and the user is warned before disabling one. **3A** waits for an answer (open question 1), so Phase 3 is marked as depending on it.

## Decisions this plan follows

- Zero users: no compatibility work (`zero-users`). The owner's own workspace does have Personal records, though. Phase 5 starts with an optional one-time conversion, which runs only if the owner asks for it (open question 3).
- AI results live in existing screens and have quiet entry points (`ai-enhances-existing-ui`).
- Status goes in the periphery, there is at most one filled button per area, and screens use no " · " meta lines and no bordered boxes for grouping (`visual-hierarchy-unobtrusive-ui`).
- Encrypted workspaces must work. A server-held workflow key is opt-in and must say plainly what it changes (`workflows-decisions`).
- Before merging: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings` on the rustup 1.95.0 toolchain, `cargo test -p aquamarine-server --lib`, and in `clients/app`, `pnpm check && pnpm lint && pnpm test`. A change to MCP tools needs `crates/aquamarine-server/src/routes/docs/reference.json`.
- The daily update never writes the memory note. Its text goes into every prompt, so only the user edits it.

## Consolidation first

- Phase 5 deletes Personal's private Markdown renderer (`main.js` `markdown`, `inline`, `emphasis`), its forms and its delete page. Notes render the pages, and the index is built with `ui.html`.
- Delete the `.personal-*` rules in `clients/app/src/styles/app.css` (search `.personal-`) that the new index no longer uses.
- Phase 5 deletes `refusePersonalDuplicate` in `clients/app/src/extensions/host.ts` (search by name), since Personal no longer has records for the assistant to propose.

## Phases

Branch: `feat/personal-rework` from main. Each agent works in its own `git worktree` on a sub-branch and merges into `feat/personal-rework`. Signed-in screenshots need a dev server with a seeded account. The Personal tab is at `#/ext/personal/personal`, and a person in People is at `#/ext/people/people/<id>`. When no such server is available, the tests below are the check, and the owner looks at the screen.

### Phase 1: quick fixes (about 1 hour, runs alongside 2 to 4)

These apply whatever the owner picks.

1. `community/personal/main.js`, `undo_delete`: keep the deleted record's id in `deleted` and restore with `records.create(collection, data, { tags, id })`.
2. `community/personal/manifest.json`: in `links`, change the `pages` entry's `fields` to `["refs", "sources"]`.

Check: in `clients/app/test/extensions.test.tsx`, extend "saves a Personal page and relationship from their forms…": after Delete and Undo, the page has its old id. Run `pnpm test -- extensions`.

### Phase 2: projects and routines in the record picker (about 3 hours, runs alongside 1, 3 and 4)

Files: the code behind `ui.recordPicker` and `ui.recordLink` in `clients/app/src/extensions/` (search by name), `clients/app/src/link_graph.ts`, `docs/extensions/api.md`, `docs/extensions/components.md`, `docs/behaviour/extensions/reference-picker.md`.

1. Accept `aquamarine/project-<id>` and `aquamarine/routine-<id>` for suggestions, labels and opening, in the same way as `aquamarine/task-<id>`.
2. Show them in the graph widget as the `record` kind.

Check: a test that a project and a routine can be picked, are named correctly, and open `#/projects/<id>` and `#/routines/<id>`.

### Phase 3: the memory note in encrypted workspaces, plus a per-member "About me" (owner picked both on 2026-12-08, about 6 hours, server and client)

Files: `crates/aquamarine-server/src/routes/ai/agent.rs` (`memory`, `personal_prompt`), the agent request in `clients/app/src/ai_session.ts`, `docs/privacy-model.md`, and the page in `docs/behaviour/ai/` that describes the assistant's instructions and memory.

1. When the workspace's "memory" note is encrypted, the client decrypts it and sends `memory` with each agent request, cut to 2,000 characters. The server uses that in place of its database read.
2. Keep both existing rules: the memory note is used only in a one-member workspace, and a keyed workflow run skips it.
3. The text stays inside `<memory>` as the user's data, as it is today.
4. Add a per-member "About me" field, stored and edited next to the member's existing assistant instructions (`super::settings::instructions`, Settings, AI), with a limit of 2,000 characters. Every member has one, so it also works in shared workspaces. The prompt carries it inside `<about_me>` as the user's data. A keyed workflow run skips it, as it does the instructions. Store it exactly as the instructions are stored. `docs/privacy-model.md` must say where it is kept and that the server can read it, as it can read the instructions.
5. The Personal index shows the memory note's first paragraph when the workspace has one member. Otherwise it shows the member's "About me", with a text button that opens Settings, AI.

Check: unit tests for `personal_prompt` with a sent memory, with none and for a keyed run. A client test that an encrypted memory note is sent and a plain one is not. Run clippy and the server unit tests.

### Phase 4: what a person is to you moves to People (pick 2A, about 5 hours, runs alongside 1 to 3)

Files: `community/people/manifest.json`, `community/people/main.js`, `community/index.json`, `reference.json`, `docs/behaviour/extensions/community-extensions.md`.

1. Add `close` to the `people` schema, an object with:
   - `kind`, required, 1 to 60 characters, such as "climbing partner";
   - `since`, optional, in the form YYYY, YYYY-MM or YYYY-MM-DD;
   - `summary`, optional Markdown, up to 20,000 characters.

   `how_met` stays as it is.
2. On a person's Overview tab, when `close` is set, show it first:
   - a line of muted text in `--ink-3`, such as "Climbing partner, since 2021";
   - the summary as body text below it.

   Use no border and no box. Leave the block out when `close` is empty. Add the three fields to the edit form under "How you met".
3. Add the filter "Close to you" to the People list, for records with `close`.
4. Extend the description of the `update` tool so an assistant writes `close` there. Bump People's version, and update `community/index.json` and `reference.json`.

Check: the People tests pass, plus one new test that saves `close`, shows it on Overview and filters by it.

### Phase 5: Personal 2.0, pages as notes (pick 1C, about 7 hours, after Phases 2 and 4)

Files: `community/personal/manifest.json`, `community/personal/main.js`, `community/index.json`, `reference.json`, `docs/behaviour/extensions/community-extensions.md`, `docs/privacy-model.md`, `clients/app/src/styles/app.css`, `host.ts` (deletion only).

SDK facts this phase relies on, as read on main:

- `notes.list()` returns pages without bodies but with `tags` and `category` (host.ts `"notes.list"`).
- The app reads `tags` and `category` from frontmatter and sends them in plain text next to an encrypted body (`sealing.ts`), so grouping works in encrypted workspaces.
- `notes.create` takes only `{ title, body }`, so a new page puts the frontmatter in its body.

The agent first confirms that a note created through `notes.create` in an encrypted workspace is sealed. If it isn't, it stops and reports.

1. Conversion (the owner chose to convert, 2026-12-08). The old records may be encrypted, so only the app can read them. Version 2.0.0 therefore keeps the `pages`, `relationships` and `briefing` collections in the manifest, with no tools.
   - When any of those collections has records, the index shows one line at the top: "Move 12 old pages into notes", with a text button "Move".
   - "Move" turns each page into a note: the title, the frontmatter `tags: [personal]` with `category` set from `section`, the summary as the first paragraph, then the body. `sources` become a "Sources" list of `[[note title]]` links, and `refs` stay as record links.
   - Each relationship becomes the `close` field of its People record. This needs People's `update` tool or the People record to be writable. If an extension can't write another extension's records, show the relationships in a list to copy by hand, and say so in the agent's report.
   - The briefing becomes a note titled "memory", or is added to the end of an existing one.
   - Each record is deleted only after its note or People change has saved. A failure leaves that record in place and counts it in the line.
   - Version 2.1 removes the collections and this code.
2. Manifest 2.0.0:
   - Scopes `read:notes` and `write:notes`.
   - Remove the collections, the tools, `references` (the `~about` prefix) and `links`.
   - Pages are notes whose frontmatter has `tags: [personal]` and `category: theme`, `year` or `project`.
3. The index view at `#/ext/personal/personal`, from top to bottom:
   - the update's status line (Phase 6);
   - the first paragraph of the memory note as plain text, which opens the note (`data-note`), or, when there is no memory note, "Write a memory note" as a text button;
   - the sections Themes, Years and Projects, each listing the notes tagged `personal` with that category. Years sort newest first, the others by title. A row shows the title, the updated date in `--ink-3`, and below them the note's first paragraph as plain text, clamped to 3 lines (owner's pick, 2026-12-08). The first paragraph is the first block of text after the frontmatter and any heading, with Markdown and link syntax removed. `notes.list()` has no bodies, so load each body with `notes.get(id)`. It answers from the local store when the body has synced, so it involves no AI. Render the rows at once with titles only, and fill each paragraph in as its body arrives. A locked note (no key on this device) shows no paragraph. Compact size shows titles only;
   - one row, "People close to you", which opens People's list filtered to "Close to you" through `workspace.open`.

   "New page" makes a note with that frontmatter and opens it. Compact size shows titles only.
4. Delete everything listed under Consolidation, and `refusePersonalDuplicate`.
5. MCP: the `personal_*` tools go. Outside clients reach the pages with `notes_list` (query "personal") and `notes_get`, the memory note with `notes_get`, and relationships with the People tools. Change `reference.json` to match.
6. Privacy: Personal records could be encrypted collection by collection. Pages now follow the workspace's note encryption. Say this in `community-extensions.md`.

Check: rewrite the kept tests (below). The new tests cover an empty workspace, 3 themes, 2 years and 1 project grouped correctly, "New page" frontmatter, and the "People close to you" row.

### Phase 6a: extensions can set up workflows (owner's pick, about 12 hours, server and client, runs alongside 1 to 4)

Files:

- a new migration `crates/aquamarine-server/migrations/<timestamp>_add_extension_to_workflows.sql`;
- `crates/aquamarine-server/src/routes/workflows.rs`;
- the extension install and enable code (server `routes/extensions*` and client `clients/app/src/extensions/host.ts`, found by `install` and `enable`);
- `clients/app/src/screens/settings/workflows.tsx`;
- `docs/extensions/guide.md`, `docs/extensions/api.md` and `docs/behaviour/` (the workflows page).

1. Migration: `ALTER TABLE workflows ADD COLUMN extension_id text` (null for the user's own) and `ADD COLUMN extension_key text` (the workflow's id inside the manifest). Add a unique index on `(account_id, user_id, extension_id, extension_key)` where `extension_id` is set. The change is additive, so the baseline stays untouched.
2. Manifest: add an optional `workflows` list. Each entry has an `id`, a `name`, `instructions`, and `trigger` with the fields `workflows.rs` already validates (`schedule` with `days` and `run_at`, or `interval`, or `change`). It may also set `saves` (default false, which is "Ask first"). Validate entries with the same function as user workflows.
3. Lifecycle: an extension's workflows are not created when it is enabled. The extension asks for one through a new SDK call, `aquamarine.workflows.ensure(id)`, which runs only during a view's `action`, so the user started it. The call creates the workflow for the signed-in member, or resumes it. `aquamarine.workflows.status(id)` answers `{ enabled, last_run: { at, status, error } }` and needs no scope. Turning the extension off pauses its workflows, and uninstalling deletes them.
4. The extension owns the instructions and the trigger. A manifest update rewrites them. The user can change "Ask first", the time of day and pause or resume. `PATCH` refuses other fields with 422 for extension workflows.
5. Settings, Workflows has two groups: "Yours", the existing list, and "Set up by extensions", where each row names its extension. These rows have no Delete.
6. Pausing an extension workflow opens the app's confirm dialog: "Pause Update Personal pages? Personal uses it to keep your Personal pages up to date. They stop updating until you resume it." The buttons are "Pause" (danger) and "Keep running". The same warning appears when the extension's own switch turns it off.
7. Loop detection, failure pausing, the daily run cap and run history apply as they do to user workflows. The 20-per-member limit counts only user workflows.
8. Where a run happens (owner picked C on 2026-12-08: on the device by default, with a server key as an opt-in). Add `runs_on text NOT NULL DEFAULT 'server'` (`server` or `device`). A manifest workflow may set `runs_on: device`, and Personal's does.
   - For a `device` workflow, the scheduler does not start the run. When `next_run_at` passes it marks the workflow due.
   - A signed-in app with the workspace's keys asks for due device workflows on start and every 15 minutes while it is open. It claims one with `POST /workflows/:id/claim`, which succeeds for exactly one device and expires after 10 minutes if no run follows.
   - The device then decrypts the notes changed since the last successful run and starts the run with them as context. It uses the same request size limits and splitting as the old `personal_summary` path, which this replaces.
   - The run is the normal agent run on the server. Writes to encrypted notes are proposals that the device seals, as encrypted writes from the assistant already are. With Ask first on, they wait for the user as usual.
   - If the user grants a workflow key ("Run while my devices are off"), the workflow switches to `server` and runs on schedule like a user workflow. Removing the key switches it back to `device`.
   - A user workflow can also be set to `device` in its form, labelled "Run on this device when the app is open". This costs nothing extra and makes the option general. It is the only option change user workflows get.
   - Check: a contract or unit test that two claims give one winner, and a client test that a due device workflow is claimed, run with decrypted notes and its encrypted writes sealed.

Check:

- server unit tests for validation of manifest workflows, the refused `PATCH` fields, and pause on extension off;
- a client test that the two groups render and that pausing an extension workflow asks first;
- a contract case for `ensure` creating exactly one workflow when called twice.

Run clippy and the server unit tests.

### Phase 6b: Personal's daily update becomes its workflow (after 5 and 6a, about 5 hours)

Files: `community/personal/manifest.json`, `community/personal/main.js`, `host.ts` (deletions), `crates/aquamarine-server/src/routes/ai/personal_summary.rs` and its router line in `routes/ai.rs` (deletions), `clients/app/src/api.ts`, `docs/behaviour/extensions/community-extensions.md`, `docs/privacy-model.md`.

1. The manifest declares a workflow with `id` `daily`, named "Update Personal pages", running daily at 07:00 with `saves: false`. Its instructions:

   > Read the notes changed since this workflow's last successful run. Start each Personal note with a two- to four-sentence summary paragraph, and cite the note each claim comes from inline as a [[wikilink]]. Update the notes tagged "personal": change one `##` section at a time with notes_replace_section, or create a note with the frontmatter `tags: [personal]` and `category: theme`, `year` or `project`. Don't create a note whose title matches an existing one. Don't shorten a section to less than half its length. Never change the note titled "memory". Write what a person is to the user in their People record's `close` field.

2. The run needs to know when the last successful run started. `start()` in `workflows.rs` gets that time from `ai_runs` and appends it to the prompt for every workflow, user or extension, as "Last successful run: <time>". `notes_list` gains an `updated_since` argument (update `reference.json`).
3. The Personal index shows a status line from `workflows.status("daily")`, in `--ink-3` text: "Updated this morning", "Last update failed: <reason>" or "Paused". It ends with a text button: "Update now" (starts a run), "Turn on" (calls `ensure`) or "Resume".
4. Encrypted workspace: the workflow runs on the device (`runs_on: device`, Phase 6a step 8), so it needs no key. The status line says when it last ran. When it is due and no device has run it yet, the line reads "Runs the next time the app is open". Settings, Workflows offers "Run while my devices are off", which grants a workflow key through the existing key screen.
5. Delete the device path: `dailySummary`, `summarise`, the `personal_summary_sent` storage, `PersonalSummary*` in `api.ts`, the route and its tests.

Check:

- rewrite the two daily-update tests as tests that the status line follows `workflows.status`, and that "Turn on" calls `ensure`;
- a server unit test that the prompt carries the last successful run;
- a unit test for `notes_list` with `updated_since`.

### Phase 7a: encrypted device runs can edit, and the waiting-changes count (owner, 2026-12-08, about 5 hours)

In an encrypted workspace without a key, a run only gets `notes_create` and `notes_append`. So "Update Personal pages" can't read or edit existing Personal pages, or read People. A device run has the keys, so it can do better:

1. Context. A device run of an extension workflow also sends:
   - the decrypted notes tagged `personal`, with their titles and bodies;
   - when the workflow's scopes allow People, each person's name, id and `close`.

   Both go inside `<device_context>` and are removed at the end of the run, as `<device_notes>` already are. Use the same size limits and splitting.
2. Tools. For a device run only, offer `notes_replace_section` and `notes_update` on the notes sent in step 1, and People's `update`, even where notes or People records are encrypted. Each call becomes a proposed change. On accept, the device that holds the keys encrypts and saves it, using the same path as other encrypted assistant writes.
3. Waiting changes. `workflows.status` gains `waiting`: the number of that workflow's proposed changes not yet accepted or skipped. The Personal status line adds "3 changes waiting", which opens the workflow's changes in Settings, Workflows.

### Phase 7b: the user picks how much of other extensions Personal may reach (owner, 2026-12-08, about 4 hours)

The owner's words: "user should be able to decide, but they should be made aware of limitations/permissions provided by both".

1. Narrow scopes: `read:extensions:<id>` and `write:extensions:<id>` cover one extension's records. Extension tokens, the record routes and `Toolbox::for_extension_workflow` all enforce them.
2. A manifest may declare `scopeChoices`: one question with options. Each option has a label, its scopes, and one plain sentence on what it allows and one on what it can't do. Personal's options:
   - "No other extensions": Personal can't see or change People, so what people are to you is not updated;
   - "People only": it can read and change People records, and nothing in other extensions;
   - "All extensions": it can read and change every extension's records, such as Recipes, not only People.

   The default is "People only".
3. The enable dialog shows the choice with those sentences. Settings, Extensions, Personal can change it later; a change re-mints the token and redeclares the workflow.
4. The Personal manifest drops the blanket `read:extensions`/`write:extensions` and uses the choice.

## Orchestration

| Agent | Phases | Owns |
| --- | --- | --- |
| 1 | 1, then 5 | `community/personal/**`, `.personal-*` CSS |
| 2 | 2 | picker and link code, `link_graph.ts`, picker docs |
| 3 | 3 | `agent.rs`, `ai_session.ts`, `privacy-model.md` until Phase 3 merges |
| 4 | 4 | `community/people/**` |
| 5 | 6a | the workflows migration, `workflows.rs`, `workflows.tsx`, extension lifecycle code |
| 1 again | 6b | Personal manifest workflow, `host.ts` summary code, `personal_summary.rs` |

Phases 1 to 4 and 6a run at once. Phase 5 waits for 2 and 4, and Phase 6b waits for 5 and 6a. Merge order: 1, 2, 3, 4, 6a, 5, 6b. `community/index.json`, `reference.json` and `community-extensions.md` are shared, so each agent takes the agent-mail reservation before editing them.

## Tests

Every agent runs `test-audit` before writing tests. Tests in `clients/app/test/extensions.test.tsx`:

- "saves a Personal page and relationship from their forms and draws the page's Markdown and record links": Phase 1 extends it; Phase 5 rewrites it as an index-over-notes test.
- "updates Personal from notes changed since its last run, once a day, and only for the official extension" and "sends a backlog of long notes over several Personal updates, within what the route takes": delete in Phase 6b, and replace them with the status-line tests.
- `clients/app/test/` workflows tests (`workflows*.test.tsx`): extend them for the two groups and the pause warning in Phase 6a.
- "encrypts a Personal page the assistant proposed when it is accepted, and refuses one already there": delete in Phase 5. Note encryption covers it.

## Edge cases

- Empty: no personal notes and no memory note. The index shows one line and "New page", with no empty boxes.
- Long text: a 200-character title clamps to one line. A memory note over 2,000 characters shows a muted line: "The assistant reads the first 2,000 characters."
- Offline: the index lists the notes this device has synced. "Update now" is disabled and says why.
- Encrypted workspace: pages are encrypted notes, the client sends the memory note (Phase 3), and the update seals what it writes (Phase 6).
- Several members: the memory note is not used. The index says so where the memory paragraph would be.
- Keyboard: index rows are buttons, and `n` opens "New page" (`data-key`).
- Undo: deleting a page archives the note, which already has Undo.
- Mobile: at 390 wide the index is one column with "New page" in the header.

## Out of scope

- Extension records on the search screen. This affects every extension and needs its own plan.
- User-defined sections beyond theme, year and project.
- The opinionated findings in the audit.
- Letting the user edit an extension workflow's instructions.

## Open questions

1. (Answered 2026-12-08: both. See Phase 3.)
2. (Answered 2026-12-08: C, on the device by default, with a server key as an opt-in. See Phase 6a, step 8.)
3. (Answered 2026-12-08: convert. See Phase 5, step 1.)
