# Privacy model

What the server sees, who holds which keys, and what each token can reach.
The whole document was last checked against the code at commit
`0bae97d3c16e0db632af3cac9deafc063f4420d7` (main). Since then a row is
checked again when the code it cites changes, so rows can be newer than that
commit. Changes to the Rust server and the Tauri/Solid client are checked
against this document, so each row must stay true or change on purpose.

Terms used in the tables:

| Term | Meaning |
| --- | --- |
| sealed | Encrypted on a device with a collection key. The server stores ciphertext and cannot read it unless the request carries the key (see section 3). |
| server-keyed | Encrypted at rest by the Rust server with its own key (`crates/aquamarine-server/src/at_rest.rs`, `Key`). The key comes from `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` and `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT`; the server holds it and reads the value in every request that needs it. |
| plaintext | Stored as typed. |
| published | Copied as plaintext into `publications` when the person publishes a page. |

Citations are a file path with the function, constant or table name that
settles the claim; line numbers are left out because they drift. Server paths
are under `crates/aquamarine-server/`, client paths under `clients/app/`.
`baseline` is `migrations/20261114110000_create_baseline.sql`; other
migrations are named by file. A claim without a citation is marked
unverified.

## 1. Fields by model

### 1.1 Sealed collections

Two core collections and every extension collection that a desktop has turned
encryption on for. State lives in `extension_installs.encrypted_collections`
(baseline), keyed by collection name to current key version
(`src/routes/sealed.rs`, `current_version`). Pages and calendar events use the
reserved install id `aquamarine` (`src/routes/sealed.rs`, `CORE`;
`src/routes/extension_encryptions.rs`, `PAGES` and `EVENTS`).

A sealed row keeps its sealed columns blank and stores the fields as JSON in
`ciphertext`, bound to the row by `record|account|extension|collection|id|key_version`
(`crates/aquamarine-core/src/messages.rs`, `record_aad`; `src/routes/sealed.rs`,
`seal` and `open`).

| Model | Field | Server sees | Notes |
| --- | --- | --- | --- |
| Page | `title`, `body` | sealed | `PAGES.fields` in `src/routes/extension_encryptions.rs`. A page sealed before titles were sealed keeps its plaintext `title` until the collection moves to a new key; `src/routes/pages.rs` (`serialize_all`) still answers that title. |
| Page | `link_titles`, `aliases` | cleared when sealed | Set to empty on sealing (`src/routes/pages.rs`, `assign_sealed` and the `sealing` branch of the save). `refresh_links` builds no links for a sealed page, so devices resolve links themselves. |
| Page | `record_refs` | cleared when sealed | `src/routes/pages.rs`, save (`record_refs` is empty when `sealed()` or `sealing`). |
| Page | `category`, `note_date`, tags | plaintext | The device parses them from the body and sends them next to the ciphertext (`clients/app/src/sealing.ts`, `page`; `src/routes/pages.rs`, `assign_sealed`). Tag names are plaintext rows in `tags` and `taggings` (baseline). |
| Page | `kind`, `parent_id`, `position`, `icon`, `template`, `favorite`, `archived_at`, `created_at`, `updated_at` | plaintext | `pages` in baseline. Folder structure and activity times are visible. |
| Page | `ciphertext` length | visible | Ciphertext size tracks plaintext size (`docs/research/key-wrapped-tokens.md`, not traced in code). |
| PageLink | `source_page_id`, `target_page_id` | plaintext | Rows exist for plain pages only: `refresh_links` in `src/routes/pages.rs` deletes a sealed page's rows on its next save. Not checked against a database. |
| CalendarEvent | `title`, `location`, `meeting_url`, `description`, `record_refs` | sealed | `SEALED_FIELDS` in `src/routes/calendar.rs`. `description` was added by migration `20261118230000`. `record_refs` is sealed as a comma-joined string. |
| CalendarEvent | `starts_at`, `ends_at`, `all_day`, `timezone`, `recurrence`, `task_id`, `source`, `extension_id`, `record_id` | plaintext | `calendar_events` in baseline. `timezone` is the event's IANA zone name (migration `20261118120000`); it is not in `SEALED_FIELDS`, so the server sees which zone an event is in. |
| CalendarEvent | all fields when `source != "aquamarine"` | plaintext | Events from Google are never sealed (`src/routes/calendar.rs`, `sealable`). |
| ExtensionRecord (encrypted collection) | whole record | sealed | `data` is null and `ciphertext` holds the record (`src/routes/extension_records.rs`). |
| ExtensionRecord | `id`, `extension_id`, `collection`, `created_at`, `updated_at`, `key_version` | plaintext | `extension_records` in baseline. |
| ExtensionRecord (any collection) | tags | plaintext | Workspace tags, as for pages: rows in `tags` and `taggings` with `taggable_type` `ExtensionRecord`, sent next to the ciphertext in sealed collections, so the server can count, rename and filter by them (`src/routes/extension_records.rs`, `retag`). |
| ExtensionFile | `ciphertext` | sealed in transit | The device encrypts the file under a per-file key and stores that key inside the extension record. The file is as private as its record: unreadable to the server only when the record's collection is sealed (`src/routes/extension_files.rs`, module comment). |
| CollectionKey | `wrapped_key`, `ephemeral_public_key` | sealed to the holder | The server cannot open it. `extension_id`, `collection`, `key_version`, holder and signer ids are plaintext (`collection_keys` in baseline). |
| SuggestionDecision | `data` (`{key, text}`: an id of the suggestion and up to 500 characters of the sentence or words it was about) | plaintext while pages are plain; sealed while pages are sealed | `src/routes/suggestion_decisions.rs` (`payload` refuses plain `data` once the pages collection is sealed); the device seals with the pages key (`clients/app/src/api.ts`, `createSuggestionDecision`). Table made by migration `20261116170000`; `check` kind added by `20261117070000`. |
| SuggestionDecision | `kind`, `decision`, `page_id`, `user_id`, `created_at`, `updated_at`, `key_version` | plaintext | Which kind of suggestion (`link`, `task`, `event`, `note`, `person`, `check`) the person accepted, dismissed or undid on which note, and when, stays visible when `data` is sealed. Per-kind counts are computed from these columns (`GET /suggestion_decisions/counts`). The client writes them through `clients/app/src/suggest_decisions.ts` (`recordDecision`) and decides what to show with `clients/app/src/suggest_policy.ts`. |
| PageAiComment | `data` (`{quote, question, answer, run_id, failed}`) | plaintext while pages are plain; sealed while pages are sealed | `src/routes/page_ai_comments.rs`; sealed by the device with the pages key (`clients/app/src/api.ts`, `saveAiComment`; `clients/app/src/note_comments.ts`). Table made by migration `20261116190000`. The run that produced the answer is separate (see section 5). Once a sealed answer is saved, the device asks the server to clear that run's `reply` (`POST /ai/runs/:id/forget_reply`; `clients/app/src/note_comments.ts`, `follow`). |
| PageAiComment | `page_id`, `user_id`, `created_at`, `updated_at`, `key_version` | plaintext | Which note a person asked about, and when. |

SuggestionDecision and PageAiComment rows move to a new pages key together
with the pages (`src/routes/extension_encryptions.rs`, `ATTACHED` and
`core_attached`).

### 1.2 Plaintext or server-keyed models

None of these are sealed. The server reads them.

