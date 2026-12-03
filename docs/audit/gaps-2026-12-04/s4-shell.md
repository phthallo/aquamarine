# S4: shell and start

All paths are under /home/phthallo/Documents/aquamarine. Line numbers are from HEAD 138506f7.

### Notifications belong to the workspace, not to each member
- axis: spec-vs-code
- kind: differs
- severity: medium
- doc: docs/behaviour/shell/notifications.md § Modifiers ("Member: each member has their own notifications"), § Interactions ("belong to the signed-in user", "Read state follows the user across their devices")
- code: crates/aquamarine-server/migrations/20261114110000_create_baseline.sql:349-361, crates/aquamarine-server/src/routes/notifications.rs:58-67, crates/aquamarine-server/src/integrations.rs:607, crates/aquamarine-server/src/routes/routines.rs:859
- bug-triage: none
- confidence: high
- detail: The notifications table has `account_id` and one `read_at`, and no user column. The list is `WHERE account_id = $1`, so every member of a workspace sees the same notifications, and one member marking a notification read marks it read for everyone. The list is also capped at 50 rows (`LIMIT 50`), which no doc mentions.
- searched: `grep -rln -i 'notification_reads\|notification.*user_id' crates/aquamarine-server/migrations` (nothing)

### Ctrl+digit shortcuts go to different screens, and there are only four
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/shell/sidebar.md § Starting ("Ctrl+1 to Ctrl+5 ... Today, Tasks, Calendar, Routines and Pages"); docs/behaviour/foundations/navigation.md § Starting (screens table, Ctrl+1..5); docs/rewrite/shortcuts.md § Shell and workspace (⌘1 to ⌘5 row)
- code: clients/app/src/screens/shell.tsx:82-87, :281-283, :420
- bug-triage: none
- confidence: high
- detail: `NAV` is Today, Calendar, Lists (tasks), Notes (pages), so Mod+1 opens Today, Mod+2 Calendar, Mod+3 Lists and Mod+4 Notes. Mod+5 does nothing and Routines has no shortcut. STATUS.md records the new sidebar order, so the docs are stale. The palette shows these chords only on desktop (`desktop()` at shell.tsx:406).

### On the web app, most app shortcuts are not bound
- axis: platform-parity
- kind: differs
- severity: medium
- doc: docs/behaviour/shell/quick-capture.md § Starting ("Ctrl+N and Cmd+N work on every platform"); docs/behaviour/shell/tabs.md § Starting (Ctrl+T, Ctrl+W, Ctrl+Tab); docs/behaviour/shell/sidebar.md § Starting (Ctrl+1..5); docs/behaviour/shell/command-palette.md § Starting (Ctrl/Cmd+P); docs/rewrite/shortcuts.md (no platform split)
- code: clients/app/src/platform.ts:13 (`desktopKeys = inTauri`), clients/app/src/screens/shell.tsx:269, :273-284, clients/app/src/screens/workspace.tsx:723-724, :369
- bug-triage: none
- confidence: high
- detail: The shell and the tab strip return early when `desktopKeys()` is false. In a browser, Mod+N, Mod+R, Mod+1..4, Mod+T, Mod+W, Mod+Tab, Mod+Shift+Tab and Mod+P do nothing, and the "+" tooltip drops "(Ctrl T)". Only Alt+K/Cmd+K, Mod+K, Mod+Shift+F and Mod+J work on the web. This may be on purpose, since STATUS.md says "Ctrl+N on desktop", but no behaviour doc or shortcuts.md says so.

### Signing out of the web app (or a 401) shows the client's own sign-in screen
- axis: platform-parity
- kind: differs
- severity: medium
- doc: docs/behaviour/start/sign-in.md § Summary ("The web app does not show this screen"); docs/behaviour/start/sign-out.md § Finishing ("The app shows sign-in"), § Modifiers (Web app row)
- code: clients/app/src/store.ts:441-452, :463-478, :687-691 (fail), clients/app/src/app.tsx:15, clients/app/src/screens/gate.tsx:101-116, :126-131, :209-210, clients/app/src/platform.ts:24
- bug-triage: none
- confidence: medium
- detail: `signOut` and a 401 drop the token but keep the server address, so `screenFor` shows the client's `SignIn` gate in the browser too. No code redirects to the server's `/session/new`. On a GitHub server the gate starts the browser sign-in at once and calls `window.open` without a user gesture, which pop-up blockers may stop. The result is a device-flow token instead of the server's cookie sign-in with passkeys. This is inferred from static reading; it was not run.

