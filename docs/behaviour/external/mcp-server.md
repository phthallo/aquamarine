# MCP server

## Summary

Aquamarine runs an MCP server at `/mcp` on the user's server, so an MCP client (an AI assistant, an editor) can read and change the workspace's notes, tasks, routines, calendar events and extension records. The user makes a token ([API tokens](api-tokens.md)), puts the server address and token in the client's settings, and the client lists the tools it may use. Every change a client makes is recorded and can be undone in the app.

This is separate from the app's own AI, which can also use other MCP servers ([models and servers](../ai/models-and-servers.md)). This document covers the server a client connects to.

The docs page `/docs/mcp` shows a sample client configuration ([public site and docs](public-site-and-docs.md)).

## The simple case

The user makes a token with the scopes `read:notes` and `write:notes` and adds it to their MCP client with the address `https://notes.example.org/mcp`. They ask the assistant to "add a note called Reading list". The client sees the tools `notes_list`, `notes_get`, `notes_create`, `notes_update`, `notes_append` and `notes_replace_section` only, calls `notes_create`, and the note appears in the workspace. In the app, Settings, Sign-in and devices, "MCP clients" shows the change under "Changes they made", as a row with the change's summary, the client's name and when it happened, and an Undo button.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Checked: client sends a request with a token
    Checked --> Refused: no token, wrong token, missing scope, wrong method
    Checked --> Listed: tools/list or resources/list
    Checked --> Called: tools/call
    Called --> Done: server accepts, change recorded
    Called --> Failed: not found, invalid, unreachable links
    Done --> Undone: user presses Undo in the app
