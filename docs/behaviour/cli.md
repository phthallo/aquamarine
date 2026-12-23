# aq command line

## Summary

`aq` reaches one Aquamarine workspace from a terminal. A member signs in once with `aq login`, then adds tasks, writes to today's daily note, starts and stops focus sessions, appends to a note, searches and lists today. Every command also takes `--json`, which prints the server's own records for a script.

`aq` calls the same `/api/v1` routes as the app, so each write leaves the same receipt in Activity. A write prints how to take it back ("(undo: aq undo)"), and `aq undo` reverses aq's last change. `aq` never sends the text of an end-to-end encrypted note to the server: it refuses to change one.

The source is `crates/aquamarine-cli`. Its HTTP client and private-file helpers are in `aquamarine-core` (`api/client.rs`, `api/private_file.rs`), shared with the runner.

## The simple case

```sh
aq login --server https://aquamarine.example.com
aq add call mum friday 3pm
```

`aq login` prints a GitHub address and a code, and opens the address in the browser. The member enters the code on GitHub, and `aq` prints "Signed in to Kim's workspace on https://aquamarine.example.com." `aq add` prints "Added task: call mum (Fri 25 Dec 15:00) (undo: aq undo)", and the task shows in the app planned for Friday at 3pm.

## The interaction, event by event

### Signing in

`aq login --server <address>` asks the server how it signs people in (`GET /server`) and then:

1. With GitHub set up, it starts GitHub's device flow (`POST /session/github/device`). It prints "Open <address> and enter the code <code>", tries to open the address, and asks the server every few seconds whether the code was approved (`POST /session/github/token`). An expired code ends with "the code expired before it was approved; run aq login again".
2. Without GitHub, or with `--email <address>`, it asks the server to email a code (`POST /session/code`), prompts "Code from the email: " and signs in with it (`POST /session`). Without `--email` it first prompts for the address.
3. With `--token`, it reads a token made in Settings > Devices from standard input. This is for servers with neither sign-in, and for scripts.

The sign-ins in steps 1 and 2 ask for a device token named "aq command line" that holds only the scopes aq uses: read:workspace, read:tasks, write:tasks, read:projects, read:notes, write:notes, read:calendar, read:routines, read:focus and write:focus. It is bound to one workspace, `--workspace <id>` if given, else the member's oldest. When the member belongs to others, the reply lists them with their ids. Google and GitHub sign-in in the browser are not offered, because the server cannot limit the token they make.

A sign-in without a profile ends with "this sign-in has no profile yet; finish signing up in the app, then run aq login again". An address that is neither https nor plain http to this machine is refused before anything is sent: "aq sends its token only over https, or over plain http to this machine".

The server, the token and the workspace are saved in `aq.json` under `$XDG_STATE_HOME/aquamarine-cli/` (else `~/.local/state/aquamarine-cli/`). The file is readable only by its user (0600, in a 0700 folder) and is replaced through a new file renamed over it. aq never prints the token, and it wipes the token from memory when it is done. `aq logout` deletes the file; the token stays listed in Settings > Devices until the member revokes it there.

### Adding a task

