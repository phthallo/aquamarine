# S5: AI, encryption, calendar, today, routines

HEAD 138506f7. Static reading only.

## Privacy and encryption

### The event sheet sends an encrypted event's title to the server in plain to be parsed
- axis: server-vs-client
- kind: bug
- severity: high
- doc: docs/privacy-model.md § 1.1 (CalendarEvent `title` sealed), § 5 (no parse path listed)
- code: clients/app/src/screens/calendar.tsx:665-674, :676-681, :733, clients/app/src/api.ts:330, crates/aquamarine-server/src/routes/captures.rs:44, :528-552
- bug-triage: none
- confidence: high
- detail: `parseNow()` posts the typed title to `POST /parse` 300 ms after each pause in typing. `save()` calls it once more for every event that is not from a connected calendar. It does not check whether `calendar_events` is sealed. A newly opened sheet has no parsed value, so even saving an existing encrypted event with an unchanged title sends that title. The server does not store it, but reads it in plain on each request. The task path makes the opposite choice on purpose: note_suggestions.tsx:305-306 says a title from an encrypted note "is not sent to be parsed", and it passes `parseTitle: false`. privacy-model.md lists the parser only as a tasks scope (line 201), not as a path that sealed event text takes.

### Tasks made from an encrypted note's sentences are stored in plain; privacy-model § 5 does not list this path
- axis: spec-vs-code
- kind: undocumented
- severity: medium
- doc: docs/privacy-model.md § 5; § 6 question 6
- code: clients/app/src/screens/note_suggestions.tsx:311, :319, clients/app/src/sweep.ts:99-106, clients/app/src/capture.ts:101-111
- bug-triage: none
- confidence: high
- detail: Note suggestions build a task title from words of a sealed note and save it. With Auto, which is the default for tasks (suggest_setting.ts:147), this happens with no click; so do the sweep's "add" and the capture chat's tasks. Tasks are plain by design (§ 1.2, open question 6). § 5, though, lists the ways plaintext reaches the server and does not say that sealed note text becomes plain task titles, often automatically. The suggestions setting is off by default in an encrypted workspace (suggest_setting.ts:55-58), which limits the device-side path once the user turns it on.

### Capture chat sends journal text in plain to ai_runs and the model with no encrypted-workspace opt-in
- axis: server-vs-client
- kind: differs
- severity: high
- doc: docs/privacy-model.md § 5 "In-app AI assistant"; docs/behaviour/ai/note-suggestions.md § "In a workspace whose notes are encrypted"
- code: clients/app/src/capture.ts:173-195, clients/app/src/screens/today_timeline.tsx:236-237, crates/aquamarine-server/src/routes/ai/runs.rs:45-62, crates/aquamarine-server/src/routes/extension_encryptions.rs:914-975
- bug-triage: none
- confidence: high
- detail: Every capture-chat message, including the Today tray's "Write to today's note" box, is written into the daily note, which is sealed in an encrypted workspace. With AI on, the same text is then sent as `aiRun(text, {capture: true, ...})`, so it goes to the model provider and is stored in plain in `ai_runs.prompt`. The only gate is `store.aiEnabled` (capture.ts:179). Note suggestions send the same kind of text only after a separate "Check with AI" opt-in that names every receiving host, and the server refuses them without `allow_sealed` (suggestions.rs:470-478). Capture runs have no such gate or warning. The UPDATE in `redact_ai_history` sets only `transcript`, `question` and `reply`, so `ai_runs.prompt` and `context` are never cleared. It also runs only once, when a collection first becomes sealed. Runs made later keep their prompts in plain. privacy-model.md describes AI prompts generically and does not say that journal entries, which the user sees as sealed note text, take this path. Either gate capture runs like suggestions or list the path in privacy-model § 5.

