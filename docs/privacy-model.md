# Privacy model

What the server sees, who holds which keys, and what each token can reach, as
the code at commit `dfc9e0e` does today. Changes to the Rust server and the
Tauri/Solid client are checked against this document, so each row must stay
true or change on purpose.

Terms used in the tables:

| Term | Meaning |
| --- | --- |
| sealed | Encrypted on a device with a collection key. The server stores ciphertext and cannot read it unless the request carries the key (see section 3). |
| server-keyed | Encrypted at rest by Rails Active Record encryption. The server holds the key and reads the value in every request. |
| plaintext | Stored as typed. |
| published | Copied as plaintext into `publications` when the person publishes a page. |

Citations are `path:line`. A claim without one is marked as unverified.

## 1. Fields by model

### 1.1 Sealed collections

Two core collections and every extension collection that a desktop has turned
encryption on for. State lives in `extension_installs.encrypted_collections`
(`db/schema.rb:187`), keyed by collection name to current key version
(`app/models/extension_install.rb:61-67`). Pages and calendar events use the
reserved install id `aquamarine` (`app/models/concerns/sealed.rb:13`,
`app/models/extension_install.rb:92-110`).

A sealed row keeps its sealed columns blank and stores the fields as JSON in
`ciphertext`, bound to the row by `record|account|extension|collection|id|key_version`
(`app/models/concerns/sealed.rb:1-9`, `:66-68`, `app/models/collection_crypto.rb:63-65`).

| Model | Field | Server sees | Notes |
| --- | --- | --- | --- |
| Page | `title`, `body` | sealed | `seals :pages, :title, :body` (`app/models/page.rb:7`). Rows sealed before titles joined keep a plaintext `title` until the collection moves to a new key (`app/models/concerns/sealed.rb:93-94`, `app/controllers/api/v1/serializer.rb:69-72`, `db/migrate/20261111210000_queue_rekey_for_plain_page_titles.rb:1-5`). |
| Page | `link_titles`, `aliases` | cleared when sealed | Set to `[]` on sealing (`app/models/page.rb:166-170`). Links for a sealed page are rebuilt as empty on the server (`app/models/page.rb:204-208`); devices resolve links themselves. |
| Page | `record_refs` | cleared when sealed | `app/models/page.rb:67-69`. |
| Page | `category`, `note_date`, tags | plaintext | The device parses them from the body and sends them next to the ciphertext (`clients/app/src/sealing.ts:166-175`, `app/models/page.rb:172-179`). Tag names are plaintext rows in `tags` and `taggings` (`db/schema.rb:580-599`). |
| Page | `kind`, `parent_id`, `position`, `icon`, `template`, `favorite`, `archived_at`, `created_at`, `updated_at` | plaintext | `db/schema.rb:335-359`. Folder structure and activity times are visible. |
| Page | `ciphertext` length | visible | Ciphertext size tracks plaintext size (`docs/research/key-wrapped-tokens.md:154`). |
| PageLink | `source_page_id`, `target_page_id` | plaintext | Rows exist for plain pages only (`app/models/page.rb:204-208`); rows made before a page was sealed are removed on its next save (same lines). Not checked against a database. |
| CalendarEvent | `title`, `location`, `meeting_url`, `description`, `record_refs` | sealed | `app/models/calendar_event.rb:8-10`. `record_refs` is sealed as a comma-joined string. |
| CalendarEvent | `starts_at`, `ends_at`, `all_day`, `recurrence`, `task_id`, `source`, `extension_id`, `record_id` | plaintext | `db/schema.rb:87-109`. |
| CalendarEvent | all fields when `source != "aquamarine"` | plaintext | Events from Google are never sealed (`app/models/calendar_event.rb:62-68`). |
| ExtensionRecord (encrypted collection) | whole record | sealed | `data` is nil, `ciphertext` holds the record (`app/models/extension_record.rb:1-8`, `:75-84`). |
| ExtensionRecord | `id`, `extension_id`, `collection`, `created_at`, `updated_at`, `key_version` | plaintext | `db/schema.rb:192-202`. |
| ExtensionRecord (any collection) | tags | plaintext | Workspace tags, as for pages: rows in `tags` and `taggings` with `taggable_type` `ExtensionRecord`, sent next to the ciphertext in sealed collections, so the server can count, rename and filter by them (`crates/aquamarine-server/src/routes/extension_records.rs`, `retag`). |
| ExtensionFile | `ciphertext` | sealed in transit | The device encrypts the file under a per-file key and stores that key inside the extension record. The file is as private as its record: unreadable to the server only when the record's collection is sealed (`app/models/extension_file.rb:1-5`, `:28-30`). |
| CollectionKey | `wrapped_key`, `ephemeral_public_key` | sealed to the holder | The server cannot open it (`app/models/collection_key.rb:1-6`). `extension_id`, `collection`, `key_version`, holder and signer ids are plaintext (`db/schema.rb:129-143`). |

