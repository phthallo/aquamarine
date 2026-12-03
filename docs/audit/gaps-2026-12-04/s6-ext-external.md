# S6: extensions, external integrations, browser extension, foundations

Repo HEAD 138506f7. Static reading only.

## Extension API cross-check (docs/extensions/api.md vs host bridge)

Result: every `aquamarine.<family>.<method>` in api.md has a handler in `clients/app/src/extensions/host.ts` `HANDLERS` (lines 862-1023), and every handler is in `spec.json` and api.md. The 34 methods are notes.{list,get,search,mentioning,create,update}, tasks.{list,get,create,update,complete,reopen}, calendar.{list,create,update,delete}, routines.{list,get,start}, tags.list, workspace.{info,layout,view,open}, settings.{get,set}, records.{list,get,create,update,delete} and files.{put,get,delete}. Registrations widgets/commands/views.register and events.on are in `guest.js:79-112`. Every `ui.*` that api.md lists is in the frozen `ui.api` object in `ui.js:739-742`, and every member of that object is documented (`raw` and `escape` only inside the `ui.html` row). Neither direction has a missing method. The drift that remains is listed below.

### spec.json calendar.create args omit meeting_url and description
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/extensions/api.md § aquamarine.calendar
- code: clients/app/src/extensions/spec.json:31, clients/app/src/extensions/host.ts:1050
- bug-triage: none
- confidence: high
- detail: The api.md header says it describes spec.json. api.md lists `meeting_url, description` for calendar.create, but spec.json's args omit them. The host accepts both (`EVENT_FIELDS`). api.md matches the code, and spec.json is behind.

### workspace.open also works during a view action
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/extensions/api.md § aquamarine.workspace; spec.json workspace.open
- code: clients/app/src/extensions/host.ts:630-633 (viewAction increments commandsRunning), host.ts:941
- bug-triage: none
- confidence: high
- detail: api.md and spec.json say that workspace.open "only works while one of the extension's commands runs". viewAction raises `commandsRunning` too, so it also works inside a view's `action`. guide.md §4 already says "a command or a view action".

### data-url accepts http: as well as https:
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/extensions/api.md § Registrations (views.register)
- code: clients/app/src/extensions/open_url.ts:10
- bug-triage: none
- confidence: high
- detail: api.md says `data-url` is for "an `https:` page", or a mailto or tel address. The code also accepts `http:` after a confirm, as guide.md §6 says. The two docs disagree with each other.

### aquamarine.apiVersion, app.version and manifest are undocumented
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none
- code: clients/app/src/extensions/guest.js:116-117
- bug-triage: none
- confidence: high
- detail: The guest object exposes `apiVersion`, `app.version` and `manifest` (all of the manifest except collections). No extension doc mentions them.
- searched: `grep -rn "apiVersion\|app.version\|aquamarine.manifest" docs/extensions community/CONTRIBUTING.md` (no hits)

### An extension that reads notes cannot write tasks, routines or calendar while notes are encrypted
- axis: spec-vs-code
- kind: undocumented
- severity: medium
- doc: docs/extensions/api.md (none); docs/extensions/guide.md (none)
- code: clients/app/src/extensions/host.ts:118, host.ts:800, host.ts:806-812, host.ts:455-464
- bug-triage: none
- confidence: high
- detail: If an extension holds `read:notes` and notes are end-to-end encrypted, the host refuses tasks.*, routines.start and calendar writes ("notes are end-to-end encrypted, so an extension that reads them cannot use …"). The calendar writes are allowed only when calendar events are encrypted as well. Plain collections show a warning to encrypt them. Any extension that combines read:notes with write:tasks or write:calendar hits this. No extension doc mentions it.
- searched: `grep -rn "encrypted\|plain" docs/extensions/*.md community/CONTRIBUTING.md` (hits only about record and image storage)