`aq add <text>` reads the text as the composer does (`aquamarine_core::dates::intent`, the same reading the app's composer uses), in the workspace's time zone and date order. The words after `add` are one text, so quotes are optional. Dates, times, durations, `!` priorities, `#tags` and project keywords become the task's fields, as `taskAttrs` in `clients/app/src/composer_readings.ts` sets them: a time makes the task planned at that time on the workspace's clock, and its day becomes the due date. Several lines make several tasks. One line makes one task, even when the composer would read several deadlines in it.

The reply names each task and when it is planned or due. With `--json` it prints `{ "tasks": [...], "undo": "aq undo" }`.

### Today

`aq today` prints the day, then the sections of `GET /today` that have something in them: Events, Planned, Due, Overdue and Routines. An encrypted event shows as "(encrypted event)". An empty day prints "Nothing planned."

### Writing to the daily journal

`aq log <text>` adds an entry to the Journal section of today's daily note, as the capture chat and the Today tray do: `**HH:MM** text`, with the seconds when the minute's stamp is taken, and the writer's name when the workspace has other members. The note is made if it is missing (`GET /pages/daily`), and the section is added at the end if it is missing. The rules are in `aquamarine_core::note_write::journal`, pinned to `clients/app/src/journal.ts` by fixtures.

The save sends the note's `updated_at` as its base. If the note was saved elsewhere since, aq writes the entry again on the newer text, once; a second conflict ends with "the note kept changing while aq wrote to it; try again".

### Appending to a note

`aq note append <note> <text>` takes a note's id, or its title. A title matches a note with that exact title, ignoring case, else the only note whose title contains it. Titles are looked up in the server's note search (`GET /pages?q=`), which answers the 1000 most recently changed matches, so an old note with a common title may need its id. No match ends with "no note is called <title>"; several end with the list of matches and their ids. The text goes at the end of the note after a blank line, saved with the same base and retry as the journal.

### Focus

- `aq focus start <task>` starts a focus session on the task with that id, or on the open task picked by title as for notes. If one is running, it refuses: "already focusing on <task>; stop it first with aq focus stop".
- `aq focus stop` stops the running session ("stopped" outcome). Without one: "not focusing".
- `aq focus` or `aq focus status` says what is running, since when and for how long.

The app has no undo for focus sessions, so neither does aq: stopping is the way back from starting. Starting or stopping clears what `aq undo` would reverse.

### Search

`aq search <query>` prints the matches of `GET /search`, grouped into notes (with the matching line), tasks, projects, events and routines. The server cannot read encrypted notes, so it cannot search them; with no matches aq says "No matches. Encrypted notes are searched only in the app."

### Undo

`aq undo` reverses aq's last write, which it keeps in `aq.json` (the ids of tasks it made, or the words it added to a note, never a note's text):

- Tasks `aq add` made are deleted. A task already deleted elsewhere counts as undone.
- Words `aq log` or `aq note append` added are taken out of the note, with the blank line before them, if they are still there as written. If they were changed since, aq leaves the note as it is and says so.

The server records the undo as a write of its own in Activity. With nothing to undo: "aq has no change to undo".

## Encrypted workspaces

A note the server cannot read comes back with its ciphertext and no text. aq checks every note before writing to it, and refuses with the server's own wording: "this note is end-to-end encrypted; change it on a device that holds the key". In a workspace whose notes are encrypted, the server also refuses any note write from a request without the key (423, or 403 naming the encryption), and will not make a new daily note for one, so `aq log` stops at reading the daily note before sending the entry. aq shows the same sentence for those refusals. Tasks are never encrypted, so `aq add` and focus work in every workspace; `aq today` and `aq search` show encrypted titles as "(encrypted event)", "(encrypted note)" and so on.

## Errors

Errors print as "aq: <reason>" on standard error with exit status 1; with `--json`, as `{ "error": "<reason>" }` on standard output. A wrong command or missing text exits with status 2 ("give the task", "remove is not a command; see aq help"). A revoked token reads "the server refused aq's token, which may have been revoked in Settings > Devices; run aq login again".

## Later

Plugins for VS Code and Neovim (D4 in the plan) will call `aq --json` or the same routes. They live in repositories of their own and are not part of this crate.

## Where things live in the source

- `crates/aquamarine-cli/src/args.rs`: the command line and usage.
- `crates/aquamarine-cli/src/login.rs`: sign-in, scopes, sign-out.
- `crates/aquamarine-cli/src/commands.rs`: the commands, the sealed check, the base-and-retry save, undo.
- `crates/aquamarine-cli/src/compose.rs`: the composer reading turned into a task.
- `crates/aquamarine-cli/src/output.rs`: the text for people.
- `crates/aquamarine-cli/src/store.rs`: `aq.json`.
- `crates/aquamarine-cli/tests/server.rs`: add, today, log and note append against a running server.
