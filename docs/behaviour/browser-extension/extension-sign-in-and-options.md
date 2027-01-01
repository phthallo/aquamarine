# Extension sign-in and options

## Summary

The browser extension has to be connected to an Aquamarine server before it can capture anything. The connection is made on the extension's options page: the user enters the server address, allows the browser to reach it, and signs in with GitHub or pastes a device token. Once connected, the same page holds "Open settings", which opens the workspace's settings in the web app, and "Sign out". Preferences are not edited in the extension: the options page has no preference fields, only a link to the app's settings.

The extension signs in on its own; it does not borrow the app's session ([sign-in](../start/sign-in.md)). Email codes are not offered in the extension. What the extension does after connecting is described in [capture from the browser](capture-from-the-browser.md).

The options page opens inside the browser's extension settings, not in a tab of its own.

## The simple case

The user installs the extension, clicks its toolbar button and presses "Set up". The options page opens. They type `https://notes.example.org` in "Server" and press "Sign in with GitHub". The browser asks for permission to reach that address, and they allow it. The page shows an 8-character code and the button "Copy code and open GitHub". They press that, confirm the code on GitHub, and return. The page reads "Signed in as <name>". The toolbar badge shows the unscheduled count.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NoServer
    NoServer --> Probing: server address entered and saved
    Probing --> NoServer: not an Aquamarine server (error shown)
    Probing --> SignIn: server answers
    SignIn --> Waiting: Sign in with GitHub, code shown
    Waiting --> SignIn: GitHub refuses or code expires
    Waiting --> Connected: GitHub approves
    SignIn --> Connected: device token accepted
    Connected --> SignIn: Sign out
    Connected --> Probing: server address changed
```

### Starting

The user reaches the page from the popup's "Set up" button, or from the browser's extension settings. The fields shown are:

- **Server**, an address field. Change it and leave the field (or press Enter) to save.
- **Sign in with GitHub**, shown from the start. It is hidden once a saved server says that it does not offer GitHub. Pressing it with no address marks "Server" as required.
- **Use a device token instead**, a collapsed section with a "Device token" field (hidden characters), the hint "Make one in Aquamarine under Settings, Sign-in and devices." and a "Connect" button.
- After connecting: **Workspace** (only when the person has two or more), **Open settings** and **Sign out**.

Nothing is stored until the user acts. The server address is kept in the browser's extension storage on this device only.

### Ending at once

- Leaving "Server" empty or unchanged saves nothing.
- An address that is not `https://` is refused with "Use the server's https:// address; plain http works only for localhost." Plain http is accepted only for `localhost`, `127.0.0.1` and `[::1]`; unlike the app, the extension does not accept other private network addresses.
- Pressing "Connect" with an empty token field does nothing.
- Closing the page at any point before sign-in finishes leaves the extension not connected. A server address already saved stays saved.

### Becoming extended

**Server.** The address is trimmed and trailing slashes are dropped. Saving an address that differs from the stored one clears the stored token, workspace and profile at once, so the old token is never sent to the new server. The extension then asks the server who it is. If the server answers, the extension shows the sign-in choices; when the server does not offer GitHub sign-in, only the device token section is offered and it opens by itself.

The extension holds only optional access to web addresses, and the browser's permission prompt for the server appears when the user presses "Sign in with GitHub" or "Connect", not when the address is saved. If the user refuses, the status reads "Allow access to the server to continue" and nothing else happens. Because the first question to the server can fail before the permission is granted, a failure is not shown: the page still offers GitHub, and choosing it fails with the server's error, such as "That address is not an Aquamarine server."

**GitHub.** Pressing "Sign in with GitHub" asks the server to start a device sign-in named "Browser extension". The page shows the code and "Copy code and open GitHub", and "Waiting for GitHub". Pressing the button copies the code and opens GitHub's code page in a new tab.

### While extended

