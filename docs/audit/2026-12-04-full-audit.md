# Full audit, 2026-12-04

Audit of main at `9e6fcb3f`, read-only, in a detached worktree. Seven agents each covered one area: pages from a user's view, UI consistency, AI features, server correctness and security, sync and encryption, feature gaps, and extensions and publishing. Tests and CI were out of scope (use `/test-audit`).

Main has since moved to `b55e7732` (feat/topbar-layout merged). Findings about screen headers may already be fixed there.

Method: static reading. One page agent rendered two onboarding screenshots, then stopped because the machine was short of memory. Every other finding comes from the code. **(checked)** means the coordinator opened the cited code and confirmed the finding. Every other must-fix and should-fix row was rechecked against the code by a separate verifier; one finding it refuted (web app cache header) moved to Opinionated, and two line numbers were corrected. UI20 was not fully rechecked.

Mockups for the five findings with more than one reasonable fix: https://claude.ai/artifact/7MY5gkUmLqg1Fq9Z4mq8Kv

## Overlap with the gaps audit

A second audit ran the same day: `docs/audit/gaps-2026-12-04/`, with its fix plan in `docs/rewrite/audit-fixes-2026-12-04.md`. Findings that plan already covers are marked **[gaps plan, phase N]** and are not planned again in `2026-12-04-plan.md`. That audit read an older checkout. Per-member preferences (`crates/aquamarine-server/src/preferences.rs:8`) and the removed settings are already on main, so its Phase 8 rows Settings 1 and 5 are stale. Its author is rechecking against main.

## Must fix

| ID | Finding | Where | Fix |
|---|---|---|---|
| SY1 | **(checked)** A 401, or a sign-in after the keychain was locked, deletes every unsent offline write with no warning. `fail()` calls `dropSession()`, which calls `clearRecords()` and sets `outbox = []`. | `clients/app/src/store.ts:483`, `:691`, `:2240`; keychain path `:313` | Keep each account's outbox and snapshot until it signs in again and flushes. Retry the keychain before treating the device as signed out. |
| SY2 | **(checked)** Creates are not idempotent. A request that times out after 20 s, or a 502 after the server committed, stays first in the outbox and is sent again, so tasks, notes, events and captures are duplicated. A sealed `createPage` makes a new UUID on every attempt. | `clients/app/src/api.ts:105`, `:252-257`; `store.ts:871` | Give each create a client UUID when it is queued, and have the server upsert on it. |
| SY3 | **(checked by two agents)** The change feed reads `id > since` on a bigserial that is inserted mid-transaction. A row that commits after a higher id was served is never delivered. `/me`'s `max(id)` cursor has the same race. | `crates/aquamarine-server/src/changes.rs:103-120`, `routes/views.rs:141-155`, `routes.rs:195`; client `store.ts:563` | Take a per-account advisory lock just before inserting a change, or serve only ids below the oldest in-flight transaction. Fetch the cursor before the lists. |
| SY4 | **(checked)** Workspace-folder edits and remote edits overwrite each other with no conflict copy. `pull()` sends the store's current body as the base, which after a sync is the other device's text. `mirror()` compares against the index hash, not the file on disk, so an unsaved Obsidian edit is overwritten. | `clients/app/src/vault.ts:419`, `:630-640` | Keep the last mirrored body per page as the base, and read the file before overwriting it. |
| SV1 | **(checked)** A token scoped to workspace A with `write:workspace` can delete any other workspace its user owns, with all its records. `Signed` checks the scope but never compares `session.account_id()` with the `:id` in the path. `POST /accounts` has the same gap. | `crates/aquamarine-server/src/routes/accounts.rs:316-358`, `auth.rs:364-380` | Refuse when the session is bound to a workspace other than the target, or allow these routes only for unrestricted sessions. |
| AI1 | **(checked)** A follow-up in the AI bar keeps only the first run's context. A new selection or newly opened note never reaches the model. | `crates/aquamarine-server/src/routes/ai/runs.rs:393-399`, `agent.rs:818` | Merge each run's own selection, page and ids, and send them with the follow-up. Mockup section 4. |
| AI2 | **(checked)** `notes_update` replaces the whole body, but tool results are cut at 20,000 characters, so an edit of a long note drops its end. In capture it saves without asking. | `routes/ai/toolbox.rs:546`, `agent.rs:46`, `agent.rs:1284` | Refuse a body update after a truncated read. Add append and replace-section tools. |
| AI3 | **(checked)** When a capture run only makes tasks, the whole message is removed from the daily note, even when it also said how the day went. | `clients/app/src/capture.ts:275-281` | Remove the entry only for a single-line task message, as decided in chat-capture-design. |
| AI4 | **(checked)** Capture chat keeps one conversation for the whole session, and the server refuses the 31st message. | `capture.ts:195`, `runs.rs:381` | Start a new conversation each day, or after 25 runs. |
| AI5 | Capture chat sends journal text to the provider in an encrypted workspace without the opt-in. | `capture.ts:194` | **[gaps plan, phase 1]** |
| EX1 | **(checked)** Unpublishing keeps the plaintext snapshot in `publications.body`. `docs/privacy-model.md:99` says it is removed. For an end-to-end encrypted note, the decrypted text stays on the server. | `crates/aquamarine-server/src/routes/pages/publications.rs:1461-1487` | When the reason is `unpublished`, and on expiry, clear title, body, link targets and linked page ids. Keep them only for `archived`, which restore needs. |
| UX1 | **(checked)** On touch screens a note's row menu (Rename, Move, Archive, Duplicate) is invisible, and iOS Safari sends no `contextmenu` on long-press, so on an iPhone it cannot be opened. | `clients/app/src/styles/app.css:549-553` | Under `(hover: none)`, show the button at 44px. |
| UX2 | **(checked)** Inputs use 15px text, and some 13px, so iOS zooms the page when a field is focused. | `styles/application.css:197`, `:358`; `app.css:769` | Inputs, selects and textareas use 16px below 768px. |
| GP1 | **(checked)** Ask answers from the newest notes when nothing matched. The owner decided it should say nothing matched. | `routes/ai/ask.rs:150-160`; `docs/behaviour/owner-questions.md:110` | **[gaps plan, phase 8, AI 3]** |
| GP2 | **(checked)** Undo after an extension's ui.crud delete recreates the record with a new id, so references to it break. | `clients/app/src/extensions/ui.js:708-716` | **[gaps plan, phase 8, Extensions 1]** |
| GP3 | **(checked)** Focus auto-extend runs only while the Focus screen is open. | `screens/focus.tsx:84-88` | **[gaps plan, phase 8, Focus 1]** |
| GP4 | The browser extension loses captures made offline. | `clients/extension/api.js`, `popup.js` | **[gaps plan, phase 8, Sync 3]** |

