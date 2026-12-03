# Server vs client: mechanical route diff (done by the parent)

Method: extracted 163 router paths from `crates/aquamarine-server/src` (`.route("...")`), normalised `{param}`, and compared with every string literal starting with `/` in `clients/app/src`, `clients/extension/*.js` and `community/`.

- Client -> server: every path the client calls exists on the server. Five apparent misses were extraction artefacts (`/settings/tags/{id}` and the `/extensions/aquamarine/encryption/...` routes exist).
- Server -> client: routes no client code names are site, HTML sign-in, OAuth callback, provider webhook (Slack, Todoist, Google), `/mcp`, `/docs`, `/up`, `/version` and published-page routes. All are expected to have no client caller.
  - `/settings/export.json` and `/settings/export.zip` are not called by name; the client uses `GET /settings/export?format=` (`clients/app/src/api.ts:405`), which the server also serves.
  - Passkey sign-in (`POST /session/passkey`, `/session/passkey/options`) is only on the server-rendered web sign-in page (`crates/aquamarine-server/src/routes/sign_in.rs:138`). The client's own gate (`clients/app/src/screens/gate.tsx`) has no passkey sign-in, so the desktop app cannot sign in with a passkey unless it goes through the browser.
- MCP: tools exist for notes, tasks, events (calendar) and routines (`crates/aquamarine-server/src/routes/ai/endpoint.rs`). STATUS.md lists "notes, tasks, routines and search" and leaves out events. A unit test (`the_docs_reference_matches_the_served_tools`, endpoint.rs:1008) keeps `reference.json` in step with the served tools.
- Housekeeping: `.claude/worktrees/` holds about 90 leftover worktrees, each with a full copy of the source.
