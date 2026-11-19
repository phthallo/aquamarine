# Bug triage

Every suspected defect found while drafting or verifying, merged by root cause. Severity: **high** loses work, traps the user, or affects every feature; **medium** is wrong but recoverable; **low** is cosmetic. Decision: `fix` or `product call`. Nothing here has been confirmed against the running product yet. **Status** says whether the cause was read in the code during the consistency pass ("cause read in code") or only reported by a drafting agent ("not confirmed").

## Summary

| # | Title | Severity | Decision |
|---|---|---|---|
| 1 | Switching workspace discards queued writes | high | fix |
| 2 | Renaming a locked note is refused | medium | fix |
| 3 | Editor save undoes a rename made in the tree | medium | fix |
| 4 | Rename field has no length limit | low | fix |
| 5 | Escape in a rename field may commit on desktop engines | medium | fix if confirmed |
| 6 | Renaming does not update links to the old title | medium | product call |
| 7 | The app loads at most 200 notes | high | fix |
| 8 | A change from another device is overwritten with no conflict copy | high | fix |
| 9 | A conflict copy is made when only metadata changed elsewhere | medium | fix |
| 10 | A second conflict copy after a failed send | medium | fix |
| 11 | Web app sign-out leaves the browser signed in | medium | fix |
| 12 | A passkey cannot be added | medium | fix |
| 13 | No role checks on workspace settings; the admin role cannot be given | medium | product call |
| 14 | Preferences are shared by every member | medium | product call |
| 15 | Settings that do nothing | medium | product call |
| 16 | Routine reminders never fire | medium | product call |
| 17 | The "Focus length" preference is ignored | medium | fix |
| 18 | Tag rename and delete leave the old tag in text | medium | product call |
| 19 | Six or more plain lines in a capture create nothing | medium | fix |
| 20 | Saving an existing task parses its title again | medium | fix |
| 21 | A late completion makes an already overdue occurrence | medium | product call |
| 22 | Completing a done repeating task makes another occurrence | medium | fix |
| 23 | Autoplan ignores work days, the filter and due dates | medium | product call |
| 24 | Deleting the selected project empties the views | medium | fix |
| 25 | Workspace folder deletes, renames and new directories are not carried into the app | medium | fix |
| 26 | Weekly email for a Sunday-start week is nearly empty | medium | fix if confirmed |
| 27 | Task editor save overwrites fields changed on another device | medium | product call |
| 28 | Daily report email: label, hour and recipients | low | fix |
| 29 | A refused key drops a whole folded preference write; an emptied number sends 0 | low | fix |
| 30 | Applying or importing a theme overwrites custom CSS | low | fix |
| 31 | Auto-extend runs only while the Focus screen is open | low | fix |
| 32 | Capture submits on Enter during IME composition | low | fix |
| 33 | Encryption settings copy says titles stay readable | low | fix |
| 34 | Browser extension "Open Aquamarine" link has no route | low | fix |
| 35 | Webhook addresses are not checked for private networks | low | fix |
| 36 | Encrypting an extension collection does not send the outbox first | low | fix |
| 37 | Search may match a locked note by its empty title | low | fix if confirmed |
| 38 | Applied AI actions cannot be undone from AI history | low | product call |
| 39 | Ask answers from unrelated pages when nothing matches | low | product call |
| 40 | Devices creates only full-access tokens | low | product call |
| 41 | Browser extension: stale badge, silent failures, 401 handling, partial sync | low | fix |
| 42 | The sign-in link signs in on a plain GET | low | fix if confirmed |
| 43 | Routine reminder notification ignores the run | low | fix if confirmed |
| 44 | The two page trees overwrite each other's expanded state | low | fix |
| 45 | Pages cannot be ordered by hand | low | product call |
| 46 | Archived pages cannot be erased | low | product call |
| 47 | A refused create removes the typed text | low | fix |
| 48 | "Sync failed" stays after a successful refresh | low | fix |
| 49 | Notification kinds that are never created | low | fix |
| 50 | Routine pace line counts optional steps | low | fix |
| 51 | Archive dialogs close when the write fails | low | fix |
| 52 | Template placeholders: replaced in any duplicate, two clocks | low | fix |
| 53 | Duplicate daily notes; the folder lookup matches a note | low | fix |
| 54 | Import counts, skipped files, partial encrypted import, lost attachments | low | fix |
| 55 | Custom domains: CNAME for bare domains, rows do not refresh | low | fix |
| 56 | Reference labels go stale after a rename | low | product call |
| 57 | Task reordering by drag has no UI | low | product call |
| 58 | The browser-drag bridge may not clear | low | fix if confirmed |
| 59 | The sidebar has no Inbox drop, though the code comment says so | low | fix |
| 60 | Capture drops a heading line; an offline multi-line capture shows as one task | low | fix |
| 61 | Reopening a repeating task keeps its new occurrence; a reopened task shows as inbox briefly | low | fix |
| 62 | Monthly recurrence drifts to the 28th | low | fix |
| 63 | A day word is read inside a longer word | low | fix |
| 64 | Subtasks: a refused add stays listed; subtasks are not carried to the next occurrence | low | fix |
| 65 | Autoplan: double press, partial failure not shown | low | fix |
| 66 | Task editor: no warning on dismiss; Scheduled uses the device time zone | low | fix if confirmed |
| 67 | Stream hides undated open tasks; Kanban Done column empty by default | low | product call |
| 68 | Task filter: a change just before leaving is lost; the project row resets the status | low | fix |
| 69 | Project keywords are not unique | low | fix |
| 70 | Sign-in code field shows a numeric keyboard | low | fix |
| 71 | Server address accepts http while the message says https | low | product call |
| 72 | Onboarding sends `accent`, which the server does not permit | low | fix if confirmed |
| 73 | Windows trailing backslash when choosing a folder | low | fix if confirmed |
| 74 | No length limit on profile and workspace names | low | fix |
| 75 | No sign-out or Back on onboarding step 1 | low | fix |
| 76 | A member sees "Delete workspace" and is refused after confirming | low | fix |
| 77 | Smaller settings defects | low | fix |
| 78 | Onboarding stays on "Loading" when its state cannot be read | medium | fix |
| 79 | A workspace deleted elsewhere leaves the user on it with "Sync failed" | medium | fix |
| 80 | Enter during a server check starts a second check | low | fix |
| 81 | A server with no sign-in method shows an email step that cannot work | low | fix |
| 82 | A sign-in code that was never valid is reported as expired | low | fix |
| 83 | The "belongs to another workspace" folder check compares paths only | low | fix |
| 84 | On macOS the palette shortcut never opens the palette from the page editor | low | fix |

