# S3 audit: settings, search, workspace folder

Repo at 138506f7. Static reading only.

## Extra check 1: preference keys (server `crates/aquamarine-server/src/preferences.rs` defaults, 38 keys)

"App control" means a control in Settings (or another screen that writes it). "Ext" means a control in `clients/extension/options.js` (it renders every field in `PREFERENCE_GROUPS`). "Reader" means code that acts on the value.

| Key | App control | Ext | Reader |
|---|---|---|---|
| theme | Theme tab presets (field hidden on Appearance, settings.tsx:64) | yes (segment) | theme.ts themeLook |
| accent | no direct control; preset resets it to blue (theme.ts:280) | yes (swatches) | theme.ts themeLook |
| font, density, panels | Appearance | yes | theme.ts LOOK_KEYS |
| widget_placement | Appearance | yes | workspace.tsx:117 |
| start_page | Appearance | yes | workspace.tsx:369,726; shell.tsx:214,434 |
| task_view | Appearance; Tasks screen writes it | yes | views.tsx:43,77 |
| timezone | General (TimezonePicker) | yes (plain select) | server everywhere; capture.ts:79 |
| week_start, time_format, date_format | General | yes | store.ts:122,248; format.ts; server reports |
| work_start, work_end, work_days | General | yes | calendar.tsx:379, today_timeline.tsx:23,30; server reports |
| focus_minutes | General | yes | **none in client** (store.ts:25,1746 hard-code 25); server focus.rs fallback only |
| break_minutes | General | yes | **none** |
| default_task_minutes | General | yes | today.tsx:231, today_timeline.tsx:72; server tasks.rs:79 |
| inbox_zero_required | General | yes | **none** |
| journal_sweep | General | yes | capture.ts:79 |
| journal_swept_on | none (internal) | no | capture.ts:79,119 |
| double_click_new_tab, double_click_ms | General | yes | click_open.ts:17,21 |
| daily_report_email, weekly_report_email | Notifications | yes | server reports.rs:333,357 |
| routine_reminders | Notifications | yes | server routines.rs:795, queue.rs:472 |
| routine_halfway_cue | Notifications | yes | **none** (per-routine `halfway_cue` is a separate column) |
| sync_interval_minutes | Notifications | yes | server integrations.rs:681; extension background.js:58 |
| custom_css, custom_css_in_extensions | Theme tab | yes | theme.ts:244; frame host |
| ai_enabled, ai_model | AI tab | yes | server ai/ask.rs, settings_ask.rs |
| task_filter | Tasks filter bar | no | views.tsx:51 |
| layout | panes/tabs | no | workspace/layout code |
| today_dashboard | Today screen | no | today.tsx:62 |
| theme_tokens, theme_style, themes | Theme tab | no | theme.ts |

Searched: a loop of `grep -rn -E "\b<key>\b"` over clients/app/src (excluding preference_fields.js) and crates/aquamarine-server/src + crates/aquamarine-core/src (excluding src/preferences.rs), then `grep -rn "break_minutes\|inbox_zero\|halfway_cue\|focus_minutes\|FOCUS_MINUTES" crates clients community`.

## Extra check 2: preference_fields.js diff

`diff clients/app/src/preference_fields.js clients/extension/preference_fields.js` printed nothing: the two files are identical today. See the finding "Nothing keeps the two preference_fields.js copies identical".

---

## Findings

### Three preferences do nothing
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/settings/preferences.md § Open questions and verification
- code: clients/app/src/preference_fields.js:51,53,62; crates/aquamarine-server/src/preferences.rs:7,11,19
- bug-triage: #15
- confidence: high
- detail: The doc's claim still holds after the rewrite. "Break length", "Show the inbox count on Today until it is empty" and "Halfway cue during routine steps" are saved and shown in Settings and in the extension, but no client, server or core code reads them.
- searched: `grep -rn "break_minutes\|inbox_zero\|halfway_cue" --include='*.rs' --include='*.ts' --include='*.tsx' --include='*.js' crates clients community` (only preferences.rs, preference_fields.js and the per-routine `halfway_cue` column matched)

