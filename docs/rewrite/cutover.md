# Cutover runbook: Rails to the Rust server

This swaps the Rails app for `crates/aquamarine-server` in one step. There is
no shared session, no reverse-proxy split and no data migration. The
Rust server owns the schema. Its first migration is a baseline equal to the
final Rails schema, and its second adds two queue tables.

Steps marked **needs the owner's OK** must not run without it.

Production is a Coolify app named `aquamarine` on a shared server. It builds
the root `Dockerfile` (Rails, Thruster in front of Puma, entrypoint runs
`bin/rails db:prepare`) from `main`. The health check is `GET /up` on port 80.
The production server never compiles the Rust image. `.github/workflows/image.yml`
builds `docker/server.Dockerfile` and pushes it to ghcr.io, and Coolify pulls
it. Where this runbook says "stop" or "start", use Coolify.

## 1. Before

### Back up the database

Rails uses three databases in production (`config/database.yml`):
`aquamarine_production` (primary), `aquamarine_production_cache` and
`aquamarine_production_queue`. The Rust server reads and writes only the
primary one.

1. Dump `aquamarine_production` with `pg_dump` and keep the file off the
   database host.
2. Dump `aquamarine_production_queue` too. Jobs still pending in Solid Queue
   are not carried over, and the dump is the only record of them.
3. Check that the dump restores into a scratch database before going on.

### Environment for the Rust server

Set these as real environment variables. Never commit values.

Required in production:

| Variable | What reads it |
| --- | --- |
| `AQUAMARINE_ENV` | Set to `production`. Rust's counterpart of `RAILS_ENV` (`site.rs`). Unset means `development`, which turns on the fixed fallback keys. |
| `DATABASE_URL` | Server start (`lib.rs`). When unset, the server builds it from Rails' `AQUAMARINE_DATABASE_HOST`, `_USER`, `_PASSWORD`, `_PORT` (default 5432) and `_NAME` (default `aquamarine_production`), so Coolify needs no new variable. Must point at `aquamarine_production`, not at the queue or cache database. |
| `SECRET_KEY_BASE` | Browser cookies and OAuth start tokens (`verifier.rs`). Must be the same value Rails uses, or every session cookie stops working. The server refuses to start in production without it. |
| `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` | At-rest column encryption (`at_rest.rs`). Must equal Rails' value. |
| `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT` | Same. Must equal Rails' value. |
| `AQUAMARINE_HOST` | Links in mail, OAuth redirect URIs, the passkey relying party id (`site.rs`). Same value as Rails. |
| `AQUAMARINE_SMTP_ADDRESS` | Mail sender (`mailer.rs`). Production with no address drops mail with a warning. |
| `AQUAMARINE_SMTP_PORT` | Default 587. |
| `AQUAMARINE_SMTP_USER` | Optional. When set, the server logs in with PLAIN auth. |
| `AQUAMARINE_SMTP_PASSWORD` | Used only when the user is set. |

A wrong `SECRET_KEY_BASE` logs everyone out. A wrong encryption key or salt
is worse: the server cannot read any encrypted column, such as extension
record data and the stored Ask key. Compare the values with what Rails runs
with before the switch.
Optional, with the default when unset:

| Variable | What reads it |
| --- | --- |
| `AQUAMARINE_BIND` | Listen address (`lib.rs`). Default `127.0.0.1:3000`. The image sets `0.0.0.0:80`. |
| `AQUAMARINE_DB_POOL` | Pool size. Default 5. |
| `AQUAMARINE_LOG` | A log level, optionally with `target=level` overrides (`info,tower_http=debug`). Default `info`. |
| `AQUAMARINE_SCHEME`, `AQUAMARINE_PORT` | Public origin (`site.rs`). In production the defaults are `https` and no port. |
| `AQUAMARINE_MAIL_FROM` | The From address. Default `Aquamarine <no-reply@AQUAMARINE_HOST>`. |
| `AQUAMARINE_WEB_DIST` | Where the client build (`/:account/app` and `/client/*`) is read from. Default `clients/app/dist`, relative to the working directory. The image sets `/app/clients/app/dist`. |
| `AQUAMARINE_COMMUNITY_DIR` | Source of `/extensions/*`. Default `community`. The image sets `/app/community`. |
| `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS` | Lets AI provider, web search, remote MCP server and integration URLs use http and reach private or local addresses. Unset means off. A workflow's "Fetch web pages" ignores it. |
| `AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS` | Lets webhooks be saved for and delivered to private or local addresses. Unset means off. Leave it unset in production. Webhooks used to follow `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS`: a deploy that turns that on for a local model no longer lets webhooks reach private addresses, and needs this one as well only if private webhook targets are wanted. The server logs a warning at start while it is on (`outbound.rs`, `webhook_private_hosts_allowed`). |
| `AQUAMARINE_<PROVIDER>_CLIENT_ID`, `_CLIENT_SECRET`, `_SIGNING_SECRET` | Slack, Google Calendar and Todoist OAuth (`routes/connections.rs`). Names are in `.env.example`. |
| `AQUAMARINE_GITHUB_CLIENT_ID`, `AQUAMARINE_GITHUB_CLIENT_SECRET` | GitHub sign-in (`routes/sessions.rs`). |
| `ANTHROPIC_BASE_URL` | Overrides the Anthropic API base URL (`routes/ai/ask.rs`). |
| `AQUAMARINE_S3_BUCKET` | Keeps note attachments in this S3-compatible bucket (`files.rs`). When unset, they go to `AQUAMARINE_FILES_DIR` on local disk. Set it in production: the image's directory is lost on every redeploy unless a volume is mounted there. |
| `AQUAMARINE_S3_ENDPOINT` | The bucket's server, such as `http://minio:9000` for MinIO. Unset means AWS. Requests are path-style; plain `http://` is allowed only when the endpoint says so. |
| `AQUAMARINE_S3_REGION` | Default `us-east-1`, which MinIO accepts. |
| `AQUAMARINE_S3_ACCESS_KEY_ID`, `AQUAMARINE_S3_SECRET_ACCESS_KEY` | Required when the bucket is set. The key needs get, put, delete and copy on the bucket. |
| `AQUAMARINE_FILES_DIR` | Attachments without S3. Default `storage/files`, relative to the working directory; the image sets `/app/storage/files`. The server makes it at start and refuses to start if it cannot. |
| `AQUAMARINE_ATTACHMENT_MAX_MB` | Largest attachment, in MB. Default 25. |
| `AQUAMARINE_WORKSPACE_FILES_MB` | What one workspace's attachments and extension files may hold together, in MB. Default 5120 (5 GB). |

Copy the provider and GitHub values from the Rails environment. Providers
left blank answer "not set up", as in Rails.

Variables the Rust server does not read:

- `AQUAMARINE_ENCRYPTION_DETERMINISTIC_KEY`. Rails reads it in
  `config/initializers/encryption.rb`. Keep it set for the rollback.
- `RAILS_MASTER_KEY`, `RAILS_LOG_LEVEL`, `JOB_CONCURRENCY`,
  `SOLID_QUEUE_IN_PUMA`, `RAILS_MAX_THREADS`.
- `AQUAMARINE_MAIL_DIR`. It applies outside production only.

### Files the server reads from disk

The server reads these relative to its working directory unless the variable
above moves them:

- `clients/app/dist`, built with `pnpm build` in `clients/app`.
- `community/`.

The server renders published pages itself and does not read
`clients/app/dist`. In the image, both directories are already in place and
`AQUAMARINE_WEB_DIST` and `AQUAMARINE_COMMUNITY_DIR` point at them. Outside
the image, put them in the deployment yourself.

## 2. Schema (needs the owner's OK)

The Rust server has two migrations in `crates/aquamarine-server/migrations/`:

- `20261114110000_create_baseline.sql` (the baseline) equals the primary
  database schema Rails made at its last migration, `20261111210000`: 43
  tables, 97 indexes, 42 foreign keys, 1 check constraint and the `pgcrypto`
  extension. It leaves out Rails' `ar_internal_metadata`, which Rust never
  reads. The Solid Cache and Solid Queue tables are not in the primary
  database (they live in `aquamarine_production_cache` and
  `aquamarine_production_queue`), so they are not in the baseline either.
  `schema_migrations` is created by `migrate.rs` itself, with the definition
  Rails uses.
- `20261114120000_create_queue_jobs.sql` creates `queue_jobs` and
  `queue_recurring_runs` and nothing else.

`migrate.rs` applies them when the server starts, under an advisory lock. It
creates `schema_migrations` with `CREATE TABLE IF NOT EXISTS`, then handles the
baseline in one transaction:

- Version `20261114110000` already recorded: skip.
- Table `accounts` exists (Rails built the database): check that
  `20261111210000` is recorded, then insert only the row `20261114110000` into
  `schema_migrations`. No DDL runs. The log says "schema exists; recorded the
  baseline without running it". If `20261111210000` is missing, the server
  stops with an error that says to run Rails' migrations first, and writes
  nothing.
- Empty database: run the baseline SQL and record the version. The log says
  "created the schema from the baseline".

Then it runs the queue migration if `20261114120000` is not recorded, and
records it.

On the first start against production (`aquamarine_production`, built by
Rails):

1. `schema_migrations` already exists, so `CREATE TABLE IF NOT EXISTS` does
   nothing.
2. `accounts` exists and `20261111210000` is recorded, so the baseline's only
   effect is one `INSERT` of version `20261114110000` into `schema_migrations`.
   The baseline creates, alters, renames or drops no table, column, index or
   constraint.
3. The queue migration creates `queue_jobs` and `queue_recurring_runs`. These
   are two new tables, and no existing table is touched. It records
   `20261114120000`.

Checked on 2026-11-14 against `aquamarine_contract`, which Rails built and
which already had the queue migration: `pg_dump --schema-only` before and
after the start was identical, and `schema_migrations` gained the one row
`20261114110000`. A fresh database the server built dumps the same as that
one except for `ar_internal_metadata`, and the full contract suite passes on
it (227 of 227).

There are two ways to do this step:

- Let the first start of the Rust server in step 3 do it. This needs no
  separate action, but the change happens at the switch.
- Apply it ahead of the switch, to the `aquamarine_production` database
  (not the queue database), in one transaction:
  1. Run
     `INSERT INTO schema_migrations (version) VALUES ('20261114110000')`.
     Run no baseline SQL.
  2. Run the queue SQL file.
  3. Run
     `INSERT INTO schema_migrations (version) VALUES ('20261114120000')`.
  4. Commit.

  After that, the server finds both versions recorded and skips them.

The old `solid_queue_*` tables stay in `aquamarine_production_queue`. Rust
does not read or write them. Drop them later, after the rollback window.

Before the switch, let Rails drain its queue if you can: stop new traffic,
then wait until Solid Queue has no ready or scheduled jobs. Jobs left in
Solid Queue are not run by the Rust server.

## 3. Switch

1. Stop Rails (Puma and Thruster).
2. Stop the Solid Queue worker (`bin/jobs`, or the Puma plugin if
   `SOLID_QUEUE_IN_PUMA` is set).
3. Start `aquamarine-server` with the environment from step 1. There is no
   separate worker. The server
   runs its job runner and recurring scheduler in the same process.
4. Read the log. It should show `listening`. If step 2 left the migrations to
   the server, it should also show "schema exists; recorded the baseline
   without running it" and `applied migrations`. Any line starting with
   "cannot" or a missing-variable error means stop and see step 5.

In production, steps 1 to 3 are the Coolify changes below. Switching the app
to the new image replaces Rails and its worker in one deploy.

### Coolify

The owner does these by hand in the `aquamarine` app.

1. Check that the image workflow pushed `ghcr.io/phthallo/aquamarine:latest`
   for the `main` commit being deployed. Look in the Actions tab or on the
   package page.