## 1. Switching workspace discards queued writes

- **Where the user meets it:** they make changes offline (or while writes are waiting), then switch workspace from the sidebar switcher, Settings, or the palette. Deleting a workspace and signing out do the same; the sign-out confirmation does not mention waiting writes, and the "Sign out" buttons on the profile, workspace and workspace folder gates skip the confirmation altogether (`clients/app/src/screens/gate.tsx` Profile and Workspaces; `clients/app/src/screens/onboarding.tsx` WorkspaceFolder).
- **What happens:** every queued write for the old workspace is dropped. The changes are gone from this device and never reach the server. No warning.
- **Expected:** the old workspace's writes are kept and sent, or the user is warned with the number of waiting writes before switching or signing out.
- **Reproduction:** go offline; rename a page; switch workspace; switch back and go online. The rename is gone.
- **Cause:** `clients/app/src/store.ts` `clearRecords()` empties `outbox`; it is called from `chooseWorkspace` (used by `switchWorkspace` and by `createWorkspace`, so making a new workspace from the shell drops the queue too), `deleteWorkspace` and `dropSession`.
- **Note:** discarding on a 401 is covered by a kept test ("a 401 on a write signs out and forgets the workspace data") and may be intended; switching is not.
- **Raised by:** [records and sync](foundations/records-and-sync.md#open-questions-and-verification), [rename a page](notes/rename-a-page.md#cancel-and-interrupt), [sign out](start/sign-out.md), [workspaces](start/workspaces.md), [profile and onboarding](start/profile-and-onboarding.md), [choose a workspace folder](start/choose-a-workspace-folder.md).

## 2. Renaming a locked note is refused

- **Where the user meets it:** in an encrypted workspace, on a device without the key, they rename a note from the tree or the editor title.
- **What happens:** the new title shows, then the server refuses the write; the title reverts and an error note shows.
- **Expected:** either rename works (the code comment in the editor says it does), or Rename is unavailable on locked notes.
- **Cause:** `clients/app/src/sealing.ts` seals title and body together; a title-only update needs the body, which this device cannot open. `clients/app/src/screens/pages.tsx` save comment "A note this device cannot decrypt can still be renamed."
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [locked records](encryption/locked-records.md), [page editor](notes/page-editor.md) (the editor still offers a title field on a locked note).

## 3. Editor save undoes a rename made in the tree

- **Where the user meets it:** a note is open in the editor with unsaved typing ("Editing") or saving; the user renames it in the tree.
- **What happens:** the editor does not take the new title while editing, and its next save sends its own title, putting the old one back.
- **Expected:** the rename survives.
- **Cause:** `clients/app/src/screens/pages.tsx` applies outside title changes only when not "Editing" or saving, and its save sends `title` with the body.
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [page editor](notes/page-editor.md#open-questions-and-verification).

## 4. Rename field has no length limit

- **Where the user meets it:** renaming a page to more than 200 characters.
- **What happens:** the title shows, the server refuses it, the title reverts and the typed text is lost.
- **Expected:** the field stops at 200 characters, or says so before committing.
- **Cause:** `clients/app/src/screens/page_tree.tsx` rename input has no `maxlength`; `app/models/page.rb` validates 200.
- **Raised by:** [rename a page](notes/rename-a-page.md#edge-cases).

## 5. Escape in a rename field may commit on desktop engines

- **Where the user meets it:** pressing Escape in the tree's rename field after typing.
- **What happens:** expected to discard. If the engine reports focus leaving as the field is removed, the blur handler commits the text instead.
- **Cause:** `clients/app/src/screens/page_tree.tsx` Escape removes the field; `onBlur` commits.
- **Status:** unconfirmed; P1 verification row on each desktop engine.
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [actions and input](foundations/actions-and-input.md#open-questions-and-verification).

## 6. Renaming does not update links to the old title

- **Where the user meets it:** renaming a note that other notes link to with `[[Old title]]`.
- **What happens:** those links point at a missing page; the renamed note loses them as backlinks.
- **Expected:** a product decision: rewrite links (as Obsidian offers), add the old title as an alias, or leave as is.
- **Raised by:** [rename a page](notes/rename-a-page.md#edge-cases).

## 7. The app loads at most 200 notes

- **Where the user meets it:** a workspace with more than 200 notes, archived ones included.
- **What happens:** the page list returns every folder and section but only the 200 most recently edited notes. Older notes are missing from the tree, from link resolution (a link to one opens a new empty note) and from backlinks, until they are edited. Archived notes count against the 200.
- **Expected:** every note is reachable; the client pages through the list.
- **Cause:** `app/controllers/api/v1/pages_controller.rb:12-14` (`scope.notes.recent.limit(200)`); `clients/app/src/api.ts:202` asks once, with archived pages.
- **Status:** cause read in code.
- **Raised by:** [page tree](notes/page-tree.md), [links and backlinks](notes/links-and-backlinks.md), [delete and restore a page](notes/delete-and-restore-a-page.md).

## 8. A change from another device is overwritten with no conflict copy

- **Where the user meets it:** a note is open and dirty while a body change from another device arrives through the change feed.
- **What happens:** the feed replaces this device's copy and its "updated" time, so the next save is based on the newer time and overwrites the other device's body with no conflict copy.
- **Cause:** `clients/app/src/store.ts:847-856` (the check compares `updated_at` with the saved base), `rebase` near line 962.
- **Status:** not confirmed.
- **Raised by:** [conflict copies](notes/conflict-copies.md#open-questions-and-verification).

## 9. A conflict copy is made when only metadata changed elsewhere

- **What happens:** another device changes only a note's title, tags, folder or favorite mark; this device then sends a body edit. Its "updated" time differs and the bodies differ, so a copy of an unchanged body is made. Nothing is lost; the user gets a stray note.
- **Cause:** `clients/app/src/store.ts:850-852` compares `current.updated_at` with `entry.base`, not the body this device started from.
- **Status:** cause read in code.
- **Raised by:** [conflict copies](notes/conflict-copies.md#open-questions-and-verification).

## 10. A second conflict copy after a failed send

- **What happens:** the copy is created, then the body update fails as unreachable. The write stays queued and the retry runs the check again, making a second copy with the same title.
- **Cause:** `clients/app/src/store.ts:851-856`: the copy and the update are two separate calls inside one outbox entry.
- **Status:** cause read in code.
- **Raised by:** [conflict copies](notes/conflict-copies.md#open-questions-and-verification).

## 11. Web app sign-out leaves the browser signed in

- **Where the user meets it:** signing out of the web app, then reloading.
- **What happens:** sign-out ends only the device token. The browser's sign-in cookie stays, so the reload issues a new token and the user is signed in again. The reload also clears the sidebar data kept in browser storage.
- **Cause:** `app/controllers/api/v1/sessions_controller.rb:69-72` destroys the token's session only; `app/controllers/app_controller.rb:32` makes a "Web app" token for the cookie's identity on every load; `clients/app/src/store.ts:342` `signOut`.
- **Status:** cause read in code.
- **Raised by:** [sign out](start/sign-out.md).

## 12. A passkey cannot be added

- **Where the user meets it:** Settings, Passkeys, "Open in browser".
- **What happens:** the browser opens `/<workspace id>/settings/passkeys`, which has no route. The client's own registration call is never used.
- **Cause:** `clients/app/src/screens/settings/passkeys.tsx:43`; `config/routes.rb:51-55` (the workspace scope has only `/`, `start` and `app`); `registerPasskey` in `clients/app/src/api.ts:332` has no caller.
- **Status:** cause read in code. Reported as high; filed as medium because sign-in by email and GitHub still works.
- **Raised by:** [passkeys and devices](settings/passkeys-and-devices.md).

## 13. No role checks on workspace settings; the admin role cannot be given

- **What happens:** any member can add and remove webhooks, API tokens, connections and the Ask key, and change every preference for the whole workspace. The list can show "admin", but nothing sets that role.
- **Cause:** no role check in `app/controllers/api/v1/settings/webhooks_controller.rb`, `devices_controller.rb`, `connections_controller.rb`, `asks_controller.rb` or `app/controllers/api/v1/me_controller.rb`; only `members_controller.rb:2` checks. `app/models/membership.rb:5` defines `admin`.
- **Status:** cause read in code.
- **Raised by:** [webhooks](settings/webhooks.md), [connections](settings/connections.md), [members](settings/members.md), [preferences](settings/preferences.md).

## 14. Preferences are shared by every member

- **What happens:** theme, layout, click settings and every other preference are stored on the workspace. One member's change, including tabs and panes, reaches every member.
- **Cause:** `db/schema.rb:20` (`accounts.preferences`); `app/models/account/preferences.rb`.
- **Status:** cause read in code.
- **Raised by:** [preferences](settings/preferences.md).

## 15. Settings that do nothing

- **What happens:** "Break length", "Show the inbox count on Today until it is empty" and "Halfway cue during routine steps" are saved and shown, and the routine editor's "Halfway cue" and "Sound" are saved per routine, but nothing reads any of them.
- **Cause:** `app/models/account/preferences.rb:32,34,38`; `clients/app/src/preference_fields.js:51,53,62`; `clients/app/src/screens/routines.tsx:209-210`.
- **Status:** cause read in code (no reader found by search).
- **Raised by:** [preferences](settings/preferences.md), [inbox](tasks/inbox.md), [routines](routines/routines.md), [routine runs](routines/routine-runs.md).

## 16. Routine reminders never fire

- **What happens:** the "Routine reminders" preference is on by default, but no reminder is sent for a routine saved in the app.
- **Cause:** the editor sends `finish_by: null` on every save (`clients/app/src/screens/routines.tsx:159`); `app/jobs/routine_reminder_job.rb:9` only handles routines with a `finish_by`.
- **Status:** cause read in code.
- **Raised by:** [routines](routines/routines.md), [notifications](shell/notifications.md).

## 17. The "Focus length" preference is ignored

- **What happens:** a focus session with no calendar block and no task length always plans 25 minutes.
- **Cause:** `FOCUS_MINUTES = 25` in `clients/app/src/store.ts:20`, used at line 1485; the server fallback that reads the preference (`app/controllers/api/v1/focus_sessions_controller.rb:17`) never runs.
- **Status:** cause read in code.
- **Raised by:** [focus sessions](focus/focus-sessions.md).

## 18. Tag rename and delete leave the old tag in text

- **What happens:** renaming or deleting a tag changes only the tag record. Note bodies and task titles keep `#old`, and the next save of such a note adds the old tag back.
- **Cause:** `app/controllers/api/v1/settings/tags_controller.rb:7-16`; `app/models/page.rb` about lines 227-232 (tags read from the body); `clients/app/src/store.ts:479`.
- **Status:** controller read in code; the recreate path not confirmed.
- **Raised by:** [tags](settings/tags.md).

## 19. Six or more plain lines in a capture create nothing

- **What happens:** a capture of six or more lines without bullets creates no task. The temporary inbox entry disappears and no message shows.
- **Cause:** `app/models/capture.rb:22-24`: unbulleted lines are used only when there are five or fewer.
- **Status:** cause read in code.
- **Raised by:** [inbox](tasks/inbox.md), [title parsing](tasks/title-parsing.md), [quick capture](shell/quick-capture.md).

## 20. Saving an existing task parses its title again

- **What happens:** saving a task whose title holds a day word or length ("Monday meeting notes") replaces its due date or length, even when the user changed only the notes.
- **Cause:** `clients/app/src/screens/task_editor.tsx:176` calls `parseNow`, and the parsed state starts empty (line 81), so the saved title is always parsed again.
- **Status:** cause read in code.
- **Raised by:** [task editor](tasks/task-editor.md), [title parsing](tasks/title-parsing.md).

## 21. A late completion makes an already overdue occurrence

- **What happens:** the next occurrence counts from the old due date, so a weekly task completed two weeks late is due a week ago.
- **Cause:** `app/models/task.rb:141` (`base = due_on || scheduled_at || today`).
- **Status:** cause read in code.
- **Raised by:** [recurrence](tasks/recurrence.md).

## 22. Completing a done repeating task makes another occurrence

- **What happens:** two devices, or a stale card, complete the same repeating task; each completion makes a next occurrence.
- **Cause:** `app/models/task.rb` `complete!` (about line 72) spawns without checking the task was open; `app/controllers/api/v1/tasks_controller.rb:34-38`.
- **Status:** cause read in code.
- **Raised by:** [complete, pause and reopen](tasks/complete-pause-and-reopen.md), [recurrence](tasks/recurrence.md).

## 23. Autoplan ignores work days, the filter and due dates

- **What happens:** tasks are planned on days outside "Work days", without regard to the Tasks filter, and possibly after they are due.
- **Cause:** `app/models/planner.rb:15-25` walks every day in range; `Account#work_day?` exists but the planner does not call it.
- **Status:** cause read in code (work days); filter and due date not confirmed.
- **Raised by:** [autoplan](tasks/autoplan.md).

## 24. Deleting the selected project empties the views

- **What happens:** after deleting the project the filter is on, every view is empty with no hint; the filter keeps the dead project id.
- **Cause:** `clients/app/src/screens/projects.tsx:169-173` (`remove`) does not clear the filter.
- **Status:** not confirmed.
- **Raised by:** [projects](tasks/projects.md).

## 25. Workspace folder deletes, renames and new directories are not carried into the app

- **What happens:** deleting a note's file leaves the note in the app, and the file is not written again until the note changes. Renaming or moving a file makes a new note and leaves the old one. Notes in a new directory become top-level pages with no folder.
- **Cause:** `clients/app/src/vault.ts` `mirror` and `put` (about lines 80-100 and 337-345; `put` skips an unchanged hash), `pull` (about 517-530), `parentFor` (about 565).
- **Status:** not confirmed.
- **Raised by:** [workspace folder](workspace-folder/workspace-folder.md).

## 26. Weekly email for a Sunday-start week is nearly empty

- **What happens:** the weekly email goes out on Sunday at 18:00. With "Week starts" on Sunday it reports the week that began that day.
- **Cause:** `app/jobs/weekly_report_job.rb:7`; week bounds in `app/models/week.rb`.
- **Status:** sending time read in code; the week chosen not confirmed.
- **Raised by:** [week report](today/week-report.md).

## 27. Task editor save overwrites fields changed on another device

- **What happens:** save sends every field, so changing the due date on one device undoes a priority change made on another since the dialog opened.
- **Cause:** `clients/app/src/screens/task_editor.tsx` save sends `attrs()` whole.
- **Status:** not confirmed.
- **Raised by:** [task editor](tasks/task-editor.md).

## 28. Daily report email: label, hour and recipients

- **What happens:** the setting reads "Email tomorrow's plan at the end of the workday", but the email lists today's done tasks and open items. It is sent in the hour of "End", so 17:30 sends at 17:00. Both report emails go to every member, with no way to opt out.
- **Cause:** `clients/app/src/preference_fields.js` (and the browser extension's copy); `app/views/report_mailer/daily.text.erb`; `app/jobs/daily_report_job.rb:8` (`now.hour == work_end.to_i`); `app/jobs/weekly_report_job.rb:8` (`account.users.each`).
- **Status:** hour and recipients read in code; label not confirmed.
- **Raised by:** [preferences](settings/preferences.md), [email](external/email.md), [extension sign-in and options](browser-extension/extension-sign-in-and-options.md).

## 29. A refused key drops a whole folded preference write; an emptied number sends 0

- **Cause:** `app/controllers/api/v1/me_controller.rb`; `clients/app/src/store.ts:1444`; `clients/app/src/screens/preference_control.tsx`.
- **Status:** not confirmed.
- **Raised by:** [preferences](settings/preferences.md).

## 30. Applying or importing a theme overwrites custom CSS

- **What happens:** custom CSS is replaced, even by an empty value, with no prompt.
- **Cause:** `clients/app/src/theme.ts` `snapshotPrefs`; `clients/app/src/screens/settings/theme.tsx`.
- **Status:** not confirmed.
- **Raised by:** [theme](settings/theme.md).

## 31. Auto-extend runs only while the Focus screen is open

- **Cause:** `clients/app/src/screens/focus.tsx:78-82`. With the screen closed, a session with auto-extend on runs past its end.
- **Status:** not confirmed.
- **Raised by:** [focus sessions](focus/focus-sessions.md).

## 32. Capture submits on Enter during IME composition

- **Cause:** `clients/app/src/screens/tasks.tsx`, `CaptureDialog` (about line 129), no `isComposing` check.
- **Status:** not confirmed.
- **Raised by:** [quick capture](shell/quick-capture.md).

## 33. Encryption settings copy says titles stay readable

- **What happens:** the pages row says "titles stay readable to the server", but titles are sealed with the body.
- **Cause:** `clients/app/src/screens/settings/account_key.tsx:13`; `clients/app/src/sealing.ts`.
- **Status:** cause read in code.
- **Raised by:** [account key](encryption/account-key.md).

## 34. Browser extension "Open Aquamarine" link has no route

- **Cause:** `clients/extension/popup.js` (about line 52) builds `<server>/<workspace id>/today`; `config/routes.rb:51-55` has only `/`, `start` and `app` under the workspace.
- **Status:** cause read in code.
- **Raised by:** [capture from the browser](browser-extension/capture-from-the-browser.md).

## 35. Webhook addresses are not checked for private networks

- **Cause:** `app/models/webhook.rb` accepts any http(s) address, so a webhook can reach a service on the server's own network.
- **Status:** not confirmed.
- **Raised by:** [webhooks](settings/webhooks.md).

## 36. Encrypting an extension collection does not send the outbox first

- **Cause:** `clients/app/src/screens/settings/collection_encryption.tsx` against `account_key.tsx`: core collections flush the outbox before encrypting, extension collections do not.
- **Status:** not confirmed.
- **Raised by:** [encrypt a collection](encryption/encrypt-a-collection.md).

## 37. Search may match a locked note by its empty title

- **Cause:** `clients/app/src/store.ts` local search.
- **Status:** not confirmed.
- **Raised by:** [locked records](encryption/locked-records.md).

## 38. Applied AI actions cannot be undone from AI history

- **Cause:** Undo exists only in the live AI bar (`clients/app/src/screens/ai_bar.tsx`; `clients/app/src/api.ts:354-409` `applyAiAction`), not in `clients/app/src/screens/settings/ai_history.tsx`.
- **Status:** not confirmed.
- **Raised by:** [AI history](ai/ai-history.md), [proposed actions](ai/proposed-actions.md).

## 39. Ask answers from unrelated pages when nothing matches

- **Cause:** `app/models/note_query.rb` falls back to the most recent pages.
- **Status:** not confirmed.
- **Raised by:** [ask](search/ask.md).

## 40. Devices creates only full-access tokens

- **What happens:** Settings, Devices posts only a name; the API and MCP docs tell the user to give a token only the scopes it needs.
- **Cause:** `clients/app/src/screens/settings/devices.tsx`; `createDevice` in `clients/app/src/api.ts:316`; `app/views/docs/mcp.html.erb`.
- **Status:** not confirmed.
- **Raised by:** [API tokens](external/api-tokens.md).

## 41. Browser extension: stale badge, silent failures, 401 handling, partial sync

- **What happens:** the badge is not refreshed after a popup Add, "Save this page" or tick; a failed menu or Alt+Shift+A capture shows only a red "!"; a 401 keeps the token and only shows "Token rejected. Check Settings > Devices"; sync ignores the change feed's `more` flag (limit 500). Offline captures are dropped.
- **Cause:** `clients/extension/popup.js`, `clients/extension/background.js` (`captureFromTab`, `sync`), `clients/extension/api.js`.
- **Status:** not confirmed.
- **Raised by:** [capture from the browser](browser-extension/capture-from-the-browser.md), [extension sign-in and options](browser-extension/extension-sign-in-and-options.md).

## 42. The sign-in link signs in on a plain GET

- **What happens:** a mail scanner that opens the link can use up the single-use code.
- **Cause:** `app/controllers/sessions/magic_links_controller.rb` `show`.
- **Status:** not confirmed.
- **Raised by:** [email](external/email.md).

## 43. Routine reminder notification ignores the run

- **Cause:** the link is `/<id>/routines/<rid>/runs/new` (`app/jobs/routine_reminder_job.rb`); `follow()` in `clients/app/src/screens/notifications.tsx` matches `routines/<id>` and opens the routine.
- **Status:** not confirmed.
- **Raised by:** [email](external/email.md), [notifications](shell/notifications.md).

## 44. The two page trees overwrite each other's expanded state

- **Cause:** the sidebar tree and the Pages screen tree each save their whole open and closed set on every toggle (`clients/app/src/screens/page_tree.tsx:45-58`).
- **Status:** not confirmed.
- **Raised by:** [page tree](notes/page-tree.md).

## 45. Pages cannot be ordered by hand

- **Cause:** the server stores a position, but the client never sets it, so rows are in title order (`clients/app/src/store.ts` `movePage`).
- **Status:** not confirmed.
- **Raised by:** [move a page](notes/move-a-page.md).

## 46. Archived pages cannot be erased

- **What happens:** the Archived list has no "Delete forever".
- **Status:** not confirmed.
- **Raised by:** [delete and restore a page](notes/delete-and-restore-a-page.md).

## 47. A refused create removes the typed text

- **What happens:** a note, folder or section the server refuses disappears with the user's text; only an error note shows.
- **Status:** not confirmed.
- **Raised by:** [create a page](notes/create-a-page.md).

## 48. "Sync failed" stays after a successful refresh

- **Cause:** a refused write sets the error; `refresh` does not clear it, only a later incremental sync does (`clients/app/src/store.ts` `refresh` and `fail`).
- **Status:** not confirmed.
- **Raised by:** [sync status](shell/sync-status.md).

## 49. Notification kinds that are never created

- **Cause:** `task_due`, `daily_report` and `weekly_report` are accepted (`app/models/notification.rb:5`) but nothing creates them.
- **Status:** not confirmed.
- **Raised by:** [notifications](shell/notifications.md).

## 50. Routine pace line counts optional steps

- **Cause:** `clients/app/src/screens/routines.tsx:298` counts optional steps; `app/models/routine_run.rb` `predicted_finish_at` leaves them out, so the two disagree.
- **Status:** not confirmed.
- **Raised by:** [routine runs](routines/routine-runs.md).

## 51. Archive dialogs close when the write fails

- **What happens:** the routine editor and the project editor close on Archive even when the server refuses it; the item stays in the list with no sign why. Project Archive also asks nothing.
- **Cause:** `clients/app/src/screens/routines.tsx:170-173`; `clients/app/src/screens/projects.tsx:164-167`.
- **Status:** not confirmed.
- **Raised by:** [routines](routines/routines.md), [projects](tasks/projects.md).

## 52. Template placeholders: replaced in any duplicate, two clocks

- **What happens:** `{{date}}` and `{{title}}` are replaced in every duplicated note, not only templates, including inside code. The server fills `{{date}}` in the workspace time zone; the encrypted path uses the device clock.
- **Cause:** `app/models/page.rb:212` `rendered_body`; `app/controllers/api/v1/pages_controller.rb` duplicate; `clients/app/src/store.ts:87` `renderTemplate`.
- **Status:** not confirmed.
- **Raised by:** [templates](notes/templates.md).

## 53. Duplicate daily notes; the folder lookup matches a note

- **What happens:** two devices or two quick clicks can each make today's note. On the device path, a top-level note titled "Daily notes" is taken as the folder.
- **Cause:** `app/models/page.rb:85` `daily_note` finds then creates with no lock; `clients/app/src/store.ts` `makeDailyPage` (about line 1279) accepts any top-level page that is not a section.
- **Status:** folder lookup read in code; the duplicate race not confirmed.
- **Raised by:** [daily note](notes/daily-note.md).

## 54. Import counts, skipped files, partial encrypted import, lost attachments

- **What happens:** an unchanged note counts as "updated"; files that are not valid UTF-8 are skipped with no count or message; a refusal part way through an encrypted import leaves a partial import (the server path is all or nothing); export writes only `.md` files and import ignores everything else.
- **Cause:** `app/models/vault_import.rb:44-48`; `clients/app/src/vault_import.ts` (about line 36); `clients/app/src/store.ts` `importNotes` (about 1289-1336).
- **Status:** not confirmed.
- **Raised by:** [import and export](notes/import-and-export.md).

## 55. Custom domains: CNAME for bare domains, rows do not refresh

- **What happens:** the DNS table always shows a CNAME row, which does not work for a bare domain (the guide says to use an A record). A domain verified in the background shows "Waiting for DNS" until "Check now" or reopening Settings.
- **Cause:** `app/controllers/api/v1/serializer.rb:21`; `clients/app/src/screens/settings/domains.tsx`.
- **Status:** not confirmed.
- **Raised by:** [custom domains](notes/custom-domains.md).

## 56. Reference labels go stale after a rename

- **What happens:** renaming a referenced task, person or record leaves the old label in note bodies, the workspace folder and published pages; only the app's pill shows the new name.
- **Cause:** `clients/app/src/references.ts`, `clients/app/src/screens/pages.tsx`.
- **Status:** not confirmed.
- **Raised by:** [references and mentions](notes/references-and-mentions.md).

## 57. Task reordering by drag has no UI

- **Cause:** `reorderTarget` in `clients/app/src/screens/tasks.tsx:22-40` and `reorderTasks` in `clients/app/src/store.ts` have no caller in a screen.
- **Status:** not confirmed.
- **Raised by:** [drag tasks](tasks/drag-tasks.md).

## 58. The browser-drag bridge may not clear

- **What happens:** if a task card's browser drag ends outside the window, later drops may still act as a task drag.
- **Cause:** `clients/app/src/dnd.ts:178-194` `bridgeTaskDrag`.
- **Status:** not confirmed.
- **Raised by:** [drag tasks](tasks/drag-tasks.md).

## 59. The sidebar has no Inbox drop, though the code comment says so

- **Cause:** `routeDestination` in `clients/app/src/task_drop.ts` accepts only "Today"; a comment in `clients/app/src/screens/sidebar.tsx` mentions Inbox.
- **Status:** not confirmed.
- **Raised by:** [drag tasks](tasks/drag-tasks.md).

## 60. Capture drops a heading line; an offline multi-line capture shows as one task

- **Cause:** `app/models/capture.rb:23` keeps only bulleted lines when there are any; `clients/app/src/store.ts:999-1003` shows the whole text as one title until the server splits it.
- **Status:** heading drop read in code; offline display not confirmed.
- **Raised by:** [inbox](tasks/inbox.md).

## 61. Reopening a repeating task keeps its new occurrence; a reopened task shows as inbox briefly

- **Cause:** `app/models/task.rb` `reopen!` (about line 79) does not remove the occurrence made on completion; `clients/app/src/store.ts:1027-1031` counts a reopened scheduled task as inbox until the server answers.
- **Status:** `reopen!` read in code; the inbox flash not confirmed.
- **Raised by:** [complete, pause and reopen](tasks/complete-pause-and-reopen.md).

## 62. Monthly recurrence drifts to the 28th

- **What happens:** Jan 31, then Feb 28, then Mar 28.
- **Cause:** `app/models/task.rb:62`.
- **Status:** not confirmed.
- **Raised by:** [recurrence](tasks/recurrence.md).

## 63. A day word is read inside a longer word

- **What happens:** "Review tomorrow's plan" becomes "Review 's plan", due tomorrow.
- **Cause:** day-word matching in `app/models/capture_parser.rb`.
- **Status:** not confirmed.
- **Raised by:** [title parsing](tasks/title-parsing.md).

## 64. Subtasks: a refused add stays listed; subtasks are not carried to the next occurrence

- **Cause:** `clients/app/src/screens/task_editor.tsx:188-199`; `app/models/task.rb:140-148` creates the next occurrence without subtasks.
- **Status:** occurrence read in code; refused add not confirmed.
- **Raised by:** [subtasks](tasks/subtasks.md).

## 65. Autoplan: double press, partial failure not shown

- **What happens:** the button is not disabled while planning, so two presses send two requests. A run that fails after placing some tasks shows the error, not what was placed.
- **Status:** not confirmed.
- **Raised by:** [autoplan](tasks/autoplan.md).

## 66. Task editor: no warning on dismiss; Scheduled uses the device time zone

- **What happens:** Escape or a click outside discards typed text without asking. "Scheduled" uses the device's time zone while views use the workspace's.
- **Status:** not confirmed.
- **Raised by:** [task editor](tasks/task-editor.md).

## 67. Stream hides undated open tasks; Kanban Done column empty by default

- **What happens:** an open task with no day is in neither "Missed" nor "Upcoming". A card dropped on Kanban's Done column vanishes under the default filter.
- **Cause:** `clients/app/src/views/task_views.tsx`.
- **Status:** not confirmed.
- **Raised by:** [task views](tasks/task-views.md).

## 68. Task filter: a change just before leaving is lost; the project row resets the status

- **What happens:** leaving the screen within 400 ms of a filter change cancels the save. Choosing a project chip while the status is "Done" or "All" sets it back to "Open".
- **Status:** not confirmed.
- **Raised by:** [task filters](tasks/task-filters.md).

## 69. Project keywords are not unique

- **What happens:** a second project with the same keyword can never be reached by "#keyword".
- **Status:** not confirmed.
- **Raised by:** [projects](tasks/projects.md).

## 70. Sign-in code field shows a numeric keyboard

- **Cause:** `inputMode="numeric"` in `clients/app/src/screens/gate.tsx` (code step), while codes are 8 letters and digits (`app/models/magic_link.rb`).
- **Status:** not confirmed.
- **Raised by:** [sign in](start/sign-in.md).

## 71. Server address accepts http while the message says https

- **Cause:** `clients/app/src/screens/gate.tsx` Setup save (about line 49). May be intended for local development.
- **Status:** not confirmed.
- **Raised by:** [choose a server](start/choose-a-server.md).

## 72. Onboarding sends `accent`, which the server does not permit

- **What happens:** the server drops `accent` silently (no unpermitted-parameters setting in `config/`), so the accent picked on "Look" is not saved by that step.
- **Cause:** `app/controllers/api/v1/onboardings_controller.rb` permitted list.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 73. Windows trailing backslash when choosing a folder

- **Cause:** `clients/app/src/screens/onboarding.tsx` `choose` strips only trailing `/`, never `\`.
- **Status:** the stripping read in code; whether the Windows dialog ever returns a trailing `\` not confirmed.
- **Raised by:** [choose a workspace folder](start/choose-a-workspace-folder.md).

## 74. No length limit on profile and workspace names

- **Cause:** `clients/app/src/screens/gate.tsx` name fields have no `maxlength`; the server allows 80 characters and refuses more.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 75. No sign-out or Back on onboarding step 1

- **What happens:** no onboarding step offers "Sign out", and the first step has no "Back".
- **Cause:** `clients/app/src/screens/onboarding.tsx`.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 76. A member sees "Delete workspace" and is refused after confirming

- **Cause:** `clients/app/src/screens/settings.tsx` (about lines 87-105 and 186) shows the button to every member.
- **Status:** not confirmed.
- **Raised by:** [workspaces](start/workspaces.md).

## 77. Smaller settings defects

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

- **Where the user meets it:** onboarding, "Your workday" step, with the server unreachable or refusing.
- **What happens:** the step shows "Loading" with no error, no retry and no way back or out.
- **Cause:** `clients/app/src/screens/onboarding.tsx:127` shows the spinner as the fallback while `workday()` is empty and never sets an error.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [profile and onboarding](start/profile-and-onboarding.md).

## 79. A workspace deleted elsewhere leaves the user on it with "Sync failed"

- **Where the user meets it:** another member or device deletes the workspace while this client has it open.
- **What happens:** the client stays on the workspace. Every request answers "not found" and the footer bar shows "Sync failed"; the user is not moved to another workspace or told it was deleted.
- **Cause:** `clients/app/src/store.ts` treats a 404 as a deleted record (about lines 769-771), not as a deleted workspace.
- **Status:** not confirmed.
- **Raised by:** [workspaces](start/workspaces.md).

## 80. Enter during a server check starts a second check

- **Where the user meets it:** the server step, pressing Enter again while "Checking" shows.
- **What happens:** the button is disabled during the check, but Enter in the field still calls `save`, so a second check starts.
- **Cause:** `clients/app/src/screens/gate.tsx:28` (`onEnter` runs regardless of the busy state), used at line 69.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [choose a server](start/choose-a-server.md).

## 81. A server with no sign-in method shows an email step that cannot work

- **Where the user meets it:** sign-in on a server with neither mail nor GitHub set up.
- **What happens:** the email step shows; sending a code answers "Emailed codes are not set up on this server." and there is nothing else to try.
- **Cause:** `app/controllers/api/v1/sessions_controller.rb:12`; the client shows the email step without checking that mail is set up.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [sign in](start/sign-in.md).

## 82. A sign-in code that was never valid is reported as expired

- **What happens:** a mistyped code answers "That code has expired. Request a new one."
- **Cause:** `app/controllers/api/v1/sessions_controller.rb:23` gives the same message whenever no matching code is found.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [sign in](start/sign-in.md).

## 83. The "belongs to another workspace" folder check compares paths only

- **What happens:** the check catches only the same path saved on this device. A folder inside another workspace's folder, or a folder used by another workspace on a different device, is accepted.
- **Cause:** `clients/app/src/vault.ts:217` compares the chosen path with the paths stored on this device.
- **Status:** cause read in code during the start-docs check.
- **Raised by:** [choose a workspace folder](start/choose-a-workspace-folder.md).

## 84. On macOS the palette shortcut never opens the palette from the page editor

- **Where the user meets it:** pressing Cmd+K while typing in a note on macOS.
- **What happens:** the editor inserts a link. The palette's only chord on macOS is Cmd+K, so it cannot be opened from the editor by keyboard (Ctrl/Cmd+P and Ctrl/Cmd+Shift+F still work).
- **Cause:** `clients/app/src/screens/palette.tsx:44` uses Cmd+K on macOS; the editor binds `Mod-k` (`clients/app/src/editor/source.ts:28`) and the shell returns early on `defaultPrevented` (`clients/app/src/screens/shell.tsx:200`).
- **Status:** cause read in code.
- **Raised by:** [command palette](shell/command-palette.md).