### 1.2 Plaintext or server-keyed models

None of these are sealed. The server reads them.

| Model | Field | Server sees | Notes |
| --- | --- | --- | --- |
| Task | `title`, `notes`, `location`, `category`, `record_refs`, dates, status, priority | plaintext | `db/schema.rb:601-630`. Not a sealed model (`app/models/page.rb:5-7` and `app/models/calendar_event.rb:6-10` are the only `include Sealed`). |
| Project | `name`, `keyword`, `color` | plaintext | `db/schema.rb:385-397`. |
| Routine, RoutineStep | `name`, `icon`, `days`, times | plaintext | `db/schema.rb:506-536`. |
| RoutineRun, StepRun, FocusSession | times, outcomes | plaintext | `db/schema.rb:204-216`, `:476-503`. |
| Capture | `text` | plaintext | `db/schema.rb:111-118`. |
| Notification | `title`, `body`, `path` | plaintext | `db/schema.rb:312-322`. |
| Tag | `name` | plaintext | `db/schema.rb:592-599`. |
| ExtensionRecord (plain collection) | `data` | server-keyed | `encrypts :data` (`app/models/extension_record.rb:22`). The server decrypts on every read and filters in Ruby. |
| ExtensionInstall | `declaration`, `name`, `version` | plaintext | Manifest collections, schemas and tools (`db/schema.rb:179-190`). |
| Account | `name`, `preferences` (JSON, includes theme and custom CSS) | plaintext | `db/schema.rb:18-27`. |
| Account | `ai_api_key` | server-keyed | `app/models/account/preferences.rb:88`. |
| User | `name`, `timezone`, `ai_enabled` | plaintext | `db/schema.rb:632-640`. |
| User | `ai_instructions` | plaintext | Sent to the model provider with every AI request, with the first 2,000 characters of the note titled "memory" (`crates/aquamarine-server/src/routes/ai/agent.rs`). |
| Identity | `email_address`, `github_id`, `github_login` | plaintext | `db/schema.rb:218-226`. |
| Session | `token` | SHA-256 (hex) of the token | Device and browser bearer token. The server looks a session up by the digest of the presented token (`crates/aquamarine-server/src/auth.rs:575`, `:583`; `crates/aquamarine-server/migrations/20261117150000_digest_session_tokens.sql`). |
| Session | `user_agent`, `ip_address`, `last_used_ip`, `last_used_at` | plaintext | `app/models/session.rb:73-77`, `:155-158`. |
| Session (key token) | `secret_digest` | SHA-256 of the token secret | `app/models/session.rb:58`. |
| Session (key token) | `encrypted_private_key` | encrypted under a key from the token secret | `app/models/key_ring.rb:31-37`. |
| Passkey | `public_key`, `external_id`, `name` | plaintext | `db/schema.rb:361-371`. |
| Webhook | `url`, `events` | plaintext | `app/models/webhook.rb:8`, `db/schema.rb:652-662`. |
| Webhook | `secret` | server-keyed | Stored encrypted; the server decrypts it to sign each delivery. |
| Emailed sign-in code | the code | server-keyed | Stored encrypted until it is used or expires. |
| Connection (Google, Slack, Todoist) | `access_token`, `refresh_token`, `secondary_token` | server-keyed | `app/models/connection.rb:7`. |
| AiProvider, WebSearchProvider | `api_key` | server-keyed | `app/models/ai_provider.rb:11`, `app/models/web_search_provider.rb:24`. |
| User | `decision_api_key` | server-keyed | The user's decision model key (TypeSafe, a gateway or a Cloudflare API token). |
| User | `decision_format`, `decision_base_url`, `decision_model` | plaintext | Once a key or base URL is saved, note suggestions send paragraph text and candidate titles to whatever endpoint the user set, which may be any public https host. For a sealed workspace only paragraph text goes, and only after the "Check with AI" opt-in that names this host; the device asks again when a host is added (`crates/aquamarine-server/src/routes/ai/decision.rs`, `clients/app/src/suggest_setting.ts`). |
| RemoteMcpServer | `header_value`, OAuth client secret, client information, tokens, pending state | server-keyed | `app/models/remote_mcp_server.rb:14`. |
| AiRun | `prompt`, `context`, `transcript`, `reply` | plaintext | `db/schema.rb:67-81`. Cleared for tools of a collection when it first becomes sealed (`app/models/extension_install.rb:69-85`). |
| AiAction | `arguments`, `summary`, `result`, `undo` | plaintext | `db/schema.rb:29-47`. Same redaction on sealing. A calendar event the app seals on accept drops its text afterwards (`app/models/ai_action.rb:28-33`). |
| (none stored) | Personal daily update request | plaintext in transit | With daily updates on in the Personal extension, the desktop app sends up to 40 notes changed since the last run, decrypted on the device, plus an index of Personal's pages and relationships, the text of the up to 8 of each the model picks from it, the briefing and People names to `POST /ai/personal_summary`. The server passes them to the user's AI provider and writes no row, cache entry or log line with their text. The app seals the answer when the collection is encrypted (`crates/aquamarine-server/src/routes/ai/personal_summary.rs`, `clients/app/src/extensions/host.ts` `dailySummary`). |
| Change | `record_type`, `record_id`, `action`, time | plaintext | Change feed carries no record body (`app/models/change.rb:1-14`, `db/schema.rb:120-127`). |