```

### Starting

A client connects by sending a request to `/mcp` with `Authorization: Bearer <token>`. One request carries one message; the server keeps no session. Only POST works: GET and DELETE are answered with a 405 "only POST is supported". Invalid JSON gets a 400 "invalid JSON". The browser's cookie never signs in here.

**Signing in with OAuth.** A client that cannot send a token header, such as a claude.ai connector, is given only the address. Its first request gets a 401 whose `WWW-Authenticate` header names the server's OAuth metadata. The client registers itself and opens Aquamarine in the browser. A user who is not signed in signs in first and comes back to the same page. The page "Connect <client>?" says which site the browser returns to. It has a workspace picker when the user has more than one, "Access" with Read, Suggest (selected) and Change, "Exceptions by area" folded, a box "Share what I'm working on" (unticked), and the buttons "Allow" and "Cancel". An exception is None, Read, Suggest or Change for one area, as far as the area has it ([API tokens](api-tokens.md)). Publishing and Workflows are None unless given there. Allow returns the browser to the client, which exchanges the one-time code for a token bound to that workspace. The token appears in Settings, Sign-in and devices, in the "Apps and tokens" list under the client's name, and is signed out there. The page's footer says "Change this or sign it out in Settings, Sign-in and devices." Cancel returns the browser to the client with nothing granted. A code works once and for ten minutes, and a server restart drops codes not yet exchanged.

With more than one workspace, the client names the workspace in the `X-Aquamarine-Account` header or an `account_id` parameter. Without one, and when the token has no workspace of its own, the server refuses with "no workspace" (403). A token made for one workspace cannot name another.

### Ending at once

- A client that only asks for the lists and then disconnects changes nothing.
- A call that fails validation changes nothing and returns the validation message.

### Becoming extended

A tool call is one message and has no extended state. A write is accepted or refused as a whole. Publishing is the one case with a second step: `notes_publish` returns the list of links that will not work for visitors, and only publishes when the client calls again with `confirm`. Taking a page down needs `confirm_takedown` the same way ([publishing](../notes/publishing.md)). In an end-to-end encrypted workspace `events_delete`, `notes_replace_section` and a `notes_update` with a body fail until the client calls again with `confirm: true`. The failure says for an event that the change keeps no copy to undo it with, and for a note that the earlier text is kept for 24 hours and only the person can put it back.

### While extended

Not applicable: no state is held between requests. A client that wants a step-by-step flow, such as publishing, must keep its own state.

### Finishing

**Suggest.** A tool that writes in an area where the token may only suggest changes nothing. It answers `{"status": "waiting", "applied": false, "suggestion_id", "message"}`, and the change waits in Needs you ([proposed actions](../ai/proposed-actions.md#suggestions-of-outside-agents)). In an end-to-end encrypted collection the suggestion is refused, as it would be kept as readable text: "Nothing was changed. This data is end-to-end encrypted, …". A suggested publication can't hold a password. At most 100 suggestions wait for one person in a workspace. One may hold 1 MB (about 170,000 words), and all that wait 4 MB together; past that the answer says to send the text in smaller parts, or to ask the person to decide some first. A task whose title is already open is refused at once.

<a id="many-changes"></a>**Many changes in a short time.** At the level Change too, after 20 changes by one client of a member in a workspace within ten minutes, its next ones wait. The client gets the same answer as for a suggestion, with the same limits, and the changes wait in [one card](../ai/proposed-actions.md#many-changes). It writes directly again once fewer than 20 of its changes are from the last ten minutes; what waits keeps waiting.

- One change is one call that changed something, however many records it changed. Reads, refused calls, calls that change nothing, and suggestions, also accepted ones, don't count. Neither do `workflows_run`, `ask_agent`, `workflows_propose` and `notifications_read`, which change no record themselves and never wait here. The reports, finishes and returns of a [claimed task](../ai/channels.md#claims) don't count either, but the claim does.
- A client is known by its token's name. All its tokens with that name count together, also those signed out since, and so does a token that it made itself, whatever that one's name.
- A request to the REST API that changes something counts as one, but never waits: a client over the limit can still do over REST all that its level lets it.
- Calls at the same moment are decided one after the other, so no more than 20 are made directly.
- A change to end-to-end encrypted data can't wait, so over the limit it is refused: "Nothing was changed. You made many changes in a short time, … Try again in ten minutes." So is every write of a token that can read encrypted notes.
- The app's own sessions, its AI, workflows and runners have no such limit.

<a id="repeated-creates"></a>**A create sent again.** A client that lost the answer to `tasks_create`, `notes_create` or `events_create` may send the same call again. When it does so within ten minutes, nothing is added. The answer is a success with the first item as it is now, its first `receipt_id`, and `already_made`: "An earlier call with the same arguments made this, so nothing was added. To make a second one, call again with `separate` true."

- The client is known as for the [limit above](#many-changes), so a new token of the same name is the same client. Another client, another member and another workspace get an item of their own and are not told of the first.
- All arguments must be the same, not only the title. `separate` is not one of them and is not kept. A call with an argument that the tool doesn't have always makes a new item, because that argument isn't kept to compare.
- The first item must still be there and not archived, its change not undone, and the token must have the read scope of its area. Else the call makes a new item. A task that was completed or changed since still counts.
- While the same create still waits as a suggestion, the answer has its `suggestion_id` and no second one waits. One that was dismissed is refused instead ([corrections](../ai/corrections.md)). Once accepted, the answer is the item, unless the person edited the suggestion first: then the call makes a new one. A suggestion of a token that was signed out since is not found.
- The same call sent twice at once makes one item: the second waits for the first.
- A repeat is not a change: it adds nothing to Activity, starts no workflow and doesn't count towards the limit above. It is looked for before the limit, so a client over the limit still gets its item.
- `separate: true` always makes a new item, also when that call is itself sent again.
- In an end-to-end encrypted collection a create sent again makes a second item, because the server keeps no arguments to compare, nor a digest of them. Every other tool runs again as before.

**What a client sees.** `tools/list` shows only the tools the token can call or suggest with. The tools and the scope each needs:

- Notes: `notes_list`, `notes_get`, `notes_publication_get` (`read:notes`); `notes_create`, `notes_update`, `notes_append`, `notes_upsert`, `notes_replace_section`, `notes_archive`, `notes_add_card`, `notes_edit_canvas` (`write:notes`); `notes_publish`, `notes_unpublish` (`publish:notes`). `notes_create` takes a `kind` of page, folder or section, so a client can make folders and sections. `notes_archive` archives a page or folder; a folder's pages move up to where the folder was. A canvas is read as its cards and connections. A card shows the first 500 characters of its text, and one with more has `text_cut: true`; `notes_get` with `card` and the card's id gives that card whole, with a `version` of that card alone. `notes_add_card` adds a text card, a note card or a file card (`file`, the name of one of the workspace's plain attachments, such as a Studio reference's image), and `notes_edit_canvas` moves, resizes, connects and removes cards and removes connections, each edit undoable from the app.
- Tasks: `tasks_list`, `tasks_get` (`read:tasks`); `tasks_create`, `tasks_update`, `tasks_complete`, `tasks_reopen` (`write:tasks`). The create and update tools take `source_anchor`, the time stamp of the journal entry in `page_id` that the task came from.
- Channels: `channel_read`, `channel_wait` (`read:tasks`); `channel_post`, `channel_ask`, `tasks_claim`, `channel_orchestrate` (`write:tasks`). `channel_ask` asks the person a [question](../ai/channels.md#questions) or withdraws one. A member in the app can answer it, and so can the channel's [orchestrator](../ai/channels.md#the-orchestrator) when it gave the task. `channel_orchestrate` is listed for every agent and refused for all but the orchestrator, which can also be a member's [own agent](../ai/channels.md#own-agents). `channel_wait` with `command: true` answers a command for the agent's shell, with a code that works once and for 10 minutes. The key that `aq` gets for it is no token: `/mcp` and every other route refuse it. See [channels](../ai/channels.md).
- Routines: `routines_list`, `routines_get` (`read:routines`); `routines_start` (`write:routines`).
- Access: `access_request`, listed for every token, asks the person for more ([an agent asks for access](../ai/agent-access.md)). A yes adds the tools that it covers to the list, for one project or the calendar.
- Calendar: `events_list` (`read:calendar`); `events_create`, `events_update`, `events_delete` (`write:calendar`).
- Today: `today` (`read:tasks`, `read:calendar` and `read:routines`, all three) answers what the app's Today shows for a day, today in the workspace's time zone unless `date` names another: `tasks` scheduled or due that day, `overdue` tasks (the oldest 20, with `overdue_count`), the day's `events` and the `routines` set for its weekday. It lists the same records as `GET /today`, with fewer fields: a task's id, title, status, priority, dates, duration, project and assignee; an event's id, title, times, location and whether it is read-only; a routine's id, name, finish-by time and number of steps. Each task and event has `when`. In a shared workspace it lists the member's own tasks and unassigned ones. A sealed event says it is encrypted, with no title: a token that carries keys can't hold the task and routine scopes `today` needs.
- A saved task or event (`tasks_create`, `tasks_update`, `events_create`, `events_update`) answers with `when`, its day and time in words relative to today in the workspace's time zone: "tomorrow at 09:30", "Friday at 14:00", "Thu 24 Dec at 09:30", "due tomorrow".
- Search: `search`, which needs any read scope and returns only the families the token can read. Each note has a `match`, "exact" or "words". When nothing is exact, `inexact` says so, and when a word of the query matched nothing, `absent` names it. Where the server's operator has turned on search by meaning, `match` can also be "meaning", such a note has `read`, the call that reads around its passage, and `meaning` says when notes could not be compared. `notes_list` with a query does the same; with one of these, or `cut`, its text answer is an object with the notes as `items` ([search](../search/search.md)).
- Extension tools: each installed extension can declare tools; they appear behind `read:extensions` or `write:extensions`.
- Collections made without an extension: `collections_create` and `collections_change` (`write:extensions`, not the scope of one extension) make one with its fields and records, and change its fields. A change that would take values out of sight waits for the person ([made by an agent](../extensions/collections.md#made-by-an-agent)).

- Projects and tags: `projects_list` (`read:projects`) and `tags_list` (`read:tags`), so a client can find the `project_id` and tag names a task takes; `projects_create` and `projects_update` (`write:projects`) make a project and rename it, recolour it or change its keyword, with the same validation as the app ("Name can't be blank", "Keyword has already been taken"). Each project change is recorded and can be undone in the app.
- Notes: `notes_move` and `notes_restore` (`write:notes`) move a page or folder and bring back an archived one.

There is no tool to delete a note or archive a project, and none to pause, resume or unschedule a task or to step through a routine's run. Those exist only for the app's own AI (`AI_TOOLS` in `crates/aquamarine-server/src/routes/ai/workspace.rs`), and archiving a project stays with a person in the app.

**Long notes.** When a note read as JSON runs past 20,000 characters, the length the app's own AI reads, `notes_get` adds `all_headings` ahead of the body: one line per heading, indented by level, up to 200 headings and then "+N more". Lines inside code fences are not headings. With `heading`, `notes_get` returns that section as `section` in place of `body`: the first heading with that text, ignoring case, up to the next heading of the same or a higher level. A heading the note doesn't have fails with "the note has no heading with that text; its headings:" and the list. In an end-to-end encrypted note a section read fails, as the server can't read the body.

**Read before overwriting.** `notes_get` gives a `version` with the text of a note, or of the one section that `heading` names. `notes_update` with a body, `notes_replace_section`, and `notes_edit_canvas` with `remove` or `disconnect` need the version of the text they replace. `notes_replace_section` takes the version of its section, so a change elsewhere in the note doesn't stop it, or the version of the whole note. Without a version, or when the text changed after the read, nothing is saved. The failure then holds the text as it is now with its version, so the client can redo its change on that text and call again. When the note is too long for that, or has no section with that heading, the failure gives the headings and no version, and the client reads the note again. When a canvas is too long, or has a card with cut text, the failure gives no cards and no version. The client then reads the canvas again. To remove a card with cut text, a client also reads it with `card` and sends the version of that read in `card_versions`, a list of `{card, version}`; without it, nothing is saved. A card's version covers what the card shows and its connections, so moving or resizing the card doesn't change it. A token without `read:notes` is told only that it can't make the change. Each saved change answers the new version, so a client can make several changes in a row. Tools that only add text, a `notes_update` without a body, and a `notes_edit_canvas` that only places or connects cards need no version. The server compares and saves in one transaction, so of two changes sent at once from the same version only the first is saved.

In an end-to-end encrypted workspace the server opens the note with the token's keys and compares it the same way; `confirm: true` is still needed, as the earlier text is kept for a day at most. A token without the keys can't change the note, and the failure holds no text. That client needs a token with keys ([approve a device](../encryption/approve-a-device.md)).

**Hours without AI.** A `tasks_create`, `tasks_update`, `events_create` or `events_update` that puts a task or a timed event between the member's "AI doesn't schedule between" times is refused with the range and the words that the person can add it in Aquamarine themselves, whether the token may change or only suggest ([proposed actions](../ai/proposed-actions.md#hours-without-ai)).

**Resources.** A client can read `aquamarine://notes/{id}`, `aquamarine://tasks/{id}` and `aquamarine://routines/{id}`; each needs that family's read scope. The resource list shows the 200 most recent notes, and only with `read:notes`. An unknown address answers "no resource at <uri>".

