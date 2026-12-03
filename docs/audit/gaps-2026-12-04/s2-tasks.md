# Audit s2: tasks and focus

HEAD 138506f7. Static reading only.

## Fixed since the docs (bug-triage entries that no longer hold)

### Task editor save no longer re-parses an unchanged title (#20 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/tasks/title-parsing.md § Starting, § Open questions; docs/behaviour/tasks/task-editor.md § Modifiers ("Existing task")
- code: clients/app/src/screens/task_editor.tsx:107
- bug-triage: #20
- confidence: high
- detail: `parseNow` returns early when `raw === existing?.title`, so Save on an existing task whose title was not edited does not parse it again. The docs and triage #20 still describe the old re-parse.

### Task editor sends only changed fields (#27 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/tasks/task-editor.md § Finishing step 2 ("Every field is sent"), § Cancel and interrupt "Changed elsewhere", § Open questions
- code: clients/app/src/screens/task_editor.tsx:162-171, 200
- bug-triage: #27
- confidence: high
- detail: `attrs()` diffs `values()` against the `before` snapshot and sends only keys that changed for an existing task; no write at all when nothing changed. The doc's "last write wins over all fields" is stale.

### Dismissing a dirty task editor or project editor now asks "Discard changes?" (#66 part 1 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/task-editor.md § Ending at once, § Cancel and interrupt (Escape, Click outside); docs/behaviour/tasks/projects.md § Ending at once, § Cancel and interrupt; docs/behaviour/tasks/subtasks.md § Cancel and interrupt; docs/behaviour/tasks/recurrence.md § Cancel and interrupt
- code: clients/app/src/screens/task_editor.tsx:47-50; clients/app/src/screens/projects.tsx:131-134; clients/app/src/screens/confirm.tsx:25-39
- bug-triage: #66
- confidence: high
- detail: Both dialogs wrap close in `unsavedGuard`; after any input/change event, Escape or a click outside asks "Discard changes?" with "Discard". The docs say the typed values are lost with no confirmation. Side effect worth noting: typing in the subtask field or ticking a subtask also marks the editor dirty, so dismissing after only saved subtask edits still asks.

### Completing a done repeating task no longer makes a second occurrence (#22 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/tasks/complete-pause-and-reopen.md § Edge cases "Completing twice", § Open questions; docs/behaviour/tasks/recurrence.md § Edge cases, § Open questions
- code: crates/aquamarine-server/src/routes/tasks.rs:705-713
- bug-triage: #22
- confidence: high
- detail: `complete_task` takes a row lock and returns the task unchanged when it is already done, so no second occurrence is spawned.

### Kanban "Done" column and List "Done" group now show done tasks under the default filter (#67 part 2 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/task-views.md § Edge cases ("Done tasks are hidden by default", "Dropping on Kanban's Done with the default filter"), § Open questions
- code: clients/app/src/screens/views.tsx:101-106; clients/app/src/views/task_views.tsx:518
- bug-triage: #67
- confidence: high
- detail: With status "Open", the views in `SHOWS_DONE` (list, kanban, stream) also get the 30 most recently completed tasks that match the rest of the filter, so the Done column/group is filled and a card dropped on Done stays in sight. The Stream half of #67 (undated open tasks shown nowhere) is still true (task_views.tsx:187-188).

### Sidebar Inbox link now takes task drops (#59 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/bug-triage.md #59 (drag-tasks.md already describes the drop as existing)
- code: clients/app/src/task_drop.ts:15; clients/app/src/screens/sidebar.tsx:119-132; clients/app/src/screens/shell.tsx:380
- bug-triage: #59
- confidence: high
- detail: `routeDestination` answers `{ kind: "inbox" }` for the optional "inbox" sidebar item, so the triage entry is out of date.

### Browser-drag bridge clears on dragend (#58 likely fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/drag-tasks.md § Open questions
- code: clients/app/src/dnd.ts:194
- bug-triage: #58
- confidence: medium
- detail: A document-level `dragend` listener ends a bridged task drag whose id is still null, which covers the "drag ends outside the window" case the triage raised. Not run.

### Autoplan writes in one transaction and guards double press (#65 fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/autoplan.md § Cancel and interrupt "Window hidden or closed", § Open questions "a failed run after some tasks were placed"
- code: crates/aquamarine-server/src/routes/tasks.rs:1250-1266; clients/app/src/screens/views.tsx:94-99; clients/app/src/screens/autoplan.tsx:102-107,129
- bug-triage: #65
- confidence: high
- detail: All placements are saved in one `tx` that commits once, so a cut or failed run places nothing rather than some tasks. The Tasks menu entry is disabled while a preview is pending and "Add" is disabled while busy.

## Still present (cite only)

