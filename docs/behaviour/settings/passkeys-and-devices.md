# Passkeys and devices

## Summary

The "Account" tab of Settings has two groups about how the user signs in: "Passkeys" and "Devices". Passkeys can be added, renamed and removed here. Devices lists the device tokens and browser sessions of the user's sign-in identity, creates new device tokens and signs sessions out. Settings and its tabs are described in [preferences](preferences.md); sign-in is in [sign in](../start/sign-in.md) and signing out the current device in [sign out](../start/sign-out.md).

Both groups belong to the person, not to the workspace: they show the same list in every workspace the person is in. Nothing here is queued. Each action goes to the server and waits for its answer.

The Devices group also shows the account-key controls for encrypted data (approved devices, tokens that carry keys, "Revoke and re-key"). Those are owned by [account key](../encryption/account-key.md) and [approve a device](../encryption/approve-a-device.md); this document only names them. It also lists "Changes from MCP clients", which belongs to [MCP server](../external/mcp-server.md).

## The simple case

The user opens Settings, then "Account". Under "Devices" they type "Phone" in "Device name" and press "Create". A row "New token" shows a long token once. A row "Phone" appears with a "Sign out" button. The user pastes the token into the phone app and signs in.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Dirty: edit a passkey name or the device name
    Dirty --> Waiting: Enter or focus leaves, or Create
    Waiting --> Listed: server accepts
    Waiting --> Listed: server refuses (error note)
    Listed --> Confirming: Remove or Sign out
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
    Listed --> Registering: Add (web app)
    Registering --> Waiting: browser makes the passkey
    Registering --> Listed: dialog cancelled
    Listed --> Opened: Open in browser (desktop app)
```

### Starting

Opening the tab reads passkeys, devices and MCP changes. The groups fill in as the answers arrive.

**Passkeys.** One row per passkey: the name as the row label, the hint "added <time ago>", a name field (at most 60 characters, label "Passkey name") and "Remove". With none: "No passkeys" with the hint "Sign-in uses email codes until you add one." The last row is "Add a passkey" with the button "Add" in the web app, or "Open in browser" in the desktop app and in a browser without passkey support.

**Devices.** One row for each device token: its name (or "Device"), a hint listing "added <time>", "used <time> from <address>", "expires <date>", the collections it holds keys for, and "this one" for the session in use. Rows other than the current one have "Sign out". "New device token" has a name field (placeholder "Device name", at most 60 characters) and "Create"; its hint is "For another desktop, a phone or the browser extension." Browser sessions are in a second list headed "Browsers", with the address and browser name, and "Sign out" on those other than this one.

### Ending at once

Leaving a passkey name unchanged or blank sends nothing and the field keeps what was typed. "Create" with an empty name makes a token named "Device". Cancelling a confirmation changes nothing.

### Becoming extended

Editing a name makes the field dirty; nothing is sent until it commits.

### While extended

The rest of the screen works. The lists do not refresh by themselves.

### Finishing

**Rename a passkey.** Sends on Enter or when focus leaves. The server's name replaces the row.

**Remove a passkey.** Asks `Remove <name>?` with the body "You can still sign in with an email code.", buttons "Remove" and "Cancel". The row disappears when the server accepts.

**Add a passkey.** "Add" asks the server for a registration challenge and opens the browser's passkey dialog. When the browser makes the passkey, it is sent to the server and a row named "Passkey" appears; the user can rename it. Cancelling the dialog changes nothing and shows no note. The server accepts a passkey only from its own web address, so in the desktop app "Open in browser" opens the web app's Account tab (`<server>/<workspace id>/app/settings/account`) in the system browser, where "Add" works.

**Create a device token.** The server answers with the token once. The row "New token" with the hint "Paste it into the app or MCP client. It is shown once." shows it and the new device is added at the top of the list. The token is not shown again after the tab closes. The name field clears.

**Sign out a device or browser.** Asks `Sign out <name>?` with "Sign out" and "Cancel". When the server accepts, the row disappears and that session stops working. The current session cannot be signed out here; the server refuses it too.

A refusal shows an error note with the server's message for 6 seconds and leaves the list as it was.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Current session | No "Sign out" button; marked "this one". | No effect. |
| Token made by a limited token | A token cannot grant a scope it lacks; the server refuses with an error. | No effect. |
| Desktop app | Also shows the controls that make tokens carrying keys, when the account key is held. "Add a passkey" opens the web app instead. | No effect. |
| Web app | The key controls are not shown. "Add a passkey" registers in place. | No effect. |
| Narrow window | Same. | No effect. |
| Encrypted workspace | Same, plus key controls on the desktop. | No effect. |
| Member, admin or owner | Same for all. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not revert a name field. |
| Click outside | A confirmation dialog treats it as Cancel. | Commits a passkey name. |
| Navigate away | The tab closes. A displayed new token is lost. | The typed name is lost unless focus left first. A request already sent completes. |
| Switch workspace | The lists are read again; they are the same. A displayed token is lost. | Typed text is lost. |
| Window hidden or closed | Nothing to keep. A displayed token is lost. | Hiding commits a passkey name; closing loses it. |
| Server unreachable | Reading fails with an error note. | The action fails with an error note; nothing is queued. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | The key controls show nothing. | Cannot happen for passkeys and plain tokens. |
| Changed elsewhere | Shown when the tab is opened again. | An action on a row already removed elsewhere is refused as not found. |
| Deleted elsewhere | The row stays until the tab is reopened. | The action is refused as not found. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Account tab, with the lists as the server last answered. A token shown once is not recoverable; the user makes another.

## Interactions with other systems

**Permissions.** Any member can create tokens and sign devices out; there is no role check. A token needs `write:settings`, and cannot make a token with more scopes than its own.

**Encryption.** Passkeys and device tokens are not encrypted. Tokens that carry keys and "Revoke and re-key" belong to the encryption documents.

**Offline and sync.** Not queued. Offline, the groups show an error or stay empty.

**Other devices and members.** A device signed out here stops working at its next request and returns to sign-in. Other members do not see these lists.

**History and undo.** None. A signed-out device must sign in again. A removed passkey cannot be restored.

**Containers.** Passkeys and sessions belong to the person. A token made here is bound to the workspace open when it was made, unless it has full access.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** A token can be made for an extension; extension tokens are not listed here (see Open questions).

**AI and MCP.** A device token pasted into an MCP client is how it signs in ([MCP server](../external/mcp-server.md)). "Changes from MCP clients" lists what those clients changed, with "Undo".

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- **Signing out the desktop app itself** is done from the sidebar, not here ([sign out](../start/sign-out.md)).
- **Names.** A passkey name is limited to 60 characters here and 80 by the server.
- **An expired token** stays in the list until signed out.
- **Browser name** is cut to 60 characters.

## Open questions and verification

- **Not confirmed:** a full registration with a real authenticator; the client test stubs the browser's dialog.
- **Looks like a bug: extension tokens are not listed.** Sessions of kind "extension" do not show under Devices.
- **Product question:** can a plain member really make tokens?
- Kept tests: `clients/app/test/settings_sections.test.tsx` "shows a new device token once and offers no sign out for the current device". Server: `test/integration/api_settings_test.rb` "devices list every session, hand out a token once and refuse to drop the current one"; "passkeys register against a signed challenge, rename and delete".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
