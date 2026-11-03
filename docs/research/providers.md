# Provider integration notes

Checked against the official developer docs on 2026-11-02. Aquamarine implements
what is below; nothing else is assumed about the providers.

## Slack

- Docs: https://docs.slack.dev
- Authorize: `https://slack.com/oauth/v2/authorize` with `scope` (bot) and `user_scope` (user), `redirect_uri`, `state`.
- Token: `POST https://slack.com/api/oauth.v2.access` (code, redirect_uri). Returns bot `access_token` (xoxb), `authed_user.access_token` (xoxp), `team.id`. With token rotation on: `expires_in` 43200 and a rotating `refresh_token` (grant_type=refresh_token). Rotation is off by default and Aquamarine handles both cases.
- Bot scopes used: `chat:write`, `chat:write.public`, `commands`, `reactions:read`, `channels:history`, `channels:read`, `im:history`.
- User scopes used: `reactions:read`.
- Events: `reaction_added`, `reaction_removed`, `message.channels`, `message.im`. URL verification handshake returns the `challenge`. Respond within 3 s; work runs in a job. Retries: 3 (immediate, +1 min, +5 min) with `X-Slack-Retry-Num`.
- Signing: `X-Slack-Signature` = `v0=` + HMAC-SHA256(signing secret, `v0:<X-Slack-Request-Timestamp>:<raw body>`); reject timestamps older than 300 s.
- Rate limits: per method tiers (reactions.list tier 2, 20+/min; conversations.history tier 3, 50+/min for internal apps; 1/min for unlisted distributed apps created after 2025-05-29). 429 carries `Retry-After`.
- Saved-for-later items have no API (`stars.list` is frozen and deprecated). Aquamarine captures a message as a task when the user reacts with a chosen emoji (default `:white_check_mark:`), or via the `/aquamarine` slash command.
- Ruby: `slack-ruby-client` 3.x. Request verification with `Slack::Events::Request#verify!`.
- Tooling: create the app at https://api.slack.com/apps. Installing on the developer's own workspace needs no review. The free Slack Developer Program provides sandbox workspaces.

## Google Calendar

- Docs: https://developers.google.com/workspace/calendar/api
- Authorize: `https://accounts.google.com/o/oauth2/v2/auth` with `access_type=offline`, `prompt=consent`, `include_granted_scopes=true`, `state`, PKCE S256.
- Token: `https://oauth2.googleapis.com/token`; revoke `https://oauth2.googleapis.com/revoke`. Access tokens last 1 h; the refresh token arrives on first consent. In Testing status refresh tokens expire after 7 days.
- Scope: `https://www.googleapis.com/auth/calendar.events` (sensitive, verification for production but no CASA assessment).
- Incremental sync: `GET /calendars/primary/events` with `syncToken`; full sync pages with `nextPageToken` and the last page carries `nextSyncToken`. `singleEvents=true` constant across syncs. HTTP 410 means the token expired: clear and resync.
- Push: `POST /calendars/primary/events/watch` `{id, type: "web_hook", address, token}`; response has `resourceId` and `expiration` (ms). Max TTL 7 days, renew with a new id and `POST /channels/stop` the old one. Notifications have an empty body and headers `X-Goog-Channel-ID`, `X-Goog-Channel-Token`, `X-Goog-Resource-ID`, `X-Goog-Resource-State` (`sync` | `exists` | `not_exists`), `X-Goog-Message-Number`. No signature: match channel id and token to the stored connection. Only 5xx responses are retried.
- Rate limits: 10,000 queries/min/project, 600/min/user. 403/429 `rateLimitExceeded` with exponential backoff.
- Ruby: `google-apis-calendar_v3` 0.58+, `googleauth` for `Signet::OAuth2::Client`.
- Tooling: Cloud console project, enable Calendar API, External consent screen in Testing with up to 100 test users.

## Todoist

- Docs: https://developer.todoist.com/api/v1/ (API v1 replaced REST v2 and Sync v9 on 2026-02-10).
- Authorize: `https://app.todoist.com/oauth/authorize` (scope comma-separated, state, PKCE optional for confidential clients).
- Token: `POST https://api.todoist.com/oauth/access_token` (client_id, client_secret, code; `grant_type=refresh_token` to refresh). New apps: 1 h access tokens, rotating refresh tokens. Revoke: `POST /api/v1/revoke`.
- Scopes: `data:read_write,data:delete,project:delete`.
- Sync: `POST https://api.todoist.com/api/v1/sync` with `sync_token` (`*` for full), `resource_types` (`["items","projects"]`), `commands` (max 100, each `{type, uuid, temp_id, args}`). Response: `sync_token`, `items`, `projects`, `sync_status`, `temp_id_mapping`, `full_sync`.
- REST: base `https://api.todoist.com/api/v1`, `GET/POST /tasks`, `POST /tasks/{id}`, `DELETE /tasks/{id}`, `POST /tasks/{id}/close|reopen`, `GET/POST /projects`. IDs are opaque strings.
- Webhooks: configured per app, fire only for users who completed OAuth. JSON body `{event_name, user_id, event_data, triggered_at}`; headers `X-Todoist-Hmac-SHA256` = base64(HMAC-SHA256(client_secret, raw body)), `X-Todoist-Delivery-ID` for idempotency. Retry after 15 min, 3 attempts; delivery can be late or lost, so a webhook only triggers an incremental sync.
- Rate limits: 1000 partial syncs and 100 full syncs per user per 15 min; errors carry `error_extra.retry_after`.
- Ruby: no official SDK (official SDKs are Python and TypeScript). Aquamarine uses Faraday against the paths above.
- Tooling: App Management Console; no review for any scope. A personal API token works for every endpoint except webhooks.
