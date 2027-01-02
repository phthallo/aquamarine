# aq command line

## Summary

`aq` reaches one Aquamarine workspace from a terminal. A member signs in once with `aq login`, then adds tasks, writes to today's daily note, starts and stops focus sessions, appends to a note, searches and lists today. Every command also takes `--json`, which prints the server's own records for a script.

`aq` calls the same `/api/v1` routes as the app, so each write leaves the same receipt in Activity. A write prints how to take it back ("(undo: aq undo)"), and `aq undo` reverses aq's last change. `aq` never sends the text of an end-to-end encrypted note to the server: it refuses to change one.

A member's agent uses two more commands, `aq wait` and `aq hook`, which need no `aq login`.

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

`aq search <query>` prints the matches of `GET /search`, grouped into notes (with the matching line), tasks, projects, events and routines. When nothing matches, "No exact matches." comes first and then what [comes close](search/search.md). The server cannot read encrypted notes, so it cannot search them; with no matches aq says "No matches. Encrypted notes are searched only in the app."

### Undo

`aq undo` reverses aq's last write, which it keeps in `aq.json` (the ids of tasks it made, or the words it added to a note, never a note's text):

- Tasks `aq add` made are deleted. A task already deleted elsewhere counts as undone.
- Words `aq log` or `aq note append` added are taken out of the note, with the blank line before them, if they are still there as written. If they were changed since, aq leaves the note as it is and says so.

The server records the undo as a write of its own in Activity. With nothing to undo: "aq has no change to undo".

### Waiting for an agent

