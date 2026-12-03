# Gaps and feature differences, 2026-12-04

Rechecked against main at `f374a4c1` (after the `feat/personal-extension` merge). The first pass read `138506f7`, which turned out to be 117 commits behind main. Every item in this summary was checked again on `f374a4c1`. Items that main had already fixed are in "Fixed on main since the first pass" below, with the commit for each.

Scope: `crates/`, `clients/app` (with `src-tauri`), `clients/extension` and `community/`. They were checked against `docs/behaviour`, `STATUS.md`, `docs/behaviour/bug-triage.md`, `docs/server-routes.md`, `docs/extensions` and `docs/rewrite`.

Method: static reading only. Nothing was built, run or rendered. Eight agents each covered one area and wrote one file in this folder. The route diff was done by script. Every finding below marked **(checked)** was confirmed on `f374a4c1` by opening the cited code by hand. The rest come from the area files and were matched only against the list of commits since `138506f7`.

**The area files still describe `138506f7`.** Their line numbers are from that commit, and some of their findings are fixed on main. Use this summary and `docs/rewrite/audit-fixes-2026-12-04.md` for what is still open. The area files hold 228 findings: 2 high, 72 medium and 154 low. By kind: 85 stale doc, 52 differs, 43 bug, 30 undocumented, 11 partial and 7 missing. Some bugs appear in more than one file. The route diff in m0-routes.md is not counted.

The behaviour docs were drafted from the Rails-era commit `ba92538`. Most "stale doc" findings come from that.

Of the 25 items this summary listed in its first version, 9 are fixed or no longer apply on main, and 16 are still open.

## Files

| File | Area |
|---|---|
| [m0-routes.md](m0-routes.md) | Server routes against client calls, MCP tools |
| [s1-notes.md](s1-notes.md) | Notes, editor, Markdown, publishing |
| [s2-tasks.md](s2-tasks.md) | Tasks, views, capture, focus |
| [s3-settings.md](s3-settings.md) | Settings, preferences, search, workspace folder |
| [s4-shell.md](s4-shell.md) | Shell, sign-in, onboarding, shortcuts, notifications |
| [s5-ai-crypto-cal.md](s5-ai-crypto-cal.md) | AI, encryption, calendar, Today, routines |
| [s6-ext-external.md](s6-ext-external.md) | Extensions, integrations, MCP, browser extension |
| [p1-parity.md](p1-parity.md) | Desktop, web and browser extension compared (table at top) |
| [p2-status.md](p2-status.md) | STATUS.md claims, all 84 bug-triage rows, owner questions, unmerged branch |

## Must fix

1. **(checked)** An encrypted calendar event's title is sent to the server in plain text. The event editor sends it to `POST /parse` while the person types and again on save, and never checks whether events are encrypted. `clients/app/src/screens/calendar.tsx:679-683,743`. Fix: skip parsing when calendar events are encrypted, as the task path does for encrypted notes.
2. **(checked)** Capture chat sends its text to the AI run in plain text in an encrypted workspace. The server keeps it in `ai_runs.prompt` and `redact_ai_history` (`crates/aquamarine-server/src/routes/extension_encryptions.rs:918`) does not clear that column. There is no opt-in like the one note suggestions ask for. `clients/app/src/capture.ts:194`. Fix: ask first, or skip AI capture when notes are encrypted, and clear `prompt` and `context` in the redaction.
3. **(checked)** "Open workspace folder" always fails in the desktop app. `open_workspace_folder` is missing from `COMMANDS` in `clients/app/src-tauri/build.rs:5-27` and from `capabilities/`, so Tauri refuses the call made at `clients/app/src/platform.ts:97`. Fix: add it to both lists.

## Should fix: bugs

1. **(checked)** The reading view rewrites `==text==` and `[[links]]` inside code blocks and code spans. `clients/app/src/markdown.ts:82-94` runs line by line and does not track code fences. Published pages are not affected.
2. **(checked)** "Unschedule" shows on done tasks. It sets the status to inbox and keeps `completed_at`. `clients/app/src/screens/task_editor.tsx:458`, `crates/aquamarine-server/src/routes/tasks.rs:1081-1090`.
3. **(checked)** Notifications are shared by the whole workspace. There is one `read_at` per row and no member column, so a read by one member is a read for all. `crates/aquamarine-server/migrations/20261114110000_create_baseline.sql`, `CREATE TABLE notifications`.
4. **(checked)** A monthly repeat drifts: `tasks.rs:815` adds one month to the last date, so a task on the 31st moves to the 28th in February and stays there.
5. **(checked)** Word count's "Count every note" saves the total and opens Settings without showing it. `community/word-count/main.js:28-35`.

The area files list more. Two still look open on main and were not rechecked by hand: a folder watcher that fails without an error (`clients/app/src/platform.ts:87`), and extension updates or disables that the server refused but the client applied anyway.

## Should fix: client and server disagree