### "Focus length" preference is still ignored by the client
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/settings/preferences.md § The fields (Focus length row)
- code: clients/app/src/store.ts:25, clients/app/src/store.ts:1746
- bug-triage: #17
- confidence: high
- detail: The doc's simple case says the next focus session runs 40 minutes after the user changes Focus length. The client falls back to `FOCUS_MINUTES = 25` and never reads `focus_minutes`. The triage line numbers have drifted (now 25 and 1746).
- searched: `grep -rn "focus_minutes\|FOCUS_MINUTES" clients/app/src` (only types.ts report fields, store.ts:25,1746, focus.tsx import)

### Custom CSS is admin-only on the server, shown to every member, and silently reverts
- axis: server-vs-client
- kind: bug
- severity: medium
- doc: docs/behaviour/settings/preferences.md § Modifiers ("No preference is limited to the owner"), § Interactions (Permissions); docs/behaviour/settings/theme.md § Interactions (Permissions)
- code: crates/aquamarine-server/src/routes.rs:115-120, crates/aquamarine-server/src/routes.rs:122-135; clients/app/src/screens/settings.tsx:63,152; clients/app/src/store.ts:632-634
- bug-triage: #13 (related)
- confidence: high
- detail: `PATCH /me` removes `custom_css` and `custom_css_in_extensions` for anyone who is not owner or admin, without an error. The Theme tab shows the textarea and switch to every member. The member's CSS applies on their device, and the `takeMe` response then replaces it with the server's value, with no error note. Saved themes made by a member also have their CSS replaced by the stored one. theme.md § Edge cases already describes the saved-theme rule, but both docs still say every member can change every preference. This is partly a stale doc and partly a client gap: the field should be hidden or disabled for members.

### Role checks now exist on the server, but the client shows the controls to all members
- axis: server-vs-client
- kind: differs
- severity: medium
- doc: docs/behaviour/settings/webhooks.md § Interactions (Permissions); docs/behaviour/settings/connections.md § Interactions (Permissions); docs/behaviour/settings/ask-key.md § Modifiers and § Interactions (Permissions)
- code: crates/aquamarine-server/src/routes.rs:65-85 (`is_manager`, `require_manager`); crates/aquamarine-server/src/routes/settings_webhooks.rs:176,216,246; crates/aquamarine-server/src/routes/connections.rs:273,310,351,369; crates/aquamarine-server/src/routes/settings_ask.rs:72; clients/app/src/screens/settings/webhooks.tsx; clients/app/src/screens/settings/connections.tsx; clients/app/src/screens/settings/ask_key.tsx
- bug-triage: #13 (first half now stale)
- confidence: high
- detail: The docs and #13 say there is no role check on webhooks, connections or the Ask key. The Rust server now refuses these actions for non-managers with "Only workspace admins can do that." Only members.tsx:18 checks the role in the client. Every other group still shows Add, Disconnect, Save key and Remove to plain members, who get an error only after acting. The second half of #13 still holds: nothing writes `memberships.role` after the insert, so in practice only the owner is a manager.
- searched (for the role writer): `grep -rn "UPDATE memberships\|SET role" crates/aquamarine-server/src` (no match); `grep -rn "manager\|\.role\b" clients/app/src` (only members.tsx)

### Ask on/off and model can be changed by any member through /me, but only by managers through /settings/ask
- axis: server-vs-client
- kind: differs
- severity: low
- doc: docs/behaviour/settings/ask-key.md § Interactions (Permissions)
- code: crates/aquamarine-server/src/routes.rs:137-149; crates/aquamarine-server/src/routes/settings_ask.rs:72
- bug-triage: #13
- confidence: high
- detail: `ai_enabled` and `ai_model` are ordinary preferences in `PATCH /me` with no role check. The same keys sent to `/settings/ask` need admin or owner. A member can therefore turn Ask on, which spends the workspace's key, but cannot save a key.