### "Ask about this…" answers are sealed on the note but kept in plain in ai_runs
- axis: server-vs-client
- kind: differs
- severity: medium
- doc: docs/privacy-model.md § 1.2 (AiRun row); STATUS.md:110-111 ("Answers to 'ask about this' stay on the device")
- code: clients/app/src/note_comments.ts:74-95, clients/app/src/api.ts:274-277, crates/aquamarine-server/src/routes/page_ai_comments.rs:149-160
- bug-triage: none
- confidence: high
- detail: askAbout saves the quote, question and answer as a page AI comment, sealed under the pages key when notes are encrypted. It also calls `aiRun(question, {selection: quote, page_id, light: true})`, so the same quote, question and reply stay in plain in `ai_runs`. This path needs the "Check with AI" opt-in in an encrypted workspace (note_suggestions.tsx:369-371). The opt-in copy says only that "Paragraphs are sent to <host>"; it does not say that they are stored in plain on the server. STATUS.md is wrong: the answers are stored on the server, not kept on the device.

### privacy-model.md has no rows for the tables added since the Rails port
- axis: status-claim
- kind: stale-doc
- severity: medium
- doc: docs/privacy-model.md § 1 (header: "each row must stay true or change on purpose")
- code: crates/aquamarine-server/src/routes/suggestion_decisions.rs:1-9, crates/aquamarine-server/src/routes/page_ai_comments.rs:54, crates/aquamarine-server/src/routes/calendar.rs:62-64, crates/aquamarine-server/src/preferences.rs:91-92
- bug-triage: none
- confidence: high
- detail: The document still cites Rails paths (`app/models/...`, `db/schema.rb`) for almost every row. It has no rows for `suggestion_decisions.data` (suggestion text up to 500 characters, sealed when pages are sealed), `page_ai_comments.data` (sealed likewise), the per-kind suggestion counts, `calendar_events.timezone` (plain), `tasks.source_anchor`, `tasks.created_by`, or the `journal_swept_on` preference. The sealed handling in code is correct for decisions and comments, but the document is the stated check for privacy changes and does not list them.
- searched: `grep -n -i "suggestion\|comment\|timezone\|source_anchor\|created_by\|journal" docs/privacy-model.md`. It matched line 69 (`users.timezone`), line 83 (decision model) and line 93 ("HTML comments" in publications). None of these is the tables above.

### Decision-model module comment says encrypted text never reaches it
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: none (code comment)
- code: crates/aquamarine-server/src/routes/ai/decision.rs:4-6, crates/aquamarine-server/src/routes/ai/suggestions.rs:489-491
- bug-triage: none
- confidence: high
- detail: decision.rs says "no text from a workspace whose notes are encrypted is ever sent to it". suggestions.rs sends text to the decision model under `allow_sealed`, which privacy-model.md:83 and note-suggestions.md also say. The comment is wrong.

### Ctrl+Shift+J has no separate behaviour; the selection is always sent
- axis: spec-vs-code
- kind: differs
- severity: medium
- doc: docs/behaviour/ai/ai-bar.md § Summary, Starting, Modifiers ("Ctrl/Cmd+J: Records only")
- code: clients/app/src/screens/shell.tsx:254-259, clients/app/src/screens/ai_bar.tsx:424-433, clients/app/src/screens/ai_layouts.tsx:24-29, clients/app/src/screens/settings/ai.tsx:56
- bug-triage: none
- confidence: high (for the bar and for the pill, in-place and docked/command inputs, which use `useScreenContext` at ai_layouts.tsx:151, :490, :595; a follow-up typed in an anchored card sends no selection, ai_layouts.tsx:434)
- detail: The shell treats Mod+J and Mod+Shift+J the same (`e.key.toLowerCase() === "j"`, with no shift check). The bar and the layouts collect context with `collectContext(route, true)` on every selection change, so whatever text is selected goes with the question either way. The bar shows "With selected text" as it happens. The doc and the Settings hint ("Mod+Shift+J sends the selection with the question") both promise that plain Ctrl+J sends only records. In an encrypted workspace, a plain Ctrl+J therefore sends decrypted selected text to the provider and `ai_runs`.

### Bug #33 is fixed: the encryption copy now says titles are encrypted
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/encryption/account-key.md § Open questions
- code: clients/app/src/screens/settings/account_key.tsx:11-15
- bug-triage: #33
- confidence: high
- detail: The Notes row now reads "Titles and bodies are encrypted on this device...". The doc's open question and bug #33 describe the old copy.