1. **(checked)** Most shortcuts work only in the desktop app (Ctrl+N, Ctrl+1 to 4, T, W, Tab, P), because `desktopKeys` is the same as `inTauri` (`clients/app/src/platform.ts:13`). The docs say they work everywhere.
2. **(checked)** After sign-out or a 401, the web app shows the client's own sign-in screen: `screenFor` returns `"signin"` on every platform (`clients/app/src/app.tsx:15`). A sign-in there does not survive a reload.
3. **(checked)** The desktop app has no passkey sign-in. Only the server's HTML sign-in page offers one (`crates/aquamarine-server/src/routes/sign_in.rs`). `clients/app/src/screens/gate.tsx` has no passkey option.
4. **(checked)** Enabling or uninstalling an extension needs a manager on the server (`crates/aquamarine-server/src/routes/extensions.rs:259,339`). The Extensions tab shows the buttons to every member. Webhooks, connections and the Ask key are now shown read-only to members (`clients/app/src/screens/settings.tsx:53-61`).
5. Webhook URLs are checked for private addresses only when a webhook is delivered, not when it is saved (#35, `crates/aquamarine-server/src/routes/settings_webhooks.rs:97-101`).

## Should fix: features that are missing or half built

1. Of the 31 owner decisions from 2026-11-11 that the first pass found open (`docs/behaviour/owner-questions.md`, p2-status.md § 4), 8 are now built on main. The other 23 are listed in Phase 8 of the fix plan. **(checked)** Two examples: the old palette shortcuts are still bound at `clients/app/src/screens/shell.tsx:277-280`, and the sidebar order, hidden links and width are still kept on the device (`clients/app/src/screens/sidebar.tsx:53,201`).
2. **(checked)** Typing `[[` in the note editor opens no title picker. No `[[` trigger was found in `clients/app/src/editor/` or `screens/page_editors.tsx`.
3. **(checked)** The app and published pages render different Markdown. `markdown.ts` is unchanged since the first pass. In the app, `%% comments %%` show, footnotes are not rendered, callout types are limited to `[a-z]+` (`markdown.ts:14`), and `![[image.png]]` makes a new note. STATUS.md says all of these work. The syntax table is in s1-notes.md.
4. Renaming a note from the editor title does not rewrite links to it. Only the tree's rename does (`clients/app/src/screens/page_tree.tsx:25-45`).
5. **(checked)** The starter page says "Press ? anywhere for the keyboard shortcuts" (`crates/aquamarine-server/src/routes/onboarding.rs:404`), but nothing is bound to `?`.

## Should fix: documents

- 85 stale-doc findings, written against `138506f7`. Commit `f4ab1202` has since updated the task docs for capture, repeat and autoplan. The worst remaining docs:
  - The four extension docs and `reference-picker.md` describe the Slint client.
  - `quick-capture.md` and `inbox.md` describe the old Ctrl+N dialog.
  - The Today docs describe the card dashboard.
  - `workspace-folder.md` says renames and deletes are not carried into the app (#25 is fixed).
  - The settings docs predate the condensed tabs (`a94fd3d0`, `c62a95c0`) and per-member preferences (`ec01e524`).
  - `privacy-model.md` still cites Rails paths. It has no rows for suggestion decisions, AI comments, `source_anchor`, `created_by` or the Personal extension's summary route, and does not list the two plain-text AI paths above.
- `bug-triage.md`: the first pass found 19 rows fixed, 9 partly fixed and 4 that were never bugs. Main has since fixed #2, #3, #12, #13, #14, #15, #16, #17, #18, #19, #21, #23, #24 and #26, and #1 in part.
- STATUS.md is out of date in five places:
  - **(checked)** There are 11 scope families (`crates/aquamarine-server/src/auth.rs:29-41`), not 10. Calendar, notifications and extensions are in the list. Events and search are not.
  - The MCP tools include calendar events.
  - The test counts have changed.
  - The Rails files it lists for removal are already gone.
  - The claims about what the app renders in Markdown are wrong (see item 3 above).
- `solid-port.md`: two ticks describe Inbox and Projects screens that were merged into Lists. The tick for #1 holds for the gate's sign-out buttons since `e0bfb129`, but not for a 401.

## Fixed on main since the first pass

| Item | Commit |
|---|---|
| "Add a passkey" opened a page that doesn't exist (#12, was must fix 4) | `150d4a12` |
| Focus sessions always lasted 25 minutes (#17) | `f008e3ad` |
| Custom CSS dropped without a message for members: custom CSS is now each member's own preference | `ec01e524` |
| Webhooks, connections and the Ask key shown as editable to members; no way to make a member an admin (#13) | `3e7e7f92` |
| Six or more plain lines in a capture made nothing (#19) | `759e3fb2` |
| Autoplan ignored work days, due dates and the filter (#23) | `a999e8eb` |
| Deleted project left in the filter (#24) | `22ceb788` |
| Editor save undid a tree rename (#3), and locked-note rename (#2) is now disabled with the reason | `f6b1d238`, `8b3d6c1f` |
| Owner decisions built: per-member preferences, tag rewrite on rename, dead preferences removed, routine reminders removed, repeat from completion, token scope picker | `ec01e524`, `9a6dc452`, `b30c0368`, `4be833e2`, `a632ee0a` |

## Opinionated (product calls)

1. **Graph view.** The owner put it in scope on 2026-12-04. The plan is in `docs/rewrite/graph-view.md`, with a mockup of three options.
2. **The `feat/personal-extension` branch** was merged into main as `f374a4c1` on 2026-12-04.
3. **Quick add.** Ctrl+N now opens the journal chat. The structured "Quick add" dialog can only be reached from the palette.
4. **The Today timeline** has no place for routines or the This week report. The card dashboard still has them.
5. **Housekeeping.** `.claude/worktrees/` holds about 90 old worktrees, each with a full copy of the source.