### 1.3 Published

| Model | Field | Server sees | Notes |
| --- | --- | --- | --- |
| Publication | `title`, `body` | published, plaintext | Copied from the page with Obsidian and HTML comments removed (`app/models/publication.rb:262-270`). Not encrypted at rest (`db/schema.rb:399-426`). A sealed page publishes only with the title and body the device decrypted and sends (`app/controllers/api/v1/publications_controller.rb:43-57`, `app/models/publication.rb:114-119`). |
| Publication | `link_targets`, `linked_page_ids` | plaintext | Resolved on the device for sealed pages, by link text to page id (`app/controllers/api/v1/publications_controller.rb:43-60`). |
| Publication | `author_name`, `slug`, `display`, `look`, `expires_at`, `published_at`, `edited_at` | plaintext | `db/schema.rb:399-426`. |
| Publication | `password_digest` | bcrypt digest | `has_secure_password` (`app/models/publication.rb:68`). A password gates the page view only. The body stays plaintext in the row (see 5). |
| PublishedSlug, PublishingDomain | `slug`, `host` | plaintext | Slugs are held 30 days after takedown (`app/models/publication.rb:8`). |

A published page is public by design. Unpublishing removes the snapshot from
`publications`, and the daily clean-up removes it once the page expires.
Archiving the note keeps it, so restoring the note puts the page back. Copies
in backups and the write-ahead log are not covered
(see 5).

## 2. Keys