### Number fields are clamped and an emptied field restores the old value
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/settings/preferences.md § Finishing, § While extended, § Edge cases (Number fields)
- code: clients/app/src/screens/preference_control.tsx:29-38
- bug-triage: #29 (the "emptied number sends 0" half is fixed in the app)
- confidence: high
- detail: The doc says typing 3 into Focus length is refused by the server and an emptied field sends 0. The app now clamps the value to min/max before saving, and text that does not parse saves nothing and puts the saved value back. The browser extension still sends `Number(n.value)` with no clamping (see the parity finding below). The "refused key drops the whole folded write" half of #29 is unchanged (store.ts:1705-1718).

### Browser extension options page differs from the app's Settings
- axis: platform-parity
- kind: differs
- severity: low
- doc: docs/behaviour/settings/preferences.md § Appearance tab
- code: clients/extension/options.js:183-187, clients/extension/options.js:232-245, clients/extension/options.js:274-278, clients/extension/options.js:191-198
- bug-triage: #29, #77 (accent item)
- confidence: high
- detail: The extension renders every field in `PREFERENCE_GROUPS`. It therefore shows direct "Theme" and "Accent" controls that the app hides on purpose (settings.tsx:64), plus Custom CSS for members, who are silently ignored by the server. Its number inputs send `Number("")` = 0 or out-of-range values, which the server refuses. Its timezone is a plain select, not the app's search picker.

### Nothing keeps the two preference_fields.js copies identical
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: docs/behaviour/settings/preferences.md § Open questions (kept tests `test/clients/preference_fields_test.rb`)
- code: clients/app/src/preference_fields.js:1-5; clients/extension/preference_fields.js:1-5
- bug-triage: none
- confidence: high
- detail: The files are identical today, and the header says "a Rails test keeps the two identical". The Rails tests are gone. No JS, Rust or CI file compares the two copies or checks the option lists against `preferences.rs`. The kept tests that the doc names (`account_preferences_test.rb`, `preference_fields_test.rb`) no longer exist.
- searched: `grep -rn "extension/preference_fields\|preference_fields.js" --include='*.rs' --include='*.ts' --include='*.js' --include='*.tsx' --include='*.yml' --include='*.json' --include='*.sh' .` (only imports and the two headers); `grep -rn preference_fields .github scripts bin` (nothing); `ls /home/phthallo/Documents/aquamarine/test` (no such directory)

### "Tasks from the journal" preference is not documented
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none (docs/behaviour/settings/preferences.md § The fields, General tab table lacks it)
- code: clients/app/src/preference_fields.js:55; crates/aquamarine-server/src/preferences.rs:45,91; clients/app/src/capture.ts:79,119
- bug-triage: none
- confidence: high
- detail: The General tab has a "Tasks from the journal" drop-down (Off, 17:00 to 22:00, default 18:00) with a hint. Capture reads it to list to-dos from the day's journal. No behaviour doc mentions it.
- searched: `grep -rn "journal_sweep\|Tasks from the journal" docs/behaviour` (no match)

### Timezone control is a search picker, not a drop-down
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/settings/preferences.md § The fields (Timezone row), § Edge cases
- code: clients/app/src/screens/preference_control.tsx:50-52; clients/app/src/screens/timezone_picker.tsx:33-40
- bug-triage: none
- confidence: high
- detail: The doc describes a drop-down of the browser's zones. The app now uses a popover where the user types part of a name or a GMT offset ("sydney", "gmt+10") and old IANA names are matched by their new names. The extension keeps a plain select.

### Smaller wording drift on the Appearance and Theme tabs
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/settings/preferences.md § The fields (Panels); docs/behaviour/settings/theme.md § Starting, § Custom CSS
- code: clients/app/src/preference_fields.js:27; clients/app/src/screens/settings/theme.tsx:144,211; clients/app/src/screens/settings/theme.tsx:52-59; clients/app/src/screens/settings.tsx:152
- bug-triage: none
- confidence: high
- detail: The Panels hint now ends "as a separate card". The preset hint is "Styles also change the layout. Font, density, panels and custom CSS are kept.". The Saved themes row has the hint "A theme keeps the preset, accent, font, density, panels, colours and custom CSS.". A saved theme's description adds "<style> style". On the Theme tab the custom CSS hint is "Loads after the colours above. Hover a colour's name for its variable, such as --bg.", not the token list.