## Should fix

### Sync, offline and the desktop shell

| ID | Finding | Where | Fix |
|---|---|---|---|
| SY5 | "New folder" grants the webview recursive access to the whole parent folder, kept across restarts. | `clients/app/src/platform.ts:93`, `screens/onboarding.tsx:47`, `src-tauri/src/lib.rs:61` | A Rust command creates the child folder and allows only that path; revoke the old one on a switch. |
| SY6 | A write the server refuses (413, 422) reverts the note to the server copy, and the typed text is lost apart from a toast. | `store.ts:877`, `:910` | Save the text as a conflict copy before reverting a page write. |
| SY7 | A task, project, routine or event deleted while its create is in flight comes back. | `store.ts:745`, `:1240` | When the in-flight entry is the create, queue a delete with the server id. |
| SY8 | A workspace switch during a send writes A's record into B's store, snapshot and folder. | `store.ts:991` onward | Check the generation inside `send()` before changing the maps. |
| SY9 | A full localStorage silently stops saving the outbox; a later launch replays an old one. | `store.ts:2036` | Keep the outbox in IndexedDB apart from the cache, and show an error. |
| SY10 | **(checked)** After a full refresh, notes keep their old bodies under the new `updated_at`. | `store.ts:553-558` | Drop the stored body when `updated_at` changes. |
| SY11 | An empty or cut-off task file deletes every task in that list. | `vault.ts:553` (guard for notes at `:588`) | Skip the pull when a list file is empty and the index had lines. |
| SY12 | A rename plus an edit before the watcher runs splits a note in two. | `vault.ts`, rename detection in `pull` | Also match a missing file by title, parent and similar content. |
| SY13 | Markdown export of an encrypted workspace leaves out locked notes without saying so. | `clients/app/src/markdown_export.ts:20` | Return and show the number skipped. |

### Server

