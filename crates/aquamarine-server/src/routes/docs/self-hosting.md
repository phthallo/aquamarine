# Self-hosting

Run Aquamarine on your own server with Docker Compose: the server image and a Postgres database.

{{tabs}}

{{md}}
> **Agents:** before you run anything, read "What to ask the person" and "Don't", and ask the person every question in the first list. Then run the steps under "Install" in order. Each step is one command followed by a check. If a check fails, stop and tell the person what it printed.
{{/md}}

## Requirements

- Linux on a 64-bit Intel or AMD processor, because the image is built for `linux/amd64` only. Check: `uname -m` prints `x86_64`.
- Docker Engine 24 or later with the Compose v2 plugin. Check: `docker version --format '{{.Server.Version}}'` prints 24 or later, and `docker compose version` prints `v2` or later. Install it from https://docs.docker.com/engine/install/ if it's missing. If your user isn't in the `docker` group, put `sudo` before each `docker` command below.
- 1 GB of RAM for the server and the database, or 2 GB with the optional [search by meaning](#search-by-meaning). Check: `free -m` shows a total of 900 or more, or 1800 or more.
- A domain whose DNS `A` or `AAAA` record points at this server. Check: `getent hosts notes.example.com` prints the server's public address.
- A reverse proxy on the same machine that serves the domain over HTTPS, such as Caddy 2.6 or later, with ports 80 and 443 open. Passkeys and GitHub sign-in need HTTPS.
- A way to sign in: a GitHub OAuth app, a Google OAuth client, or an SMTP server for emailed codes. See [Sign-in](#sign-in).

## What to ask the person

Ask for these before you start. Don't guess them or make up placeholder values.

1. The domain, such as `notes.example.com`.
2. The sign-in methods: GitHub, Google, emailed codes, or more than one.
3. For GitHub or Google, the client ID and client secret of an OAuth app or client they created with the settings under [Sign-in](#sign-in). It belongs to their GitHub or Google account, so they have to create it.
4. For emailed codes, the SMTP server's address and port, its user name and password if it needs them, and the address to send from if it isn't `no-reply@` the domain.
5. Whether you may install Docker and Caddy, and run commands with `sudo`, if they aren't there yet.
6. Whether another reverse proxy, such as nginx, already serves sites on this server, and whether you may add a site to its config.
7. Whether a firewall in front of the server, such as a cloud provider's, lets in ports 80 and 443. You can see a firewall on the server itself, but not one in front of it.

You can check the rest yourself with the checks under [Requirements](#requirements).

## Don't

- Don't run `init` a second time for the same server, and don't replace the keys in `aquamarine.env`. New keys make the stored data unreadable.
- Don't delete the `db` or `files` volumes. They hold every note and attachment, and `docker compose down -v` deletes them.
- Don't delete `aquamarine.env`, and keep a backup of it somewhere other than this server. It holds the encryption keys and the database password.
- Don't change a proxy config that serves other sites without asking the person first.

## Sign-in

Set up at least one way to create an account before step 2:

- **GitHub**: create an OAuth app at https://github.com/settings/developers with homepage URL `https://notes.example.com`, callback URL `https://notes.example.com/session/github` and Device Flow on. Pass its client ID and secret to `init` with `--github-client-id` and `--github-client-secret`.
- **Google**: in a Google Cloud project used only for sign-in, set up the OAuth consent screen with user type External and only the `openid`, `userinfo.email` and `userinfo.profile` scopes, and publish it to "In production". Then create an OAuth client of type "Web application" with the redirect URI `https://notes.example.com/session/google`. Google sends people back only to that exact address, so it must use the domain in `AQUAMARINE_HOST`. Pass the client ID and secret to `init` with `--google-client-id` and `--google-client-secret`, or add them to `aquamarine.env` as `AQUAMARINE_GOOGLE_CLIENT_ID` and `AQUAMARINE_GOOGLE_CLIENT_SECRET`. A Google sign-in joins an existing account with the same address only when the address is a Gmail or Google Workspace address. Anyone else signs in with an emailed code first, then connects Google in Settings. The sign-in page and the apps have no Google button yet, so set up GitHub or emailed codes as well.
- **Emailed codes**: pass your SMTP server to `init` with `--smtp-address`, and `--smtp-port` (default 587, STARTTLS), `--smtp-user` and `--smtp-password` if it needs them. Mail is sent from `no-reply@` your domain. To send from another address, add a line such as `AQUAMARINE_MAIL_FROM="Aquamarine <mail@example.org>"` to `aquamarine.env` after step 2.

Passkeys can be added after the first sign-in.

## Install

Run every step in one new, empty directory, such as `~/aquamarine`. Replace `notes.example.com` with the domain.

### 1. Download the compose file

```sh
curl -fsSLO https://raw.githubusercontent.com/phthallo/aquamarine/main/docker/compose.yml
```

Check: `grep -c image: compose.yml` prints `3`. The third image is for the optional [search by meaning](#search-by-meaning) and isn't downloaded unless you turn that on.

### 2. Write the settings file

Skip this step if `aquamarine.env` already exists. Run one of these commands, with the sign-in method the person chose. To offer more than one method, pass each set of flags to one command.

GitHub:

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/out" ghcr.io/phthallo/aquamarine:latest aquamarine-server init --host https://notes.example.com --github-client-id '<client id>' --github-client-secret '<client secret>'
```

Google:

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/out" ghcr.io/phthallo/aquamarine:latest aquamarine-server init --host https://notes.example.com --google-client-id '<client id>' --google-client-secret '<client secret>'
```

Emailed codes:

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/out" ghcr.io/phthallo/aquamarine:latest aquamarine-server init --host https://notes.example.com --smtp-address smtp.example.com --smtp-port 587 --smtp-user '<user>' --smtp-password '<password>'
```

This writes `aquamarine.env` into the current directory, which the command mounts at `/out`, where `init` writes by default. The file holds new encryption keys, a database password and the sign-in settings, and only its owner can read it. Values can't contain a single quote or a line break. If the file already exists, `init` exits with status 1 and leaves it unchanged. `init` saves the domain from `--host` without the `https://`.

Check: `grep AQUAMARINE_HOST aquamarine.env` prints `AQUAMARINE_HOST=notes.example.com`.

### 3. Start the server

```sh
docker compose up -d
```

The server applies its database migrations on start and runs background jobs in the same process.

Check: within two minutes, `docker compose ps` shows `aquamarine` as `healthy`. Run it again until it does. Then `curl -fsS http://127.0.0.1:8080/up` succeeds. If it doesn't turn healthy, `docker compose logs aquamarine` shows why.

### 4. Point the reverse proxy at it

The compose file publishes plain HTTP on `127.0.0.1:8080` only. If the server has no reverse proxy yet, install Caddy from https://caddyserver.com/docs/install. It gets the HTTPS certificate on its own. Add this site to `/etc/caddy/Caddyfile`. On a new Caddy install, replace the file's contents with it:

```
notes.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

Then reload Caddy:

```sh
sudo systemctl reload caddy
```

With another proxy, forward the domain to `http://127.0.0.1:8080` and pass the `Host`, `X-Forwarded-For` and `X-Forwarded-Proto` headers. Caddy passes them without extra config.

Keep the proxy's access log short, and never log request bodies. A crash report's log line carries the sender's IP and time, which the server itself never stores.

Check: `curl -fsS https://notes.example.com/up` succeeds. Caddy can take a minute to get the certificate, so try again for a minute before calling it a failure. `journalctl -u caddy` shows why it failed.

### 5. Check the version

```sh
curl -fsS https://notes.example.com/version
```

Check: it prints JSON with a `version` field.

### 6. Run the server check

```sh
docker compose exec aquamarine aquamarine-server check
```

It checks the settings, the database and its migrations, SMTP when it is set, the server's `/up`, and `/up` at the public address over HTTPS. It prints one line per check, and for each failure a line starting with `Next:` that says what to fix. Secret settings show only as `set` or `missing`, never their values.

Check: it exits with status 0, and its last line says all checks passed. If a check fails, it exits with status 1. Fix the first failure, then run the check again.

### 7. Sign in and connect an MCP client

The person opens `https://notes.example.com` and signs in with the method from step 2. An agent can't do this step for them.

To connect an MCP client, follow [MCP server](/docs/mcp) with the server's MCP URL, `https://notes.example.com/mcp`. Claude Code, for example:

```sh
claude mcp add --transport http aquamarine https://notes.example.com/mcp
```

Check: the client signs in through the browser, and its `tools/list` call returns a list of tools.

## Integrations

Slack, Google Calendar and Todoist each need an OAuth app with redirect URI `https://<host>/integrations/<provider>/callback`. Add its client ID and secret to `aquamarine.env` with the names in [`.env.example`](https://github.com/phthallo/aquamarine/blob/main/.env.example), then run `docker compose up -d`. A provider without credentials shows as not set up.

Members can also connect their own Slack account, which the AI uses. The same Slack app serves them once it has the second redirect URI `https://<host>/integrations/mcp/callback`, the user token scopes in the manifest under **Settings, Integrations, Slack**, and Slack Model Context Protocol (MCP) Server turned on in the app's Agents settings. Without a Slack app on the server, each member makes one from that manifest.

[Gmail](/docs/gmail) is connected by each member as well. For one app that serves everyone, make a Google Cloud project of its own, not the one Google Calendar uses:

1. Enable **Gmail API** and **Gmail MCP API**.
2. Under **Google Auth Platform, Data Access**, add the scopes `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/gmail.compose`.
3. Under **Clients**, create a **Web application** client with **Use this client for an AI-powered agent** selected and the redirect URI `https://<host>/integrations/mcp/callback`.
4. Set `AQUAMARINE_GMAIL_CLIENT_ID` and `AQUAMARINE_GMAIL_CLIENT_SECRET`.

Until Google has verified the app, it shows a warning at sign-in, and at most 100 people can connect. While the app's publishing status is **Testing**, each sign-in ends after 7 days. Without a Gmail app on the server, each member makes one with the steps under **Settings, Integrations, Gmail**.

GitHub is connected by each member too, through a GitHub App. For one app that serves everyone, [register a GitHub App](https://github.com/settings/apps/new). It must be a different app from the one that signs people in to Aquamarine with GitHub:

1. Enter a name, your server's address as the homepage URL and the callback URL `https://<host>/integrations/mcp/callback`.
2. Leave **Expire user authorization tokens** on. Under **Webhook**, turn **Active** off.
3. Under **Repository permissions**, set **Contents** to **Read-only**, and **Issues** and **Pull requests** to **Read and write**.
4. Under **Where can this GitHub App be installed?**, select **Any account**. With **Only on this account**, the app reaches only that account's repositories.
5. Create the app, copy its client ID and generate a client secret.
6. Set `AQUAMARINE_GITHUB_APP_CLIENT_ID` and `AQUAMARINE_GITHUB_APP_CLIENT_SECRET`. Also set `AQUAMARINE_GITHUB_APP_SLUG` to the last part of the app's public address, `https://github.com/apps/<slug>`, and Aquamarine links members to the page where they install it. Without it, you have to give them that address yourself.

Each member installs the app on the repositories the AI may use. For an organisation's repositories, one of its owners may have to approve the app first. Without a GitHub App on the server, each member makes one with the steps under **Settings, Integrations, GitHub**.

## Push notifications

The server can send reminders, digests and reviews to a person's devices through the push service of their browser or phone. It's off by default. To turn it on, make a private key:

```sh
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

Add the key to `aquamarine.env` with an address where push services can reach you, starting with `mailto:` or `https://`. Then run `docker compose up -d`:

```sh
AQUAMARINE_VAPID_PRIVATE_KEY=<the key>
AQUAMARINE_VAPID_SUBJECT=mailto:you@example.org
```

Keep the same key. With a new one, devices get no notifications until they subscribe again. The server must be able to make HTTPS requests to the internet.

Check: `docker compose logs aquamarine | grep "push notifications are off"` prints nothing. If it prints a line, the line says which value is wrong.

## Search by meaning

With this, the assistant and MCP clients also find notes that say the same in other words. The Search screen doesn't change. A small model in a container of its own turns the notes and canvases of the workspaces you list into vectors, lists of numbers that are close together when texts mean something similar. It does the same with the query of each search by the assistant or an MCP client. If the container is down or slow, they search by words only. It's off by default.

It needs 2 GB of RAM in all. The container can't reach the internet, and the server sends it notes over a network that only the two share. The first run over many notes takes hours and uses up to one processor.

Vectors are stored in the database. They have no text, but someone who has them can guess what a note is about. A workspace with end-to-end encrypted notes is left out, and turning on encryption deletes its vectors.

Find the ids of the workspaces:

```sh
docker compose exec db psql -U aquamarine -d aquamarine_production -c 'SELECT id, name FROM accounts'
```

Add these lines to `aquamarine.env`, with the ids separated by commas:

```sh
AQUAMARINE_MEANING_URL=http://meaning
AQUAMARINE_MEANING_WORKSPACES=<id>,<id>
```

Then add the line `COMPOSE_PROFILES=meaning` to a file named `.env` beside `compose.yml`, and start the container:

```sh
docker compose up -d
```

Check: `docker compose ps` shows `meaning` as `healthy` within two minutes. A few minutes later, `docker compose logs aquamarine | grep "search by meaning"` prints nothing, or its last line says that indexing goes on.

To turn it off, remove the ids from `aquamarine.env` and the line from `.env`, then run:

```sh
docker compose rm -sf meaning && docker compose up -d
```

Soon after the server starts, it deletes the vectors of workspaces that aren't listed.

## Server stats

To see sign-ups, active people and crash reports for the server, add the person's sign-in email to `aquamarine.env`, comma-separated for more than one, then run `docker compose up -d`:

```sh
AQUAMARINE_OPERATOR_EMAILS=you@example.org
```

Check: after the app is reloaded, Settings › About shows a "Server stats" row. Crash reports arrive only from people who turned them on.

The same people get a notification in Aquamarine when a recurring job of the server, such as the daily clean-up, stops working, and another when it works again. Without an address here, only the server's log says so. No notification comes while the server or its database is down, so watch `/up` from another machine too.

The homepage can take email addresses from people who want to hear when your server launches. It's off by default. To turn it on, open Server stats and switch on "Notify me form on the homepage" under Launch list. No restart is needed.

Check: the homepage shows a "Notify me" form, and the Launch list group counts the addresses left in it. Export CSV still works after you turn the form off. Nothing is mailed to the addresses; send to them from the exported file.

## Upgrading

Take a backup first, as under [Backups](#backups). Then, in the directory with `compose.yml`:

```sh
docker compose pull && docker compose up -d
```

The server applies new migrations when it starts. Going back to an older version after that isn't supported, so restore the backup instead.

Check: `curl -fsS https://notes.example.com/version` prints the new version, and `docker compose exec aquamarine aquamarine-server check` passes.

## Backups

A backup has three parts: the database, the attachments and `aquamarine.env`. Keep it somewhere other than this server. The database and attachments are useless without the keys in `aquamarine.env`.

```sh
docker compose exec -T db pg_dump -U aquamarine -Fc --no-unlogged-table-data aquamarine_production >aquamarine-db.dump
docker compose exec -T aquamarine tar -czf - -C /app/storage . >aquamarine-files.tar.gz
cp aquamarine.env aquamarine.env.backup
```

`--no-unlogged-table-data` leaves out the vectors for [search by meaning](#search-by-meaning), which the server makes again from the notes.

Check: `ls -l aquamarine-db.dump aquamarine-files.tar.gz` shows two files larger than zero bytes.

To restore onto a new server, put `compose.yml` and the backed-up `aquamarine.env` in a new directory, start only the database, load the dump, then start the server:

```sh
docker compose up -d db
docker compose exec -T db pg_restore -U aquamarine -d aquamarine_production --clean --if-exists <aquamarine-db.dump
docker compose up -d aquamarine
docker compose exec -T aquamarine tar -xzf - -C /app/storage <aquamarine-files.tar.gz
```

Check: `docker compose exec aquamarine aquamarine-server check` passes, and the notes open after signing in.

With S3 storage (`AQUAMARINE_S3_BUCKET`), attachments are in the bucket, not in `/app/storage`. Back the bucket up with your provider's tools.

## Without compose

To use a Postgres 16 or 17 server you already run, write the settings file as in step 2, then change the `AQUAMARINE_DATABASE_*` lines in it to your server's host, port, user, password and database name. Create the database and its user first. Then run:

```sh
docker run -d --name aquamarine --restart unless-stopped --env-file aquamarine.env -p 127.0.0.1:8080:80 -v aquamarine-files:/app/storage ghcr.io/phthallo/aquamarine:latest
```

`docker run --env-file` keeps quotes as part of a value, so remove any single quotes `init` put around a password.

Run the server check from step 6 with `docker exec aquamarine aquamarine-server check`.

## Without Docker

You need a Postgres 16 or 17 server, with a database and a user for Aquamarine. Each release has a Linux server binary, a build of the web app and the community extension index. Download all three into the same directory:

```sh
curl -fsSLo aquamarine-server {origin}/download/aquamarine-server-linux-x86_64 && chmod +x aquamarine-server
curl -fsSL {origin}/download/aquamarine-web.tar.gz | tar -xz
curl -fsSL {origin}/download/aquamarine-community.tar.gz | tar -xz
```

Check: `ls aquamarine-web/index.html community/index.json` finds both files.

Write the settings with `./aquamarine-server init --host https://notes.example.com --out .` and the sign-in flags from step 2, then change the `AQUAMARINE_DATABASE_*` lines to your Postgres server's. Start the server with those settings:

```sh
set -a && . ./aquamarine.env && set +a && AQUAMARINE_ENV=production AQUAMARINE_BIND=127.0.0.1:8080 AQUAMARINE_WEB_DIST="$PWD/aquamarine-web" AQUAMARINE_COMMUNITY_DIR="$PWD/community" ./aquamarine-server
```

Check: `curl -fsS http://127.0.0.1:8080/up` succeeds. Then set up the reverse proxy as in step 4, and run the server check from step 6 with the same settings:

```sh
set -a && . ./aquamarine.env && set +a && AQUAMARINE_ENV=production AQUAMARINE_BIND=127.0.0.1:8080 ./aquamarine-server check
```

Download the three files from the same release, and update them together. `SHA256SUMS` in the release lists their checksums.
