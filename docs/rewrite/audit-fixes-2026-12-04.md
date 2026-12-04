# Audit fixes, 2026-12-04

This plan fixes the must fix and should fix findings in [the gap audit](../audit/gaps-2026-12-04/README.md) that are still open on main at `f374a4c1`. The area files are in the same folder. Each phase below names the area file and the finding title it comes from, so the agent building it can read the full finding.

The first pass of the audit read `138506f7`, which was 117 commits behind main. This plan was rechecked item by item against `f374a4c1`. Items that main had already fixed were taken out. They are listed at the end with the commit that fixed each one. Line numbers below are for `f374a4c1`.

Graph view has its own plan (`docs/rewrite/graph-view.md`). The `feat/personal-extension` branch was merged into main as `f374a4c1`.

## Goal

When this plan is done:

- No text of an encrypted workspace reaches the server in plain without the person agreeing first.
- Every button in the desktop app works.
- The app and published pages render the same Markdown.
- Members see only the controls their role allows.
- Each member has their own notifications.
- The owner decisions of 2026-11-11 that are still open are built.
- The behaviour docs, STATUS.md, bug-triage.md, privacy-model.md and solid-port.md describe the code as it is.

## Decisions

- 2026-12-04, the owner: go on from the audit to fix plans, and graph view is in scope (planned separately in `docs/rewrite/graph-view.md`).
- Every schema change is a new file in `crates/aquamarine-server/migrations/`, registered in `src/migrate.rs`. Never edit the baseline: `migrate.rs` tracks versions only, so production and dev databases that already ran it would never get the change. There are no users, so no data backfill or compatibility code.
- 2026-12-04, the owner: desktop OAuth connects (calendars, MCP servers) stay as they are. The person signs in to the server in the browser first. A start link with no cookie session would let someone connect a victim's provider account into another workspace.
- The owner answered 44 questions on 2026-11-11 (`docs/behaviour/owner-questions.md`). Those answers are decisions. Phase 8 builds the ones not built yet.
- Look, layout, click and custom CSS preferences now belong to each member (commit `ec01e524`, `crates/aquamarine-server/src/preferences.rs:8-28`). Custom CSS is therefore no longer an admin control.
- A browser keeps Ctrl+N, T, W, R, P, Tab and the digit keys for itself (`clients/app/src/platform.ts:13`, `desktopKeys = inTauri`). The web app does not try to take them back. Phase 6 gives the web app other keys and fixes the docs.
- 2026-12-04, the owner: capture chat in an encrypted workspace asks once before sending to AI, naming the AI host, as note suggestions do. Ignore the steps marked for option (b).
- 2026-12-04, the owner: agents build this plan; merges into main stay local until the other sessions finish.

Progress (2026-12-04): Phases 1, 2, 5 and 7 and the Phase 4 server step are merged into main (`41dca2db`, `14c2988e`). Phase 6 is merged except step 4 (not built, by decision) and step 5 (desktop passkey sign-in, left out; the reason is in `docs/behaviour/start/sign-in.md`). Phases 3, 4 and 8 and graph view (option B) are merged into main as of `0bae97d3`. Phase 9 is done on branch `docs/audit-phase9` (2026-12-04): STATUS.md, the behaviour docs, bug-triage.md, privacy-model.md, solid-port.md and cutover.md § 6. Open items recorded there: edit mode accepts only `[a-z]+` callout types and shows footnotes as text (fixed on branch `fix/known-issues-2`); graph view has no screen-reader text list (fixed on branch `fix/known-issues-2`); auto-extend can add 15 minutes twice from two devices. Owner answers of 2026-12-04 are in `docs/behaviour/owner-questions.md`: Extensions 3 (a device turns an installed, synced-enabled extension on by itself) and Extensions 2 (a key rotation may make a new recovery code), both being built on their own branches.

## Consolidation first

Do these before Phases 1 and 3 add more code:

1. **One "is this collection encrypted" check in the client.** Today the check is done in several places: `store.writeBlocked(...)`, `api.sealing?.encrypts("pages")` in `clients/app/src/store.ts`, and checks in the note-suggestions path. Add `store.encrypts(collection): Promise<boolean>` next to the existing `sealing` helpers in `store.ts`, and use it in Phase 1 and in the existing callers.
2. **One Markdown pre-pass that knows about code.** Phase 3's fixes all need to skip fenced code and code spans. Write that splitter once, in `clients/app/src/markdown.ts`. It is the same rule as the fence tracking and the code removal already in `markdown.ts` (search for `inFence` and the regex that removes code).

The manager check already exists as `store.manager` (`clients/app/src/store.ts:256`) and the `ManagersOnly` wrapper (`clients/app/src/screens/settings.tsx:53-61`). Phase 5 reuses them.

## Phases

Each phase can run alongside the others unless it says otherwise. The hours are for one agent and include tests.

### Phase 1: privacy leaks (must fix, 4 h)

Findings: s5 "The event sheet sends an encrypted event's title…", s5 "Capture chat sends journal text in plain…", s5 "Ask about this… answers are sealed on the note but kept in plain in ai_runs", s5 "Tasks made from an encrypted note's sentences are stored in plain".

Files: `clients/app/src/screens/calendar.tsx`, `clients/app/src/capture.ts`, `clients/app/src/screens/today_timeline.tsx` (the write box), `clients/app/src/note_comments.ts`, `crates/aquamarine-server/src/routes/extension_encryptions.rs`, `crates/aquamarine-server/src/routes/ai/runs.rs`, `docs/privacy-model.md`.

Steps:

1. In `calendar.tsx:679-683` (`parseNow`), return early when `await props.store.encrypts("calendar_events")` is true and the event is not external. The same applies to the `await parseNow()` on save at `calendar.tsx:743`.
2. In `capture.ts:173-200` (`handle`), check `store.encrypts("pages")` before the `store.api.aiRun` call at `capture.ts:194`. When it is true and the person has not agreed for this workspace, take the plain-line path (the `!store.aiEnabled || store.offline` branch at `capture.ts:179-185`) and show one notice. The notice names the AI host and has an Allow button, as the note-suggestions opt-in does. Under owner pick (b), always take the plain-line path and skip the notice.
3. Server: when a workspace's notes are encrypted, an AI run for `capture: true` or for "ask about this" does not store `prompt` and `context` in `ai_runs`. Store empty strings and keep only the status and actions. Find where runs are inserted in `crates/aquamarine-server/src/routes/ai/runs.rs`.
4. `redact_ai_history` (`extension_encryptions.rs:918`) clears only `ai_actions.arguments`. When `pages` becomes encrypted, it must also clear `ai_runs.prompt` and `ai_runs.context` for that workspace.
5. Tasks proposed from an encrypted note's sentences (`clients/app/src/screens/note_suggestions.tsx`) keep their plain title, because tasks are never encrypted. Leave the behaviour as it is, and document it in privacy-model.md § 5 (Phase 9).

Done when: in a client test with `encrypts("calendar_events")` stubbed true, typing an event title makes no `/parse` call. In a client test with `encrypts("pages")` true and no consent, capture makes no `/ai/runs` call. A server unit test encrypts `pages` and finds empty `prompt` in every `ai_runs` row of that workspace.

### Phase 2: desktop permission list (must fix, 1 h)

Finding: p1 "Open workspace folder is refused by the Tauri ACL on desktop".

Files: `clients/app/src-tauri/build.rs`, `clients/app/src-tauri/capabilities/*.json`.

Steps:

1. Add `"open_workspace_folder"` to `COMMANDS` in `build.rs:5-27`, and `allow-open-workspace-folder` to the default capability. The command is defined at `src-tauri/src/lib.rs:41` and called from `clients/app/src/platform.ts:97`.
2. Check that every `#[tauri::command]` in `src-tauri/src/*.rs` is in `COMMANDS`. A unit test in `build.rs` or `lib.rs` can compare the `generate_handler!` list with `COMMANDS`.

Done when: `cargo check` in `src-tauri` passes under `rcheck.sh`, `grep -c open_workspace_folder clients/app/src-tauri/build.rs` is 1, and the comparison test passes.

