# Parity matrix, 2026-12-15

Checked against `origin/main` at `d10c6f4f`. Written by subagent L.

How each cell was found:
- **code**: read from the code (platform checks, routes, tool lists).
- **test**: a named test covers it.
- **ran**: exercised on a local drive-server (section "Exercise").

Android could not be run here (no device or emulator), so every Android cell is from the code only. Desktop was not launched either: its cells come from the code (`inTauri()` and `desktopKeys()` branches). The web and multi-member cells marked **ran** were exercised.

The web, desktop and Android clients are one Solid app (`clients/app`). Every screen, route and editor is shared. The clients differ only where `platform.ts` branches: `inTauri()` (desktop and Android), `inTauriMobile()` (Android) and `desktopKeys()` (desktop). That is 41 branch sites in 17 files, so most rows are the same in the first three columns.

## Matrix

| Feature | Web | Desktop | Android | MCP / REST | Multi-member |
|---|---|---|---|---|---|
| Notes | works | works | works (code) | works: `notes_list/get/create/update/append/replace_section/archive`. MCP has no `notes_move` or `notes_restore` (AI-only, `AI_TOOLS`); REST has both | partial: every member sees and can edit or archive every note (no per-note owner or private note). Concurrent edits: see "Editor" |
| Editor | works | works | partial (code): same editor; keyboard inset and toolbar from `ui/keyboard-inset.ts`; no hardware-key shortcuts | n/a (Markdown in and out) | partial (ran): see Exercise 3. Two members, or two devices, editing different lines of one note at once get a "(conflict copy)" note unless the other side only appended lines (`store.ts`, `settleConflict`, `withAddedLines`). No presence, no live view of the other's typing; text arrives on the next sync |
| Tasks / Lists | works | works | works (code; touch drag through `dnd.ts` hold) | partial: tasks tools on MCP; `projects_list/create/update/archive`, `tags_list`, `tasks_pause/resume/unschedule` are AI-only, so an MCP client cannot find a `project_id` to file a task under. REST has all | partial: field-level last write wins, so two members changing different fields keep both (ran). No assignee: every member's Today and Lists show everyone's tasks |
| Calendar | works | works | works (code) | works: `events_list/create/update/delete`, REST, ICS feeds | works: shared events; per-event timezone |
| Today | works | works | works (code; bottom nav, full-width Now card) | partial: REST `GET /today`; no MCP tool (a client reads `tasks_list`) | partial: shows every member's tasks (no assignee) |
| Capture | works (Alt+N) | works (Mod+N, launcher window, global shortcut) | partial (code): bottom-nav capture button; no launcher or global shortcut (desktop-only plugins); voice is keyboard dictation only | works: `POST /captures`; MCP through `notes_append` and `tasks_create` | (see Exercise) both members' captures go to the same daily note |
| Search | works | works | works (code) | works: MCP `search`, REST | works: workspace-wide |
| AI | works | works | works (code) | n/a (MCP clients bring their own model) | works per member: `ai_enabled`, providers and keys per user; the "memory" note is shared, and `context.memory` is kept only in a one-member workspace |
| Canvas | works | works | partial (code): pen and touch input in `canvas/pen_input.ts`; not run | partial: `notes_get` returns cards; a canvas body cannot be changed by MCP | partial: card-by-card merge (`canvas/merge.ts`). Owned by B and F; not checked further |
| Extensions (People, Recipes) | works | partial: untested under the Tauri CSP in WebKitGTK since 2026-11-07 (STATUS.md) | unknown (code): same host; nothing Android-specific | works: extension tools on MCP when the token has the extension's scope | works: records are workspace-wide; sealed collections need each member to hold the key |
| Workflows | partial: runs device workflows only while a tab is open (5 min check) | works: background runs, 1 min check, gives key copies | partial (code): runs only while open (`background: false`), as a browser | works: `workflows_list/run/propose` (MCP only) | partial: workflows are per member; only an owner or admin may hold a workflow key in a shared workspace (`members.rs`, demotion deletes it) |
| Publishing | works | works | works (code; save dialog takes a MIME type) | works: `notes_publish/unpublish/publication_get` | works: `author_user_id` on publications |
| Settings | works; passkeys only here | partial: no passkeys (`passkeys.tsx`, `!inTauri()`); adds start on login and launcher key | partial (code): no passkeys, autostart or launcher | REST for every tab | works: workspace settings for owner and admins only; other members see them read-only (ran: member gets 403 on invite and webhooks) |
| Workspace folder | missing by design (no file access in a browser) | works (fs plugin, watch) | works (code): SAF folder picker, optional | n/a | partial: each device mirrors the whole workspace, other members' notes included |
| Offline | partial: outbox in IndexedDB keeps writes and sends them later, but there is no service worker, so a reload or a new tab while offline does not load the app | works: app files are bundled; outbox on disk | works (code), as desktop | n/a | n/a |
| Sealing (end-to-end encryption) | works: device key in IndexedDB; passkey-free | works: device key in the system keychain (file fallback without one) | works (code): Android Keystore-wrapped key files, recovery code | partial: a plain device token cannot read sealed notes; a key token from Settings can | partial: see Exercise 4. A member who joins after encryption was turned on gets the key only after another member compares safety numbers and verifies them (`account_key.tsx`) |
| Sync between devices | works: change feed every 30 s, on focus and on reconnect | works | works (code) | n/a | partial: up to 30 s before another device or member sees a change; no push |

