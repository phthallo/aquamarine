# REST API

The JSON API that the web app, desktop app and browser extension use. A token can do anything they can.

## Requests

Send JSON to `{origin}/api/v1` and read JSON back. Every request after sign-in carries a token:

```
curl {origin}/api/v1/tasks \
  -H "Authorization: Bearer <token>" \
  -H "X-Aquamarine-Account: <workspace id>"
```

Make a token in the app under Settings → Sign-in and devices → Apps and tokens, or with `POST /settings/devices`. Native clients get one from the sign-in endpoints below. `X-Aquamarine-Account` (or an `account_id` parameter) picks the workspace. You can leave it out when the person has one workspace or the token is scoped, because a scoped token only works in the workspace it was made in.

Clients that keep a local copy read `GET /changes?since=<cursor>` to catch up with what changed elsewhere, and can hold `GET /live` open to learn when to read it again.

## Scopes

A token made without a scope list can do everything its owner can. A token with a list is refused anything outside it. GET requests need the read scope of their family, and other methods need the write scope. A `suggest:` scope works only with MCP tools: a REST request can't wait for the person, so it answers `403` with the code `suggest_only`, and nothing changes.

{{scopes}}

Each endpoint below lists what a scoped token needs. "Full token" means scoped tokens are refused.

## Errors

Errors answer `{ "error": "…" }` with these statuses:

| Status | Meaning |
| --- | --- |
| `401` | No token, or one that has been signed out. |
| `403` | The token lacks a scope (the body lists them under `scopes`), the profile is not set up, or the workspace is not the caller's. |
| `404` | No such record in this workspace. |
| `409` | The action needs confirmation, such as taking a published page down. The body says what would be affected. Repeat the request with the flag it names. |
| `422` | The record did not validate. `error` holds the messages. |
| `429` | Too many sign-in attempts. Try again in a few minutes. |

{{endpoints}}
