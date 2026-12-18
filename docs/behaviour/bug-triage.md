# Bug triage

Every suspected defect found while drafting or verifying, merged by root cause. Severity: **high** loses work, traps the user, or affects every feature; **medium** is wrong but recoverable; **low** is cosmetic. Decision: `fix` or `product call`. The narrative of each row, including its "Cause" line, is as drafted against the Rails-era commit ba92538, so paths such as `app/models/...` name code that no longer exists. **Drafting status** says whether the cause was read in the code at that time ("cause read in code") or only reported by a drafting agent ("not confirmed"). Nothing here has been confirmed against the running product.

Each row also has a **Status** against main at commit 0bae97d3, checked by reading the code on main; nothing was run. The 2026-12-05 bug sweep (branches `fix/triage-tasks-2`, `fix/triage-notes-2`, `fix/triage-shell-2`) updated the Summary table only; each fix's commit names its row, and the behaviour doc the row points to describes the new behaviour. Values: **fixed**, **partly fixed**, **not a bug** (the code was already correct when the row was written), **changed** (the code was rewritten, or an owner decision made the old behaviour intended) and **still present**. A fixed, partly fixed or changed row names the commit and the code that now behaves correctly. A still present row names the code that still shows it. Where reading did not settle a point, the line says "not confirmed".

## Summary

| # | Title | Severity | Decision | Status |
|---|---|---|---|---|
| 1 | Switching workspace discards queued writes | high | fix | fixed |
| 2 | Renaming a locked note is refused | medium | fix | fixed |
| 3 | Editor save undoes a rename made in the tree | medium | fix | fixed |
| 4 | Rename field has no length limit | low | fix | fixed |
| 5 | Escape in a rename field may commit on desktop engines | medium | fix if confirmed | fixed |
| 6 | Renaming does not update links to the old title | medium | product call | fixed |
| 7 | The app loads at most 200 notes | high | fix | fixed |
| 8 | A change from another device is overwritten with no conflict copy | high | fix | fixed |
| 9 | A conflict copy is made when only metadata changed elsewhere | medium | fix | fixed |
| 10 | A second conflict copy after a failed send | medium | fix | fixed |
| 11 | Web app sign-out leaves the browser signed in | medium | fix | fixed |
| 12 | A passkey cannot be added | medium | fix | fixed |
| 13 | No role checks on workspace settings; the admin role cannot be given | medium | product call | fixed |
| 14 | Preferences are shared by every member | medium | product call | fixed |
| 15 | Settings that do nothing | medium | product call | fixed |
| 16 | Routine reminders never fire | medium | product call | fixed |
| 17 | The "Focus length" preference is ignored | medium | fix | fixed |
| 18 | Tag rename and delete leave the old tag in text | medium | product call | fixed |
| 19 | Six or more plain lines in a capture create nothing | medium | fix | fixed |
| 20 | Saving an existing task parses its title again | medium | fix | fixed |
| 21 | A late completion makes an already overdue occurrence | medium | product call | decided |
| 22 | Completing a done repeating task makes another occurrence | medium | fix | fixed |
| 23 | Autoplan ignores work days, the filter and due dates | medium | product call | fixed |
| 24 | Deleting the selected project empties the views | medium | fix | fixed |
| 25 | Workspace folder deletes, renames and new directories are not carried into the app | medium | fix | fixed |
| 26 | Weekly email for a Sunday-start week is nearly empty | medium | fix if confirmed | fixed |
| 27 | Task editor save overwrites fields changed on another device | medium | product call | fixed |
| 28 | Daily report email: label, hour and recipients | low | fix | fixed |
| 29 | A refused key drops a whole folded preference write; an emptied number sends 0 | low | fix | fixed |
| 30 | Applying or importing a theme overwrites custom CSS | low | fix | fixed |
| 31 | Auto-extend runs only while the Focus screen is open | low | fix | fixed |
| 32 | Capture submits on Enter during IME composition | low | fix | fixed |
| 33 | Encryption settings copy says titles stay readable | low | fix | fixed |
| 34 | Browser extension "Open Aquamarine" link has no route | low | fix | fixed |
| 35 | Webhook addresses are not checked for private networks | low | fix | fixed |
| 36 | Encrypting an extension collection does not send the outbox first | low | fix | changed |
| 37 | Search may match a locked note by its empty title | low | fix if confirmed | not a bug |
| 38 | Applied AI actions cannot be undone from AI history | low | product call | fixed |
| 39 | Ask answers from unrelated pages when nothing matches | low | product call | fixed |
| 40 | Devices creates only full-access tokens | low | product call | partly fixed |
| 41 | Browser extension: stale badge, silent failures, 401 handling, partial sync | low | fix | partly fixed |
| 42 | The sign-in link signs in on a plain GET | low | fix if confirmed | fixed |
| 43 | Routine reminder notification ignores the run | low | fix if confirmed | changed |
| 44 | The two page trees overwrite each other's expanded state | low | fix | fixed |
| 45 | Pages cannot be ordered by hand | low | product call | still present |
| 46 | Archived pages cannot be erased | low | product call | fixed |
| 47 | A refused create removes the typed text | low | fix | fixed |
| 48 | "Sync failed" stays after a successful refresh | low | fix | not a bug |
| 49 | Notification kinds that are never created | low | fix | fixed |
| 50 | Routine pace line counts optional steps | low | fix | fixed |
| 51 | Archive dialogs close when the write fails | low | fix | changed |
| 52 | Template placeholders: replaced in any duplicate, two clocks | low | fix | fixed |
| 53 | Duplicate daily notes; the folder lookup matches a note | low | fix | fixed |
| 54 | Import counts, skipped files, partial encrypted import, lost attachments | low | fix | partly fixed |
| 55 | Custom domains: CNAME for bare domains, rows do not refresh | low | fix | fixed |
| 56 | Reference labels go stale after a rename | low | product call | changed |
| 57 | Task reordering by drag has no UI | low | product call | fixed |
| 58 | The browser-drag bridge may not clear | low | fix if confirmed | not a bug |
| 59 | The sidebar has no Inbox drop, though the code comment says so | low | fix | not a bug |
| 60 | Capture drops a heading line; an offline multi-line capture shows as one task | low | fix | fixed |
| 61 | Reopening a repeating task keeps its new occurrence; a reopened task shows as inbox briefly | low | fix | fixed |
| 62 | Monthly recurrence drifts to the 28th | low | fix | fixed |
| 63 | A day word is read inside a longer word | low | fix | fixed |
| 64 | Subtasks: a refused add stays listed; subtasks are not carried to the next occurrence | low | fix | fixed |
| 65 | Autoplan: double press, partial failure not shown | low | fix | fixed |
| 66 | Task editor: no warning on dismiss; Scheduled uses the device time zone | low | fix if confirmed | fixed |
| 67 | Stream hides undated open tasks; Kanban Done column empty by default | low | product call | fixed |
| 68 | Task filter: a change just before leaving is lost; the project row resets the status | low | fix | fixed |
| 69 | Project keywords are not unique | low | fix | fixed |
| 70 | Sign-in code field shows a numeric keyboard | low | fix | fixed |
| 71 | Server address accepts http while the message says https | low | product call | partly fixed |
| 72 | Onboarding sends `accent`, which the server does not permit | low | fix if confirmed | fixed |
| 73 | Windows trailing backslash when choosing a folder | low | fix if confirmed | fixed |
| 74 | No length limit on profile and workspace names | low | fix | fixed |
| 75 | No sign-out or Back on onboarding step 1 | low | fix | fixed |
| 76 | A member sees "Delete workspace" and is refused after confirming | low | fix | fixed |
| 77 | Smaller settings defects | low | fix | fixed |
| 78 | Onboarding stays on "Loading" when its state cannot be read | medium | fix | fixed |
| 79 | A workspace deleted elsewhere leaves the user on it with "Sync failed" | medium | fix | fixed |
| 80 | Enter during a server check starts a second check | low | fix | fixed |
| 81 | A server with no sign-in method shows an email step that cannot work | low | fix | fixed |
| 82 | A sign-in code that was never valid is reported as expired | low | fix | fixed |
| 83 | The "belongs to another workspace" folder check compares paths only | low | fix | fixed |
| 84 | On macOS the palette shortcut never opens the palette from the page editor | low | fix | fixed |
| 85 | The failed-token limit counts only `aqm_` tokens | low | product call | decided |
| 86 | The docs pages and the OAuth page name "Settings, Devices", which no longer exists | low | fix | fixed |
| 87 | "Tasks from the journal" on the Assistant tab is editable by a member, whose save is refused | low | fix | fixed |
| 88 | Edit mode accepts only letters in a callout type and shows footnotes as text | low | fix | fixed |
| 89 | The drawn graph has no screen-reader text list | low | fix | fixed |
| 90 | Auto-extend can add 15 minutes twice from two devices | low | fix | fixed |

## 1. Switching workspace discards queued writes