### Registering an extension needs a workspace admin
- axis: server-vs-client
- kind: undocumented
- severity: medium
- doc: docs/extensions/api.md § Extension records; docs/behaviour/extensions/manage-extensions.md § Becoming extended
- code: crates/aquamarine-server/src/routes/extensions.rs:25-26, extensions.rs:259, extensions.rs:339; clients/app/src/extensions/host.ts:365 (enable calls registerData), host.ts:467-478
- bug-triage: #13 (partly fixed for this route)
- confidence: high
- detail: `PUT` and `DELETE /extensions/<id>` call `require_manager`, and `GET` needs `read:settings`. When a non-admin member enables an extension that declares collections, the request fails with "Only workspace admins can do that.". The Settings screen still shows them Enable (`screens/settings/extensions.tsx` has no role check). api.md mentions only `write:settings`, and the behaviour doc mentions no role.

### MCP tool arguments notes_create.kind and tasks source_anchor are undocumented
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/extensions/api.md § MCP server › Tools; docs/behaviour/external/mcp-server.md § Finishing
- code: crates/aquamarine-server/src/routes/ai/workspace.rs:91, workspace.rs:157-167
- bug-triage: none
- confidence: high
- detail: `notes_create` takes `kind` (page, folder or section) and can create folders and sections. The task tools take `source_anchor`. api.md's argument lists include neither, and mcp-server.md says nothing about folder creation.

## MCP server

### Disabling an extension does not remove its MCP tools
- axis: spec-vs-code
- kind: differs
- severity: medium
- doc: docs/behaviour/external/mcp-server.md § Modifiers ("Disabling the extension removes them from the next list")
- code: clients/app/src/extensions/host.ts:396-406 (disable never calls DELETE), host.ts:332-345 (uninstall does), crates/aquamarine-server/src/routes/ai/extension_tools.rs:117-125
- bug-triage: none
- confidence: high
- detail: The server lists the tools of every row in `extension_installs`, and Disable leaves that row in place. Only Uninstall removes it, and only by a manager (see above), with the failure ignored. manage-extensions.md says the same as the code, so mcp-server.md is the wrong doc, unless the product wants Disable to hide the tools, in which case the code is wrong.

Other checks matched the code. GET and DELETE answer 405 "only POST is supported" (endpoint.rs:151), invalid JSON answers 400 (endpoint.rs:168), the resource list is capped at 200 (endpoint.rs:608) and "no workspace" is a 403 (endpoint.rs:227). The tool set and scopes in workspace.rs:72-330 match the doc, and `notes_move` and `notes_archive` are hidden from MCP (workspace.rs:63).

## API tokens

### The failed-token limit counts only key-carrying tokens
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/external/api-tokens.md § Finishing › Failed checks
- code: crates/aquamarine-server/src/auth.rs:110-140, auth.rs:553-571
- bug-triage: none
- confidence: high
- detail: The doc says more than 20 wrong tokens in 10 minutes from one address gets a 429. Only `aqm_` tokens (tokens with keys) are counted. A wrong plain device token goes to `resume` with no throttle, so guesses at ordinary tokens are never limited. This is likely ported as it was in Rails (the comment names `TokenThrottle`), which would make it a doc imprecision, not a regression.
- searched: `grep -rn "TOO_MANY_REQUESTS" crates/aquamarine-server/src` (only auth.rs aqm_ path, sign_in.rs, sessions.rs, published.rs, ai/ask.rs, ai/suggestions.rs); `grep -rn "rate_limits\." crates/aquamarine-server/src` (published.rs, suggestions.rs only)

### Devices is under Settings → Account
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/external/api-tokens.md § Summary, The simple case; docs/behaviour/browser-extension/extension-sign-in-and-options.md
- code: clients/app/src/screens/settings.tsx:208-216
- bug-triage: none
- confidence: high
- detail: The docs say "Settings, Devices". Devices is now a group on the Account tab. The browser extension's own hint already says "Settings, Account" (options.html:71).