### Starter page promises a "?" shortcut that does not exist
- axis: server-vs-client
- kind: missing
- severity: medium
- doc: none (server starter content)
- code: crates/aquamarine-server/src/routes/onboarding.rs:366 ("Press ? anywhere for the keyboard shortcuts.")
- bug-triage: none
- confidence: high
- detail: Every workspace that adds starter content gets a "Start here" page that tells the user to press `?` for the keyboard shortcuts. The client binds no `?` key and has no shortcut list or overlay.
- searched: `grep -rnF -e 'shortcuts' -e '"?"' clients/app/src --include='*.ts' --include='*.tsx' --include='*.js'` (only comments); `grep -rnF 'key === "?"' clients/app/src` (nothing); `grep -rniF 'keyboard shortcut' clients/app/src` (only comments in editor/format.ts and extensions/ui.js)

### Earlier palette chords are still bound after the owner decided to remove them
- axis: status-claim
- kind: differs
- severity: low
- doc: docs/behaviour/owner-questions.md § Shell and navigation Q2 ("Answered: remove them"); docs/rewrite/shortcuts.md rows marked `removed`; docs/behaviour/shell/command-palette.md and foundations/actions-and-input.md still describe them as working
- code: clients/app/src/screens/shell.tsx:269-272 ("The palette's earlier shortcuts, kept.")
- bug-triage: #84 (still true: on macOS Cmd+K in the editor inserts a link, and Cmd+P only works on desktop)
- confidence: high
- detail: Mod+K, Mod+P (desktop only) and Mod+Shift+F still open the palette. The code is wrong against the owner's answer. The command-palette and actions-and-input docs match the code but not the decision, and shortcuts.md matches the decision but not the code.

### Sidebar order, hidden links and width are still device-only after the owner chose sync
- axis: status-claim
- kind: missing
- severity: medium
- doc: docs/behaviour/owner-questions.md § Shell and navigation Q4 ("Answered: yes"); docs/behaviour/shell/sidebar.md § Finishing (describes device-only, matching code)
- code: clients/app/src/screens/sidebar.tsx:26-29, :78-85, :186-193
- bug-triage: none
- confidence: high
- detail: `sidebar_order`, `sidebar_hidden`, `sidebar_shown` and `sidebar_width` are written with `store.write` to localStorage only. On the web the boot script's `ls.clear()` (crates/aquamarine-server/src/routes/web_app.rs:150) also wipes them after each new sign-in.
- searched: `grep -rn 'sidebar_order' clients/app/src crates` (only sidebar.tsx)

### Server still never offers email sign-in alongside GitHub
- axis: status-claim
- kind: missing
- severity: low
- doc: docs/behaviour/owner-questions.md § Start and sign-in Q1 ("Answered: yes"); docs/behaviour/start/sign-in.md § Summary
- code: crates/aquamarine-server/src/routes/sessions.rs:96-105 (`email: mail_configured() && !github`)
- bug-triage: none
- confidence: high
- detail: The owner chose to offer both methods. The server still hides email whenever GitHub is configured, so the client's "Sign in with GitHub"/"Sign in with email" choice (gate.tsx:239-244) can never show.

### Plain http is accepted only for localhost, not private network addresses
- axis: spec-vs-code
- kind: partial
- severity: low
- doc: docs/behaviour/start/choose-a-server.md § Modifiers ("Address starting with http:// Accepted"), § Open questions; docs/behaviour/owner-questions.md § Start and sign-in Q3 ("only for localhost and private network addresses")
- code: clients/app/src/api.ts:12-19, clients/app/src/store.ts:325-328
- bug-triage: #71 (partly resolved)
- confidence: high
- detail: `secureAddress` allows http only for localhost, 127.0.0.1 and [::1], so the doc's "http accepted" is stale. A 192.168.x or 10.x server over http is refused, which falls short of the owner's answer. The setup screen still shows "starting with https://", and `setServer` has a second message ("plain http works only for localhost").

