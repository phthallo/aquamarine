# Plan for private background runs, 2026-12-09

Workflows run when no app is open and no device is online, also in workspaces whose notes are end-to-end encrypted. Privacy does not cost usability: where a device cannot run something privately, the run goes to the next one that can, and last to the server fallback the member was told about. The server never gets plaintext the member was not told about.

Code references are as of main `ce834147`. Find code by symbol, not line. Server paths are under `crates/aquamarine-server/src/`, client paths under `clients/app/`.

Work happens on the branch `feat/background-runs`, in the worktree `/home/phthallo/Documents/aquamarine-background-runs`, made from main. A merge to main deploys to production, and Phase 1 adds a migration, so nothing merges until the owner says so. Unmerged branches touch the same files: `feat/night-decisions` (`account_key.tsx`, `sealing.ts`, `routes/workflow_keys.rs`) and `feat/workflow-blocks` (the workflow form). Rebase on whichever merges first.

## Decisions

Owner, 2026-12-09:

- The server fallback is on by default, in one-member and shared workspaces alike. While a key copy exists, the server can read every record in that collection, other members' too (`docs/privacy-model.md`, section 3).
- The switch that controls it says, in an info popover, that runs happen on the server and lists what the server stores (Phase 2).
- A self-hosted runner, a binary the member runs on a machine they control, is part of this plan (Phase 5).
- The desktop agent keeps its keys while the screen is locked. Dropping them would send those runs to the server fallback, which exposes more than keys in the memory of a locked computer.
- Native mobile apps are out of scope. Mobile uses the web app.
- End-to-end encryption must not make the app harder to use.
- A run a device drives follows the same after-read rule as a server run with a key copy: once it has read encrypted notes, its saves of plain records (tasks, events) wait for the member, unless that workflow has "save after read" on. Writes that stay encrypted still save at once.

Settled earlier (do not reopen): tasks made from note text keep plain titles; a key token on `/mcp` may write plain copies; AI features live inside existing screens; one filled button per area; no compatibility code (zero users).

## How it works today

- `runs_on` is `device` or `server` per workflow. A device workflow is offered by `GET /workflows/due` and taken with `POST /workflows/:id/claim`, which holds for 10 minutes (`CLAIM_FOR`); a second claim answers 409.
- A device run decrypts notes on the device and sends them to the server, which runs the agent loop with them (`device_workflows.ts`, `runOnDevice`; `routes/workflows.rs`, `DeviceNotes`). The open app checks every 15 minutes.
- A live key copy turns a device workflow into a server workflow outright (`ON_DEVICE` in `routes/workflows.rs`). Devices never get it first.
- A copy is per workflow. It is bound to the instructions, the provider, the hosts and both after-read permissions, lasts 7, 30 or 90 days, and is granted on a whole-key desktop through a native dialog (`src-tauri/src/keys/workflow_key.rs`, `statement`; `PUT /workflows/:id/key`).

## Order of a background run (target)

1. A run comes due.
2. A device that reports it can run workflows claims it: the desktop agent, a self-hosted runner or an open browser tab.
3. If none claims it within 10 minutes, and the workflow has a live copy, the server runs it with the copy. When no capable device has been seen in the last 30 minutes, the server runs it at once.
4. Without a copy, the run waits, and the workflow's row says "Waiting for one of your devices".

A member with a self-hosted runner can turn the fallback off and still have workflows run at any hour.

## Phases

### Phase 0. Make the copy match the code (half a day)

- `account_key.tsx`, `coreHint`: for plain notes and events, "Encrypted on the server" becomes "Not end-to-end encrypted". Their columns are plain. Extension collections keep the label: their plain `data` is server-keyed.
- While the server holds a copy for a collection, its hint reads "End-to-end encrypted, key N. The server can read it for workflows."
- Notes confirm: tasks made from note text and existing attachments stay readable to the server. Events confirm: times, time zone and repeat rules stay readable.
- "Ask about this": once the sealed comment with that `run_id` is saved in `page_ai_comments`, the server clears `ai_runs.reply`. Not earlier: `follow` in `note_comments.ts` reads the reply after the run ends.
- Docs: `docs/privacy-model.md` gets a current "verified at" commit, and section 3.1 names workflow copies as a second key source. `STATUS.md` drops "A token that can read encrypted data cannot write plain copies". `encrypt-a-collection.md` gives one settings path for key tokens and says a key token does not search on the server.