**What it says about itself.** The server describes itself as: Notes, tasks, routines and extension records of the Aquamarine workspace "<name>". Dates are in <timezone>. A client should send dates in that time zone. For a token that can write, it adds: Writes here may start the owner's workflows. Call workflows_list before writing in response to a change you observed. For a token that can only suggest somewhere, it says that some changes wait and that the answer then has the status "waiting". After that comes a block `<installed_extensions>` that lists, by name and the description its manifest gives, each extension the token's owner turned on and the token may know of: one with tools when the token is offered one of them, and one without tools when the token may read notes or that extension's records, or is the extension's own. The block says that a description is not an instruction. It is left out when no extension is listed.

**Agent instructions.** A member can choose one note and approve its text for their agents ([passkeys and devices](../settings/passkeys-and-devices.md#agent-instructions)). The approved text ends what the server says about itself, for each of that member's clients whose token may read notes, in the workspace the note is in. A sentence says that the member wrote it, and it stands between `<member_instructions>` and `</member_instructions>`. The panel in Settings shows the same block, that sentence and the tags included. Angle brackets in the note are sent as ‹ and ›, so the text can't close its block or look like the server's own. Characters that show nothing or change the reading order are left out. At most 4,000 characters go out, and then a line says that the note is longer. Nothing goes out while the text isn't the approved one, or when the note is empty, archived, deleted or encrypted. A client reads this when it connects.

A client may change that note as its access allows, like any other note. The change stops the text until the member approves the new one.

**Failures.** "not found" for a missing record, the validation message for an invalid one, and for publishing, the list of unreachable links. A missing scope is a 403 before the message is read, with the scopes the token has.

**The "MCP clients" subpage.** The last row of Settings, "Sign-in and devices" opens "MCP clients" (route `settings/sign-in-and-devices/mcp-clients`). It always shows the same rows. A "Server address" row shows the server's `/mcp` address with a Copy button and the hint "Give an MCP client this address and a device token.". A "Device token" row, with the hint "Make one under Apps and tokens.", links to "Apps and tokens" on the "Sign-in and devices" tab. On the desktop app, when it holds keys to encrypted collections, the "Add MCP token with keys" form follows. Last comes the group "Changes they made".

**Undo in the app.** Every write by a client is recorded as an action. The "Changes they made" group lists them, 8 a page, with the shared pager ("1–8 of 10", Previous page and Next page), or "No changes yet" when there are none. An action that can still be undone has an Undo button, and one already undone reads "Undone". Undo puts the record back as it was. Writes to an end-to-end encrypted collection appear with the summary "<name> (end-to-end encrypted)" and no text. One that made, changed, moved or archived a note has Undo, and so has a new event. The server keeps the note's earlier ciphertext for 24 hours or until the note changes again, and the app puts it back. The client can't, and the answer to its write says so in `undo`. A change to an encrypted event that is already there, its deletion, and a write to an encrypted extension record have no Undo ([approve a device](../encryption/approve-a-device.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Read-only token | Only list and get tools and resources. | Changed in Settings, from the next request. |
| Suggest token | The same tools as a write token; each write waits. | Changed in Settings, from the next request. |
| Write token | Create, update and, for tasks, complete and reopen. | Changed in Settings, from the next request. |
| `publish:notes` | Publish tools appear. | Not changeable. |
| Token with keys | Reads (and optionally changes) the chosen encrypted collections. | Revoke to change. |
| Several workspaces | Header names the workspace. | A scoped token cannot switch. |
| Extension tools | Appear after the extension is installed and enabled. | Disabling the extension registers it again with no tools, so they leave the next list. This needs a workspace owner or admin; for a member the request fails and the tools stay until an admin disables or uninstalls the extension. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not applicable: the user is not at the app. | Not applicable. |
| Click outside | Not applicable. | Not applicable. |
| Navigate away | Not applicable. | Not applicable. |
| Switch workspace | The app's workspace does not affect a client; it names its own. | Same. |
| Window hidden or closed | No effect. The server works without the app open. | No effect. |
| Server unreachable | The client reports the error; nothing was changed. | A write whose answer was lost may or may not have been applied. A create can be [sent again](#repeated-creates), with the exceptions listed there. |
| Signed out | Signing out of the app does not end a client's token. | Same; revoke the token to stop it. |
| Key unavailable | Encrypted collections are not reachable without a token with keys. | Same. |
| Changed elsewhere | A client reads the current record. | A change that replaces a note's text is refused when that text changed after the client read it. Any other update replaces the fields it sends, without a conflict check. |
| Deleted elsewhere | "not found". | "not found". |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** A client has the token's scopes in the token's workspace and nothing more. The one addition is what the member [allowed when it asked](../ai/agent-access.md). A tool the token cannot use is hidden and refused if called.

**Encryption.** The server cannot read an encrypted collection; a token with keys can. Only the person can undo such a write, in the app, and only a note's or a new event's.

**Offline and sync.** The server is online only. A client has no outbox.

**Other devices and members.** A client's change reaches the app's windows through the change feed within 30 seconds ([records and sync](../foundations/records-and-sync.md#the-change-feed)).

**History and undo.** Each write is recorded and undoable from Settings, Sign-in and devices, "MCP clients", under "Changes they made"; an undo of a change that was since edited in the app is not confirmed.

**Containers.** `notes_create` places a note, folder or section by parent, and `notes_move` moves it.

**Archived and locked state.** `notes_list` lists archived notes, not active ones, when `archived` is true, and `notes_archive` archives. Whether `notes_update` refuses an archived note is Not confirmed.

**Workspace folder.** A client's note appears in the desktop app's workspace folder after the next sync.

**Publishing.** `notes_publish` and `notes_unpublish` need `publish:notes` and the same confirmations as the app.

**Extensions.** Extension tools are added per installed extension, behind the extensions scopes.

**AI and MCP.** This is the MCP side. The app's AI uses a different route.

**Notifications and webhooks.** A client's change fires the same webhooks as the app's.

**Preferences.** Dates follow the workspace's time zone.

## Edge cases

- **Wrong method.** A client that tries GET for a stream is told only POST is supported.
- **Token in the address.** A query string containing `aqm_` is refused with a 400. Tokens are read only from the `Authorization` header.
- **Large lists.** The resource list is capped at 200 notes.
- **Publishing needs two calls.** A client that does not repeat with `confirm` never publishes.
- **Hidden tools.** A client that remembers an older tool list and calls a tool its token lost gets a 403.

## Open questions and verification

- **Not confirmed:** whether undo of a client change that was since edited in the app overwrites the newer edit.
- Kept tests, contract cases in `crates/aquamarine-contract/tests/cases/mcp.rs`: "mcp/refusals", "mcp/initialize", "mcp/json-rpc-errors", "mcp/scopes", "mcp/tool-calls", "mcp/project-writes", "mcp/today", "mcp/writes-are-recorded", "mcp/saved-tasks-and-events-name-their-day", "mcp/resources", "mcp/publication-tools", "mcp/extension-tools", "mcp/oauth-sign-in". The docs page lists the served tools, built from the same definitions (`reference` in `crates/aquamarine-server/src/routes/ai/endpoint.rs`). "sealed/today-marks-encrypted-events" in `sealed.rs` covers `today` in an end-to-end encrypted calendar.
- Kept tests for a create sent again: "repeated-creates/answer-with-the-first-item", "repeated-creates/leave-no-trace", "repeated-creates/at-the-same-moment", "repeated-creates/do-not-wait-for-other-clients", "repeated-creates/of-the-same-client-only", "repeated-creates/need-the-first-item", "repeated-creates/an-unknown-argument", "repeated-creates/a-separate-one", "repeated-creates/a-waiting-suggestion", "repeated-creates/at-the-limit" and "repeated-creates/start-no-workflow" in `repeated_creates.rs`, and "sealed/key-token-creates-again" in `sealed.rs`.
- No kept test covers the 200-note limit.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