### Phase 3: Markdown the same in the app and on published pages (should fix, 8 h)

Findings: s1 "Highlights and wikilinks are rewritten inside code in read mode", s1 "%% comments %% show in read mode but are removed from published pages", the s1 syntax table, s1 "No `[[` title picker; the link button asks for a URL", s1 "Renaming from the tree now rewrites wikilinks; renaming from the editor title does not", and the STATUS.md Markdown claim.

Files: `clients/app/src/markdown.ts`, `clients/app/src/editor/` (the link button and a new `[[` picker), `clients/app/src/screens/page_editors.tsx`, `clients/app/src/screens/pages.tsx`, `clients/app/src/screens/page_tree.tsx`, `crates/aquamarine-core` (the published renderer, for reference only).

Steps:

1. Use the code-aware splitter from Consolidation 2 in `toCommonMark` (`markdown.ts:82-94`), so wikilink, highlight and callout rewrites skip code.
2. Remove `%% … %%` comments before rendering, as the core renderer does.
3. Footnotes: add `marked-footnote` (check that the licence passes `deny.toml` and pnpm audit) or a small extension. Match the core renderer's HTML.
4. Callouts: accept any type, as the core does, not only `[a-z]+` (`CALLOUT`, `markdown.ts:14`). Unknown types render with the default note style.
5. `![[file.png]]`: when the target has an image extension, render the image the same way `![](…)` is rendered (remote images stay blocked), or the "Image not available" box the published page shows. Never create a note named "file.png".
6. Typing `[[` in the editor opens a title picker. Reuse `clients/app/src/screens/reference_picker.tsx` and `fuzzy.ts`. Enter inserts `[[Title]]`, Escape leaves the typed `[[` as it is. The Link toolbar button offers notes first and a URL second.
7. Renaming from the editor title also rewrites `[[Old title]]` links. Move `renameNote` (`page_tree.tsx:25`) to a shared module and call it from the editor's title save in `pages.tsx`.
8. Add a parity test with a shared fixture: one Markdown file that both `markdown.test.js` and a core unit test render, comparing the list of features each output contains (not the HTML).

Done when: the parity fixture passes in both test suites, `a == b && c == d` inside a code fence renders without `<mark>`, and a client test renames a note from the editor title and finds the link rewritten in a linking note.

### Phase 4: task bugs (should fix, 2 h)

Findings: s2 "Unschedule on a done task reopens it with completed_at kept", and the monthly part of s2 "Late completion and monthly drift in recurrence".

Files: `clients/app/src/screens/task_editor.tsx`, `crates/aquamarine-server/src/routes/tasks.rs`.

Steps:

1. Unschedule: hide it for done tasks (`task_editor.tsx:458`, add `!done` to the `Show`). On the server, `Action::Unschedule` at `tasks.rs:1081-1090` sets `status = "inbox"` without looking at `completed_at`. Keep the status when the task is done, or refuse with 422.
2. Monthly repeat: `tasks.rs:815` uses `checked_add_months` from the last date, so a task on the 31st drifts to the 28th and stays there. Keep the original day of the month: store the anchor day, or use the first due date's day capped at the month's length.

Done when: server unit tests cover unschedule on a done task and a monthly repeat that starts on the 31st (31 Jan, 28 Feb, 31 Mar).

### Phase 5: role checks the client still misses (should fix, 1.5 h)

Findings: s6 "Registering an extension needs a workspace admin", s3 "#35 is half fixed" (webhook addresses).

Files: `clients/app/src/screens/settings/extensions.tsx`, `crates/aquamarine-server/src/routes/settings_webhooks.rs`.

Steps:

1. The server requires a manager to enable or uninstall an extension (`crates/aquamarine-server/src/routes/extensions.rs:259,339`). In `extensions.tsx`, disable those buttons when `!store.manager` and show "Only the workspace owner and admins can change these.", the same text `ManagersOnly` shows.
2. Webhooks: the URL check at save time (`settings_webhooks.rs:97-101`) only checks the scheme. Also refuse private and loopback addresses there, using the same check the delivery path uses in `crates/aquamarine-server/src/outbound.rs`. Keep the check at delivery too.

