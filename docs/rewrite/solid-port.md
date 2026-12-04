# Porting Slint-only work to the Solid client

The Slint client stopped on 2026-11-15. These fixes and features exist only in
the Slint client or in aquamarine-core and still need porting to clients/app.
From a read-only audit on 2026-11-15; each Solid gap was checked at the line
given. Tick an item when it ships.

## Correctness and privacy

- [x] Load every note, not the first 200: page `/pages?archived=1&offset=n` (core store/sync.rs:1059-1087; Solid api.ts:202, store.ts:418)
- [x] Conflict copies keep the base body, copy only when the server body differs from both, and rebase the queued edit (core sync.rs:379-398,638-673; Solid store.ts:847-860)
- [x] Encrypt page and event text in the saved copy and the outbox for encrypted workspaces (core store/mod.rs:1067-1094; Solid store.ts:1704-1717)
- [x] Keep the session token in the system keychain on desktop (app keychain.rs; Solid store.ts:186)
- [x] Markdown export built on the device for encrypted workspaces (app settings/data.rs; Solid settings/export.tsx:13)
- [x] Saving a task with an unchanged title does not parse it again (app task_editor/mod.rs:422-449; Solid task_editor.tsx:101-112,176)
- [x] The task editor sends only changed fields (app task_editor/values.rs:152-175; Solid task_editor.tsx:139-157,180)
- [x] Unsent writes survive switching workspace and signing out. Signing out asks first and names the count, from Settings and from the gate's sign-out buttons (`confirmLeave` in `screens/confirm.tsx`, `e0bfb129`). A 401 and a workspace switch keep them too: the outbox is stored in IndexedDB and sent when the person opens the workspace again (`ed60b93b`, `4b11e578`; `store.ts` `holdWrites`, `chooseWorkspace`). The original wording was "warn with the count"; the code keeps the writes, which is stronger.
- [x] Workspace folder carries renames, deletes and moves into the app (core workspace_folder/mod.rs:61-103; Solid vault.ts:337-345,415-428,657)
- [x] Web sign-out also ends the browser cookie session with `DELETE /session` (Solid store.ts:342-352)
- [x] An emptied number preference saves nothing; values clamp to min/max (app fields/preference.rs:141-158; Solid preference_control.tsx:65)

## Features

- [x] Renaming a note rewrites `[[Old title]]` links, skipping code, aliases and locked notes (core links.rs:401-470; Solid page_tree.tsx:72)
- [x] Import preview before writing (core workspace_folder/import.rs:153,246; Solid settings/import.tsx:42-100, store.ts:1447)
- [x] Conflict-copy notice on the note with a button that opens the copy (app screens/page.rs:580-605; core notes.rs:71; Solid pages.tsx:349-356, store.ts:1849)
- [x] Inbox screen: open tasks by due date, overdue highlight, Done today with reopen (app screens/tasks.rs:103-165). Shipped, then merged into the Lists screen as the Inbox chip (`05badb44`). There is no Inbox route and no "Done today" section; Lists shows recent done tasks under Done.
- [x] Quick capture ignores Enter during IME composition
- [x] Quick capture parse preview (app capture.rs:66-155; Solid screens/tasks.tsx:110-140)
- [x] Routine widget shows each step's minutes (app workspace/widgets.rs:345-366; Solid screens/widgets.tsx:305-319)
- [x] Onboarding shows an error with Retry, and Back and Sign out on every step (app onboarding.rs:93-110,214-235; Solid onboarding.tsx:48,127)
- [x] Projects screen with progress cards, project page and archived projects (app screens/projects.rs). Shipped, then merged into the Lists screen as its project chip row (`05badb44`). There is no Projects route.
- [x] Tag screen renames and deletes the tag (app screens/tag.rs:238-310; Solid tag.tsx:32-45)
- [x] Calendars dialog with Sync now on the calendar screen (app screens/calendar/mod.rs:93,152)
- [x] Web OAuth and MCP sign-ins return to the settings tab; boot flash messages show as toasts