## Exercise

Run on 2026-12-15 against a private drive-server (`127.0.0.1:3981`, its own database), built from `d10c6f4f`. Three people: Ann (owner), Ben and Cat (invited). Ann also had a second device token, used in a second browser context. The script is kept outside the repository (scratchpad `mu.mjs`); the API part uses the REST routes with device tokens, the browser part drives the web app in headless Chromium.

| # | Check | Result |
|---|---|---|
| 1 | Owner invites; invitee sees it in `/me` and accepts; members list shows three | pass |
| 2 | A member's note and task are readable by the owner | pass |
| 3 | Two `PATCH /pages/:id` with the same `base_updated_at`: the second gets 409 | pass |
| 4 | Two members change different fields of one task: both kept | pass |
| 5 | Member: invite, add webhook, delete workspace all 403; promoted admin can invite but not change roles | pass |
| 6 | MCP `tools/list` with a member's device token in the shared workspace | pass |
| 7 | Removed member's next request is 404 | pass |
| 8 | Task made through the API shows on Ann's second device | pass, after 22 s (next 30 s sync) |
| 9 | Ann and Ben edit different lines of one note in the editor at the same time | **fail**: Ben's save got 409, his device found Ann's change was not only appended lines, so Ann's text went into "Coedit (conflict copy)" and Ben's version became the note. Ann's open editor then showed Ben's version: her words were no longer in front of her |
| 10 | Ann's two devices edit different lines of one note | pass this time (the second edit started after the first had synced); same code path as 9, so it fails whenever both edits are unsynced at once |
| 11 | Ann and Ben each add a line to today's note from the Today tray | pass: one daily note, both lines. The lines carry a time but not who wrote them |
| 12 | Encrypt notes from the web app | **blocked by design**: the web app shows "Set up the account key in the desktop app first." Creating the account key, approving devices, sharing keys with members and turning on encryption need the desktop (or Android) app. Member-to-member sealing could not be run here because neither Tauri app can be driven headless |
| 13 | A member's view of Settings › Workspace | read-only for workspace settings, as STATUS.md says |

### Re-run against main

Run later on 2026-12-15 against a fresh drive-server built from `bfe060d2` (main with gaps 1, 2, 5, 7, 8 and 10 merged), with the web app served from the same tree. Same script for #1-11, plus a new one (scratchpad `join.mjs`) that walks a newcomer through the server's own sign-in pages and the built web app.