Done when: a client test as a member finds the extension Enable and Uninstall buttons disabled. A contract case refuses `http://127.0.0.1/hook` at save with 422.

### Phase 6: web shortcuts and sign-in on each platform (should fix, 5 h)

Findings: s4 "On the web app, most app shortcuts are not bound", p1 "Web app shows the desktop sign-in gate after sign-out", s4 "Signing out of the web app (or a 401) shows the client's own sign-in screen", p1 "Desktop OAuth connects need a separate browser sign-in on the server", m0 (no passkey sign-in on desktop), s4 "Starter page promises a ? shortcut that does not exist".

Files: `clients/app/src/platform.ts`, `clients/app/src/screens/shell.tsx`, `clients/app/src/app.tsx`, `clients/app/src/store.ts`, `clients/app/src/screens/gate.tsx`, `crates/aquamarine-server/src/routes/integrations.rs`, `crates/aquamarine-server/src/routes/onboarding.rs`, `docs/rewrite/shortcuts.md`.

Steps:

1. Web keys: bind Alt+1 to 4 for the four screens, and Alt+N for capture, when `!desktopKeys()`. Show the key that applies on the current platform in the palette and in shortcuts.md.
2. Add a `?` shortcut (outside text fields) that opens the shortcuts list. The starter page text at `onboarding.rs:404` then becomes true.
3. Web sign-out or 401: in `screenFor` (`app.tsx:13-21`), on the web build, when `!store.signedIn`, send the browser to `/session/new?return_to=<current path>` instead of returning `"signin"`.
4. Desktop OAuth: not built (owner, 2026-12-04, see Decisions). The connections screen says to sign in to the server in the browser first.
5. Desktop passkey sign-in: adding a passkey on desktop already opens the browser (`clients/app/src/screens/settings/passkeys.tsx`, commit `150d4a12`). For sign-in, if WebKitGTK supports WebAuthn, add "Use a passkey" to `gate.tsx` with `/session/passkey/options` and `/session/passkey`. If it does not, leave it out and say so in the sign-in doc.
6. A 401 still drops queued writes with no warning. The sign-out buttons were fixed in `e0bfb129`. On a 401 with `store.pending > 0`, keep the outbox and show the count on the sign-in screen, so signing in again sends it.

Done when: a client test in a non-Tauri environment shows Alt+1 opening Today. A test of `screenFor` on the web build signed out returns a redirect, not "signin".
### Phase 7: notifications for each member (should fix, 3 h)

Finding: s4 "Notifications belong to the workspace, not to each member". Still true on main: the `notifications` table has `account_id` and one `read_at`, and no member column.

Done on main (merge `14c2988e`). Files: `crates/aquamarine-server/src/routes/notifications.rs`, and the code that inserts notifications (find it with `grep -rn 'INSERT INTO notifications' crates/aquamarine-server/src`).

Steps:

1. In new migrations (`20261204100000`, `20261204110000`), add `user_id uuid` (null means every member) and a table `notification_reads (notification_id, user_id, read_at)`. Drop `read_at` from `notifications`.
2. `notifications.rs`: list rows where `user_id IS NULL OR user_id = me`, with `read_at` joined from `notification_reads` for me. Mark read and read all write to `notification_reads`.
3. Inserters: a failing integration sync goes to every member (`NULL`). Anything tied to one person goes to that person.

Done when: a contract case with two members shows that a read by one leaves the other's unread count unchanged. Run it under `rcheck-light.sh`.

### Phase 8: owner decisions not built yet (should fix, 20.5 h in total)

The source is `docs/audit/gaps-2026-12-04/p2-status.md` § 4, "Still open". The rows that main has since built are listed under "Fixed on main" below. The remaining rows were checked against the list of commits since `138506f7`. No commit names any of them, but not every row was opened in the code again, so the builder confirms each one first. Work in the order listed. Items in different areas can run alongside each other.

