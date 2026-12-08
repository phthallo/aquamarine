# API tokens

## Summary

An API token lets another program act in a workspace as the person who made it: the browser extension, a script calling the REST API, or an MCP client ([MCP server](mcp-server.md)). A token is made in the app under Settings, Sign-in and devices, in the "Apps and tokens" group, is shown once, and is pasted into the other program. It can be limited by scopes to some kinds of data and to reading or writing, and it works in one workspace.

This document covers the person's side: making, using and revoking a token, and what a client can do with each scope. The routes and payloads belong to the server's contract tests and are not described here ([README](../README.md)).

## The simple case

The user opens Settings, Sign-in and devices, presses "Add device token", types "Home server" in "Device name" and presses "Create". A row "New token" appears with the token and the hint "It is shown once." They copy it and paste it into the other program. The program acts as the user in this workspace, with full access. The device appears in the "Apps and tokens" list as "Home server" and can be signed out later.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Form
    Form --> Form: empty name (nothing sent)
    Form --> Creating: Create
    Creating --> Shown: server accepts (token shown once)
    Creating --> Form: server refuses (error note)
    Shown --> Listed: user leaves or reloads (token gone)
    Listed --> Confirming: Sign out
    Confirming --> Listed: Cancel
    Confirming --> Revoked: confirm