### The device list shows expiry, last use and held keys
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/external/api-tokens.md § Open questions ("whether a token made with an expiry shows its expiry"; "should a token's last use be shown")
- code: clients/app/src/screens/settings/devices.tsx:44-52
- bug-triage: none
- confidence: high
- detail: Each row's hint already shows "added …, used … from <ip>, expires <date>, keys for …". Both open questions are settled in the code.

### The Devices screen still makes only full-access tokens
- axis: spec-vs-code
- kind: partial
- severity: low
- doc: docs/behaviour/external/api-tokens.md § Edge cases
- code: clients/app/src/screens/settings/devices.tsx:53-60, crates/aquamarine-server/src/routes/docs.rs:401
- bug-triage: #40
- confidence: high
- detail: This is still present. The extension sessions that are still missing from the list are #77.

## Integrations

### Connections need a workspace admin, but the screen shows the buttons to everyone
- axis: server-vs-client
- kind: undocumented
- severity: medium
- doc: docs/behaviour/external/integrations.md § Interactions › Permissions; § Open questions ("who may connect or disconnect … Not confirmed")
- code: crates/aquamarine-server/src/routes/connections.rs:273, 310, 351, 369; clients/app/src/screens/settings/connections.tsx (no role check)
- bug-triage: #13 (fixed on the server for connections and webhooks)
- confidence: high
- detail: Connect, the settings PATCH, "Sync now" and Disconnect each call `require_manager`. A plain member sees every button and gets "Only workspace admins can do that." after pressing one. The doc's open question can be closed. The client should hide the buttons, or the doc should describe the refusal.

Checked against the server with no difference found: the capture emoji defaults to `white_check_mark`, Slack titles are cut at 140 characters and the reply reads "Done: <title>". The reply_on_done and push_tasks settings default to on (connections.rs:64-111). The 5-minute SyncAll job (queue.rs:470) compares against sync_interval_minutes (5 to 120, preferences.rs:246). Pushes get 5 attempts (webhooks.rs:158). Slack's 5-minute signature window is routes/integrations.rs:375, the slash command replies "Added to your Aquamarine inbox." (routes/integrations.rs:462), the "<Provider> sync failed" notification is integrations.rs:611 and the client's "Sync started" note, "Not set up on this server" and "Disconnect <provider>?" are in connections.tsx. Not checked: the daily plan's post time, Google and Todoist field mapping, and conflict handling.

## Manage extensions (docs/behaviour/extensions/manage-extensions.md, checked against Slint commit 90841c9)

### The Extensions group is shown in the web app too
- axis: platform-parity
- kind: stale-doc
- severity: medium
- doc: manage-extensions.md § Summary, Modifiers ("Web app: The group is not shown")
- code: clients/app/src/main.tsx:30, clients/app/src/screens/settings.tsx:221-228
- bug-triage: none
- confidence: high
- detail: The host is built for every platform, and the Extensions group is always on the Integrations tab. Only the extensions folder needs the desktop file system.

### Extensions in the workspace folder are supported
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: manage-extensions.md § Summary, Workspace folder, Interactions
- code: clients/app/src/extensions/host.ts:41, 235-262; clients/app/src/screens/settings/extensions.tsx:91, 106, 125-128
- bug-triage: none
- confidence: high
- detail: The doc says workspace-folder extensions are not supported. The app scans `<folder>/.aquamarine/extensions/` and offers "Rescan folder". It shows "Folder skipped" rows and "From the extensions folder". guide.md and STATUS.md describe this.

### Sign-out revokes extension tokens and Uninstall removes the registration
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: manage-extensions.md § Edge cases, Open questions ("Looks like a bug")
- code: clients/app/src/extensions/host.ts:167-171, 409-424 (revokeAll on sign-out), host.ts:332-345 (uninstall DELETE)
- bug-triage: none
- confidence: high
- detail: The doc reports two bugs: sign-out does not revoke tokens, and Disable and Uninstall do not remove the registration. Sign-out now ends every extension token with `DELETE /session`, and Uninstall now sends `DELETE /extensions/<id>`. Only Disable still leaves the registration and its tools (see MCP above).