### Bug #36 still holds: an extension collection is encrypted without sending the outbox first
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/encryption/encrypt-a-collection.md § Becoming extended
- code: clients/app/src/screens/settings/account_key.tsx:79 (core collections flush), clients/app/src/screens/settings/collection_encryption.tsx (no flush)
- bug-triage: #36
- confidence: high
- detail: Still true at HEAD. Only the core collections call `store.flush()` before they re-encrypt.

## AI

### The AI bar doc describes one panel; the app has four per-device layouts, with a floating pill and cards as the default
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/ai/ai-bar.md § Summary, Starting, Finishing
- code: clients/app/src/ai_layout.ts:3-34, clients/app/src/screens/ai_layouts.tsx:1-633, clients/app/src/screens/shell.tsx:118-127, clients/app/src/screens/settings/ai.tsx:59-62
- bug-triage: none
- confidence: high
- detail: Settings > AI has "Layout" with "Beside changes" (anchored, the default), "In place", "Command box" and "Docked panel". The value is kept per device in `aquamarine.ai_layout`, and a narrow window falls back to the command box. Anchored shows a small ask pill and puts answers in cards beside what they changed. It also has a knob: "Drag onto anything to ask about it" (ai_layouts.tsx:415). The doc describes only a panel over the screen.

### Capture runs apply changes without asking; the proposed-actions doc says a proposal never applies itself
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/ai/proposed-actions.md § Ending at once ("A proposal never applies itself"); docs/behaviour/ai/ai-bar.md § While extended ("Writes do not run")
- code: crates/aquamarine-server/src/routes/ai/agent.rs:44-54, :307-309, :934-935, clients/app/src/capture.ts:261-272
- bug-triage: none
- confidence: high
- detail: With `capture: true`, the server applies at once every write that can be undone and is not a delete, archive, move, publish or remote-server call. The client then applies waiting `events_create` actions itself, sealed for an encrypted calendar. "Undo" and "Undo all" exist for these (ai_session.ts, recent commit 99170823). Neither AI doc mentions capture runs or this auto-apply path.

### Ctrl+N opens a journal chat; quick-capture.md still describes the task "Capture" dialog. The Today tray and the sweep have no doc
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/shell/quick-capture.md § Summary, Starting (Ctrl+N opens "Capture" with "Add to inbox"; "AI and MCP. None."); docs/behaviour/tasks/inbox.md:31
- code: clients/app/src/capture.ts:41-314, clients/app/src/screens/capture_chat.tsx, clients/app/src/sweep.ts:1-107, clients/app/src/screens/today_timeline.tsx:191-241
- bug-triage: none
- confidence: high
- detail: These are undocumented: the journal chat (Ctrl+N on desktop), the Today tray "Write to today's note" with "In today's note · Undo", "Not in today's note · Keep it there" and "Make it a task", and the end-of-day sweep. The sweep sends unlinked journal entries to the suggestion model from the `journal_sweep` hour (default 18:00, not settable in the UI) and lists "Not tasks yet" to add. Only STATUS.md:60-65 mentions them. Ctrl+N on desktop opens this chat (shell.tsx:248). That makes quick-capture.md stale: it describes the old dialog and says capture has no AI interaction. The shell area may own quick-capture.md.
- searched: `grep -rln -i "capture chat\|journal chat\|sweep\|Write anything\|Not in today's note\|Make it a task" docs/behaviour` (no matches)

### "Ask about this…" posts an answer on the note, not in the AI bar
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: docs/behaviour/ai/note-suggestions.md § The menu on an underline (last bullet)
- code: clients/app/src/screens/note_suggestions.tsx:366-375, clients/app/src/note_comments.ts:74-95, crates/aquamarine-server/src/routes/page_ai_comments.rs
- bug-triage: none
- confidence: high
- detail: The doc says the box "sends the words and the question to the AI bar". In the code it runs a light AI run and keeps the question and answer as a comment on the note, at most COMMENT_LIMIT per note ("A note keeps at most N answers. Dismiss one first."), with dismiss.

