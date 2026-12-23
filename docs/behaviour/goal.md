# Goal

The standing instructions for whoever drafts or revises a document in this folder.

## The task

Write one document per feature in [README.md](README.md)'s structure, on the skeleton in the README, describing what the user sees and what happens at every step, including when they stop halfway or are interrupted. Draft from the code and tests. Do not run or change the product while drafting; verification is a separate pass ([verification/README.md](verification/README.md)).

## Source

- Repository: `/home/phthallo/Documents/aquamarine`, branch `main`, commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`. Documents drafted against the earlier Rails commit `ba92538` are being revised to this commit; a footer citing it is checked, one citing `ba92538` may be stale. Read only; never modify the source.
- To run it: `cargo run -p aquamarine-server` after `cd clients/app && pnpm install && pnpm build`. The web app is at `/<workspace id>/app` on the server's address. The desktop app: `cd clients/app && pnpm install && pnpm tauri dev`. See the repository README for details.

## Reading order

1. [README.md](README.md): scope, the four decisions, the skeleton, where things live in the source.
2. [glossary.md](glossary.md): every word you may use.
3. The pilot, [notes/rename-a-page.md](notes/rename-a-page.md): the depth and tone to copy.
4. The foundation that owns your feature's mechanics: [actions and input](foundations/actions-and-input.md), [records and sync](foundations/records-and-sync.md), [navigation](foundations/navigation.md).
5. "Established facts" and "Who owns which state" below.
6. Existing project documents: [STATUS.md](../../STATUS.md) (feature inventory and known residuals), [privacy model](../privacy-model.md), [publishing](../publishing.md), [extensions](../extensions/guide.md) ([api](../extensions/api.md), [components](../extensions/components.md)), [kit spec](../rewrite/kit-spec.md) (shortcuts §5), [test purge](../rewrite/test-purge.md) (kept tests by behaviour group).
7. The source: the screen file for the feature in `clients/app/src/screens/`, then `store.ts` for its writes, then the server model and controller, then the kept tests that cover it.

## Writing rules

- Describe the experience, not the code: "the field stays open until the server answers", not "the mutation sets isPending".
- Technical detail only in `> Technical note:` block quotes, and only when the mechanism changes what the user would expect.
- Sentence case headings. Direct and concrete. No hedging, no marketing, no invented terms or metaphors, no em-dash asides, no summary closers.
- Say surprising behaviour plainly, with the reason if the code gives one. If it looks like a bug, say "Looks like a bug:" in Open questions and add it to [bug-triage.md](bug-triage.md). Do not smooth it over.
- Link to the document that owns a fact instead of restating it. Foundations own thresholds, timings and definitions.
- Use the glossary's words. A word not in the glossary is a bug: add it there, or use the existing term.
- Quote UI text exactly, in double quotes, as the code has it.
- When code and tests do not settle a behaviour, write what they do settle, add the rest to Open questions with "Not confirmed.", and move on. Never guess, never block.
- Every Cancel and interrupt table has the eleven rows in the README's order; every "Interactions with other systems" section has the thirteen concerns in the README's order.
- List the kept tests that cover the behaviour (test file and exact name) in Open questions and verification. Every kept test in the test purge must be listed by exactly one owning document.
- Never modify the source repo. When committing, use `docs: add <path>` or `docs: revise <path>`, with no attribution lines.

## Established facts

These are settled by the foundations. Downstream documents link to them and must not contradict them.

### Input ([actions and input](foundations/actions-and-input.md))

1. Drag threshold: 5 px. A press on a close button, text field or text area never starts a drag. Escape or a pointer cancel ends a drag with nothing moved. The click after a drag is ignored. Exception: task cards in the task views use the browser's own drag, with the browser's threshold ([drag tasks](tasks/drag-tasks.md)).
2. Double-click window: the "Double-click speed" preference, default 225 ms, range 150 to 800 ms. With "Double-click opens in a new tab" on (off by default), a plain left click on something that opens waits out the window, then opens in the current tab; a second click on the same target opens a new tab instead. With it off, clicks open at once and double clicks are free for the feature.
3. Clicks with Ctrl, Cmd, Shift or Alt, keyboard activation, and clicks in menus, dialogs, list boxes or editable text open at once.
4. Single-letter shortcuts and list keys act only when no text field, menu or dialog has the keyboard. List keys: Up/Down or K/J move, Home/End jump, Enter opens, Space or X checks off a task, F starts focus on it, Escape leaves the list.
5. The palette opens with Alt+K on Linux and Windows, Cmd+K on macOS. Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F no longer open it. The full shortcut table is owned by the [kit spec](../rewrite/kit-spec.md) §5.
6. Menu items run after the menu has closed and returned focus, or after 400 ms if it never reports closing.
7. Status notes: 2.5 s; errors and warnings 6 s; with a button such as Undo 8 s. One at a time; a new note replaces the old. A failure without a message shows "That didn't work. Try again."
8. Confirmations: the action's button focused, plus Cancel; Escape and clicking outside mean Cancel.

### Records and sync ([records and sync](foundations/records-and-sync.md))

9. Every write is applied on this device at once, queued in the outbox, and sent one at a time, oldest first. The outbox (kept in IndexedDB) and this device's copy of the records survive restarts.
10. Server unreachable: sending stops, the write stays queued; status "Offline, N changes waiting", in the footer bar at once and under the phone's title after 4 seconds.
11. Refused (any error other than unreachable or 401): the write is dropped, the record reverts to the server's version (a note, task or capture created here stays as a draft to fix and send again, or discard), an error note shows the server's message, later writes still go.
12. A record with a write waiting keeps this device's version against the change feed and refreshes. An older answer never undoes a newer local edit.
13. Only edits of note bodies and task notes sent from the outbox are checked for conflicts. Task notes changed on both sides are merged, and where both changed the same text the task keeps both versions. For a note body: if the note on the server was updated in any way since this device read it (the check compares its updated time) and the server's body differs from the body being sent, the server's body becomes a new top-level note "<title> (conflict copy)" and this device's body goes on the original. Everything else is last write wins.
14. Sync every 30 s and when the window becomes visible; sync sends the outbox, then reads the change feed. A copy older than 24 h is refetched in full on start; the feed is kept 90 days. The last 12 calendar ranges are kept for offline use.
15. Sign-out and a 401 forget the token and records on this device. The outbox is kept, under server, workspace and person, and goes out when the same person opens the same workspace again; so does switching workspace. Only deleting a workspace discards its outbox, without warning (suspected bug).
16. A 403 "locked" refusal (encryption turned on elsewhere) reloads keys and retries the write once.
17. Preference writes fold into the one still waiting and are laid over the server's values until sent.
18. Not queued (they wait for the server): sign-in, onboarding steps, workspace create and delete, publishing, extension records, routine run actions (start, resume, Done, Skip, Later, Stop), autoplan, title parsing, and settings forms that call the server directly.

### Navigation ([navigation](foundations/navigation.md))

19. Gate order: server, sign-in, profile, workspace, workspace folder (desktop only), onboarding, app.
20. Ctrl/Cmd+1 to 4 on the desktop app and Alt+1 to 4 on the web app: Today, Calendar, Lists, Notes. Unknown routes open Today. Old routes `inbox`, `projects`, `report`, `notifications` open their replacements.
21. Ctrl+T and "+" open a new tab on the start page; Ctrl+W, ×, middle click or Delete close a tab; closing the only tab leaves Today; Ctrl+Tab and Ctrl+Shift+Tab cycle and wrap. Opening a task list with a filter, when an open tab has the same route and a filter with the same keys, retargets that tab to the new filter and switches to it.
22. The layout (tabs, active tab, panes) is the `layout` preference, saved 400 ms after the last change and synced. The layout belongs to the member and syncs to that member's other devices only (look, click and sidebar preferences are per member too; work hours and the like are workspace-wide). A layout from another device replaces this one only when this device has no unsaved change and no divider drag in progress.
23. Leaving a screen closes it: text only on screen is lost; the page editor saves first; a never-typed-in new note is discarded.
24. Narrow window: under 768 px wide; the sidebar is a drawer; panes are shown one at a time, picked with a switcher in the top bar.

### Notes ([rename a page](notes/rename-a-page.md) and the source)

25. Page kinds: note, canvas, folder, section. Sections stay at the top level; folders never sit under a note; nothing sits under a canvas; a page is never its own ancestor. Deleting a folder or section moves what it held up a level.
26. Page title at most 200 characters (server). The client does not limit it.
27. In an encrypted workspace, a page's title and body are sealed together; a title-only change sends the body too, and fails on a note this device cannot open.
28. Wikilinks resolve by title or alias. Renaming a note, from the tree or from the editor title, rewrites the links in other notes to the new title; notes that are locked or cannot be loaded, and every note when the new title has `]`, `|` or `#`, are skipped with a status note.
29. Daily notes are found by their ISO date title anywhere in the tree (any active note that is not a template); a new one is made in the "Daily notes" folder, and the "Daily note" template fills it.
30. Workspace folder file names come from the title with `\ / : * ? " < > |` replaced by `-`; a file moves when its title or parent changes. Sections have no folder on disk.