### The server serves the community index
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: manage-extensions.md § Open questions ("The code that answers them is not in the server yet")
- code: crates/aquamarine-server/src/routes/community.rs:18-35
- bug-triage: none
- confidence: high
- detail: `GET /extensions/*path` serves `community/` (AQUAMARINE_COMMUNITY_DIR).

### The index list and the prompts differ from the doc
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: manage-extensions.md § The simple case, Starting, Finishing
- code: clients/app/src/screens/settings/extensions.tsx:47, 53-64, 83, 113-118
- bug-triage: none
- confidence: high
- detail: An installed entry disappears from the index list. There is no "Installed" badge, entries show no version but do show the author, and "None installed" has no hint. The Enable prompt names scopes in words ("read notes") rather than as `read:notes`. A held update asks at once with "Allow <name> more access?" / "It now also asks to: …". It does not show a "This version also asks to:" row. A start failure appears as text in the row's hint, with no "Failed" badge or "Did not start:" prefix.

### An update the server refuses still replaces the old version
- axis: spec-vs-code
- kind: differs
- severity: medium
- doc: manage-extensions.md § Finishing › Update ("if the server refuses, the old version stays installed and the error shows")
- code: clients/app/src/extensions/host.ts:313-330 (install writes the new code, then restarts), host.ts:446-448 (registerData runs after start, asynchronously)
- bug-triage: none
- confidence: high
- detail: `install()` saves and restarts the new version before anything is registered. If the registration fails, the new version keeps running and the row shows "The server did not take its data: …". Its records calls may then fail against the old schema, and no copy of the old version is kept. The doc was written from the Slint branch (90841c9), so this is most likely a Slint behaviour that was never ported to Solid. Treat it as wrong code if the doc's behaviour is wanted.

### A widget whose extension is off says "Unknown widget"
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: manage-extensions.md § Finishing › Disable; extension-views-and-widgets.md § Starting
- code: clients/app/src/screens/workspace.tsx:160-162, 541; clients/app/src/extensions/host.ts:600-603
- bug-triage: none
- confidence: high
- detail: A widget's definition comes only from running extensions, so after Disable its pane shows "Unknown widget" and does not say the extension is off or how to turn it on. Views say "This tab's extension is not running. Turn it on in Settings → Extensions." (view.tsx:169).
- searched: `grep -rn "not running" clients/app/src --include='*.ts' --include='*.tsx'` and `grep -rn "not running" clients/app/src/extensions/frame.js` (no widget message)

### The kept tests cited do not exist
- axis: status-claim
- kind: stale-doc
- severity: low
- doc: manage-extensions.md, community-extensions.md, extension-records.md, extension-views-and-widgets.md § Open questions
- code: crates/ (only aquamarine-contract, aquamarine-core, aquamarine-server)
- bug-triage: none
- confidence: high
- detail: The tests named in `crates/aquamarine-app/tests/…` and `crates/aquamarine-ext/tests/…` are gone with the Slint client.
- searched: `ls /home/phthallo/Documents/aquamarine/crates` → aquamarine-contract aquamarine-core aquamarine-server; `ls crates/aquamarine-ext crates/aquamarine-app` → no such directory

## Community extensions