### Mistake checks and server-side dismissals are missing from the note-suggestions doc
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/ai/note-suggestions.md
- code: clients/app/src/suggest_setting.ts:33-44, clients/app/src/ai_suggest.ts:240-248, :286, clients/app/src/suggest_decisions.ts:1-57, clients/app/src/suggest_setting.ts:200-219
- bug-triage: none
- confidence: high
- detail: Settings > AI has "Point out mistakes", which sends `checks`/`checks_only` with paragraphs once the caret leaves them. Dismissals and decisions are stored per note on the server, so a dismissed suggestion stays dismissed on every device. Accept and skip counts are synced from the server once per session. The doc says the counts move "on this device" and does not mention mistake checks or the stored decisions.
- searched: `grep -n -i "mistake\|checks\|suggestion_decisions\|dismissed\|other devices" docs/behaviour/ai/note-suggestions.md` (one match, line 127, the unrelated "The server checks its answer")

### The note hint in an encrypted workspace sends no title or tags; the doc says it always does
- axis: spec-vs-code
- kind: partial
- severity: low
- doc: docs/behaviour/ai/note-suggestions.md § Becoming extended ("With each request the app sends a note hint: the note's title ... up to 20 tags")
- code: clients/app/src/screens/note_suggestions.tsx:358-368
- bug-triage: none
- confidence: high
- detail: When notes are sealed, `hint()` sends only the kind label. The title and tags stay on the device. The code sends less than the doc says, which is safe. The doc should say so. The sweep sends the daily note's title (a date) even when notes are sealed (sweep.ts:76), which the hint path would not.

### AI history is a section of Settings > AI, with different empty text
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/ai/ai-history.md § Summary, Starting
- code: clients/app/src/screens/settings/ai.tsx:76, clients/app/src/screens/settings/ai_history.tsx:32-34
- bug-triage: #38 (undo absent from history, still true)
- confidence: high
- detail: The doc says "Settings, History" with the empty text "Questions you ask in the AI bar show up here." History is the last section under Settings > AI, headed "History", and its empty text is "No conversations yet". The bar's "History" link opens `settings/ai`.

### STATUS.md names the wrong decision-model formats
- axis: status-claim
- kind: differs
- severity: low
- doc: STATUS.md:113-117
- code: clients/app/src/types.ts:528, clients/app/src/suggest_setting.ts:77, crates/aquamarine-server/src/routes/ai/decision.rs:8-14
- bug-triage: none
- confidence: high
- detail: STATUS says the format is "System One or an OpenAI-compatible endpoint". The code supports `system_one` and `cloudflare` (Clef on Workers AI), which is what note-suggestions.md says.

## Today

### The Today doc describes only the card dashboard; the default view is now the timeline
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: docs/behaviour/today/today-dashboard.md (whole document)
- code: clients/app/src/screens/today.tsx:85-103, clients/app/src/screens/today_timeline.tsx:35-188, clients/app/src/today_timeline.ts:1-163
- bug-triage: none
- confidence: high
- detail: Today opens in the timeline unless this device saved `today:view = "cards"` in localStorage. The timeline header has only "Autoplan" and "Cards". There is no "This week" and no "Edit". These have no doc: the progress line, done rows, the Now row ("Start focus", "Done", "Later today", the last kept only for the session), event rows, free-time gaps that list unscheduled tasks to pick ("Do this now"), "No time set" and "Free for the rest of the day", "N more tasks without a time", the empty text "Nothing planned today. Write something below, or add tasks in Lists.", and the bottom tray. The tray asks one question at a time: an overdue task gets "Do today", "Tomorrow" or "Drop"; a task with no date for 4 weeks or more gets "This week", "Someday" or "Drop"; each answer has Undo. The cards view, switched to with "Cards", matches most of the doc, with the differences below.