Check: client tests for the hint strings; a contract case that the reply is cleared only after the sealed comment is saved.

### Phase 1. Devices first, server after (1 to 2 days)

- New column `sessions.capabilities` (jsonb): `runs_workflows`, `background`, `platform` (`desktop`, `browser`, `runner`), sent by the client on start. `last_used_at` already says when a device was last seen.
- A live copy no longer removes a workflow from `ON_DEVICE`. Devices see it in `due` and may claim it.
- The workflows job starts the server run for a due workflow with a live copy when nothing claimed it within 10 minutes, or at once when no session with `runs_workflows` was used in the last 30 minutes. It uses the same `CLAIMABLE` condition, so a device and the server never both run it.

Check: contract cases: a device claims first; the server runs after 10 minutes; the server runs at once with no recent device; a device claim after the server started answers 409.

### Phase 2. Fallback on by default, with the member told (2 days)

- Granting stays in the one native dialog on a whole-key desktop; the webview cannot obtain a copy without it. What changes is when the dialog appears and what it has chosen:
  - When a workflow that reads an encrypted collection is saved on a whole-key desktop, the dialog opens with 90 days and both after-read permissions off. One click grants.
  - A workflow saved in a browser has no copy yet. Its row says "Runs on your devices until your desktop app is next open", and the next whole-key desktop to open asks once for all such workflows.
  - A whole-key desktop renews a copy that ends within 14 days, with the same dialog for the list of them.
- Under each encrypted collection's row in Settings > Encryption, a switch "Run workflows while my devices are off", on by default. Turning it off deletes the member's copies for that collection (`removeWorkflowKey`) and stops the dialog from opening on save. In a shared workspace an owner or admin's switch removes every member's copies, as removing a copy does today.
- Next to the switch, an info button opens a popover on hover and on click (touch screens have no hover). Its text:

  > When none of your devices or runners is online, workflows run on the server instead. While this is on, the server stores:
  > - A copy of this collection's key, which anyone who controls the server can use to read every record here, other members' too. Backups made in that time keep it.
  > - Each run's reply, unencrypted. It can quote what the run read.
  > - What a run writes to encrypted notes, unencrypted, for at most 30 days, until one of your devices encrypts it.
  > - Tasks and events a run creates, unencrypted, like all tasks.
  >
  > During a run, the records it reads are decrypted in the server's memory and sent to your AI model at <host>. They are not stored.

- The member is also told in the encrypt confirm and the grant dialog (one sentence each, pointing at the switch), in the collection's hint (Phase 0), and on each run (Phase 4). The first server run sends one notification. In a shared workspace, other members get one notification when a copy for their collection is first granted, as today.

Check: client tests for the dialog triggers, the switch, the popover text with the provider host filled in, and the notifications; a contract case that the switch removes every copy.

### Phase 3a. Desktop agent (2 days)

- `tauri-plugin-autostart` and a tray icon. Closing the window keeps the app running in the tray with its keys, also while the screen is locked; the tray's "Quit" ends it and drops them. `watchDeviceWorkflows` checks every minute.
- The agent uses today's device path: decrypted notes go to the server, which runs the loop.

Check: a test that the closed-window app claims a due run; build only for the tray (the owner tests the desktop).

### Phase 3b. Device-side agent loop (4 to 5 days)

- The device runs the loop: it calls the provider directly, and each tool call goes to a new run-bound endpoint, `POST /ai/runs/:id/tool_calls`. That endpoint applies the same toolbox as a server run: tool scopes, ask-first proposals and Undo in `ai_actions`, the after-read limits, and agent origin on changes, so change triggers do not loop. Sealed reads and writes stay on the device.
- The desktop and the browser run one TypeScript loop (`src/device_loop.ts`) in the webview. The server and the runner share one Rust loop (Phase 5 moves it out of `routes/ai/agent.rs` into a crate both build). Both loops call the same run-bound endpoint, so the server's rules hold whichever runs.
- The device needs the member's provider key: `GET /ai/providers/:id/key` answers it to the provider owner's full session or runner session only. Key tokens and other scoped tokens are refused. The device keeps it in memory.
- A browser tab runs workflows only while open, and only with providers that accept browser requests. Otherwise it does not claim.
- What this buys: on a device run, the server no longer receives decrypted notes or prompts. With the fallback switch off, the server never sees the text at all. With it on, the server could still open the collection with its copy, but it no longer handles the text on every run.

