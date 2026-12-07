# Key-wrapped tokens and end-to-end encrypted collections

Branch `feat/key-wrapped-tokens`, commits `cd7534c` (server), `0997858` (app) `c94892b` (fixes from two review rounds), and later fix commits from a third full re-review (`140e576`, `a7316f6`) and for the medium review residuals.

## Summary

An extension collection (for example `recipes/recipes`) can be switched to end-to-end encryption in Settings > Extensions > "Extension data encryption" > "Encrypt end to end". After that, the server stores each record only as `ciphertext` and `key_version`; `data` is NULL. Collections that are not switched keep Rails Active Record encryption (`encrypts :data`) and behave as before.

MCP clients and API scripts read and write encrypted collections with a key token, `aqm_<session uuid>.<secret>`, created in Settings > Devices > "New MCP token with keys". The token carries keys for the chosen collections only.

Trust model: the server never stores a key it can use on its own, except a workflow key copy (`workflow_keys`, see `docs/privacy-model.md` section 2), and it does see a key token's secret on every request. While a workflow key copy exists, the server can open that collection on its own.

## Key hierarchy

```
collection key (32 random bytes, per workspace/extension/collection/key_version)
  |
  +-- wrapped (ECIES, P-256) to each holder's public key  -> table collection_keys
        |
        +-- app device: private key in the OS keychain (desktop) or IndexedDB (browser)
        |
        +-- key token: private key stored on the server,
                       encrypted under HKDF-SHA256(token secret)
                       token secret: known to the device once, then to the client holding the token
```

- Collection key: made on a device. Never stored in plain anywhere.
- Device holder: a P-256 key pair made on the device. The desktop app keeps the private key in the OS keychain (`src-tauri/src/device_key.rs`) and does ECDH in Rust, so the webview never holds it; a browser keeps it as a non-extractable CryptoKey in IndexedDB (`src/device_key.ts`). A key that earlier versions kept in `localStorage` as PKCS8 is moved on first load and then removed. The public key is registered once per session with `PUT /api/v1/collection_keys/device` and cannot change afterwards.
- Key token holder: a P-256 key pair made on the device at token creation. The private key is stored server-side, encrypted under a key derived from the secret.
- Grants: table `collection_keys` (`session_id` with FK on delete cascade, `account_id`, `extension_id`, `collection`, `key_version`, `ephemeral_public_key`, `wrapped_key`). Unique per session, account, extension, collection and version.
- `extension_installs.encrypted_collections` (jsonb) maps each collection to its current `key_version`.

## Token lifecycle

| Stage | What happens |
| --- | --- |
| Create | Only the app's full session can create a key token (Settings > Devices). The device makes the secret and the key pair, wraps the chosen collection keys to the token's public key, and POSTs `/settings/devices` with `key_token {secret_digest, public_key, encrypted_private_key, expires_at, grants}` and scopes (`read:extensions` required, `write:extensions` optional via "Can change records"). The server creates the session and the grants in one transaction and returns the session without a token. The device shows `aqm_<id>.<secret>` once. |
| Expiry | Required. The UI offers 7, 30, 90 or 365 days. The server requires `expires_at` and rejects more than 365 days, with one extra day allowed for the device's clock. |
| Use | `Authorization: Bearer aqm_...` only. Last-used time and IP are recorded (update throttled to 10 minutes unless the IP changes) and shown in Settings > Devices. |
| Sign out | Deletes the session. `dependent: :delete_all` and the FK cascade delete its wrapped keys. |
| Revoke and re-key | See below. |
| Send keys | A device that holds keys wraps them for another device of the same identity that has registered a public key (`POST /collection_keys`). |

Revoke and re-key, step by step:

1. The device reads all records and decrypts them with the current key.
2. It makes a new collection key and re-encrypts every record.
3. It wraps the new key for every remaining holder of the current key (other devices and other key tokens) using their public keys. No secrets are needed.
4. It sends `PUT /extensions/:id/encryption/:collection` with `key_version`, `records [{id, updated_at, ciphertext}]`, `grants` and `revoke_session_ids`.
5. The server refuses to turn encryption on in a workspace with more than one member (the check and `Account#add_member` both lock the account row), and refuses a re-key from a session that does not hold the current key. A re-key is allowed after another member joined, so a leaked key can still be rotated. In one transaction with row locks, it checks that the version is current + 1, that the set of record ids and every `updated_at` (to the millisecond) are unchanged (otherwise 409), and that grants exist for every remaining holder and for the calling device (otherwise 422). It then rewrites the records, deletes grants of older key versions and destroys the revoked sessions.