| Key | Generated | Stored | Who can unwrap or use it |
| --- | --- | --- | --- |
| Collection key | 32 random bytes on a device, one per account, extension, collection and key version (`clients/app/src-tauri/src/keys/crypto.rs:39-44`, `docs/research/key-wrapped-tokens.md:15`; that `crypto::random` is the call that makes collection keys was not traced) | Server: only wrapped copies in `collection_keys`, one per holder (`app/models/collection_key.rb:1-6`, `db/schema.rb:129-147`). Desktop: memory only, opened from grants on each load (`clients/app/src-tauri/src/keys/mod.rs:54`). Browser: in-memory map (`clients/app/src/account_keys.ts:211-216`). | Holders: a person's account key, or a key token. Wrapped with ECDH P-256, HKDF-SHA256, AES-256-GCM (`app/models/collection_crypto.rb:1-13`). A grant to an account key carries the granter's signature (`app/models/collection_key.rb:18`, `:39-41`). |
| Account key (the server calls it identity key) | On a desktop, three P-256 pairs: encryption, signing, recovery (`app/models/identity_key.rb:1-7`, `docs/research/account-keys.md:20-26`) | Server: public halves and signatures in `identity_keys` (`db/schema.rb:251-265`); private halves wrapped to each approved device and to the recovery key in `identity_key_grants` (`app/models/identity_key_grant.rb:1-5`). Device: opened in Rust and kept in memory, not stored locally (`docs/research/account-keys.md:72`). | An approved device with its device key. A desktop gets both halves; a browser gets only the decrypting half (`docs/research/account-keys.md:29`, `app/models/identity_key.rb:154-157`). Anyone holding the recovery code. |
| Device key | P-256 pair on the device (`clients/app/src-tauri/src/device_key.rs:57-69`) | Desktop: OS keychain under the app identifier `app.aquamarine.desktop`, entry name `collection_device_key`, with a `_dev` suffix in debug builds (`clients/app/src-tauri/src/keys/store.rs:56-59`, `:136-143`, `clients/app/src-tauri/src/device_key.rs:24`, `clients/app/src-tauri/tauri.conf.json:5`). A file only the user can read, only on a system with no keychain service, after a dialog (`clients/app/src-tauri/src/keys/store.rs:1-4`, `:61-69`). Browser: non-extractable CryptoKey in IndexedDB (`clients/app/src/device_key.ts:1-5`, `:75-80`). Public half in `sessions.public_key`, which cannot change once set (`app/models/session.rb:150-153`). | The device only. Code running as the same user can use it while it runs. |
| Account key pin | Set when the key is made, approved or recovered | Keychain entry `identity_pin_<identity id>` (`clients/app/src-tauri/src/keys/mod.rs:133-135`) | The device. Every later trust decision derives from it (`docs/research/account-keys.md:53`). |
| Recovery code | 160 bits, on the desktop that makes the first key (`docs/research/account-keys.md:28`) | Never stored. Shown once in a native dialog (`clients/app/src-tauri/src/keys/mod.rs:546`). Server holds `recovery_public_key`, a `recovery_check` and a wrapped recovery grant (`app/models/identity_key.rb:150-152`, `db/schema.rb:257-260`). | The person. Typed into a separate window and held zeroized in Rust (`clients/app/src-tauri/src/keys/mod.rs:73-115`). |
| Key token secret | 32 random bytes on a desktop at token creation (`app/models/collection_crypto.rb:21`) | Shown once as `aqm_<session id>.<secret>`. Server keeps only SHA-256 of the secret (`app/models/session.rb:4-6`, `:58`). | The client that holds the token, and the server on every request that uses it (see 3.2). |
| Key token private key | P-256 pair on the desktop at token creation | Server, encrypted under HKDF-SHA256 of the secret (`app/models/collection_crypto.rb:109-112`, `app/models/key_ring.rb:31-37`) | Whoever has the secret. Token lifetime is at most 365 days (`app/models/session.rb:7`, `:135-140`). |
| Key token certificate | Signed by the account key over `key-token|account|public key` | `sessions.token_certificate` (`app/models/session.rb:143-148`) | Lets devices skip tokens the server added (`docs/research/account-keys.md:36`). |
| Device or extension bearer token | Server | Server: SHA-256 (hex) in `sessions.token` (`crates/aquamarine-server/src/auth.rs:575`). Client: in the webview's `localStorage` under `token`, and `ext_token:<account>:<id>` for extensions (`clients/app/src/main.tsx:12`, `clients/app/src/store.ts:175-178`, `clients/app/src/extensions/host.ts:10`, `:364`). | Anyone with the string, within the token's scopes. |
| Browser session cookie | Server | Signed, httponly, lax cookie; session row expires after 30 days (`app/controllers/concerns/authentication.rb:163-171`, `app/models/session.rb:3`, `:69-71`). | The browser. Cookie sessions never carry a key ring (see 3). |
| Webhook secret | Server | Stored encrypted (server-keyed); HMAC-SHA256 signs each delivery (`app/models/webhook.rb:8`, `:19-21`) | The webhook owner and the server. |
| Rails encryption keys | Server | Not in the repo; where they come from is unverified | The server. Every server-keyed field in 1.2 depends on them. |

Operations on the keys happen only on a desktop with the whole account key:
making or rotating the account key, turning encryption on, re-keying, passing
keys on, and making a key token. The server refuses them from other sessions
(`app/controllers/api/v1/extension_encryptions_controller.rb:56-58`,
`app/controllers/api/v1/collection_keys_controller.rb:49-52`,
`app/controllers/api/v1/settings/devices_controller.rb:34-37`).

## 3. Who can make the server decrypt

### 3.1 The key ring rule

The server opens a sealed row only when `Current.key_ring` holds that
collection's key (`app/models/concerns/sealed.rb:76-78`, `:88-104`). The key
ring is set only on a request that authenticates with a key token
(`app/models/session.rb:52-61`, `app/controllers/concerns/authentication.rb:121`).
Every other request has no key ring:

| Request | Key ring | Reads sealed rows | Writes sealed fields |
| --- | --- | --- | --- |
| Browser cookie, device token, extension token, background job (webhooks, AI run, mail) | none | answers `ciphertext` and `key_version` with sealed fields null (`app/controllers/api/v1/serializer.rb:69-77`) | plain text is refused with `Locked` / 403 (`app/models/concerns/sealed.rb:106-112`); the device sends ciphertext (`app/controllers/api/v1/pages_controller.rb:78-83`) |
| Key token (`aqm_...`) on the REST API or `/mcp` | the collections the token holds | server decrypts in memory and answers plaintext | server encrypts on save (`app/models/concerns/sealed.rb:125-134`); the request body carries plaintext |

A sealed row whose key the token lacks stays locked and does not fail a list
(`app/models/concerns/sealed.rb:101-103`).

### 3.2 What the server learns from a key token request

| Item | Evidence |
| --- | --- |
| The token secret, on every request | `app/models/session.rb:52-61`; `docs/research/account-keys.md:16`, `:138` |
| Plaintext of every field the token's key opens, for the request | `app/models/concerns/sealed.rb:88-100` |
| Plaintext of any write made with the token | `app/models/concerns/sealed.rb:125-134` |

A modified server can log the secret and read everything the token was
granted. This is inherent to bearer tokens and is already recorded in
`docs/research/account-keys.md:138`.

### 3.3 Key token limits

| Limit | Evidence |
| --- | --- |
| Kind `device`, with a digest, public key and encrypted private key; expiry required, at most 365 days | `app/models/session.rb:127-141` |
| Scopes only from `read:extensions write:extensions read:notes write:notes read:calendar write:calendar`, with at least one `read:` | `app/models/session.rb:8`, `:129-131` |
| REST controllers only `extension_records`, `pages`, `calendar_events`; others answer 403. `/mcp` is also reachable | `app/models/session.rb:10`, `app/controllers/api/v1/base_controller.rb:50-53`, `config/routes.rb:17` |
| The token reaches only collections it holds a key for, plain ones included | `app/controllers/api/v1/extension_records_controller.rb:84-91`, `app/models/mcp_workspace.rb:298-304` |
| Cannot publish: `publish:notes` is not an allowed key token scope | `app/models/session.rb:8` |
| Only a desktop with the whole account key can make one, and it must carry a certificate | `app/controllers/api/v1/settings/devices_controller.rb:34-37`, `app/models/session.rb:143-148` |
| Query string containing `aqm_` is refused; failures are throttled per address | `app/controllers/concerns/authentication.rb:103-108`, `:125-138` |
| Bound to one workspace | `app/models/session.rb:14`, `:109-118` |

## 4. Tokens and scopes

### 4.1 Token kinds

| Kind | How made | Scopes | Carries keys | Evidence |
| --- | --- | --- | --- | --- |
| Browser session | Sign in (passkey, magic link, GitHub); cookie | none (full) | no | `app/models/session.rb:1-3`, `app/controllers/concerns/authentication.rb:163-171` |
| Device token | Sign-in flow, or `POST /settings/devices` | `scopes: nil` means full; a list means only those scopes | no | `app/models/session.rb:85-88`, `app/models/api_scope.rb:1-5` |
| Extension token | `POST /settings/devices` with `kind: extension`, minted by the app with the manifest's scopes | the manifest's scopes; reaches its own extension's records and files without a scope, and never another extension's | no | `app/controllers/api/v1/settings/devices_controller.rb:16-22`, `app/controllers/concerns/extension_data_access.rb:1-17`, `clients/app/src/extensions/host.ts:355-366` |
| Key token | Desktop only, see 3.3 | limited set | yes | `app/models/session.rb:4-10` |

A token made by a scoped token can only hold scopes the maker holds, and is
bound to the maker's workspace (`app/controllers/api/v1/settings/devices_controller.rb:12-15`,
`:23`). A full token can make any token, including a full one.

The extension host passes the app's sealing object to the extension's API
client, so an extension with notes or calendar scopes reads and writes those
rows decrypted by the app; the keys do not enter the sandbox
(`clients/app/src/extensions/host.ts:431-433`).

### 4.2 Scopes

Defined in `app/models/api_scope.rb:7-24`. Each family has `read:` and `write:`;
`publish:notes` is separate. A controller with no rule refuses every scoped
token (`app/models/api_scope.rb:36-41`, `:86-91`).