2. Set up pull access. The package is private. Either add registry
   credentials for `ghcr.io` on the Coolify server (username is the GitHub
   user, password is a classic personal access token with only
   `read:packages`), or make the package public in its package settings. Paste
   the token only into Coolify.
3. Change the app's build pack from Dockerfile to Docker Image. Set the image
   to `ghcr.io/phthallo/aquamarine` and the tag to `latest`. Use the commit
   sha as the tag to pin a build.
4. Set ports exposed to `80`. The health check stays `GET /up` on port 80.
5. Set the environment variables. The "Environment for the Rust server"
   tables in step 1 say what each one is for.
   - Required: `AQUAMARINE_ENV` (the image already sets `production`),
     `DATABASE_URL` or the `AQUAMARINE_DATABASE_*` parts, `SECRET_KEY_BASE`,
     `AQUAMARINE_ENCRYPTION_PRIMARY_KEY`,
     `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT`, `AQUAMARINE_HOST`,
     `AQUAMARINE_SMTP_ADDRESS`, `AQUAMARINE_SMTP_PORT`,
     `AQUAMARINE_SMTP_USER`, `AQUAMARINE_SMTP_PASSWORD`.
   - Optional: `AQUAMARINE_MAIL_FROM`, the provider OAuth variables,
     `AQUAMARINE_GITHUB_CLIENT_ID` and `AQUAMARINE_GITHUB_CLIENT_SECRET`,
     `ANTHROPIC_BASE_URL`.
   - Attachments: `AQUAMARINE_S3_BUCKET`, `AQUAMARINE_S3_ENDPOINT`,
     `AQUAMARINE_S3_ACCESS_KEY_ID` and `AQUAMARINE_S3_SECRET_ACCESS_KEY` for
     the MinIO service. Without them attachments are written inside the
     container and lost on the next deploy.
   - Coolify's Rails setup already has `AQUAMARINE_DATABASE_HOST`, `_PORT`,
     `_USER` and `_PASSWORD`. With `DATABASE_URL` unset, the server builds
     its URL from them for the primary database `aquamarine_production`.
   - sqlx is built without TLS, so a `DATABASE_URL` must not require it.
     `sslmode=require` fails. Coolify's internal network connection is plain.
   - The image sets `AQUAMARINE_BIND`, `AQUAMARINE_WEB_DIST`,
     `AQUAMARINE_COMMUNITY_DIR` and `AQUAMARINE_FILES_DIR`. Leave them unset
     in Coolify.
   - Keep the Rails-only variables for the rollback.
6. Keep a deploy from mixing two builds. A rolling update leaves the old
   and new container behind the proxy together until Coolify's health check
   passes, and the old one answers 404 for the new build's files.
   - Set the health check start period to 5 seconds. With 60, both
     containers took requests for a minute.
   - Add a sticky cookie to the app's Traefik service in the container
     labels, beside its `loadbalancer.server.port` line:
     `traefik.http.services.<service>.loadbalancer.sticky.cookie=true` and
     `traefik.http.services.<service>.loadbalancer.sticky.cookie.secure=true`.
     A browser then gets its page and that page's files from the same
     container.
7. Deploy, then run the checks in step 4.

## 4. Checks after the switch

1. Sign in with the account you normally use.
2. Open `/:account/app`. The client should load. A 503 means
   `AQUAMARINE_WEB_DIST` has no `index.html`.
3. Load one published page. The server renders it itself, so a failure
   points at the server log.
4. Send a test magic-link email: sign out and request an emailed sign-in
   code. It is offered when GitHub sign-in is not set up
   (`.env.example`). Confirm the mail arrives. If it does not, look for
   "mail not sent: AQUAMARINE_SMTP_ADDRESS is not set" or an
   "SMTP delivery failed" line in the log.
5. Confirm one recurring job ran. `routine_reminders` and `sync_connections`
   run every 5 minutes. Wait for the next slot, then read
   `SELECT task, run_at FROM queue_recurring_runs ORDER BY run_at DESC LIMIT 5`
   and check `queue_jobs` has no row with `failed_at` set.