| Model | Field | Server sees | Notes |
| --- | --- | --- | --- |
| Task | `title`, `notes`, `location`, `category`, `record_refs`, dates, status, priority, `repeat_from_completion`, `repeat_day` | plaintext | `tasks` in baseline; migrations `20261203120000` and `20261204120000`. Not a sealed model: only pages and calendar events are core sealed collections (`CORE` in `src/routes/sealed.rs`). |
| Task | `source_anchor` | plaintext | The `HH:MM` (or `HH:MM:SS`) stamp of the journal entry a task came from, next to `page_id`, so the server sees which daily note and entry time a task came from (migration `20261127100000`; `src/routes/tasks.rs`, `valid_anchor`, written by `src/routes/captures.rs` and the AI `tasks_create` tool). |
| Task | `created_by` | plaintext | The name of the scoped API token or MCP client that created the task (`"API client"` or `"MCP client"` when the token has no name), or `"Workflow: <workflow name>"` for a task a workflow's run created, whether the run saved it or the member accepted it later. Null for tasks made by the person in the app and by the in-app assistant (migration `20261127110000`; `src/routes/tasks.rs`, `agent_name` call in the create route; `src/routes/ai/executor.rs`, `writes_by`; `src/routes/ai/workspace.rs`, `tasks_create`). |
| Project | `name`, `keyword`, `color` | plaintext | `projects` in baseline. |
| Routine, RoutineStep | `name`, `icon`, `days`, times | plaintext | `routines` and `routine_steps` in baseline; migration `20261203100000` dropped `halfway_cue` and `sound`. |
| RoutineRun, StepRun, FocusSession | times, outcomes | plaintext | `routine_runs`, `routine_step_runs`, `focus_sessions` in baseline. |
| Capture | `text` | plaintext | `captures` in baseline. |
| Notification | `title`, `body`, `path`, `kind`, `user_id` | plaintext | `user_id` names the member a notification is for; null means every member (migration `20261204100000`; `src/routes/notifications.rs`, `VISIBLE`). |
| NotificationRead | `notification_id`, `user_id`, `read_at` | plaintext | One row per member who read a notification, so reading is per member (migration `20261204110000`). The clean-up job deletes a notification 30 days after every member it is for has read it, and every notification after 90 days (`src/jobs.rs`, `session_cleanup`). |
| Tag | `name` | plaintext | `tags` in baseline. |
| ExtensionRecord (plain collection) | `data` | server-keyed | `at_rest::Key::encrypt` on write, `decrypt` on every read (`src/routes/extension_records.rs`). Filtering happens after decryption in the server. |
| ExtensionInstall | `declaration`, `name`, `version` | plaintext | Manifest collections, schemas and tools (`extension_installs` in baseline). |
| Account | `name`, `preferences` (JSON, workspace-wide keys only) | plaintext | `accounts` in baseline. Keys that belong to a member are stored on the membership (next row); `src/preferences.rs` (`MEMBER_KEYS`, `merge`, `split`) decides which side a key goes to. |
| Membership | `preferences` (JSON) | plaintext | Per-member settings: look (`theme`, `accent`, `font`, `density`, `theme_tokens`, `theme_style`, `themes`), layout and click behaviour (`panels`, `widget_placement`, `start_page`, `task_view`, `task_filter`, `layout`, `today_dashboard`, `sidebar`, `double_click_new_tab`, `double_click_ms`), custom CSS (`custom_css`, `custom_css_in_extensions`), `journal_swept_on`, the report email switches (`daily_report_email`, `weekly_report_email`), and `workflow_fallback`, which holds `"<extension id>|<collection>": false` for each encrypted collection whose "Run workflows while my devices are off" switch the member turned off. Migration `20261203110000`; `MEMBER_KEYS` in `src/preferences.rs`. A page published with custom CSS copies the publishing member's CSS and theme tokens into `publications.look`. |
| Account | `ai_api_key` | server-keyed | `src/routes/settings_ask.rs`; read by `src/routes/ai/ask.rs`. |
| User | `name`, `timezone`, `ai_enabled` | plaintext | `users` in baseline. |
| User | `ai_instructions` | plaintext | Sent to the model provider with every AI request, with the first 2,000 characters of the note titled "memory" (`src/routes/ai/agent.rs`, `MEMORY_LIMIT`). Migration `20261115100000`. |
| User | `ai_about_me` | plaintext | What the member wrote about themselves in Settings > AI, at most 2,000 characters. Stored like `ai_instructions`, in plain text, so the server can read it, also in a workspace whose notes are end-to-end encrypted. Sent to the model provider inside `<about_me>` with every AI request except a keyed workflow run (`src/routes/ai/settings.rs`, `about_me`; `src/routes/ai/agent.rs`, `personal_prompt`). Migration `20261208143000`. |
| AiRun | `context.memory` | plaintext, while the run runs | Where notes are end-to-end encrypted the server cannot read the note titled "memory", so the app opens it and sends its first 2,000 characters with each AI request (`clients/app/src/store.ts`, `aiRun`). The server keeps it only in a one-member workspace, sends it to the model provider inside `<memory>`, and removes it from the row in the transaction that ends the run, however the run ends (`src/routes/ai/runs.rs`, `create`; `src/routes/ai/agent.rs`, `forget_sealed_text`). The reply, an AI-bar run's transcript and waiting changes stay in plain text and can repeat what the model took from it. A workflow run is started by the server, so it never gets the text of a sealed memory note. |
| Identity | `email_address`, `github_id`, `github_login` | plaintext | `identities` in baseline. |
| Session | `token` | SHA-256 (hex) of the token | Device and browser bearer token. The server looks a session up by the digest of the presented token (`src/auth.rs`, `token_digest` and `resume`; migration `20261117150000_digest_session_tokens.sql`, which also digested the existing rows). |
| Session | `user_agent`, `ip_address`, `last_used_ip`, `last_used_at` | plaintext | `sessions` in baseline; `src/auth.rs`, `mark_used` writes the last two at most every ten minutes. |
| Session | `capabilities` (jsonb) | plaintext | What a signed-in device reports it can do: `runs_workflows`, `background`, `platform` (`desktop`, `browser` or `runner`), sent by the app on start and after sign-in, again when the answer changes, and again at the next check when a report failed. Only the app's own sessions and runners may report; a token from Settings > Devices, a scoped token and an extension token are refused. `runs_workflows` is true only while the member's AI is on and, where notes are end-to-end encrypted, this device holds the notes key (`PUT /session/capabilities`; `clients/app/src/device_workflows.ts`, `watchDeviceWorkflows`). A runner cannot read the AI setting and reports from its keys alone, so the workflows job counts no session while the owner's AI is off. The job reads it with `last_used_at` to decide whether to wait for a device before it runs a workflow with a key copy (`src/routes/workflows.rs`, `fallback`). It holds no content. |
| Session | `interactive` (boolean) | plaintext | Whether the session is the app's own: a browser sign-in, the web app's session made from it, or a desktop's device token from the sign-in flow that asked for no scopes or workspace. A token made in Settings > Devices is not. Only an interactive full session or a runner may take a provider's API key or report capabilities (`src/auth.rs`, `Session::app`). Migration `20261209160000` marks browser sessions and the device sessions made from them; a desktop signed in before it is marked at its next sign-in. |
| Session (key token) | `secret_digest` | SHA-256 of the token secret | `src/auth.rs`, `resume_key_token`. |
| Session (key token) | `encrypted_private_key` | encrypted under a key from the token secret | `crates/aquamarine-core/src/crypto.rs`, `token_key`; `src/key_ring.rs`, `Keys::load`. |
| Session (web app device) | `browser_session_id` | plaintext | Ties the web app's device session to the browser session that loaded the page, and deletes it with that session (migration `20261117150000`). |
| PendingSignIn | `code`, `device_name`, `ip_address`, `identity_id` | plaintext | The short-lived record of a GitHub sign-in handoff (`src/routes/sessions.rs`; `pending_sign_ins` in baseline and migrations `20261117150000`, `20261117160000`). The clean-up job deletes it a day after it expires (`src/jobs.rs`). |
| Passkey | `public_key`, `external_id`, `name` | plaintext | `passkeys` in baseline. |
| Webhook | `url`, `events` | plaintext | `webhooks` in baseline; `EVENTS` in `src/webhooks.rs`. |
| Webhook | `secret` | server-keyed | `src/routes/settings_webhooks.rs` encrypts it; `src/webhooks.rs` decrypts it to sign each delivery. |
| Emailed sign-in code | `magic_links.code` | server-keyed | Encrypted when made (`src/routes/sessions.rs`) and decrypted by the mail job (`src/mailer.rs`). The clean-up job deletes it a day after it expires (`src/jobs.rs`). |
| Connection (Google, Slack, Todoist) | `access_token`, `refresh_token`, `secondary_token` | server-keyed | `src/routes/integrations/oauth.rs`; `src/routes/connections.rs`, `decrypt`. |
| AiProvider, WebSearchProvider | `api_key` | server-keyed | `src/routes/ai/providers.rs`, `src/routes/ai/web_search.rs`. |
| User | `decision_api_key` | server-keyed | The user's decision model key (TypeSafe, a gateway or a Cloudflare API token); `src/routes/ai/decision.rs`. Migrations `20261115130000` and `20261115140000`. |
| User | `decision_format`, `decision_base_url`, `decision_model` | plaintext | Once a key or base URL is saved, note suggestions send paragraph text and candidate titles to whatever endpoint the user set, which may be any public https host. For a sealed workspace only paragraph text goes, and only after the "Check with AI" opt-in that names this host; the device asks again when a host is added (`src/routes/ai/decision.rs`; `clients/app/src/suggest_setting.ts`, `aiSuggestionsOn` and `hostsAgreed`). |
| RemoteMcpServer | `header_value`, `oauth_client_secret`, `oauth_client_information`, `oauth_tokens`, `oauth_pending` | server-keyed | `src/routes/ai/servers.rs`, `src/routes/ai/oauth.rs`. |
| AiRun | `prompt`, `context`, `transcript`, `reply`, `blocks` | plaintext | `ai_runs` in baseline; migration `20261116153000`. `prompt`, `context.selection` and `transcript` are cleared, and `question` loses its tool call and results, for finished capture and "Ask about this" runs while pages are sealed, and for every finished run when pages become sealed (see section 5). Once the device has saved the answer of an "Ask about this" run sealed, it asks the server to clear the run's `reply` (`POST /ai/runs/:id/forget_reply`). A later message in such a conversation starts from the earlier replies only (`src/routes/ai/agent.rs`, `opening`, `retold`). Runs that used a collection's tools are redacted when it first becomes sealed (`src/routes/extension_encryptions.rs`, `redact_ai_history`). A finished workflow run loses its `transcript` while pages are sealed; its `prompt` is the workflow's instructions and stays, and so does its `reply` (`src/routes/ai/agent.rs`, `forget_sealed_text`). |
| AiAction | `arguments`, `summary`, `result`, `undo` | plaintext | `ai_actions` in baseline. Same redaction on sealing. A calendar event the app seals on accept drops its text afterwards (`src/routes/ai/actions.rs`, `forget_sealed_text`). A `notes_create` or `notes_append` made while pages are sealed has a summary that names no title, and once it is accepted, skipped, replaced or failed its `arguments` hold only the note's id and its `result` is null (`forget_sealed_note`). For an accepted append, `undo` holds the note's earlier ciphertext with its key version and the time of the save, for at most 24 hours (section 5). |
| AiAction | `page_updated_at` | plaintext | The note's `updated_at` when a proposed edit of it was made or last shown again. Accepting the edit after the note changed shows it again instead of applying it. It holds a time only; the note's id is in `arguments`. Migration `20261204200000`; `src/routes/ai/actions.rs`, `changed_since`. |
| AiRun | `prompt`, `transcript` of a run on a device | plaintext, while the run runs | A workflow that runs on a device, such as the Personal extension's "Update Personal pages", starts from an open app. The app drives such runs itself and sends no notes (section 5, "Workflow run its device drives"), but the server still accepts up to 40 notes changed since the workflow's last successful run (when no successful run gives a start, those changed in the last 30 days and at least the 40 changed most recently, however old), decrypted on the device, each cut to 20,000 characters and 300,000 in all (`clients/app/src/device_workflows.ts`, `notesSince`). They go into the run's prompt inside `<device_notes>` and to the user's AI provider. When the run ends the server cuts them from `prompt` and empties `transcript` (`src/routes/workflows.rs`, `DeviceNotes`, `forget_device_notes`). What the run writes to sealed notes waits for a device to seal it. The run's `context.memory_notes` keeps the ids, and nothing else, of the sent notes titled "memory", so that an extension's workflow can be refused writes to them. Such a run is offered no `web_fetch`, no `web_search` and no remote MCP server's tools, even when the member has a web search set up, and a workflow that runs on a device can't be saved with "Fetch web pages" or a remote server (`src/routes/workflows.rs`, `problems`; `src/routes/ai/toolbox.rs`, `no_outbound`). |
| AiRun | `prompt`, `context.device_context` of a run on a device | plaintext, while the run runs | For an extension's workflow the server also accepts, alongside those notes, these records decrypted on the device, though the app sends their ids and times only (section 5, "Workflow run its device drives"): where notes are sealed, up to 40 notes tagged with the extension's id (id, title, body and `updated_at`, each body cut to 20,000 characters); where People is sealed and the workflow's tools reach it, each person's id, name, `close` and `updated_at`, up to 500; 100,000 characters in all (`clients/app/src/device_workflows.ts`, `deviceContext`). The text goes into the prompt inside `<device_context>` and to the user's AI provider. The note titles and bodies and the people are also kept in `context.device_context`, so that the run's tools can check what was sent. When the run ends, or fails to start, the server cuts both from the row (`src/routes/workflows.rs`, `forget_device_notes`; `src/routes/ai/toolbox/device.rs`). It keeps `context.device_read`, set to `true` for every run the device sent notes with, changed notes alone included, and for every run a device drives, so that the run's changes are still treated as a keyed run's (`src/routes/ai/actions.rs`, `forget_keyed`, `reject_old_keyed`). |
| AiAction | `arguments` of a device run's change to a sealed note or person | plaintext until decided | A `notes_replace_section` or `notes_update` proposed by a device run holds the new text until a device accepts it (it then seals the whole note, and the server keeps only the id), it is skipped or replaced, or it is 30 days old (`src/routes/ai/actions.rs`, `forget_sealed_note`, `reject_old_sealed_notes`). A People update holds the changed fields until it is accepted (the server then keeps no arguments), skipped, replaced, failed or undone, or it is 30 days old, as any change of a run with `context.device_read` does (`forget_sealed`, `forget_keyed`, `reject_old_keyed`). Accepting it sends the sealed record with `base_updated_at`, and the server refuses it when the record changed since the device read it. Each such change also keeps, in `page_updated_at` with `read_on_device`, the `updated_at` its note or person had when the device sent it to the run. Accepting it after that record changed is refused by the device and by the server ("This note changed after the update read it."), and a "Save at once" change of that kind is not applied without asking but waits to be skipped (`src/routes/ai/actions.rs`, `read_on_device_stale`; `src/routes/ai/agent.rs`, `auto_apply_sql`). |
| AiRun | `context.ran_on` | plaintext | Where a workflow run happened: `{ kind: "device", session_id, device_name }` for a run a device started, with the id and name of that device's session, or `{ kind: "server" }`. It holds no record text. Answered with the run (`src/routes/workflows.rs`, `begin`; `src/routes/ai/runs.rs`). |
| Change | `record_type`, `record_id`, `action`, time | plaintext | The change feed carries no record body (`changes` in baseline; `src/changes.rs`). |
| Change | `origin`, `client` | plaintext | Who made the change, when not a person or a REST client: `agent` (the app's own AI), `sync` (pulled from a connected provider) or `mcp`, with the MCP client's token name in `client`. Read only by the job that starts workflows; `GET /changes` does not answer them (migration `20261207120000`; `src/changes.rs`). |
| AiRun | `started_by`, `started_soon` | plaintext | For a workflow run that record changes started: `person`, `sync`, `mcp:<client name>` or `mixed`, and whether the changes came soon after the workflow's previous run. Not answered by any route (migration `20261207120000`; `src/routes/workflows.rs`, `begin`). |
| WorkflowKey | `ephemeral_public_key`, `wrapped_key` | wrapped to the server's holder key | A copy of a collection key that a workflow's owner gave the server from a desktop (section 2). Both are set to null when `expires_at` passes; the row stays so that the owner can renew it. `expires_at`, `provider_host`, `search_host` (empty when web search is off), `web_search`, `search_after_read`, `save_after_read`, `provider_id`, `provider_seal`, `search_seal`, `definition_digest` and `expiry_notified_at` are plaintext, as are the ids `workflow_id`, `account_id` and `user_id`, the collection's `extension_id`, `collection` and `key_version`, and `created_at`. `definition_digest` is an HMAC-SHA-256, keyed with an HKDF output of `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` (info `aquamarine workflow seal v1`), of the workflow id, the owner's user id, the "Changes" mode, `web_search`, `search_after_read`, `save_after_read`, both hosts and the instructions. `provider_seal` is the same HMAC of the provider's id, kind, address, API key and model name; `search_seal` is the same HMAC of the web search's kind, address and API key, and empty when web search is off (migrations `20261207160000`, `20261207170000`, `20261208100000` and `20261208120000`; `src/routes/workflow_keys.rs`, `definition_parts`; `src/key_ring.rs`, `seal`; `src/routes/ai/providers.rs` and `src/routes/ai/web_search.rs`, `Stored::seal`). |
| AiRun | `context.keyed` | plaintext | Set only by `begin` when the workflow had a live copy when the run was made. Before its first read and before each turn, the run checks its own row against the workflow: its prompt must be one `begin` builds from the live instructions, and the copy's digest must match them (`src/routes/workflow_keys.rs`, `for_run`; `src/routes/workflows.rs`, `begun_with`). A keyed run's `transcript` is written as `[]`, and an error the provider answered is stored as "The AI provider answered with an error." Its `reply` is stored as for any workflow run and can repeat text the run read (`src/routes/ai/agent.rs`, `perform`). Whether the run has read encrypted data is never stored: it is a flag in the run's toolbox, in memory, set when a read first opens a copy (`src/key_ring.rs`, `Keys::from_source`; `src/routes/ai/toolbox.rs`, `Toolbox::has_read`). A keyed run never continues in another process or after a restart (section 3). |
| AiAction | `arguments`, `summary`, `result`, `error` of a keyed run's change, or of a device run's with `context.device_read` | plaintext until decided | When such a change is skipped, replaced, rejected after 30 days or fails, `arguments` keeps only its ids (`id` and keys ending in `_id` or `_ids`), `summary` becomes the tool's name ("Tasks create"), and `result` and `error` are set to null (`src/routes/ai/actions.rs`, `forget_keyed`). An applied change keeps its arguments, as it was written to the workspace. |
| AiAction | `waits_for_member` | plaintext | Set on a keyed run's change to a note that is published when the change is proposed, and on its append named by `date` whenever any encrypted note in the workspace is published (the server cannot tell which sealed note is the day's); such a change is never saved by the app, even in "Save at once" (migration `20261207170000`; `src/routes/ai/agent.rs`, `published_note`). |

