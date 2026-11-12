# Test purge (Phase 0)

This is the ledger for the Phase 0 test purge in [the rewrite plan](../rust-slint-rewrite.md). Every test in the Rails suite (`test/`) and the client suite (`clients/app/test/`) has a verdict. The owner approved the list with one change: the 3 `preference_fields_test.rb` tests stay until the Tauri client is removed. The cuts and the merge have been applied. The keep (fix) items, the seams and the client suite's unhandled errors are follow-ups that have not been done yet.

Verdicts:

- **keep**: protects a behaviour or contract that no other test owns.
- **keep until Tauri removal**: guards the current JS clients; delete it together with `clients/app`.
- **keep (fix)**: keep the test, but fix a weak assertion or one coupled to internals. Each fix is listed under [Assertion fixes](#assertion-fixes).
- **cut**: delete the test. It is outdated, a duplicate, coupled to internals, has no impact, or relies on a test-only seam.
- **merge**: fold the test into the named test, then delete it.

Method:

- Each test was checked against the `test-audit` checklist: junk patterns, the retention bar, and "missing evidence means keep".
- Manual mutations were run against the production code that the suspicious tests cover. `mutant` and Stryker are not installed in this repo, so each mutation was done by hand:
  1. Make one textual edit to the production code.
  2. Run the named test files under the shared lock with one worker.
  3. Restore the file with `git checkout`.
- Mutation IDs are prefixed with the suite: `R` for Rails, `C` for the client.

## Summary

| Suite | Tests before | Keep | Keep until Tauri removal | Keep (fix) | Cut | Merged away | Tests after |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rails `test/` (36 files) | 294 | 279 | 3 | 6 | 5 | 1 | 288 |
| Client `clients/app/test/` (30 test files) | 263 declarations (300 cases) | 261 | 0 | 0 (see markup notes) | 2 | 0 | 261 declarations (298 cases) |
| Total | 557 | 540 | 3 | 6 | 7 | 1 | 549 |

The client folder holds 34 files. Four of them are support files rather than tests:

- `fake_server.js`
- `setup.ts`
- `account_key_fixture.ts`
- `make_crypto_vector.ts`, a generator that writes the vectors for `collection_crypto_test.rb`.

Cuts (7):

- Rails (5):
  - extension_docs "every MCP tool names a scope…" (duplicate);
  - webhook "only known events are accepted" (duplicate);
  - auth_models "sending a magic link enqueues the email" (duplicate);
  - auth_models "passkeys register and authenticate…" (duplicate, and its name promises an assertion it never makes);
  - note_query "does nothing without a key" (no impact: the guard it covers is unreachable).
- Client (2):
  - responsive "has no pane-size breakpoints of its own" (greps the CSS source);
  - task_views "tints tag chips the workspace gave a colour" (asserts exact class names).

Merge (1): note_query "only the account's own pages are considered" went into note_query "sends the matching pages to the model and returns its answer". That test now creates another workspace's matching page and checks that it is neither sent to the model nor returned. `NoteQuery#pick` is private now, since the merged test was its only outside caller.

Kept until Tauri removal (3): the `preference_fields_test.rb` tests. They compare the JS clients' preference fields with the model by reading source files, so they go when `clients/app` and `clients/extension` are removed.

Production change that came with the cuts: the unreachable `ai_ready?` guard in `NoteQuery#ask` was removed, and the class comment now says that callers check `ai_ready?`.

## Baseline runs

Each suite was run once before any mutation, under the shared lock with one worker.

| Suite | Command | Result |
| --- | --- | --- |
| Rails | `PARALLEL_WORKERS=1 flock … nice -n 19 bin/rails test -v` | 294 runs, 2978 assertions, 0 failures, 0 errors, 0 skips (33.8 s) |
| Client | `flock … nice -n 19 vitest run --maxWorkers=1 --no-file-parallelism` | 30/30 files, 300/300 cases pass; the process exits 1 on 3 unhandled errors |

The client's 3 unhandled errors are gaps in the test environment, not failing tests:

1. app "opens in the current tab on a click…": jsdom has no `ResizeObserver`.
2. palette "lists page actions only on a page…": `fake_server.js` has no route for `GET /publishing_domains`.
3. The same palette test: `fake_server.js` has no route for `GET /pages/p1/publication/check`.

jsdom also logs "Not implemented: window.scrollTo / window.open". This is noise.

Running the client suite in a worktree needs a workaround. The worktree reaches `node_modules` through a symlink to the main checkout. `vite.config.ts` sets `server.fs.allow` to the worktree root, which excludes the symlink target, so every file fails to load `jest-dom`. The run used a throwaway config that adds the main checkout's `node_modules` to `server.fs.allow`. That config was deleted afterwards.

After the purge was applied, both suites were run again the same way:

| Suite | Result |
| --- | --- |
| Rails | 288 runs, 2945 assertions, 0 failures, 0 errors, 0 skips |
| Client | 30/30 files, 298/298 cases pass; still exits 1 on the same 3 unhandled errors (follow-up) |

R4 was rerun against the merged test and is still killed: "sends the matching pages to the model and returns its answer" fails once `pick` drops the account scope. R3 no longer applies, because the guard it mutated has been removed.

## Mutation results

Rails (6 mutants, 10 runs):

| ID | Change | Tests run | Result |
| --- | --- | --- | --- |
| R1 | `Webhook#signature_for`: `SHA256` → `SHA1` | `webhook_test.rb` | **survived**. The expected value comes from `signature_for` itself. |
| R2 | `Webhook#events_are_known` adds no error | `webhook_test.rb` | killed by "only known events are accepted" |
| R2 | same | `api_settings_test.rb` | killed by "webhooks show the secret on create only, toggle and delete", so the model test is a duplicate |
| R3 | `NoteQuery#ask`: remove the `ai_ready?` guard | `note_query_test.rb` | killed by "does nothing without a key" |
| R3 | same | `api_test.rb -n /ask/` | **survived**. `AsksController` refuses before `NoteQuery` runs, so the guard is unreachable. |
| R4 | `NoteQuery#pick`: `@account.pages` → `Page.unscoped` | `note_query_test.rb` | killed only by "only the account's own pages are considered". "sends the matching pages…" survives, which supports the merge. |
| R5 | `GET /today` returns `scheduled: []` | `api_test.rb -n /today/` | **survived**. The test only checks that the body contains "Now". |
| R6 | `Identity#send_magic_link` stops enqueueing the mail | `auth_models_test.rb` | killed by "sending a magic link enqueues the email" |
| R6 | same | `sign_in_flow_test.rb` | killed by "a new address gets a magic link…" |
| R6 | same | `api_test.rb -n /emailed code/` | killed by "native clients sign in with an emailed code…", so the model test is a duplicate |

Client (12 mutants: 9 killed, 3 survived):

| ID | Location | Change | Tests run | Result |
| --- | --- | --- | --- | --- |
| C1 | `src/format.ts:14` | `minutes < 60` → `<= 60` | format | **survived**: no 60-minute case |
| C2 | `src/views/task_filters.tsx:29` | drop the fallback from an unknown status to "open" | task_filters | killed |
| C3 | `src/calendar.ts:137` | Monday shift `(getDay()+6)%7` → `getDay()` | calendar | killed |
| C4 | `src/theme.ts:211` | system theme always "light" | theme | killed |
| C5 | `src/layout.ts:235` | resize lower bound `MIN_SHARE` → 0 | layout | **survived**: only the upper bound is asserted |
| C6 | `src/layout.ts:246` | `moveTab` index `to > from ? to-1 : to` → `to` | layout | **survived**: the only input, `moveTab(0,3)`, is clamped |
| C7 | `src/views/task_views.tsx:380` | urgent `<=` → `<` | task_views | killed (2 tests) |
| C8 | `src/today_dashboard.ts:53` | drop the `EXCLUDED_WIDGETS` filter | today | killed |
| C9 | `src/store.ts:852` | conflict copy without the `updated_at !== base` check | store | killed |
| C10 | `src/markdown.ts:126` | remove DOMPurify | markdown | killed (2 tests) |
| C11 | `src/ui/responsive.ts:19` | compact `<` → `<=` | responsive | killed |
| C12 | `src/extensions/host.ts:123` | remove the record-id UUID check | extensions `-t "record ids"` | killed |

The three client survivors are coverage gaps, not reasons to cut. When these tests are ported, add three boundary cases:

- `fmtMinutes(60)`;
- the resize lower bound;
- a tab move within the middle of a row.

After every run, `git status --short` showed no modified tracked files.

## Test-only seams to remove

These seams exist in production code only so that tests can reach inside. Remove them in the current code if it lives long enough. Otherwise, do not recreate them in the Rust backend or the Slint client.

Rails:

1. **`TokenThrottle.store` and `TokenThrottle.reset!`** in `app/models/token_throttle.rb:22-29`.
   - `store` checks for `ActiveSupport::Cache::NullStore`, which is the test environment's cache (`config/environments/test.rb:23`), and falls back to a private `MemoryStore` there.
   - `reset!` has no production caller. Its only caller is `end_to_end_collections_test.rb:92`.
   - Fix: give the test environment `config.cache_store = :memory_store`, clear `Rails.cache` in the throttle test's setup, and delete both methods' test branches.
   - Check first that no other test depends on the cache storing nothing.

Client:

2. **The `Store` constructor's `fetch` option** in `src/store.ts:170`.
   - The only production construction is in `main.tsx:12`, which passes no options.
   - The option is threaded into `Api` (`store.ts:215`, `:241`) and into `host.ts:413` and `:430` through `store.fetchFn`.
   - Nearly every client test uses it through `fake_server.js`.
   - Fix: replace it with `vi.stubGlobal("fetch", server.fetch)` in the tests and remove the option. The tests stay.
3. **The `ExtensionHost` `fetch`, `sandbox` and `frame` options** in `src/extensions/host.ts:157`.
   - Production (`main.tsx:22`) passes only `fs`.
   - The tests also reassign `host.fetchFn` and `host.makeFrame` directly (`extensions.test.tsx:65`, `:903`).
4. **`inlineSandbox`** in `src/extensions/sandbox.ts:99`. It is commented "Only for tests" and has no caller in `src/`.
5. **`inlineFrame`** in `src/extensions/frame_host.ts:162`. It is commented "Only for tests" and has no caller in `src/`.

Dead code found along the way:

- Done: the `ai_ready?` guard in `NoteQuery#ask` was unreachable from its only caller, `Api::V1::AsksController`, and has been removed with its stale class comment.
- Follow-up: the `Store` `deviceName` option (`src/store.ts:170`) is passed by neither production code nor the tests.

## Assertion fixes

These apply to tests marked **keep (fix)**, and to client tests that were kept but are coupled to markup. Make the fix when the test is ported, or now if the current code lives long enough.

Rails:

1. webhook "deliveries are signed with the webhook secret": compute the expected `sha256=` HMAC in the test from the secret and the sent body, instead of calling `signature_for` (R1).
2. api_test "today returns the plan for the day": assert the response structure (`scheduled`, `due`, `overdue`, `events`, `routines`, `inbox_count`, `next_task`) and that the task appears under `scheduled` (R5).
3. sign_in_flow "a new address gets a magic link, names itself and lands in the web app": drop the `select[data-timezone]` and `script[src*=public]` selectors. Keep the redirects, the session and the created workspace.
4. site_test "the home page offers sign-in…": drop the header and footer CSS selectors. Keep the status codes and link targets.
5. site_test "the docs pages render for visitors": drop the `.endpoint-head` and `.docs-table` selectors. Keep the status codes and key content.
6. todoist "new tasks and projects are pushed with temp ids…": the test creates the project's sync link by hand ("link it by hand as the provider would"). Instead, stub the `project_add` reply with a `temp_id_mapping` keyed by the real temp id, and assert that the code wrote the link.

Client (kept; drop the exact strings when porting):

- calendar "sizes a block from its time…": pixel values;
- theme "writes one block per scheme…": exact CSS strings;
- markdown "renders wikilinks…" and "renders callouts…": exact HTML. It is acceptable as a render contract, but assert structure in Slint.
- workspace "lays leaves out as nested splits…": grid-template strings;
- notifications "lists unread first…": the `.unread` class;
- fuzz "keeps the drawn tree consistent…": class selectors;
- palette "reloads the app": only checks that the mocked `reloadApp` ran once. It was kept under the "missing evidence means keep" rule.

## Rails suite (`test/`)

| Test | Verdict | Reason | Merge target |
| --- | --- | --- | --- |
| `clients/preference_fields_test.rb` the extension carries the same preference fields as the shared module | keep until Tauri removal | source comparison of two JS files the rewrite replaces; guards them until then |  |
| `clients/preference_fields_test.rb` every preference has a field in the clients | keep until Tauri removal | source grep of the Tauri client's JS; guards it until then |  |
| `clients/preference_fields_test.rb` the field options match the model's lists | keep until Tauri removal | copied inventory of JS option lists; guards them until then |  |
| `controllers/app_controller_test.rb` serves the client build signed in with a device token for the workspace | keep | web app shell contract: device token hand-off |  |
| `controllers/app_controller_test.rb` sends a content security policy that allows only its own scripts and the extension frame | keep | CSP security contract; hashes `relay.js` independently |  |
| `controllers/app_controller_test.rb` reuses the browser's device token | keep | web app shell contract: device token reuse |  |
| `controllers/app_controller_test.rb` another person's workspace redirects to the workspace list | keep | workspace access guard |  |
| `controllers/app_controller_test.rb` says when the client is not built | keep | web app shell contract: missing build message |  |
| `integration/ai_providers_test.rb` the key is stored encrypted and only its last four characters ever reach the client | keep | AI provider API contract: secrets stay server-side |  |
| `integration/ai_providers_test.rb` a web search key never reaches the client and is dropped when the search kind changes | keep | AI provider API contract: secrets stay server-side |  |
| `integration/ai_providers_test.rb` a base URL pasted with the API's request path is saved as the base URL the client appends to | keep | AI provider API contract: base URL normalising |  |
| `integration/ai_providers_test.rb` another member of the same workspace cannot see or change a user's providers | keep | AI provider API contract: per-user isolation |  |
| `integration/ai_providers_test.rb` selecting a provider deselects the others, and deleting the selected one selects another | keep | AI provider API contract: selection rules |  |
| `integration/ai_providers_test.rb` testing a provider makes no request until AI is on, then reports the provider's answer | keep | AI provider API contract: AI opt-in gate |  |
| `integration/ai_providers_test.rb` an Anthropic provider is called through the Messages API with its own key and base URL | keep | AI provider protocol contract |  |
| `integration/ai_providers_test.rb` a base URL on a private address is refused when the deployment does not allow private hosts | keep | SSRF guard |  |
| `integration/ai_providers_test.rb` a host that resolves to a private address after it was checked is never connected to | keep | SSRF guard (DNS rebinding) |  |
| `integration/ai_providers_test.rb` the AI setting is the user's own, not the workspace's | keep | AI provider API contract: per-user setting |  |
| `integration/ai_runs_test.rb` reads run at once, writes wait for the user, and an accepted change can be undone | keep | AI run API contract: approval and undo |  |
| `integration/ai_runs_test.rb` a user's web search API is offered as a tool that runs without asking | keep | AI run API contract: web search tool |  |
| `integration/ai_runs_test.rb` an Anthropic run sends the selection, keeps assistant turns unchanged, and proposes the rewrite | keep | AI run protocol contract |  |
| `integration/ai_runs_test.rb` on an extension's screen the model asks with options, the answer continues the conversation, and its extension write is proposed | keep | AI run API contract: questions and extension writes |  |
| `integration/ai_runs_test.rb` another member of the workspace cannot see, accept or undo a user's AI changes | keep | AI run API contract: per-user isolation |  |
| `integration/ai_runs_test.rb` a user who has not turned AI on cannot start a run, and no request leaves the server | keep | AI opt-in gate |  |
| `integration/ai_runs_test.rb` an endpoint that answers something other than a chat completion fails the run instead of leaving it running | keep | AI run failure handling |  |
| `integration/ai_runs_test.rb` a reply whose transcript cannot be saved still fails the run | keep | AI run failure handling |  |
| `integration/ai_runs_test.rb` an Anthropic endpoint that redirects is not followed | keep | SSRF guard (redirects) |  |
| `integration/ai_runs_test.rb` a run whose job never finished is failed once it is stale | keep | AI run failure handling |  |
| `integration/ai_servers_test.rb` a header server's secret stays on the server, its tools are listed, and only a tool the user allowed runs without asking | keep | remote MCP server API contract: secrets and tool consent |  |
| `integration/ai_servers_test.rb` another member of the workspace cannot see or use a user's servers | keep | remote MCP server API contract: per-user isolation |  |
| `integration/ai_servers_test.rb` OAuth sign-in registers, keeps the tokens encrypted, and only finishes in the browser that started it | keep | remote MCP server OAuth contract |  |
| `integration/ai_servers_test.rb` a user who has not turned AI on cannot reach their servers | keep | AI opt-in gate |  |
| `integration/api_extension_records_test.rb` a declaration cannot reach outside its own schema or take another tool's name | keep | extension records API contract: declaration checks |  |
| `integration/api_extension_records_test.rb` an extension's token reaches its own records and no other extension's | keep | extension token isolation |  |
| `integration/api_extension_records_test.rb` an extension's files are ciphertext its own token reaches and no other extension's does | keep | extension file isolation and encryption |  |
| `integration/api_extension_records_test.rb` other scoped tokens need the extensions scopes, and cannot mint an extension token to skip them | keep | token scope security contract |  |
| `integration/api_extension_records_test.rb` records are checked against the declared schema and encrypted at rest | keep | extension records API contract: schema and encryption at rest |  |
| `integration/api_extension_records_test.rb` listing pages through matches with limit and offset | keep | extension records API contract: paging |  |
| `integration/api_extension_records_test.rb` listing filters by contained values and searches text | keep | extension records API contract: filters and search |  |
| `integration/api_extension_records_test.rb` another workspace's records and registrations stay out of reach | keep | tenant isolation |  |
| `integration/api_onboarding_test.rb` onboarding walks through workday, look and first projects | keep | onboarding API contract |  |
| `integration/api_onboarding_test.rb` the step reached is kept so another device resumes there | keep | onboarding API contract: cross-device resume |  |
| `integration/api_onboarding_test.rb` skipping onboarding marks the workspace onboarded with nothing added | keep | onboarding API contract: skip |  |
| `integration/api_onboarding_test.rb` a native client signs in with GitHub in the browser and polls for the device token | keep | native GitHub sign-in contract |  |
| `integration/api_onboarding_test.rb` a failed browser sign-in reaches the polling client as an error | keep | native GitHub sign-in contract: errors |  |
| `integration/api_onboarding_test.rb` an unknown or expired code cannot start a browser sign-in | keep | native GitHub sign-in contract: code checks |  |
| `integration/api_scopes_test.rb` a token without scopes is refused on every API route | keep | token scope security contract across every route |  |
| `integration/api_scopes_test.rb` a token with every scope is refused on the AI and collection key routes | keep | token scope security contract |  |
| `integration/api_scopes_test.rb` a token with every scope is refused on no API route | keep | token scope security contract |  |
| `integration/api_scopes_test.rb` a read scope opens its family's reads and nothing else | keep | token scope security contract |  |
| `integration/api_scopes_test.rb` a scoped token cannot hand out a scope it lacks | keep | token scope security contract: no escalation |  |
| `integration/api_scopes_test.rb` a scoped token works only in the workspace it was made in | keep | token scope security contract: workspace binding |  |
| `integration/api_scopes_test.rb` a full token hands out full tokens, scoped ones and extension tokens | keep | token issuing contract |  |
| `integration/api_scopes_test.rb` search and the change feed answer only the families the token reads | keep | token scope security contract: search and feed |  |
| `integration/api_scopes_test.rb` me lists tag colours only to a token that reads tags | keep | token scope security contract: `/me` |  |
| `integration/api_settings_data_test.rb` export downloads the workspace as json or the pages as a vault zip | keep | export API contract |  |
| `integration/api_settings_data_test.rb` import takes markdown files or a vault zip and answers the counts | keep | import API contract |  |
| `integration/api_settings_data_test.rb` ask settings save the key without ever returning it | keep | secret never returned |  |
| `integration/api_settings_data_test.rb` tags list with use counts, rename and delete | keep | tags API contract |  |
| `integration/api_settings_data_test.rb` connections list every provider and connect answers a browser url that starts oauth | keep | connections API contract |  |
| `integration/api_settings_data_test.rb` a start link for another user or a stale token is refused | keep | OAuth start link security |  |
| `integration/api_settings_data_test.rb` connection settings save, sync enqueues and disconnect removes | keep | connections API contract |  |
| `integration/api_settings_test.rb` devices list every session, hand out a token once and refuse to drop the current one | keep | devices API contract |  |
| `integration/api_settings_test.rb` webhooks show the secret on create only, toggle and delete | keep | webhooks API contract; owns unknown-event refusal (R2) |  |
| `integration/api_settings_test.rb` members are listed, invited by email and removed by managers only | keep | members API contract |  |
| `integration/api_settings_test.rb` passkeys register against a signed challenge, rename and delete | keep | passkeys API contract |  |
| `integration/api_test.rb` requests without a token are refused | keep | REST API v1 contract: authentication |  |
| `integration/api_test.rb` me returns the user, the workspace preferences and a cursor | keep | REST API v1 contract: `/me` |  |
| `integration/api_test.rb` a native client updates any preference | keep | REST API v1 contract: preferences |  |
| `integration/api_test.rb` a user with one workspace needs no account header | keep | REST API v1 contract: default workspace |  |
| `integration/api_test.rb` tasks round trip and every write shows in the change feed | keep | REST API v1 contract: tasks and change feed |  |
| `integration/api_test.rb` a preference or onboarding change shows in the change feed without the account's fields | keep | REST API v1 contract: change feed |  |
| `integration/api_test.rb` invalid writes return the error | keep | REST API v1 contract: validation errors |  |
| `integration/api_test.rb` captures create tasks | keep | REST API v1 contract: capture |  |
| `integration/api_test.rb` parse fills task fields from one line without creating a task | keep | REST API v1 contract: parse |  |
| `integration/api_test.rb` pages list, show and update | keep | REST API v1 contract: pages |  |
| `integration/api_test.rb` pages list the notes that refer to an extension's record | keep | REST API v1 contract: record references |  |
| `integration/api_test.rb` projects are created, edited, reordered, archived and deleted | keep | REST API v1 contract: projects |  |
| `integration/api_test.rb` routines run from the api with time prediction | keep | REST API v1 contract: routine runs |  |
| `integration/api_test.rb` routines are created with steps, edited, archived, restored and deleted | keep | REST API v1 contract: routines |  |
| `integration/api_test.rb` pages are archived, restored, favorited and duplicated | keep | REST API v1 contract: page actions |  |
| `integration/api_test.rb` daily finds or creates today's note | keep | REST API v1 contract: daily note |  |
| `integration/api_test.rb` tasks pause, resume, unschedule, reorder and autoplan | keep | REST API v1 contract: task actions |  |
| `integration/api_test.rb` today returns the plan for the day | keep (fix) | only owner of `GET /today`, but asserts only that the body contains "Now" (R5) |  |
| `integration/api_test.rb` calendar returns events and tasks per day for a range | keep | REST API v1 contract: calendar range |  |
| `integration/api_test.rb` an extension's yearly event shows every year, and its token changes only its own events | keep | REST API v1 contract: extension events |  |
| `integration/api_test.rb` calendar events round trip | keep | REST API v1 contract: calendar events |  |
| `integration/api_test.rb` focus sessions start from a task, stretch, and finish the task | keep | REST API v1 contract: focus |  |
| `integration/api_test.rb` focus on a block under way runs to its end, resizes it, and complete now trims it | keep | REST API v1 contract: focus on scheduled blocks |  |
| `integration/api_test.rb` focus sessions run offline keep the client's times, never in the future | keep | REST API v1 contract: offline focus times |  |
| `integration/api_test.rb` notifications list unread first, mark read and read all | keep | REST API v1 contract: notifications |  |
| `integration/api_test.rb` native clients sign in with an emailed code and get a device token | keep | native sign-in contract; owns magic link mail (R6) |  |
| `integration/api_test.rb` an existing user signing in from a phone gets their workspaces | keep | native sign-in contract |  |
| `integration/api_test.rb` the server tells clients which sign-in methods it offers | keep | REST API v1 contract: server probe |  |
| `integration/api_test.rb` a browser session works for the api too | keep | REST API v1 contract: browser session auth |  |
| `integration/api_test.rb` search returns matching pages, tasks, projects and routines | keep | REST API v1 contract: search |  |
| `integration/api_test.rb` report sums the week's focus, tasks and routines | keep | REST API v1 contract: weekly report |  |
| `integration/api_test.rb` ask answers from the pages once a model key is set | keep | REST API v1 contract: ask, including the missing-key refusal |  |
| `integration/api_test.rb` the api scopes by the chosen workspace and refuses others | keep | tenant isolation |  |
| `integration/api_test.rb` an invited member joins without gaining the inviter's other workspaces | keep | tenant isolation: invitations |  |
| `integration/api_test.rb` only the owner deletes a workspace, and everything in it goes | keep | workspace deletion contract |  |
| `integration/end_to_end_collections_test.rb` a device registers its public key once, and sending the same key again succeeds | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a token carrying a collection's key reads, searches and writes it while the server stores only ciphertext | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a token cannot use a collection it carries no key for | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` sealed pages: the server stores only ciphertext, a key token reads and writes them, and the app's session cannot write plain text | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` publishing a sealed page takes the body the device sends, and leaves the page sealed | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a page sealed before titles were keeps its title readable until a re-key seals it | keep | migration contract (`20261111210000_queue_rekey_for_plain_page_titles`) |  |
| `integration/end_to_end_collections_test.rb` sealed calendar events keep their text off the server, and events from Google stay plain | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a key-carrying token reaches nothing but pages, calendar events, extension records and MCP | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a device the account key never approved cannot grant, re-key or make tokens | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a device joins the account key only with a certificate from it, and a decrypting device only reads and writes | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a new key version needs the previous version's signature and every collection key, and cuts off the devices it leaves out | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a key made from scratch needs a recovery check, and a reset drops the keys wrapped to the old one | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` encryption in a shared workspace goes to every member's key, signatures are checked, and a member who leaves loses their keys | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a new key version carries keys of a disabled extension, and is not asked for keys another member signed | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a key wrapped to an account key without its granter's signature is refused | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` disabling and enabling an extension keeps its collections encrypted | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` one device holds keys for the same collection in two workspaces | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a write checked against a collection's old key state is refused once the collection moved to a new key | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` expired, revoked and plain-token uses of a key-carrying session are refused | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` revoke and re-key cuts the revoked token off and keeps the others working | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a re-key in a shared workspace keeps another member's token working | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` re-encrypting refuses records that changed since the device read them | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` a key-carrying token never appears in a URL, the log or a response | keep | end-to-end encryption security contract |  |
| `integration/end_to_end_collections_test.rb` failed key-token checks from one address are throttled | keep | security contract; setup depends on the `TokenThrottle` test seam (seam 1) |  |
| `integration/github_sign_in_test.rb` the sign-in page offers GitHub only when the app is configured | keep | GitHub sign-in contract |  |
| `integration/github_sign_in_test.rb` web sign-in goes to GitHub and back, linking the identity with the primary email | keep | GitHub sign-in contract: web flow |  |
| `integration/github_sign_in_test.rb` a GitHub account with a known email attaches to that identity | keep | GitHub sign-in contract: identity linking |  |
| `integration/github_sign_in_test.rb` GitHub connects to and disconnects from the signed-in identity | keep | GitHub sign-in contract: connect and disconnect |  |
| `integration/github_sign_in_test.rb` a GitHub account cannot take over an identity linked to another GitHub account | keep | account takeover guard |  |
| `integration/github_sign_in_test.rb` native clients use the device flow and poll for the token | keep | GitHub device flow contract |  |
| `integration/github_sign_in_test.rb` polling for the token does not use up the sign-in rate limit | keep | GitHub device flow contract: rate limit |  |
| `integration/github_sign_in_test.rb` device flow errors are reported | keep | GitHub device flow contract: errors |  |
| `integration/mcp_test.rb` every tool refuses a token without its scope and answers with it | keep | MCP protocol contract: per-tool scopes |  |
| `integration/mcp_test.rb` a client's write is listed in the app and can be undone there | keep | MCP protocol contract: undo |  |
| `integration/mcp_test.rb` tools/list shows a token only the tools it can call | keep | MCP protocol contract: tool listing |  |
| `integration/mcp_test.rb` a token bound to one workspace cannot name another | keep | MCP tenant isolation |  |
| `integration/mcp_test.rb` resources need the read scope of their family | keep | MCP protocol contract: resources |  |
| `integration/mcp_test.rb` publishing and unpublishing through MCP need the same confirmations as the API | keep | MCP protocol contract: publishing |  |
| `integration/mcp_test.rb` a registered extension's declared tools are MCP tools behind the extensions scopes | keep | MCP protocol contract: extension tools |  |
| `integration/mcp_test.rb` a browser session does not sign in and GET is refused | keep | MCP protocol contract: transport and auth |  |
| `integration/mcp_test.rb` an MCP client works the workspace through a session | keep | MCP protocol contract: sessions |  |
| `integration/publishing_test.rb` a published page is a snapshot until it is published again | keep | publishing contract: snapshots |  |
| `integration/publishing_test.rb` private page titles never reach the visitor and links follow what is live now | keep | publishing privacy contract |  |
| `integration/publishing_test.rb` publishing with links that will not work needs confirming | keep | publishing contract: confirmations |  |
| `integration/publishing_test.rb` trashing a published page needs confirming and restoring it brings it back | keep | publishing contract: confirmations |  |
| `integration/publishing_test.rb` restoring after the slug went to another page leaves it offline | keep | publishing contract: slugs |  |
| `integration/publishing_test.rb` trashing a folder never takes the pages in it offline | keep | publishing contract: folders |  |
| `integration/publishing_test.rb` unpublishing a page other published pages link to needs confirming | keep | publishing contract: confirmations |  |
| `integration/publishing_test.rb` deleting a workspace with published pages needs confirming | keep | publishing contract: confirmations |  |
| `integration/publishing_test.rb` a password keeps the page behind a form until it is entered, and changing it asks again | keep | publishing contract: passwords |  |
| `integration/publishing_test.rb` an expired page is gone until it is published again | keep | publishing contract: expiry |  |
| `integration/publishing_test.rb` changing settings keeps the snapshot | keep | publishing contract: snapshots |  |
| `integration/publishing_test.rb` comments are left out of the snapshot and fenced code is kept as typed | keep | publishing contract: rendering |  |
| `integration/publishing_test.rb` an HTML block that spans blank lines turns off code detection | keep | publishing contract: rendering |  |
| `integration/publishing_test.rb` counts, author and toggles | keep | publishing contract: page details |  |
| `integration/publishing_test.rb` shown properties hide aliased link titles and their links are checked | keep | publishing privacy contract |  |
| `integration/publishing_test.rb` the first publisher stays credited after leaving the workspace | keep | publishing contract: credit |  |
| `integration/publishing_test.rb` unpublished, removed, unknown and differently cased addresses | keep | publishing contract: addresses |  |
| `integration/publishing_test.rb` a custom slug must be free and valid, and the old address redirects to it | keep | publishing contract: slugs |  |
| `integration/publishing_test.rb` a custom domain is verified by its TXT record and checks stop after a week | keep | publishing contract: domains |  |
| `integration/publishing_test.rb` a page on a verified domain is served there and its old address redirects | keep | publishing contract: domains |  |
| `integration/publishing_test.rb` removing a domain needs confirming and moves its pages to the main address | keep | publishing contract: domains |  |
| `integration/publishing_test.rb` only pages can be published and publishing needs its own scope | keep | publishing contract: scope |  |
| `integrations/google_calendar_test.rb` oauth uses pkce and the callback stores the refresh token | keep | Google Calendar OAuth contract |  |
| `integrations/google_calendar_test.rb` a declined consent screen leaves no connection | keep | Google Calendar OAuth contract |  |
| `integrations/google_calendar_test.rb` an expired access token is refreshed before use | keep | Google Calendar token refresh |  |
| `integrations/google_calendar_test.rb` pull creates events, applies cancellations and keeps the sync token | keep | Google Calendar pull protocol |  |
| `integrations/google_calendar_test.rb` an expired sync token falls back to a full pull | keep | Google Calendar pull protocol |  |
| `integrations/google_calendar_test.rb` pulled events do not get pushed back | keep | sync loop guard |  |
| `integrations/google_calendar_test.rb` scheduling a task inserts an event, rescheduling patches it, finishing deletes it | keep | Google Calendar push protocol |  |
| `integrations/google_calendar_test.rb` push stays off when the setting is off | keep | Google Calendar push setting |  |
| `integrations/google_calendar_test.rb` moving the event in google moves the task here | keep | Google Calendar pull protocol |  |
| `integrations/google_calendar_test.rb` push notifications are accepted only with the stored channel token | keep | inbound notification verification |  |
| `integration/sign_in_flow_test.rb` a new address gets a magic link, names itself and lands in the web app | keep (fix) | browser sign-in contract; drop the markup selectors `select[data-timezone]` and `script[src*=public]` |  |
| `integration/sign_in_flow_test.rb` a second workspace is created in the browser and opens in the web app | keep | browser sign-in contract |  |
| `integration/sign_in_flow_test.rb` the emailed link signs in too | keep | browser sign-in contract |  |
| `integration/sign_in_flow_test.rb` a bad or reused code is rejected | keep | browser sign-in contract |  |
| `integration/sign_in_flow_test.rb` a malformed address is refused | keep | browser sign-in contract |  |
| `integration/sign_in_flow_test.rb` sign out ends the browser session | keep | browser sign-in contract |  |
| `integration/sign_in_flow_test.rb` signed out visitors are sent to sign in and back after | keep | browser sign-in contract |  |
| `integration/sign_in_flow_test.rb` passkey sign in | keep | passkey sign-in contract |  |
| `integration/sign_in_flow_test.rb` a passkey signed against a stale challenge is refused | keep | passkey sign-in contract |  |
| `integration/sign_in_flow_test.rb` public screens respond | keep | public screens respond |  |
| `integration/sign_in_flow_test.rb` an invitation is accepted on first sign in | keep | invitation contract |  |
| `integration/site_test.rb` the home page offers sign-in to visitors and the app to people signed in | keep (fix) | public site contract; drop header/footer CSS selectors, keep status and link targets |  |
| `integration/site_test.rb` the docs pages render for visitors | keep (fix) | public docs contract; drop `.endpoint-head`/`.docs-table` selectors, keep status and key content |  |
| `integrations/slack_test.rb` oauth callback exchanges the code and stores both tokens | keep | Slack OAuth contract |  |
| `integrations/slack_test.rb` a callback with the wrong state is refused | keep | OAuth state check |  |
| `integrations/slack_test.rb` pull turns messages with the capture emoji into tasks, once | keep | Slack pull protocol |  |
| `integrations/slack_test.rb` pull honours the emoji chosen in settings | keep | Slack capture setting |  |
| `integrations/slack_test.rb` completing a captured task replies in its thread | keep | Slack push protocol |  |
| `integrations/slack_test.rb` the reply stays off when the setting is off | keep | Slack reply setting |  |
| `integrations/slack_test.rb` the daily plan posts to the chosen channel | keep | Slack daily plan |  |
| `integrations/slack_test.rb` events endpoint answers the url challenge and verifies signatures | keep | inbound signature verification (computes HMAC independently) |  |
| `integrations/slack_test.rb` a reaction event captures the message for the matching workspace | keep | Slack inbound events, deduplicated |  |
| `integrations/slack_test.rb` a slash command adds to the inbox | keep | Slack slash command |  |
| `integrations/slack_test.rb` a provider error during sync marks the connection and notifies | keep | sync error handling |  |
| `integrations/todoist_test.rb` oauth callback exchanges the code with the pkce verifier | keep | Todoist OAuth contract |  |
| `integrations/todoist_test.rb` disconnect revokes the token with the provider | keep | Todoist revoke on disconnect |  |
| `integrations/todoist_test.rb` pull mirrors projects and items, including completed and deleted ones | keep | Todoist pull protocol |  |
| `integrations/todoist_test.rb` an incremental pull uses the stored token and unchecks reopened items | keep | Todoist incremental pull |  |
| `integrations/todoist_test.rb` new tasks and projects are pushed with temp ids, later edits update by id | keep (fix) | Todoist push protocol; the fixture hand-creates the project's sync link the code should have written |  |
| `integrations/todoist_test.rb` a rejected command marks the connection and is retried | keep | Todoist error handling |  |
| `integrations/todoist_test.rb` rate limits surface the retry delay | keep | Todoist rate limits |  |
| `integrations/todoist_test.rb` webhooks are verified with the client secret | keep | inbound signature verification (computes HMAC independently) |  |
| `models/account_preferences_test.rb` defaults apply until a value is written | keep | preference defaults |  |
| `models/account_preferences_test.rb` values are cast and saved in the preferences column | keep | preference casting and storage |  |
| `models/account_preferences_test.rb` unknown choices are rejected | keep | preference validation |  |
| `models/account_preferences_test.rb` work window uses the workspace time zone | keep | work window time zone |  |
| `models/ai/executor_test.rb` moving a page to the top level and back | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` archiving a folder and restoring it puts its pages back inside | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` completing a task and reopening it | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` rescheduling an event and putting it back | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` deleting an event and recreating it | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` creating an event and removing it | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` editing and deleting an extension record, each undone, leaves it as it was under the same id | keep | AI change apply and undo |  |
| `models/ai/executor_test.rb` undo is refused once someone edited the record after the change | keep | AI undo conflict rule |  |
| `models/ai/executor_test.rb` a tag-only edit after the change also refuses undo | keep | AI undo conflict rule |  |
| `models/ai/executor_test.rb` moving a page out of an archived folder refuses undoing the archive | keep | AI undo conflict rule |  |
| `models/ai/executor_test.rb` undoing a repeating task's completion removes the occurrence it made | keep | AI undo with recurrence |  |
| `models/ai/executor_test.rb` undoing the delete of a synced event links it back to the provider's copy | keep | AI undo with sync links |  |
| `models/ai/executor_test.rb` a change that fails is marked failed and writes nothing | keep | AI change atomicity |  |
| `models/api_docs_test.rb` every /api/v1 route has a description | keep | API reference stays in step with the routes |  |
| `models/api_docs_test.rb` every description belongs to a route | keep | API reference stays in step with the routes |  |
| `models/auth_models_test.rb` email addresses are normalised | keep | only owner of address normalisation |  |
| `models/auth_models_test.rb` magic links are single use and expire | keep | only owner of link expiry and case-insensitive codes |  |
| `models/auth_models_test.rb` sending a magic link enqueues the email | cut | duplicate: sign_in_flow "a new address gets a magic link…" and api_test "native clients sign in with an emailed code…" kill the same mutant (R6) |  |
| `models/auth_models_test.rb` browser sessions expire after thirty days and device sessions do not | keep | only owner of session expiry rules |  |
| `models/auth_models_test.rb` passkeys register and authenticate with a sign count that moves forward | cut | duplicate of api_settings "passkeys register…" and sign_in_flow "passkey sign in" / "stale challenge"; its name promises a sign-count check it never asserts |  |
| `models/capture_test.rb` parses duration, priority, tags, project and dates out of one line | keep | capture parsing rules |  |
| `models/capture_test.rb` weekday names go to the next such day | keep | capture parsing rules |  |
| `models/capture_test.rb` a clock time schedules the task on its day | keep | capture parsing rules |  |
| `models/capture_test.rb` every weekday name repeats weekly from the next such day | keep | capture parsing rules |  |
| `models/capture_test.rb` a place after an at sign runs to the end of the line | keep | capture parsing rules |  |
| `models/capture_test.rb` priority words and tags | keep | capture parsing rules |  |
| `models/capture_test.rb` hours become minutes and the title survives | keep | capture parsing rules |  |
| `models/capture_test.rb` a bulleted paste becomes one task per bullet | keep | capture parsing rules |  |
| `models/capture_test.rb` a short plain paste becomes one task per line | keep | capture parsing rules |  |
| `models/collection_crypto_test.rb` a token made on the device opens its private key, its grant and a record | keep | cross-language crypto vectors (JS and Rust) |  |
| `models/collection_crypto_test.rb` a grant signed by the desktop verifies | keep | cross-language crypto vectors (JS and Rust) |  |
| `models/extension_docs_test.rb` the reference is current | keep | generated extension reference stays in step with the code |  |
| `models/extension_docs_test.rb` the client spec names the server's scopes | keep | cross-language contract: client spec scopes match the server |  |
| `models/extension_docs_test.rb` every MCP tool names a scope the token model knows | cut | duplicate: mcp_test "every tool refuses a token without its scope and answers with it" exercises every tool's scope for real |  |
| `models/note_query_test.rb` sends the matching pages to the model and returns its answer | keep | Ask request contract with the model provider |  |
| `models/note_query_test.rb` a rejected key becomes a plain message | keep | only owner of the rejected-key message |  |
| `models/note_query_test.rb` does nothing without a key | cut | no impact: the guard it covers is unreachable because `AsksController` refuses first; api_test "ask answers…" owns the refusal (R3) |  |
| `models/note_query_test.rb` only the account's own pages are considered | merge | calls the internal `pick` directly; the account scoping it proves belongs in the request test (R4) | note_query "sends the matching pages to the model and returns its answer": add another workspace's matching page and assert it is not sent |
| `models/page_test.rb` wikilinks become backlinks | keep | backlinks |  |
| `models/page_test.rb` a page cannot be its own ancestor | keep | page tree rules |  |
| `models/page_test.rb` sections stay at the top level and folders never sit under a note | keep | page tree rules |  |
| `models/page_test.rb` archiving a folder moves what it held up a level | keep | archive rules |  |
| `models/page_test.rb` templates duplicate with placeholders expanded | keep | templates |  |
| `models/page_test.rb` archive hides from active and restore brings it back | keep | archive rules |  |
| `models/planner_test.rb` fills the free time around events, priority then due date, undated last | keep | autoplan ordering |  |
| `models/planner_test.rb` moves to the next day of the range when a day is full | keep | autoplan overflow |  |
| `models/routine_test.rb` prediction uses the estimate until there are two runs | keep | routine prediction |  |
| `models/routine_test.rb` prediction is the median of recent runs so one slow morning is ignored | keep | routine prediction |  |
| `models/routine_test.rb` start now runs the first step immediately | keep | routine run start |  |
| `models/routine_test.rb` finish by scales the required steps into the time left | keep | routine pacing |  |
| `models/routine_test.rb` behind seconds grows when a step overruns | keep | routine pacing |  |
| `models/routine_test.rb` done, skip and later move through the steps | keep | routine step flow |  |
| `models/routine_test.rb` abandon closes the run | keep | routine run end |  |
| `models/routine_test.rb` streak counts consecutive days | keep | routine streaks |  |
| `models/routine_test.rb` due today follows the chosen days | keep | routine schedule |  |
| `models/task_test.rb` status follows the schedule | keep | task status |  |
| `models/task_test.rb` complete and reopen | keep | task completion |  |
| `models/task_test.rb` completing a recurring task spawns the next occurrence | keep | recurrence |  |
| `models/task_test.rb` the next occurrence keeps the length from before focus resized the block | keep | recurrence with focus |  |
| `models/task_test.rb` weekdays recurrence skips the weekend | keep | recurrence |  |
| `models/task_test.rb` effective duration falls back to the workspace default | keep | duration default |  |
| `models/task_test.rb` writes append to the change log | keep | change log |  |
| `models/task_test.rb` writes do not enqueue a push without a connected provider | keep | sync push gating |  |
| `models/task_test.rb` writes enqueue a push to connected providers | keep | sync push gating |  |
| `models/task_test.rb` search matches title and notes | keep | task search |  |
| `models/tenant_isolation_test.rb` records take the current account | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` a task cannot point at another account's project | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` a subtask cannot belong to a parent in another account | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` pages cannot nest under another account's page | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` tags are per account | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` the change log is per account | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` deleting one workspace leaves the other intact | keep | tenant isolation |  |
| `models/tenant_isolation_test.rb` time zone follows the current account | keep | tenant isolation |  |
| `models/vault_test.rb` import builds folders as parent pages and keeps frontmatter tags | keep | workspace folder import |  |
| `models/vault_test.rb` importing the same note again updates it in place | keep | workspace folder import |  |
| `models/vault_test.rb` zip import reads nested notes and rejects oversized ones | keep | workspace folder import limits |  |
| `models/vault_test.rb` export round-trips through import | keep | workspace folder export |  |
| `models/vault_test.rb` export is scoped to the account | keep | tenant isolation in export |  |
| `models/webhook_test.rb` only known events are accepted | cut | duplicate: api_settings_test "webhooks show the secret on create only, toggle and delete" also kills the mutant (R2) |  |
| `models/webhook_test.rb` task writes dispatch the matching events | keep | only owner of event dispatch on task writes |  |
| `models/webhook_test.rb` deliveries are signed with the webhook secret | keep (fix) | only owner of the signature header, but the expected value comes from the subject (`signature_for`), so a wrong HMAC survives (R1) |  |
| `models/web_search_provider_test.rb` each kind sends its API's request and reads its API's response | keep | web search provider protocol |  |
| `models/web_search_provider_test.rb` a pasted Brave-compatible request URL is saved as its base URL | keep | base URL normalising |  |
| `models/web_search_provider_test.rb` a rejected key becomes an error the user can act on | keep | web search error message |  |

## Client suite (`clients/app/test/`)

Files are named without the `.test.*` suffix. Rows for `it.each` declarations are named by line number.

| File | Test | Verdict | Reason | Merge target | Behaviour |
|---|---|---|---|---|---|
| account_keys | signs the same device message as the server and checks its signatures | keep | cross-implementation signature contract | | device message bytes match the server's and verify |
| account_keys | shows the same pairing code as the desktop app | keep | cross-implementation contract | | pairing code matches desktop |
| account_keys | opens only collection keys its own account key signed, after the person confirms the approval | keep | security | | unsigned or unconfirmed keys are not opened |
| account_keys | takes no unsigned key wrapped to this browser once it trusted an account key | keep | security | | planted unsigned key refused |
| account_keys | does not trust a key the server swapped in | keep | security | | swapped account key leads to reset |
| ai | opens only for a user who turned it on, and sends the selected text and records with the question | keep | user flow | | AI gated by setting; selection and records sent as context; Accept applies |
| ai | answers the model's question with one click, in the same conversation, from an extension's screen | keep | user flow | | question option continues the same conversation |
| ai | turns AI on in settings and sends a new OAuth server to the browser to sign in | keep | user flow | | OAuth MCP server opens browser sign-in |
| ai | edits a saved model in place and keeps its key when the key field is left blank | keep | data-loss guard | | blank key field keeps stored key |
| ai | lets the user allow one server tool to run without asking, keeping the others asking | keep | security/consent | | per-tool allow list |
| app | walks from the server address through an email code to the workspace | keep | sign-in flow | | email-code sign-in |
| app | signs a new user in through GitHub in the browser and asks for a name | keep | sign-in flow | | GitHub web sign-in + profile name |
| app | falls back to GitHub's device code on request | keep | sign-in flow | | device-code fallback |
| app | resumes onboarding at the step another device reached | keep | sync | | onboarding step synced across devices |
| app | walks a new workspace through onboarding before the shell | keep | onboarding | | onboarding precedes shell |
| app | opens the workspace menu and the palette from the shell | keep | navigation | | workspace menu; palette merges server search (overlaps palette, different entry point) |
| app | moves through list rows with the keyboard, checks one off and focuses on another | keep | keyboard a11y | | list keyboard navigation |
| app | opens in the current tab on a click and in a new tab on a double click, unless turned off | keep | preference behaviour | | click vs double-click tab opening |
| app | asks for a workspace when the account has none | keep | edge flow | | create-workspace prompt |
| app | keeps the sidebar order and hidden links the next time the app opens | keep | persistence | | sidebar order/hidden links persist |
| calendar | puts overlapping blocks in lanes and leaves separate ones full width | keep | layout algorithm | | overlap lanes |
| calendar | reuses a lane once the block in it has ended | keep | layout algorithm | | lane reuse |
| calendar | puts back-to-back short blocks side by side when their drawn height would overlap | keep | layout algorithm | | min-height overlap |
| calendar | sizes a block from its time, widens short ones to be readable and leaves a free strip on the right | keep | layout algorithm (px values coupled; trim when ported) | | block geometry |
| calendar | places the current time only inside the rows shown | keep | only owner | | now-line clipping |
| calendar | widens the visible hours to cover blocks outside the workday | keep | only owner | | visible-hours range |
| calendar | turns a click in a column into a quarter-hour slot | keep | only owner | | click → 15-min slot |
| calendar | turns a drag in a column into the quarter hours it covers, in either direction | keep | only owner | | drag → slot range |
| calendar | moves an event to the time, date and length a parsed title names | keep | only owner | | parsed title sets event time |
| calendar | finds the week start by the workspace's week start preference | keep | kills C3 | | week start Sun/Mon |
| collection_crypto | opens a token, its grant and a record made by the server | keep | cross-language crypto vector (Ruby/OpenSSL) | | client decrypts server-made ciphertext; wrong AAD rejected |
| editor | writes an untouched page back byte for byte | keep | core round trip | | no-op edit is lossless |
| editor | rewrites only the edited block | keep | only owner | | minimal diff on save |
| editor | keeps Obsidian syntax and line breaks in an edited paragraph | keep | only owner | | Obsidian syntax preserved |
| editor | reads ==highlights== as formatting and writes them back | keep | only owner | | highlight round trip |
| editor | puts back link definitions when the block before them is rewritten | keep | only owner | | link refs survive |
| editor | shows tables, HTML blocks and callouts as raw blocks | keep | only owner | | raw-block fallback |
| editor | keeps a heading and its paragraph together when the heading is rewritten | keep | only owner | | spacing preserved |
| editor | separates a rewritten paragraph from a list that followed it directly | keep | only owner | | output stays valid Markdown |
| editor | turns a plain list into a task list and back | keep | only owner | | task-list toggle |
| editor | reads task items and writes them back after an edit | keep | only owner | | task items round trip |
| editor | it.each (Format, string, string) at :109 | keep | only owner | | formatting toggles on |
| editor | it.each (Format, string, string) at :125 | keep | only owner | | formatting toggles off |
| editor | links the selection | keep | only owner | | link command |
| editor | does not escape callout or wikilink brackets in edited text | keep | only owner | | no bracket escaping |
| editor | keeps a record reference as one unit written back as it was | keep | only owner | | record refs atomic |
| editor | it.each at :166 | keep | only owner | | selection-wrap cases |
| editor | keeps the wrapped text selected | keep | only owner | | selection kept after wrap |
| editor | it.each at :186 | keep | only owner | | toggle cases |
| editor | it.each at :194 | keep | only owner | | toggle cases |
| editor | links the selection with the url selected | keep | only owner | | link command selects url |
| extensions | fills defaults and refuses what the app cannot honour | keep | manifest contract | | invalid manifests rejected with reasons |
| extensions | refuses a reference claim the editor could not offer | keep | manifest contract | | reference/link claims validated |
| extensions | gives every method a known scope | keep | spec.json consistency; Rails extension_docs_test checks the server side | | every API method has a known scope |
| extensions | installs the sample word-count extension from the index and runs it | keep | lifecycle | | install, enable mints token, render, disable revokes, uninstall clears |
| extensions | starts enabled extensions again on the next launch | keep | persistence | | enabled survives restart |
| extensions | loads the extensions of the open workspace's folder after a switch | keep | workspace isolation | | per-workspace local extensions |
| extensions | marks an extension from a custom index as unofficial, also after a restart | keep | security (trust label) | | only server index is official |
| extensions | lists each extension at its manifest's version in the index | keep | data lint over community/ (no prod code); could move to a repo lint | | index versions match manifests |
| extensions | offers an update when the index has a newer version, and keeps it enabled | keep | only owner | | update offer keeps enabled |
| extensions | holds an update that asks for more scopes until they are allowed | keep | security/consent | | new scopes need grant |
| extensions | refuses an index entry whose manifest claims another id | keep | security | | id spoof refused |
| extensions | answers calls inside the granted scopes and refuses the rest | keep | security | | scope enforcement |
| extensions | tells only extensions with read:workspace which page is open | keep | privacy | | view events gated by scope |
| extensions | gives widgets their pane's size and an overflow menu that survives cleaning | keep | data-attribute coupled | | widget size + overflow menu after sanitising |
| extensions | draws nothing for an icon name it does not know, including object built-ins | keep | security (prototype keys) | | unknown icon names draw nothing |
| extensions | keeps tokens per workspace and revokes all of them on sign-out | keep | security | | per-workspace tokens revoked on sign-out |
| extensions | only takes record ids where the API path takes one | keep | security (path injection); kills C12 | | ids validated before URL |
| extensions | does not start an extension whose manifest asks for more than it was granted | keep | security | | tampered manifest won't run |
| extensions | writes with the extension's own token, not the user's | keep | security | | extension token used; unknown fields dropped |
| extensions | keeps per-extension settings and opens routes only from a command | keep | security | | open only during a command; bad route refused |
| extensions | runs the extension's code against the same checks | keep | only owner | | guest-side calls hit same scope checks |
| extensions | records an extension that throws on load without stopping the others | keep | only owner | | load error recorded |
| extensions | reaches only the extension's own declared collections | keep | security | | undeclared collection refused |
| extensions | opens a sealed calendar event, which carries extension_id like extension records do | keep | E2E crypto | | sealed event open/seal round trip, refs encrypted |
| extensions | finds what encrypted events link on the device, and next time opens only the events that changed | keep | E2E + incremental | | on-device backlinks for encrypted events |
| extensions | sends an encrypted collection's records only as ciphertext and searches them on the device | keep | privacy | | no plaintext leaves device |
| extensions | saves the kind of record, not its name, when a plain note links an encrypted record | keep | privacy | | link label is the kind, not the record name |
| extensions | cannot read an encrypted collection on a device that holds no key for it | keep | security | | no key → refused |
| extensions | drops the keys it opened on sign-out | keep | security | | keys dropped on sign-out |
| extensions | registers one device key when two screens load the keys at once, and keeps no private key in localStorage | keep | security + race | | single device key, none in localStorage |
| extensions | registers the key the keychain holds | keep | desktop key storage | | keychain key registered |
| extensions | moves a collection a member who left held to a new key | keep | security (rekey) | | rekey after member leaves |
| extensions | makes no key elsewhere when the keychain is locked | keep | security | | locked keychain → no fallback key |
| extensions | makes no second key when the server has one for this session and the keychain holds none | keep | only owner | | lost key flagged, no second key |
| extensions | moves a key an earlier version kept in localStorage into the keychain | keep | migration | | legacy key migrated |
| extensions | still opens its keys with a device key an earlier version kept in localStorage | keep | migration (browser) | | legacy key still works |
| extensions | opens a title and body on this device, sends edits only as ciphertext, and publishes the decrypted text | keep | privacy | | encrypted note edit/search/publish |
| extensions | resolves links to an encrypted note's title and aliases on this device | keep | only owner | | links resolve to encrypted titles/aliases |
| extensions | imports a vault on this device and sends its notes only as ciphertext | keep | privacy | | encrypted import |
| extensions | makes the daily note on this device, since the server cannot find it by its encrypted title | keep | privacy | | daily note made locally |
| extensions | finds mentions in encrypted bodies on this device and never sends which records a note refers to | keep | privacy | | mentions on-device |
| extensions | keeps a body it has no key for locked, and sends no plain text in its place | keep | data-loss + privacy | | locked body not overwritten |
| extensions | registers the recipes extension's collections, saves through its token, and lays a recipe out as a table | keep | community extension E2E (recipes) | | recipe save/table/servings/photo/delete |
| extensions | groups a recipe's ingredients by category and filters and sorts the recipe list | keep | only owner | | ingredient grouping, list filter/sort |
| extensions | switches between a view's paths in the same frame, keeping the old page until the new one is in | keep | only owner | | no flash on view navigation |
| extensions | links a recipe from a person's timeline and credits a person on a recipe, naming each only in the app | keep | privacy + cross-extension refs | | refs named by the app, invalid refs dropped |
| extensions | keeps the people extension's log with each person and turns a date into a task | keep | community extension E2E (people); about 120 lines, split when ported | | people log, events, gifts, debts, list, delete |
| extensions | runs a collection's whole tab from ui.crud: schema form, errors, edits, every page of records, and delete with undo | keep | only owner | | ui.crud form, validation, paging, undo |
| extensions | fills in the pickers, sortable lists, charts and shortcuts the cleaned HTML marks | keep | includes the synthetic-click security check | | pickers/sortable/chart/shortcuts; untrusted clicks ignored |
| extensions | keeps what the person is typing when a new render arrives, and still saves it | keep | data-loss guard | | in-progress typing survives re-render |
| extensions | cleans a view's HTML down to the forms and tables extensions build with | keep | security (sanitiser) | | view HTML sanitising |
| extensions | inserts the record picked after @, people: or task: and shows it as a pill with the claim's icon | keep | only owner | | reference picker + pills |
| extensions | lists the notes, tasks, events and records that link a record in the extension's view without the extension reading them | keep | privacy | | mentions without read:notes |
| extensions | puts an extension's yearly event on the calendar and lets it change only its own | keep | security | | extension events scoped |
| extensions | stores an image only as ciphertext and draws it where the view placed it | keep | privacy | | encrypted files, type check |
| extensions | shows a reference whose record cannot be read as not available | keep | only owner | | missing ref placeholder |
| extensions | removes the globals that reach past the API before the extension runs | keep | security (sandbox) | | network globals removed |
| extensions | runs extension code that declares the same top-level names as the runtime, which it cannot reach | keep | sandbox isolation | | runtime names not reachable/colliding |
| extensions | lists the frame script's hash in the desktop app's policy | keep | config contract (Tauri CSP); obsolete once the webview goes | | frame script allowed by CSP, no unsafe-eval |
| extensions | strips anything that would load a remote resource or run script from widget HTML | keep | security (exact string is the sanitiser output) | | widget HTML sanitising |
| focus | starts a session for the picked task and finishes it as done | keep | user flow | | focus session start/extend/complete |
| format | names today, tomorrow and yesterday relative to the workspace date | keep | only owner | | relative day names |
| format | follows the workspace's date format | keep | only owner | | date format preference |
| format | formats durations | keep | only owner; misses the 60-minute boundary (C1) | | duration strings |
| fuzz | keeps the drawn tree consistent through random drags, drops, resizes and removals | keep | invariant test (class-coupled) | | layout tree and DOM agree |
| layout | fills in a default layout and drops malformed parts | keep | storage robustness | | malformed layout repaired |
| layout | reopens tabs saved on screens merged into Tasks and Today | keep | migration | | legacy routes |
| layout | reads a layout saved with four side panes | keep | migration | | legacy layout |
| layout | docks widgets by splitting, joining a split in the same direction | keep | only owner | | dock |
| layout | halves the pane a leaf docks beside | keep | only owner | | halve |
| layout | removes widgets, collapsing emptied leaves and single-child splits | keep | only owner | | remove/collapse |
| layout | moves widgets between leaves, within a leaf and into a new split | keep | only owner | | move |
| layout | resizes within limits and reorders tabs | keep | only owner; misses the lower bound and mid-row moves (C5, C6) | | resize limits, tab reorder |
| layout | opens and closes tabs, keeping one open | keep | only owner | | tab open/close |
| layout | retargets an open tab with the same route and filter keys instead of adding one | keep | only owner | | tab dedupe |
| markdown | adds a frontmatter block to a bare body and removes it when every value is empty | keep | only owner | | frontmatter set/remove |
| markdown | reads and replaces a block list, keeping other block lists whole | keep | only owner | | block lists |
| markdown | keeps keys it was not given | keep | data-loss | | unknown frontmatter keys kept |
| markdown | renders wikilinks with their target title, marking missing pages | keep | exact HTML (render contract) | | wikilinks + missing marker |
| markdown | renders callouts, highlights and task lists | keep | exact HTML | | callouts/highlights/tasks |
| markdown | strips frontmatter and reads properties | keep | only owner | | property read |
| markdown | removes script content | keep | security; kills C10 | | script stripped |
| markdown | counts words and link targets without the frontmatter | keep | only owner | | word count, link targets |
| markdown | lists headings outside code fences | keep | only owner | | outline |
| menus | runs an item that keeps the menu open as soon as it is picked | keep | covers the defer wrapper | | closeOnSelect=false item runs once, menu stays open |
| notifications | maps the Rails paths notifications carry to client routes | keep | protocol mapping | | notification routes |
| notifications | lists unread first, marks one read on click and follows its path | keep | `.unread` class coupled | | popover order, mark read, navigate |
| pages | writes tags, category and date into the frontmatter and reads them back from typed frontmatter | keep | only owner | | frontmatter fields both ways |
| pages | passes a page through edit mode into source mode unchanged and unsaved | keep | data integrity | | mode switch is lossless, no save |
| pages | renders links and backlinks in read mode and opens a missing page as new | keep | only owner | | links/backlinks; missing page → new |
| pages | creates a new page once and moves the route to it | keep | duplicate-create guard | | single create, route moves |
| pages | keeps an edit still on its timer when the window unloads | keep | data-loss | | pending edit flushed to outbox on pagehide |
| pages | shows loose pages, then sections holding closed folders that open on click | keep | only owner | | page tree |
| pages | renames a page with F2, and with a double click only when double-click opens a tab is off | keep | only owner | | rename gestures + preference |
| pages | keeps sections at the top level and moves a folder's pages up when it is archived | keep | data-loss | | archived folder lifts pages |
| palette | it.each at :54 (platform shortcut) | keep | only owner | | Ctrl vs Cmd shortcut per platform |
| palette | opens from the search button and gives focus back to it on Escape | keep | a11y | | focus return |
| palette | finds pages by scattered letters and hands the query to the full search | keep | only owner | | fuzzy search + hand-off |
| palette | lists page actions only on a page, and switches modes and opens publishing from there | keep | only owner | | contextual actions |
| palette | asks before archiving a published page and archives once confirmed | keep | destructive confirm | | archive confirm |
| palette | reloads the app | keep | thin: asserts the mocked reloadApp ran once | | Reload command calls platform reload |
| responsive | it.each at :56 (tile widths) | keep | kills C11 | | tile width → compact/medium/full |
| responsive | marks a tile short below 420px tall | keep | only owner | | short-tile mark |
| responsive | follows the tile when it is resized | keep | only owner | | resize follow |
| responsive | keeps everything on the bar outside a tile | keep | only owner | | no tile → full bar |
| responsive | follows the tile it is moved into | keep | only owner | | moved tile |
| responsive | runs an action picked from the menu once | keep | only owner | | overflow item runs once |
| responsive | keeps the last size while the tile has no layout | keep | only owner | | size kept with 0×0 |
| responsive | has no pane-size breakpoints of its own | cut | source grep of src/styles/app.css; no runtime behaviour; the CSS goes in the rewrite | | |
| routines | starts without asking, shows the estimated finish, then walks the steps to the end | keep | user flow | | routine run |
| settings | shows every preference on its group's tab | keep | owns what Rails preference_fields_test checked by source grep | | prefs reachable |
| settings | opens on the tab named in the route | keep | only owner | | route → tab |
| settings | saves a change as soon as it is made | keep | only owner | | autosave |
| settings | applies a preset, then overrides and resets one of its tokens | keep | only owner | | preset override/reset |
| settings | picks a preset family in the current scheme, then switches its variant | keep | only owner | | preset family/variant |
| settings | saves the look under a name, brings it back, exports it and imports a file | keep | security (confirm before custom CSS import) | | theme save/export/import |
| settings_sections | shows a new device token once and offers no sign out for the current device | keep | security | | token shown once |
| settings_sections | shows a new webhook's secret once | keep | security | | secret shown once; events sent |
| shared_fields | offers known tags, adds the typed one, and removes the last chip with Backspace | keep | only owner | | tag chip input |
| shared_fields | edits the value as typed and fills it from a suggestion | keep | only owner | | category suggestions |
| store | records the server and its sign-in methods | keep | protocol | | server probe |
| store | rejects a server that is not Aquamarine | keep | security | | non-Aquamarine refused |
| store | signs in with an email code and picks the only workspace | keep | only owner | | email sign-in |
| store | reports the GitHub device flow's pending and slow_down states | keep | protocol | | device-flow states |
| store | asks for a profile when GitHub sign-in made a new identity | keep | only owner | | new identity → profile |
| store | drops the token on 401 | keep | security | | 401 read signs out |
| store | a 401 on a write signs out and forgets the workspace data | keep | security | | 401 write clears data |
| store | a refresh started before a workspace switch does not land in the new one | keep | workspace isolation | | stale refresh dropped |
| store | sign out clears local state even when the server call fails | keep | security | | local sign-out always |
| store | applies the change feed and refetches today when records change | keep | sync | | change feed |
| store | picks up a theme and onboarding finished on another device | keep | sync | | cross-device prefs |
| store | folds a burst of preference changes into one write without flickering back | keep | only owner | | pref write folding |
| store | keeps a page body across list refreshes and feed updates | keep | data-loss | | body kept |
| store | restores the snapshot before the first sync | keep | offline start | | snapshot restore |
| store | starts from the change feed after a recent refresh and refetches everything after an old one | keep | sync | | incremental vs full |
| store | capture adds the task and updates preferences | keep | only owner | | capture |
| store | creates, edits and deletes tasks, keeping subtasks out of the list | keep | only owner | | task CRUD |
| store | keeps writes made while the server is down and sends them in order when it is back | keep | offline outbox | | ordered outbox |
| store | shows the calendar while the server is down, from the last fetch and the tasks on this device | keep | offline | | offline calendar |
| store | keeps calendar event writes made while the server is down and sends them once it is back | keep | offline outbox | | event outbox |
| store | reorders and archives projects locally and sends the writes, with the new project's server id, once back online | keep | offline outbox | | id mapping |
| store | queues routine, page and task actions offline and sends them in order, with a new task's server id in the reorder | keep | offline outbox | | id mapping |
| store | runs a focus session and marks notifications offline, sending the session with its own times once back | keep | offline outbox | | original timestamps kept |
| store | opens the daily note, a cached page and search from this device while the server is down | keep | offline | | offline reads |
| store | keeps a newer local edit when the answer to an older write arrives | keep | data-loss | | stale response ignored |
| store | puts a record back to the server's version when the write is refused | keep | only owner | | rollback on 422 |
| store | keeps a page out of the trash when it was published from another device before the trash flushed | keep | data-loss | | trash refused |
| store | publishes a page with the edits still queued on this device | keep | only owner | | publish includes queued edits |
| store | keeps a note edited elsewhere as a conflict copy when this device's edit flushes | keep | data-loss; kills C9 | | conflict copy |
| store | makes no conflict copy for edits that only this device made while offline | keep | only owner | | no spurious copy |
| task_editor | fills fields from the parsed title and saves the cleaned title with the placement | keep | parse result comes from fake_server; asserts client wiring | | parsed fields applied |
| task_editor | parses the title before saving when Enter comes inside the debounce | keep | race | | Enter inside debounce |
| task_editor | keeps a field the person set by hand when the title parses later | keep | data-loss | | manual field wins |
| task_editor | makes the page picked with New only when the task saves | keep | only owner | | no orphan page |
| task_editor | edits an existing task with its subtasks | keep | only owner | | subtask edit |
| task_editor | asks before deleting and resolves once the task is gone | keep | destructive confirm | | delete confirm |
| task_filters | hides done tasks by default and shows them on request | keep | only owner | | status filter |
| task_filters | filters by tag, project, priority and date range | keep | only owner | | filter fields |
| task_filters | searches title, notes and tags | keep | only owner | | text search |
| task_filters | normalizes unknown values | keep | kills C2 | | bad saved filter repaired |
| task_filters | reports every change with the whole filter and clears | keep | only owner | | FilterBar change/clear |
| task_views | takes the day from the due date, else the scheduled time | keep | only owner | | task day |
| task_views | sorts tasks into skyline columns | keep | only owner | | skyline buckets |
| task_views | sizes work by duration | keep | only owner | | duration sizing |
| task_views | calls a task urgent within two days | keep | kills C7 | | urgency rule |
| task_views | ends the week on Sunday or Saturday | keep | only owner | | week end |
| task_views | names nearby days | keep | partly overlaps format's relative-day test (different function) | | day names |
| task_views | moves a due date, or a scheduled time keeping its clock time | keep | only owner | | planMove |
| task_views | reads and keeps clock times in the workspace timezone | keep | only owner | | timezone |
| task_views | completes on the Done column and reopens when leaving it | keep | only owner | | kanban done |
| task_views | renders every view with every root task and no subtasks | keep | only owner | | views list root tasks |
| task_views | tints tag chips the workspace gave a colour | cut | asserts exact className strings; colour is styling | | |
| task_views | puts tasks in the right kanban and matrix cells | keep | only owner | | cell placement |
| task_views | wires the open and toggle callbacks and marks cards draggable only when moves are allowed | keep | only owner | | callbacks; drag gated |
| task_views | adds a task placed where the click was, in every view | keep | only owner | | add in place |
| task_views | shows the month around the anchor and navigates | keep | only owner | | month view |
| theme | keeps only known tokens with well-formed values | keep | security (CSS injection) | | token sanitising |
| theme | writes one block per scheme, with the system theme following the OS | keep | exact CSS strings; trim when ported | | per-scheme CSS |
| theme | puts the look on the document, with preset CSS between the tokens and custom CSS | keep | only owner | | stylesheet order |
| theme | resolves the system theme from the OS | keep | kills C4 | | activeScheme |
| theme | applies a preset to its own scheme and recognises it afterwards | keep | only owner | | preset match |
| theme | switches preset CSS with the preset and leaves custom CSS alone | keep | data-loss | | custom CSS kept |
| theme | round-trips a theme through its file and rejects other files | keep | only owner | | theme file format |
| today | shows the default cards with a summary of today's tasks | keep | only owner | | default dashboard |
| today | saves cards moved, removed and added in edit mode | keep | only owner | | dashboard edit saved |
| today | falls back to the default cards for a missing or malformed saved dashboard | keep | kills C8 | | normalizeDashboard fallback |
| vault | names files as the server's export does and fills in frontmatter | keep | cross-implementation (server export) | | file naming + frontmatter |
| vault | mirrors notes, tasks and workspace settings into the folder | keep | only owner | | mirror out |
| vault | sends a note edited in the folder to the server and keeps a new one | keep | only owner | | mirror in; idle run writes nothing |
| vault | takes edits to the task lists in the folder instead of overwriting them | keep | data-loss | | task file edits taken in |
| vault | applies an edited sections.json to the sections | keep | only owner | | sections.json in |
| vault | removes the file of a page that is gone | keep | only owner | | deletion mirrored |
| vault | adopts a folder that already has notes without overwriting or moving them | keep | data-loss | | safe adopt |
| vault | gives each workspace its own folder | keep | isolation | | per-workspace folder |
| vault | keeps a note made in the folder while offline under the id the server gives it | keep | only owner | | offline id mapping |
| views_screen | saves the global filter as a preference and applies it to the main tab | keep | only owner | | global filter pref |
| views_screen | keeps a local filter to its own screen | keep | only owner | | local filter scope |
| workspace | lays leaves out as nested splits and follows the open note | keep | grid strings coupled; trim when ported | | nested splits; widgets follow note |
| workspace | keeps a divider drag when an earlier save lands mid-drag | keep | race | | drag survives save |
| workspace | switches a widget tab without remounting the other panes | keep | only owner | | no remount |
| workspace | keeps the layout as a preference when a widget is removed | keep | only owner | | layout saved |
| workspace | opens, switches and closes tabs, reporting each change | keep | only owner | | tabs |
| workspace | saves a local tab's filter and view in the layout | keep | only owner | | tab state saved |
| workspace | opens the saved active tab when launched without a route | keep | only owner | | restore active tab (lifecycle A) |
| workspace | opens the other workspace's saved active tab after a switch and saves nothing into it | keep | isolation | | no cross-workspace save |
| workspace | splits on a body drop and stacks as a tab on a header drop | keep | only owner | | drop targets |
| workspace | refuses drops that change nothing and reorders within a leaf's tab row | keep | only owner | | no-op drop, reorder |
| workspace | tiles or stacks a sidebar entry as a screen widget and opens it as a tab | keep | only owner | | sidebar → widget |
| workspace | opens projects and filtered lists as task lists and routines as routine widgets | keep | only owner | | widget kinds |
| workspace | docks a widget to a screen edge with Shift+arrows | keep | keyboard | | Shift+arrow dock |
| workspace | adds a widget from the tray with a click | keep | only owner | | tray add |
| workspace | opens the saved active tab when the layout is already synced | keep | distinct lifecycle order from the launch case | | restore active tab (lifecycle B) |

## Kept tests by behaviour

This section groups the kept tests for the behaviour spec.

- Groups marked **contract** are HTTP-level tests that the Phase 5 contract suite has to reproduce against the Rust backend, request for request.
- Groups marked **server rules** are model tests whose rules the Rust backend must keep. Their cases become Rust unit tests.
- Groups marked **client** describe behaviour the Slint client must keep.

### Server

1. **Authentication and sessions (contract).**
   - Tests:
     - all of `sign_in_flow_test.rb`;
     - all of `github_sign_in_test.rb`;
     - `api_onboarding_test.rb`, the native GitHub tests;
     - `api_test.rb`: "requests without a token are refused", "native clients sign in with an emailed code…", "an existing user signing in from a phone…", "the server tells clients which sign-in methods it offers", "a browser session works for the api too";
     - `app_controller_test.rb`.
   - Server rules: `auth_models_test.rb` (address normalisation, magic link expiry, session expiry).
2. **Token scopes and tenant isolation (contract).**
   - Tests:
     - all of `api_scopes_test.rb`;
     - `api_test.rb`: "the api scopes by the chosen workspace…", "an invited member joins…", "only the owner deletes a workspace…";
     - the isolation tests in `mcp_test.rb`, `ai_*_test.rb` and `api_extension_records_test.rb`.
   - Server rules: `tenant_isolation_test.rb`, and `vault_test.rb` "export is scoped to the account".
3. **End-to-end encryption (contract).**
   - Tests: all of `end_to_end_collections_test.rb`, and the encryption tests in `api_extension_records_test.rb`.
   - Cross-language vectors: `collection_crypto_test.rb`, which is shared with the client and the Rust keys code.
4. **Tasks, projects, routines, focus, calendar and today (contract).**
   - Tests: the `api_test.rb` routes for tasks, captures, parse, projects, routines, focus, calendar, today (after its fix), notifications, search and report.
   - Server rules: `task_test.rb`, `routine_test.rb`, `planner_test.rb`, `capture_test.rb`, `account_preferences_test.rb`.
5. **Pages, the workspace folder and publishing (contract).**
   - Tests:
     - `api_test.rb` pages and daily note;
     - `api_settings_data_test.rb` import and export;
     - all of `publishing_test.rb`.
   - Server rules: `page_test.rb`, `vault_test.rb`.
6. **Settings (contract).**
   - Tests:
     - all of `api_settings_test.rb`;
     - `api_settings_data_test.rb` tags, ask key and connections;
     - `api_test.rb` "me…" and "a native client updates any preference";
     - the change feed tests.
7. **AI (contract).**
   - Tests:
     - all of `ai_providers_test.rb`, `ai_runs_test.rb` and `ai_servers_test.rb`;
     - `api_test.rb` "ask answers from the pages…".
   - Server rules:
     - `ai/executor_test.rb` (apply and undo);
     - `web_search_provider_test.rb`;
     - `note_query_test.rb` (the request to the model and the rejected-key message).
8. **MCP (contract).** All of `mcp_test.rb`.
9. **Extensions (contract).**
   - Tests: all of `api_extension_records_test.rb`.
   - Generated references: `extension_docs_test.rb` "the reference is current" and "the client spec names the server's scopes".
10. **Provider integrations (contract, against recorded provider responses).**
    - Tests:
      - all of `todoist_test.rb`, `slack_test.rb` and `google_calendar_test.rb`;
      - `webhook_test.rb` "task writes dispatch…" and "deliveries are signed…" (after its fix).
11. **API reference.** `api_docs_test.rb`. In Rust this becomes a check that the frozen API v1 reference and the router agree.
12. **Public site (contract).** `site_test.rb` (after its fixes) and `sign_in_flow_test.rb` "public screens respond".

### Client

13. **Sign-in, onboarding and server probe.** `app` (sign-in and onboarding tests) and `store` (probe, sign-in, 401 handling, sign-out).
14. **Sync, offline outbox and conflicts.** The sync, offline and data-loss tests in `store`, plus `pages` "keeps an edit still on its timer…".
15. **Device keys and encrypted collections.** `account_keys`, `collection_crypto`, and the key and encryption tests in `extensions`.
16. **Extensions host and sandbox.** The manifest, scope, sandbox, sanitiser, lifecycle and community extension tests in `extensions`.
17. **Editor and Markdown round trip.** `editor`, `markdown`, `pages` (frontmatter, mode switch, links).
18. **Workspace layout, tabs and tiles.** `layout`, `workspace`, `responsive`, `fuzz`, `menus`.
19. **Tasks, calendar, today, routines and focus screens.** `task_views`, `task_filters`, `task_editor`, `views_screen`, `calendar`, `today`, `routines`, `focus`, `format`.
20. **Workspace folder mirror.** `vault`.
21. **Settings, theme, palette and AI panel.** `settings`, `settings_sections`, `shared_fields`, `theme`, `palette`, `ai`, `notifications`.

## Open questions and follow-ups

1. Should the six **keep (fix)** items be fixed in the current suite now, or only when they are ported?
2. Do the public site and docs tests (`site_test.rb`) carry over to the Rust backend, or does the public site move elsewhere?
3. Should the client suite's 3 unhandled errors be fixed so that `vitest` exits 0? They need a `ResizeObserver` stub and two `fake_server.js` routes.
4. Should extensions "lists each extension at its manifest's version in the index" move to a repository lint, since it checks only `community/` data?