Enabling encryption uses the same endpoint with version 1. It also redacts earlier AI history for that collection's tools: `ai_actions.arguments` becomes `{id}`, `result` and `undo` become NULL, and the summary becomes a generic text. Every `ai_runs` row whose transcript names one of those tools loses its transcript and pending question, and its reply is replaced with a note.

Disabling an extension deletes its install row but keeps its records and wrapped keys. When the extension is enabled again, the new install takes each collection's key version from the highest version among its ciphertext records and its wrapped keys, so the collection stays encrypted.

## Request flow

Key token request:

1. `refuse_token_in_query` returns 400 if the query string contains `aqm_`. The Bearer token is parsed. Only `Api::V1::BaseController` and `McpController` accept an `aqm_` token (`key_tokens_allowed?`); web pages answer 401. Within the API, a key token reaches only `Session::KEY_TOKEN_CONTROLLERS` (the extension records controller); every other API controller, including `/changes`, answers 403. If the token matches `/\Aaqm_(uuid)\.([A-Za-z0-9_-]{43})\z/`, the failure throttle is checked first (20 failures per IP per 10 minutes, then 429).
2. `Session.resume_key_token` finds the session by id, checks `key_token?` and that it has not expired, and compares SHA-256(secret) with the stored digest using `ActiveSupport::SecurityUtils.secure_compare`. A key session never answers to its plain `token` column value.
3. `Current.key_ring` (KeyRing) holds the secret for this request only. `inspect` and `to_s` print only the session id. Keys are unwrapped lazily per extension, collection and version, and cached in the KeyRing for the request.
4. REST `/extensions/:id/records/:collection`: a key token reaches only collections it holds the current key for. Everything else, including plain collections, returns 403. List, search and filter run in Ruby after decryption. Schema validation runs on the decrypted payload. Writes are encrypted before save, with the ciphertext bound to the record id.
5. MCP `POST /mcp`: the same rule applies in `McpWorkspace#run_extension`. Writes to encrypted collections skip the plain undo log and record a redacted `ai_action` (tool name, record id, generic summary, no undo).

Clients without the key (app full sessions, extension tokens) receive ciphertext and `key_version`. They must send ciphertext with a client-chosen UUID id. Query or filter parameters on the server return 422. Plain `data` returns 403. The app's extension host decrypts, searches (a port of `ExtensionRecord.search` and `contains?`) and encrypts on the device.

## Crypto format

Implemented twice with identical output: `app/models/collection_crypto.rb` (Ruby OpenSSL) and `clients/app/src/collection_crypto.ts` (WebCrypto). No new gems or npm packages.

| Item | Format |
| --- | --- |
| Encoding | base64url without padding. Public keys are SPKI DER, encoded the same way. |
| Value | `v1.<iv>.<ciphertext+tag>`. AES-256-GCM, 12-byte random IV, 16-byte tag. |
| Record AAD | `record\|<account_id>\|<extension_id>\|<collection>\|<record_id>\|<key_version>` |
| Grant AAD | `grant\|<recipient public key b64>\|<extension_id>\|<collection>\|<key_version>` |
| Token AAD | `token\|<public key b64>` |
| Wrap (ECIES) | Make a one-time P-256 key pair. ECDH with the recipient public key. HKDF-SHA256 over the shared x-coordinate, salt = one-time public key SPKI DER bytes, info = `aquamarine collection key v1\|<recipient public key b64>`, 32-byte output. AES-256-GCM encrypt the 32-byte collection key with the grant AAD. |
| Token secret | 32 random bytes made on the device. The server stores only the SHA-256 hex digest. |
| Token private key | PKCS8 DER, encrypted with AES-256-GCM under HKDF-SHA256(secret, salt = public key b64 string, info = `aquamarine token private key v1`) and the token AAD. |

A ciphertext moved to another record, collection, workspace or key version fails to decrypt because the record AAD changes.

Interop is tested with vectors in `test/fixtures/files/collection_crypto_vectors.json`. Ruby decrypts the WebCrypto vector (`test/models/collection_crypto_test.rb`). Vitest decrypts the Ruby vector (`clients/app/test/collection_crypto.test.ts`). `clients/app/test/make_crypto_vector.ts` regenerates the JS vector.

### Deviation from the goal