6. Make one MCP call: `POST /mcp` with a bearer token that has the scopes you
   need, for example a `tools/list` request. `GET` and `DELETE` on `/mcp`
   answer 405 by design.

Also check that an existing encrypted value reads back, such as the AI
settings page showing the saved Ask provider. This confirms the encryption
key and salt.

## 5. Rollback

1. Stop the Rust server. It waits up to 10 seconds for running jobs and
   releases the rest.
2. Start Rails and the Solid Queue worker again with their old environment.
3. Point the proxy back at Rails.

In Coolify, switch the app's build pack back to Dockerfile (the root
`Dockerfile`, branch `main`) and redeploy. Rails' environment variables are
still there.

`queue_jobs` and `queue_recurring_runs` can stay. Rails does not know about
them. The two extra `schema_migrations` rows (`20261114110000` and
`20261114120000`) should be harmless to Rails, which only checks for its own
versions. This was not checked against a Rails run. Jobs sitting in
`queue_jobs` are not run while Rails is back, so webhooks and mail queued after the switch are lost
unless you re-enqueue them. Writes made while the Rust server was live remain
in the database and Rails reads them.

## 6. After

Done in the repository:

1. The Rails files (`app/`, `config/`, `db/`, the Gemfile and the Rails
   Dockerfile) were removed in `bda19194`. `git ls-files app config db Gemfile`
   lists nothing on main, so the rollback in section 5 needs an older commit
   or image, not main.
2. The work is on main. `.github/workflows/image.yml` builds the image from
   main and pushes it to ghcr as `latest`.
3. `clients/app` stays. It is the only client, for the web app and the Tauri
   desktop app. The Rust server renders published pages itself and does not
   read `clients/app/dist`.

### Release notes for later deploys

- Migration `20261209092000` (writers on `changes`) moves every workflow's
  `last_change_id` past the changes written before it. Changes a workflow
  had not read yet at deploy start no run: backlogs that clock conditions,
  the 24-runs-a-day cap or the 5-minute gap held back, and changes that
  waited for a run still running. Nothing replays them.
- The server and the app must ship in the same deploy: an emailed sign-in
  code is accepted only with the `pending` token that `POST /session/code`
  answers, and the server has no path for an app that does not send it.
  The desktop app has no updater, so an installed desktop build cannot sign
  in with an emailed code until it is rebuilt and installed again.
- Back up the database before deploying the workflow and sign-in work.
  There is no rollback to the previous image without restoring that backup:
  migration `20261208210000` moves workflow triggers to `workflow_starts`
  and drops the old columns (`trigger`, `days`, `run_at`, `every_hours`,
  `on_record`, `on_action`, `next_run_at`), which the previous server reads.
- Do not let the old and the new server run at the same time. The old one
  fails on the dropped columns, and the changes it writes carry no writer
  (`changes.writer_id`): the new server starts a full run for a scoped REST
  client's change saved that way, as for the owner's own.
- The new migrations' versions sort before some that main has already
  applied (`20261209100000`, `20261209120000`, `20261209140000`). That is
  expected: the runner checks each version against `schema_migrations` and
  applies every one not recorded, in version order (`migrate.rs`, `run`).
- `AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS` is new: webhooks no longer
  follow `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS`, so a deploy that needs
  webhooks to reach private addresses has to set it (section 1).
- `AQUAMARINE_WORKSPACE_FILES_MB` is new, with a default of 5120 (5 GB) per
  workspace for attachments and extension files together. A workspace
  already over it is refused new files, except a copy of one it already
  holds, until it frees space or the limit is raised.

Still needs the owner's OK, and whether it was done in production is not
known here:

1. Drop the `solid_queue_*` tables and the cache database. The Rust server's
   migrations do not create or read them.

## Known differences from Rails

The full lists are in [server-routes.md](../server-routes.md), under each
unit's "Known differences from Rails" and "Differences from Rails" notes.
Two matter at cutover:

- Webhook deliveries are tokio tasks, so a restart loses pending ones.
- The Rust server applies the outbound-address block list to webhooks
  (`AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS` turns it off), which Rails does not.