### 1.3 Published

| Model | Field | Server sees | Notes |
| --- | --- | --- | --- |
| Publication | `title`, `body` | published, plaintext | Copied from the page with Obsidian (`%%`) and HTML comments removed (`src/routes/records.rs`, `strip_comments`; `src/routes/pages/publications.rs`, `take_snapshot`). Not encrypted at rest (`publications` in baseline). A sealed page publishes only with the title and body the device decrypted and sends; an MCP client cannot send them, so it cannot publish a sealed page (`src/routes/pages/publications.rs`, `publish`). |
| Publication | `link_targets`, `linked_page_ids` | plaintext | Resolved on the device for sealed pages, by link text to page id (`src/routes/pages/publications.rs`, `take_snapshot`). |
| Publication | `author_name`, `slug`, `display`, `look`, `use_custom_css`, `expires_at`, `published_at`, `edited_at` | plaintext | `publications` in baseline; `use_custom_css` from migration `20261203130000`. `look` includes the publishing member's theme tokens and, with `use_custom_css`, their CSS. |
| Publication | `password_digest` | bcrypt digest | `bcrypt::hash` at the default cost (`src/routes/pages/publications.rs`). A password gates the page view only. The body stays plaintext in the row (see 5). |
| PublishedSlug, PublishingDomain | `slug`, `host` | plaintext | Slugs are held 30 days after takedown (`HOLD` in `src/routes/pages/publications.rs`). |

A published page is public by design. Unpublishing empties the snapshot's
`title`, `body` and link columns (`take_down` and `clear_snapshot` in
`src/routes/pages/publications.rs`), and the daily clean-up empties them for
an expired page that is not archived (`clear_expired`). Archiving the note
keeps the snapshot, so restoring the note puts the page back. Copies in
backups and the write-ahead log are not covered (see 5).

## 2. Keys

| Key | Generated | Stored | Who can unwrap or use it |
| --- | --- | --- | --- |
| Collection key | 32 random bytes on a device, one per account, extension, collection and key version (`clients/app/src-tauri/src/keys/crypto.rs`, `random`; `docs/research/key-wrapped-tokens.md`; that this `random` call is the one that makes collection keys was not traced) | Server: only wrapped copies in `collection_keys`, one per holder (baseline). Desktop: memory only, opened from grants on each load (`clients/app/src-tauri/src/keys/mod.rs`, `collection`). Browser: in-memory map (`clients/app/src/account_keys.ts`, `webBackend`). | Holders: a person's account key, or a key token. Wrapped with ECDH P-256, HKDF-SHA256, AES-256-GCM (`crates/aquamarine-core/src/crypto.rs`, `wrap`). A grant to an account key carries the granter's signature (`collection_keys.signer_id`, `signature` in baseline). |
| Account key (the server calls it identity key) | On a desktop, three P-256 pairs: encryption, signing, recovery (`docs/research/account-keys.md`) | Server: public halves and signatures in `identity_keys` (baseline); private halves wrapped to each approved device and to the recovery key in `identity_key_grants` (baseline; `src/routes/keys.rs`). Device: opened in Rust and kept in memory, not stored locally (`docs/research/account-keys.md`). | An approved device with its device key. A desktop gets both halves; a browser gets only the decrypting half (`identity_key_grants.wrapped_signing_key` is null for a browser; `src/routes/keys.rs`, `full_grant`). Anyone holding the recovery code. |
| Device key | P-256 pair on the device (`clients/app/src-tauri/src/device_key.rs`, `device_key_create`) | Desktop: OS keychain under the app identifier `app.aquamarine.desktop`, entry name `collection_device_key`, with a `_dev` suffix in debug builds (`clients/app/src-tauri/src/keys/store.rs`, `account`; `clients/app/src-tauri/src/device_key.rs`, `NAME`; `clients/app/src-tauri/tauri.conf.json`, `identifier`). A file only the user can read, only on a system with no keychain service, after a dialog (`clients/app/src-tauri/src/keys/store.rs`, module comment). Browser: non-extractable CryptoKey in IndexedDB (`clients/app/src/device_key.ts`). Public half in `sessions.public_key`, which cannot change once set (`src/routes/keys.rs`, `device`: a different key answers 409). | The device only. Code running as the same user can use it while it runs. |
| Account key pin | Set when the key is made, approved or recovered | Keychain entry `identity_pin_<identity id>` (`clients/app/src-tauri/src/keys/mod.rs`, `pin_name`) | The device. Every later trust decision derives from it (`docs/research/account-keys.md`). |
| Recovery code | 160 bits, on the desktop that makes the first key (`docs/research/account-keys.md`). A desktop that holds the whole key can make a new one, alone or while revoking a device: the account key rotates, and the new version carries the new recovery public key and a `recovery_check` for it, under the previous version's rotation signature (`clients/app/src-tauri/src/keys/mod.rs`, `rotated_key`). | Never stored. Shown once in a native dialog (`clients/app/src-tauri/src/keys/mod.rs`, `keys_commit`). Server holds `recovery_public_key`, a `recovery_check` and a wrapped recovery grant, which is the `identity_key_grants` row with no `session_id` (`identity_keys` and `identity_key_grants` in baseline). The server accepts a changed recovery key only on a rotation signed by the previous version and carrying a `recovery_check` (`src/routes/keys.rs`, `NewKey::errors`). | The person. Typed into a separate window and held zeroized in Rust (`clients/app/src-tauri/src/keys/mod.rs`, `ask_recovery_code`). Only the newest code works: recovery checks the code against the newest version with a `recovery_check` and requires the current version to hold the same recovery key (`check_recovery`). A replaced code opens nothing on an honest server, which deletes the old version's recovery grant (`src/routes/keys.rs`, `retire`). A server that kept that grant and serves the old version as current lets the old code open that old version and the collection keys wrapped to it. Collections the desktop that made the new code held moved to new keys at the change, so records written to them afterwards stay out of reach. |
| Key token secret | 32 random bytes on a desktop at token creation (`clients/app/src-tauri/src/keys/mod.rs`, `keys_key_token`) | Shown once as `aqm_<session id>.<secret>`. Server keeps only SHA-256 of the secret (`src/auth.rs`, `resume_key_token`; `sessions.secret_digest`). | The client that holds the token, and the server on every request that uses it (see 3.2). |
| Key token private key | P-256 pair on the desktop at token creation | Server, encrypted under HKDF-SHA256 of the secret (`crates/aquamarine-core/src/crypto.rs`, `token_key`; `src/routes/settings_devices.rs`, `create_key_token`) | Whoever has the secret. Token lifetime is at most 365 days: the server refuses an expiry past 366 days and requires one (`create_key_token`). |
| Workflow key copy | The desktop wraps a collection key it holds to the server's holder key, a P-256 pair derived with HKDF from `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` (info `aquamarine workflow key holder v1`; `src/key_ring.rs`, `holder_secret`). The AAD is `workflow-key\|<account>\|<workflow id>\|<extension>\|<collection>\|<version>\|<expires_at>\|<provider_host>\|<search_host>\|<web_search>\|<search_after_read>\|<save_after_read>`, where `<search_host>` is empty when web search is off and the last three are `1` or `0` (`crates/aquamarine-core/src/messages.rs`, `workflow_key_aad`). For example: `workflow-key\|5f0c1d2e-3a4b-4c5d-8e6f-708192a3b4c5\|9a8b7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d\|aquamarine\|pages\|1\|2027-01-06T00:00:00Z\|api.anthropic.com\|api.search.brave.com\|1\|1\|0`. The two permissions are in the AAD, not only in the digest, because the webview builds the request body: a body that turns one on when the desktop's dialog showed it off does not open. | `workflow_keys`, one row per workflow and collection. The holder key is never stored. A grant is refused while the primary key is the development fallback, except with `AQUAMARINE_ENV=test`, and when a wrapped key does not open with that AAD. | The server, in memory, for reads of a keyed run of that workflow only (`Keys::for_workflow`). A row moved to another workspace, workflow, collection or version, given a later expiry, or pointed at another model or search host, does not open. Nothing signs in with it. |
| Key token certificate | Signed by the account key over `key-token|account|public key` (`crates/aquamarine-core/src/messages.rs`, `key_token`) | `sessions.token_certificate` (baseline) | Lets devices skip tokens the server added (`docs/research/account-keys.md`). |
| Device or extension bearer token | Server | Server: SHA-256 (hex) in `sessions.token` (`src/auth.rs`, `token_digest`). Client: the desktop app keeps the session token in the system keychain, falling back to the webview's `localStorage` under `token` when the keychain cannot be used; a browser keeps it in `localStorage`. Extension tokens are in `localStorage` as `ext_token:<account>:<id>` (`clients/app/src/store.ts`, `setToken` and `dropSession`; `clients/app/src-tauri/src/session_token.rs`; `clients/app/src/extensions/host.ts`, `TOKEN_KEYS`). | Anyone with the string, within the token's scopes. |
| Browser session cookie | Server | Signed, HttpOnly, SameSite=Lax cookie `session_token` (the cookie itself lasts about 20 years); the session row expires after 30 days (`src/browser.rs`, `start_session`; `src/auth.rs`, `BROWSER_LIFETIME`). A separate encrypted cookie `_aquamarine_session` holds the Rails-format session data (`src/browser.rs`, `seal_session`). | The browser. Cookie sessions never carry a key ring (see 3). |
| Webhook secret | Server | Stored encrypted (server-keyed); HMAC-SHA256 signs each delivery (`src/webhooks.rs`, `sign`) | The webhook owner and the server. |
| Server encryption keys | Deployment | Not in the repo. The server reads `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` and `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT` and derives an AES-256-GCM key with PBKDF2-HMAC-SHA256 (`src/at_rest.rs`, `Key::from_env`, `Key::derive`). In production an unset or empty variable stops the server from starting; outside production (`AQUAMARINE_ENV` is not `production`) a fixed development key is used (`at_rest::fallback`). `SECRET_KEY_BASE` signs and encrypts cookies and this server's own signed tokens and is required in production the same way (`src/verifier.rs`, `check_secret_key_base`, `signing_key`). | The server. Every server-keyed field in 1.2 depends on the first two. |

