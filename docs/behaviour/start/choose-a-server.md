# Choose a server

## Summary

The first screen of the desktop app asks which Aquamarine server to use. The user types the server's address and presses "Continue". The app asks the server who it is and which sign-in methods it offers, remembers the address on this device, and moves on to [sign in](sign-in.md). It is the first gate in the [gate order](../foundations/navigation.md#starting).

The web app never shows this screen. The server that serves the web app writes its own address, a device token and the chosen workspace into the browser's storage before the app starts, so the web app starts already connected and signed in.

## The simple case

The user opens the desktop app for the first time. The screen says "Aquamarine" with "Connect to your server" under it and one field, "Server", already containing "https://" and focused. They type the rest of the address and press "Continue" (or Enter). The button is disabled while the app asks the server. A moment later the sign-in screen appears and starts the sign-in method this server offers.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Empty: Continue with a blank or invalid address (error, nothing sent)
    Empty --> Typing: first change to the field
    Typing --> Checking: Continue
    Checking --> Typing: not reachable or not Aquamarine (error shown)
    Checking --> Saved: server answers as Aquamarine (commit)
    Saved --> [*]: sign-in screen
```

### Starting

The screen opens when this device has no server address saved, which is also the case after "Change server" on the sign-in screen. The field shows "https://" and nothing after it. Nothing is saved or sent.

### Ending at once

Pressing "Continue" with text that does not parse as an `https://` address with a host name (including the untouched "https://"), or an `http://` address outside this computer and the local network, sends nothing and shows "Enter the address of your Aquamarine server, starting with https://" under the field. The field keeps its text.

### Becoming extended

Typing in the field makes it dirty. Pressing "Continue" or Enter with a valid-looking address starts the check: the button is disabled and the app asks the server (`GET /api/v1/server`). Spaces at both ends and trailing slashes are removed first.

### While extended

- The app waits for the server's answer for up to 20 seconds. The user can edit the field meanwhile, but the check runs with the address as it was when "Continue" was pressed.
- Enter in the field is not disabled while the check runs: it starts a second check with the field's current text. Whichever check saves last wins.

### Finishing

- **The server answers as Aquamarine.** The address (cleaned as above) is saved on this device together with whether the server offers GitHub sign-in and emailed codes ([sign in](sign-in.md)). The screen is replaced by sign-in.
- **The server answers with JSON whose `name` is not "Aquamarine".** The error "That address is not an Aquamarine server." shows under the field. Nothing is saved.
- **The server answers with a success status but not JSON** (for example an HTML page). The error "Unexpected reply from <address> (<status>)" shows under the field. Nothing is saved.
- **The server cannot be reached** (wrong address, no network, timeout). The error "Could not reach <address>" shows under the field, with the cleaned address. Nothing is saved.
- **The server answers with an error status (400 or above).** The error shows the `error` text from the JSON body, or "Request failed (<status>)" when there is none. Nothing is saved.

The saved address survives closing the app and [signing out](sign-out.md). A different server can be chosen later with "Change server" on the sign-in screen, which forgets the address and its sign-in methods and returns to this screen.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Desktop app | Screen shown when no address is saved. | No effect. |
| Web app | Screen never shown; the server's address is pre-filled by the page that starts the app. | Cannot happen. |
| Address typed with a trailing slash | Slashes removed before saving. | No effect. |
| Address starting with `http://` | Accepted only for this computer (`localhost`, `127.x`, `::1`) and the local network (`10.x`, `172.16.x` to `172.31.x`, `192.168.x`, `169.254.x`, IPv6 `fc00::/7` and `fe80::/10`, `.local` names). Any other host shows the https message. | No effect. |
| Server with GitHub configured | Saved: GitHub offered, emailed code not offered. | No effect. |
| Server without GitHub but with mail | Saved: emailed code offered. | No effect. |
| Server with neither | Saved: nothing offered; sign-in shows the email step, and sending a code fails with "Emailed codes are not set up on this server." | No effect. |
| Narrow window | Same screen. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect: the check is not cancelled. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: there is nowhere else to go. | Cannot happen. |
| Switch workspace | Cannot happen: no workspace is chosen yet. | Cannot happen. |
| Window hidden or closed | Nothing to keep; the field shows only "https://" after the next start. | The text is lost. If the answer arrived and the address was saved, the app opens on sign-in next time. |
| Server unreachable | Not applicable until "Continue". | Ends the check with "Could not reach <address>". |
| Signed out | Cannot happen: no session exists. | Cannot happen. |
| Key unavailable | Cannot happen: no keys exist yet. | Cannot happen. |
| Changed elsewhere | Cannot happen. | Cannot happen. |
| Deleted elsewhere | Cannot happen. | Cannot happen. |
| Input changes | No effect. | No effect: only the field and "Continue" take input. |

After any of these the user is left on this screen with the address they typed, or, if it was saved, on sign-in.

## Interactions with other systems

**Permissions.** None. The request needs no sign-in.

**Encryption.** None. No keys exist before sign-in.

**Offline and sync.** Not queued: the check waits for the server ([records and sync](../foundations/records-and-sync.md)). Offline, it fails with "Could not reach <address>".

**Other devices and members.** None. The address is kept per device.

**History and undo.** None. To change the address, choose a server again.

**Containers.** None. The address is not part of any workspace.

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** None. The address is a device setting, not a preference.

## Edge cases

- **Address with a path** (for example `https://example.com/aquamarine`) is kept as typed after trailing slashes are removed, and requests go to `<address>/api/v1/...`; whether a server under a path works is not confirmed.
- **A server that is not Aquamarine but answers JSON** is refused by its `name`.
- **Web app on another origin** never reaches this screen; its bootstrap script sets the server to the origin that served it.
- **Spaces inside the host name** fail the address check, so "Enter the address of your Aquamarine server, starting with https://" shows and nothing is sent.

## Open questions and verification

- **Looks like a bug:** Enter in the field is not disabled during a check (`clients/app/src/screens/gate.tsx`, Setup), so a second check can run alongside the first.
- Kept tests: `clients/app/test/store.test.js` "records the server and its sign-in methods"; "rejects a server that is not Aquamarine". `clients/app/test/app.test.tsx` "walks from the server address through an email code to the workspace". Contract cases: "auth/server" (`crates/aquamarine-contract/tests/cases/auth.rs`), and "site/web-app" (`crates/aquamarine-contract/tests/cases/site.rs`), which covers the page that starts the web app signed in and so skips this screen.
- `setServer` has a second message, "Use the server's https:// address; plain http works only on this computer or the local network.", shown when the sign-in screen re-reads the saved address and it no longer passes the check.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
