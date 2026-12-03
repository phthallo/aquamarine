# P2: status claims, bug triage, owner questions, feat/personal-extension

Repo at HEAD 138506f7 (feat/today-undo-check), read statically. Paths are relative to /home/phthallo/Documents/aquamarine. Line numbers are from the working tree at HEAD. "Fix commit" is the first commit found by `git log -S <string> -- <file>` and is left out where the lookup was not clear.

## 1. Bug triage table

Status values: **fixed**, **partly fixed**, **still present**, **changed / n.a.** (the code was rewritten or the owner's answer makes the old behaviour the intended one), **not present (row unconfirmed)** (the code that answers the row was already in ba92538, so the row was wrong when written), **can't tell**.

| # | Title | Status | Evidence |
|---|---|---|---|
| 1 | Switching workspace discards queued writes | partly fixed | `screens/confirm.tsx:14-20` `confirmLeave` warns with the count before a switch (`shell.tsx:447,560,576`, `settings.tsx:171`), sign-out (`settings.tsx:79-81`, `onboarding.tsx:57,109`) and Create (`gate.tsx:368`). Gaps: `gate.tsx:338` and `:358` still call `signOut()` with no confirmation, and `deleteWorkspace` (`settings.tsx:97-115`) never mentions waiting writes. Fix commit cab7a6cc. |
| 2 | Renaming a locked note is refused | still present | The tree still offers Rename on a locked note (`page_tree.tsx:228,264-265`). `api.ts:262` fetches the server copy, whose body is null without the key, and `sealing.ts:173` throws 403 locked. After one reseal retry (`store.ts:852-856`) the write is refused and reverted. The comment at `pages.tsx:207` ("can still be renamed") is wrong; the editor itself is read-only on a locked note (`pages.tsx:249,419`). |
| 3 | Editor save undoes a rename made in the tree | still present | `pages.tsx:180-183` takes an outside title only when not "Editing" and not saving; `pages.tsx:194,208` always send `title` with the body. Narrower than before: only while typing or saving. |
| 4 | Rename field has no length limit | still present | `page_tree.tsx:139-149` has no `maxlength`; server refuses over 200 (`routes/pages.rs:648-649`). |
| 5 | Escape in a rename field may commit | fixed | `page_tree.tsx:99-102`: the blur after Escape finds `renaming()` already null and returns. Fix commit 71534e7c. |
| 6 | Renaming does not update links | fixed | `page_tree.tsx:25-45` `renameNote` rewrites `[[Old title]]` via `wikilink_rename.ts`, skipping locked notes. |
| 7 | The app loads at most 200 notes | fixed | `api.ts:228-235` pages with `offset`; server pages 200 at a time (`routes/pages.rs:62,863`). Fix commit cab7a6cc. |
| 8 | Remote change overwritten with no conflict copy | fixed | `store.ts:1033-1045` compares the server body with `base_body` and the sent body; `pages.tsx:141-155` keeps the edit's base. Fix commit 907a3819. |
| 9 | Conflict copy when only metadata changed | fixed | `store.ts:1039` compares bodies, not `updated_at`. |
| 10 | Second conflict copy after a failed send | fixed | `store.ts:1042-1043` moves `base_body` to the server body and snapshots before the update is sent. |
| 11 | Web sign-out leaves the browser signed in | fixed | `store.ts:441-472` `endBrowserSession` sends `DELETE /session`; server route `routes/sign_in.rs:29`. Fix commit 907a3819. |
| 12 | A passkey cannot be added | still present | `screens/settings/passkeys.tsx:46` opens `/<id>/settings/passkeys`; the only `/{account_id}` routes are `/`, `/start` and `/app` (`routes/home.rs:22-23`, `routes/web_app.rs:31-33`). `api.registerPasskey` (`api.ts:396`) has no caller (`grep -rn registerPasskey clients/app/src`). |
| 13 | No role checks; admin role cannot be given | partly fixed | `require_manager` now gates webhooks (`settings_webhooks.rs:176,216,246`), connections (`connections.rs:273-369`), the Ask key (`settings_ask.rs:72`), extensions (`extensions.rs:259,339`) and members. Not gated: device tokens (`settings_devices.rs:162`) and every preference except custom CSS (`routes.rs:114-119`). No route sets role `admin` (`grep -rn "UPDATE memberships\|SET role" crates/aquamarine-server/src` is empty). |
| 14 | Preferences shared by every member | still present | Only `accounts.preferences` exists (`migrations/20261114110000_create_baseline.sql:16`); `grep -rn "user_preferences\|memberships.preferences" crates` is empty. |
| 15 | Settings that do nothing | still present | `preference_fields.js:52,54,64` still list Break length, inbox count and Halfway cue; `routines.tsx:211-212` still show Halfway cue and Sound. No reader: `grep -rn "break_minutes\|inbox_zero_required\|routine_halfway_cue" clients/app/src crates --include='*.ts' --include='*.tsx' --include='*.rs'` hits only the preference lists. |
| 16 | Routine reminders never fire | still present | `routines.tsx:165-166` sends `finish_by: null`; the reminder job still runs (`routes/routines.rs:795`, `queue.rs:472`) and the setting is still shown (`preference_fields.js:63`). |
| 17 | "Focus length" ignored | still present | `store.ts:25` `FOCUS_MINUTES = 25`, used at `store.ts:1746`; `focus_minutes` is never read in the client. |
| 18 | Tag rename/delete leave old tag in text | still present | `routes/settings_tags.rs:75-170` changes only the tag rows; `screens/tag.tsx:46-68` and `settings/tags.tsx:22-43` do not touch bodies or titles. |
| 19 | Six or more plain lines create nothing | still present | `routes/captures.rs:416` uses unbulleted lines only when there are 5 or fewer. |
| 20 | Saving a task parses its title again | fixed | `task_editor.tsx:107` skips the parse when `existing?.title === raw`. Fix commit cab7a6cc. |
| 21 | Late completion makes an overdue occurrence | still present | `routes/tasks.rs:752-755` bases the next date on `due_on`, then `scheduled_at`, then today; `RECURRENCES` (`tasks.rs:51`) has no "from completion" mode. |
| 22 | Completing a done repeating task makes another | fixed | `routes/tasks.rs:705-713` locks the row and returns a done task unchanged. Fix commit 9c0e666e. |
| 23 | Autoplan ignores work days, filter, due dates | still present | `routes/tasks.rs:1371-1377` adds every day in range; `open_day` (`tasks.rs:1512-1531`) reads only `work_start`/`work_end`. Candidates (`tasks.rs:1388-1391`) ignore the Tasks filter and due dates beyond ordering. |
| 24 | Deleting the selected project empties the views | still present | `projects.tsx:174-177` and `store.ts:1633-1643` do not clear `task_filter.project_id`; `normalizeFilter` (`views/task_filters.tsx:28-34`) keeps a dead id. |
| 25 | Folder deletes/renames/new dirs not carried | fixed | `vault.ts:576-640`: renamed or moved files rename and move the note, deleted files archive it, new directories become folders. Fix commit fd36a038. |
| 26 | Weekly email for Sunday-start week nearly empty | still present | `reports.rs:362` sends Sunday 18:00 with that date; `mailer.rs:374` passes it to `reports::week`, which with `week_start = sunday` starts the week on that same Sunday (`reports.rs:68-74`). |
| 27 | Task editor save overwrites remote fields | fixed | `task_editor.tsx:163-172` sends only changed fields. Fix commit cab7a6cc. |
| 28 | Daily report label, hour, recipients | still present | Label `preference_fields.js:61`; hour match `reports.rs:327`; every member `reports.rs:334,366` via `member_ids` (`reports.rs:307`). |
| 29 | Refused key drops folded write; emptied number sends 0 | partly fixed | Number: `preference_control.tsx:27-37` saves nothing for an empty value and clamps. Folding: `store.ts:1705-1719` still folds; `PATCH /me` drops unpermitted shapes key by key (`routes.rs:136-148`) but then validates the whole result (`onboarding.rs` `save` → `preferences::errors`), so one bad value can still refuse the whole folded write. Not confirmed which values reach that check. |
| 30 | Applying/importing a theme overwrites custom CSS | still present | `theme.ts:268-270` `snapshotPrefs` always sets `custom_css`; used by Apply (`settings/theme.tsx:223`) and Import (`:127`) with no prompt. Server keeps a member's CSS (`routes.rs:120-131`), but a manager's apply still replaces it. |
| 31 | Auto-extend runs only while Focus is open | still present | `focus.tsx:79-82` effect lives in the Focus screen; no server-side extension (`grep -n auto_extend crates/aquamarine-server/src/routes/focus.rs` shows storage only). |
| 32 | Capture submits during IME composition | fixed | `tasks.tsx:166` checks `!e.isComposing`. Fix commit cab7a6cc. |
| 33 | Encryption copy says titles stay readable | fixed | `settings/account_key.tsx:13` "Titles and bodies are encrypted on this device". Fix commit f233b4d5. |
| 34 | Extension "Open Aquamarine" link has no route | still present | `clients/extension/popup.js:48` builds `/<id>/today`; no such route (see #12). |
| 35 | Webhook addresses not checked for private networks | fixed | `webhooks.rs:303-333` pins resolved addresses and refuses private ones; `settings_webhooks.rs:88-97` validates. |
| 36 | Encrypting an extension collection does not flush outbox | changed / n.a. | Extension record writes do not use the outbox (`grep -rln "outbox\|enqueue" clients/app/src/extensions` is empty; `extensions/host.ts:921` calls the API directly), so there is nothing to flush. |
| 37 | Search may match a locked note by empty title | not present (row unconfirmed) | `store.ts:1878-1881` `hit` needs a non-empty query and `"".includes(q)` is false. The check was added in 685a760a (2026-11-04), an ancestor of ba92538, so the row was wrong when written. |
| 38 | AI actions cannot be undone from AI history | still present | `settings/ai_history.tsx:39-40` offers only Show and Delete. |
| 39 | Ask answers from unrelated pages | still present | `routes/ai/ask.rs:152-156` falls back to the latest notes. |
| 40 | Devices creates only full-access tokens | partly fixed | Plain device tokens still post only a name (`settings/devices.tsx:57`, `api.ts:380`). Key tokens get read/write scopes per collection (`devices.tsx:69-72`). |
| 41 | Extension: stale badge, silent failures, 401, partial sync | still present | A menu or shortcut capture syncs the badge after 1.5 s (`background.js:46-47`), but popup Add, "Save this page" and tick only reload the popup (`popup.js:29,39,70-79`) and never ask the background to sync. Failure shows only "!" (`background.js:49`), a 401 keeps the token (`api.js:27`), offline captures are dropped (no queue in `background.js`), `more` is never read (`background.js:65-73`). |
| 42 | Sign-in link signs in on a plain GET | fixed | `routes/sign_in.rs:228-239` fills the form instead of signing in. Fix commit fef91158. |
| 43 | Routine reminder notification ignores the run | changed / n.a. | Link is still `/routines/<id>/runs/new` (`routes/routines.rs:867`) and `notifications.tsx:15` opens the routine; owner answer Shell 3 makes "open without starting" intended. Reminders never fire anyway (#16). |
| 44 | Two page trees overwrite expanded state | still present | `page_tree.tsx:72,81-85`: each tree loads once and writes its whole map to one `OPEN_KEY`; both trees mount (`pages.tsx:63`, `shell.tsx:507`). |
| 45 | Pages cannot be ordered by hand | still present (deferred) | Title order; owner answer Notes 6 defers it. |
| 46 | Archived pages cannot be erased | still present | `pages.tsx:64-74` offers Restore only; no erase route (`grep -rn "forever\|purge" clients/app/src/screens` empty). |
| 47 | A refused create removes the typed text | still present | `store.ts:888-894` `revert` deletes a local record the server refused. |
| 48 | "Sync failed" stays after a refresh | not present (row unconfirmed) | `store.ts:532` `refresh` sets `error = null`; `git show ba925382:clients/app/src/store.ts` already has it at line 411. |
| 49 | Notification kinds never created | still present | `routes/notifications.rs:35-38` still accepts `task_due`, `daily_report`, `weekly_report`; no other `.rs` file names them. |
| 50 | Routine pace line counts optional steps | still present | Client sums every remaining step (`routines.tsx:322-323`); server leaves unstarted optional steps out (`routes/routines.rs:1315-1326`). |
| 51 | Archive dialogs close when the write fails | changed / n.a. | Archive is now an optimistic queued write (`store.ts:1620-1624,1674-1678`); a later refusal reverts the row with a toast. Project Archive still asks nothing (`projects.tsx:170-172`). |
| 52 | Template placeholders in any duplicate, two clocks | still present | Server duplicate renders `{{date}}`/`{{title}}` (`routes/pages.rs:1451`); client `renderTemplate` uses the device date (`store.ts:100,1453`). |
| 53 | Duplicate daily notes; folder lookup matches a note | still present | Client `store.ts:1497` accepts any non-section top-level page titled "Daily notes". Server `routes/pages.rs:1093-1111` finds then creates with no lock and also accepts `kind = 'page'` as the folder. |
| 54 | Import counts, skipped files, attachments | partly fixed | Non-UTF-8 and untitled files are now listed as rejected (`vault_import.ts:48-51`; `skipped` means "too large", `settings/import.tsx:14`), and the preview counts unchanged notes (`settings/import.tsx:28-37`). The server import still counts an unchanged note as updated (`routes/pages/vault.rs:606-611`). Attachments still ignored (deferred by Notes 8). |
| 55 | Custom domains CNAME; rows do not refresh | still present | `routes/publishing_domains.rs:118` always a CNAME; `settings/domains.tsx` has no polling (`grep -n "setInterval\|poll"` empty). |
| 56 | Reference labels stale after rename | changed / n.a. | Owner answer Notes 3: no rewrite, show the current name; `reference_picker.tsx:13-15` `label()` reads the current name. |
| 57 | Task reordering by drag has no UI | still present | `reorderTarget` (`tasks.tsx:17`) has no caller (`grep -rn "reorderTarget(" clients/app/src` finds only its definition and the separate one in `projects.tsx:50`). |
| 58 | Browser-drag bridge may not clear | not present (row unconfirmed) | `dnd.ts:195` ends a bridged task drag on `dragend`; added in fcb28628 (2026-11-03), an ancestor of ba92538. |
| 59 | Sidebar has no Inbox drop | not present (row unconfirmed) | `task_drop.ts:15` accepts `inbox`; `sidebar.tsx:119-131`. The line dates from d5640592 (2026-11-05), an ancestor of ba92538. The Inbox item is optional and hidden by default (`shell.tsx:380`), so the drop target is off until shown. |
| 60 | Capture drops a heading; offline multi-line shows as one task | still present | `routes/captures.rs:407-415` keeps only bulleted lines when any exist; `store.ts:1196-1199` shows the whole text as one task. |
| 61 | Reopen keeps new occurrence; reopened task flashes as inbox | still present | `routes/tasks.rs:727-742` does not remove the spawned occurrence; `store.ts:1227` sets `inbox` locally. |
| 62 | Monthly recurrence drifts to the 28th | still present | `routes/tasks.rs:800` adds one month to the previous due date; test `tasks.rs:1713-1716` pins Jan 31 → Feb 28. |
| 63 | Day word read inside a longer word | still present | `routes/captures.rs:109` `\b(today|tomorrow|tmr|tmrw)\b` matches "tomorrow's" (apostrophe is a word boundary). |
| 64 | Refused subtask stays listed; subtasks not carried over | still present | `task_editor.tsx:217-220` adds the local subtask to the list; `spawn_next_occurrence` (`routes/tasks.rs:745-787`) copies no subtasks. |
| 65 | Autoplan double press, partial failure | fixed | Rewritten as a preview with a disabled button (`autoplan.tsx:94,129`); the server writes in one transaction (`routes/tasks.rs:1250-1266`). |
| 66 | Task editor: no dismiss warning; Scheduled in device zone | partly fixed | Dismiss now asks (`task_editor.tsx:47`, `confirm.tsx:25-38`, commit a9f27592). Scheduled still uses the device zone (`task_editor.tsx:150,489-494`). |
| 67 | Stream hides undated tasks; Kanban Done empty | partly fixed | Kanban and Stream now add recent done tasks under the Open filter (`screens/views.tsx:101-105`). Stream still drops undated open tasks (`views/task_views.tsx:186-188`). |
| 68 | Filter change lost on leave; project row resets status | still present | `screens/views.tsx:53-61` clears the pending save on cleanup; `projects.tsx:35` `pick` forces `status: "open"`. |
| 69 | Project keywords not unique | still present | `routes/projects.rs:146-147` stores the keyword with no uniqueness check; no unique index in the baseline migration. |
| 70 | Code field shows numeric keyboard | still present | `gate.tsx:304` `inputMode="numeric"`. |
| 71 | Server address accepts http | partly fixed | `api.ts:12-19` allows http only for localhost, 127.0.0.1 and ::1; owner answer also wanted private networks. Message at `gate.tsx:44` still says https only. |
| 72 | Onboarding sends `accent` | still present (harmless) | `onboarding.rs:212-221` writes only theme, font, theme_style, theme_tokens; `theme.ts:280` sends `accent` as the default, so the dropped value is the default anyway. |
| 73 | Windows trailing backslash | still present | `onboarding.tsx:42` strips only `/`; `vault.ts:210-211` likewise. |
| 74 | No length limit on profile and workspace names | still present | `gate.tsx:334` and `:377` have no `maxlength`. |
| 75 | No sign-out or Back on onboarding step 1 | fixed | `onboarding.tsx:226-233` puts Sign out on every step; Back where there is a previous step. |
| 76 | Member sees "Delete workspace" | still present | `settings.tsx:205-209` shows the button to every member; only the hint says owner-only. |
| 77 | Smaller settings defects | partly fixed | Fixed: Ask key Remove confirms (`settings/ask_key.tsx:31`), duplicate invitations reuse the pending one (`members.rs:238-260`), accent has a control (`preference_fields.js:23`). Still: tag rename field keeps refused text (`settings/tags.tsx:22-30`), passkey names 60 vs 80 (`passkeys.tsx:38`, `settings_passkeys.rs:46`), extension sessions not listed (`devices.tsx:42-43` vs `settings_devices.rs:186`), Connections listens for focus once (`connections.tsx:69`), webhook last status not shown (`grep -n "last_status\|delivered_at" settings/webhooks.tsx` empty). |
| 78 | Onboarding stuck on "Loading" | fixed | `onboarding.tsx:262-266` shows the error with Try again. Fix commit 78b70484. |
| 79 | Workspace deleted elsewhere leaves "Sync failed" | still present | `store.ts:677-686` `fail` handles only unreachable and 401; `store.ts:919-925` treats 404 as a deleted record. |
| 80 | Enter during server check starts a second check | still present | `gate.tsx:30` `onEnter` and `gate.tsx:41-56` `save` have no busy guard; only the button is disabled (`gate.tsx:67`). |
| 81 | No sign-in method shows a dead email step | still present | `gate.tsx:112-116` falls to the email step when GitHub is off, without checking `emailSignIn`. |
| 82 | Wrong code reported as expired | fixed | `routes/sessions.rs:258-282` `Redeemed::Wrong` answers "That code is not right". Fix commit ff23b039. |
| 83 | Folder ownership check compares paths only | still present | `vault.ts:209-212` compares stored paths on this device; the index check (`vault.ts:314-323`) only adopts notes as new. |
| 84 | macOS palette chord blocked in editor | still present | Mac chord is Cmd+K (`palette.tsx:41-45,54`); editor binds `Mod-k` (`editor/source.ts:103`); shell returns on `defaultPrevented` (`shell.tsx:244`). Cmd+P and Cmd+Shift+F still work (`shell.tsx:268-272`). |

Totals: fixed 19, partly fixed 9, still present 48 (including #45, deferred by the owner, and #72, harmless), changed / n.a. 4, not present 4 (#37, #48, #58, #59), can't tell 0.

### solid-port.md ticks checked

All 23 items are ticked. Verified in code: load every note, conflict copies, unchanged-title parse, changed fields only, folder renames and deletes, web sign-out, emptied number, link rewrite on rename, import preview (`settings/import.tsx:55`), conflict-copy notice (`pages.tsx:462-469`), IME, onboarding Retry/Back/Sign out, tag rename/delete (record only, see #18), Calendars dialog (`calendar.tsx:426,434`), routine widget minutes (`widgets.tsx:492`). Not checked: outbox encryption, keychain, on-device export, OAuth return toasts, capture parse preview. Overstated: "Warn with the count of unsent writes" (see #1). Shipped then removed: the Inbox screen and the Projects screen were merged into the Lists chip bar by 05badb44 (2026-11-27); there is no `inbox` or `projects` route in `screens/routes.ts:12-15` and no "Done today" section (`grep -rn "Done today" clients/app/src` empty).

## 2. STATUS.md open items

| Item | Status | Evidence |
|---|---|---|
| Planned: Collections (saved filter) in sidebar | still open | `grep -rni "collection\|saved_view\|savedView" clients/app/src/screens/sidebar.tsx clients/app/src/screens/shell.tsx clients/app/src/preference_fields.js` empty. |
| Planned: templates for tasks, routines, collections | still open | `grep -rni template clients/app/src/screens/routines.tsx clients/app/src/screens/task_editor.tsx clients/app/src/screens/tasks.tsx` and `grep -rlni "task template\|routine template\|taskTemplate\|routineTemplate\|template gallery" clients/app/src` are empty. |
| Planned: wikilink autocomplete | still open | Typing `[[` opens nothing: the reference picker serves extension claims only (`reference_picker.tsx:10-15,44`, `references.ts:42-51`); `grep -rni "autocomplet\|completion" clients/app/src` finds only HTML `autocomplete` attributes. Note suggestions can propose wikilinks after the fact (`page_editors.tsx:62-66`). |
| Planned: live preview beside editor | changed | The block editor ("edit" mode) renders in place (`pages.tsx:450-453`); no side-by-side preview. |
| Planned: weekly notes | still open | `grep -rnil weekly clients/app/src` finds only `preference_fields.js` (report email) and `task_editor.tsx` (recurrence). |
| Planned: daily-note marks on calendar | still open | `grep -rni daily clients/app/src/screens/calendar.tsx clients/app/src/calendar.ts` empty. |
| Planned: Dysperse look (31 accents, Jost) | still open | 7 accents (`preference_fields.js:10-13`); `grep -rln Jost clients/app/src clients/app/index.html` empty. |
| Not done: desktop not launched; extensions under Tauri CSP untested | can't tell | Static read only. |
| Not done: cutover steps need the owner's OK, including removing Rails files | partly stale | `git ls-files app config db Gemfile` is empty, so the Rails files are gone from the repo. `docs/rewrite/cutover.md:269-279` still lists "Remove Rails", "Remove Tauri (`clients/app`)" and "Merge to main from `feat/rust-slint`", which no longer fit: `clients/app` is the only client and deploys go from main. Whether `solid_queue_*` tables were dropped in production is unknown. |
| Not done: solid-port.md unticked items still open | stale | Nothing in solid-port.md is unticked. |
| AI residual: replies not streamed | partly done | Server streams provider answers and stores the text so far (`routes/ai/agent.rs:466-503`, `routes/ai/stream.rs:1-3`); the client polls every 300 ms (`ai_session.ts:47,180-183`), so the reply grows while the run goes. |
| AI residual: proposed create has no id | can't tell | Not read in `executor.rs`. |
| AI residual: an allowed remote tool runs without asking | still open | `routes/ai/servers.rs:98-104` `allowed_tool`. |
| AI residual: local models need the server to reach them | still open | `outbound.rs:13-18` `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS`. |
| Android not covered | still open | `clients/app/src-tauri/gen` holds only `schemas`. |
| Live provider round trips | can't tell | Needs credentials. |
| Review residual: Scheduled uses device clock | still open | `task_editor.tsx:150,489-494`. |
| Review residual: parsed fields stay when the fragment is deleted | still open | `task_editor.tsx:119-136`: `onTitle` clears `parsed` but not the fields `applyParsed` set. |
| Review residual: date-range filter hidden in panes | still open | `styles/app.css:261` `.compact-views .vfilter input[type="date"] { display: none; }`. |
| Review residual: unlabeled date-range inputs | done | `views/task_filters.tsx:91-92` `aria-label="From"`/`"To"`. |
| Review residual: narrow boards scroll; Counts widget; small targets | can't tell | Needs rendering. |
| "Browser extension … captures a task that the server parses" (not rechecked since 2026-11-07) | partly true | The popup's Add uses the parsing capture endpoint (`popup.js:24`), but the context menu and the Alt+Shift+A shortcut send `createTask` with the raw title (`background.js:44`), which is not parsed. The extension changed since 11-07 (6ad5d668, 574322aa on 2026-11-26). |
| "Feature inventory (2026-11-03, not rechecked since)" | partly stale | "Tasks drag onto the Inbox or a project chip on the Tasks bar" still holds (`projects.tsx:97`, `task_drop.ts:15`); the inventory does not mention the Lists rename or the chip-bar merge. |

## 3. "Done and verified" spot checks

| Claim | Finding |
|---|---|
| 127 tests in the server crate | 131: `grep -rn "#\[test\]" crates/aquamarine-server \| wc -l` = 131; `#[tokio::test]` = 0. |
| 29 in core | 29, matches. |
| none in the contract crate | 2 (`crates/aquamarine-contract/src/shape.rs:113,151`). |
| 156 total | 162. |
| 246 contract cases | 247 (`grep -rhoE '[A-Za-z_]*case\("' crates/aquamarine-contract/tests/cases \| sort \| uniq -c` gives 247 `case("` and 1 `eq_ignore_ascii_case("`). |
| about 510 client calls in 57 files | 512 in 58 files (64 files in `clients/app/test`). Close enough. |
| nine task views | 9, matches (`views/task_views.tsx:15-19`). |
| ten scope families: notes, tasks, routines, tags, projects, workspace, events, focus, search, settings | Wrong: eleven families in `auth.rs:29-41`: notes, tasks, projects, routines, tags, **calendar**, focus, **notifications**, workspace, settings, **extensions**, plus `publish:notes` (`auth.rs:67`). No `events` or `search` family (`grep -rn "read:search\|read:events" crates/aquamarine-server/src` empty). |
| Sidebar order Today, Calendar, Lists, Notes | Matches (`shell.tsx:83-88`). |
| Inbox, Focus and Search optional | Routines is also optional and hidden by default (`shell.tsx:380`). |
| Command palette (Ctrl+K) | Default chord is Alt+K, Cmd+K on macOS (`palette.tsx:38-54`); Ctrl+K, Ctrl+P and Ctrl+Shift+F are kept as "earlier shortcuts" (`shell.tsx:268-272`). |
| Settings writes need a manager | Only partly: `PATCH /me` gates custom CSS only (`routes.rs:114-119`); device tokens have no check (#13). |

## 4. Owner questions

Answered in code (the owner's answer is implemented):
- Sync 1, warn with count: `confirm.tsx:14-20` (gaps in #1).
- Sync 2, conflict copy notice: `pages.tsx:462-469`.
- Notes 1, rewrite links on rename: `page_tree.tsx:25-45`.
- Notes 2, folder rename renames and delete archives: `vault.ts:576-610`.
- Notes 3, references show the current name: `reference_picker.tsx:13-15`.
- Notes 8, import preview: `settings/import.tsx:55`.
- AI 2, AI models follow the user: `ai_providers.user_id` and `remote_mcp_servers.user_id` with one user per identity (`baseline.sql:66,531,717`).
- Shell 1: unchanged by design.
- Shell 3, only Start starts a run: `routines.tsx:275-289`.
- Start 1, email offered alongside GitHub: `gate.tsx:112-116,239-242`.
- Start 2, existing profile is told: invitation mail and a Join row in the switcher (`members.rs:262-267`, `shell.tsx:576`).
- Tasks 3, partly: events drag to move (`calendar.tsx:342`); no resize (`grep -n resiz screens/calendar.tsx` empty).

Still open (answer not implemented):
- Sync 3, extension offline queue (#41).
- Notes 4, Delete forever and Archived search (`pages.tsx:64-74`).
- Notes 5, favorites list in the sidebar (`grep -rn favorite clients/app/src/screens/sidebar.tsx clients/app/src/screens/shell.tsx` empty).
- Notes 7, daily note opens in edit mode: can't tell (`shell.tsx:170` opens the page with no mode).
- Notes 9, MCP can archive notes: not done. `notes_archive` is in `AI_TOOLS` (`routes/ai/workspace.rs:63`) and `endpoint.rs:730` filters `AI_TOOLS` out of the MCP tool list.
- Settings 1 per-member preferences (#14); Settings 2 admin role (#13); Settings 3 passkey in client (#12); Settings 4 tag rewrite (#18); Settings 5 remove four settings (#15); Settings 6 remove reminder setting and job (#16); Settings 7 daily label (#28); Settings 8 report opt-out (`reports.rs:334,366`); Settings 9 scope picker (partly, #40); Settings 10 remove notification kinds (#49).
- Tasks 1 autoplan (#23); Tasks 2 repeat from completion (#21); Tasks 4 reorder by drag (#57); Tasks 5 clear field on fragment delete (`task_editor.tsx:119-136`); Tasks 6 subtask count and copy (`grep -rn "subtasks_count\|subtask_count\|subtasks_done\|subtaskCount\|children_count" clients/app/src crates/aquamarine-server/src` empty, #64); Tasks 7 event Delete offers Undo: it asks instead (`calendar.tsx:741-744`); Tasks 8 Stream shows undated tasks (#67), and Kanban Done shows recent done tasks instead of starting collapsed (`screens/views.tsx:101-105`).
- Shell 2 remove earlier chords: kept (`shell.tsx:268-272`).
- Shell 4 sidebar order syncs: kept on the device (`sidebar.tsx:51-52`, `readList` uses `store.read`).
- Start 3 http for private networks: localhost only (`api.ts:15`).
- Focus 1 auto-extend while closed (#31).
- AI 1 undo from history (#38); AI 3 Ask says nothing matched (#39).
- Extensions 1 Undo restores the same id: restores with a new id (`extensions/ui.js:711-716`, `records.create`).
- Extensions 2 recovery code regenerable: no such action (`settings/account_key.tsx:122-140`; `grep -rn regenerat clients/app/src/screens/settings/account_key.tsx clients/app/src/recovery.ts` empty).
- Extensions 3 enabled extensions sync: stored per device (`extensions/host.ts:203,323` via `store.read`/`store.write`).

## 5. feat/personal-extension

`git cherry main feat/personal-extension` marks all five commits `+` (not on main). Merge base 5c8cfa15 (2026-11-22); main is 324 commits ahead, and 9 commits on main since then touch `sidebar.tsx`, `extensions/host.ts` or `ai_session.ts` (`git log --oneline 5c8cfa15..main -- <files>`), so a merge may conflict. `git cat-file -e main:<path>` confirms main lacks every new file below.

What it adds:
- `community/personal/` (main.js, manifest.json) and an index entry: a Personal extension with pages, relationships and a briefing (1a6c287c).
- `POST /ai/personal_summary` (`routes/ai/personal_summary.rs`, 760 lines), a daily summary the extension asks for from notes decrypted on the device (e8fc0559, 3335f549).
- Sealing of assistant-proposed creates in end-to-end encrypted extension collections: the toolbox keeps an extension's create tools for a request with no key ring, and the app seals the record on accept (`extension_tools.rs` `sealed_create`/`create_sealed`, `host.ts` `sealProposedRecord`) (2dfcfacf).
- Sidebar groups extension tabs under an "Extensions" heading (`extensions/sections.ts`) (bfa073ea).
- Doc edits to `docs/privacy-model.md`, `docs/server-routes.md`, `docs/extensions/guide.md` and two behaviour docs, only on the branch.

Mentioned on main: no. `git grep -n "personal_summary\|personal-extension\|Personal extension\|community/personal" main -- STATUS.md docs` is empty, and so is the same grep on HEAD.

## Findings

### STATUS.md scope family list is wrong
- axis: status-claim
- kind: stale-doc
- severity: medium
- doc: STATUS.md § Done and verified (Scoped API tokens)
- code: crates/aquamarine-server/src/auth.rs:29-41, crates/aquamarine-server/src/auth.rs:67
- bug-triage: none
- confidence: high
- detail: STATUS lists ten families including `events` and `search`. The server has eleven: notes, tasks, projects, routines, tags, calendar, focus, notifications, workspace, settings, extensions, plus `publish:notes`. Neither `events` nor `search` exists, so a reader building a token from STATUS would ask for scopes the server does not know (not checked whether it refuses or ignores them).

### STATUS.md test counts are out of date
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: STATUS.md § Done and verified (Tests)
- code: crates/aquamarine-contract/src/shape.rs:113, crates/aquamarine-contract/src/shape.rs:151
- bug-triage: none
- confidence: high
- detail: STATUS says 156 tests (127 server, 29 core, none in contract) and 246 contract cases. Grep finds 162 (131 server, 29 core, 2 contract) and 247 cases. Client: 512 calls in 58 files against "about 510 in 57".

### STATUS.md says the palette is Ctrl+K; the owner asked for old chords to go
- axis: status-claim
- kind: differs
- severity: low
- doc: STATUS.md § Done and verified (Shell); docs/behaviour/owner-questions.md § Shell 2
- code: clients/app/src/screens/palette.tsx:38-54, clients/app/src/screens/shell.tsx:268-272
- bug-triage: #84
- confidence: high
- detail: The palette's own chord is Alt+K (Cmd+K on macOS). Ctrl+K, Ctrl+P and Ctrl+Shift+F are kept as "earlier shortcuts", against the owner's answer to remove them. On macOS, Cmd+K in the editor still inserts a link (#84).

### "Settings writes need a manager" is only partly true
- axis: status-claim
- kind: partial
- severity: medium
- doc: STATUS.md § Done and verified (Scoped API tokens); owner-questions.md § Settings 2
- code: crates/aquamarine-server/src/routes.rs:114-119, crates/aquamarine-server/src/routes/settings_devices.rs:162
- bug-triage: #13
- confidence: high
- detail: Webhooks, connections, the Ask key, extensions and members check for a manager. `PATCH /me` checks only custom CSS, so any member still changes every other workspace preference, and device tokens have no role check. No route gives the admin role.

### STATUS.md cutover and solid-port lines are stale
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: STATUS.md § Not done; docs/rewrite/cutover.md § 6. After
- code: none (`git ls-files app config db Gemfile` is empty)
- bug-triage: none
- confidence: high
- detail: The Rails files STATUS says await removal are already gone from the repo. cutover.md § 6 still says to remove `clients/app` and to merge from `feat/rust-slint`, which contradicts the current setup. STATUS also says solid-port.md has open unticked items, but every item is ticked.

### solid-port.md ticks the Inbox and Projects screens, which were merged away
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: docs/rewrite/solid-port.md § Features
- code: clients/app/src/screens/routes.ts:12-15, clients/app/src/screens/shell.tsx:424
- bug-triage: none
- confidence: high
- detail: The ticks for "Inbox screen … Done today with reopen" and "Projects screen with progress cards, project page" describe screens that 05badb44 merged into the Lists chip bar on 2026-11-27. No inbox or projects route exists, and `grep -rn "Done today" clients/app/src` is empty.

### solid-port.md tick for the unsent-writes warning overstates it
- axis: status-claim
- kind: partial
- severity: medium
- doc: docs/rewrite/solid-port.md § Correctness and privacy; owner-questions.md § Sync 1
- code: clients/app/src/screens/gate.tsx:338, clients/app/src/screens/gate.tsx:358, clients/app/src/screens/settings.tsx:97-115
- bug-triage: #1
- confidence: medium
- detail: Switching and most sign-outs warn with the count. The profile and workspace gates' Sign out buttons still skip the warning, and Delete workspace does not mention waiting writes. At those gates the outbox is usually empty, so the practical risk is small.

### Locked-note rename still fails, and the editor comment says it works
- axis: status-claim
- kind: bug
- severity: medium
- doc: docs/behaviour/bug-triage.md § 2
- code: clients/app/src/screens/page_tree.tsx:228, clients/app/src/api.ts:262, clients/app/src/sealing.ts:173, clients/app/src/screens/pages.tsx:207
- bug-triage: #2
- confidence: high
- detail: The tree still offers Rename on a note this device cannot decrypt. The write needs the body, which is null without the key, so the server refuses it and the title reverts. The comment at pages.tsx:207 claims the opposite.

### Editor save can still undo a tree rename
- axis: status-claim
- kind: bug
- severity: medium
- doc: docs/behaviour/bug-triage.md § 3
- code: clients/app/src/screens/pages.tsx:180-183, clients/app/src/screens/pages.tsx:195
- bug-triage: #3
- confidence: high
- detail: While the note shows "Editing" or is saving, a tree rename is not taken in, and the next save sends the editor's old title.

### Passkeys still cannot be added
- axis: status-claim
- kind: bug
- severity: medium
- doc: docs/behaviour/bug-triage.md § 12; owner-questions.md § Settings 3
- code: clients/app/src/screens/settings/passkeys.tsx:46, clients/app/src/api.ts:396
- bug-triage: #12
- confidence: high
- detail: "Open in browser" opens a route the server does not serve, and the client's registration call has no caller. The owner chose in-client registration.

### Owner decisions from 2026-11-11 mostly not built
- axis: status-claim
- kind: missing
- severity: medium
- doc: docs/behaviour/owner-questions.md (Sync 3; Notes 4, 5, 9; Settings 1-10; Tasks 1, 2, 4-8; Shell 2, 4; Start 3; Focus 1; AI 1, 3; Extensions 1-3)
- code: see § 4 above
- bug-triage: #14, #15, #16, #18, #21, #23, #28, #31, #38, #39, #46, #49, #57, #64, #67
- confidence: high
- detail: Of the 44 answered questions, 11 are built, 5 are partly built (Tasks 3, Tasks 8, Settings 2, Settings 9, Start 3), 26 have no matching code, Notes 6 is deferred and Notes 7 can't be told statically. STATUS.md does not list the missing ones as planned or not done.
- searched: see the commands cited per question in § 4.

### MCP cannot archive notes, against the owner's answer
- axis: status-claim
- kind: missing
- severity: low
- doc: docs/behaviour/owner-questions.md § Notes 9
- code: crates/aquamarine-server/src/routes/ai/workspace.rs:63, crates/aquamarine-server/src/routes/ai/endpoint.rs:730
- bug-triage: none
- confidence: high
- detail: `notes_archive` is in `AI_TOOLS`, which the MCP endpoint filters out of its tool list, so only the in-app AI can archive.
- searched: `grep -rn "notes_archive" crates/aquamarine-server/src/routes`

### Extension Undo restores a record with a new id
- axis: status-claim
- kind: bug
- severity: low
- doc: docs/behaviour/owner-questions.md § Extensions and encryption 1
- code: clients/app/src/extensions/ui.js:711-716
- bug-triage: none
- confidence: high
- detail: The owner called this a bug to fix. The restore path still calls `records.create` with the saved data, so references to the old id break.

### Members invite hint says people with a profile join at once
- axis: status-claim
- kind: differs
- severity: low
- doc: none
- code: clients/app/src/screens/settings/members.tsx:58-59, crates/aquamarine-server/src/routes/members.rs:197-200
- bug-triage: none
- confidence: high
- detail: The hint reads "Someone with a profile joins at once". Since 9729f7ea every address gets a pending invitation that must be accepted in the app.

### STATUS AI residual "not streamed" is out of date
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: STATUS.md § Not done (AI residuals)
- code: crates/aquamarine-server/src/routes/ai/agent.rs:466-515, clients/app/src/ai_session.ts:180-187
- bug-triage: none
- confidence: medium
- detail: STATUS says the bar polls until the run ends. The server now streams the provider's reply and writes the text so far to the run (`write_partial`), and each 300 ms poll puts the run into the thread (`ai_session.ts:185-186`), so the reply grows while the run goes. It is still polling, not a push stream; whether the bar renders a running run's partial reply was not read.

### Date-range filter still hidden in panes
- axis: status-claim
- kind: partial
- severity: low
- doc: STATUS.md § Not done (Review residuals)
- code: clients/app/src/styles/app.css:261
- bug-triage: none
- confidence: high
- detail: `.compact-views .vfilter input[type="date"] { display: none; }` still hides it. The "unlabeled date-range inputs" part is fixed (`views/task_filters.tsx:91-92`).

### Extension captures from the menu and shortcut are not parsed
- axis: status-claim
- kind: partial
- severity: low
- doc: STATUS.md § Done and verified (Browser extension); owner-questions.md § Sync 3
- code: clients/extension/background.js:41-51, clients/extension/popup.js:24
- bug-triage: #34, #41
- confidence: high
- detail: STATUS says the extension "captures a task that the server parses". Only the popup's Add uses the capture endpoint; the context menu and Alt+Shift+A send `createTask` with the raw title. #34 (dead "Open Aquamarine" link) and #41 (no offline queue against owner answer Sync 3, 401 keeps the token) are still present.

### feat/personal-extension is unmerged and undocumented on main
- axis: status-claim
- kind: undocumented
- severity: low
- doc: STATUS.md (none)
- code: feat/personal-extension: crates/aquamarine-server/src/routes/ai/personal_summary.rs, community/personal/manifest.json
- bug-triage: none
- confidence: high
- detail: Five commits from 2026-11-22 add the Personal extension, `POST /ai/personal_summary`, sealing of assistant-proposed records in encrypted collections and an Extensions sidebar heading. Main lacks all of it, and nothing on main mentions the branch. It is 324 commits behind main and touches files main has since changed.
- searched: `grep -rn "personal_summary\|personal-extension\|Personal extension\|community/personal" STATUS.md docs`; `git cat-file -e main:<path>` for each new file.

## Coverage

Read fully: docs/behaviour/bug-triage.md, STATUS.md, docs/behaviour/owner-questions.md, docs/rewrite/solid-port.md, docs/rewrite/cutover.md § 5-6, clients/extension/background.js.

Read in part (the sections each triage row cites): clients/app/src/store.ts, api.ts, sealing.ts, vault.ts, vault_import.ts, task_drop.ts, preference_fields.js, theme.ts, ai_session.ts; screens/pages.tsx, page_tree.tsx, task_editor.tsx, settings.tsx, confirm.tsx, gate.tsx, onboarding.tsx, shell.tsx, sidebar.tsx, palette.tsx, focus.tsx, routines.tsx, projects.tsx, views.tsx, tag.tsx, calendar.tsx, autoplan.tsx, notifications.tsx, widgets.tsx, reference_picker.tsx, preference_control.tsx; settings/members.tsx, passkeys.tsx, tags.tsx, devices.tsx, account_key.tsx, ai_history.tsx, theme.tsx; views/task_views.tsx, task_filters.tsx; extensions/ui.js, host.ts; editor/source.ts. Server: routes.rs, auth.rs, reports.rs, outbound.rs, webhooks.rs, routes/tasks.rs (complete, reopen, recurrence, autoplan), captures.rs, members.rs, settings_tags.rs, sign_in.rs, sessions.rs, onboarding.rs, publishing_domains.rs, routines.rs, pages.rs, pages/vault.rs, notifications.rs, ai/ask.rs, ai/agent.rs, ai/workspace.rs, ai/endpoint.rs, the baseline migration.

Skimmed or grep only: bug rows #36, #47, #51, #58, #64; solid-port items on outbox encryption, keychain, on-device export and OAuth toasts; AI residual on proposed-create ids (not read). feat/personal-extension read through `git diff --stat`, the privacy-model diff and part of the extension_tools.rs diff.
