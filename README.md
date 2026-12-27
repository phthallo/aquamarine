# Aquamarine

<p align="center">
  <img src="docs/images/hero.png" width="100%" alt="Aquamarine: a second brain on your own server. The Today screen shows a timeline of the day, the task to do now and today's note.">
</p>

Aquamarine is a workspace for tasks, notes, calendar and routines. It is open
source and runs on your own server. It is in beta and under active
development.

<p align="center">
  <img src="docs/images/calendar.png" width="100%" alt="The week calendar in the dark theme, with events and scheduled tasks side by side">
</p>
<p align="center">
  <img src="docs/images/notes.png" width="49%" alt="A note with an outline, a checklist and a link to another note">
  <img src="docs/images/lists.png" width="49%" alt="Lists, with tasks grouped by day and tagged by project">
</p>

- Web app, desktop app and browser extension.
- Self-hosted with one Docker image and Postgres.
- Imports from and exports to Obsidian vaults. Connects to Slack, Google
  Calendar and Todoist.
- AI is optional and off by default.
- For developers: a JSON API, webhooks, an MCP server and
  [extensions](docs/extensions/guide.md).

## Install

Download the Linux desktop app or the browser extension at
https://is.underwhelm.ing/download. The steps for each build, and how to check
a download against `SHA256SUMS`, are in
[/docs/install](https://is.underwhelm.ing/docs/install). To run your own
server, follow [/docs/self-hosting](https://is.underwhelm.ing/docs/self-hosting).
To connect an AI client, see
[/docs/mcp](https://is.underwhelm.ing/docs/mcp). An agent can read
https://is.underwhelm.ing/llms.txt for the docs as Markdown.

## Run it locally

Needs the Rust toolchain in `rust-toolchain.toml` (installed by rustup), Postgres
16 or 17, Node 22 and pnpm.

```
cp .env.example .env
(cd clients/app && pnpm install && pnpm build)
set -a && . ./.env && set +a
export AQUAMARINE_DATABASE_NAME=aquamarine_development AQUAMARINE_MAIL_DIR=/tmp/aquamarine-mail
createdb -h 127.0.0.1 -p 54329 -U aquamarine "$AQUAMARINE_DATABASE_NAME"
cargo run -p aquamarine-server
```

The server listens on `127.0.0.1:3000`. Sign-in codes are written to
`AQUAMARINE_MAIL_DIR`. Settings are environment variables, listed in
`.env.example`.

## Tests

```
cargo fmt --all --check
cargo clippy -p aquamarine-core -p aquamarine-server -p aquamarine-contract --all-targets -- -D warnings
cargo test -p aquamarine-core
cargo test -p aquamarine-server --lib
(cd clients/app && pnpm test && pnpm check)
```

`pnpm test:changed` in `clients/app` runs only the client tests that your
branch affects. The contract suite is set up in `docs/server-routes.md`.
`docs/agent-scenarios.md` tries the AI agent with a real model, by hand.

Add a test only when a defect would lose or expose someone's data, break a
promise that another program relies on, or bring back a bug that reached
people. One test per promise, at the strongest boundary. Wording, layout,
order and styles are checked by looking at the screen.

## Clients

- App (`clients/app`): `pnpm build` for the web app, `pnpm tauri build` for
  the desktop app.
- Extension (`clients/extension`): load the directory unpacked in Firefox or
  Chrome.

## Self-hosting

Run `ghcr.io/phthallo/aquamarine` with a Postgres database. It listens on port
80 and answers `/up`. Set the variables from `.env.example`, plus
`SECRET_KEY_BASE`, `AQUAMARINE_ENCRYPTION_PRIMARY_KEY`,
`AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT` and, for sign-in email,
`AQUAMARINE_SMTP_*`.

## Contributing

Issues and pull requests are welcome. To publish an extension, see
`community/CONTRIBUTING.md`.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