### Versions and rendering model are from the Slint branch
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/extensions/community-extensions.md § Summary, Starting, Not supported yet
- code: community/index.json, community/*/manifest.json, clients/app/src/extensions/ui.js:319-331 (image, imageInput), host.ts:646-710 (references), clients/app/src/screens/reference_picker.tsx, clients/app/src/extensions/open_url.ts
- bug-triage: none
- confidence: high
- detail: The doc lists Word count 2.0.0, Recipes 2.0.0 and People 3.0.0, which "draw kit trees, not HTML". The repo ships 1.0.0, 1.7.0 and 2.3.0, which return HTML. The whole "Not supported yet" list now exists: images, note, tag and record pickers, "Linked from" (`ui.mentions`), the `%` and `@` reference picker and opening web addresses. The index descriptions mention photos and the notes that mention each recipe.

### "Count every note" moves the person to Settings and never shows the total
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: community-extensions.md § The simple case, While extended; extension-views-and-widgets.md § The simple case
- code: community/word-count/main.js:17-35
- bug-triage: none
- confidence: high
- detail: The doc says the widget then shows "Every note: N words" and that the command returns a toast. The widget never reads `lastTotal`. The command saves the total, then calls `workspace.open("settings")`, so the active tab jumps to Settings and no count appears anywhere. The compact-tile layout the doc describes is also absent. `git show 90841c9:community/word-count/main.js` has the total line and the compact layout, so this is a Slint-only improvement that was never ported. docs/rewrite/solid-port.md has no extension entry for it (`grep -in extension docs/rewrite/solid-port.md` returns nothing).

## Extension records, views, reference picker

### Extension records and files work in the app
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/extensions/extension-records.md § Summary, Becoming extended, Modifiers (Web app), Edge cases, Open questions
- code: clients/app/src/extensions/host.ts:959-1022 (records.*, files.* through `ext.api`, the extension's own token), host.ts:446
- bug-triage: none
- confidence: high
- detail: The doc says `records.*` and `files.*` reject with "is not available in this version of the app yet", the person's session is used, and extensions do not run on the web. In fact every method is answered with the extension's own token (`new Api({ token })`), encrypted collections are sealed on the device, and the web app runs extensions too.

### Views and widgets are sandboxed HTML on desktop and web
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/extensions/extension-views-and-widgets.md (whole document)
- code: clients/app/src/extensions/sandbox.ts, frame_host.ts, widget.tsx:16-22 (DOMPurify), host.ts:30-37 (5 s call, 20 s view, 2 min command, 200 KB), view.tsx:129-131 (toast with Undo), preference_fields.js:31
- bug-triage: none
- confidence: high
- detail: The doc describes an embedded JS engine returning component trees, desktop only, toasts without Undo and "<method> is not available" errors. It also says the "custom CSS in extensions" preference does nothing. The code runs a Web Worker inside a sandboxed iframe on both platforms, sanitises HTML, gives view renders 20 s, adds an Undo button to toasts and applies custom CSS to frames when that preference is on (frame_host.ts:88). guide.md and api.md are current.

### The reference picker exists
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/extensions/reference-picker.md (whole document: "not built")
- code: clients/app/src/screens/reference_picker.tsx:1-158, clients/app/src/extensions/manifest.ts:98-140, host.ts:646-710
- bug-triage: #56 (labels after rename, related)
- confidence: high
- detail: Typing a claimed prefix or `keyword:` opens a list of the extension's records, asks which extension when several claim the prefix, and inserts a pill. Manifest `references` and `links` are validated and used. guide.md §7 describes all of this, and the behaviour doc should be rewritten from it.

## Browser extension

### Rejected-token message and Settings path
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: capture-from-the-browser.md § Cancel and interrupt; extension-sign-in-and-options.md § Device token, Cancel and interrupt
- code: clients/extension/popup.js:113, clients/extension/options.js:303-305, options.html:71
- bug-triage: #41
- confidence: high
- detail: The popup now says "The server rejected the token. Make a new one under Settings, Account.". The options page says "Token rejected", and its hint says "Settings, Account". The doc quotes "Token rejected. Check Settings > Devices" for both. The 401 still keeps the token (#41).

### A right-click on a link uses the page title, not the link text
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: capture-from-the-browser.md § Finishing, Modifiers ("Right-click on a link: Title is the link text")
- code: clients/extension/background.js:43-46
- bug-triage: none
- confidence: high
- detail: With no selection the title is `tab.title || link`, so the task takes the page's title and the link address goes in the notes. `info.linkText` is never read. The browser docs come from Rails commit ba92538, and this file is unchanged in kind, so the doc's claim was wrong from the start (stale-doc) unless the link text is wanted (then the code is wrong). Chrome has no `linkText`, Firefox does.

### The options page keeps the token and clears it when the server changes
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: extension-sign-in-and-options.md § Device token ("The token field is cleared"), Edge cases ("old token … is not cleared … Not confirmed"), Open questions
- code: clients/extension/options.js:9-10, 17-27, 51-61
- bug-triage: none
- confidence: high
- detail: The token field is filled with the stored token on open and is not cleared after Connect. A new server address clears the token, account and cursor at once. The address is trimmed, trailing slashes are dropped, and plain http is refused except for localhost. The doc marks the last three as unknown.

### The options page has a "Search answers" group, not "Ask"
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: extension-sign-in-and-options.md § Preferences, AI and MCP
- code: clients/extension/preference_fields.js:68-73
- bug-triage: none
- confidence: high
- detail: The group is "Search answers", and its field reads "Answer questions about this workspace with Claude", with a Model text field.

### "Open Aquamarine" link still has no route
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: capture-from-the-browser.md § Open questions
- code: clients/extension/popup.js:48, crates/aquamarine-server/src/routes/web_app.rs:31-33
- bug-triage: #34
- confidence: high
- detail: The Rust server has the same routes as Rails had: `/{account_id}/app[/…]` exists and `/{account_id}/today` does not.

## Foundations

### Switching workspace now warns about waiting writes
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/foundations/records-and-sync.md § Cancel and interrupt (Switch workspace, Signed out), Open questions
- code: clients/app/src/screens/confirm.tsx:14-20; shell.tsx:447, 560, 576; settings.tsx:80, 171; onboarding.tsx:57, 109; gate.tsx:368
- bug-triage: #1 (partly fixed)
- confidence: high
- detail: Every switch, join, create and sign-out path calls `confirmLeave`, which asks "N changes haven't synced yet … Leaving this workspace now discards them.". The outbox is still cleared after the person confirms (store.ts:2221-2225). Deleting a workspace has no such check: `deleteWorkspace` in screens/settings.tsx:97-111 confirms only about published pages. The doc says "with no warning" and that sign-out does not mention waiting writes.

### A conflict copy compares the body against the edit's base
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: records-and-sync.md § Finishing › Conflict copy
- code: clients/app/src/store.ts:1033-1051, 1344-1354, 1152-1156
- bug-triage: #9, #10 (both look fixed)
- confidence: high
- detail: The doc says the copy is decided by the server's updated time, so a title, tag or favorite change elsewhere counts. A body edit now carries `base_body`, and a copy is made only when the server's body differs from both the base and the body being sent. After making a copy the client takes the server's body as the new base, so a retry does not make a second copy.

### Publishing with queued edits sends them first or refuses
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: records-and-sync.md § Interactions › Publishing ("A note published with edits still queued is published with those edits")
- code: clients/app/src/store.ts:1387-1394
- bug-triage: none
- confidence: high
- detail: `publish` sends the outbox first. If that page still has an edit waiting, it refuses with "Not published: this page has edits that haven't synced yet."

### Note texts in records-and-sync are out of date
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: records-and-sync.md § While extended, Finishing
- code: clients/app/src/screens/shell.tsx:102-103, clients/app/src/store.ts:859
- bug-triage: none
- confidence: high
- detail: The offline note reads "Can't reach the server. Changes are saved on this device and sync once you're back online." The doc quotes "kept … when it's back". The published-elsewhere refusal reads "Not archived: this page was published from another device." The doc quotes "Not moved to trash: …".

### Timeouts, rate limits and 401s keep a write queued
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: records-and-sync.md § Finishing › Refused ("Any answer other than unreachable or signed out refuses the write")
- code: clients/app/src/store.ts:861-866
- bug-triage: none
- confidence: high
- detail: Answers of 408, 425 and 429 also leave the write first in the outbox for the next sync. They do not revert it. The doc's list of exceptions names only "unreachable" and "signed out".

### Sidebar screens and Ctrl+number shortcuts changed
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/foundations/navigation.md § Screens and routes
- code: clients/app/src/screens/shell.tsx:82-92, 280-283, 380
- bug-triage: none
- confidence: high
- detail: The sidebar's fixed entries are Today, Calendar, Lists (tasks) and Notes (pages), so Ctrl+1 to Ctrl+4 open those, in that order. Routines, Inbox, Focus and Search are optional entries. The doc lists Today, Tasks, Calendar, Routines and Pages on Ctrl+1 to Ctrl+5. The number shortcuts work only where `desktopKeys()` is true.

### Ctrl/Cmd+P opens the palette only on the desktop
- axis: platform-parity
- kind: differs
- severity: low
- doc: docs/behaviour/foundations/actions-and-input.md § Starting › Keys
- code: clients/app/src/screens/shell.tsx:269
- bug-triage: #84 (related: it says Ctrl/Cmd+P "still work" as the way out on macOS, which is not true in the web app)
- confidence: high
- detail: Ctrl/Cmd+K and Ctrl/Cmd+Shift+F open the palette everywhere, but P is checked only behind `desktopKeys()`. The other numbers checked: a 225 ms double-click window with a 150 to 800 ms preference (click_open.ts:7, preference_fields.js:38), note durations of 2.5, 6 and 8 s (notify.ts:27) and Alt+K or Cmd+K (palette.tsx:41-45).

## Code with no doc

### Settings deep link to one extension
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none
- code: clients/app/src/screens/settings/extensions.tsx:32-38, 85
- bug-triage: none
- confidence: medium
- detail: Settings can open with one extension's row scrolled into view and highlighted (`focus` prop). No behaviour doc describes which links use it.

### The extension files REST routes are not in api.md
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/extensions/api.md § Extension records (lists only the records routes)
- code: crates/aquamarine-server/src/routes/extension_files.rs:38-41, crates/aquamarine-server/src/routes/extension_encryptions.rs:44-52
- bug-triage: none
- confidence: high
- detail: `POST /extensions/<id>/files` and `GET`/`DELETE /extensions/<id>/files/<id>` back `files.*`. api.md documents the client calls but not these routes. The `/extensions/…/encryption/…` routes belong to the encryption docs, which were not checked here.

## Coverage

Not read, so they need another pass: docs/extensions/components.md (only its builder names were checked through api.md), docs/behaviour/foundations/navigation.md lines 70-160 and docs/behaviour/external/published-pages-for-visitors.md.

Read fully: docs/extensions/api.md; docs/behaviour/extensions/manage-extensions.md, community-extensions.md, extension-records.md, extension-views-and-widgets.md, reference-picker.md (first 60 lines plus the structure); docs/behaviour/external/mcp-server.md, api-tokens.md, integrations.md; docs/behaviour/browser-extension/capture-from-the-browser.md, extension-sign-in-and-options.md; docs/behaviour/foundations/records-and-sync.md, actions-and-input.md; docs/extensions/guide.md. Code read fully: clients/app/src/extensions/spec.json, guest.js, host.ts (lines 1-480 and 580-1070), screens/settings/extensions.tsx, screens/settings/devices.tsx, clients/extension/{manifest.json,background.js,popup.js,popup.html,api.js,options.js (1-200)}, community/word-count/main.js, crates/aquamarine-server/src/routes/ai/workspace.rs tools(), endpoint.rs header.

Skimmed: docs/behaviour/foundations/navigation.md (first 70 lines), docs/behaviour/external/public-site-and-docs.md (first 60), email.md (first 40), published-pages-for-visitors.md (not read), docs/extensions/components.md (not read beyond the api.md cross-check of names); ui.js (export list and createUi only); connections.rs, integrations.rs, slack.rs, google.rs, todoist.rs (grep for constants and messages only); extension_records.rs, extensions.rs (constants, scope rules, require_manager); auth.rs (throttle); store.ts (outbox, conflict, publish, switch and sign-out paths only); community/people and recipes (manifests only); webhooks.rs (private-address check only: bug-triage #35 looks fixed in Rust, webhooks.rs:303-333, outside this area's docs).