Operations on the keys happen only on a desktop with the whole account key:
making or rotating the account key, turning encryption on, re-keying, passing
keys on, and making a key token. The server refuses them from other sessions
(`src/routes/extension_encryptions.rs`, "only a desktop device that holds the
whole account key can change a collection's encryption";
`src/routes/keys.rs`, "can pass on keys" and "can countersign";
`src/routes/settings_devices.rs`, `create_key_token`).

## 3. Who can make the server decrypt

Exception: while a workflow key copy exists, its collection is not end-to-end
encrypted against the server. The server can open every record in that
collection, other members' too, and so can anyone who controls the server or
reads its environment and database. "Read only", "this workflow only" and the
expiry are rules in the server's code, not cryptography; only the limit to the
chosen collections is cryptographic. A backup made while the copy existed
still holds it. Moving the collection to a new key makes the copy useless.

A keyed run changes what it may do once it has read encrypted data. Text
planted in a note, a synced calendar event, a search result or the record
that started the run could otherwise tell the model to put decrypted text
into a web search query or into an unencrypted record. So, from the first
tool call answered with a copy (`Keys::from_source` sets the run's flag
before anything is decrypted, also when the call then fails), `web_search`
is refused and no longer offered, and every change outside encrypted
collections waits for the member, also in "Save at once"; writes that stay
encrypted (`notes_create` and `notes_append` that a device seals) are saved
as before. A turn's reads run before its searches and changes, so a search
or a change asked for in the same turn as a read counts as after it. The
flag lives in the run's toolbox for the whole run; no tool result, context
or grant clears it, and a keyed run never continues in another process: its
job runs once, a crashed one is failed (`agent::discarded`), it cannot ask
the member a question, and its conversation cannot be replied to
(`src/routes/ai/runs.rs`, `find_conversation`).

The member can lift each restriction for one workflow, in the grant and
its desktop dialog: "search after read" (`search_after_read`) and "save
after read" (`save_after_read`), both off by default. With one on, the
matching leak path is open again: a planted instruction can make the run
send note text to the search provider, or copy it into tasks and events
that reach synced calendars, webhooks, report emails and connected apps.
This is notified, not prevented: the workflow's owner gets one
`workflow_key_search` or `workflow_key_saved` notification per run, which
holds neither the query nor any note text. A change to a published note
waits for the member whatever the permissions say.

A run that one of the member's devices drives, or one that was sent notes a
device decrypted, follows the same rule where notes are end-to-end
encrypted, or where People is and the workflow's tools reach it (an
extension's workflow whose scopes allow People's records). The server cannot
see what the device read, so it treats the run as having read encrypted data
from its start (`src/routes/ai/toolbox/device.rs`, `reads_sealed`): in "Save at once" the run's
changes outside encrypted collections (tasks, events and anything else the
server saves in plain form) wait for the member, and the notes that the
device seals are saved as before. The workflow's own "save after read"
(`workflows.save_after_read`) lifts this. It is off by default and only the
member sets it; an extension's manifest cannot. It is a rule in the
server's code, not bound to anything cryptographic, and the owner gets one
`workflow_key_saved` notification per run that uses it. A change to a
published note waits for the member either way (`src/routes/ai/toolbox.rs`,
`Toolbox::holds_plain_saves`; `src/routes/ai/agent.rs`, `prepare`).

The first time in a workspace that the server runs a member's workflow with
a key copy because none of their devices took the run, the member gets one
`workflow_fallback` notification saying so. It names the workflow and holds
no note text. `memberships.workflow_fallback_notified_at` records that it was
sent, so the member gets it once per workspace (`src/routes/workflows.rs`,
`notify_first_fallback`). Such a run records in `context.notes_through` when
it started, so the next device run reads the notes changed after that, not
again the ones the server's run covered (`begin`, `since`). Each encrypted collection has the member's switch
"Run workflows while my devices are off", stored in the `workflow_fallback`
member preference; with it off, the member's desktop gives the server no copy
for that collection. For an extension's workflow the desktop wraps only the
collections its tools reach, which the server lists in
`device_context.collections` (`clients/app/src/workflow_fallback.ts`,
`reaches`).

What the copy is bound to depends on who attacks it:

- Someone who can write to the database and also read the server's
  encryption key (`AQUAMARINE_ENCRYPTION_PRIMARY_KEY`) can unwrap the copy
  and read the collection.
- Someone who can only write to the database cannot redirect a copy to
  another model or search host: the hosts are in the AAD. They cannot change
  what the workflow is told: the instructions, owner, "Changes" mode, hosts
  and the two permissions after reading are sealed with an HMAC under a key
  derived from the primary key, and the permissions are in the AAD too;
  switching one on in the database fails the run with "This workflow changed
  after it was given access to encrypted data." They
  cannot start a run with another prompt either: a keyed run reads nothing
  unless its prompt is one `begin` builds from the sealed instructions. They
  can point the provider row at another account or address, but the run then
  fails, because the copy keeps a seal of the provider's id, address and key.
- A keyed run follows only the workflow's own instructions. The member's own
  AI instructions, About me and "memory" note are not given to it, so text in them
  cannot steer what the run does with what it reads.

### 3.1 The key ring rule

The server opens a sealed row only when `Keys` holds that collection's key
(`src/key_ring.rs`, `Keys::load`, called through `sealed::keys` in
`src/routes/sealed.rs`). A key ring is built in two cases: on a request that
authenticates with a key token (`Session::token_secret` in `src/auth.rs`),
and in a workflow run whose workflow has a live key copy, for reads only
(`Keys::for_workflow`; section 3). Every other request and job has no key
ring:

| Request | Key ring | Reads sealed rows | Writes sealed fields |
| --- | --- | --- | --- |
| Browser cookie, device token, extension token, background job (webhooks, AI run without a stored key, mail) | none | answers `ciphertext` and `key_version` with sealed fields null (`src/routes/pages.rs`, `serialize_all`; `src/routes/calendar.rs`, `Event::json`, a private method of `Event`) | plain text is refused with `Locked` / 403 (`src/routes/pages.rs`, `locked`); the device sends ciphertext (`src/routes/sealed.rs`, `client_ciphertext`) |
| Key token (`aqm_...`) on the REST controllers listed in 3.3 | the collections the token holds | server decrypts in memory and answers plaintext | server encrypts on save (`src/routes/sealed.rs`, `seal`); the request body carries plaintext |
| Key token on `/mcp` | the collections the token holds | extension tools and the notes and events tools answer plaintext for held collections (`src/routes/ai/extension_tools.rs`, `Keys::load`; `src/routes/ai/workspace.rs`, `run`) | they seal what they write |
| Workflow run with a stored key (`context.keyed`) | the workflow's live copies, for reads only (`src/key_ring.rs`, `Keys::for_workflow`, reached only from `Toolbox::call` with `KeySource::Workflow`) | the notes and events tools and the held collections' list and get extension tools answer plaintext, which goes to the owner's model provider at the host the copy was given for; from the first such read, web search is refused and changes outside encrypted collections wait for the member, unless the grant allows each (section 3) | never: writes go through the device path of a run without keys, and the change keeps agent origin |
| Workflow run its device drives (`context.device_loop`) | none | as for a device token; the device reads and decrypts the notes itself | the device seals what is accepted, as for any run without keys; where notes are sealed, changes outside encrypted collections wait for the member unless the workflow's `save_after_read` is on (section 3) |