### Stream hides undated open tasks
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/tasks/task-views.md § Open questions
- code: clients/app/src/views/task_views.tsx:187-188
- bug-triage: #67
- confidence: high
- detail: Still true.

### Filter change in the last 400 ms before leaving is lost; project row resets status
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/tasks/task-filters.md § Open questions
- code: clients/app/src/screens/views.tsx:53-61; clients/app/src/screens/projects.tsx:35
- bug-triage: #68
- confidence: high
- detail: `onCleanup(() => clearTimeout(saveTimer))` drops the pending write; `pick` always sets `status: "open"`.

### Deleting the selected project leaves the filter on the dead id
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/tasks/projects.md § Edge cases
- code: clients/app/src/screens/projects.tsx:174-177
- bug-triage: #24
- confidence: high
- detail: `remove` does not touch the filter.

### "Focus length" preference ignored by the client; client also skips "Default task length"
- axis: server-vs-client
- kind: bug
- severity: medium
- doc: docs/behaviour/focus/focus-sessions.md § Starting, § Open questions
- code: clients/app/src/store.ts:25,1746; crates/aquamarine-server/src/routes/focus.rs:295-309
- bug-triage: #17
- confidence: high
- detail: The client always sends `planned_minutes` (falling back to 25), so the server's `focus_minutes` fallback never runs. Extra detail not in #17: for a task with no length the server would use the task's effective length (the "Default task length" preference) before `focus_minutes`, but the client sends 25 instead. The Focus offer card also shows `fmtMinutes(FOCUS_MINUTES)` (focus.tsx:236).

### Auto-extend runs only while Focus is on screen
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/focus/focus-sessions.md § Open questions
- code: clients/app/src/screens/focus.tsx:79-83
- bug-triage: #31
- confidence: high
- detail: Still a screen effect.

### Work days ignored by Autoplan; due date not checked
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/tasks/autoplan.md § Open questions
- code: crates/aquamarine-server/src/routes/tasks.rs:1358-1420, 1512-1530
- bug-triage: #23
- confidence: high
- detail: `plan` and `open_day` read only `work_start`/`work_end`; no `work_days` lookup and no due date check.

### Late completion and monthly drift in recurrence
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/tasks/recurrence.md § Open questions
- code: crates/aquamarine-server/src/routes/tasks.rs:751-754, 803
- bug-triage: #21, #62
- confidence: high
- detail: Base is still `due_on`, else scheduled day, else today; monthly uses `checked_add_months` from the previous due date.

### Reopen shows as inbox until the server answers
- axis: server-vs-client
- kind: bug
- severity: low
- doc: docs/behaviour/tasks/complete-pause-and-reopen.md § Finishing
- code: clients/app/src/store.ts:1226-1230
- bug-triage: #61
- confidence: high
- detail: Optimistic reopen sets `status: "inbox"` whatever the scheduled time. In Kanban the same optimistic patch leaves `board_column` 3, which `kanban()` (task_views.tsx:138) draws in "Backlog" until the server's answer moves it to "Doing".

### Six or more plain lines in a capture create nothing; "tomorrow's" read as a day word
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/tasks/inbox.md § Finishing; docs/behaviour/tasks/title-parsing.md § Edge cases
- code: crates/aquamarine-server/src/routes/captures.rs:398-418, 98
- bug-triage: #19, #63
- confidence: high
- detail: `candidates` still drops plain pastes over five lines; `relative_day` uses `\b` so "tomorrow's" matches.