### Applying or importing a theme still overwrites custom CSS
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/settings/theme.md § Open questions
- code: clients/app/src/theme.ts:268-270; clients/app/src/screens/settings/theme.tsx:127,223
- bug-triage: #30
- confidence: high
- detail: Still as triaged: `snapshotPrefs` sets `custom_css` to the snapshot's value, even when it is empty. For a member who is not a manager, the server drops that key, so the CSS is replaced only on screen until the response arrives.

### Ask key row: tab name, hint and Remove confirmation changed
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/settings/ask-key.md § Summary, § Starting, § Finishing (Remove), § Open questions
- code: clients/app/src/screens/settings/ask_key.tsx:31,38,43; clients/app/src/screens/settings.tsx:160-163
- bug-triage: #77 (Ask key item fixed)
- confidence: high
- detail: The doc puts the row on an "Ask" tab and quotes the hint "...typed on the Ask page.". The row is on the "AI" tab under "Search answers", and its hint says "Search page". Remove now asks "Remove the Anthropic API key?" with the body "Search stops answering questions until a key is saved again." The doc says it removes the key without asking, which is now wrong.

### Members: invitations always stay pending, but the hint and doc say a profile joins at once
- axis: server-vs-client
- kind: differs
- severity: medium
- doc: docs/behaviour/settings/members.md § The simple case, § Finishing (Invite), § Modifiers, § Edge cases
- code: crates/aquamarine-server/src/routes/members.rs:198-268; clients/app/src/screens/settings/members.tsx:59
- bug-triage: #77 (duplicate invitations item fixed)
- confidence: high
- detail: The server comment says "every address that is not a member yet gets a pending invitation, people with a profile too; they join only when they accept it". It always queues an invitation email. The client hint still says "Someone with a profile joins at once. Anyone else gets an email.", and the doc says the same. A second invite to the same address now reuses the pending invitation, although the email is sent again. Withdraw now asks "Withdraw the invite to <address>?" (members.tsx:32); the doc says it sends without asking.

### Webhook addresses on private networks are saved but never delivered, with no status shown
- axis: spec-vs-code
- kind: partial
- severity: low
- doc: docs/behaviour/settings/webhooks.md § Edge cases (Private addresses), § Open questions
- code: crates/aquamarine-server/src/routes/settings_webhooks.rs:97-101; crates/aquamarine-server/src/webhooks.rs:303-333; clients/app/src/screens/settings/webhooks.tsx:23
- bug-triage: #35 (half fixed), #77 (last delivery item still holds)
- confidence: high
- detail: Saving checks only that the address is http(s), valid and at most 2000 characters. Delivery now resolves the host and refuses private or local addresses unless the server allows them. The row still shows no last status, so a webhook to an internal address looks active and never fires.

### Passkeys still cannot be added
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/settings/passkeys-and-devices.md § Open questions
- code: clients/app/src/screens/settings/passkeys.tsx:46; crates/aquamarine-server/src/routes/web_app.rs:31-37
- bug-triage: #12
- confidence: high
- detail: "Open in browser" still opens `<server>/<account id>/settings/passkeys`. The Rust server serves only `/{account_id}/app...` under that prefix; `/settings/passkeys` exists only under `/api/v1`. No client code calls the registration API.
- searched: `grep -rn "settings/passkeys" crates/aquamarine-server/src --include='*.rs'` (only the API controller)

### Extension sessions are still not listed under Devices
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/settings/passkeys-and-devices.md § Open questions
- code: clients/app/src/screens/settings/devices.tsx:41-42; crates/aquamarine-server/src/routes/settings_devices.rs:186
- bug-triage: #77
- confidence: high
- detail: Still as triaged: the client lists kinds "device" and "browser" only, and the server still creates "extension" sessions.

### "Delete workspace" is shown to every member
- axis: server-vs-client
- kind: bug
- severity: low
- doc: docs/behaviour/start/workspaces.md
- code: clients/app/src/screens/settings.tsx:205-210; crates/aquamarine-server/src/routes/accounts.rs:309-340
- bug-triage: #76
- confidence: high
- detail: Still as triaged. The hint says only the owner can delete, but the button shows to everyone and a member is refused after confirming.