- **Status:** fixed on main 0bae97d3. ed60b93b and 4b11e578 keep unsent writes on the device in IndexedDB (`clients/app/src/outbox_db.ts`). `store/session.ts` `switchWorkspace` saves the outbox with `keepWrites` before `chooseWorkspace`, `signOut` and a 401 call `holdWrites`, and `dropSession` leaves the outbox in place. The writes are sent when the same person opens the same workspace again, not at once. Deleting a workspace still drops its waiting writes (`store/session.ts` `deleteWorkspace` clears the stored outbox), which is expected because the workspace is gone.
- **Where the user meets it:** they make changes offline (or while writes are waiting), then switch workspace from the sidebar switcher, Settings, or the palette. Deleting a workspace and signing out do the same; the sign-out confirmation does not mention waiting writes, and the "Sign out" buttons on the profile, workspace and workspace folder gates skip the confirmation altogether (`clients/app/src/screens/gate.tsx` Profile and Workspaces; `clients/app/src/screens/onboarding.tsx` WorkspaceFolder).
- **What happens:** every queued write for the old workspace is dropped. The changes are gone from this device and never reach the server. No warning.
- **Expected:** the old workspace's writes are kept and sent, or the user is warned with the number of waiting writes before switching or signing out.
- **Reproduction:** go offline; rename a page; switch workspace; switch back and go online. The rename is gone.
- **Cause:** `clients/app/src/store/saved.ts` `clearRecords()` empties `outbox`; it is called from `chooseWorkspace` (used by `switchWorkspace` and by `createWorkspace`, so making a new workspace from the shell drops the queue too), `deleteWorkspace` and `dropSession`.
- **Note:** discarding on a 401 is covered by a kept test ("a 401 on a write signs out and forgets the workspace data") and may be intended; switching is not.
- **Raised by:** [records and sync](foundations/records-and-sync.md#open-questions-and-verification), [rename a page](notes/rename-a-page.md#cancel-and-interrupt), [sign out](start/sign-out.md), [workspaces](start/workspaces.md), [profile and onboarding](start/profile-and-onboarding.md), [choose a workspace folder](start/choose-a-workspace-folder.md).

## 2. Renaming a locked note is refused

- **Status:** fixed on main 0bae97d3. 8b3d6c1f blocks the rename: `page_tree.tsx` `startRename` does nothing for a locked page, and the context menu's Rename item is disabled with the reason shown.
- **Where the user meets it:** in an encrypted workspace, on a device without the key, they rename a note from the tree or the editor title.
- **What happens:** the new title shows, then the server refuses the write; the title reverts and an error note shows.
- **Expected:** either rename works (the code comment in the editor says it does), or Rename is unavailable on locked notes.
- **Cause:** `clients/app/src/sealing.ts` seals title and body together; a title-only update needs the body, which this device cannot open. `clients/app/src/screens/pages.tsx` save comment "A note this device cannot decrypt can still be renamed."
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [locked records](encryption/locked-records.md), [page editor](notes/page-editor.md) (the editor still offers a title field on a locked note).

## 3. Editor save undoes a rename made in the tree

- **Status:** fixed on main 0bae97d3. f6b1d238: `pages.tsx` takes a title renamed elsewhere unless the title field has its own unsaved edit, and `save` sends `title` only when it differs from `savedTitle`.
- **Where the user meets it:** a note is open in the editor with unsaved typing ("Editing") or saving; the user renames it in the tree.
- **What happens:** the editor does not take the new title while editing, and its next save sends its own title, putting the old one back.
- **Expected:** the rename survives.
- **Cause:** `clients/app/src/screens/pages.tsx` applies outside title changes only when not "Editing" or saving, and its save sends `title` with the body.
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [page editor](notes/page-editor.md#open-questions-and-verification).

## 4. Rename field has no length limit

- **Status:** still present on main 0bae97d3. The rename `<input class="rename">` in `clients/app/src/screens/page_tree.tsx` `Title` has no `maxlength`, and `pages.tsx` has none on the title field either.
- **Where the user meets it:** renaming a page to more than 200 characters.
- **What happens:** the title shows, the server refuses it, the title reverts and the typed text is lost.
- **Expected:** the field stops at 200 characters, or says so before committing.
- **Cause:** `clients/app/src/screens/page_tree.tsx` rename input has no `maxlength`; `app/models/page.rb` validates 200.
- **Raised by:** [rename a page](notes/rename-a-page.md#edge-cases).

## 5. Escape in a rename field may commit on desktop engines

- **Status:** fixed on main 0bae97d3. 71534e7c: Escape sets `renaming` to null, and `page_tree.tsx` `rename` returns when `renaming() !== p.id`, so the blur that follows commits nothing. Not run on each desktop engine.
- **Where the user meets it:** pressing Escape in the tree's rename field after typing.
- **What happens:** expected to discard. If the engine reports focus leaving as the field is removed, the blur handler commits the text instead.
- **Cause:** `clients/app/src/screens/page_tree.tsx` Escape removes the field; `onBlur` commits.
- **Drafting status:** unconfirmed; P1 verification row on each desktop engine.
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [actions and input](foundations/actions-and-input.md#open-questions-and-verification).

## 6. Renaming does not update links to the old title

- **Status:** fixed on main 0bae97d3. The tree rename calls `renameNote` in `clients/app/src/note_rename.ts`, which rewrites `[[Old title]]` in the notes that link to it; 1bfd47f8 does the same for the editor title (`pages.tsx` uses `rewriteLinks`). Locked or unloadable notes are skipped and `skippedLinksNote` tells the user.
- **Where the user meets it:** renaming a note that other notes link to with `[[Old title]]`.
- **What happens:** those links point at a missing page; the renamed note loses them as backlinks.
- **Expected:** a product decision: rewrite links (as Obsidian offers), add the old title as an alias, or leave as is.
- **Raised by:** [rename a page](notes/rename-a-page.md#edge-cases).

## 7. The app loads at most 200 notes

- **Status:** fixed on main 0bae97d3. cab7a6cc: `clients/app/src/api.ts` asks for notes in pages from an `offset` until all are loaded (folders and sections come with the first page).
- **Where the user meets it:** a workspace with more than 200 notes, archived ones included.
- **What happens:** the page list returns every folder and section but only the 200 most recently edited notes. Older notes are missing from the tree, from link resolution (a link to one opens a new empty note) and from backlinks, until they are edited. Archived notes count against the 200.
- **Expected:** every note is reachable; the client pages through the list.
- **Cause:** `app/controllers/api/v1/pages_controller.rb:12-14` (`scope.notes.recent.limit(200)`); `clients/app/src/api.ts:202` asks once, with archived pages.
- **Drafting status:** cause read in code.
- **Raised by:** [page tree](notes/page-tree.md), [links and backlinks](notes/links-and-backlinks.md), [delete and restore a page](notes/delete-and-restore-a-page.md).

## 8. A change from another device is overwritten with no conflict copy

- **Status:** fixed on main 0bae97d3. 907a3819: `clients/app/src/store/outbox.ts` `settleConflict` compares the server's body with the edit's `base_body` and with the body being sent, and keeps a conflict copy when both differ.
- **Where the user meets it:** a note is open and dirty while a body change from another device arrives through the change feed.
- **What happens:** the feed replaces this device's copy and its "updated" time, so the next save is based on the newer time and overwrites the other device's body with no conflict copy.
- **Cause:** `clients/app/src/store/outbox.ts` `settleConflict` (the check compares `updated_at` with the saved base) and `rebase`.
- **Drafting status:** not confirmed.
- **Raised by:** [conflict copies](notes/conflict-copies.md#open-questions-and-verification).

## 9. A conflict copy is made when only metadata changed elsewhere

- **Status:** fixed on main 0bae97d3. 907a3819: `settleConflict` compares bodies, not `updated_at`, so a change to only the title, tags or folder makes no copy.
- **What happens:** another device changes only a note's title, tags, folder or favorite mark; this device then sends a body edit. Its "updated" time differs and the bodies differ, so a copy of an unchanged body is made. Nothing is lost; the user gets a stray note.
- **Cause:** `clients/app/src/store.ts:850-852` compares `current.updated_at` with `entry.base`, not the body this device started from.
- **Drafting status:** cause read in code.
- **Raised by:** [conflict copies](notes/conflict-copies.md#open-questions-and-verification).

## 10. A second conflict copy after a failed send

- **Status:** fixed on main 0bae97d3. 907a3819 and 0719ae28: `settleConflict` gives the copy a `copy_uid` so a retry reuses it, and moves `base_body` to the server's body before the update is sent.
- **What happens:** the copy is created, then the body update fails as unreachable. The write stays queued and the retry runs the check again, making a second copy with the same title.
- **Cause:** `clients/app/src/store.ts:851-856`: the copy and the update are two separate calls inside one outbox entry.
- **Drafting status:** cause read in code.
- **Raised by:** [conflict copies](notes/conflict-copies.md#open-questions-and-verification).

## 11. Web app sign-out leaves the browser signed in

- **Status:** fixed on main 0bae97d3. 907a3819: `store/session.ts` `signOut` ends with `endBrowserSession`, which sends `DELETE /session`; the route is in `crates/aquamarine-server/src/routes/sign_in.rs`.
- **Where the user meets it:** signing out of the web app, then reloading.
- **What happens:** sign-out ends only the device token. The browser's sign-in cookie stays, so the reload issues a new token and the user is signed in again. The reload also clears the sidebar data kept in browser storage.
- **Cause:** `app/controllers/api/v1/sessions_controller.rb:69-72` destroys the token's session only; `app/controllers/app_controller.rb:32` makes a "Web app" token for the cookie's identity on every load; `clients/app/src/store/session.ts` `signOut`.
- **Drafting status:** cause read in code.
- **Raised by:** [sign out](start/sign-out.md).

## 12. A passkey cannot be added

- **Status:** fixed on main 0bae97d3. 150d4a12: `clients/app/src/screens/settings/passkeys.tsx` runs the WebAuthn create call and posts it with `api.registerPasskey`. The commit also opens the browser from the desktop app; that path was not read.
- **Where the user meets it:** Settings, Passkeys, "Open in browser".
- **What happens:** the browser opens `/<workspace id>/settings/passkeys`, which has no route. The client's own registration call is never used.
- **Cause:** `clients/app/src/screens/settings/passkeys.tsx:43`; `config/routes.rb:51-55` (the workspace scope has only `/`, `start` and `app`); `registerPasskey` in `clients/app/src/api.ts:332` has no caller.
- **Drafting status:** cause read in code. Reported as high; filed as medium because sign-in by email and GitHub still works.
- **Raised by:** [passkeys and devices](settings/passkeys-and-devices.md).

## 13. No role checks on workspace settings; the admin role cannot be given

- **Status:** fixed on main 0bae97d3. 09052bca puts `require_manager` (`crates/aquamarine-server/src/routes.rs`) on webhooks, connections, the Ask key and extensions. 3e7e7f92 refuses a change to a workspace-wide preference from a member (`routes/onboarding.rs` `save`, `managers_only`), lets `routes/members.rs` set the admin role, and greys out the workspace settings for members (`settings.tsx` `ManagersOnly`). 5e0928a6 disables extension install, enable and uninstall for non-managers. c18629c5 makes webhook save refuse private addresses (see #35). Device tokens are not manager-gated: a member makes tokens for their own user. Not confirmed: whether the calendar dialog still shows "Sync now" to members.
- **What happens:** any member can add and remove webhooks, API tokens, connections and the Ask key, and change every preference for the whole workspace. The list can show "admin", but nothing sets that role.
- **Cause:** no role check in `app/controllers/api/v1/settings/webhooks_controller.rb`, `devices_controller.rb`, `connections_controller.rb`, `asks_controller.rb` or `app/controllers/api/v1/me_controller.rb`; only `members_controller.rb:2` checks. `app/models/membership.rb:5` defines `admin`.
- **Drafting status:** cause read in code.
- **Raised by:** [webhooks](settings/webhooks.md), [connections](settings/connections.md), [members](settings/members.md), [preferences](settings/preferences.md).

## 14. Preferences are shared by every member

- **Status:** fixed on main 0bae97d3. ec01e524 stores look, layout and click preferences and custom CSS per member, 38ca0277 does the same for sidebar order, hidden links and width, and 3d4be90b for the report emails. `crates/aquamarine-server/src/preferences.rs` `MEMBER_KEYS` and `split` divide the hash. Hours, time zone, formats and the other workspace settings stay shared.
- **What happens:** theme, layout, click settings and every other preference are stored on the workspace. One member's change, including tabs and panes, reaches every member.
- **Cause:** `db/schema.rb:20` (`accounts.preferences`); `app/models/account/preferences.rb`.
- **Drafting status:** cause read in code.
- **Raised by:** [preferences](settings/preferences.md).

## 15. Settings that do nothing

- **Status:** fixed on main 0bae97d3. b30c0368 removed "Break length", the inbox count setting and the "Halfway cue" preference; a search of `clients/app/src` and the server finds no `break_minutes`, `inbox_zero_required` or `routine_halfway_cue`, and `routines.tsx` no longer has "Halfway cue" or "Sound".
- **What happens:** "Break length", "Show the inbox count on Today until it is empty" and "Halfway cue during routine steps" are saved and shown, and the routine editor's "Halfway cue" and "Sound" are saved per routine, but nothing reads any of them.
- **Cause:** `app/models/account/preferences.rb:32,34,38`; `clients/app/src/preference_fields.js:51,53,62`; `clients/app/src/screens/routines.tsx:209-210`.
- **Drafting status:** cause read in code (no reader found by search).
- **Raised by:** [preferences](settings/preferences.md), [inbox](tasks/inbox.md), [routines](routines/routines.md), [routine runs](routines/routine-runs.md).

## 16. Routine reminders never fire

- **Status:** fixed on main 0bae97d3. 4be833e2 removed the "Routine reminders" preference and the reminder job; no reminder code remains in `crates/aquamarine-server/src`.
- **What happens:** the "Routine reminders" preference is on by default, but no reminder is sent for a routine saved in the app.
- **Cause:** the editor sends `finish_by: null` on every save (`clients/app/src/screens/routines.tsx:159`); `app/jobs/routine_reminder_job.rb:9` only handles routines with a `finish_by`.
- **Drafting status:** cause read in code.
- **Raised by:** [routines](routines/routines.md), [notifications](shell/notifications.md).

## 17. The "Focus length" preference is ignored

- **Status:** fixed on main 0bae97d3. f008e3ad: `clients/app/src/store/state.ts` `focusMinutes` reads the `focus_minutes` preference and falls back to `FOCUS_MINUTES` (25) only when it is unset.
- **What happens:** a focus session with no calendar block and no task length always plans 25 minutes.
- **Cause:** `FOCUS_MINUTES = 25` in `clients/app/src/store.ts:20`, used at line 1485; the server fallback that reads the preference (`app/controllers/api/v1/focus_sessions_controller.rb:17`) never runs.
- **Drafting status:** cause read in code.
- **Raised by:** [focus sessions](focus/focus-sessions.md).

## 18. Tag rename and delete leave the old tag in text

- **Status:** fixed on main 0bae97d3. 9a6dc452: `crates/aquamarine-server/src/routes/settings_tags.rs` rewrites `#old` in note bodies with `text::retag_body`, and `settings/tags.tsx` syncs afterwards so a stale copy does not bring the old tag back. The commit also covers task titles; that part and encrypted notes (which the server cannot read) were not read.
- **What happens:** renaming or deleting a tag changes only the tag record. Note bodies and task titles keep `#old`, and the next save of such a note adds the old tag back.
- **Cause:** `app/controllers/api/v1/settings/tags_controller.rb:7-16`; `app/models/page.rb` about lines 227-232 (tags read from the body); `clients/app/src/store.ts:479`.
- **Drafting status:** controller read in code; the recreate path not confirmed.
- **Raised by:** [tags](settings/tags.md).

## 19. Six or more plain lines in a capture create nothing

- **Status:** fixed on main 0bae97d3. 759e3fb2: `crates/aquamarine-server/src/routes/captures.rs` uses every non-blank line when no line is bulleted, with no limit of five.
- **What happens:** a capture of six or more lines without bullets creates no task. The temporary inbox entry disappears and no message shows.
- **Cause:** `app/models/capture.rb:22-24`: unbulleted lines are used only when there are five or fewer.
- **Drafting status:** cause read in code.
- **Raised by:** [inbox](tasks/inbox.md), [title parsing](tasks/title-parsing.md), [quick capture](shell/quick-capture.md).

## 20. Saving an existing task parses its title again

- **Status:** fixed on main 0bae97d3. cab7a6cc: `clients/app/src/screens/task_editor.tsx` `parseNow` returns early when `existing?.title === raw`.
- **What happens:** saving a task whose title holds a day word or length ("Monday meeting notes") replaces its due date or length, even when the user changed only the notes.
- **Cause:** `clients/app/src/screens/task_editor.tsx:176` calls `parseNow`, and the parsed state starts empty (line 81), so the saved title is always parsed again.
- **Drafting status:** cause read in code.
- **Raised by:** [task editor](tasks/task-editor.md), [title parsing](tasks/title-parsing.md).

## 21. A late completion makes an already overdue occurrence

- **Status:** decided, checked on main ee49e089. The owner's answer (owner-questions.md, Tasks 2): only repeats set to count from completion move; fixed schedules stay on schedule. a632ee0a adds a "repeat from completion" option: `crates/aquamarine-server/src/routes/tasks.rs` `spawn_next_occurrence` takes `time::today(ws.zone)` as the base when `repeat_from_completion` is set. Left: a task without the option still counts from its due date, then its scheduled day, then today, so a late completion of such a task still makes an occurrence that is already overdue. That is the default and was kept on purpose; the option is the owner's answer to the product call. Monthly drift is a separate row (#62).
- **What happens:** the next occurrence counts from the old due date, so a weekly task completed two weeks late is due a week ago.
- **Cause:** `app/models/task.rb:141` (`base = due_on || scheduled_at || today`).
- **Drafting status:** cause read in code.
- **Raised by:** [recurrence](tasks/recurrence.md).

## 22. Completing a done repeating task makes another occurrence

- **Status:** fixed on main 0bae97d3. 9c0e666e: `crates/aquamarine-server/src/routes/tasks.rs` reads the row `FOR UPDATE` and returns a task that is already done unchanged, so no second occurrence is made.
- **What happens:** two devices, or a stale card, complete the same repeating task; each completion makes a next occurrence.
- **Cause:** `app/models/task.rb` `complete!` (about line 72) spawns without checking the task was open; `app/controllers/api/v1/tasks_controller.rb:34-38`.
- **Drafting status:** cause read in code.
- **Raised by:** [complete, pause and reopen](tasks/complete-pause-and-reopen.md), [recurrence](tasks/recurrence.md).

## 23. Autoplan ignores work days, the filter and due dates

- **Status:** fixed on branch fix/known-issues-2. a999e8eb: in `crates/aquamarine-server/src/routes/tasks.rs`, `plan` only builds a day when `preferences::work_day` is true (and returns `Unplaced::NoWorkDays` when none remain). The Tasks filter is honored: `store/tasks.ts` sends the filtered ids as `task_ids` to the preview and `plan` keeps only those tasks. Due dates, per the owner's answer (owner-questions.md): the commit "fix(tasks): keep autoplan placements on or before the due date" makes `place` and `pin` skip days after `latest_day` (the due date, or today for an overdue task). A task with no gap on those days is answered as unplaced with `due_date`, and the client shows "N tasks didn't fit before their due date".
- **What happens:** tasks are planned on days outside "Work days", without regard to the Tasks filter, and possibly after they are due.
- **Cause:** `app/models/planner.rb:15-25` walks every day in range; `Account#work_day?` exists but the planner does not call it.
- **Drafting status:** cause read in code (work days); filter and due date not confirmed.
- **Raised by:** [autoplan](tasks/autoplan.md).

## 24. Deleting the selected project empties the views

- **Status:** fixed on main 0bae97d3. 22ceb788: `clients/app/src/screens/projects.tsx` clears the project from the task filter when the project is deleted.
- **What happens:** after deleting the project the filter is on, every view is empty with no hint; the filter keeps the dead project id.
- **Cause:** `clients/app/src/screens/projects.tsx:169-173` (`remove`) does not clear the filter.
- **Drafting status:** not confirmed.
- **Raised by:** [projects](tasks/projects.md).

## 25. Workspace folder deletes, renames and new directories are not carried into the app

- **Status:** fixed on main 0bae97d3. fd36a038: `clients/app/src/vault.ts` `pull` renames and moves the note when its file is renamed or moved, archives the note when the file is deleted, and makes folders for new directories.
- **What happens:** deleting a note's file leaves the note in the app, and the file is not written again until the note changes. Renaming or moving a file makes a new note and leaves the old one. Notes in a new directory become top-level pages with no folder.
- **Cause:** `clients/app/src/vault.ts` `mirror` and `put` (about lines 80-100 and 337-345; `put` skips an unchanged hash), `pull` (about 517-530), `parentFor` (about 565).
- **Drafting status:** not confirmed.
- **Raised by:** [workspace folder](workspace-folder/workspace-folder.md).

## 26. Weekly email for a Sunday-start week is nearly empty

- **Status:** fixed on main 0bae97d3. 91e572d8: `crates/aquamarine-server/src/reports.rs` `ending_week_day` sends the day before when "Week starts" is Sunday, so the email covers the week that just ended.
- **What happens:** the weekly email goes out on Sunday at 18:00. With "Week starts" on Sunday it reports the week that began that day.
- **Cause:** `app/jobs/weekly_report_job.rb:7`; week bounds in `app/models/week.rb`.
- **Drafting status:** sending time read in code; the week chosen not confirmed.
- **Raised by:** [week report](today/week-report.md).

## 27. Task editor save overwrites fields changed on another device

- **Status:** fixed on main 0bae97d3. cab7a6cc: `task_editor.tsx` sends an existing task only the fields that differ from the loaded task.
- **What happens:** save sends every field, so changing the due date on one device undoes a priority change made on another since the dialog opened.
- **Cause:** `clients/app/src/screens/task_editor.tsx` save sends `attrs()` whole.
- **Drafting status:** not confirmed.
- **Raised by:** [task editor](tasks/task-editor.md).

## 28. Daily report email: label, hour and recipients

- **Status:** fixed on main 0bae97d3. 3d4be90b: the setting reads "Email me today's summary at the end of the workday" (`preference_fields.js`), `reports.rs` `workday_just_ended` sends once `work_end` has passed, so 17:30 sends at 17:30, and `recipients` limits both emails to the members who turned them on.
- **What happens:** the setting reads "Email tomorrow's plan at the end of the workday", but the email lists today's done tasks and open items. It is sent in the hour of "End", so 17:30 sends at 17:00. Both report emails go to every member, with no way to opt out.
- **Cause:** `clients/app/src/preference_fields.js` (and the browser extension's copy); `app/views/report_mailer/daily.text.erb`; `app/jobs/daily_report_job.rb:8` (`now.hour == work_end.to_i`); `app/jobs/weekly_report_job.rb:8` (`account.users.each`).
- **Drafting status:** hour and recipients read in code; label not confirmed.
- **Raised by:** [preferences](settings/preferences.md), [email](external/email.md), [extension sign-in and options](browser-extension/extension-sign-in-and-options.md).

## 29. A refused key drops a whole folded preference write; an emptied number sends 0

- **Status:** partly fixed on main 0bae97d3. The emptied number is fixed: `clients/app/src/screens/preference_control.tsx` `setNumber` saves nothing for an empty value and clamps to min and max. The folded write remains: `store/preferences.ts` `updatePreferences` merges queued preference writes into one entry, and `PATCH /me` (`routes.rs` `update_me`) drops keys of an unpermitted shape one by one but then validates the whole result in `onboarding::save`. Not confirmed: which values reach that validation.
- **Cause:** `app/controllers/api/v1/me_controller.rb`; `clients/app/src/store.ts:1444`; `clients/app/src/screens/preference_control.tsx`.
- **Drafting status:** not confirmed.
- **Raised by:** [preferences](settings/preferences.md).

## 30. Applying or importing a theme overwrites custom CSS

- **Status:** still present on main 0bae97d3. `clients/app/src/theme.ts` `snapshotPrefs` always sets `custom_css` to the snapshot's CSS, and `settings/theme.tsx` uses it for Import (line 127) and Apply (line 225) with no prompt.
- **What happens:** custom CSS is replaced, even by an empty value, with no prompt.
- **Cause:** `clients/app/src/theme.ts` `snapshotPrefs`; `clients/app/src/screens/settings/theme.tsx`.
- **Drafting status:** not confirmed.
- **Raised by:** [theme](settings/theme.md).

## 31. Auto-extend runs only while the Focus screen is open

- **Status:** fixed on main 0bae97d3. 6283c3f5: `clients/app/src/store/focus.ts` runs the extension from a timer in the store (`stretchFocus`, 15 minutes at a time up to 240 planned), so it runs with the Focus screen closed while the app is open. Open item: two devices signed in to the same session can each add 15 minutes.
- **Cause:** `clients/app/src/screens/focus.tsx:78-82`. With the screen closed, a session with auto-extend on runs past its end.
- **Drafting status:** not confirmed.
- **Raised by:** [focus sessions](focus/focus-sessions.md).

## 32. Capture submits on Enter during IME composition

- **Status:** fixed on main 0bae97d3. cab7a6cc: `clients/app/src/screens/tasks.tsx` `CaptureDialog` ignores Enter while `e.isComposing`.
- **Cause:** `clients/app/src/screens/tasks.tsx`, `CaptureDialog` (about line 129), no `isComposing` check.
- **Drafting status:** not confirmed.
- **Raised by:** [quick capture](shell/quick-capture.md).

## 33. Encryption settings copy says titles stay readable

- **Status:** fixed on main 0bae97d3. f233b4d5: `clients/app/src/screens/settings/account_key.tsx` says "Titles and bodies are encrypted on this device" and lists what the server still sees.
- **What happens:** the Notes row says "titles stay readable to the server", but titles are sealed with the body.
- **Cause:** `clients/app/src/screens/settings/account_key.tsx:13`; `clients/app/src/sealing.ts`.
- **Drafting status:** cause read in code.
- **Raised by:** [account key](encryption/account-key.md).

## 34. Browser extension "Open Aquamarine" link has no route

- **Status:** still present on main 0bae97d3. `clients/extension/popup.js` sets the link to `<server>/<workspace id>/today`; the server's only routes under `/{account_id}` are the start page and `/app` (`routes/home.rs`, `routes/web_app.rs`).
- **Cause:** `clients/extension/popup.js` (about line 52) builds `<server>/<workspace id>/today`; `config/routes.rb:51-55` has only `/`, `start` and `app` under the workspace.
- **Drafting status:** cause read in code.
- **Raised by:** [capture from the browser](browser-extension/capture-from-the-browser.md).

## 35. Webhook addresses are not checked for private networks

- **Status:** fixed on main 0bae97d3. c18629c5: `crates/aquamarine-server/src/routes/settings_webhooks.rs` `validate` refuses an address that resolves to a private or local host when the webhook is saved, and delivery refuses private and rebound addresses (`webhooks.rs`).
- **Cause:** `app/models/webhook.rb` accepts any http(s) address, so a webhook can reach a service on the server's own network.
- **Drafting status:** not confirmed.
- **Raised by:** [webhooks](settings/webhooks.md).

## 36. Encrypting an extension collection does not send the outbox first

- **Status:** changed on main 0bae97d3. Extension record writes no longer go through the outbox: `clients/app/src/extensions/host.ts` calls the API directly and nothing under `clients/app/src/extensions` uses `outbox` or `enqueue`, so there is nothing to send first.
- **Cause:** `clients/app/src/screens/settings/collection_encryption.tsx` against `account_key.tsx`: core collections flush the outbox before encrypting, extension collections do not.
- **Drafting status:** not confirmed.
- **Raised by:** [encrypt a collection](encryption/encrypt-a-collection.md).

## 37. Search may match a locked note by its empty title

- **Status:** not a bug on main 0bae97d3. `clients/app/src/store/search.ts` search `hit` matches only when the query is not empty (`q !== ""`), so an empty title is not matched by `includes`. The check was added in 685a760a, before the draft's commit.
- **Cause:** `clients/app/src/store/search.ts` local search.
- **Drafting status:** not confirmed.
- **Raised by:** [locked records](encryption/locked-records.md).

## 38. Applied AI actions cannot be undone from AI history

- **Status:** fixed on main 0bae97d3. a3acfcd1: `clients/app/src/screens/settings/ai_history.tsx` `undo` calls `api.undoAiAction` from each run in history.
- **Cause:** Undo exists only in the live AI bar (`clients/app/src/screens/ai_bar.tsx`; `clients/app/src/api.ts:354-409` `applyAiAction`), not in `clients/app/src/screens/settings/ai_history.tsx`.
- **Drafting status:** not confirmed.
- **Raised by:** [AI history](ai/ai-history.md), [proposed actions](ai/proposed-actions.md).

## 39. Ask answers from unrelated pages when nothing matches

- **Status:** fixed on main 0bae97d3. 2464db00: `crates/aquamarine-server/src/routes/ai/ask.rs` `pick` returns only matching notes, and a search with no match answers "Nothing in your notes matched." (422).
- **Cause:** `app/models/note_query.rb` falls back to the most recent pages.
- **Drafting status:** not confirmed.
- **Raised by:** [ask](search/ask.md).

## 40. Devices creates only full-access tokens

- **Status:** partly fixed on main 0bae97d3. A plain device token still posts only a name (`clients/app/src/screens/settings/devices.tsx` `add` calls `createDevice(name)`). The MCP access form makes key tokens with read or write scopes per collection family (`devices.tsx`, `createKeyToken`).
- **What happens:** Settings, Devices posts only a name; the API and MCP docs tell the user to give a token only the scopes it needs.
- **Cause:** `clients/app/src/screens/settings/devices.tsx`; `createDevice` in `clients/app/src/api.ts:316`; `app/views/docs/mcp.html.erb`.
- **Drafting status:** not confirmed.
- **Raised by:** [API tokens](external/api-tokens.md).

## 41. Browser extension: stale badge, silent failures, 401 handling, partial sync

- **Status:** partly fixed on main 0bae97d3. e51bdb70 queues captures made while the server is unreachable (`popup.js` shows "Saved here; it sends when the server is back", `background.js` `sync` calls `AquamarineApi.flush`), so offline captures are no longer dropped. Sync no longer reads a change feed, so the `more` flag is gone. 4075211f replaced the options page's preference editor with an "Open settings" link. On branch `feat/triage-decide-client` (owner decision 2026-12-05), a 401 clears the stored token (`api.js` `request`), captures made while signed out wait in the outbox and send after sign-in, and the popup shows "Signed out" with a "Sign in again" link to the options. Still present: a failed menu or Alt+Shift+A capture shows only a red "!" (`background.js` `captureFromTab`), and the popup's Add, "Save this page" and tick refresh the badge only through a sync that runs when captures are waiting. Not confirmed: whether the badge is stale after a popup Add.
- **What happens:** the badge is not refreshed after a popup Add, "Save this page" or tick; a failed menu or Alt+Shift+A capture shows only a red "!"; a 401 keeps the token and only shows "Token rejected. Check Settings > Devices"; sync ignores the change feed's `more` flag (limit 500). Offline captures are dropped.
- **Cause:** `clients/extension/popup.js`, `clients/extension/background.js` (`captureFromTab`, `sync`), `clients/extension/api.js`.
- **Drafting status:** not confirmed.
- **Raised by:** [capture from the browser](browser-extension/capture-from-the-browser.md), [extension sign-in and options](browser-extension/extension-sign-in-and-options.md).

## 42. The sign-in link signs in on a plain GET

- **Status:** fixed on main 0bae97d3. fef91158: `crates/aquamarine-server/src/routes/sign_in.rs` `magic_link_show` fills in the code form and does not sign in, so a mail scanner does not use up the code.
- **What happens:** a mail scanner that opens the link can use up the single-use code.
- **Cause:** `app/controllers/sessions/magic_links_controller.rb` `show`.
- **Drafting status:** not confirmed.
- **Raised by:** [email](external/email.md).

## 43. Routine reminder notification ignores the run

- **Status:** changed on main 0bae97d3. 4be833e2 removed routine reminders (see #16), and the owner chose that opening the routine without starting a run is intended (only Start starts one, `routines.tsx`). `routine_due` remains an accepted notification kind (`routes/notifications.rs` `KINDS`); the link behaviour for it was not re-read.
- **Cause:** the link is `/<id>/routines/<rid>/runs/new` (`app/jobs/routine_reminder_job.rb`); `follow()` in `clients/app/src/screens/notifications.tsx` matches `routines/<id>` and opens the routine.
- **Drafting status:** not confirmed.
- **Raised by:** [email](external/email.md), [notifications](shell/notifications.md).

## 44. The two page trees overwrite each other's expanded state

- **Status:** still present on main 0bae97d3. `clients/app/src/screens/page_tree.tsx` loads the open map once per tree (`createSignal(loadOpen())`) and `toggle` writes that tree's whole map to `OPEN_KEY`.
- **Cause:** the sidebar tree and the Notes screen tree each save their whole open and closed set on every toggle (`clients/app/src/screens/page_tree.tsx:45-58`).
- **Drafting status:** not confirmed.
- **Raised by:** [page tree](notes/page-tree.md).

## 45. Pages cannot be ordered by hand

- **Status:** still present on main 0bae97d3 (deferred by the owner). `clients/app/src/store/shared.ts` `byTreeOrder` sorts the tree by title (`localeCompare`), and the page tree's drag only moves a page into a folder or section.
- **Cause:** the server stores a position, but the client never sets it, so rows are in title order (`clients/app/src/store/pages.ts` `movePage`).
- **Drafting status:** not confirmed.
- **Raised by:** [move a page](notes/move-a-page.md).

## 46. Archived pages cannot be erased

- **Status:** fixed on main 0bae97d3. 7666e3b1: `clients/app/src/screens/pages.tsx` lists a "Delete" button on each archived page (`deleteForever`, confirmation "Delete ... for good?"), and the commit adds search over archived notes.
- **What happens:** the Archived list has no "Delete forever".
- **Drafting status:** not confirmed.
- **Raised by:** [delete and restore a page](notes/delete-and-restore-a-page.md).

## 47. A refused create removes the typed text

- **Status:** fixed on branch `feat/triage-decide-client` (owner decision 2026-12-05). In `clients/app/src/store/outbox.ts` `runFlush`, a refused note, folder, section, task, subtask or capture create keeps its record as a draft (`refused` on the queued create, `draftError`), marked "Not saved" with the reason in the notes tree, the subtask list, task rows and the note and task editors; `retryDraft` sends it again as it now reads and `discardDraft` (or deleting it) drops it. Drafts stay in the outbox, so an encrypted workspace keeps them sealed. A new project refused on create (#69's path) keeps its form open with the typed values (`projects.tsx` `ProjectEditor`, `store.refusalOf`). Routines and events refused on create still disappear. Before: `revert` deleted the local record, text included.
- **What happens:** a note, folder or section the server refuses disappears with the user's text; only an error note shows.
- **Drafting status:** not confirmed.
- **Raised by:** [create a page](notes/create-a-page.md).

## 48. "Sync failed" stays after a successful refresh

- **Status:** not a bug on main 0bae97d3. `clients/app/src/store/sync.ts` `refresh` sets `this.error = null` when it starts; the line is already in ba92538.
- **Cause:** a refused write sets the error; `refresh` does not clear it, only a later incremental sync does (`clients/app/src/store/sync.ts` `refresh` and `fail`).
- **Drafting status:** not confirmed.
- **Raised by:** [sync status](shell/sync-status.md).

## 49. Notification kinds that are never created

- **Status:** fixed on main 0bae97d3. 01ec88d5: `crates/aquamarine-server/src/routes/notifications.rs` `KINDS` is now `routine_due` and `sync_error`.
- **Cause:** `task_due`, `daily_report` and `weekly_report` are accepted (`app/models/notification.rb:5`) but nothing creates them.
- **Drafting status:** not confirmed.
- **Raised by:** [notifications](shell/notifications.md).

## 50. Routine pace line counts optional steps

- **Status:** not confirmed on main 0bae97d3. aed2af41 dropped the finish-by pace, and `clients/app/src/screens/routines.tsx` now sums each remaining step's `predicted_seconds` from the server; whether the server gives an unstarted optional step 0 seconds was not read to the end.
- **Cause:** `clients/app/src/screens/routines.tsx:298` counts optional steps; `app/models/routine_run.rb` `predicted_finish_at` leaves them out, so the two disagree.
- **Drafting status:** not confirmed.
- **Raised by:** [routine runs](routines/routine-runs.md).

## 51. Archive dialogs close when the write fails

- **Status:** changed on main 0bae97d3. Archive is a queued write in `clients/app/src/store/projects.ts`; a later refusal reverts the row and shows an error. Project Archive still asks nothing first (`projects.tsx` `archive`).
- **What happens:** the routine editor and the project editor close on Archive even when the server refuses it; the item stays in the list with no sign why. Project Archive also asks nothing.
- **Cause:** `clients/app/src/screens/routines.tsx:170-173`; `clients/app/src/screens/projects.tsx:164-167`.
- **Drafting status:** not confirmed.
- **Raised by:** [routines](routines/routines.md), [projects](tasks/projects.md).

## 52. Template placeholders: replaced in any duplicate, two clocks

- **Status:** still present on main 0bae97d3. The server duplicate fills `{{date}}` and `{{title}}` in any page body (`routes/pages.rs` `rendered_body`), and the client's encrypted path uses `renderTemplate` with the device date (`store/shared.ts`).
- **What happens:** `{{date}}` and `{{title}}` are replaced in every duplicated note, not only templates, including inside code. The server fills `{{date}}` in the workspace time zone; the encrypted path uses the device clock.
- **Cause:** `app/models/page.rb:212` `rendered_body`; `app/controllers/api/v1/pages_controller.rb` duplicate; `clients/app/src/store/shared.ts` `renderTemplate`.
- **Drafting status:** not confirmed.
- **Raised by:** [templates](notes/templates.md).

## 53. Duplicate daily notes; the folder lookup matches a note

- **Status:** still present on main 0bae97d3. `store/daily.ts` `makeDailyPage` takes any top-level page titled "Daily notes" that is not a section, and `routes/pages.rs` `daily` finds then creates in one transaction with no lock and accepts `kind IN ('page', 'folder')` for the folder.
- **What happens:** two devices or two quick clicks can each make today's note. On the device path, a top-level note titled "Daily notes" is taken as the folder.
- **Cause:** `app/models/page.rb:85` `daily_note` finds then creates with no lock; `clients/app/src/store/daily.ts` `makeDailyPage` accepts any top-level page that is not a section.
- **Drafting status:** folder lookup read in code; the duplicate race not confirmed.
- **Raised by:** [daily note](notes/daily-note.md).

## 54. Import counts, skipped files, partial encrypted import, lost attachments

- **Status:** partly fixed. 9f800d48: `clients/app/src/vault_import.ts` lists files that are not valid UTF-8 or have no title as rejected, and the import preview shows what will change. 2e97fc84 and 8558bf1f: unchanged notes are not counted as updated, and unreadable files count as skipped. 28f9c45a: an encrypted import is sent with `POST /pages/batch` (`crates/aquamarine-server/src/routes/pages/batch.rs`), which writes each batch of up to 200 sealed pages in one transaction; a refusal after earlier batches shows "N of M notes imported" with Retry. Still present: files other than `.md` are not exported or imported. Notes have no file storage to keep them in (the only stored files are an extension's own, `/extensions/:id/files`, 1 MB, images only), so keeping attachments needs a new table, upload route and rendering in the editor and on published pages.
- **What happens:** an unchanged note counts as "updated"; files that are not valid UTF-8 are skipped with no count or message; a refusal part way through an encrypted import leaves a partial import (the server path is all or nothing); export writes only `.md` files and import ignores everything else.
- **Cause:** `app/models/vault_import.rb:44-48`; `clients/app/src/vault_import.ts` (about line 36); `clients/app/src/store/imports.ts` `importNotes`.
- **Drafting status:** not confirmed.
- **Raised by:** [import and export](notes/import-and-export.md).

## 55. Custom domains: CNAME for bare domains, rows do not refresh

- **Status:** fixed. 229acca6: `clients/app/src/screens/settings/domains.tsx` reads the list every minute while a domain waits. 7f12b59c: `crates/aquamarine-server/src/routes/publishing_domains.rs` gives a bare domain `A`/`AAAA` records from `AQUAMARINE_PUBLIC_IPV4`/`AQUAMARINE_PUBLIC_IPV6`, or with neither set an `ALIAS` row and a hint to use the provider's ALIAS, ANAME or flattened CNAME. Verification reads only the TXT record, so an `A` record verifies. Bare domains are detected without a public suffix list: two labels, or three under a two-letter ending with `ac`, `co`, `com`, `edu`, `gov`, `net` or `org` in the middle.
- **What happens:** the DNS table always shows a CNAME row, which does not work for a bare domain (the guide says to use an A record). A domain verified in the background shows "Waiting for DNS" until "Check now" or reopening Settings.
- **Cause:** `app/controllers/api/v1/serializer.rb:21`; `clients/app/src/screens/settings/domains.tsx`.
- **Drafting status:** not confirmed.
- **Raised by:** [custom domains](notes/custom-domains.md).

## 56. Reference labels go stale after a rename

- **Status:** changed on main 0bae97d3. The owner decided references show the current name and are not rewritten; `clients/app/src/screens/reference_picker.tsx` `ReferenceSource.label` answers the pill from the record, using the saved label only until it does.
- **What happens:** renaming a referenced task, person or record leaves the old label in note bodies, the workspace folder and published pages; only the app's pill shows the new name.
- **Cause:** `clients/app/src/references.ts`, `clients/app/src/screens/pages.tsx`.
- **Drafting status:** not confirmed.
- **Raised by:** [references and mentions](notes/references-and-mentions.md).

## 57. Task reordering by drag has no UI

- **Status:** fixed on main 0bae97d3. 72a25e45: `clients/app/src/screens/views.tsx` passes `onReorder` to the task views, which calls `store.reorderTasks` for Kanban and list groups.
- **Cause:** `reorderTarget` in `clients/app/src/screens/tasks.tsx:22-40` and `reorderTasks` in `clients/app/src/store/tasks.ts` have no caller in a screen.
- **Drafting status:** not confirmed.
- **Raised by:** [drag tasks](tasks/drag-tasks.md).

## 58. The browser-drag bridge may not clear

- **Status:** not a bug on main 0bae97d3. `clients/app/src/dnd.ts` ends a bridged task drag on `dragend` (added in fcb28628, before the draft's commit).
- **What happens:** if a task card's browser drag ends outside the window, later drops may still act as a task drag.
- **Cause:** `clients/app/src/dnd.ts:178-194` `bridgeTaskDrag`.
- **Drafting status:** not confirmed.
- **Raised by:** [drag tasks](tasks/drag-tasks.md).

## 59. The sidebar has no Inbox drop, though the code comment says so

- **Status:** not a bug on main 0bae97d3. `clients/app/src/task_drop.ts` `routeDestination` accepts `inbox`, and `clients/app/src/screens/sidebar.tsx` `target` accepts a task dropped on any item with a destination. The Inbox item is optional and hidden by default, so the drop target exists only when the item is shown.
- **Cause:** `routeDestination` in `clients/app/src/task_drop.ts` accepts only "Today"; a comment in `clients/app/src/screens/sidebar.tsx` mentions Inbox.
- **Drafting status:** not confirmed.
- **Raised by:** [drag tasks](tasks/drag-tasks.md).

## 60. Capture drops a heading line; an offline multi-line capture shows as one task

- **Status:** fixed. The offline path in `clients/app/src/store/tasks.ts` `capture` shows one local task per line the server will make (`captureLines`), fixed before the 2026-12-05 sweep. On branch `feat/triage-decide-client` (owner decision 2026-12-05), the plain line above a bulleted list is its heading: `crates/aquamarine-server/src/routes/captures.rs` `candidates` and `parse_candidate` put the tasks under it in the project it names (by name or keyword) or else tag them with its words, and `store/tasks.ts` shows the same on the local tasks. A heading with no list under it is dropped as before.
- **Cause:** `app/models/capture.rb:23` keeps only bulleted lines when there are any; `clients/app/src/store.ts:999-1003` shows the whole text as one title until the server splits it.
- **Drafting status:** heading drop read in code; offline display not confirmed.
- **Raised by:** [inbox](tasks/inbox.md).

## 61. Reopening a repeating task keeps its new occurrence; a reopened task shows as inbox briefly

- **Status:** still present on main 0bae97d3. `routes/tasks.rs` `reopen_task` does not remove the occurrence made on completion, and `store/tasks.ts` `reopenTask` sets `status: "inbox"` locally until the server answers.
- **Cause:** `app/models/task.rb` `reopen!` (about line 79) does not remove the occurrence made on completion; `clients/app/src/store.ts:1027-1031` counts a reopened scheduled task as inbox until the server answers.
- **Drafting status:** `reopen!` read in code; the inbox flash not confirmed.
- **Raised by:** [complete, pause and reopen](tasks/complete-pause-and-reopen.md).

## 62. Monthly recurrence drifts to the 28th

- **Status:** fixed on main 0bae97d3. ef2bb89a adds `tasks.repeat_day` (migration `20261204120000_add_repeat_day_to_tasks.sql`); `routes/tasks.rs` `next_occurrence` keeps the original day and clamps to the last day of a short month, so Jan 31 gives Feb 28 and then Mar 31. cbe3edde clears `repeat_day` when the due date or recurrence changes.
- **What happens:** Jan 31, then Feb 28, then Mar 28.
- **Cause:** `app/models/task.rb:62`.
- **Drafting status:** not confirmed.
- **Raised by:** [recurrence](tasks/recurrence.md).

## 63. A day word is read inside a longer word

- **Status:** still present on main 0bae97d3. `crates/aquamarine-server/src/routes/captures.rs` matches `\b(today|tomorrow|tmr|tmrw)\b`, and an apostrophe is a word boundary, so "tomorrow's" matches.
- **What happens:** "Review tomorrow's plan" becomes "Review 's plan", due tomorrow.
- **Cause:** day-word matching in `app/models/capture_parser.rb`.
- **Drafting status:** not confirmed.
- **Raised by:** [title parsing](tasks/title-parsing.md).

## 64. Subtasks: a refused add stays listed; subtasks are not carried to the next occurrence

- **Status:** partly fixed on main 0bae97d3. 6b01c221 carries subtasks to the next occurrence and shows subtask progress. Still present: `clients/app/src/screens/task_editor.tsx` `addSubtask` lists the task that `store.createTask` returns, which is a local record made before the server answers, so a refused add stays in the editor's list.
- **Cause:** `clients/app/src/screens/task_editor.tsx:188-199`; `app/models/task.rb:140-148` creates the next occurrence without subtasks.
- **Drafting status:** occurrence read in code; refused add not confirmed.
- **Raised by:** [subtasks](tasks/subtasks.md).

## 65. Autoplan: double press, partial failure not shown

- **Status:** fixed on main 0bae97d3. 30fc6fd8: autoplan shows a preview first and its button is disabled while busy (`clients/app/src/screens/autoplan.tsx`); the server places the previewed blocks in one request.
- **What happens:** the button is not disabled while planning, so two presses send two requests. A run that fails after placing some tasks shows the error, not what was placed.
- **Drafting status:** not confirmed.
- **Raised by:** [autoplan](tasks/autoplan.md).

## 66. Task editor: no warning on dismiss; Scheduled uses the device time zone

- **Status:** partly fixed on main 0bae97d3. a9f27592 asks before the editor discards unsaved changes (`confirm.tsx`). "Scheduled" still reads and writes the device's clock (`task_editor.tsx` `datetime-local` input and `new Date(scheduled())`).
- **What happens:** Escape or a click outside discards typed text without asking. "Scheduled" uses the device's time zone while views use the workspace's.
- **Drafting status:** not confirmed.
- **Raised by:** [task editor](tasks/task-editor.md).

## 67. Stream hides undated open tasks; Kanban Done column empty by default

- **Status:** fixed on main 0bae97d3. ca6cab91: `clients/app/src/views/task_views.tsx` lists undated open tasks after the dated ones in Stream's upcoming part, and Kanban's Done column is folded and shows recent done tasks under the Open filter (`screens/views.tsx`). The Done fold was not run.
- **What happens:** an open task with no day is in neither "Missed" nor "Upcoming". A card dropped on Kanban's Done column vanishes under the default filter.
- **Cause:** `clients/app/src/views/task_views.tsx`.
- **Drafting status:** not confirmed.
- **Raised by:** [task views](tasks/task-views.md).

## 68. Task filter: a change just before leaving is lost; the project row resets the status

- **Status:** still present on main 0bae97d3. `clients/app/src/screens/views.tsx` clears the pending save timer on cleanup (`onCleanup(() => clearTimeout(saveTimer))`), and `projects.tsx` `pick` sets `status: "open"` for every chip.
- **What happens:** leaving the screen within 400 ms of a filter change cancels the save. Choosing a project chip while the status is "Done" or "All" sets it back to "Open".
- **Drafting status:** not confirmed.
- **Raised by:** [task filters](tasks/task-filters.md).

## 69. Project keywords are not unique

- **Status:** still present on main 0bae97d3. `crates/aquamarine-server/src/routes/projects.rs` stores the keyword without a uniqueness check, and the baseline migration has no unique index on `projects.keyword`.
- **What happens:** a second project with the same keyword can never be reached by "#keyword".
- **Drafting status:** not confirmed.
- **Raised by:** [projects](tasks/projects.md).

## 70. Sign-in code field shows a numeric keyboard

- **Status:** still present on main 0bae97d3. `clients/app/src/screens/gate.tsx` code step: `<TextFieldInput type="text" inputMode="numeric" autocomplete="one-time-code" ...>`.
- **Cause:** `inputMode="numeric"` in `clients/app/src/screens/gate.tsx` (code step), while codes are 8 letters and digits (`app/models/magic_link.rb`).
- **Drafting status:** not confirmed.
- **Raised by:** [sign in](start/sign-in.md).

## 71. Server address accepts http while the message says https

- **Status:** partly fixed on main 0bae97d3. c9c85a4a: `clients/app/src/api.ts` `secureAddress` allows plain http only for localhost, `.local` names and private network addresses. The message in `gate.tsx` `Setup` still reads "Enter the address of your Aquamarine server, starting with https://" and the field starts as "https://".
- **Cause:** `clients/app/src/screens/gate.tsx` Setup save (about line 49). May be intended for local development.
- **Drafting status:** not confirmed.
- **Raised by:** [choose a server](start/choose-a-server.md).

## 72. Onboarding sends `accent`, which the server does not permit

- **Status:** still present on main 0bae97d3 (harmless). `crates/aquamarine-server/src/routes/onboarding.rs` `LOOK` lists only `theme`, `font`, `theme_tokens` and `theme_style`, so `accent` in an onboarding look save is dropped. Not confirmed: whether the rebuilt onboarding sends it.
- **What happens:** the server drops `accent` silently (no unpermitted-parameters setting in `config/`), so the accent picked on "Look" is not saved by that step.
- **Cause:** `app/controllers/api/v1/onboardings_controller.rb` permitted list.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 73. Windows trailing backslash when choosing a folder

- **Status:** still present on main 0bae97d3. `clients/app/src/screens/onboarding.tsx` `choose` strips only trailing `/` (`picked.replace(/\/+$/, "")`). Whether the Windows dialog returns a trailing `\` is not confirmed.
- **Cause:** `clients/app/src/screens/onboarding.tsx` `choose` strips only trailing `/`, never `\`.
- **Drafting status:** the stripping read in code; whether the Windows dialog ever returns a trailing `\` not confirmed.
- **Raised by:** [choose a workspace folder](start/choose-a-workspace-folder.md).

## 74. No length limit on profile and workspace names

- **Status:** fixed on main 0bae97d3. a675b1a2: the name fields in `clients/app/src/screens/gate.tsx` have `maxlength={80}` (profile) and `maxlength={100}` (workspace).
- **Cause:** `clients/app/src/screens/gate.tsx` name fields have no `maxlength`; the server allows 80 characters and refuses more.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 75. No sign-out or Back on onboarding step 1

- **Status:** fixed on main 0bae97d3. a675b1a2: `clients/app/src/screens/onboarding.tsx` shows "Sign out" on every step and "Back" where there is a previous step.
- **What happens:** no onboarding step offers "Sign out", and the first step has no "Back".
- **Cause:** `clients/app/src/screens/onboarding.tsx`.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 76. A member sees "Delete workspace" and is refused after confirming

- **Status:** fixed on main 0bae97d3. 37776da7: `clients/app/src/screens/settings.tsx` shows the "Delete workspace" row only inside `<Show when={owner()}>`.
- **Cause:** `clients/app/src/screens/settings.tsx` (about lines 87-105 and 186) shows the button to every member.
- **Drafting status:** not confirmed.
- **Raised by:** [workspaces](start/workspaces.md).

## 77. Smaller settings defects

- **Status:** partly fixed on main 0bae97d3. Fixed: Ask key "Remove" confirms (`settings/ask_key.tsx`), a duplicate invitation reuses the pending one (`routes/members.rs`), and the accent has a control (`preference_fields.js`). Still present: passkey names are limited to 60 characters in the client and 80 on the server (`passkeys.tsx`, `settings_passkeys.rs` `NAME_MAX`), extension sessions are not listed in `devices.tsx` (it lists `device` and `browser` kinds), Connections listens for the return once (`connections.tsx`, `{ once: true }`), and no webhook last status is shown (`settings/webhooks.tsx` has no `last_status`). Not confirmed: whether the tag rename field still keeps refused text.

Each is low and not confirmed.

- The tag rename field keeps the refused text while the list shows the old name (`clients/app/src/screens/settings/tags.tsx`). [Tags](settings/tags.md).
- Passkey names are limited to 60 characters in the client and 80 on the server (`app/models/passkey.rb`). [Passkeys and devices](settings/passkeys-and-devices.md).
- Sessions of kind "extension" are not listed under Devices (`clients/app/src/screens/settings/devices.tsx`). [Passkeys and devices](settings/passkeys-and-devices.md).
- Ask key "Remove" has no confirmation and removes the shared key for every member (`clients/app/src/screens/settings/ask_key.tsx`). [Ask key](settings/ask-key.md).
- Duplicate pending invitations to one address are allowed (`app/models/invitation.rb`). [Members](settings/members.md).
- Connections detect the return from the browser only once (`clients/app/src/screens/settings/connections.tsx`, one-time focus listener). [Connections](settings/connections.md).
- A webhook's last status and delivery time are stored but never shown (`app/jobs/deliver_webhook_job.rb`; `clients/app/src/screens/settings/webhooks.tsx`). [Webhooks](settings/webhooks.md).
- The accent preference has no direct control; only a preset (which resets it to blue) or the Accent colour override changes it. [Theme](settings/theme.md).

## 78. Onboarding stays on "Loading" when its state cannot be read

- **Status:** fixed on main 0bae97d3. a675b1a2 rebuilt onboarding; `clients/app/src/screens/onboarding.tsx` shows the load error with a "Try again" button.
- **Where the user meets it:** onboarding, "Your workday" step, with the server unreachable or refusing.
- **What happens:** the step shows "Loading" with no error, no retry and no way back or out.
- **Cause:** `clients/app/src/screens/onboarding.tsx:127` shows the spinner as the fallback while `workday()` is empty and never sets an error.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 79. A workspace deleted elsewhere leaves the user on it with "Sync failed"

- **Status:** still present on main 0bae97d3. `clients/app/src/store/sync.ts` `fail` handles only an unreachable server and a 401, and the 404 case in the outbox loop treats the answer as a deleted record. No path moves the user off a deleted workspace.
- **Where the user meets it:** another member or device deletes the workspace while this client has it open.
- **What happens:** the client stays on the workspace. Every request answers "not found" and the footer bar shows "Sync failed"; the user is not moved to another workspace or told it was deleted.
- **Cause:** `clients/app/src/store.ts` treats a 404 as a deleted record (about lines 769-771), not as a deleted workspace.
- **Drafting status:** not confirmed.
- **Raised by:** [workspaces](start/workspaces.md).

## 80. Enter during a server check starts a second check

- **Status:** still present on main 0bae97d3. `clients/app/src/screens/gate.tsx` `Setup` `save` has no `busy()` guard and the field uses `onEnter(save)`; only the Continue button is disabled.
- **Where the user meets it:** the server step, pressing Enter again while "Checking" shows.
- **What happens:** the button is disabled during the check, but Enter in the field still calls `save`, so a second check starts.
- **Cause:** `clients/app/src/screens/gate.tsx:28` (`onEnter` runs regardless of the busy state), used at line 69.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [choose a server](start/choose-a-server.md).

## 81. A server with no sign-in method shows an email step that cannot work

- **Status:** still present on main 0bae97d3. `clients/app/src/screens/gate.tsx` `begin` goes to the "email" step whenever GitHub is not the only method, without checking `emailSignIn`.
- **Where the user meets it:** sign-in on a server with neither mail nor GitHub set up.
- **What happens:** the email step shows; sending a code answers "Emailed codes are not set up on this server." and there is nothing else to try.
- **Cause:** `app/controllers/api/v1/sessions_controller.rb:12`; the client shows the email step without checking that mail is set up.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [sign in](start/sign-in.md).

## 82. A sign-in code that was never valid is reported as expired

- **Status:** fixed on main 0bae97d3. ff23b039: `crates/aquamarine-server/src/routes/sessions.rs` answers a wrong code with "That code is not right. Check it and try again." (`Redeemed::Wrong`).
- **What happens:** a mistyped code answers "That code has expired. Request a new one."
- **Cause:** `app/controllers/api/v1/sessions_controller.rb:23` gives the same message whenever no matching code is found.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [sign in](start/sign-in.md).

## 83. The "belongs to another workspace" folder check compares paths only

- **Status:** still present on main 0bae97d3. `clients/app/src/vault.ts` `ownerOf` compares the chosen path with the paths stored on this device for other workspaces.
- **What happens:** the check catches only the same path saved on this device. A folder inside another workspace's folder, or a folder used by another workspace on a different device, is accepted.
- **Cause:** `clients/app/src/vault.ts:217` compares the chosen path with the paths stored on this device.
- **Drafting status:** cause read in code during the start-docs check.
- **Raised by:** [choose a workspace folder](start/choose-a-workspace-folder.md).

## 84. On macOS the palette shortcut never opens the palette from the page editor

- **Status:** fixed on branch `feat/triage-decide-client` (owner decision 2026-12-05). The editor's link command moved to Mod+Shift+K on every platform (`clients/app/src/editor/rich.ts` `handleKeyDown`, `clients/app/src/editor/source.ts` `formatKeymap`), so Cmd+K reaches the shell and opens the palette from the editor. Before: `isPaletteKey` used Cmd+K on macOS and Alt+K elsewhere; `source.ts` bound `Mod-k` to insert a link, and `shell.tsx` returns on `defaultPrevented`. bb2bac0f removed Ctrl/Cmd+P and Ctrl/Cmd+Shift+F, so those no longer open the palette either: on macOS the editor has no keyboard route to the palette.
- **Where the user meets it:** pressing Cmd+K while typing in a note on macOS.
- **What happens:** the editor inserts a link. The palette's only chord on macOS is Cmd+K, so it cannot be opened from the editor by keyboard (Ctrl/Cmd+P and Ctrl/Cmd+Shift+F still work).
- **Cause:** `clients/app/src/screens/palette.tsx:44` uses Cmd+K on macOS; the editor binds `Mod-k` (`clients/app/src/editor/source.ts:28`) and the shell returns early on `defaultPrevented` (`clients/app/src/screens/shell.tsx:200`).
- **Drafting status:** cause read in code.
- **Raised by:** [command palette](shell/command-palette.md).

## 85. The failed-token limit counts only `aqm_` tokens

- **Status:** still present on main 0bae97d3. `crates/aquamarine-server/src/auth.rs` `Throttle` counts failed checks per address only in the `aqm_` branch; a bearer token without that prefix goes to `resume` and a wrong one is never counted or blocked.
- **Where the user meets it:** a script guesses ordinary device tokens against the API.
- **What happens:** the guesses are not limited, while guesses at key tokens are blocked after 20 failures in 10 minutes.
- **Raised by:** found while checking this table against main; no behaviour doc covers it.
- **Decision (owner, 2026-12-05):** left as it is. Plain tokens are 256-bit random, so guessing one is not practical, and counting their failures per address would also refuse valid tokens from a shared address for 10 minutes.

## 86. The docs pages and the OAuth page name "Settings, Devices", which no longer exists

- **Status:** still present on main 0bae97d3. `crates/aquamarine-server/src/routes/mcp_oauth.rs` says "You can sign it out at any time in Settings, Devices." and `routes/docs.rs` names the same place. In the app, Devices is a section of the Account tab (`clients/app/src/screens/settings.tsx`).
- **Where the user meets it:** the page shown after authorising an MCP client, and the API docs pages.
- **What happens:** the user looks for a "Devices" settings page and finds none.
- **Raised by:** found while checking this table against main; no behaviour doc covers it.

## 87. "Tasks from the journal" on the Assistant tab is editable by a member, whose save is refused

- **Status:** still present on main 0bae97d3. `journal_sweep` is a workspace preference (not in `MEMBER_KEYS` in `preferences.rs`), so only owners and admins may change it. `clients/app/src/screens/settings/ai.tsx` renders it as a `PrefRow` outside the `ManagersOnly` area that greys out other workspace settings in `settings.tsx`.
- **Where the user meets it:** a member opens Settings, Assistant and changes "Tasks from the journal".
- **What happens:** the control looks editable, and the server refuses the change.
- **Raised by:** found while checking this table against main; no behaviour doc covers it.

## 88. Edit mode accepts only letters in a callout type and shows footnotes as text

- **Status:** fixed on branch fix/known-issues-2, commit "fix(editor): read every core callout type and show footnotes in edit mode". `clients/app/src/callout.ts` reads a callout header by the core's rule, and `clients/app/src/editor/markdown_doc.ts` has `footnote_ref` and `footnote_def` nodes.
- **Where the user meets it:** a note with `> [!my-note]` or `[^1]` is opened in edit mode.
- **What happens:** `[!my-note]` and `[!faq|meta]` stay plain quotes, and `[^1]` shows as text. Read mode and published pages draw both correctly. The text round-trips unchanged.
- **Raised by:** [page editor](notes/page-editor.md#open-questions-and-verification).

## 89. The drawn graph has no screen-reader text list

- **Status:** fixed on branch fix/known-issues-2. `clients/app/src/screens/link_graph_widget.tsx` `GraphText` lists the drawn nodes as links by side and step, hidden until one of them has focus.
- **Where the user meets it:** a screen-reader user opens the note's link graph in the wide widget or the dialog.
- **What happens:** nodes are announced one at a time, with no plain list of what links to what.
- **Raised by:** [links and backlinks](notes/links-and-backlinks.md#open-questions-and-verification).

## 90. Auto-extend can add 15 minutes twice from two devices

- **Status:** still present on main 0bae97d3. 6283c3f5 runs auto-extend from each device's store (`clients/app/src/store/focus.ts`, `stretchFocus`), and nothing makes the second device skip an extension the first one made.
- **Where the user meets it:** a focus session with auto-extend on, with the app open on two devices.
- **What happens:** each device adds 15 minutes when the time runs out, so one expiry can add 30.
- **Raised by:** [focus sessions](focus/focus-sessions.md#open-questions-and-verification).