### Sidebar labels, default links and tree heading changed
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/shell/sidebar.md § Summary, § Modifiers (hidden links); docs/behaviour/foundations/navigation.md § Starting; docs/behaviour/shell/tabs.md tab names
- code: clients/app/src/screens/shell.tsx:82-92, :378-381, :499-505, clients/app/src/screens/routes.ts:12-15
- bug-triage: none
- confidence: high
- detail: The visible links are "Today", "Calendar", "Lists" and "Notes", in that order, and the tree heading is "Notes". Routines is an optional link, hidden by default like Inbox, Focus and Search, so "Show hidden" lists four links, not three. Tab names follow `ROUTE_NAMES` ("Lists", "Notes"). STATUS.md already records this.

### "Tasks" link has no inbox count
- axis: spec-vs-code
- kind: missing
- severity: low
- doc: docs/behaviour/shell/sidebar.md § Summary ("The 'Tasks' link shows the number of inbox tasks")
- code: clients/app/src/screens/sidebar.tsx:145-155
- bug-triage: none
- confidence: high
- detail: Sidebar links render only a glyph and a label, so no link shows a count.
- searched: `grep -rn -i 'inbox.*count\|count.*inbox\|inboxCount\|badge' clients/app/src/screens/sidebar.tsx clients/app/src/screens/shell.tsx` (nothing)

### Routines screen has no palette row
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/shell/sidebar.md § Modifiers ("Hidden link ... its screen is still reachable from the palette"); docs/behaviour/foundations/navigation.md screens table
- code: clients/app/src/screens/shell.tsx:420 (Go rows only from `NAV` and `MORE`), clients/app/src/screens/views.tsx:123
- bug-triage: none
- confidence: high
- detail: The palette lists Go rows for Today, Calendar, Lists, Notes, Focus, Settings, Search and Inbox, but not Routines. With the Routines link hidden by default, the screen is reached only through the Lists toolbar's "Routines" button, individual routine rows, or showing the link again.
- searched: `grep -rnE '"routines"|#/routines|go\("routines' clients/app/src` (views.tsx:123, routines.tsx:368 "Back to routines", shell.tsx:380 only)

### Ctrl+N, the sidebar "Capture" button and the palette "Capture" row open the journal chat, not quick capture
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/shell/quick-capture.md § Summary, § Starting, § Modifiers, § Edge cases
- code: clients/app/src/screens/shell.tsx:248-252, :275-277, :426-427, :496, :511-516, clients/app/src/screens/tasks.tsx:164-179
- bug-triage: none
- confidence: high
- detail: Mod+N (desktop only), the header "Capture" button and the palette "Capture" row toggle `CaptureChat`, and Mod+N closes the chat again. The "Add to inbox" dialog the doc describes is reached only from the palette row "Quick add task", which now carries the "quick add" alias. On a narrow window there is no "Capture" button in the top bar; a round floating button opens the chat. STATUS.md records chat capture (2026-11-20), so the doc is stale.

### Narrow window top bar has no workspace switcher and no "+" button
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/shell/narrow-window.md § The simple case, § While extended
- code: clients/app/src/screens/shell.tsx:471-475, :511-512, clients/app/src/screens/workspace.tsx:627-635, clients/app/src/styles/app.css:2228-2235
- bug-triage: none
- confidence: high
- detail: The bar holds the menu button, the pane switcher (`ws.switcher` is the pane labels, not the workspace switcher) and "Search and commands". The workspace button is only in the drawer. Capture is a floating button, which is hidden on Today when the Today tray is present.

### Onboarding was redesigned: five steps, new copy and controls
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/start/profile-and-onboarding.md § Summary, § The simple case, § The interaction, § Finishing, § Edge cases
- code: clients/app/src/screens/onboarding.tsx:24-27, :92-106, :148-160, :195-207, :212-238, :269-385, clients/app/src/onboarding_plan.ts:10-66, crates/aquamarine-server/src/routes/onboarding.rs:343-429
- bug-triage: #75, #78 (both fixed, see status entry below); #72 still true (theme.ts:280 sends `accent`, onboarding.rs:212-221 drops it)
- confidence: high
- detail: The steps are now "Welcome" (uses and usual hours), "Your workday", "Look", "Projects and Today" (an editable list of up to 5 projects plus Today card choices), and "Check your setup" (a summary with "Change" links). The finish button is "Open Today", and skipping is "Skip setup and go to Today". Every step has "Sign out", and every step after the first has "Back". "Next" on workday moves on at once, saves in the background, and returns to the step with an error if the save fails. The starter content now depends on the chosen uses (for example "Drafts", "Plan a study session"), and the checkbox text is computed ("Add 2 sample pages, a task and a morning routine").