### Settings tabs and groups with no behaviour doc
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none (docs/behaviour/settings/preferences.md lists the tabs only by name)
- code: clients/app/src/screens/settings.tsx:195-204 (Workspace tab "Sync" group: "Server", "Last sync", "Sync now"); clients/app/src/screens/settings/about.tsx (About tab: client and server version, diagnostics report, recent failures)
- bug-triage: none
- confidence: medium
- detail: No behaviour doc describes the "Sync" group on the Workspace tab or what the About tab shows and does. Other groups on these tabs (Domains, Extensions, Import/Export, AI, account key) are owned by other areas' docs.
- searched: `grep -rn "Last sync" docs/behaviour` (no match); `grep -rli "diagnostic\|Copy report\|client version" docs/behaviour` (no match); `grep -rln '"About"' docs/behaviour` (only preferences.md, as a tab name)

### Workspace folder: deletes, renames, moves and new directories now reach the app
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/workspace-folder/workspace-folder.md § Finishing (Files to notes), § Interactions (History and undo, Containers), § Edge cases (first five items), § Open questions (three "Looks like a bug" items)
- code: clients/app/src/vault.ts:576-579 (comment), clients/app/src/vault.ts:596-624, clients/app/src/vault.ts:713-720
- bug-triage: #25 (looks fixed)
- confidence: high
- detail: `pull` now archives the note when its file is deleted. A file that is renamed or moved without other edits is found by the hash of its text, and the note is renamed and moved to match. An unknown directory becomes a folder page, with parent folders created as needed. The doc says each of these does nothing or duplicates the note, and #25 should be closed.

### Workspace folder: a rename and an edit in one pass archive the note and make a new one
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none (docs/behaviour/workspace-folder/workspace-folder.md § Edge cases)
- code: clients/app/src/vault.ts:596-610, clients/app/src/vault.ts:626-631
- bug-triage: none
- confidence: medium
- detail: A move is recognised only when the file's text hashes to what was last written. A file renamed and edited before the next run has no hash match. The old note is archived and the file becomes a new note, which loses the old note's id, publication and backlinks to that id. This is recoverable from the archive, but the user is not told.

### Workspace folder: empty-folder guard
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none (docs/behaviour/workspace-folder/workspace-folder.md § Edge cases)
- code: clients/app/src/vault.ts:586-588
- bug-triage: none
- confidence: high
- detail: When the folder has no notes but the index has some (for example an unmounted disk), the run stops with "The workspace folder has no notes in it. Nothing was changed." and the Folder row shows that error. Deleting every note file on purpose therefore archives nothing.

### Workspace folder: a failed watcher stops folder edits being read, with no error
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: docs/behaviour/workspace-folder/workspace-folder.md § Starting
- code: clients/app/src/platform.ts:84-88; clients/app/src/vault.ts:273-282, clients/app/src/vault.ts:295-298
- bug-triage: none
- confidence: medium
- detail: `localFs().watch` returns an unwatch function at once and swallows any error from the plugin's `watch`. Because `unwatch` is set, `run()` reads the folder only while `dirty` is true, and `dirty` is set only by the watcher. If the watch fails (permissions, inotify limit), file edits are never read until the app restarts or the folder changes, while the row keeps saying "Mirrored ...". Not confirmed at runtime.

### Workspace folder: Settings row button is "Try again", not "Retry"
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/workspace-folder/workspace-folder.md § Summary, § Starting
- code: clients/app/src/screens/settings.tsx:186-188
- bug-triage: none
- confidence: high
- detail: The button that shows after a failed run is labelled "Try again". `.aquamarine/settings.json` also now holds `widget_placement` (vault.ts:31), which preferences.md § Workspace folder does not list.