| ID | Finding | Where | Fix |
|---|---|---|---|
| SV2 | A device offline for more than 90 days keeps records deleted on the server, because old `changes` rows are pruned and no reset is signalled. | `crates/aquamarine-server/src/jobs.rs:72`, `routes/views.rs:124-216` | Answer `reset: true` when `since` is older than the oldest kept id; the client does a full resync. |
| SV3 | **(checked)** The task cycle check stops at depth 50. A deeper chain can be made into a loop, and deleting a task in it recurses without end. | `routes/tasks.rs:637-656`, `:823-860`; pages at `pages.rs:674` | Use a recursive CTE with a CYCLE clause and no depth cap, and a visited set in `destroy_task`. |
| SV4 | **(checked)** Signing out of the website deletes only the cookie session; the web app's derived token stays valid for up to 30 days. | `crates/aquamarine-server/src/browser.rs:490-502`, `routes/sign_in.rs:215` | Also delete sessions with that `browser_session_id`, and add an ON DELETE CASCADE foreign key. |
| SV5 | Two devices saving one note at once can lose one edit: the client's conflict check is GET then PATCH, with no precondition on the server. | `routes/pages.rs` update path, `store.ts:1046-1056` | Accept `base_updated_at` and answer 409 when it does not match. |
| SV6 | A token can mint a child token that drops its `kind = extension`, `extension_id` and expiry. | `routes/settings_devices.rs:161-245` | The child inherits kind and extension id, and the earlier expiry. |
| SV7 | Each publishing-domain create spawns a week-long DNS loop, with no cap per workspace. | `routes/publishing_domains.rs:184-266` | Cap pending domains and run the checks as queue jobs. |

### AI

| ID | Finding | Where | Fix |
|---|---|---|---|
| AI6 | A running answer cannot be stopped: no cancel route, and the turn loop never rechecks status. | `routes/ai/runs.rs:35-37`, `agent.rs:340`, `ai_bar.tsx:491` | Add a Stop button and check status between turns. Mockup section 4. |
| AI7 | The 120 s HTTP timeout probably covers reading the streamed body, while a reply may run to 16k tokens. Not checked at runtime. | `providers.rs:448`, `ai.rs:121` | Use a read-idle timeout for streams. |
| AI8 | Accepting a waiting `notes_update` overwrites edits made after it was proposed. | `routes/ai/executor.rs:189-275`, `ai_session.ts:253` | Store the page's `updated_at` with the proposal; refuse or re-diff on accept. |
| AI9 | `routines_start` saves at once in capture with no undo. | `agent.rs:46`, `executor.rs` ~474 | Exclude it from saves-at-once, or give it an undo record. |
| AI10 | Undo for capture's saved changes is gone after a reload. | `ai_session.ts:253` | Reload recent undoable applied actions too. |
| AI11 | A change saved at once tells the model the action id, not the record id, so it can't build on what it just made. | `agent.rs:1055` | Include `result.id` in the reply. |
| AI12 | Proposed event moves and deletes show only in the bar card; Today's timeline shows no pending AI rows. | `calendar.tsx:191`, `today.tsx:99`, `:297` | Dashed and struck rows on the Calendar and timeline. Mockup section 4. |
| AI13 | MCP writes in an encrypted workspace keep no undo record, `events_delete` included. | `routes/ai/endpoint.rs:809`, `:887` | Require confirm for deletes there, or keep a sealed undo snapshot. |
| AI14 | The bar always sends the current selection, Ctrl+J included, which in an encrypted workspace sends decrypted text with no opt-in. | `ai_bar.tsx:416`, `:425` | **[gaps plan, "Also fix", Ctrl+Shift+J]** |

### Extensions and publishing

| ID | Finding | Where | Fix |
|---|---|---|---|
| EX2 | "Update" matches index entries by id and version only, so a custom index can replace an official extension and take over its token, records and keys. | `clients/app/src/extensions/host.ts:309`, `:319-325` | Offer updates only from the same source; anything else is a new install with a prompt. Mockup section 5. |
| EX3 | `ext_settings:<id>` is not keyed by workspace and survives sign-out. | `host.ts:947-954` | Key as `ext_settings:<account>:<id>` and clear in `revokeAll`. |
| EX4 | People's "Add a task" copies a name and age from an encrypted People collection into a plain task; the plain-copy guard checks only `read:notes`. | `host.ts:800`, `auth.rs:780`, `community/people/main.js:957` | Also refuse plain writes when the extension owns an encrypted collection. The owner may consider this intended. |
| EX5 | The browser extension's sign-in creates an unrestricted device session, stored in `storage.local`. | `routes/sessions.rs:337`, `clients/extension/options.js:119` | Let the device flow mint a token limited to tasks, captures, today and preferences in one workspace. |
| EX6 | The browser extension pulls the whole `/changes` feed on every refresh and uses only the cursor. | `clients/extension/background.js:69` | Remove the call. |
| EX7 | People and Recipes don't adapt to tile size; People's header overflows in a small tile. | `community/people/main.js:291`, `:327`; `recipes/main.js:222`; `app.css:2039` | Use `ui.overflowMenu` and read `size`. |
| EX8 | Word count's "Count every note" never shows its total. | `community/word-count/main.js:34-35` | **[gaps plan, "Also fix"]** |