### Pending invitations can be joined or declined from the workspace dialog
- axis: spec-vs-code
- kind: undocumented
- severity: medium
- doc: docs/behaviour/start/profile-and-onboarding.md § Summary ("There is no screen to accept an invitation"); docs/behaviour/start/workspaces.md (no mention)
- code: clients/app/src/screens/shell.tsx:483, :573-579, clients/app/src/store.ts:387-397, crates/aquamarine-server/src/routes/accounts.rs:56-112
- bug-triage: none
- confidence: high
- detail: A user who already has a profile sees a dot on the workspace button ("Pending invitation") and, in the "Workspaces" dialog, each invitation with "Join" (asks first when writes are waiting, then switches to the workspace) and "Decline". This partly answers owner question Start Q2. Invitations are still accepted silently when the profile is created (accounts.rs:225-238), and the gate's "Workspaces" screen does not list them (gate.tsx:345-361).

### Bug #1 is partly fixed: most paths now warn about waiting writes, delete and the gate buttons do not
- axis: status-claim
- kind: partial
- severity: medium
- doc: docs/behaviour/bug-triage.md #1; docs/behaviour/start/workspaces.md § Summary, § Open questions; docs/behaviour/start/sign-out.md § Finishing, § Modifiers
- code: clients/app/src/screens/confirm.tsx:9-17 (`confirmLeave`), clients/app/src/screens/shell.tsx:447, :560, :576, clients/app/src/screens/settings.tsx:79-82, :171, clients/app/src/screens/gate.tsx:368, clients/app/src/screens/onboarding.tsx:57, :108-110; still unwarned: clients/app/src/screens/settings.tsx:97-115 (delete workspace), clients/app/src/screens/gate.tsx:338, :358 (Profile and Workspaces "Sign out")
- bug-triage: #1
- confidence: high
- detail: Switching (dialog, palette, Settings), creating a workspace, Settings/palette sign-out, and the folder and onboarding "Sign out" now ask "N changes haven't synced yet" when the outbox is not empty. Deleting a workspace and the Profile/Workspaces gate sign-out buttons still discard queued writes without asking, and so does a 401 (store.ts:687-691). The docs say no path warns.

### Bug #11 is fixed: web sign-out ends the browser session
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: docs/behaviour/bug-triage.md #11; docs/behaviour/start/sign-out.md § Modifiers (Web app row), § Open questions
- code: clients/app/src/store.ts:441-478, crates/aquamarine-server/src/routes/web_app.rs:128-133, crates/aquamarine-server/src/routes/sign_in.rs:202-220, crates/aquamarine-server/src/browser.rs:411-434
- bug-triage: #11
- confidence: high
- detail: `signOut` sends `DELETE /session` with the page's `csrf-token` meta value, and the server accepts it through `X-CSRF-Token`, so a reload no longer signs back in. solid-port.md records this as done.