| # | Check | Result |
|---|---|---|
| 1-7 | API checks from the first run | pass, all unchanged |
| 8 | Task made through the API shows on Ann's second device | pass, at once (the headless tab counts as focused, so it polls every 5 s) |
| 9 | Ann and Ben edit different lines of one note at once | **pass** (was fail): the note holds "alpha ANN … delta BEN", no conflict copy, and both open editors show both words |
| 10 | Ann's two devices edit different lines of one note | pass, no conflict copy |
| 14 | Ann invites a newcomer; the email arrives with a sign-in link | pass |
| 15 | The link `/session/new?email=…` fills in the invited address | **fail**: the field is empty, so the newcomer types the exact address the invitation went to, or a different one and misses the invitation. Fixed on `fix/parity-invite-email` |
| 16 | Code, then name, then first open | pass this time: after naming himself Ben lands in Ann's workspace (pending invitations are accepted when the profile is made), with the member setup: an optional AI model step, four short questions, and "Skip setup and go to Today". Ben also gets a workspace of his own, and the web chose between the two by random id, so about half of newcomers land in their own empty workspace instead. Gap 13 |
| 17 | Ben's Today | pass, with a catch: Ann's errand is Ben's Now card with Start focus. That is gap 3 (assignee), with another agent |
| 18 | Ann's members list shows Ben | pass |
| 19 | Ann is told that Ben joined | **fail**: no notification of any kind. An owner of a sealed workspace has to verify a new member before the member can read anything, so not knowing someone joined leaves the newcomer locked out. Fixed on `fix/parity-member-joined` |
| 20 | The workspace's time zone differs from Ben's device | pass: Today says "Today uses the workspace's UTC time … This device is on Sydney time" with Keep UTC |

### MCP against the app, this week's features (aa8a2aa0)

| Feature | App | MCP before | Gap | Built |
|---|---|---|---|---|
| Task assignees | assign, filter mine, everyone's, one member's or unassigned | the same: `assignee` on `tasks_create`/`tasks_update`, `assignee` filter on `tasks_list` (`mcp/tasks-assignee`) | tasks carry only `assignee_id`, and no tool names the members, so an agent can't say whose a task is | `members_list`, gap M1 |
| Members and invitations | Settings › Workspace lists members with role, and pending invitations | nothing | no way to see who is in the workspace | `members_list` (read-only), gap M1 |
| Starred notes | star or unstar a note; Starred list at the top of the sidebar | `favorite` is in a note's fields, but nothing lists starred notes or changes the star | list and set | `notes_list` `starred`, `notes_update` `starred`, gap M2 |
| Notifications | list, open, mark one or all read | nothing | an agent can't answer "what did I miss" | `notifications_list`, `notifications_read`, gap M3 |
| Canvas | add, move, connect and delete cards | `notes_get` reads cards and connections (`mcp/canvas-notes`); every write to a canvas body is refused | add a card | `notes_add_card`, gap M4 |
| Line values and sums | estimates per line, totals on the device | `notes_get` returns the lines themselves | none an agent needs | not built, see decisions |
| Only in MCP | `workflows_run`, `workflows_propose`; `notes_publish` with no app open | | the app has these too, in Workflows and Publish | nothing to build |

## Gaps ranked by how much they block daily use

