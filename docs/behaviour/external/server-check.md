# Server check

## Summary

`aquamarine-server check` tells the person running a server, or an agent setting one up, whether the server is ready to use. It reads the same settings as the server, then checks the database, its migrations, SMTP, the server's `/up` and the public address. It prints one line per check and exits with status 1 if any check fails, so a script or agent can stop there. It changes nothing: it doesn't apply migrations, send mail or write files.

Setting up a server is covered in the self-hosting docs (`/docs/self-hosting`), which end with this check and then connecting an MCP client ([MCP server](mcp-server.md)).

## The simple case

After `docker compose up -d`, the agent runs `docker compose exec aquamarine aquamarine-server check`. Twelve lines start with `ok`, the last line reads "All 12 checks passed.", and the command exits with status 0.

## The interaction, event by event

### Starting

The command takes no options. `--help` or `-h` prints the usage and exits with status 0. Any other argument prints "unknown argument: …" with the usage and exits with status 2.

### Each check

Each line starts with `ok`, `FAIL` or `skip`, then the check's name and what it found. A `FAIL` line is followed by a line starting with `Next:` that says what to change.

1. **AQUAMARINE_ENV:** always passes. Outside production it says that missing keys and host use development values, as the server does.
2. **SECRET_KEY_BASE**, **AQUAMARINE_ENCRYPTION_PRIMARY_KEY** and **AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT:** `set` or `missing`. Missing fails in production. The next step says to restore the value from the backup of `aquamarine.env`, or to run `init` only if the server has no data, since new keys make stored data unreadable.
3. **Database settings:** `DATABASE_URL`, or `AQUAMARINE_DATABASE_HOST`, `_USER` and `_PASSWORD`. A missing one fails and is named.
4. **AQUAMARINE_HOST:** shows the host. Missing fails in production.
5. **Sign-in:** lists the methods that are set: GitHub, Google, emailed codes. A client ID without its secret, or a secret without its ID, fails. No method at all fails in production with "no sign-in method is set, so nobody can sign in".
6. **Database:** connects once, with a 10-second limit. If the settings are incomplete, this line and the next are skipped.
7. **Migrations:** compares the migrations the database has run with the ones this server has. Some not run fails ("3 of 87 have not run"), and the next step is to start the server, which applies them. Migrations the server doesn't know fail too, since a newer version ran on the database. A database where no migration has run yet counts every migration as not run.
8. **SMTP:** with `AQUAMARINE_SMTP_ADDRESS` set, connects and signs in the way the mailer does, with STARTTLS required unless the address is this machine. Without it, passes with "not set, so emailed sign-in codes are off".
9. **Server:** `GET /up` on `AQUAMARINE_BIND`, with `0.0.0.0` or `::` read as this machine. Anything other than 200 fails.
10. **Public address:** `GET /up` at the server's public address (`AQUAMARINE_SCHEME`, `AQUAMARINE_HOST`, `AQUAMARINE_PORT`), with the certificate checked and no redirects followed. A plain-http address fails without a request, because passkeys and GitHub sign-in need HTTPS, unless the host is `localhost`, a `.localhost` name or a loopback address.

### Finishing

With no failures, the last line is "All 12 checks passed." and the status is 0. Otherwise it is "2 checks failed. Fix the first one, then run check again." and the status is 1.

## Modifiers

- **Outside production** (`AQUAMARINE_ENV` unset or not `production`), missing keys, host and sign-in methods pass, as the server starts without them.
- **Docker:** inside the image `AQUAMARINE_BIND` is `0.0.0.0:80`, so the Server line reads `http://127.0.0.1:80/up`. Run the check with `docker compose exec` in the running container. A separate container from `docker compose run` has no server on that address.

## Cancel and interrupt

Every network check gives up after 10 seconds. Ctrl+C stops the command with nothing to undo, since it writes nothing.

## Interactions with other systems

- The check reads the environment the server reads. It never reads `aquamarine.env` itself; compose or the shell supplies the values.
- **Secret values are never printed.** For keys, passwords and client secrets the check prints only `set` or `missing`. Before error text from Postgres, SMTP or HTTP is printed, any secret value in it is replaced with `[hidden]`. That includes the password inside `DATABASE_URL`, in its percent-encoded and decoded forms.
- CI runs the self-hosting doc's "Without Docker" commands with the server binary, then the check, and expects a second check with a wrong database password to fail (`.github/workflows/ci.yml`, contract job, "Self-hosting doc commands").

## Edge cases

- A server reached only through a reverse proxy on another machine still needs `AQUAMARINE_BIND` to be reachable from where the check runs.
- The public address is fetched from the server itself. A network that doesn't route a machine's own public address back to it fails that line even when visitors can reach the server.
- Design choice: a missing SMTP server isn't a failure on its own, because GitHub or Google can be the only sign-in method. Only "no method at all" fails.

## Open questions and verification

- Kept tests: `crates/aquamarine-server/src/check.rs` tests cover the settings pass and fail paths, the migration comparison, `/up` answering 200, 502 or nothing, SMTP answering or not, plain http refused except on this machine, and no secret value in the output.
- Checked by hand on 2026-12-18 against a scratch database: a passing run, then a run with a wrong database password and a closed SMTP port, which exited with status 1.