### Bugs #59, #75, #78 and #82 are fixed in the current code
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: docs/behaviour/bug-triage.md #59, #75, #78, #82; docs/behaviour/start/sign-in.md § While extended, § Open questions
- code: clients/app/src/task_drop.ts:15, clients/app/src/screens/sidebar.tsx:119-131 (#59); clients/app/src/screens/onboarding.tsx:227-238 (#75); clients/app/src/screens/onboarding.tsx:92-105, :262-267 (#78); crates/aquamarine-server/src/routes/sessions.rs:269-282 (#82)
- bug-triage: #59, #75, #78, #82
- confidence: high
- detail: A task dropped on the optional "Inbox" link is unscheduled. Onboarding has Sign out and Back, and a failed state read shows the error with "Try again". A wrong code now answers "That code is not right. Check it and try again.", and too many guesses answer "Too many attempts. Wait 15 minutes, then request a new code."; only a missing or expired code gives "That code has expired". Still true and unchanged: #70 (gate.tsx:304), #74 (gate.tsx:334, :377), #76 (settings.tsx:207-208), #80 (gate.tsx:64), #81 (gate.tsx:112-116), #83.

### Sign-in screen copy and controls differ in small ways
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/start/sign-in.md § Ending at once, § While extended, § Finishing ("Errors on the email and code steps show as a note")
- code: clients/app/src/screens/gate.tsx:178-207, :222, :294, :307-310
- bug-triage: none
- confidence: high
- detail: A blank email shows "Enter your email address." and a blank code shows "Enter the code from the email." (the doc says nothing happens). Email and code errors show inline under the button, not in a note. The code step has an undocumented "Send a new code" button.

### Desktop session token is kept in the system keychain
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/start/sign-in.md § Finishing; docs/behaviour/start/sign-out.md § Finishing
- code: clients/app/src/store.ts:275-321, :424-425
- bug-triage: none
- confidence: high
- detail: On desktop the token goes to the system keychain, and a token from an earlier version is moved out of localStorage. If the keychain fails, the token stays only in memory, so the next launch asks the user to sign in again. The docs say only that the token is "saved on this device".

### Notification popover details differ
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/shell/notifications.md § While extended, § Finishing, § Edge cases
- code: clients/app/src/screens/notifications.tsx:12-20, :54-71
- bug-triage: #49 still true (notifications.rs:33-39 accepts task_due, daily_report and weekly_report; only routine_due and sync_error are inserted)
- confidence: high
- detail: An empty list says "No notifications", not "Nothing yet". A notification with no known route is plain text with its own "Mark read" button and is not clickable. A `settings/...` path (sync errors point at `settings/connections`) opens the Settings root, not that tab.

### Widget tray has two widgets the doc does not list
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/shell/panes-and-widgets.md § Starting (tray list)
- code: clients/app/src/screens/widgets.tsx:67, :74
- bug-triage: none
- confidence: high
- detail: The tray also offers "This week" and "Projects".

### Palette rows that no doc lists
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/shell/command-palette.md § Becoming extended, § Interactions
- code: clients/app/src/screens/shell.tsx:414-457
- bug-triage: none
- confidence: high
- detail: The palette also lists "Settings: <tab>" for every tab, "Inbox", "Quick add task", "New task", "New page", "New project", "New folder", "New section", "Daily note", "New tab" (Mod+T), "Start focus session"/"Stop focus session", "Copy diagnostics" and "Sign out". The doc's example says "quick add" finds "Capture", but that alias now belongs to "Quick add task".

### Offline warning text changed
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/shell/notifications.md § Status notes; docs/behaviour/shell/sync-status.md § The simple case
- code: clients/app/src/screens/shell.tsx:102
- bug-triage: none
- confidence: high
- detail: The note reads "Can't reach the server. Changes are saved on this device and sync once you're back online."

### shortcuts.md and kit-spec §5 list shortcuts the client does not bind as described
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/rewrite/shortcuts.md; docs/rewrite/kit-spec.md § 5
- code: see detail
- bug-triage: #84
- confidence: high
- detail: Listed but not bound as described:
  - Mod+Shift+J "Ask AI about the selection" has no separate handler. shell.tsx:254 treats Mod+J and Mod+Shift+J the same.
  - Mod+Shift+M (source mode) is not bound anywhere. The kit registry it names (`crates/aquamarine-kit`) no longer exists; `ls crates/` shows only aquamarine-contract, aquamarine-core and aquamarine-server.
  - The "Windows now Alt+0 to Alt+3" status for headings is not in the client, which binds Mod-Alt-0..3 on every platform (editor/rich.ts:181-184, editor/source.ts:104-107).
  - Mod+Shift+7/8/9/. are marked "replaced by palette command" but are still bound (rich.ts:185-188, source.ts:108-111).
  - Ctrl+T/W/Tab, Mod+N, Mod+R, Mod+1..5 and Mod+P carry no "desktop only" mark (see the web finding above), and Mod+1..5 point at the wrong screens.
  - C8 is now handled in quick capture (tasks.tsx:166 checks `isComposing`), but the table still flags it.
- searched: `grep -rn -i 'shift-m\|toggle-source\|toggleSource' clients/app/src` (nothing)

### Bound shortcuts that shortcuts.md and kit-spec §5 do not list
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/rewrite/shortcuts.md; docs/rewrite/kit-spec.md § 5
- code: see detail
- bug-triage: none
- confidence: high
- detail: None of these is in either table:
  - Mod+Shift+Enter toggles writing mode, and Escape leaves it (screens/pages.tsx:362-371).
  - Alt+Enter opens the note suggestion at the caret, with Up, Down, Enter and Escape inside it (screens/note_suggestions.tsx:1612-1666).
  - Mod+N closes the open capture chat, and Escape closes it (screens/shell.tsx:248-252, screens/capture_chat.tsx:27).
  - The AI layouts bind Enter to send (not during composition), Escape to close, and Enter/Space on branch buttons (screens/ai_layouts.tsx:57-71, :360, :416, :456, :478, :530, :615).
  - The timezone picker binds Up, Down, PageUp, PageDown and Enter (screens/timezone_picker.tsx:71-75).
  - The widget record picker binds Up, Down and Enter (screens/widgets.tsx:118-122).
  - The search field binds Enter (screens/search.tsx:104), and the composer binds Enter (ui/composer.tsx:34).
  - Routine rows open on Enter or Space (screens/routines.tsx:61-62).
  - The rich editor binds Shift-Enter for a hard break and Backspace to undo an input rule (editor/rich.ts:431-436), and Enter/ArrowDown in a callout title (editor/rich.ts:336).
  - The Tauri shell defines no menu accelerators or global shortcuts (grep of src-tauri/src, tauri.conf.json and capabilities for accelerator, global_shortcut and CmdOrCtrl found nothing).

### Line references in shortcuts.md and kit-spec §5 are stale
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/rewrite/shortcuts.md (Source column, conflicts C1 and C6); docs/rewrite/kit-spec.md § 5.1
- code: clients/app/src/screens/shell.tsx:242-285, clients/app/src/screens/workspace.tsx:723-728, clients/app/src/screens/focus.tsx:180-212, clients/app/src/screens/pages.tsx:360-384
- bug-triage: none
- confidence: high
- detail: The shell keydown handler is now at shell.tsx:242-285, not :198-224. The tab shortcuts are at workspace.tsx:723-728, not :705-708, and the Pages and Focus handlers have moved too. C3 and C4 are softened by Focus's `keyOwners` and `root.isConnected` checks (focus.tsx:180-184); this was not checked further.

### Server comment says emailed codes are not sent; they are queued
- axis: server-vs-client
- kind: stale-doc
- severity: low
- doc: none (module comment)
- code: crates/aquamarine-server/src/routes/sign_in.rs:5, :186, crates/aquamarine-server/src/routes/sessions.rs:139-202
- bug-triage: none
- confidence: high
- detail: The `sign_in.rs` header says "The emailed code is made but not sent: MagicLinkMailer is not ported". The browser `POST /session` calls `sessions::send_magic_link`, which enqueues a mail job. The comment is stale; no behaviour doc depends on it.

## Coverage

Read fully: docs/behaviour/start/{sign-in,sign-out,choose-a-server,choose-a-workspace-folder,profile-and-onboarding,workspaces}.md; docs/behaviour/shell/{sidebar,command-palette,notifications,panes-and-widgets,tabs,narrow-window}.md; docs/behaviour/foundations/{navigation,actions-and-input}.md; docs/rewrite/shortcuts.md; docs/rewrite/kit-spec.md § 5; owner-questions.md (Shell, Start sections); clients/app/src/{app.tsx,main.tsx,web_boot.ts,keys.ts (first 45 lines),onboarding_plan.ts}; clients/app/src/screens/{shell,sidebar,palette,notifications,gate,onboarding,confirm,routes,screen_widget}.tsx/ts.

Skimmed: docs/behaviour/shell/quick-capture.md and sync-status.md (summaries and shortcut lines only); bug-triage.md (summary table and the entries cited); STATUS.md (shell and auth lines); solid-port.md (first 30 items); clients/app/src/screens/workspace.tsx (greps plus 360-440, 636-739); layout.ts (207-249 plus greps); widgets.tsx (widget list, picker keys); store.ts (225-520, 670-691, notification and onboarding getters); settings.tsx (sign-out, delete, workspace tab); server routes sessions.rs, sign_in.rs, accounts.rs, onboarding.rs, notifications.rs, web_app.rs (targeted reads); home.rs (routes only); editor/rich.ts and source.ts keymaps.

Not read: columns.ts (note column markup, not shell); home/*.html templates; the full sync-status and quick-capture event tables.