## Who owns which state in the notes area

Notes are the hardest area: one record (the page) is shown and changed by the tree, the editor, the workspace folder, publishing, links, encryption and sync at the same time. Each state below is described in full only in its owning document; every other document links there.

| State | Where it lives | Owning document |
|---|---|---|
| Which folders and sections are expanded | This device only, per browser or app; sections open by default, folders closed | notes/page-tree |
| The tree's rename field | Per tree (sidebar and Notes screen separately) | notes/rename-a-page |
| A drag of a page or folder; nesting rules | During the drag; rules on server and client | notes/move-a-page |
| A new note before its first save; blank-note discard; new folder or section titles | The open editor or tree | notes/create-a-page |
| Archived state, the Archived list, restore, the take-down confirmation | The page record | notes/delete-and-restore-a-page |
| Icon, favorite, duplicate | The page record | notes/page-actions |
| Editor mode (read, edit, source); save state ("Editing", "Saving", "Saved", "Not saved"); the 800 ms autosave; title edits in the editor; external changes applied to an open editor | The open editor, per tab or widget | notes/page-editor |
| Frontmatter properties (tags, aliases, other fields) | The page body | notes/page-properties |
| Link targets, backlinks, missing links | Derived from bodies, titles and aliases on this device | notes/links-and-backlinks |
| References to tasks, people and extension records | The page body | notes/references-and-mentions |
| Today's daily note, the "Daily notes" folder, the "Daily note" template | Found by title | notes/daily-note |
| Template flag and placeholders | The page record | notes/templates |
| Conflict copies as the user meets them | New page records | notes/conflict-copies (mechanism: foundations/records-and-sync) |
| Publication: not published, published, changes not published, expired, taken down; slug, password, display settings | The publication record on the server | notes/publishing |
| Publishing domains | Server | notes/custom-domains |
| Files, file names, edits made on disk | The workspace folder and its index | workspace-folder/workspace-folder |
| Locked notes (no key on this device) | Derived from encryption state | encryption/locked-records |
| Queued writes, refusals, the change feed | The outbox | foundations/records-and-sync |

Rules that follow from the table:

- The page editor owns every interaction with a note that is open. Tree documents describe the effect on an open editor in one line and link to the page editor.
- Anything that changes a title (rename, editor title, workspace folder file rename, import, AI, MCP) links to notes/rename-a-page for its effect on links, files, publishing and daily notes, rather than restating it.
- Encryption effects on any note action link to encryption/locked-records for what the user sees and to the [privacy model](../privacy-model.md) for what the server can see.

## Order of work

1. Done: scaffold, pilot (notes/rename-a-page), foundations, notes-area ownership.
2. The rest of the notes area, in this order: page-tree, page-editor, create-a-page, move-a-page, delete-and-restore-a-page, conflict-copies, links-and-backlinks, page-properties, daily-note, templates, page-actions, references-and-mentions, publishing, custom-domains, import-and-export; then workspace-folder and encryption.
3. Start and shell; then tasks, calendar, today, routines, focus; then search and AI; settings; extensions; browser extension; external.
4. Consistency pass over every document (words, owners, links, rows, coverage table).
5. Verification checklists, one per area, then runs.
6. Bug triage merged by root cause.

Mark each document `drafted` in the README coverage table when its draft is complete.