### The timeline view hides routines, overdue tasks and the week report that the doc says Today shows
- axis: spec-vs-code
- kind: differs
- severity: medium
- doc: docs/behaviour/today/today-dashboard.md § Summary; docs/behaviour/today/week-report.md § Summary ("The 'This week' button in Today's header")
- code: clients/app/src/screens/today.tsx:89-103, clients/app/src/screens/today_timeline.tsx:56-71
- bug-triage: none
- confidence: high
- detail: In the default timeline there is no list of today's routines, no Overdue list (only one tray question at a time), no inbox count, and no "This week" button or week card. Routines are reachable only from the Routines screen or the cards view. Whether this is intended is a product call. As written, the docs describe entry points a user on the default view cannot find.

### Cards view: "Reset" now asks first, and "Undo" after Remove puts back only that card
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/today/today-dashboard.md § While extended (Remove, Reset); § History and undo
- code: clients/app/src/screens/today.tsx:68-70, :128-131
- bug-triage: none
- confidence: high
- detail: Reset opens a danger confirm, "Reset Today to the default cards?". The doc does not mention it. The doc says Undo after "Remove card" "puts the dashboard back as it was before the removal". The code puts back only the removed card at its index and keeps later edits.

### Timezone notice on Today is undocumented
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/today/today-dashboard.md (none)
- code: clients/app/src/screens/zone_notice.tsx:11-40, clients/app/src/screens/today.tsx:99, :117
- bug-triage: none
- confidence: high
- detail: When the device clock and the workspace timezone read different times, both Today views show "Today uses the workspace's <city> time ... This device is on <city> time." It has an action that saves the device zone as the workspace timezone, and one that hides the notice for that pair of zones.
- searched: `grep -rn -i "timezone\|time zone" docs/behaviour/today/`. It matched week-report.md:26 and :65 and today-dashboard.md:133-134, which describe the day or week in the workspace's timezone. None mentions a notice.

### Week card: "This week" stays enabled after stepping back to the current week
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: docs/behaviour/today/week-report.md § Ending at once ("the button is disabled then")
- code: clients/app/src/screens/week_card.tsx:43-45
- bug-triage: none
- confidence: medium
- detail: The button is disabled only while `anchor()` is undefined. After ‹ then ›, the anchor is the current week's date string, so the current week shows with "This week" still enabled. Pressing it reloads the same week.

## Calendar

### Delete now asks for confirmation
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/calendar/calendar-events.md § Finishing ("There is no confirmation")
- code: clients/app/src/screens/calendar.tsx:741-744
- bug-triage: none
- confidence: high
- detail: Delete shows a danger confirm, `Delete “<title>”?`. The deletion goes through `attempt`, and the sheet closes only when it succeeds.

### Event sheet: the open questions are resolved, and the validation wording differs
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/calendar/calendar-events.md § Ending at once, While extended, Open questions
- code: clients/app/src/screens/calendar.tsx:659-665, :725-731
- bug-triage: none
- confidence: high
- detail: An empty title moves focus to the title field and saves nothing. Missing times show "Set a start and an end". End not after start shows "Set the end after the start", not "The end must be after the start". Fields edited by hand (time, location, tags) are protected from a later parse through `touched`. The doc lists all of these as not confirmed or gives other text.

### Calendar toolbar, timezones, description and "Calendars" dialog are undocumented
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: docs/behaviour/calendar/calendar-views.md § Starting; docs/behaviour/calendar/calendar-events.md § Starting
- code: clients/app/src/screens/calendar.tsx:394, :406-435, :639-641, :812-819, clients/app/src/screens/settings/connections.tsx:34-58
- bug-triage: none
- confidence: high
- detail: In a wide pane, "Fit day", "Autoplan", "Focus", "New event" and "Calendars" are buttons in the header. The "Calendar actions" menu appears only when the pane is compact. These are undocumented: the header timezone picker (stored in localStorage), the per-event time zone (changing it keeps the clock times and moves the event), the Description field, and the "Calendars" dialog, which lists connected calendars with "Sync now". calendar-events.md also mentions "The month view has no event drag", but no month view exists (modes are Day, 3 days and Week).
- searched: `grep -n -i "timezone\|time zone\|description\|Calendars\|Sync now" docs/behaviour/calendar/*.md` (one match, calendar-events.md:37, the list of fields disabled for connected events)