| Scope | Reaches | Plaintext the server holds for it |
| --- | --- | --- |
| `read:notes` | Pages (bodies only through the page endpoint, not the list), tags, links, publication state, search of notes; the Ask endpoint | Plain pages in full; sealed pages as ciphertext (key ring needed to open). `/asks` is gated by `read:notes` and sends page text to a language model (see 5) (`app/models/api_scope.rb:52-55`). |
| `write:notes` | Create and update pages, import a vault | Plaintext writes are refused on sealed pages without a key ring (`app/models/concerns/sealed.rb:106-112`). `settings/imports` needs it (`app/models/api_scope.rb:70`). |
| `publish:notes` | Publish and unpublish pages, custom domains | Publishing copies the title and body into `publications` as plaintext. `write:notes` alone cannot publish (`app/models/api_scope.rb:21-22`, `:53-54`). |
| `read:tasks`, `write:tasks` | Tasks, subtasks, captures, the capture parser | Plaintext (1.2). `parses` needs `read:tasks` even for POST (`app/models/api_scope.rb:48-50`). |
| `read:projects`, `write:projects` | Projects | Plaintext. |
| `read:routines`, `write:routines` | Routines, steps, runs | Plaintext. |
| `read:tags`, `write:tags` | Workspace tags | Plaintext. |
| `read:calendar`, `write:calendar` | Calendar events and the combined calendar | Sealed title, location, link; plaintext times (1.1). |
| `read:focus`, `write:focus` | Focus sessions | Plaintext. |
| `read:notifications`, `write:notifications` | Notifications | Plaintext. |
| `read:workspace` | Workspace name, member names, preferences, today, week report, change feed | Plaintext. Today, calendar and reports need several read scopes at once (`app/models/api_scope.rb:58-63`). |
| `write:workspace` | Update workspace | Plaintext. |
| `read:settings` | Preferences, devices (including each token's scopes, last IP and held key versions), passkeys, webhooks, members (including email addresses), connections, extensions list | Plaintext (`app/controllers/api/v1/serializer.rb:50-58`). |
| `write:settings` | Everything above, plus making and deleting tokens, inviting members, setting webhooks, connections, Ask key | A holder of `write:settings` can mint tokens within its own scopes (`app/controllers/api/v1/settings/devices_controller.rb:12-15`). |
| `read:extensions`, `write:extensions` | Every extension's records and files | Plain collections as plaintext; sealed ones as ciphertext, unless the request is a key token (`app/controllers/api/v1/extension_records_controller.rb`). |
| any `read:` scope | Search, change feed (trimmed to the token's families) | `app/models/api_scope.rb:34`, `:46-47`, `:27-32`. |
| all `read:` scopes | Workspace export | Export returns ciphertext for sealed rows it cannot open (`app/models/api_scope.rb:69`, `app/models/export.rb:26-29`). |

A full token (`scopes` nil) holds every scope above and every
`settings/*` action (`app/models/session.rb:85-88`, `:102-104`).

### 4.3 MCP

`/mcp` accepts bearer tokens only, never cookies, and checks scopes before the
message reaches the tool (`app/controllers/mcp_controller.rb:1-8`, `:21-30`,
`:56-59`). Tool scopes are listed in `app/models/mcp_workspace.rb:36-69`.
Extension tools use `read:extensions` or `write:extensions`
(`app/models/mcp_workspace.rb:98-102`).

An OAuth client can also sign in to `/mcp` without a token header
(`crates/aquamarine-server/src/routes/mcp_oauth.rs`). The person signs in
with the browser cookie and allows the client on a consent page. The client
then gets a plain device token bound to the chosen workspace, with the MCP
read and write scopes and `publish:notes` only when the person ticks it. The
token carries no collection keys.
`McpOauth` is the other direction: it signs a token that starts OAuth from
the app to one of the person's own remote MCP servers
(`app/models/mcp_oauth.rb:1-21`, `config/routes.rb:38-41`).

## 5. Paths where plaintext reaches the server or a third party

| Path | What leaves | Evidence |
| --- | --- | --- |
| Publishing | Title and body, as plaintext in `publications`; a sealed page's text comes from the device in the publish request | `app/models/publication.rb:262-270`, `app/controllers/api/v1/publications_controller.rb:43-57` |
| Key token or MCP client | Decrypted text to the MCP client and its model provider; the server holds it in memory for the request | `app/models/concerns/sealed.rb:88-100`, `docs/research/key-wrapped-tokens.md:149` |
| Ask (`NoteQuery`) | Up to 8 pages, 6000 characters each, to Anthropic with the workspace's own key. Sealed pages are blank because the request has no key ring and key tokens cannot reach `asks`; legacy plaintext titles still go | `app/models/note_query.rb:5-7`, `:43-52`, `app/models/session.rb:10`, `app/controllers/api/v1/serializer.rb:69-72` |
| In-app AI assistant | The prompt, the selected text and selected records go to the person's model provider, and are stored in `ai_runs`. The `selection` string comes from the device, and may be text decrypted there. Tools of sealed collections are removed from the toolbox for a request with no key ring, except an extension's create tools: the model can propose a new record, and the app seals it on accept. Until it is decided, that proposal's text sits in `ai_actions.arguments`; accepting or skipping it leaves only the record id and a generic summary there. The run's transcript keeps the text the model wrote, as it keeps the rest of the conversation | `app/models/ai/agent.rb:10`, `:27`, `:176-177`, `:186-194`, `app/models/ai/toolbox.rb:58-61`, `:106-110`, `db/schema.rb:67-81`, `crates/aquamarine-server/src/routes/ai/toolbox.rs` `offered`, `crates/aquamarine-server/src/routes/ai/executor.rs` `apply_workspace`, `clients/app/src/extensions/host.ts` `sealProposedRecord` |
| Capture chat and "Ask about this" in a workspace whose notes are sealed | The message, or the question and its quote, go to the model provider as an assistant run. Capture asks once per provider host first and keeps the message only in the daily note until then; "Ask about this" needs the "Check with AI" opt-in. When the run ends, its `prompt` and `context.selection` are cleared; the transcript and reply stay. Turning on encryption for pages clears `prompt` and `selection` on every finished run in the workspace. The event sheet does not send a sealed event's title to `/parse` | `clients/app/src/capture.ts` `mayRun`, `crates/aquamarine-server/src/routes/ai/agent.rs` `forget_sealed_text`, `crates/aquamarine-server/src/routes/extension_encryptions.rs` `redact_ai_history`, `clients/app/src/screens/calendar.tsx` `parseNow` |
| Tasks made from sealed note text | Note suggestions, the journal sweep and capture runs make tasks from sentences of a sealed note. Tasks are never sealed, so the title is stored in plain, often with no click when tasks are set to Auto | `clients/app/src/screens/note_suggestions.tsx`, `clients/app/src/sweep.ts`, `clients/app/src/capture.ts` |
| Remote MCP servers the assistant calls | Tool arguments go to a third-party server; arguments are stored in `ai_actions` | `app/models/ai/toolbox.rb:147`, `db/schema.rb:29-47` |
| Webhooks | The full serialized record for tasks, pages, routine runs and focus sessions, posted to the webhook URL, in a job with no key ring. A sealed page goes as ciphertext (or a legacy plaintext title); tasks always go as plaintext | `app/models/webhook.rb:6`, `app/models/webhook_dispatcher.rb:6-14`, `app/jobs/deliver_webhook_job.rb:5-12`, `app/controllers/api/v1/serializer.rb:73-77` |
| Server search | `ILIKE` and full-text over the plain `title` and `body` columns. Sealed pages are blank there and do not match. With a key token, `Page.matching` decrypts and searches in Ruby | `app/models/page.rb:49-62`, `:106-112`, `app/controllers/api/v1/searches_controller.rb:11` |
| Integrations | Task titles and notes to Google Calendar and Todoist, task titles to Slack, using stored tokens | `app/models/integrations/google_calendar/sync.rb:105-111`, `app/models/integrations/todoist/sync.rb:119`, `app/models/integrations/slack/sync.rb:26` |
| Email reports | Task titles and project names in daily and weekly mail | `app/views/report_mailer/daily.html.erb:6`, `:11`, `app/views/report_mailer/weekly.text.erb:5` |
| Request logs | Parameter filter hides `passw`, `email`, `secret`, `token`, `_key`, `crypt` (matches `ciphertext`), `salt`, `certificate`, `otp`, `ssn`, `cvv`, `cvc`, `authorization`, `data`, `arguments` and any value containing `aqm_`. `title`, `body`, `notes`, `name`, `prompt`, `question`, `selection` and `text` are not filtered, so Rails logs them at the default `info` level for plain requests, key token writes and publish requests | `config/initializers/filter_parameter_logging.rb:6-14`, `config/environments/production.rb:39`, `:43`. Output not checked. |
| Database copies | Dead tuples, write-ahead log and backups from before a collection was sealed still hold plaintext until vacuumed and rotated | `docs/research/key-wrapped-tokens.md:142` |
| Device copies | While pages or events are sealed and this device holds their key, the client snapshot in `localStorage` keeps their title, body and event text, and the same text in queued writes, sealed with that key. A collection that is not sealed, or one this device has no key for yet, is kept as the server sent it. The snapshot also holds ids, tags, dates and other unsealed fields. The bearer token is in `localStorage` in a browser and in the system keychain in the desktop app (a file in its data folder on a system without one, as for the device key); the link index in `localStorage` holds the refs and labels of encrypted events and extension records unsealed; the workspace folder holds decrypted Markdown | `clients/app/src/api.ts:115`, `clients/app/src/store.ts:1754-1850`, `clients/app/src/link_index.ts`, `clients/app/src-tauri/src/session_token.rs`, `clients/app/src/vault.ts:1-25` |
| Extension code | An extension with notes or calendar scopes reads decrypted text through the app; the sandbox never gets keys | `clients/app/src/extensions/host.ts:431-433` |
| Metadata | Ids, sizes, update times, which collections are sealed, which tokens hold which key versions, last-used IPs, and the change feed | `docs/research/key-wrapped-tokens.md:154` |

## 6. Open questions

| # | Question |
| --- | --- |
| 1 | `docs/research/key-wrapped-tokens.md:126` and `:163` say page titles stay plain and only the body is sealed. `app/models/page.rb:7` seals `title` too, and a migration queues a re-key for old plain titles. The code is taken as current here; the doc needs updating. |
| 2 | `docs/research/key-wrapped-tokens.md:60` and `:115` say a key token reaches only the extension records controller. `app/models/session.rb:10` also allows `pages` and `calendar_events`, plus `/mcp`. The code is taken as current. |
| 3 | `docs/research/key-wrapped-tokens.md:50` and `:159` say turning encryption on is refused in a workspace with more than one member. `app/controllers/api/v1/extension_encryptions_controller.rb:67-69` wraps the key for every member instead. Not confirmed by a test whether a refusal remains elsewhere. |
| 4 | Where do the Rails Active Record encryption keys come from in production? Nothing in `config/` sets them. The server can read all server-keyed fields either way. |
| 5 | Parameter filter does not cover `title`, `body`, `notes`, `prompt`, `selection` or `text`. Is that accepted for non-sealed fields, and should a sealed workspace's publish request be filtered? The Rust backend's logger needs a rule. |
| 6 | Tasks, projects, routines, captures, notifications and tags are never sealed, though pages, events and extension records are; a sealed record's tags are plaintext too. Intended, or planned? The plan's rule "no plaintext in logs" assumes this boundary. |
| 7 | `pages.record_refs` is cleared on sealing, but `tasks.record_refs` stays plaintext (`db/schema.rb:625`). Intended? |
| 8 | Webhooks send plaintext task data and the ciphertext of sealed pages. Should the webhook payload for a sealed page omit the ciphertext and legacy title? |
| 9 | `sessions.token` is stored as plaintext. The Rust backend can keep this or store digests; the sessions lookup would change. |
| 10 | Publication bodies are plaintext at rest and a password only gates the view. Is at-rest encryption of publications wanted? |
| 11 | The plan's Phase 5 line "Also port MCP OAuth (`mcp_oauth.rb`)" refers to outbound OAuth to remote MCP servers only. There is no inbound OAuth server. Confirm the plan means that. |
| 12 | Phase 4 imports the Tauri `localStorage` (extension tokens, installed extensions). The same storage holds the device bearer token and the snapshot (`clients/app/src/store.ts:1754-1850`). Whether the import should carry the bearer token or require sign-in again is undecided. |
| 13 | `PageLink` rows made before a page was sealed: the code removes them on the page's next save (`app/models/page.rb:204-208`), but a page sealed by a bulk re-key may keep them until then. Not checked against data. |
| 14 | Android storage of the device key is not in this repo yet. It needs a row in section 2 when built. |
| 15 | The API and the export handle an unreadable sealed row differently: `app/controllers/api/v1/serializer.rb:73-75` returns the sealed fields from their plain columns (null when blank) plus the ciphertext, and `app/models/export.rb:28` adds only the ciphertext to the row it already built. Check which plain columns each one writes for a page sealed after its title was set, and make the core crate's rule the same for both. |
| 16 | Search differs between REST and MCP: REST skips sealed pages, MCP decrypts them when the key ring holds the key (`app/models/mcp_workspace.rb:243-385`). Decide which one the contract suite asserts. |