```

### Starting

In Settings, Sign-in and devices, the "Apps and tokens" group lists the device tokens (or "No device tokens") and ends with an "Add device token" button. It opens "New device token": a "Device name" field (up to 60 characters), "Create" and "Cancel". The "MCP clients" row at the end of the same tab opens a subpage that shows "Add MCP token with keys" on the desktop app only, when the workspace has an encrypted collection that this device holds the key for (see Encryption).

A token can also be made through the API itself, by a client that already holds a suitable token, with a name, optional scopes and an optional expiry. That is the only way to make a limited token from the app's own screens other than the key form below.

### Ending at once

- "Cancel" closes the form and creates nothing.
- Leaving the screen with the form untouched creates nothing.
- "Create" with an empty name is not stopped: the server names the token "Device".

### Becoming extended

Pressing "Create" sends one request with the name only. The app's form has no scope choice, so the token it makes is full access: every scope of every family. The "New token" row shows the new token and the hint above, and the form closes. This is the only time the token can be read; the server keeps only a hash.

### While extended

- The token stays on screen until the user leaves the screen or reloads. Copy it before.
- A second token can be made at once; each is shown once.
- Nothing about the token has been used yet; it works from the moment it is created.

### Finishing

**Using a token.** The other program sends it as `Authorization: Bearer <token>`, and names the workspace with `X-Aquamarine-Account` (or an `account_id` parameter) when the person has more than one. A token with keys (it starts with `aqm_`) must never be put in a web address: a request whose query string contains `aqm_` is refused with a 400 "send the token in the Authorization header, not the URL". Cookies never sign in an API or MCP call.

**What a scope allows.** Scopes are "read" or "write" for each family: notes, tasks, projects, routines, tags, calendar, focus, notifications, workspace, settings and extensions. There is one more, `publish:notes`, which allows publishing and taking down. Read lets a client list and get records of that family; write lets it create, change and delete them. A write scope does not include the matching read. The change feed and search answer only the families a token can read. The person's profile and workspace details need `read:workspace`; changing preferences needs `write:settings`.

**What a refusal looks like.** A call outside the token's scopes gets a 403 whose message names the missing scope ("scope write:tasks required") and lists the scopes the token has. A token with no scopes at all is refused on every route. Some routes are never open to scoped tokens: the AI routes and the collection key routes refuse even a token that has every scope. A route with no scope rule at all refuses every scoped token.

**One workspace.** A scoped token works only in the workspace it was made in; asking for another gives "not found".

**Handing out tokens.** A full token can make full tokens, scoped tokens and extension tokens. A scoped token can make tokens only with scopes it already has ("this token cannot grant write:tasks"), so a token cannot widen itself.

**Expiry.** A device token does not expire unless it was made with an expiry. A token with keys lasts at most 365 days; the form offers 7, 30, 90 and 365 days.

**Failed checks.** Only tokens that start with `aqm_` (tokens with keys) are counted. More than 20 wrong ones in 10 minutes from one address makes the server answer every further `aqm_` check from that address with a 429 "too many failed token checks; try again later". Wrong ordinary device tokens are not counted and never limited. The count is kept in memory and a server restart clears it.

**The list.** Each row's hint reads "added <when>", then "used <when> from <address>" once the token has been used, "expires <date>" when it has an expiry, "keys for <extension>/<collection>" for a token with keys, and "this one" for the device in use. Browser sessions are listed separately under "Browsers".

**Revoking.** In the list, "Sign out" on a device asks "Sign out <label>?" and ends that token at once. Any program using it then gets a 401. The current device has no "Sign out" button in this list (the server also refuses it with "This device is the one you are using. Sign out instead."). "Revoke and re-key" is shown for a token with keys, on the desktop app only (see Encryption).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Made in the app's form | Full access. | The scopes cannot be changed afterwards. |
| Made through the API with scopes | Only those scopes, only that workspace. | Cannot be changed; make a new one. |
| Extension kind | A token tied to one installed extension and its records. | Not changeable. |
| Token with keys | Only the chosen encrypted collections, read or read and write, plus expiry. | Not changeable; revoke it. |
| Name over 60 characters | The field stops at 60. | Not applicable. |
| Web or desktop app | The device token form works the same; the keys form and "Revoke and re-key" are desktop only. | No effect. |
| Browser extension GitHub sign-in | A token with five scopes (`read:workspace`, `read:tasks`, `write:tasks`, `read:calendar`, `read:routines`) in one workspace. Its session is kind "extension" and is not listed (see Open questions). | Not changeable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Nothing is created. | The token already made stays valid; closing a confirmation with Escape cancels the sign-out. |
| Click outside | Nothing is created. | A token on screen is lost if the user leaves; it still works. |
| Navigate away | Nothing is created. | The token disappears with the screen. Make a new one if not copied. |
| Switch workspace | The list changes to the other workspace's devices. | A token already made works only for the workspace it was made in. |
| Window hidden or closed | Nothing is created. | A token on screen is lost; the one made still works. |
| Server unreachable | "Create" fails with an error note. | A sign-out fails with an error note and the token stays valid. |
| Signed out | The form is gone. | A token made stays valid; signing out of the app does not revoke it. |
| Key unavailable | The keys form shows no collections it can use. | A token with keys keeps working; it holds its own copy of the keys until revoked. |
| Changed elsewhere | The list is read when the screen opens. | A token revoked elsewhere still shows until the list is read again. |
| Deleted elsewhere | As above. | Signing out an already revoked device shows the server's message. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Making or signing out a token needs a signed-in session, or a token with `write:settings`. A token acts with the member's rights, narrowed by its scopes. Scopes are checked before any request reaches the data. Whether a role (owner or member) limits making tokens, and what happens to a removed member's tokens, are not confirmed.

**Encryption.** A normal token never sees the content of an encrypted collection; the server cannot read it either, except while a member has given it a key copy of the collection for one workflow, which lets it read the collection during that workflow's runs ([workflows](../workflows.md#key-copies)). A token with keys, made on the desktop app by a full session that holds the account key, carries the keys of the chosen collections so an MCP client can read (and optionally change) them. It reaches only pages, calendar events and extension records. Revoke and re-key replaces the keys of those collections so the old token's copy no longer works.

**Offline and sync.** Token management needs the server. A client using a token has no outbox of the app's kind; a failed call is the client's to retry ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** The list of devices is the person's own. Other members do not see it. A new token appears in the person's other windows after the list is read again.

**History and undo.** Revoking cannot be undone: make a new token. Changes made through MCP with a token can be undone, see [MCP server](mcp-server.md).

**Containers.** Not applicable. A token is bound to a workspace, not to a folder or project.

**Archived and locked state.** Reading an archived record needs the same read scope. Locked records are not readable by a normal token.

**Workspace folder.** Not involved.

**Publishing.** Publishing and taking down through the API need `publish:notes` as well as write. See [published pages for visitors](published-pages-for-visitors.md).

**Extensions.** An extension token can use only the records of its own extension, behind `read:extensions` or `write:extensions`.

**AI and MCP.** The in-app AI is not reachable with a token. The MCP server uses the same scopes.

**Notifications and webhooks.** Changes made with a token fire the same webhooks and notifications as changes made in the app. Webhooks are described in [webhooks](../settings/webhooks.md).

**Preferences.** None.

## Edge cases

- **Docs and the screen disagree.** The REST and MCP docs say to "give it only the scopes the client needs". The device token form has no scope choice; only the API, the browser extension's GitHub sign-in and the keys form can make limited tokens.
- **Lost token.** It cannot be shown again. Make a new one and sign out the old.
- **Token in a web address** is refused and the 400 does not say which parameter. Use the header.
- **Browser sessions** are listed separately, under "Browsers". They are not API tokens and expire after 30 days. The web app's own session is a device named "Web app".
- **Several workspaces.** A full token works in every workspace of the person, chosen with the header; a scoped token only in its own.
- **Name reuse.** Names need not be unique.

## Open questions and verification

- **Looks like a bug (low): no scope choice on the device token form.** The docs promise one. `clients/app/src/screens/settings/devices.tsx` posts only the name (bug-triage #40). Product call: add a scope picker, or change the docs.
- **Looks like a bug (low): the failed-token limit covers only `aqm_` tokens.** `crates/aquamarine-server/src/auth.rs` counts failures only on that path, so guesses at ordinary device tokens are never limited.
- **Looks like a bug (low): extension sessions are not listed.** The Devices list reads kinds "device" and "browser" only (bug-triage #77).
- **Not confirmed:** whether removing a member revokes their tokens at once or only blocks them. Whether a role limits making tokens: the server checks only a session or `write:settings`.
- Kept tests, contract cases in `crates/aquamarine-contract/tests/cases/auth.rs`: "auth/refuses-missing-and-unknown-tokens", "auth/refuses-key-tokens-in-the-query", "auth/read-scopes", "auth/write-scopes", "auth/scoped-token-stays-in-its-workspace", "auth/key-token-reaches-only-records", "auth/session-create-scoped".
- `crates/aquamarine-contract/tests/cases/settings.rs` "settings/devices" and "settings/devices-refusals" cover the list, one-time display and the refusal to drop the current device; they are owned by [passkeys and devices](../settings/passkeys-and-devices.md). The docs list matches the served tools: `the_docs_reference_matches_the_served_tools` in `crates/aquamarine-server/src/routes/ai/endpoint.rs`. No kept test covers the failed-check limit or the 365-day limit of a token with keys.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