### Task reordering by drag has no UI
- axis: spec-vs-code
- kind: missing
- severity: low
- doc: docs/behaviour/tasks/drag-tasks.md § Open questions
- code: clients/app/src/screens/tasks.tsx:17-45; crates/aquamarine-server/src/routes/tasks.rs:1129-1199
- bug-triage: #57
- confidence: high
- detail: `reorderTarget` in tasks.tsx has no caller. The server's `/tasks/reorder` also takes a `board_column` for per-column Kanban ordering that no client sends (api.ts:342 supports it, nothing calls it with a column).
- searched: `grep -rn "reorderTarget\|reorderTasks" clients/app/src --include='*.ts' --include='*.tsx'` (only the definition in tasks.tsx, the project bar's own local `reorderTarget`, store.ts and api.ts)

### Scheduled field uses the device clock
- axis: platform-parity
- kind: bug
- severity: low
- doc: docs/behaviour/tasks/task-editor.md § Edge cases
- code: clients/app/src/screens/task_editor.tsx:150, 489-495
- bug-triage: #66
- confidence: high
- detail: `toLocalInput` and `new Date(scheduled())` use the device zone; views use the workspace zone. Same for the sidebar Today drop (task_drop.ts:38-41), the Autoplan dialog times and TaskRow times (autoplan.tsx:108, tasks.tsx:244 call `fmtTime` with no zone).

## New findings

### Ctrl+N opens the journal chat, not the capture dialog
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/tasks/inbox.md § Simple case, § Starting; docs/behaviour/tasks/task-editor.md § Starting ("Ctrl+N opens the capture dialog")
- code: clients/app/src/screens/shell.tsx:248-252, 275-277, 426-427, 496, 512; clients/app/src/screens/tasks.tsx:157-176
- bug-triage: none
- confidence: high
- detail: Ctrl+N (desktop only), the header "Capture" button, the mobile FAB and the palette "Capture" entry all open the capture chat (journal entries in the daily note). The old dialog is now titled "Quick add", is reached from the palette entry "Quick add task" (and `nav.capture`), and still has "Add to inbox". The inbox doc's flow ("Capture" dialog via Ctrl+N, sidebar Capture button) describes neither path correctly, and the chat (STATUS.md 2026-11-20) has no behaviour doc in tasks/.

### Unschedule on a done task reopens it with completed_at kept
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/tasks/task-editor.md § Finishing (button table: "Unschedule" shown when the task has a scheduled time)
- code: clients/app/src/screens/task_editor.tsx:453; crates/aquamarine-server/src/routes/tasks.rs:1070-1074, 319-327; clients/app/src/store.ts:1257-1260
- bug-triage: none
- confidence: high
- detail: The More actions menu shows "Unschedule" for any task with `scheduled_at`, done or not. Both the client patch and the server's `Action::Unschedule` set `status = "inbox"`, so a finished scheduled task becomes open again without a reopen: `completed_at` and `board_column` 3 stay, no reopen webhook, and Kanban draws it in Backlog.

### Fields beyond the basics are hidden behind an "Add" row; labels and placeholders changed
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/task-editor.md § While extended (field table), § Becoming extended; docs/behaviour/tasks/subtasks.md § Starting
- code: clients/app/src/screens/task_editor.tsx:274-295, 431-439, 466-480, 313-316, 352-356, 404-428, 480
- bug-triage: none
- confidence: high
- detail: Subtasks, Tags, Repeat, Page, Links, Location and Category appear only once they hold a value or are picked from the "Add" row. Placeholders are "Notes", "Subtask", "Tags", "Category", "Location" (doc: "Add notes", "Add a subtask", "Add tags", ...). Priority options read "No priority", "Low", "Medium", "High". Pause, Resume, Unschedule and Delete sit in a "More actions" menu; Done/Reopen and Focus are icon buttons.

### Removing a subtask in the editor now asks first
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/subtasks.md § While extended ("x" button ... with no confirmation)
- code: clients/app/src/screens/task_editor.tsx:230-233
- bug-triage: none
- confidence: high
- detail: `removeSubtask` asks "Delete “<title>”?" before deleting.

### Task list screen is named "Lists" and sits on Ctrl+3
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/tasks/task-views.md § Starting ("Ctrl+2"), and "Tasks" throughout tasks/*.md
- code: clients/app/src/screens/shell.tsx:82-87; clients/app/src/screens/routes.ts:13; clients/app/src/screens/views.tsx:112
- bug-triage: none
- confidence: high
- detail: The sidebar, route names and header say "Lists"; NAV order is Today, Calendar, Lists, Notes, so Ctrl+2 opens Calendar. The filter toggle's title is "Filters", not "Filter".

### Filter has an eighth part, "Made by"
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/tasks/task-filters.md § Summary ("seven parts"), § Finishing ("The server keeps only the seven known parts")
- code: clients/app/src/views/task_filters.tsx:375-384, 412, 448; crates/aquamarine-server/src/preferences.rs:27-37
- bug-triage: none
- confidence: high
- detail: A "Made by" drop-down ("Made by anyone" / "Made by agents") keeps tasks with `created_by`. The server keeps `made_by` in `task_filter`, and "Clear" and the count include it.

### Task cards show journal-source and agent chips
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/tasks/task-views.md § Finishing (card contents)
- code: clients/app/src/views/task_views.tsx:328-330, 486-491; clients/app/src/screens/views.tsx:162-163
- bug-triage: none
- confidence: high
- detail: A task made from a daily-note entry shows a "Journal · <day>" chip that opens the entry; a task made by an agent token shows a chip with the agent's name. Neither is in the card description.

### Tasks header menu has a "Routines" entry
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/tasks/task-views.md § Starting
- code: clients/app/src/screens/views.tsx:120-124
- bug-triage: none
- confidence: high
- detail: The overflow menu holds "New task", "Autoplan" and "Routines"; the doc names only the first two (in task-editor.md and autoplan.md).

### Project editor title is "Project", not "Edit project"
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/tasks/projects.md § Starting
- code: clients/app/src/screens/projects.tsx:181
- bug-triage: none
- confidence: high
- detail: An existing project's dialog title is "Project".

### Deleting a project does not log the task changes
- axis: server-vs-client
- kind: bug
- severity: low
- doc: docs/behaviour/tasks/projects.md § Finishing ("every task that was in it shows no project at once")
- code: crates/aquamarine-server/src/routes/projects.rs:362-372; clients/app/src/store.ts:638-660
- bug-triage: none
- confidence: high
- detail: The server clears `project_id` with a bare UPDATE and logs only the Project deletion. Other devices drop the project but keep the dead `project_id` on its tasks until a full reload; the cards look right (no chip, Grid "No project"), but the records are stale and no `task.updated` fires.

### TaskRow flag says "High priority" for medium tasks
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/tasks/task-views.md § Finishing ("!" medium, "!!" high)
- code: clients/app/src/screens/tasks.tsx:263
- bug-triage: none
- confidence: high
- detail: Task rows (Today, search, tag screen, widgets) show one "!" labelled "High priority" for priority 2 and 3 alike, while view cards use "!" and "!!".

### Focus screen labels and card text differ from the doc
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/focus/focus-sessions.md § Simple case, § While extended, § Finishing
- code: clients/app/src/screens/focus.tsx:239, 250-251, 279, 295-303, 339, 355-356
- bug-triage: none
- confidence: high
- detail: Buttons read "Done" and "Done now" (doc: "Complete", "Complete now"). The running card's chips are the project (if any) and the total length; there is no "Task"/"Focus"/"Overdue"/"Auto-extend" chip. The offer card has no "Scheduled now" line and reads "Focus without a task" when nothing is scheduled. The finished card reads "<Done|Paused|Stopped> after <clock>" instead of "Done" plus "<time> in total". STATUS.md also lists "Complete, Complete now".

### STATUS claim: "+" on each column, group, day and cell
- axis: status-claim
- kind: partial
- severity: low
- doc: STATUS.md:154-155
- code: clients/app/src/views/task_views.tsx:112, 130, 190, 192, 247-250, 291-293
- bug-triage: none
- confidence: high
- detail: No "+" on List's "Overdue" and "Done" groups, Stream's "Missed" and "Completed" columns, or any Calendar day (Calendar days add on a click on empty space only). Skyline and Workload columns do have "+". This matches the behaviour docs; only STATUS overstates it. The other STATUS claims checked hold: nine views (task_views.tsx:13-19); every view reaches the filter bar through the header toggle or the pane's "Filters" toggle (views.tsx:117,130-138); the Tasks tab uses `task_filter` and panes keep their own (views.tsx:51,63-71); the editor fields and `POST /api/v1/parse` exist (captures.rs:44).

### captures.rs header says webhooks are not ported
- axis: server-vs-client
- kind: differs
- severity: low
- doc: docs/server-routes.md:227 (says `task.created` is sent)
- code: crates/aquamarine-server/src/routes/captures.rs:1-4, 509-511
- bug-triage: none
- confidence: medium
- detail: The module comment says capture webhooks "are not ported yet", but `run` calls `changes.save` and `events.send`, which go through `webhooks.rs`. Only the code comment is stale.

## Coverage

Read fully: docs/behaviour/tasks/*.md (all 11), docs/behaviour/focus/focus-sessions.md; clients/app/src/views/task_views.tsx, views/task_filters.tsx, screens/views.tsx, screens/tasks.tsx, screens/task_editor.tsx, screens/projects.tsx, screens/autoplan.tsx, screens/focus.tsx, task_drop.ts, todo_lines.ts, merged_routes.ts; store.ts task/project/focus/capture writes and change-feed `apply` (lines 590-700, 955-990, 1150-1280, 1600-1660, 1700-1760); server routes captures.rs (parse, candidates, run), tasks.rs (validate, before_save, complete/reopen/spawn, act, reorder, autoplan, plan, Busy, open_day), projects.rs (validate, assign, destroy, archive, reorder), focus.rs create.

Skimmed: dnd.ts (drag core and bridge), capture.ts (header only; the chat is outside this area), shared_fields.tsx (not opened beyond imports), shell.tsx (NAV, key handling, palette entries), sidebar.tsx drop target, routes.ts, preferences.rs task_filter keys, views.rs (only to confirm it holds /changes, /today, /search, /report, not task views). docs/behaviour/foundations/ not read beyond the links used by the task docs.

Not checked: task list widget specifics (widgets.tsx:427), the Today screen's Autoplan and task rows, the extension and MCP task tools.