### Server still lets REST/MCP/AI change connected-calendar events (doc open question confirmed)
- axis: server-vs-client
- kind: differs
- severity: low
- doc: docs/behaviour/calendar/calendar-events.md § AI and MCP, Open questions
- code: crates/aquamarine-server/src/routes/calendar.rs:873-929, :975-1010
- bug-triage: none
- confidence: high
- detail: `update`, `destroy`, `update_event` and `destroy_event` never check `source`. Only the event sheet keeps Google events read-only. This is already listed as not confirmed; it is now confirmed for the Rust server.

## Routines

### Archive now keeps the dialog open when the write fails (doc bug fixed)
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/routines/routines.md § Finishing (Archive), Open questions
- code: clients/app/src/screens/routines.tsx:176-178
- bug-triage: none
- confidence: high
- detail: `archive()` closes only when `attempt` succeeds. Other drift in the same doc: the editor of an existing routine is titled "Routine", not "New routine". The delete confirm body reads "Its run history is deleted too." where the doc has "Its run history goes with it." Halfway cue and Sound are still read by nothing (#15). Every save still sends `finish_by: null` (#16).

### Start view shows the estimated finish time
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: docs/behaviour/routines/routine-runs.md § Starting ("About <time>"); docs/behaviour/today/today-dashboard.md § Routines card
- code: clients/app/src/screens/routines.tsx:345, clients/app/src/screens/today.tsx:322-328
- bug-triage: #50 (pace line counts optional steps, still true at routines.tsx:325)
- confidence: high
- detail: The Start view reads "About <length> · <done around time>" (commit b23fab53). The Today routines card shows "<length> · <done around>" on today's date.

## Coverage

Read fully: docs/privacy-model.md; docs/behaviour/encryption/*.md (4); docs/behaviour/calendar/*.md (2); docs/behaviour/today/today-dashboard.md; docs/behaviour/ai/ai-bar.md, proposed-actions.md and note-suggestions.md. Read in part: week-report.md (through Interactions); routine-runs.md (through Cancel and interrupt); ai-history.md and models-and-servers.md (prose only; their Modifiers and Cancel tables were filtered out and not checked); shell/quick-capture.md (greps only). Code read fully: screens/today.tsx, screens/today_timeline.tsx, screens/week_card.tsx, today_dashboard.ts, sweep.ts, capture.ts (36-275), suggest_setting.ts, suggest_decisions.ts, note_comments.ts (60-130), ai_layout.ts, screens/routines.tsx (165-406), screens/zone_notice.tsx (head), routes/suggestion_decisions.rs (1-260).

Skimmed or grepped: today_timeline.ts (types and exports), screens/calendar.tsx (385-445, 630-760), screens/note_suggestions.tsx (206-375, 570-620), ai_suggest.ts (240-320), screens/ai_bar.tsx and ai_layouts.tsx (context and string greps), screens/shell.tsx (115-140, 245-275), screens/settings/ai.tsx (40-120), account_key.tsx (head), sealing.ts (greps), collection_keys.ts (pin greps), routes/calendar.rs (40-120, 870-1010), routes/ai/agent.rs, suggestions.rs, decision.rs, ask.rs (greps and short ranges), routes/extension_encryptions.rs (570-600, 910-975), routes/page_ai_comments.rs (greps), STATUS.md:44-125.

The server's routes were not listed one by one to check them against the docs. The code-to-doc direction covers the client screens and the server routes named above, not every route in routes/ai/*.rs (stream.rs, servers.rs, oauth.rs) or keys.rs, so the doc's 300 ms polling claim was not checked against stream.rs. Bug triage was checked through #84.

Not read: routes/keys.rs, routes/routines.rs and routes/settings_ask.rs beyond greps; collection_crypto.ts, account_keys.ts, device_key.ts and recovery.ts (encryption strings were only grep-checked against the docs, and all of them were found); calendar.ts; suggestions.ts; screens/ai_inline.tsx; the note-suggestions.md date and typo rules (not checked against suggestions.ts).