### Pages, from a user's view

| ID | Finding | Where | Fix |
|---|---|---|---|
| UX3 | A task in a free gap on Today becomes Now on tap, with no undo; the same row elsewhere opens the editor. | `screens/today_timeline.tsx:275`, `:388`, `:461` | Mockup section 2. |
| UX4 | On a past or future day, "Add to timeline" always says there is no free time, because `gaps={[]}` is passed. | `today_timeline.tsx:473` | Pass that day's gaps, or offer only "At [time]" off today. |
| UX5 | "Later today" hides the Now task with no undo, and the skip is lost on reload. | `today_timeline.tsx:231`, `:266` | Show the undo line. Mockup section 2. |
| UX6 | With the 12h clock, "10:30 pm" overflows the 42px time column. | `app.css:707` | Size the column to the clock format, `white-space: nowrap`. |
| UX7 | One thing has three names: Notes, "New page", "New note", and a "Page" field. | `pages.tsx:63`, `shell.tsx:437`, `:512`, `task_editor.tsx:418` | Use "note" in all UI copy. |
| UX8 | Copy still treats Inbox as a place: "Add to inbox", "Move to inbox", an Inbox stat. | `tasks.tsx:173`, `focus.tsx:378` | "Add task", "Remove time". |
| UX9 | Search's Ask shows without a key, and Enter on a query with no results calls `ask()` on its own. | `screens/search.tsx:96`, `:121-123` | Hide Ask without a key; Enter on no results does nothing. |
| UX10 | **(checked)** Project dots in search use colour names as a CSS background, so they are blank or off-palette. | `search.tsx:212` | Use the `c-${color}` class. |
| UX11 | Focus shows keyboard hints on phones. | `screens/focus.tsx:258-269`, `:344-358` | Hide `kbd` under `(hover: none)`. |
| UX12 | Today header touch targets are 22-28px with no coarse-pointer override. | `app.css:654`, `:656` | 44px under `(pointer: coarse)`. Recheck after the topbar merge. |

### UI kit consistency

