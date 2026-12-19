# aq

Your Aquamarine workspace from a terminal: add tasks, write to today's daily
note, track focus and search. Every write leaves the same receipt as the app
and can be undone with `aq undo`.

## Sign in

```sh
aq login --server https://aquamarine.example.com
```

It shows a GitHub address and code, or emails you a code when the server has
no GitHub sign-in (`--email you@example.com` to choose that). The token it
gets can only do what aq does, in one workspace (`--workspace <id>` to pick
another), and is saved readable only by you. Revoke it in Settings > Devices.
`aq login --token` reads a token from Settings > Devices on standard input.

## Use

```sh
aq add call mum friday 3pm       # read as the app's composer reads it
aq today
aq log finished the draft        # an entry in today's Journal section
aq focus start write the draft   # a task's title or id
aq focus stop
aq note append "Reading list" "- Piranesi"
aq search lanyards
aq undo                          # aq's last change
```

Add `--json` to any command for the server's records.

aq does not change end-to-end encrypted notes: their text never goes to the
server, so change them in the app on a device that holds the key.

What each command does, in full: [docs/behaviour/cli.md](../../docs/behaviour/cli.md).

## Test

```sh
cargo test -p aquamarine-cli
```

`tests/server.rs` runs aq against a server when `CONTRACT_BASE_URL` and
`CONTRACT_DATABASE_URL` are set, as for the contract suite.