The goal said to wrap collection keys with "HKDF-SHA256 from the secret, AES-GCM". The implementation wraps collection keys to the token's public key (the ECDH layer above). Only the token's private key is wrapped under HKDF(secret).

Reason: revoke and re-key must wrap the new collection key for the remaining tokens without knowing their secrets. The server never has the secrets, and the device saw each one only once. With a direct HKDF(secret) wrap that is impossible, and every remaining token would have to be re-issued.

The secret still protects everything. Without it the token's private key cannot be opened, so the wrapped collection keys cannot be opened.

## Protections mapped to threats

| Protection | Threat it addresses | Where (file) |
| --- | --- | --- |
| Ciphertext-only storage with AAD binding | Database dump or backup theft; server-side reads at rest; ciphertext swapped between records, collections, workspaces or key versions | `app/models/collection_crypto.rb`, `app/models/extension_record.rb` |
| Secret made on the device, only its SHA-256 digest stored | A database leak gives no usable token | `app/models/session.rb` |
| Constant-time digest comparison | Timing attack on the secret | `app/models/session.rb` |
| 128-bit random UUID id, 256-bit secret, throttle of 20 failed `aqm_` checks per IP per 10 minutes | Online guessing | `app/controllers/concerns/authentication.rb` |
| Header-only tokens; 400 when `aqm_` is in a query string | Leaks through URLs, proxy logs, browser history, Referer | `app/controllers/concerns/authentication.rb` |
| `filter_parameters` includes `:authorization` and a value filter for any string containing `aqm_` | Tokens in request logs (a test shows the log leaks without the filter) | `config/initializers/filter_parameter_logging.rb` |
| `filter_attributes` on Session and KeyRing (`token`, `secret_digest`, `encrypted_private_key`) and redacted `inspect` | Leaks through exceptions, console, error reports | `app/models/session.rb`, `app/models/key_ring.rb` |
| Required expiry, at most 365 days | Forgotten tokens that live forever | `app/models/session.rb` |
| Last-used time and IP per token | Spotting a stolen token | `app/models/session.rb`, Settings > Devices |
| Grants deleted by FK cascade on revoke | A revoked token revived from its stored grants | `collection_keys` migration, `app/models/session.rb` |
| Revoke and re-key | A copy of an old key cannot read records written after rotation | `app/controllers/api/v1/extension_encryptions_controller.rb`, `clients/app/src/collection_keys.ts` |
| Per-collection grants; 403 everywhere else, plain collections included | Least privilege for MCP clients | `app/models/mcp_workspace.rb` (`run_extension`), the extension records API controller |
| No `ApiScope` rule for `collection_keys` or `extension_encryptions`; only app full sessions create key tokens | A scoped token re-keying, granting keys or overwriting records with garbage ciphertext | `app/models/api_scope.rb` |
| AI history redaction on enable (`ai_actions` and the transcripts and replies of `ai_runs` that called the collection's tools); no plain undo log afterwards | Plaintext left in AI history | `app/controllers/api/v1/extension_encryptions_controller.rb`, `app/models/mcp_workspace.rb` |
| Optimistic concurrency (`updated_at` check) and row locks on re-key | Lost writes during re-encryption | `app/controllers/api/v1/extension_encryptions_controller.rb` |
| Every record save re-reads the collection's key version under `FOR SHARE` on the install row (`match_current_key`) | A write racing a re-key storing plain text, or ciphertext under a key that was just dropped | `app/models/extension_record.rb` |
| Key tokens only on the JSON API and `/mcp`, only the extension records controller, only `read:extensions` and `write:extensions` scopes | A key token reading other data through `/changes` or web pages, or minting other tokens through settings | `app/controllers/concerns/authentication.rb`, `app/controllers/api/v1/base_controller.rb`, `app/models/session.rb` |
| Re-key requires the current key and a one-member workspace; a session can send keys, or put them in a new token, only when it holds them | A session without the key, or another member, overwriting every record with garbage ciphertext (directly, or after granting itself a junk key) and choosing the new key; a session without the key making a token that the next re-key would wrap the new key for | `app/controllers/api/v1/extension_encryptions_controller.rb`, `app/models/collection_key_grants.rb` |
| Encrypted collections' tools hidden when the request has no key ring (the in-app assistant) | A proposed write storing record text in plain form in `ai_actions` | `app/models/ai/toolbox.rb` |
| `data` and `arguments` parameters filtered from logs | Record contents in the request log | `config/initializers/filter_parameter_logging.rb` |

## Notes and calendar events

Page bodies and calendar event text can be end-to-end encrypted with the same machinery. Code: `app/models/concerns/sealed.rb`, `app/controllers/api/v1/extension_encryptions_controller.rb`, `clients/app/src/sealing.ts`, `clients/app/src/markdown.ts` (`derivedFields`), `clients/app/src/store.ts`.

- A reserved core install with the extension id `aquamarine` (`Sealed::CORE`) holds the encryption state for two collections: `pages` (field `body`) and `calendar_events` (fields `title`, `location`, `meeting_url`, sealed together). Extensions cannot use the id `aquamarine`.
- Crypto is the same as for extension collections: one collection key per collection, AES-256-GCM `v1.` ciphertext, AAD `record|account|aquamarine|collection|id|version`. The id is in the AAD, so the device picks the UUID for new pages and events.
- A sealed row has blank plain columns. `ciphertext` and `key_version` hold the sealed fields as JSON. Page titles stay plain (see Not built). Events that come from Google Calendar stay plain.
- The device also sends links, tags, aliases, category and date parsed from the body (`derivedFields` mirrors `Page#apply_frontmatter`), so backlinks, tag filters and daily notes keep working on the server.
- A request whose token carries keys (a key token) opens rows in memory, for MCP and AI. Without the key, changing a sealed field returns 403 `{locked: true}`.
- The client retries a write once after reloading keys, for the case where another device turned encryption on. A write it cannot seal gets the same treatment, so the outbox moves on.
- Turn it on, or move to a new key, in Settings > Account key > "Notes and calendar". The desktop reads every row with `GET /extensions/aquamarine/encryption/:collection/records` (500 per page, plain `data` or ciphertext) and sends the sealed set with `PUT /extensions/aquamarine/encryption/:collection`.
- A device with no key shows the note as locked: a read-only notice, and only the title can be changed.

Work the device now does instead of the server:

| Feature | How it works now |
| --- | --- |
| Search | The server matches titles. The device matches decrypted bodies loaded after a refresh. |
| Publishing and the publish link check | The device sends the decrypted body. The check is a POST because the body is too long for a query string. |
| Duplicate | Done on the device. |
| Daily-note template fill | Done on the device. |

After turning it on, old plaintext can remain in dead Postgres tuples and in the WAL until they are vacuumed. Run `VACUUM FULL pages, calendar_events`. Backups taken before enabling still hold plaintext.

## Holes

| Hole | Severity | Why | Possible fix |
| --- | --- | --- | --- |
| A server that changes its own code to log secrets | High | A key token's secret reaches the server on every request. A modified server (malicious operator, compromised deploy, debugging patch) can log it and decrypt everything that token was granted. Inherent to this design. | Local MCP server or relay through a device; reproducible builds and published hashes; short expiry; narrow grants. |
| Data an LLM provider already received | High | Anything an MCP client read is in the provider's logs and possibly training data, under their policy. Rotation does not recall it. | Cannot be fixed technically. Narrow grants, read-only tokens, choice of provider. |
| Keys lost when every device and token is gone | High (availability) | No recovery key and no escrow. Records become unreadable for good. | Recovery key or passphrase-wrapped backup grant; export of the decrypted workspace folder. |
| A token leaked before rotation | High | The holder reads the granted collections until expiry or revocation and can keep the decrypted data. Revoke and re-key only protects future data. | Short expiry, read-only tokens, review of last-used IPs, alerts on new IPs (not built). |
| OAuth issuance step that sees the secret | High if built | Not built: no inbound OAuth consent page exists (`McpOauth` is for outbound servers). A server-rendered consent page would see the secret at issuance. | Run the crypto in the app and hand the token to the client over a channel the server does not log (PKCE with a device-made secret, or copy and paste). |
| Search and validation only work under a token | Medium | The server searches and validates only during a key token request. App devices search on the device by downloading the collection (up to 5000 records) per list call. Device writes skip server-side schema validation because the server cannot read them. | Validate against the manifest schema on the device; local index or cache. |
| Metadata visible to the server | Medium | Record counts, ids, sizes (ciphertext length is close to plaintext length), created and updated times, which collections exist, which tokens hold which grants, last-used IPs and change feed entries. | Pad to size buckets. Little else is possible without a different architecture. |
| Code running in the app can use the device key | Medium | The desktop app keeps the private key in the OS keychain and does ECDH in Rust; a browser keeps a non-extractable CryptoKey in IndexedDB. Neither hands out the key, but script running in the webview (an XSS) can still ask for ECDH results, and so unwrap this device's grants, while it runs. It can also replace the keychain key, which only cuts the device off. | Strict CSP; revoke and re-key after a suspected compromise. |
| Device key at rest in a browser | Low to medium | IndexedDB keeps the non-extractable key's bytes in the browser profile unencrypted. A disk or profile copy still exposes it. The desktop app falls back to IndexedDB only when the system has no keychain (no Secret Service on Linux), and says so in Settings; a locked keychain or a dismissed unlock prompt is an error instead. | Use the desktop app with a keychain; full-disk encryption. |
| The Rust side of the keychain has no automated test | Low | The keychain path's shared secret (`p256` `raw_secret_bytes`, the x-coordinate) matches WebCrypto's `deriveBits` by specification, but no test runs the Rust side against the shared vectors, and the mapping of keyring errors to "unavailable" and "locked" is checked only by reading. The webview's handling of each error kind is tested with a faked keychain. | A Rust unit test over `collection_crypto_vectors.json`. |
| Old `localStorage` key bytes on disk | Low | The migration removes the `localStorage` entry, but the browser engine may keep the deleted bytes in its storage files until it compacts them. | Rotate the device key: sign the session out and back in. |
| Shared workspaces | Medium (feature gap) | Grants go only to the current identity's sessions, so turning encryption on is refused in a workspace with more than one member. A member invited after encryption gets ciphertext only; the identity that holds the key can still re-key. | Member-to-member grants. |
| Reverse proxies or load balancers that log Authorization headers | Medium | They would capture tokens. Outside the app's control. | Configure proxies not to log the header; document it. |
| Old database backups | Low to medium | An old backup holds old-version ciphertext. Someone with an old key, such as a revoked token's secret plus a backup that still holds its encrypted private key and grants, can read records as they were then. | Backup retention limits; rotate after a leak. |
| In-app AI on encrypted collections | Low | The assistant does not see encrypted collections' tools. Runs that called them are redacted on enable, but a prompt the user typed is kept, and a run still in progress at that moment can save its transcript after the redaction. | Redact again when such a run finishes. |
| Page titles, tags, links and aliases readable by the server | Medium | Only the body is sealed. Titles stay plain, and the device sends tags, links, aliases, category and date so the server can build backlinks and filters. | Scope B: encrypted titles (see Not built). |
| Published pages are plaintext on the server | Low (by design) | Publishing a page copies its decrypted body to the server so others can read it. | Warn on publish; unpublish removes the copy. |
| Extensions with notes or calendar scopes see decrypted text | Medium | An extension granted those scopes reads the text through the app, which decrypts on the device. | Grant those scopes sparingly; review installed extensions. |
| Unknown session id vs wrong secret timing | Low | A database lookup versus a digest compare reveals whether an id exists. Ids are random UUIDs and throttling limits attempts. | Do a dummy digest compare on a miss. |
| Throttle store | Low | The limit uses `Rails.cache`, which is solid_cache (shared across processes) in production. A deploy without a shared cache would count per process. | Keep a shared cache store in production. |
| Last-used IP behind a misconfigured proxy | Low | `request.remote_ip` is the proxy's IP. | Configure trusted proxies. |

## Not built

- Inbound MCP OAuth consent page. Tokens come from Settings > Devices.
- Workspace folder (local Markdown mirror) support for encrypted collections. Extension records are not mirrored to the workspace folder yet.
- Turning encryption off for a collection.
- Grants for other members of a shared workspace.
- Device recovery key or key escrow.
- Client-side schema validation for device writes.
- Alerts when a token is used from a new IP.
- Scope B for notes: encrypted page titles, with wikilink resolution, daily notes, import and the publish check moved onto the device.

## Verification

| Check | Result |
| --- | --- |
| `bin/rails test`, one worker | 279 runs, 0 failures (includes `test/models/collection_crypto_test.rb`) |
| `test/integration/end_to_end_collections_test.rb` (13 tests) | Pass; each assertion added for a review fix fails without that fix |
| `clients/app`: `npm run check` | Clean |
| `clients/app`: `npm test` | 29 files, 266 tests pass, including the interop vector and host tests |
| Desktop: `npm run build` (vite) | Compiles |

What the integration tests cover:

- The database holds no plaintext (raw SQL over `extension_records`, `ai_actions` including `result` and `undo`, and `ai_runs` transcripts and replies); a run that never called the collection's tools is kept.
- Disabling and enabling an extension keeps its collections encrypted.
- A token cannot reach collections it has no key for, over REST, MCP, or on a plain collection.
- Expired tokens, revoked tokens, and use of the plain token value fail.
- Revoke and re-key: the old key cannot read new records, and a remaining token still works.
- Stale records return 409.
- A token in a query string returns 400 and never appears in the log or response (the test fails without the new log filter).
- The throttle returns 429 while non-`aqm_` tokens are unaffected.
- A key token gets 403 on `/changes`, 401 on web pages, and cannot be made with settings scopes.
- A session without the current key cannot grant itself one, make a token holding one, or re-key. In a two-member workspace the key holder can still re-key, but no one can turn encryption on.
- One device holds keys for the same collection in two workspaces.
- An MCP write to an encrypted collection still leaves an `ai_actions` row, without its contents.
- A write validated before a collection moved to a new key is refused at save.

The device tests check that records leave the device only as ciphertext and that a device without the key cannot read them.

Not run: the Rust shell was not rebuilt and the desktop app was not launched.

## Review residuals

Two adversarial review rounds ran. Round 1 found three high issues: a key token reading other data through `/changes`, a keyless session re-keying and wiping a collection, and writes racing a re-key. Round 2 found one more high issue: a keyless session granting itself a junk key, then re-keying. A third full re-review of the diff found one more high issue of the same kind: a session without the key could make a key token holding a junk grant, and the owner's next re-key would wrap the new key for it. It also found that the `collection_keys` unique index left out `account_id`, so a device could not hold keys for the same collection in two workspaces, and that the 365-day expiry left no slack for the device's clock. All of these are fixed, each with a test that fails without its fix.

The three medium residuals were fixed afterwards, each with a test that fails without its fix: turning an extension off and on dropped the opt-in (a re-enabled install now restores it from ciphertext records and wrapped keys); a member added after encryption blocked every re-key (re-keys are now allowed, and the member check for turning encryption on runs under the account lock that `add_member` also takes); and `ai_runs` transcripts kept record text (they are now redacted on enable). The findings below are low and were not fixed.

| Finding | Severity | Detail | Possible fix |
| --- | --- | --- | --- |
| The device trusts the server's holder list | Low (under this threat model) | During a re-key `moveToNewKey` wraps the new key for every holder the server lists. A modified server could add its own public key and receive the new key. This is the same trust as the "server that changes its own code" hole. | Show holders for confirmation; pin known device keys on each device. |
| Grants of another identity make a re-key impossible | Low | `previous_holders` counts sessions of any identity, but grants can only go to the caller's identity. Leftover rows from a former member would make the "must be wrapped for X" check fail every time. | Delete a member's grants when they leave; skip holders the caller cannot grant to. |
| Rare deadlock on first encryption | Low | Enabling locks the install and then updates `ai_actions`. `Ai::Executor` may lock an action and then take the install `FOR SHARE`. Postgres aborts one of the two transactions (40P01); nothing hangs. | Redact AI history after the commit, or lock in the same order. |
| `updated_at` compared to the millisecond | Low | The database stores microseconds. Two writes within one millisecond could pass the stale check. | Send and compare the full precision. |
| `aqm_` query check is broad and bypassable | Low | Any query string containing `aqm_` gets 400, including searches. `aqm%5F` slips past, but no code reads tokens from the query anyway. | Match the token pattern after decoding. |
| Clients with a cached old key version | Low | After a re-key, a client that has not reloaded gets 422 on writes until it reloads its keys. | Reload keys and retry once on that 422. |
| Clients with a cached plain state | Low | The app loads which collections are encrypted once per workspace. If another device encrypts a collection meanwhile, this device's extensions get rows with ciphertext and no data, and plain writes are refused with 403, until it reloads. Nothing leaks. | Reload keys when a row arrives with `ciphertext`, then decrypt. |
| Revoke and re-key across several collections is not atomic | Low | The app re-keys one collection at a time. The first call signs the session out; if a later collection fails (for example 409), that collection stays on its old key until it is retried. | Retry the remaining collections; or one endpoint for several collections. |
| Wide log filter | Low | `/\Adata\z/` also feeds Active Record `filter_attributes`, so every model's `data` column shows `[FILTERED]` in `inspect`. | Filter `data` only for the extension records and MCP controllers. |