The `/mcp` notes and events tools open sealed pages and events with the
key token's ring, as the REST controllers do: `notes_get`, `notes_list` and
`events_list` answer the opened text, and `notes_create`, `notes_update`,
`notes_append`, `notes_replace_section` and the event writes seal what they
save (`src/routes/ai/workspace.rs`, `run` and `opened`). The resource
`aquamarine://notes/<id>` opens a sealed page the same way
(`src/routes/ai/endpoint.rs`, `find_record`). The ring reaches
these tools only on reads and on the writes `/mcp` runs without an undo
snapshot (`src/routes/ai/executor.rs`, `run_unlogged`), so no opened text is
kept in `ai_actions`. A token without the keys gets no ciphertext: each sealed
record's `ciphertext` and `key_version` give way to `"encrypted": "End-to-end
encrypted: its text can't be read here."`, in tool answers and resource reads
(`src/routes/ai/endpoint.rs`, `Caller::readable`). Its writes to sealed text
are refused as locked. Search (`notes_list` with a
query, and `search`) still reads only the plain columns, so it does not find
sealed pages. A key token may write plain tasks and events from what it
read; the plain-copy guard that stops extensions doing so is not applied to
`/mcp` (owner decision, 2026-11-17).

A sealed row whose key the token lacks stays locked and does not fail a list
(`src/key_ring.rs`, `Keys::load`: a grant that does not unwrap counts as not
held).

### 3.2 What the server learns from a key token request

| Item | Evidence |
| --- | --- |
| The token secret, on every request | `src/auth.rs`, `resume_key_token`; `docs/research/account-keys.md` |
| Plaintext of every field the token's key opens, for the request | `src/key_ring.rs`, `Keys::open`; `src/routes/sealed.rs`, `open` |
| Plaintext of any write made with the token | `src/routes/sealed.rs`, `seal`; `src/key_ring.rs`, `Keys::seal` |

A modified server can log the secret and read everything the token was
granted. This is inherent to bearer tokens and is already recorded in
`docs/research/account-keys.md`.

### 3.3 Key token limits

| Limit | Evidence |
| --- | --- |
| Kind `device`, with a digest, public key and encrypted private key; expiry required, at most 365 days | `src/routes/settings_devices.rs`, `create_key_token` |
| Scopes only from `read:extensions write:extensions read:notes write:notes read:calendar write:calendar` and the narrow `read:extensions:<id>` and `write:extensions:<id>`, with at least one `read:` | `KEY_TOKEN_SCOPES` in `src/routes/settings_devices.rs` |
| REST controllers only `pages`, `calendar_events`, `extension_records`, `extension_files`, `suggestion_decisions` and `ai_comments`; every other controller answers 403. `/mcp` is also reachable | `KEY_TOKENS` constants (`src/routes/pages.rs`, `calendar.rs`, `extension_records.rs`, `extension_files.rs`, `suggestion_decisions.rs`, `page_ai_comments.rs`); `src/auth.rs`, `require_scope` |
| The token reaches only collections it holds a key for, plain ones included | `src/routes/extension_records.rs`; `src/routes/ai/extension_tools.rs` |
| Cannot publish: `publish:notes` is not an allowed key token scope | `KEY_TOKEN_SCOPES` in `src/routes/settings_devices.rs` |
| Only a desktop with the whole account key can make one, and it must carry a certificate that verifies against the account's signing key | `src/routes/settings_devices.rs`, `create_key_token` |
| Query string containing `aqm_` is refused; 20 failed token checks per address in 10 minutes answer 429 (counted in memory, so a restart clears them) | `src/auth.rs`, `refuse_token_in_query`, `Throttle` |
| Bound to one workspace | `sessions.account_id` set in `create_key_token` |

## 4. Tokens and scopes

### 4.1 Token kinds

| Kind | How made | Scopes | Carries keys | Evidence |
| --- | --- | --- | --- | --- |
| Browser session | Sign in (passkey, magic link, GitHub); cookie | none (full) | no | `src/browser.rs`, `start_session`; `src/auth.rs`, `BROWSER_LIFETIME` |
| Device token | Sign-in flow, or `POST /settings/devices` | `scopes: nil` means full; a list means only those scopes. A full token from the sign-in flow is the app's own (`interactive`); one from `POST /settings/devices` cannot take a provider's key or report capabilities | no | `src/auth.rs`, `Session::full`, `allows`; `src/routes/settings_devices.rs`, `create` |
| MCP OAuth token | The consent page of `/oauth/authorize` | the MCP scopes in 4.3, plus `publish:notes` only when the person ticks it | no | `src/routes/mcp_oauth.rs`, `MCP_SCOPES`, `decide`, `create_token` |
| Extension token | `POST /settings/devices` with `kind: extension`, minted by the app with the manifest's scopes | the manifest's scopes, plus those of the `scopeChoices` option the member picked; reaches its own extension's records and files without a scope, and never another extension's | no | `src/routes/settings_devices.rs`, `inherit`; `src/routes/extension_records.rs`, `require_extension_data_scope`; `clients/app/src/extensions/host.ts` (token minted where `kind: "extension"` is sent) |
| Key token | Desktop only, see 3.3 | limited set | yes | `src/routes/settings_devices.rs`, `create_key_token` |
| Runner | `POST /settings/runners` from a desktop that holds the whole account key; the token is shown once | none; reaches only the routes in 4.4, in the workspace it was made in | no; its keys stay on its own machine (4.4) | `src/routes/settings_runners.rs`, `create`; `src/auth.rs`, `require_scope` |

A token made by a scoped token can only hold scopes the maker holds, needs
`write:settings`, and is bound to the maker's workspace
(`src/routes/settings_devices.rs`, `create`). A scoped token cannot list or
sign out devices (`DevicesController` refuses reads). A full token can make
any token, including a full one.

The extension host passes the app's sealing object to the extension's API
client, so an extension with notes or calendar scopes reads and writes those
rows decrypted by the app; the keys do not enter the sandbox
(`clients/app/src/extensions/host.ts`, `api.sealing = this.store.api.sealing`).

### 4.2 Scopes

The 11 families in `ALL_SCOPES` (`src/auth.rs`) are notes, tasks, projects,
routines, tags, calendar, focus, notifications, workspace, settings and
extensions. Each has `read:` and `write:`; `publish:notes` is separate. A
controller with `Rule::Refused` refuses every scoped token; `Rule::AnyRead`
accepts any read scope; `Rule::Own` skips the scope check for extension data
(`src/auth.rs`, `Rule`, `require_scope`).