| ID | Finding | Where | Fix |
|---|---|---|---|
| UI1 | **(checked)** Kit buttons and menus hover with `--accent-soft`; 51 legacy rules hover with `--state-hover`. | `ui/button.tsx:19`, `ui/dropdown-menu.tsx:58`, `ui/context-menu.tsx:43`, `styles/application.css:344` | Mockup section 1. |
| UI2 | Three icon-button systems in seven sizes; theme presets miss `.tool`. | `application.css:350`, `app.css:331`, `:437`, `:2352`; `shell.tsx:480-504`; `capture_chat.tsx:30-42`; `theme_styles.ts:413` | `IconButton` with a size prop everywhere; delete `.tool`. |
| UI3 | Four text-link button styles with different colours. | `application.css:348`, `app.css:1467`, `:1779`, `:1987` | `Button variant="link"` with an accent and a quiet tone. |
| UI4 | Six chip styles. | `application.css:422`, `app.css:656`, `:1144`, `:1298`, `:1515` | Kit `Chip` with tone, removable and pressed. |
| UI5 | Overlay shadows ignore `--shadow`. | `ui/dropdown-menu.tsx:35`, `ui/popover.tsx:26`, `ui/dialog.tsx:79`, `app.css:1046`, `:1064`, `:1119`, `:2321` | Map Tailwind shadows to `--shadow` in `styles/ui.css`. |
| UI6 | Four focus ring styles, some orange. | `application.css:213`, `ui/button.tsx:13`, `app.css:233`, `:407`, `:836`, `:2131` | `var(--focus)` outline everywhere. |
| UI7 | No z-index scale: 18 values. | `ui/dialog.tsx:15`, `app.css:1046`, `:1064`, `:1795`, `:2348` | `--z-sticky`, `--z-popover`, `--z-modal`, `--z-toast`. |
| UI8 | No type scale: 19 font sizes; page titles at five sizes. | `app.css:76`, `:596`, `:906`, `:1004`, `:1404`; `application.css:287` | `--text-xs` to `--text-2xl` and one page-title token. |
| UI9 | Radius literals bypass `--radius`. | `app.css:1515`, `:2349` and about 45 more | `--radius-sm`, `--radius`, `--radius-lg`; 999px only for pills. |
| UI10 | Capture chat is a hand-built modal with its own scrim. | `capture_chat.tsx`, `app.css:2348-2349`, `ui/dialog.tsx:31` | Decided by mockup section 3. |
| UI11 | Ten screens repeat render-and-dispose to open a dialog. | `calendar.tsx:609`, `gate.tsx:476`, `tasks.tsx:183`, `task_editor.tsx:42`, `projects.tsx:133`, `:232`, `routines.tsx:100`, `autoplan.tsx:100`, `icon_picker.tsx:21`, `confirm.tsx:45` | `openDialog<T>()` in `ui/dialog.tsx`. |
| UI12 | Danger actions are styled three ways. | `calendar.tsx:829`, `routines.tsx:228`, `projects.tsx:205`, `task_editor.tsx:460`, `page_tree.tsx:271` | `Button variant="danger-quiet"` and a `danger` menu item prop. |
| UI13 | Three settings toggles are raw checkboxes beside the kit `Switch`. | `settings/ai.tsx:71`, `settings/extensions.tsx:87`, `settings/webhooks.tsx:48` | `ui/switch.tsx` with a size prop. |
| UI14 | **(checked)** Routine step buttons draw ↑ ↓ × as text and don't dim when disabled. | `routines.tsx:217-219`, `application.css:347` | `IconButton` with ChevronUp, ChevronDown and X. |
| UI15 | A hand-built pager duplicates `ui/stepper.tsx`. | `today_timeline.tsx:142-144` | Use `Stepper`. |
| UI16 | Four hand-built tab lists; no kit Tabs. | `settings.tsx:234`, `workspace.tsx:363`, `:426`, `:527` | Kit `Tabs` on Kobalte. |
| UI17 | Two colour-swatch pickers with different ARIA. | `shared_fields.tsx:86`, `preference_control.tsx:57-59` | Move `ColorSwatches` into `ui/`. |
| UI18 | About 33 selectors are defined in both stylesheets, some conflicting. | e.g. `.routine-pill` at `application.css:448` and `app.css:639` | Merge each rule into one file. |
| UI19 | Unused CSS: topbar, today-grid, form-grid, inline-form, onboard and others. | `application.css:217-287`, `:380-392`, `:433-437`, `:555`, `:697-702`, `:725-735` | Delete. |
| UI20 | Some tile content changes layout on window width, against the tiled-widgets rule; breakpoints drift between 480 and 960. | `application.css:521`, `:551`; `app.css:2029` | `[data-tile]` and `ui/responsive.ts` sizes. |
| UI21 | The extension kit styles stats, progress bars and buttons differently from the app. | `app.css:2112`, `:2117`, `:1384`; `extensions/ui.js` | Emit the kit's classes from `ui.js`. |
| UI22 | The AI pill colours its text with `--accent`, low contrast in dark mode. | `app.css:1496` | `--accent-text`. |

### Feature gaps not in the gaps plan

| ID | Finding | Where | Fix |
|---|---|---|---|
| GP5 | **(checked)** Email sign-in is hidden whenever GitHub sign-in is on, although the owner wanted both offered. | `routes/sessions.rs:103`; `owner-questions.md:92` | Drop `&& !github`. |
| GP6 | Templates have no UI, though STATUS lists them as done. | `docs/behaviour/notes/templates.md`, `store.ts:47` | "Make template" and "New from template", or move to not planned. |
| GP7 | Dictation is claimed in STATUS but not built. | `STATUS.md:94`, `:248` | Drop "or dictated" from STATUS. |

The rest of the feature-gap agent's list (favorites, sidebar sync, archived delete, AI history undo, subtasks on repeat, drag reorder, Stream and Kanban, event delete undo, extension sync, recovery code, parsed-word clearing, private-network http, old palette chords, unused notification kinds, report email label and opt-out) is in the gaps plan, Phase 8. Stale docs are in its Phase 9.

## Opinionated

These need a decision, not a fix.

