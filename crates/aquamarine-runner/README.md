# aquamarine-runner

Runs your device workflows on a machine you control, so they run while your
desktop is off and the server never gets a key to your notes. To the server
it is one more of your devices: it claims due workflows before the server's
own fallback would, reads your notes with the decrypting half of your account
key, calls your AI provider itself and sends each tool call to the server.

Anyone who can read its key file and reach the server can read your notes, so
your notes are as private as the machine it runs on.

## Set up

1. On a desktop that holds your account key, make a runner in Settings and
   copy its token.
2. On the machine, run init with the token on standard input:

   ```sh
   aquamarine-runner init --server https://aquamarine.example.com
   ```

   It makes a device key, registers it and prints a pairing code.
3. Approve the runner on the desktop after checking that it shows the same
   code. Init waits for the approval and then exits.
4. Start it:

   ```sh
   aquamarine-runner run
   ```

   It checks for due workflows every minute and runs them one at a time.

Init refuses to run when a key file already exists, since replacing it would
lose the device key the desktop approved. To start again, remove the runner
on the desktop and delete the file.

## The key file

`runner.json` holds the server address, the runner token, the device key and
the account key it was approved under. It is created with mode 0600 in a
directory with mode 0700, in the first of:

- `$STATE_DIRECTORY` (set by systemd's `StateDirectory=`)
- `$XDG_STATE_HOME/aquamarine-runner`
- `~/.local/state/aquamarine-runner`
- `/var/lib/aquamarine-runner`

When `$CREDENTIALS_DIRECTORY/runner.json` exists, `run` reads it from there
and never writes it.

## systemd

Run init once as the service's user, then install a unit like this one:

```ini
[Unit]
Description=Aquamarine runner
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=/usr/local/bin/aquamarine-runner run
DynamicUser=yes
StateDirectory=aquamarine-runner
StateDirectoryMode=0700
Restart=on-failure
RestartSec=30
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

With `DynamicUser=yes`, run init as that user first:

```sh
systemd-run --pty -p DynamicUser=yes -p StateDirectory=aquamarine-runner \
  /usr/local/bin/aquamarine-runner init --server https://aquamarine.example.com
```

To keep the file outside the state directory, encrypt it with
`systemd-creds encrypt runner.json runner.cred` and replace
`StateDirectory=` with `LoadCredentialEncrypted=runner.json:/etc/aquamarine/runner.cred`.

## Container

A push to main that changes the Rust code publishes
`ghcr.io/phthallo/aquamarine-runner`, tagged `latest` and with the commit's SHA:

```sh
docker run -i --rm -v aquamarine-runner:/var/lib/aquamarine-runner \
  ghcr.io/phthallo/aquamarine-runner init --server https://aquamarine.example.com
docker run -d --restart unless-stopped \
  -v aquamarine-runner:/var/lib/aquamarine-runner ghcr.io/phthallo/aquamarine-runner
```

To build it yourself: `docker build -f docker/runner.Dockerfile -t aquamarine-runner .`

## Sealing changes

When a workflow saves at once, the note changes its runs make to end-to-end
encrypted notes wait for a device that holds the notes key. The runner seals
and applies them after each check, the same way the app does. When a day's
note goes in a "Daily notes" folder that does not exist yet, the runner seals
the folder too and the server makes both with the change.

With People installed and end-to-end encrypted, a run that reaches People
gets the people's names and closeness in its prompt, as on a desktop.

## Code changes

The runner can make the code change a task asks for in a GitHub repository
and open a draft pull request. It is off until you turn it on, with the
repositories it may change and a GitHub token on standard input:

```sh
aquamarine-runner coding --repo owner/name --image docker.io/library/rust:1
```

Commands run in podman or docker containers with no network, so the image
needs whatever the project builds with. Coding does not work in the
container image or under the systemd unit above, because neither can start
containers: run the runner as a normal user instead. `aquamarine-runner
coding --off` turns it off. See
[coding on runners](../../docs/behaviour/ai/coding-on-runners.md).