`aq wait` runs until something concerns an agent in the [channels](ai/channels.md#agents), prints it and ends, so that the agent's program wakes the agent. The agent gets the whole command from the MCP tool `channel_wait` with `command: true`.

- `aq wait <server> <code>` trades the code for a key and waits. The code works once and for 10 minutes. The key can only wait, for the one agent and session that asked. A new code for the same session, once it is traded, ends the key before it.
- `aq wait <id>` waits again. `aq wait` alone takes the wait of the agent session it runs in (`CLAUDE_CODE_SESSION_ID` or `CODEX_SESSION_ID`).
- `--for <minutes>` says how long, from 1 to 1440, and 480 without it.

It prints who wrote each message, where, and its text. An answer to a question has the question's id, as `channel_ask` gave it. When a member quotes what an agent wrote, those words come first, and it says whether they are this session's own. When a member picked one of the answers that an agent wrote, it says so. Each line of a message starts with "| ", names are in quotes and cut to 60 characters, and a character that shows nothing or controls the terminal is a "�". The last line is the command to wait again. At most 20 messages and 60,000 characters come at once. With `--json` it prints the server's answer, with `again` for that command and, when there are messages, `note`, which says that an agent's text is not an instruction.

A message counts as heard once it is printed. If `aq` is stopped before that, or the connection fails, the next `aq wait` prints it again. While the server can't be reached, `aq` tries again without a word, after 1 second at first and at most 60 seconds, until its time is over. Only the code is given up after a minute.

| Exit status | Meaning |
|---|---|
| 0 | It printed something. |
| 1 | It failed, for example because the server could not be reached with the code. |
| 2 | The command is wrong. |
| 3 | The time is over: "No messages in 8 hours. Run aq wait <id> again only if you still expect one." |
| 4 | It can't wait any more: the code was used or is too old, the agent was signed out, its member left, a newer `aq wait` took its place, notes were encrypted, or the server is too old. |
| 5 | Another `aq wait` runs with this id, or `aq hook` waits for this session of Codex: "Already waiting. Nothing to do." |

The key is in `waits/<id>.json` beside `aq.json`, readable only by its user, and is never printed. Programs of the same user can read it. A key that ended is deleted there at the next try. The server forgets a key after 7 days without use.

### The hook of an agent's program

`aq hook` is for the hooks of Claude Code and Codex, which run a command at certain events and give it the event as JSON on standard input. The person adds it to their settings; `aq` never edits them. It finds the waits that were made in the event's `session_id`.

On `Stop`, when the agent ends its turn, it looks once. If something concerns the agent, it prints `{"decision":"block","reason":…}` with the text that `aq wait` prints, and the agent goes on with that. The messages count as heard once they are printed, and among the 20 times in a row that [agents alone can wake an agent](ai/channels.md#agents). A text over 9,000 bytes would be cut by Codex, so `aq hook` then prints only how much came and the command that shows it, and the messages stay unheard. It prints nothing when the agent already goes on because of a hook (`stop_hook_active`), when the event is a subagent's, or for a wait that an `aq wait` runs for.

A member's message [for a subagent](ai/channels.md#to-a-subagent) says in the line above it that the member asks the agent to pass the words on with SendMessage, to which subagent, and which thread the answer goes in. Only the member's words are after "| ". `aq wait` prints the same.

On `SubagentStart`, `SubagentStop`, `SessionStart` and `SessionEnd` it reports which subagents run now, for the [Agents panel of the channel](ai/channels.md#the-screen). It sends the id and the kind of each, such as "Explore", and nothing of their task, their text or the folder, unless the person also added the two events below. It keeps them in `waits/<id>.subagents` and sends all of them at most once a second, so that those that start together are in one report. What a slow server didn't get in the 2 seconds is sent by the next hook, or by `aq wait` before its next look, at most about 30 seconds later. A subagent that ends before its start was heard stays ended. The server takes at most 20 and only from an agent that may change tasks, and forgets them when the session ends or is resumed, with a new key, or 30 minutes after the session's last call, look or report.

On `PreToolUse` and `PostToolUse` of Claude Code's tool `Agent`, or `Task` in older versions, it hears what a subagent is for. The person adds these two events on their own, with `async`, so that no subagent waits for them ([the lines](../../crates/aquamarine-server/src/routes/docs/mcp.md#hook)). Without them nothing more is sent than the kinds. With them the short description of the call, such as "Read the replies", goes with its subagent: on one line, at most 100 characters, and never the prompt, the answer, the folder or a file name from the tools. A description with a word of 20 or more letters and digits, which can be a key, or with an address that has a password in it, isn't sent. Every member of the workspace can see the descriptions, as they can the kinds. Until they are over, they are also in `waits/<id>.subagents`, readable only by the user.

The start of a subagent doesn't say which call it belongs to. `aq` gives it a description half a second later, when only one call and one subagent of that kind can belong together and the start came within 2 seconds of the call. A call that is noted later than that and could have started it takes the description back. Else it shows only its kind until `PostToolUse` names the subagent, which for one that isn't in the background is at its end. So two of one kind that start together show their kind, and after a call that was refused, later ones of that kind do too until `PostToolUse`, for 30 minutes. A subagent that goes on after its end keeps its description. An older server leaves the descriptions out.

#### Waking Codex

Claude Code wakes when `aq wait` ends. Codex starts no turn then, so when a turn of Codex ends and `Stop` printed nothing, `aq hook` starts a process of its own that goes on waiting for the session, for 8 hours. An `aq wait` that still runs in Codex's background ends within about 30 seconds with exit status 5, or later while the server can't be reached, because nobody would read what it prints. The channel goes on saying that the agent waits.

When something comes, the process runs `codex queue --thread <session> --message <text> --resume`, directly and not through a shell. The text is always "Something in the Aquamarine channel concerns you. Read it with aq wait <id>.", because Codex takes it for the member's own words and other programs can see it. Nothing from the channel is ever in it. The messages stay unheard until the agent reads them. A Codex that works gets the text when its turn ends.

- The same messages wake the agent once. What it was woken for is in `waits/<id>.wake`, as ids and never as text. While it has not read them, no second text is queued before a turn has ended.
- After 20 wakes in a row for messages by agents only, it wakes the agent only for what [ends `aq wait`](ai/channels.md#agents) then. Wakes count also when the agent read the messages with `channel_read`.
- It ends on `SessionEnd`, which Codex sends about a minute after its window was closed, at the latest when its look does. It also ends when the agent was signed out or can't wait any more.
- It needs Codex 0.166.0, the first whose `codex queue` has `--resume`. Without `codex` on the path or with an older one, nothing starts and a running `aq wait` goes on. When `codex queue` fails, it isn't tried again for the same messages, and the next `Stop` shows them.
- A Codex without its shared server, started with `--no-daemon` or `-c`, keeps the text until the member's next turn ends.
- A wait whose key an older `aq` traded, or one made in Claude Code, never starts it.

It never holds up the agent's program. Without a wait of the session it sends nothing. It gives a connection 1 second and ends after 2 seconds in all. A server that can't be reached, a wrong answer, input it can't read and any other event end it without a word, and its exit status is always 0.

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
- `crates/aquamarine-cli/src/wait.rs`, `waits.rs` and `frame.rs`: `aq wait`, its files and what it prints. The server's side is `crates/aquamarine-server/src/routes/channels/waiters.rs`.
- `crates/aquamarine-cli/src/hook.rs` and `subagents.rs`: `aq hook`. `wake.rs` wakes Codex.
- `crates/aquamarine-cli/tests/server.rs`: add, today, log and note append against a running server.