| Scope | Reaches | Plaintext the server holds for it |
| --- | --- | --- |
| `read:notes` | Pages (bodies only through the page endpoint, not the list), tags, links, publication state and publishing domains, suggestion decisions and AI comments of notes; the Ask endpoint | Plain pages in full; sealed pages as ciphertext (key ring needed to open). `POST /ask` is gated by `read:notes` and sends page text to a language model (see 5) (`AsksController` in `src/routes/ai/ask.rs`). |
| `write:notes` | Create and update pages, import a vault, write suggestion decisions and AI comments | Plaintext writes are refused on sealed pages without a key ring (`src/routes/pages.rs`, `locked`). `settings/imports` needs it (`src/routes/export.rs`). |
| `publish:notes` | Publish and unpublish pages, custom domains | Publishing copies the title and body into `publications` as plaintext. `write:notes` alone cannot publish (`PublicationsController`, `PublishingDomainsController`). |
| `read:tasks`, `write:tasks` | Tasks, subtasks, captures, the capture parser | Plaintext (1.2). `POST /parses` needs `read:tasks` (`src/routes/captures.rs`). |
| `read:projects`, `write:projects` | Projects | Plaintext. |
| `read:routines`, `write:routines` | Routines, steps, runs | Plaintext. |
| `read:tags`, `write:tags` | Workspace tags | Plaintext. |
| `read:calendar`, `write:calendar` | Calendar events (`/calendar_events`) | Sealed title, location, link, description; plaintext times and timezone (1.1). The combined `/calendar` needs `read:tasks` and `read:calendar`. |
| `read:focus`, `write:focus` | Focus sessions | Plaintext. |
| `read:notifications`, `write:notifications` | Notifications | Plaintext. A token sees the notifications for the member it signs in as (`src/routes/notifications.rs`, `VISIBLE`). |
| `read:workspace` | `GET /me`: workspace name, member names, preferences (workspace keys and the signed-in member's own), onboarding state | Plaintext. `/today` needs `read:workspace`, `read:tasks`, `read:calendar` and `read:routines`; `/report` needs `read:workspace`, `read:tasks`, `read:focus` and `read:routines` (`src/routes/views.rs`). |
| `write:workspace` | `POST /accounts` and `DELETE /accounts/:id` | Both also require an unrestricted session (`require_unrestricted` in `src/routes/accounts.rs`), so a scoped token cannot use them. `PATCH /me` needs `write:settings`. |
| `read:settings` | Members (including email addresses), webhooks, connections, the Ask settings, extensions list | Plaintext (`src/routes/members.rs`, `src/routes/settings_webhooks.rs`, `src/routes/connections.rs`, `src/routes/settings_ask.rs`, `src/routes/extensions.rs`). Devices and passkeys are not listable by a scoped token. |
| `write:settings` | Everything above, plus making tokens, inviting members, setting webhooks, connections, the Ask key, onboarding and `PATCH /me` | A holder of `write:settings` can mint tokens within its own scopes (`src/routes/settings_devices.rs`, `create`). |
| `read:extensions`, `write:extensions` | Every extension's records and files | Plain collections as plaintext; sealed ones as ciphertext, unless the request is a key token (`src/routes/extension_records.rs`, `require_extension_data_scope`). |
| `read:extensions:<id>`, `write:extensions:<id>` | One extension's records and files, and its MCP tools | As the broad scope, for that extension only. The broad scope covers the narrow one, never the reverse (`src/auth.rs`, `covers`, `known_scope`). |
| any `read:` scope | Search, change feed (trimmed to the token's families) | `SearchesController`, `ChangesController` in `src/routes/views.rs`. |
| all `read:` scopes | Workspace export | Export returns ciphertext for sealed rows it cannot open (`src/routes/export.rs`, `add_sealed`). |

A full token (`scopes` nil) holds every scope above and every `settings/*`
action (`src/auth.rs`, `Session::full`). Routes marked `Rule::Refused` for
scoped tokens, such as `ai/runs`, `ai/actions`, `ai/providers`,
`ai/servers`, `identity_keys`, `collection_keys` and
`extension_encryptions`, need a full session.

### 4.3 MCP

`/mcp` accepts bearer tokens only, never cookies, and checks scopes before the
message reaches the tool (`src/routes/ai/endpoint.rs`, `create`, `sign_in`,
`denial`). A full token skips the scope check. Tool scopes are set in
`tools()` in `src/routes/ai/workspace.rs`:

| Tools | Scope |
| --- | --- |
| `notes_list`, `notes_get`, `notes_publication_get` | `read:notes` |
| `notes_create`, `notes_update`, `notes_append`, `notes_replace_section`, `notes_archive` | `write:notes` |
| `notes_publish`, `notes_unpublish` | `publish:notes` |
| `tasks_list`, `tasks_get` | `read:tasks` |
| `tasks_create`, `tasks_update`, `tasks_complete`, `tasks_reopen` | `write:tasks` |
| `routines_list`, `routines_get` | `read:routines` |
| `routines_start` | `write:routines` |
| `events_list` | `read:calendar` |
| `events_create`, `events_update`, `events_delete` | `write:calendar` |
| `search` | any `read:` scope |

The in-app assistant has more tools (`AI_TOOLS` in the same file: `notes_move`,
`notes_restore`, `projects_*`, `tags_list`, `tasks_pause`, `tasks_resume`,
`tasks_unschedule`, `routines_advance`, `routines_defer`, `routines_abandon`);
MCP clients never see them. The resources `aquamarine://notes`,
`aquamarine://tasks` and `aquamarine://routines` need `read:notes`,
`read:tasks` and `read:routines` (`RESOURCES` in
`src/routes/ai/endpoint.rs`). Extension tools use `read:extensions` or
`write:extensions`, or the same scope narrowed to the tool's extension
(`src/routes/ai/extension_tools.rs`, `extension_scope`). Writes go through the
change list so the person can see and undo them in the app, except in a sealed
collection, where only the tool and the record's id are kept
(`src/routes/ai/endpoint.rs`, `call`, `run_unlogged`), and a change that would
lose sealed text for good needs `confirm: true` (`unconfirmed_loss`).

An OAuth client can also sign in to `/mcp` without a token header
(`src/routes/mcp_oauth.rs`). The person signs in with the browser cookie and
allows the client on a consent page. The client then gets a plain device token
bound to the chosen workspace, with `read:notes`, `write:notes`, `read:tasks`,
`write:tasks`, `read:projects`, `read:routines`, `write:routines`,
`read:calendar`, `write:calendar`, `read:extensions` and `write:extensions`
(`MCP_SCOPES`), and `publish:notes` only when the person ticks it. The token
does not expire, carries no collection keys and is listed in Settings,
Devices.

Outbound OAuth is separate: it signs the person in to one of their own remote
MCP servers. `POST /ai/servers/:id/sign_in` answers a signed start link, and
`/integrations/mcp/start` and `/integrations/mcp/callback` run the flow; the
server keeps the pending sign-in and tokens encrypted
(`src/routes/ai/servers.rs`, `sign_in`; `src/routes/ai/oauth.rs`).

### 4.4 Self-hosted runner

A runner (`crates/aquamarine-runner`) is one more device of the member, on a
machine they run. It registers a P-256 device key like the app does, and a
desktop approves it after the member compares the pairing code. The desktop
wraps only the decrypting half of the account key to it: the server refuses a
grant that adds the signing half (`src/routes/keys.rs`, `insert_grant`), so a
runner can read notes but cannot approve devices, sign collection keys or
rotate the account key.

Its session is of kind `runner`, has no scopes and is refused everywhere
except routes whose controller sets `RUNNER_READ` or `RUNNER_WRITE` to
`Rule::Own` (`src/auth.rs`, `require_scope`). Those are:

- `GET /workflows/due`, `POST /workflows/:id/claim`, and
  `POST /workflows/:id/run` only for a workflow it claimed and only with
  `loop: "device"` (`src/routes/workflows.rs`, `DeviceRunsController`)
- `POST /ai/runs/:id/tool_calls` and `/finish`, only for runs whose
  `ran_on.session_id` is its own (`src/routes/ai/runs.rs`, `runner_drives`)
- `GET /ai/providers/:id/key` (`src/routes/ai/providers.rs`, `takes_key`)
- `PUT /session/capabilities`, with platform `runner`
- `GET /identity_key`, without the recovery grant and with only its own
  workspace's collection keys (`src/routes/keys.rs`, `show`);
  `GET /collection_keys`, `PUT /collection_keys/device`
- `GET /pages`, `GET /pages/:id`, and only the sealed page records under
  `GET /extensions/aquamarine/encryption/pages/records`; the other core
  collections' records and `/pages/attached` refuse it
  (`src/routes/extension_encryptions.rs`, `RUNNER_REFUSED`)
- `GET /extensions/:extension_id/records/:collection`, only for an end-to-end
  encrypted collection (`src/routes/extension_records.rs`)
- `GET /ai/actions?auto_apply=1`, and apply (with `sealed`) or reject only for
  a proposed action that waits for a device to seal it
  (`src/routes/ai/actions.rs`, `runner_may_decide`)

`/mcp` refuses it. A runner's run leaves the server what a desktop's device
run leaves: the ids and times of the notes and people it read, and the run's tool calls
and reply. The runner writes the notes into the prompt it sends to the
provider itself, and in a one-member workspace the memory note's text as
well, so neither reaches the server.
`ran_on` adds `platform: "runner"`.

The runner keeps its token, its device key and the pinned account key in one
file, `runner.json`, mode 0600 (`$STATE_DIRECTORY`,
`$XDG_STATE_HOME/aquamarine-runner`, `~/.local/state/aquamarine-runner` or
`/var/lib/aquamarine-runner`), or reads it from `$CREDENTIALS_DIRECTORY`
when systemd passes it as a credential. It sets that directory to mode 0700
when it writes the file and when `run` starts, if the directory belongs to
the runner's user (`crates/aquamarine-runner/src/store.rs`, `keep_private`).
The account key, the notes keys and the provider key exist only in its
memory; it fetches the provider key for each run and never logs it. It
reaches the server and the provider only over https, or plain http to
`localhost` or a loopback address (`provider.rs`, `secure_url`). Before it
claims a run it checks that it holds every notes key version the notes use;
otherwise it claims nothing, and a note it cannot open fails the run, so no
run skips a note. Notes read by a runner are as private as that
machine: anyone who can read `runner.json` and reach the server can read
the workspace's notes.

Revoking a runner that was never approved deletes its session
(`DELETE /settings/runners/:id`). An approved runner holds the decrypting
half, so that route answers 409 for it, and it is revoked like an approved
device: `PUT /identity_key/rotate`
with its session in `revoke_session_ids`, and the collections moved to new
keys.

## 5. Paths where plaintext reaches the server or a third party

| Path | What leaves | Evidence |
| --- | --- | --- |
| Publishing | Title and body, as plaintext in `publications`; a sealed page's text comes from the device in the publish request | `src/routes/pages/publications.rs`, `publish`, `take_snapshot` |
| Key token or MCP client | Decrypted text to the MCP client and its model provider; the server holds it in memory for the request. For `/mcp` this covers extension tools and the notes and events tools (3.1) | `src/key_ring.rs`, `Keys::open`; `docs/research/key-wrapped-tokens.md` |
| Ask (`POST /ask`) | Up to 8 pages, 6,000 characters each, to Anthropic with the workspace's own key. The search reads the plain `title` and `body` columns, so sealed pages are blank and never picked, and key tokens cannot reach `asks`. A legacy plaintext title on a sealed page can still match | `src/routes/ai/ask.rs` (`NOTE_LIMIT`, `NOTE_CHARS`, `pick`), `AsksController` |
| In-app AI assistant | The prompt, the selected text and selected records go to the person's model provider, and are stored in `ai_runs`. The `selection` string comes from the device, and may be text decrypted there. So does `memory`: where notes are sealed, the first 2,000 characters of the note titled "memory", decrypted on the device, go to the server with every request (assistant, capture and "Ask about this"). In a one-member workspace the server passes them to the model provider and removes them from `ai_runs` when the run ends; in a shared workspace it drops them before the run is stored. Tools that read or change sealed collections are removed from the toolbox for a request with no key ring, except an extension's create tools: the model can propose a new record, and the app seals it on accept. Until it is decided, that proposal's text sits in `ai_actions.arguments`; accepting or skipping it leaves only the record id and a generic summary there. The run's transcript keeps the text the model wrote, as it keeps the rest of the conversation. A sealed page or event that a read tool answers or the user selected reaches the model without its ciphertext, marked as encrypted. The system prompt also lists, in `<installed_extensions>`, the name and manifest description of each extension the member turned on that the run may know of: one with tools when one of its tools is offered, and one without tools when the run may read notes or the extension's records, or is that extension's workflow. The description is the extension author's plain text, stored in plain in `extension_installs.declaration`, and is no record data. A keyed workflow run gets no list | `src/routes/ai/toolbox.rs` (`Toolbox::load`, `SEALED_TEXT_TOOLS`, `offered`, `extension_listing`), `src/routes/extensions.rs` (`visible`, `listing`), `src/routes/ai/workspace.rs` (`compact`), `src/routes/ai/executor.rs` (`apply_workspace`), `src/routes/ai/actions.rs` (`forget_sealed_record`, `forget_sealed_text`), `clients/app/src/extensions/host.ts` (`sealProposedRecord`) |
| Capture chat in a workspace whose notes are sealed | The message is first written to the daily note, which is sealed with the pages. It goes to the model provider as an assistant run only after the person has agreed to that provider's host. The chat asks once per host: "Your notes are encrypted, so the assistant didn't read this. To let it, what you write here is sent without encryption to the server and to <provider> (<host>)", with Allow and Not now. Allow saves the host in `localStorage` (`aquamarine.capture-ai.<account>`) and does not send the message that raised the question. Not now asks again in the next session. Without agreement, or when the provider settings cannot be read or name no host, no AI run starts and the message stays in the daily note; lines written as `- [ ] task` still become tasks, with plain titles. When a capture run ends (finished, failed, cancelled or stopped by a restart), its `prompt`, `context.selection` and transcript (which holds the prompt text sent to the model and what the tools read) are cleared in the same transaction that ends it. The reply stays in plain, and a reply in the same chat starts from the earlier replies only | `clients/app/src/capture.ts` (`CaptureChat.mayRun`, `handle`, `allowAi`, `declineAi`), `clients/app/src/screens/capture_consent.tsx`, `clients/app/src/suggest_setting.ts` (`captureAiAgreed`, `saveCaptureAiHost`, `notesSealed`), `src/routes/ai/agent.rs` (`forget_sealed_text`), `src/routes/ai/runs.rs` |
| "Ask about this" in a workspace whose notes are sealed | The question and the quote go to the model provider as an assistant run (`light: true`), with up to 2,000 characters of the note on each side of the quote. It needs the "Check with AI" opt-in that names the host. When the run ends, `prompt`, `context.selection` and the transcript are cleared. The device then saves the answer beside the note in `page_ai_comments`, sealed with the pages key. Once that save succeeds, the device asks the server to clear the run's reply (`POST /ai/runs/:id/forget_reply`). Until then, or if that request fails, the reply stays in plain in `ai_runs` | `clients/app/src/note_comments.ts` (`askAbout`, `follow`), `clients/app/src/screens/note_suggestions.tsx` (`aiSuggestionsOn` check before `askAbout`), `src/routes/ai/agent.rs` (`light`, `around`, `forget_sealed_text`) |
| An assistant or workflow run that writes to a sealed note | The run cannot read sealed notes, so it holds no text from one, except a keyed workflow run, which reads them with the key copy its owner gave (see "Workflow run with a stored key"). What it writes with `notes_create` or `notes_append` is held in plain on the server, in `ai_actions.arguments`, until one of the member's devices accepts the change: the device seals the whole page and sends the ciphertext with the accept, and the server then keeps only the note's id. The text also went to the member's model provider, which wrote it. A workflow run's transcript is cleared when the run ends. Its reply stays and may repeat what was written. It stores no lists or buttons beside the reply (`ai_runs.blocks`): a workflow run's calls to `show_records` and `suggest_actions` are refused. A run from the AI bar keeps its transcript and prompt, as it does for the rest of the conversation, and the lists and buttons the model wrote, which may also repeat the text. A change nobody accepts or skips keeps its text for at most 30 days: the job that runs each minute then rejects it and deletes the text (`reject_old_sealed_notes`). A change replaced by a later proposal in its conversation loses its text at once. An accepted append that named its note by date keeps the summary "Add to a note", not the date, which would be the sealed note's title beside its id. For a `notes_append` named by `date`, the device finds or makes that day's note; the server cannot tell which sealed page is a day's note, so two devices can, rarely, each make a daily note for the same day | `src/routes/ai/executor.rs` (`apply_sealed_note`), `src/routes/ai/actions.rs` (`forget_sealed_note`), `src/routes/ai/agent.rs` (`forget_sealed_text`), `src/routes/pages.rs` (`create_sealed`, `replace_sealed`) |
| Undo of an accepted append to a sealed note | For up to 24 hours the server holds one earlier ciphertext of the note, in `ai_actions.undo`, with its key version. The server cannot read it. Undo puts it back unless the note was saved since or the pages moved to a new key. It is deleted when the change is undone, by the job that runs each minute once the change is 24 hours old, when a later change to the same note is accepted, when the note is deleted, and when the pages are moved to a new key. Beside it the server keeps the note's earlier category, date and tag names, which it already held in plain on the page, and Undo puts them back | `src/routes/ai/executor.rs` (`apply_sealed_note`, `revert`), `src/routes/pages.rs` (`replace_sealed`, `restore_sealed`, `destroy`), `src/routes/ai/actions.rs` (`forget_expired_undo`, `forget_page_undo`), `src/routes/extension_encryptions.rs` (`update`) |
| Turning on encryption for pages | Clears `prompt` and `context.selection` on every finished run in the workspace. A run still going clears its own when it ends | `src/routes/extension_encryptions.rs` (`redact_ai_history`) |
| Event sheet in a workspace whose calendar events are sealed | The title is not sent to `/parse`, so the sentence parser does not fill in times, a location or tags from it, and the typed title is saved as written | `clients/app/src/screens/calendar.tsx` (`parseNow`) |
| Tasks made from sealed note text | Note suggestions, the journal sweep and capture runs make tasks from sentences of a sealed note. Tasks are never sealed, so the title is stored in plain, often with no click when tasks are set to Auto. This is by decision, not a gap to close: tasks proposed from note sentences keep plain titles | `clients/app/src/screens/note_suggestions.tsx`, `clients/app/src/sweep.ts`, `clients/app/src/capture.ts`; `docs/rewrite/audit-fixes-2026-12-04.md` |
| Check with AI (note suggestions) | Changed paragraphs and candidate titles go to the provider and the decision model endpoint. For a sealed workspace only after the opt-in that names each host | `src/routes/ai/suggestions.rs`, `src/routes/ai/decision.rs`, `clients/app/src/suggest_setting.ts` |
| Workflow run with a stored key | The run opens sealed records of the held collections and sends what it reads to the owner's model provider; text sent there cannot be taken back. The copy names the provider's host and keeps a seal of the provider's id, kind, address, API key and model name; a run whose provider is another one, or the same one with another kind, address, key or model, fails with "This workflow's access was given for <host>. Confirm it again in Settings > Models and tools." Outside the test environment, and unless private hosts are allowed, a keyed run is refused when the provider is not reached over https. The run is given the workflow's instructions only, not the member's own AI instructions, About me or "memory" note. The transcript is never written (`'[]'` in the final update) and a provider's error text is replaced. The reply is stored as for any workflow run and can repeat what the run read; deleting the run deletes it. What the run writes waits in `ai_actions.arguments` as for any run; once a change is skipped, replaced, rejected after 30 days, fails or is undone, its arguments are cut to the ids (UUIDs only) and its summary to the tool's name, and its result, error and undo record are deleted (`forget_keyed`). Before it has read encrypted data, a run in "Save at once" saves what any saving run saves; it holds no decrypted text then. Once it has read, every change outside encrypted collections waits for the member in `ai_actions.arguments`, also in "Save at once", and the reply ends "Waits for you: this run read encrypted data."; a plain record reaches synced calendars, webhooks, connected apps and the daily report email only when the member accepts it by hand. Only when the member turned on "save after read" in the grant does the run keep saving such changes without asking; that path is then open, and the owner gets one `workflow_key_saved` notification per run that counts the changes. A change to a note that is published waits for the member in every mode, so the run cannot put note text on the public page. An append named by `date` also waits whenever any encrypted note in the workspace is published, because the server cannot tell which sealed note is the day's; publications are snapshots, so even a saved change reaches the public page only when someone publishes the note again. It has no `web_fetch` and no remote servers, and `web_search` only when the grant allows it and the member's search provider is still the one the copy was given with: the copy names its host and keeps a seal of its kind, address and API key. A search is allowed only before the run has read encrypted data, so its query holds no decrypted text; after the first read `web_search` is refused and no longer offered, and a search asked for in the same turn as a read is refused too. Only when the member turned on "search after read" in the grant can a search after reading reach the search provider, and then with whatever text the model put in it; the owner gets one `workflow_key_search` notification per run, without the query. The ways decrypted text can leave the server or reach an unencrypted column in a keyed run are therefore: the model provider; the stored reply; the arguments of a waiting change, for at most 30 days; plain records the member accepts by hand; and, only when the member turned the permission on, search queries and plain records saved without asking. The copy is deleted when the owner or an owner or admin removes it, the workflow is deleted, its instructions, "Changes" mode, "save after read" or kind change without a fresh grant, the owner is demoted from admin or removed, turns AI off or resets the account key, or the collection moves to a new key; each of these fails a keyed run of the workflow that is still going. A copy that no longer opens, because the server's encryption key changed, fails the run and is shown as expired; it is kept, not deleted, so that the owner can confirm it again. The checks run when the run starts, before each turn and before each tool call that reads or writes the workspace | `src/routes/workflow_keys.rs` (`verdict`, `for_run`, `searched_after_read`, `saved_after_read`), `src/routes/ai/toolbox.rs` (`Toolbox::keyed`, `Toolbox::call`, `Toolbox::has_read`), `src/routes/ai/agent.rs` (`drive`, `handle`, `perform`, `published_note`), `src/routes/ai/actions.rs` (`forget_keyed`), `src/routes/workflows.rs` (`begin`) |
| Workflow that runs one tool with no AI | The tool's arguments are held in plain in `workflows.tool_arguments` for as long as the workflow keeps them, like a workflow's instructions. Where notes are end-to-end encrypted, the text a `notes_create` or `notes_append` step writes is therefore plain on the server, in that column and, until a device accepts each change, in `ai_actions.arguments`. Nothing is sent to a model provider. A step that runs a tool of one of the member's MCP servers sends its arguments to that server | `src/routes/workflows.rs`, `src/routes/ai/fixed_step.rs` |
| Workflow that fetches web pages | A run of a workflow with "Fetch web pages" on can request any public https URL the model chooses, at most 8 times in a run; private and local addresses are refused whatever `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS` says. The URL, with whatever the model put in its path and query, goes to that site from the server's address; no body and no header from the model is sent. The tool runs with no proposal, so text planted in a page, a note or a search result could make a run put workspace text the run has read into a URL. This is why the tool is off unless the workflow's owner turns it on, and why runs from the AI bar never have it. Sealed notes and events are not readable by such a run, so they cannot leave this way: a keyed run, the only kind that reads them, is refused `web_fetch`, and a workflow with a key copy cannot turn "Fetch web pages" on. The fetched text goes to the owner's model provider and is kept in the run's transcript | `src/routes/ai/web_fetch.rs`, `src/routes/ai/toolbox.rs` (`Toolbox::fetching`), `src/routes/workflows.rs` (`begin`), `src/outbound.rs` |
| Workflow that a record change starts | The run's prompt gains, for each changed record, only its kind (`Task`, `CalendarEvent` or `Page`), its id and the action (`created`, `updated` or `deleted`), with a sentence saying that nothing else is given. That is all the `changes` table holds, in a sealed workspace and a plain one alike, so no title or text of a sealed note or event reaches the prompt, the model provider or `ai_runs` from the trigger. The run reads plain records with its tools; a sealed or deleted record gives it nothing more than the id, except in a keyed run, which can open the sealed records of the collections its copy holds (see "Workflow run with a stored key"). An MCP client that writes a watched record is told the name of the token owner's workflow that the write starts, and `workflows_list` tells it those workflows' names and what starts them, never their instructions. In a shared workspace: a task a workflow made shows `created_by` `Workflow: <workflow name>` to every member, not only the workflow's owner. Another member's change starts the workflow, and when that member's MCP client keeps doing so, the owner's loop notification and `may_loop` name that member's token. Only MCP clients' changes are counted towards a loop; one through the REST API or a webhook is not flagged, only held to 24 runs in 24 hours. `GET /workflows/writers` lists the names of the member's own scoped tokens that have the write scope, whether or not they were used over MCP | `src/routes/workflows.rs` (`changed_prompt`, `unhandled`, `started_by_write`, `watching`, `pause_if_looping`, `writers`), `src/routes/ai/endpoint.rs` (`call`) |
| Workflow run on a device, with notes sent to the server | The server still accepts up to 40 notes a device decrypted, with an extension's tagged notes and People's names and `close`, in the run's prompt, kept in `ai_runs` only until the run ends. The app no longer sends them: on the desktop and in the browser it drives the run itself (next row). This path is unused by the app | `src/routes/workflows.rs` (`DeviceNotes`, `forget_device_notes`), `src/routes/ai/toolbox/device.rs` |
| Workflow run its device drives | A device that claimed a workflow, or pressed Run now on one that runs on a device, starts the run with `loop: device`; the desktop app, the browser and a runner (4.4) all do. The device then reads and decrypts the notes itself and calls the member's model provider directly: up to 40 notes changed since the workflow's last successful run (or, without one, the 40 changed most recently and any changed in the last 30 days), and for an extension's workflow that extension's tagged notes and, where its tools reach People, each person's name and `close`. Where notes are end-to-end encrypted and the workspace has one member, the device also puts the first 2,000 characters of the note titled "memory" inside `<memory>` at the end of the run's first message; with plain notes the server puts that note in the system prompt, as for any run. Those go only to the provider. The server gets the ids of the notes titled "memory" and nothing else of them. For an extension's workflow the server also gets, in `context`, the id, `updated_at` and `cut` of each note in `<device_context>` and the id and `updated_at` of each person, and no title, body, name or `close` (it answers 422 to any). It keeps them in `context.device_context` while the run runs, so that it offers the tools that change those records and refuses a change to one saved after the device read it. The desktop app sends provider requests from the app process, not the webview, so the provider's CORS headers don't matter; its HTTP permission allows any HTTPS URL and plain HTTP to `localhost` and `127.0.0.1`, and it follows no redirect, keeps no cookies and sends no `Origin` header. A provider outside that permission, or on a loopback address while the server is not on this computer's loopback address too, is left to another device or the server. A browser calls only `api.anthropic.com` and `api.openai.com`, and a provider this session could not reach is not called again until the app restarts; the runs then go to another device or the server fallback, never to the server with notes. The server gets no note text from it, and no prompt except the workflow's instructions and the system prompt the server builds and hands to the device. Each tool call the model makes goes to `POST /ai/runs/:id/tool_calls`, at most 20 in one request, and is answered with the same toolbox as a server run: the same scopes, proposals and Undo in `ai_actions`, agent origin on what it writes, and the refusal to write to the notes titled "memory" whose ids the device sent. The run has no `web_fetch`, no `web_search` and no remote MCP servers. Tool call arguments reach the server and are kept in `ai_actions.arguments` as for any run; the run is marked `device_read`, so once a change is decided its arguments are cut to the ids. Where notes are sealed, a change outside encrypted collections waits for the member, also in "Save at once", unless the workflow's `save_after_read` is on (section 3). The device ends the run with `POST /ai/runs/:id/finish`; the reply is stored in plain, cut to 20,000 characters, and no transcript is kept. A failed run's error is a fixed message that names the provider's host and the HTTP status, never the provider's error text, which can quote the prompt. A run with no request for 15 minutes is failed | `src/routes/workflows.rs` (`DeviceLoop`, `begin`), `src/routes/ai/agent.rs` (`device_offer`, `device_calls`, `device_finish`, `Calls::answer`, `end`), `src/routes/ai/runs.rs` (`tool_calls`, `finish`, `fail_stale`), `clients/app/src/device_workflows.ts` (`startDeviceRun`, `notesSince`, `deviceContext`), `clients/app/src/device_loop.ts` (`driveDeviceRun`, `providerFetch`), `clients/app/src/store.ts` (`sealedMemory`), `clients/app/src-tauri/capabilities/http.json` |
| Provider key to a device | `GET /ai/providers/:id/key` answers the member's own provider's kind, address, model and API key in plain, so that a device driving a workflow run can call the provider. Only the member's own app (a browser session, the web app, or a desktop's sign-in, marked `sessions.interactive`) or one of their runners (4.4) gets it: a token made in Settings > Devices, a key token, a scoped token and an extension token are refused. The app fetches it at the start of each run it drives and holds it in a local variable for that run only; it is not stored, logged or put in an error. In the browser the request to Anthropic carries the header `anthropic-dangerous-direct-browser-access`, and the key is visible to any script running in the page | `src/routes/ai/providers.rs` (`key`, `takes_key`), `clients/app/src/device_loop.ts` (`loop`, `providerTurn`) |
| Remote MCP servers the assistant calls | Tool arguments go to a third-party server; arguments are stored in `ai_actions` | `src/routes/ai/toolbox.rs`, `ai_actions` in baseline |
| Webhooks | The full serialized record for tasks, pages, routine runs and focus sessions, posted to the webhook URL, in a job with no key ring. A sealed page goes as ciphertext (or a legacy plaintext title); tasks always go as plaintext | `src/webhooks.rs` (`EVENTS`, `record_json`), `src/routes/pages.rs` (`webhook_record`) |
| Server search | `ILIKE` over the plain `title` and `body` columns, in `GET /pages?q=`, `/search` and the MCP `notes_list` and `search` tools. Sealed pages are blank there and do not match, even for a key token | `src/routes/pages.rs`, `src/routes/views.rs` (`search`), `src/routes/ai/workspace.rs` (`matching`) |
| Integrations | Task titles and notes to Google Calendar and Todoist, task titles to Slack (completions and the daily plan), using stored tokens. Google events are read back as plain calendar events | `src/integrations/google.rs` (`event_attributes`), `src/integrations/todoist.rs`, `src/integrations/slack.rs` |
| Email reports | Task titles with project names in the daily mail; project names with task counts and minutes in the weekly mail. Each member chooses in their own preferences (`daily_report_email`, `weekly_report_email`) | `src/mailer.rs` (`daily`, `weekly`), `src/reports.rs` (`recipients`) |
| Request logs | The request log line carries method, path and request id only. No query string, header or body is logged, and a sign-in link's code in the path is replaced with `[FILTERED]`. The prompt, transcript and provider key of an AI run are not logged. Error logs name jobs and ids, not record text. Unchecked: the log level `AQUAMARINE_LOG` and the reverse proxy in front of the server | `src/lib.rs` (`TraceLayer`, `logged_path`), `src/routes/ai/agent.rs` (module comment) |
| Database copies | Dead tuples, write-ahead log and backups from before a collection was sealed still hold plaintext until vacuumed and rotated | `docs/research/key-wrapped-tokens.md` |
| Device copies | While pages or events are sealed and this device holds their key, the client snapshot in `localStorage` keeps their title, body and event text sealed with that key, and the outbox of unsent writes (in IndexedDB database `aquamarine_outbox`) is sealed the same way. A collection that is not sealed, or one this device has no key for yet, is kept as the server sent it. The snapshot also holds ids, tags, dates and other unsealed fields. The outbox is kept across sign-out and workspace switch for the same person's next sign-in. The bearer token is in `localStorage` in a browser and in the system keychain in the desktop app (a file in its data folder on a system without one, as for the device key); the link index in `localStorage` holds the refs and labels of encrypted events and extension records unsealed; the workspace folder holds decrypted Markdown | `clients/app/src/store.ts` (`snapshot`, `keepOutbox`, `holdWrites`, `dropSession`), `clients/app/src/outbox_db.ts`, `clients/app/src/link_index.ts`, `clients/app/src-tauri/src/session_token.rs`, `clients/app/src/vault.ts` |
| Extension code | An extension with notes or calendar scopes reads decrypted text through the app; the sandbox never gets keys | `clients/app/src/extensions/host.ts` (`api.sealing`) |
| Metadata | Ids, sizes, update times, which collections are sealed, which tokens hold which key versions, last-used IPs, the change feed, and per-kind suggestion decisions and notification reads by member | `docs/research/key-wrapped-tokens.md`; sections 1.1 and 1.2 |

## 6. Open questions

| # | Question |
| --- | --- |
| 1 | `docs/research/key-wrapped-tokens.md` (the "A sealed row has blank plain columns" bullet and the "Page titles, tags, links and aliases" risk row) says page titles stay plain and only the body is sealed. `PAGES.fields` in `src/routes/extension_encryptions.rs` seals `title` too. The code is taken as current here; the doc needs updating. |
| 2 | `docs/research/key-wrapped-tokens.md` (the key token request steps and the "Key tokens only on the JSON API and `/mcp`" row) says a key token reaches only the extension records controller. Six controllers have `KEY_TOKENS = true` (3.3), plus `/mcp`. The code is taken as current. |
| 3 | `docs/research/key-wrapped-tokens.md` (step 5 of the enable flow and the "Shared workspaces" row) says turning encryption on is refused in a workspace with more than one member. `everyone` in `src/routes/extension_encryptions.rs` wraps the key for every member's account key and refuses only when a member has no account key. The code is taken as current; the doc needs updating. |
| 4 | Closed. The server-keyed fields use `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` and `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT` (section 2). Where production gets the values is a deployment choice outside the repo. The server can read all server-keyed fields either way. |
| 5 | Closed for the Rust server: its request log has no parameters or bodies (section 5, Request logs). Whether the reverse proxy in front of it logs query strings or bodies is not checked. |
| 6 | Tasks, projects, routines, captures, notifications and tags are never sealed, though pages, events and extension records are; a sealed record's tags are plaintext too. Intended, or planned? The plan's rule "no plaintext in logs" assumes this boundary. Decided for tasks proposed from note sentences on 2026-12-04: they keep plain titles. |
| 7 | `pages.record_refs` is cleared on sealing, but `tasks.record_refs` stays plaintext (`tasks` in baseline). Intended? |
| 8 | Webhooks send plaintext task data and the ciphertext of sealed pages. Should the webhook payload for a sealed page omit the ciphertext and legacy title? |
| 9 | Closed. `sessions.token` stores the SHA-256 digest of the token (migration `20261117150000_digest_session_tokens.sql`, `src/auth.rs` `token_digest`). |
| 10 | Publication bodies are plaintext at rest and a password only gates the view. Is at-rest encryption of publications wanted? |
| 11 | Closed. Outbound OAuth to remote MCP servers is in `src/routes/ai/oauth.rs`. An inbound OAuth server for `/mcp` exists too: `src/routes/mcp_oauth.rs` (section 4.3). |
| 12 | Phase 4 imports the Tauri `localStorage` (extension tokens, installed extensions). The same storage holds the browser's bearer token and the snapshot (`clients/app/src/store.ts`, `snapshot`, `dropSession`); the desktop app keeps its session token in the keychain when it can. Whether the import should carry the bearer token or require sign-in again is undecided. |
| 13 | `PageLink` rows made before a page was sealed: `refresh_links` in `src/routes/pages.rs` removes them on the page's next save, but a page sealed by a bulk re-key may keep them until then. Not checked against data. |
| 14 | Android storage of the device key is not in this repo yet. It needs a row in section 2 when built. |
| 15 | The API and the export handle an unreadable sealed row differently: `serialize_all` in `src/routes/pages.rs` answers a blank sealed field as null plus the ciphertext, and `src/routes/export.rs` (`add_sealed`) adds only the ciphertext to the row it already built from the stored columns. Check which plain columns each one writes for a page sealed after its title was set, and make the core crate's rule the same for both. |
| 16 | Closed for the Rust server. REST search and MCP search both read the plain columns and skip sealed pages (section 5, Server search); nothing decrypts in the server to search, also for a key token on `/mcp` (17). |
| 17 | Closed. Owner decision 2026-11-17: an AI client given the keys may read encrypted notes, and may write plain tasks and events from them, with no plain-copy guard on `/mcp`. The MCP notes and events tools now open and seal with the key token's ring as the REST controllers do (section 3.1; `src/routes/ai/workspace.rs`, `run`). A token without the keys gets a note that a sealed record is encrypted in place of its ciphertext (owner decision 2026-12-07). Contract cases `sealed/key-token-opens-notes-through-mcp` and `sealed/mcp-token-without-keys-gets-no-ciphertext`. |
| 18 | Closed. A finished capture or "Ask about this" run in a workspace whose notes are sealed, and every finished run when the notes become sealed, keeps no transcript: it is cleared with `prompt` and `context.selection` in the transaction that ends the run (`src/routes/ai/agent.rs`, `forget_sealed_text`; `src/routes/extension_encryptions.rs`, `redact_ai_history`). A later reply in that conversation starts from the earlier replies, not the earlier text (`opening`, `retold`). Contract case `ai/capture-in-encrypted-notes-keeps-no-prompt`. |
| 19 | Accepted. `tasks.source_anchor` and `page_id` tell the server which daily note and entry time a task came from, even when the note is sealed. They stay: tasks link notes in plain elsewhere too, and task titles are plain (6). |