1. **Two people editing one note lose each other's words** (ran, #9). Any concurrent edit other than appended lines becomes a conflict copy, and the editor of the person whose save lands first is switched to the other version. This hits two members and also one person with two devices. Fix: three-way line merge in the store, conflict copy only when both sides changed the same lines. Branch `fix/parity-note-merge`.
2. **Changes take up to 30 s to reach another device or member** (ran, #8: 22 s). No push; the app polls every 30 s, on focus and on reconnect. Fix: poll more often while the window is visible. Branch `fix/parity-sync-interval`.
3. **No task assignee** (code). Every member's Today, Lists and reminders show everyone's tasks, so a shared workspace's Today fills with other people's work. Needs a server column, the task editor, Today and MCP. Given to another agent.
4. **Sealed workspaces need a desktop app for every member** (ran, #12). A web-only member can never create an account key or receive the notes key, so they cannot read anything in a sealed workspace. This is the key-handling rule in `account_keys.ts` (browser keys can be read by script the server serves), so it is not changed here.
5. **MCP clients cannot list projects or tags** (code). `projects_list` and `tags_list` are AI-only (`AI_TOOLS`), so an MCP client cannot find the `project_id` that `tasks_create` takes. Fix: serve both read tools to MCP. Branch `fix/parity-mcp-projects`.
6. **The web app does not open offline** (code). There is no service worker: writes made while the tab stays open are kept, but a reload or new tab while offline shows the browser's error page.
7. **No authorship in a shared workspace** (ran, #11). Journal lines, notes and tasks don't say which member wrote them; `changes.writer_id` is kept but not shown.
8. **MCP has no `notes_move` or `notes_restore`** (code). An MCP client can archive a note but not bring it back or file it in a folder.
9. **No passkeys in the desktop or Android app** (code, `passkeys.tsx`). Sign-in there uses GitHub or an emailed code.
10. **Android reports itself as "desktop" in the bug report link** (code, `settings/about.tsx`). Fix: use `clientKind()`. Branch `fix/parity-android-label`.
11. **Owners and admins are not told when an invited person joins** (ran, re-run #19). Found on the re-run; ranked first of what remained, because in a sealed workspace the newcomer cannot read anything until an owner or admin verifies them. Fix: a `member_joined` notification to every owner and admin, opening Settings › Workspace. Branch `fix/parity-member-joined`.
12. **The invitation link does not fill in the address** (ran, re-run #15). Fix: `/session/new` fills the email field from `email`, escaped. Branch `fix/parity-invite-email`.
13. **An invited newcomer may first open their own empty workspace** (ran, re-run #16). The web profile form redirects to the workspace with the lowest random id, and the app opens no workspace at all when there are two. Fix: both open the oldest, which is the one they were invited to. Branch `fix/parity-newcomer-opens-invite`.

Gaps in files other agents own: none of the ten above. The editor side of gap 1 (an open editor taking the merged body while the person types) lives in the editor, owned by I; the store fix sends the merged body and the editor already reloads a changed body when it has no unsaved text (`pages.test.tsx`, "waits while the editor has unsaved text").

## Decisions

- **Note merge (gap 1).** Concurrent edits to a note are merged line by line against the body both started from, as `git merge-file` does. Lines changed on one side only are taken from that side; lines both sides changed differently still make the conflict copy that exists today. Reason: the copy keeps both versions visible, and an automatic merge inside one line could join two people's half-sentences into text neither wrote. The existing "appended lines" rule runs first, so a workflow's appends behave as before, and canvases keep their card merge. The merge runs on the device after it opens the note, so a sealed note merges the same way and nothing is sent plain. Above about 2 million compared cells (a rewrite of most of a very long note) it gives up and makes the copy.
- **Sync interval (gap 2).** 5 s while the window is visible and focused, 30 s otherwise. Reason: the person looking at the app is the one waiting for the other member's change. Only one tab of a browser has focus, so several tabs add at most one fast poller and need no leader election. A change feed request with nothing new is one indexed query.
  Measured on a local server, 1 person with 3 tabs over 120 s, counting `/api/v1/changes` requests: main makes 12 (6.0 a minute, 4 per tab); the branch makes 31 (15.5 a minute: 24 from the focused tab, 3 and 4 from the two background tabs). Headless Chromium reports every tab as visible and focused, so the run makes tabs 2 and 3 report hidden and unfocused, as background tabs do in a real browser.
- **MCP tools (gaps 5 and 8).** `projects_list`, `tags_list`, `notes_move` and `notes_restore` are served to MCP clients. Reason: `tasks_create` takes a `project_id` and tags that a client could not discover, and an archive with no restore can't be undone from the client. Project writes (`projects_create/update/archive`) and the routine and pause tools stay AI-only: they change shared structure, so they stay in the app for now. Both gaps are on one branch because they change the same list.
- **Authorship (gap 7).** The server records the member who last changed a note's title or body (`pages.edited_by`) only while the workspace has more than one member, and clears it for a change with no member behind it, such as a workflow's, so nothing is misattributed. A page's JSON carries `edited_by: {id, name}` only when it is set, and `/me` lists the other members as `account.others` only when there are any, so a one-member workspace's responses are unchanged. The note's meta line reads "5m · Ben" for another member's edit and nothing extra for your own. Journal entries written in a shared workspace carry the writer's name inside the stamp, `**09:05 · Ben**`, because the note is plain Markdown and has nowhere else to keep it; the stamp's time stays the entry's anchor, so tasks still link to it. Canvas notes are left alone (owned by B and F).
- **Member joined (gap 11).** The notification goes to each owner and admin, not to every member, because they are the ones who set roles and share keys; plain members can't act on it. It is sent from the one place a membership is made for an invitee (`add_member` with the member role), so accepting from Workspaces and joining while making a profile both send it. It opens Settings › Workspace, where the members list is. Its title names the person and the workspace, with no body, like a task reminder.
- **Member joined in a sealed workspace (gap 11 follow-up).** In a workspace with encrypted collections the notification says "Verify {name} so they can read encrypted notes." and opens Settings › Encryption, where the verify step is, instead of the members list.
- **Newcomer's first workspace (gap 13).** The newcomer still gets a workspace of their own, so leaving the shared one never leaves them with nothing. The first open goes to the oldest of their workspaces, as `POST /profile` already lists them; the invited workspace is older than the one made during sign-up. The app opens the first listed workspace after making a profile when there are several, as it already did when there was one.
- **MCP members (gap M1).** `members_list` needs `read:settings`, the scope `GET /settings/members` needs, and shows no more than it: each member's name, user id, role and whether it is the caller, and pending invitations by address. Member email addresses are left out because nothing an agent does needs them. The app's own AI gets it too, so it can say whose a task is.
- **MCP starred notes (gap M2).** The tools call it "starred", as the app does; the stored field stays `favorite`. A star is one flag per note for the whole workspace, as in the app.
- **MCP notifications (gap M3).** MCP only: the app already shows them, and marking one read from the app's AI would hide it from the person. Each member sees only their own, as `GET /notifications` answers.
- **MCP canvas cards (gap M4).** `notes_add_card` adds a text card (`text`) or a note card (`note_id`) to a canvas; reading stays with `notes_get`, which already answers a canvas as its cards. It is a `notes_` tool so it takes the same key and sealed paths as `notes_append`. A key token opens a sealed canvas and the server stores the result sealed. A token without the key is refused with the same message as `notes_append`, and in a sealed workspace the app's AI is not offered it, as with the other note-text tools. Placement ports the app's `freeSpot` (24 px gap, six rings, groups ignored). MCP has no viewport, so the search starts at the cards' top-left corner and falls back to the right of all cards. Sizes are the app's: a text card is sized like a placed AI answer (360 wide, a line per 44 characters), and a note card is 400 by 400 and carries `x_aquamarine_page`, so a rename keeps it. Other card changes (move, connect, delete) stay in the app. The app's AI in plain workspaces gets the tool too. Undo restores the canvas body.
- **MCP line values: not built.** Values are estimates the person confirms on the device, and totals are added up there. An agent reading the note sees the same lines and can add them itself.
- **Invitation address (gap 12).** The address comes from the link's `email` and is only filled in, never trusted: the code still goes to whatever address is submitted. A value without "@" or over 254 characters is ignored.
- **Android label (gap 10).** `bugReportUrl` reads `clientKind()` itself instead of taking the platform from its caller, so the three platforms cannot drift apart again.

## Open

- MCP parity, left for a fresh agent (worktree `/home/phthallo/Documents/aquamarine-mcp-parity`, branch `fix/mcp-parity-canvas` at 690fd0ca):
  - Canvas cards beyond adding one: move, connect (edges), delete and resize are app-only. A `notes_connect_cards` tool (from, to, label) would be next, using the same `with_card`-style JSON edit in `ai/workspace.rs` and the snapshot arm in `executor::snapshot`.
  - Note cards for a target note in a folder get `file` as the bare title (`Budget.md`), not the folder path the app writes (`Plans/Budget.md`). The app finds the note by `x_aquamarine_page` and vault export rewrites paths through `with_paths`, so nothing breaks today; build the full path if a reader ever matches on `file`.
  - Invitations are read-only over MCP (`members_list`). Inviting or removing members needs `write:settings` and was left out on purpose: membership and key sharing should stay with a person.
  - Line values and sums: not built, see the decision above.
  - The pre-commit hook warns that `routes/docs/reference.json` was not changed with `ai/workspace.rs`. `mcp_tools` is generated from the code (`docs.rs`, `reference()`), so no edit is needed.
  - Checks: the server unit tests run out of the 4G scope with `-j2` on this tree; use `-j1`.
- Gap 3, task assignee: given to another agent.
- Gap 4, sealing needs a desktop app: by design.
- Gap 6, offline web load (service worker): under way on other agents' branches, `fix/parity-offline-sw` (7ab1212c) and `fix/offline-tray-retry` (198d6304), neither on main yet.
- Gap 9, passkeys in Tauri: skipped.
- Contract case `ai/capture-fetches-only-the-links-in-its-message` fails without these branches as well (`/actions/0/status` is "applied", expected "proposed"): compared on c8bfb2c1 with the MCP branch, not on main itself.
- Android, two members, API level (run 2026-12-16 against bb70141c): Ben joins through `POST /profile`, registers a device key, makes his account key (201), appears in Kim's `GET /collection_keys` people, Kim verifies him and grants the pages key (201 each), and Ben's index then lists the pages key under his account key. All pass. The app's `X-Aquamarine-Client` header only feeds the stats page, so this path is the same for Android and desktop. Unwrapping keys on the device was not run: the Tauri key store can't be driven headless. No committed case: the existing `keys/` cases already own each step, and the walk found nothing to fix. The Now card is gap 3.

## Branches

| Gap | Branch | Commit |
|---|---|---|
| 1 | `fix/parity-note-merge` | b6573e5e |
| 2 | `fix/parity-sync-interval` | 7626ec4a |
| 5, 8 | `fix/parity-mcp-projects` | 3a6f4468 |
| 7 | `fix/parity-authorship` | 91ee3aa4 |
| 10 | `fix/parity-android-label` | 910d817b |
| 7 follow-up | `fix/parity-authorship-followup` | 7cfa53ef |
| 11 | `fix/parity-member-joined` | 4e2cd6f1 (merged), 2e1b3709 (sealed follow-up) |
| 12 | `fix/parity-invite-email` | 5adfd35b (merged) |
| 13 | `fix/parity-newcomer-opens-invite` | bb70141c (merged locally as aa8a2aa0) |
| M1 | `fix/mcp-parity-members` | c5051b80 |
| M2 | `fix/mcp-parity-starred` | 57647f4c (on M1) |
| M3 | `fix/mcp-parity-notifications` | 1cc3dcd8 (on M2) |
| M4 | `fix/mcp-parity-canvas` | 690fd0ca (on 9800f3bf) |