- The page asks the server whether GitHub has approved, every 6 seconds by default (the server's interval plus one second). If the server says "slow down", the wait grows by 5 seconds.
- The user can close the GitHub tab, or come back later; the page keeps waiting while it stays open.
- The page shows no countdown. If the sign-in expires, the server answers with an error such as "That sign-in has expired. Try again." and the page stops waiting and offers "Sign in with GitHub" again.

### Finishing

**Signing in.** When GitHub approves, the server returns a token limited to the scopes `read:workspace`, `read:tasks`, `write:tasks`, `read:calendar`, `read:routines`, `write:notes` and `write:extensions:saved` (for "Save page", selections and pictures) and `browser:tasks` (for the Task tab), and valid in one workspace: the one the page asked for, the one from before the last sign-in was lost, or the person's oldest. A server from before browser tasks refuses the scope `browser:tasks`; the extension then asks again without it and without `write:extensions:saved`, and sign-in goes on. The extension stores the token, then asks the server for the person's profile and stores that workspace's id.

- If the profile is complete, the page reads "Signed in as <name>", the extension starts its background refresh, and the toolbar badge fills in.
- If the person has no profile yet, the page reads "Finish setting up your profile at <server> first." and the extension is not usable until they have done that in the app ([profile and onboarding](../start/profile-and-onboarding.md)).
- If the person has two or more workspaces, a "Workspace" selector appears. After a device token sign-in, changing it applies from the next request. After a GitHub sign-in, the token works in one workspace only, so changing the selector signs out and starts a new GitHub sign-in for the chosen workspace.

**Device token.** The user pastes a token made in the app under Settings, Sign-in and devices, and presses "Connect". The extension uses it as it is; the token is checked by the profile request. A wrong token shows "Token rejected". The token field is filled with the stored token whenever the page opens and is not cleared after connecting.

**Settings.** "Open settings" opens the workspace's settings in the web app in a new tab ([preferences](../settings/preferences.md)). The page itself and the popup use the workspace's theme, accent, font and density, read when the page opens.

**Signing out.** "Sign out" tells the server to end this device's session (an error from the server is ignored), then clears the token, the workspace and the stored profile from this device. The page returns to the sign-in choices; the server address stays. The next captures show "Not connected". Captures still waiting for the server are not cleared; they go out after the person signs in again to the same server and workspace ([capture from the browser](capture-from-the-browser.md)).

**Rejected token.** When the server answers any request with a 401, the extension clears the token and keeps the server address and workspace. The options page then opens on the sign-in choices, and the popup's "Sign in again" link opens it. Captures made meanwhile wait and go out after the next sign-in to the same server and workspace.

**Sign-in without browser tasks.** A token without `browser:tasks`, such as one from before browser tasks existed, cannot run a task. The Task tab opens, reads "This sign-in can't run tasks" and shows "Sign in again". The button ends the old GitHub sign-in, keeps the server address and workspace, and opens the options page on the sign-in choices. A token that was pasted is only cleared from the extension, not ended on the server. When the new sign-in finishes, the Task tab reloads and starts the task. It asks in the same way when the extension is signed out.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| GitHub sign-in | Code shown on this page; approval on GitHub's site. | Closing the page stops waiting. |
| Device token | Token pasted; no GitHub needed. | No effect. |
| Email code | Not offered in the extension. Use a device token made in the app. | Not applicable. |
| Server without GitHub sign-in | Only the device token section, opened. | No effect. |
| One workspace | No "Workspace" selector. | No effect. |
| Two or more workspaces | "Workspace" selector, first workspace chosen. | Device token: applies to the next request only. GitHub sign-in: starts a new sign-in for that workspace. |
| Chrome or Firefox | Same. The options page appears in the browser's extension details. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the page; the browser may close the options panel. | Same. The sign-in code stays valid on GitHub until it expires. |
| Click outside | Nothing is saved except a server address already committed. | Waiting stops when the page closes. |
| Navigate away | Same as closing the page. | Same. The extension is not connected. |
| Switch workspace | Applies to the next request. | A request in flight goes to the previous workspace. |
| Window hidden or closed | Same as navigating away. | Waiting for GitHub stops. The code, if still valid, can be used with a new page. |
| Server unreachable | The server step shows "Can't reach the server" or the probe error. | The wait ends with an error and the GitHub button returns. |
| Signed out | Already signed out. | Cannot happen while signing in. After connecting, "Sign out" ends it. |
| Key unavailable | Cannot happen. The extension holds no encryption key. | Cannot happen. |
| Changed elsewhere | The theme, accent, font and density are read when the page opens; a change made in the app shows after reopening. | The page does not refresh. |
| Deleted elsewhere | If the token was revoked in the app, the profile request fails with "Token rejected" on this page, or "The server rejected the token. Make a new one under Settings, Sign-in and devices." in the popup. | The next request fails the same way. |
| Input changes | Not applicable. | Not applicable. |

A rejected token (401) does not sign the extension out by itself. The stored token stays until the user signs out or signs in again.

## Interactions with other systems

**Permissions.** The browser asks for access to the server's address once; this is the only permission the extension requests at run time. A device token made in the app is full access. A scoped token must include `read:workspace` for the profile ([API tokens](../external/api-tokens.md)). Any member can use the extension.

**Encryption.** The extension holds no encryption key. Signing in with it never unlocks encrypted content, and it never shows encrypted content.

**Offline and sync.** None. The server address, token, workspace and profile are kept on this device in the browser's storage. Sign-in needs the server to be reachable. See [records and sync](../foundations/records-and-sync.md) for what the app does instead.

**Other devices and members.** A device token sign-in uses a session made in the app. A GitHub sign-in creates an "extension" session; the Devices group on the Sign-in and devices tab lists only device and browser sessions, so the extension's does not appear there and cannot be revoked from the app (bug-triage #77).

**History and undo.** Not applicable.

**Containers.** Not applicable.

**Archived and locked state.** Not applicable.

**Workspace folder.** Not involved.

**Publishing.** Not involved.

**Extensions.** The extension's own storage is separate from an app extension's ([manage extensions](../extensions/manage-extensions.md)).

**AI and MCP.** Not involved.

**Notifications and webhooks.** None sent by sign-in.

**Preferences.** The workspace's "Sync integrations every" is also how often the toolbar badge refreshes (15 minutes by default; at least 1 minute for the badge, 5 for the setting). The options page edits no preference. Earlier builds showed the preference groups (including "Search answers") here; they were replaced by "Open settings".

## Edge cases

- **Trailing slashes.** They are dropped. A path in the address is kept.
- **Address refused permission.** The server address is already saved when the permission is refused. Reopening the page shows it, still unconnected.
- **Server changed after sign-in.** Saving a different address signs the extension out of the old server on this device at once (token, workspace and profile cleared, no request sent to the old server) and shows the sign-in choices for the new one.
- **GitHub code lost.** If the user loses the code, pressing "Sign in with GitHub" again starts a new one.
- **Two pages open.** Signing in on one does not update the other until it is reopened.
- **Token shown once.** The app shows a new device token only at creation. A lost token cannot be read back; make a new one.

## Open questions and verification

- **Product call: the app's token form makes full-access tokens only.** The extension is told to use "a device token", with no way to limit it from the app. See [API tokens](../external/api-tokens.md).
- **Not confirmed:** whether the browser keeps the optional access after the extension updates.
- **Not confirmed:** whether a 401 should send the user back to sign-in; today the popup says to make a new token under Settings, Sign-in and devices and nothing more (bug-triage #41).
- Kept tests: `clients/app/test/extension_outbox.test.js` "signs in on a server from before browser tasks without their scope"; `clients/app/test/extension_task_start.test.js`; `clients/app/test/extension_popup.test.js` "opens the Task tab when the sign-in can't run tasks".
- No test covers the sign-in page, the permission request or the sign-out. The server's side of the GitHub device sign-in is covered by the contract cases `auth/session-github-device-not-set-up` and `auth/session-create-scoped` in `crates/aquamarine-contract/tests/cases/auth.rs`, owned by [sign-in](../start/sign-in.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