- The web app page carries a bearer token in its HTML and sends `Cache-Control: max-age=0, private, must-revalidate` (`browser.rs:646`). `no-store` would also keep it out of the browser's disk cache.
- Today still offers the old Cards dashboard one click away, against the 2026-12-01 decision. Remove it and `today_dashboard.ts`? (`today.tsx:44-61`, `:241-244`)
- Three entry points add tasks (Quick add, New task, capture chat) plus Today's write box. Mockup section 3.
- `encryption::decrypt_or_plain` treats undecryptable values as plain text; with zero users the fallback only hides a wrong key (`encryption.rs:49`).
- The desktop CSP allows `connect-src http: https:` (`tauri.conf.json:24`).
- Obsidian edits freeze the generated frontmatter into the body (`vault.ts`, `pageMarkdown`).
- `records::by_ids` has no `account_id` filter; no current caller leaks (`routes/records.rs:306-460`).
- Vault import overwrites a same-titled note with no copy (`routes/pages/vault.rs:594-611`).
- One import can hold about 512 MB, with no limit on concurrent imports (`routes/export.rs:46`, `:614-656`).
- Deleting a project clears `tasks.project_id` without logging task changes (`routes/projects.rs:386-400`).
- Jobs have no per-kind timeout (`queue.rs:300-310`).
- OAuth pending state, MCP codes and rate limits live in process memory (`routes/integrations.rs:76`, `mcp_oauth.rs:347`, `auth.rs`).
- The daily `changes` cleanup filters on `created_at` with no index (`jobs.rs:72`).
- The extension frame CSP allows `script-src 'unsafe-inline'` (`frame_host.ts:28`, `sandbox.ts:16`).
- An extension can take an id whose records are still on the server after an uninstall (`host.ts`, install).
- A manifest update can change MCP tools and collections without a prompt (`host.ts`, `registerData`). Mockup section 5.
- People still carries legacy fields with migration code (`community/people/manifest.json:26`).
- The capture prompt and agent prompt don't say input is messy; `notes_list` search is a plain ILIKE (`agent.rs:1113-1180`, `workspace.rs:841`).
- `notes_get` sends a sealed page's ciphertext to the model (`workspace.rs:864`).
- `POST /ai/runs` has no rate limit beyond one running run per conversation (`runs.rs:343`).
- Meta lines join three or four facts with " · ", and some settings hints run long (`settings/ai.tsx:297`, `:316`, `routines.tsx:48`).
- The suggestion card keeps its own token set copying the global one (`app.css:1110-1122`).
- Routine "Start" is disabled with no reason when a routine has no steps (`routines.tsx:57-73`).
- "Loading" shows at once with no delay (`load_state.tsx:8`).
- "Alt-click for the opposite" on search chips has no touch or keyboard equivalent (`search.tsx:131`).

## AI capability table

Current tools, from `crates/aquamarine-server/src/routes/ai/workspace.rs` unless noted.

| Tools | How it runs | Undo |
|---|---|---|
| Reads: notes, publication, tasks, routines, events, search, projects, tags | at once | n/a |
| web_search, find_tools, extension list and get | at once | n/a |
| notes_create, notes_update | proposed; capture saves at once | yes; none when notes are sealed |
| notes_move, notes_archive, notes_restore (app only) | proposed | yes |
| notes_publish, notes_unpublish | proposed; MCP runs at once | no |
| tasks create, update, complete, reopen, pause, resume, unschedule | proposed; capture saves at once | yes |
| events create, update, delete | proposed; delete waits in capture | yes; none via MCP on an encrypted calendar |
| projects create, update, archive (app only) | proposed | yes |
| routines start, advance, defer, abandon | proposed; start saves at once in capture | no |
| Extension record tools | proposed | yes, except encrypted collections via MCP |
| Remote MCP server tools | proposed, or at once if allowed | no |

Missing, by value: append and replace-section note edits; Autoplan as a tool, previewed as dashed calendar blocks; recurrence on create; `tasks_delete`, proposed and undoable; filters on `tasks_list` and a text query on `events_list`; an "undo that change" tool; reading the daily note by date; focus sessions and routine editing.

Risky now: `notes_update` after a truncated read; `notes_publish` via MCP with no undo; `events_delete` via MCP on an encrypted calendar; remote tools marked "allow without asking" together with `web_search`, which lets text injected into a note send data out (a known residual in STATUS); `routines_start` in capture.

## Checked and sound

Outbound SSRF protection, the Markdown renderer and published-page CSP, MCP OAuth, inbound webhook signatures, sign-in code throttling, extension record scoping, AI run scoping, error responses, member removal re-keying, AES-GCM nonces and key wrapping, the Tauri navigation guard, the extension worker sandbox and relay, and the SDK docs against `spec.json`.