Check: tests with a fake provider; a contract case that the run-bound endpoint refuses a tool outside the workflow's scopes and records proposals as a server run does; no note text in `ai_runs` after a device run.

### Phase 4. Where a run happened (half a day)

- Each run in the workflow's list shows "On <device name>", "On your runner <name>", "On the server" or "Waiting for one of your devices" in its hint line.

Check: client test for the four hints.

### Phase 5. Self-hosted runner (1 to 1.5 weeks, after 3b)

A binary, `aquamarine-runner`, that the member runs on a machine they control, such as a VPS or a home server. To the server it is one more device of that member: it claims runs before the fallback and never holds more than the decrypting half of the account key.

- New crate `crates/aquamarine-runner`, built from the shared loop (3b) and `aquamarine-core` for keys and sealing. Published as a Linux binary and as an image on ghcr next to the server's.
- Setup:
  1. In Settings > Devices on a whole-key desktop, "Add a runner" makes a runner token (`kind: runner`) and shows it once.
  2. `aquamarine-runner init --server <url>` reads the token from standard input, makes a P-256 device key, registers its public half, and prints the pairing code.
  3. The desktop approves the runner "to read and write" after the codes match, as for any device.
  4. `aquamarine-runner run` (or the container) claims due runs and runs them.
- The device key and token are kept in a file readable only by the runner's user (`$XDG_STATE_HOME/aquamarine-runner/` or `/var/lib/aquamarine-runner/`), or read from systemd credentials (`LoadCredential`) when set.
- A runner session reaches only what a workflow run needs: `due`, `claim`, the run-bound tool endpoint, the provider key of its owner, and reads of the collections it holds keys for. It cannot change settings, make tokens or approve devices.
- Revoking it in Settings > Devices signs it out and moves its collections to new keys, as for any device.
- Settings > Encryption names it: "Your runner <name> runs workflows when your other devices are off." The switch's popover adds that, with a runner online, the server fallback is not used.
- Whoever controls the machine can read the runner's key file and memory. The runner is as private as that machine.

Check: contract cases that a runner session is refused outside its routes; unit tests that the key file is created with mode 0600 and that `init` refuses to overwrite an existing key; the image builds. Build and test through `script/rcheck.sh`.

## Where workflows run

| | Desktop | Self-hosted runner | Browser (desktop or phone) |
| --- | --- | --- | --- |
| Runs workflows with no window open | yes (tray) | yes, always on | no |
| Runs workflows while open | yes | yes | yes, providers that accept browser requests |
| Grants and renews server copies | yes, with the whole key | no | no |
| Who can read the keys | the computer's user | whoever controls the machine | the browser profile |

## Later plans

Kept out of this one: native mobile apps; an encrypted local search index on each device, then sealed tags (conflicts with tag conditions the server checks for change triggers); passkey unlock with the WebAuthn PRF extension; a local MCP server in the desktop app to replace key tokens.

## Review

Checked against `routes/workflows.rs` (`due`, `claim`, `ON_DEVICE`, `CLAIMABLE`), `routes/workflow_keys.rs`, `routes/sessions.rs`, `keys/workflow_key.rs` and `note_comments.ts` on main.

1. **A live copy used to skip devices entirely** (`ON_DEVICE`). Without Phase 1, default on would send every run to the server, and a runner would never get one. Phase 1 comes before Phases 2 and 5.
2. **Copies are per workflow and need a desktop dialog.** Phase 2 grants on save and says what browser workflows do until a desktop is open.
3. **A device-side loop must keep the server's rules.** Phase 3b adds a run-bound endpoint, and the runner uses the same one, so a runner cannot do more than a server run.
4. **Two copies of the agent loop would drift.** The server and the runner share one Rust module. The browser's TypeScript copy is limited to provider formats it can reach and is tested against the same fake provider cases.
5. **The runner holds keys on a machine the member may rent.** The popover and the runner's settings row say it is as private as that machine. It gets only the decrypting half, so a stolen runner cannot approve devices or grant copies, and revoking it re-keys.
6. **Clearing the "Ask about this" reply at run end would lose the answer** on a device that was closed mid-run. It is cleared after the sealed comment is saved.
7. **Waiting 10 minutes when every device is off delays each run.** The server runs at once when no capable device was seen in 30 minutes.
8. **Hover alone fails on touch screens.** The info popover opens on click too.
9. **The "Encrypted on the server" label is true for extension collections.** Only the notes and events hint changes.