### Workspace folder: "belongs to another workspace" still compares saved paths only
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/workspace-folder/workspace-folder.md § Starting
- code: clients/app/src/vault.ts:209-212
- bug-triage: #83
- confidence: high
- detail: Still as triaged. It also strips only trailing `/`, not `\` (#73).

### Ask falls back to the 4 most recent pages, not 8
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/search/ask.md § While extended, § Edge cases
- code: crates/aquamarine-server/src/routes/ai/ask.rs:137-170
- bug-triage: #39
- confidence: high
- detail: #39 still holds. When nothing matches, the server sends the `NOTE_LIMIT / 2` = 4 most recently updated pages. Only folders and sections are left out (`kind = 'page'`). With no pages at all it answers 422 "No pages yet. Write some notes, then ask again."

### Ask screen text and the "not set up" state differ from the doc
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/search/ask.md § Finishing, § The interaction (state diagram)
- code: clients/app/src/screens/search.tsx:69,107-113,120
- bug-triage: none
- confidence: high
- detail: The sources heading is "Sources", not "From". On 403 the screen shows "Answers in search need a key. Add one under Settings, AI." and hides the Ask button. `notSetUp` is never reset, so after one 403 the button stays hidden until the screen is reopened, even after new text (the doc's diagram returns to the box). The 429 text is the server's message, which matches the doc.

### Search open questions can be settled from the code
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/search/search.md § While extended, § Interactions (Archived and locked state), § Open questions; docs/behaviour/search/ask.md § Starting
- code: crates/aquamarine-server/src/routes/views.rs:394-451; clients/app/src/screens/search.tsx:32-56,82; clients/app/src/store.ts:1878-1888,1912
- bug-triage: none
- confidence: high
- detail: The server leaves out archived pages, folders and sections (`archived_at IS NULL AND kind = 'page'`), archived projects and archived routines. Projects and routines have no limit. A generation counter makes sure an older answer never replaces a newer query's results. Offline local search also covers only active notes. Enter offline with no results does nothing.

### Search: locked notes cannot match by an empty title
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: docs/behaviour/encryption/locked-records.md (raised #37)
- code: clients/app/src/store.ts:1880
- bug-triage: #37 (looks refuted)
- confidence: medium
- detail: `localSearch` requires a non-empty query, and an empty title cannot contain a non-empty string, so an empty title never matches.

### Search: a project result skips the double-click rule
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/search/search.md § Finishing
- code: clients/app/src/screens/search.tsx:158
- bug-triage: none
- confidence: medium
- detail: Page, task and routine results are `#/` links, so the shell's link handler applies the double-click rule (shell.tsx:320). A project result is a button that calls `nav.open` directly, so it opens at once in the current tab and a second click does not open a new tab.

## Coverage

Read fully: docs/behaviour/settings/preferences.md, theme.md, workspace-folder/workspace-folder.md, search/search.md, search/ask.md, settings/members.md; settings/ask-key.md (lines 1-60 plus the permissions and open-questions lines); settings/webhooks.md (lines 1-60 plus the open-questions lines). Code read fully: clients/app/src/screens/settings.tsx, preference_control.tsx, settings/theme.tsx, settings/members.tsx, settings/webhooks.tsx, settings/connections.tsx, settings/passkeys.tsx, settings/ask_key.tsx, search.tsx, preference_fields.js (both copies, diffed), theme.ts, vault.ts, platform.ts localFs, clients/extension/options.js preference rendering, crates/aquamarine-server/src/preferences.rs, routes.rs (/me), routes/settings_ask.rs (lines 1-120), routes/ai/ask.rs (lines 1-200), routes/views.rs search, src-tauri/src/lib.rs, src-tauri capabilities.

Skimmed (summary and open-questions greps only): settings/connections.md, settings/passkeys-and-devices.md, settings/tags.md. Code skimmed: settings/devices.tsx (lines 1-80), settings/tags.tsx (grep), settings/about.tsx (first 40 lines), members.rs (invite and remove), settings_webhooks.rs validation, webhooks.rs delivery guard, accounts.rs delete (grep), export.rs (controller rules only), onboarding.rs preference params, store.ts updatePreferences/takeMe/search.

Not read: theme_styles.ts (preset CSS only), vault_import.ts, settings/export.tsx, settings/import.tsx, settings/ai.tsx, ai_history.tsx, account_key.tsx, collection_encryption.tsx, domains.tsx, extensions.tsx (owned by other areas' docs), keys.rs, settings_tags.rs, settings_passkeys.rs beyond its routes, settings_devices.rs beyond the kind lines. No "missing" claim is made about these files.