| Question | Change | Hours |
|---|---|---|
| Sync 3 (#41) | The browser extension keeps an offline queue in `chrome.storage` and sends it when it is back online | 2 |
| Notes 4 | "Delete forever" for archived notes, and an "Archived" chip in search | 1.5 |
| Notes 5 | Favourite notes already exist (star in the page tree and palette, `clients/app/src/screens/page_tree.tsx:255,293`). List them in the sidebar under Notes | 1 |
| Notes 7 | The daily note opens in edit mode (`clients/app/src/screens/shell.tsx:171`, pass the mode) | 0.25 |
| Notes 9 | MCP can archive notes. `notes_archive` exists for the assistant (`routes/ai/executor.rs:448`) but is not served on `/mcp` and not in `routes/docs/reference.json`. Let it through the MCP filter and update `reference.json` | 0.5 |
| Settings 7 (#28) | Daily report email: fix the label, send at the chosen hour, send to the member who asked for it | 1 |
| Settings 8 | Each member can opt out of the report email. `daily_report_email` and `weekly_report_email` are workspace keys today (`preferences.rs:67-68`); make them member keys | 0.5 |
| Settings 10 (#49) | Remove the notification kinds the owner listed | 0.25 |
| Tasks 3 | Resize calendar events by dragging their bottom edge (`clients/app/src/screens/calendar.tsx`) | 1.5 |
| Tasks 4 (#57) | Reorder tasks by dragging within a list | 1.5 |
| Tasks 5 | Deleting a parsed fragment from the title clears the field it set (`task_editor.tsx`) | 1 |
| Tasks 6 (#64) | Subtask count on task rows, and copying a task copies its subtasks | 1 |
| Tasks 7 | Deleting an event offers Undo instead of asking (`calendar.tsx`) | 0.5 |
| Tasks 8 (#67) | Stream shows undated tasks, and Kanban's Done column starts collapsed (`screens/views.tsx`) | 0.5 |
| Shell 2 | Remove the old palette shortcuts Mod+K, Mod+P and Mod+Shift+F (`shell.tsx:277-280`) | 0.25 |
| Shell 4 | Sidebar order, hidden links and width sync as a preference. They are still kept on the device (`clients/app/src/screens/sidebar.tsx:26-28,53,201`) | 1 |
| Start 3 | Allow plain http for private network addresses, not only localhost (`clients/app/src/api.ts:14-20`) | 0.5 |
| Focus 1 (#31) | Auto-extend runs on the server, or from the store, not only while the Focus screen is open | 1.5 |
| AI 1 (#38) | Undo from the AI history list | 1 |
| AI 3 (#39) | Ask says "Nothing in your notes matched" when the search is empty | 0.25 |
| Extensions 1 | Undo restores the record with the same id (`clients/app/src/extensions/ui.js`): add a restore route or let create accept the id | 1 |
| Extensions 2 | Regenerate the recovery code in Settings, Account key (`settings/account_key.tsx`) | 1 |
| Extensions 3 | Enabled extensions sync per workspace, not per device (`extensions/host.ts`) | 1 |

The total is about 20.5 h if one agent does everything, or about 9 h of wall time across three agents (see Orchestration).

### Phase 9: docs refresh (should fix, 6 h)

Runs last, after Phases 1 to 8 are merged, so the docs describe the result.

Files: `docs/behaviour/**`, `STATUS.md`, `docs/behaviour/bug-triage.md`, `docs/privacy-model.md`, `docs/rewrite/solid-port.md`, `docs/rewrite/shortcuts.md`, `docs/extensions/*.md`, `docs/rewrite/cutover.md`.

Steps:

1. Work through every `kind: stale-doc` entry in the eight area files (85 entries). They were written against `138506f7`, so first check each against main: commit `f4ab1202` already brought the task docs up to date for capture, repeat and autoplan. Then fix the doc each one names. Worst first: the four Slint-era extension docs and `reference-picker.md` (rewrite from `docs/extensions/guide.md`), `quick-capture.md` and `inbox.md` (Ctrl+N opens the journal chat, and Quick add lives in the palette), `today/*.md` (the timeline), `workspace-folder.md`, `records-and-sync.md` and `navigation.md`. Settings docs also need the condensed tabs (`a94fd3d0`, `c62a95c0`) and per-member preferences (`ec01e524`).
2. bug-triage.md: mark each row fixed, partly fixed or not a bug. Use the table in `p2-status.md` § 1, the "Fixed on main" list below, and the result of Phases 1 to 8.
3. privacy-model.md: replace the Rails paths. Add rows for `suggestion_decisions`, `page_ai_comments`, `calendar_events.timezone`, `tasks.source_anchor`, `created_by` and the Personal extension's summary route (`POST /ai/personal_summary`). In § 5, describe the Phase 1 behaviour and the plain tasks made from note sentences.
4. STATUS.md: the scope families are 11 (`crates/aquamarine-server/src/auth.rs:29-41`) plus `publish:notes`. Also update:
   - the MCP tools: add events;
   - the test counts;
   - remove the Rails-file cutover line;
   - the Markdown claims;
   - remove "answers stay on the device";
   - the "+" claim: List's Overdue and Done, Stream's Missed and Completed, and Calendar days have none;
   - add the Personal extension and the Extensions sidebar heading.
5. solid-port.md: note that the Inbox and Projects screens were merged into Lists (commit 05badb44). The #1 tick covers the gate sign-out buttons since `e0bfb129`; it stays partial until Phase 6 step 6 covers a 401.
6. `docs/rewrite/cutover.md` § 6 still says to remove `clients/app`. Fix it.

Done when: `grep -rn 'ba92538' docs/behaviour` lists only footers that a changed doc has updated to the new commit, and each doc that was changed cites the commit it was checked against.

## Also fix (small items)

These came from the area files and fit no phase above. Give them to the agent of the phase in brackets.

- Word count's "Count every note" (`community/word-count/main.js:28-35`) saves the total and then opens Settings (`main.js:35`). Show "Every note: N words" in the widget instead. [Phase 8]
- Extensions: disabling one should remove its MCP tools (`clients/app/src/extensions/host.ts`, `disable`), and an update the server refuses should not replace the installed code. [Phase 8]
- Workspace folder: when the watcher fails, show an error and retry. Today the `.catch(() => {})` in `clients/app/src/platform.ts:87` swallows it. [Phase 2]
- Ctrl+Shift+J: the handler at `shell.tsx:262` treats it the same as Ctrl+J. Either send only the selection, or drop the separate shortcut from the hint and docs. [Phase 6]

## Orchestration

Three agents, each in its own worktree, each owning its files. Reserve files on agent-mail before editing, and take the `heavy-build` slot before `rcheck.sh` or `rcheck-light.sh`.

| Agent | Phases | Files it owns |
|---|---|---|
| A | 1, then 7, then Phase 4 server step, then Phase 8 server items (Notes 9, Settings 7, 8 and 10, Focus 1, AI 1 and 3, Extensions 1) | `crates/aquamarine-server/**`, `clients/app/src/capture.ts`, `note_comments.ts`, `screens/calendar.tsx` (Phase 1 lines only) |
| B | 2, then 5, then 6 | `clients/app/src-tauri/**`, `clients/app/src/screens/settings/**`, `screens/gate.tsx`, `app.tsx`, `platform.ts`, `screens/shell.tsx`, `store.ts` |
| C | 3, then Phase 4 client step, then Phase 8 client items | `clients/app/src/markdown.ts`, `editor/**`, `screens/page_editors.tsx`, `screens/pages.tsx`, `page_tree.tsx`, `screens/task_editor.tsx`, `views/**`, `screens/views.tsx`, `screens/sidebar.tsx`, `extensions/**`, `community/**`, `clients/extension/**` |

Agent C sends B any `store.ts` change it needs as a patch. Phase 5's webhook step is server code: agent B writes it in `settings_webhooks.rs` only, and agent A does not touch that file.

Merge order: Phase 2, Phase 1, Phase 5, Phase 3, Phase 4, Phase 7, Phase 6, Phase 8 items as each finishes, and Phase 9 last.

Before each merge into main, run the checks CI runs:

- `cargo fmt --all --check`;
- `cargo clippy -p aquamarine-server -p aquamarine-contract --all-targets -- -D warnings` with the rustup 1.95.0 toolchain first on PATH (dnf's cargo has no clippy);
- `cargo test -p aquamarine-server`, through `/home/phthallo/.cache/aquamarine-tools/rcheck-light.sh <worktree> <command>`;
- `pnpm check` and `pnpm test` in `clients/app`.

An MCP tool change also updates `crates/aquamarine-server/src/routes/docs/reference.json`, which `the_docs_reference_matches_the_served_tools` checks. Run the full contract tests every five merges.

## Tests

Invoke the `test-audit` skill before writing or changing any test, as the project's standing rule requires.

Add the tests named in each phase's "Done when".

Delete or rewrite:

- tests that assert the old palette chords in `clients/app/test/palette.test.tsx` or `shell_routes.test.tsx` (Shell 2);
- any test that expects the web app to show the sign-in gate (`clients/app/test/app.test.tsx`), after Phase 6, step 3;
- tests of `read_at` on `notifications` in the contract cases, rewritten for `notification_reads` (Phase 7).

Search for each with `grep -rn` before deleting. Delete only tests that assert behaviour this plan removes.

## Edge cases

- **Encryption:**
  - A workspace whose notes become encrypted while a capture run is in progress: the run finishes, but its `prompt` is cleared by step 4 of Phase 1.
  - Events from connected calendars are never encrypted, so parsing them stays on (`calendar.tsx:739`).
- **Offline:**
  - Capture with no network takes the plain-line path already.
  - The consent notice from Phase 1 must not block that path.
- **Long text:** a `[[` picker over 10,000 notes uses `fuzzy.ts` with a result limit.
- **Mobile and narrow windows:** the Phase 5 notice and the Phase 1 consent notice fit at 390 px. Alt shortcuts do not apply on touch.
- **Keyboard:** the `[[` picker works with the arrow keys, Enter and Escape. `?` is ignored in text fields.
- **Undo:**
  - Unschedule keeps its undo.
  - Event delete gets Undo (Phase 8, Tasks 7).
  - Undo of an extension record keeps its id (Phase 8, Extensions 1).
- **Repeats:** a monthly task on the 29th, 30th or 31st across February and a leap year.

## Out of scope

- Graph view (`docs/rewrite/graph-view.md`).
- These opinionated audit items, for discussion with the owner:
  - whether Quick add should get its own shortcut back;
  - whether the Today timeline should show routines, overdue tasks and the This week report;
  - deleting the leftover worktrees in `.claude/worktrees`.
- Android.

## Fixed on main since the first pass

These were in the first version of this plan. Main at `f374a4c1` already has them.

| Item | Commit |
|---|---|
| Adding a passkey (#12): WebAuthn in the web app, the browser from desktop | `150d4a12` |
| Focus length preference (#17) | `f008e3ad` |
| Repeat from completion (#21, owner Tasks 2) | `a632ee0a` |
| Autoplan work days, due dates and filter (#23, owner Tasks 1) | `a999e8eb` |
| Deleted project left in the filter (#24) | `22ceb788` |
| Six or more plain lines in a capture (#19) | `759e3fb2` |
| Editor save undoing a tree rename (#3) | `f6b1d238` |
| Renaming a note this device can't open is blocked, with the reason (#2) | `8b3d6c1f` |
| Unsent-writes warning on the gate sign-out buttons (#1, partly) | `e0bfb129` |
| Admin role: owner sets roles in Members; webhooks, connections and the Ask key are shown read-only to members (#13, owner Settings 2) | `3e7e7f92` |
| Per-member look, layout and click preferences, including custom CSS (#14, owner Settings 1) | `ec01e524` |
| Tag rename and delete rewrite `#tag` in text (#18, owner Settings 4) | `9a6dc452` |
| Unused break length, inbox zero and halfway cue preferences removed (#15, owner Settings 5) | `b30c0368` |
| Routine reminders removed (#16, owner Settings 6) | `4be833e2` |
| Sunday-start weekly email (#26) | `91e572d8` |
| Token scope picker (#40, owner Settings 9) | already in `clients/app/src/screens/settings/devices.tsx:150-156` |
| Invitation hint that said a profile joins at once | removed in the settings condense (`a94fd3d0`) |
