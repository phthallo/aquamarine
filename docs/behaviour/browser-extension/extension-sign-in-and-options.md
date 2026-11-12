# Extension sign-in and options

## Summary

The browser extension has to be connected to an Aquamarine server before it can capture anything. The connection is made on the extension's options page: the user enters the server address, allows the browser to reach it, and signs in with GitHub or pastes a device token. Once connected, the same page shows the workspace's preferences and lets the user change them. It also holds "Sign out".

The extension signs in on its own; it does not borrow the app's session ([sign-in](../start/sign-in.md)). Email codes are not offered in the extension. What the extension does after connecting is described in [capture from the browser](capture-from-the-browser.md).

The options page opens inside the browser's extension settings, not in a tab of its own.

## The simple case

The user installs the extension, clicks its toolbar button and presses "Set up". The options page opens. They type `https://notes.example.org` in "Server" and press Enter or move away. The browser asks for permission to reach that address, and they allow it. The page shows "Sign in with GitHub". They press it; the page shows an 8-character code and the button "Copy code and open GitHub". They press that, confirm the code on GitHub, and return. The page now reads "Signed in as <name>" and shows the preferences. The toolbar badge shows the inbox count.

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
- **Sign in with GitHub**, shown after a server is saved, unless the server does not offer GitHub.
- **Use a device token instead**, a collapsed section with a "Device token" field (hidden characters), the hint "Make one in Aquamarine under Settings > Devices." and a "Connect" button.
- After connecting: **Workspace** (only when the person has two or more), **Sign out**, and the preference groups.

Nothing is stored until the user acts. The server address is kept in the browser's extension storage on this device only.

### Ending at once

- Leaving "Server" empty or unchanged saves nothing.
- Pressing "Connect" with an empty token field does nothing.
- Closing the page at any point before sign-in finishes leaves the extension not connected. A server address already saved stays saved.

### Becoming extended

**Server.** Saving a new server address first asks the browser for permission to reach it (the extension holds only optional access to web addresses). If the user refuses, the status reads "Allow access to the server to continue" and nothing else happens. Then the extension asks the server who it is. If the address does not belong to an Aquamarine server, the page reads "That address is not an Aquamarine server." and stays on this step. If the server answers, the extension shows the sign-in choices; when the server does not offer GitHub sign-in, only the device token section is offered and it opens by itself.

If that first question fails before the permission is granted, the page cannot tell, so it still offers GitHub. Choosing it then fails with the server's error.

**GitHub.** Pressing "Sign in with GitHub" asks the server to start a device sign-in named "Browser extension". The page shows the code and "Copy code and open GitHub", and "Waiting for GitHub". Pressing the button copies the code and opens GitHub's code page in a new tab.

### While extended

- The page asks the server whether GitHub has approved, every 6 seconds by default (the server's interval plus one second). If the server says "slow down", the wait grows by 5 seconds.
- The user can close the GitHub tab, or come back later; the page keeps waiting while it stays open.
- The page shows no countdown. If the sign-in expires, the server answers with an error such as "That sign-in has expired. Try again." and the page stops waiting and offers "Sign in with GitHub" again.

### Finishing

**Signing in.** When GitHub approves, the server returns a device token and the person's workspaces. The extension stores the token and the first workspace's id, then asks the server for the person's profile.

- If the profile is complete, the page reads "Signed in as <name>", the extension starts its background refresh, and the toolbar badge fills in.
- If the person has no profile yet, the page reads "Finish setting up your profile at <server> first." and the extension is not usable until they have done that in the app ([profile and onboarding](../start/profile-and-onboarding.md)).
- If the person has two or more workspaces, a "Workspace" selector appears; changing it applies from the next request.

**Device token.** The user pastes a token made in the app under Settings, Devices, and presses "Connect". The extension uses it as it is; the token is checked by the profile request. A wrong token shows "Token rejected. Check Settings > Devices". The token field is cleared after a successful connection.

**Preferences.** When connected, the page shows the workspace's preferences in the same groups and fields as the app's settings ([preferences](../settings/preferences.md)): Appearance, Preferences, Workday, Notifications and Ask. Each change is saved at once, one setting per request; a failed save shows the server's message. These are workspace settings, not extension settings: changing them here changes them for every member and device. The page itself and the popup use the theme, accent, font and density chosen.

**Signing out.** "Sign out" tells the server to end this device's session (an error from the server is ignored), then clears the token, the workspace, the stored profile and the change cursor from this device. The page returns to the sign-in choices; the server address stays. The next captures show "Not connected".

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| GitHub sign-in | Code shown on this page; approval on GitHub's site. | Closing the page stops waiting. |
| Device token | Token pasted; no GitHub needed. | No effect. |
| Email code | Not offered in the extension. Use a device token made in the app. | Not applicable. |
| Server without GitHub sign-in | Only the device token section, opened. | No effect. |
| One workspace | No "Workspace" selector. | No effect. |
| Two or more workspaces | "Workspace" selector, first workspace chosen. | Changing it applies to the next request only. |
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
| Changed elsewhere | Preferences shown here are read when the page opens; a change made in the app shows after reopening. | The page does not refresh. A save sends one setting only, so it does not overwrite other settings. |
| Deleted elsewhere | If the token was revoked in the app, the profile request fails with "Token rejected. Check Settings > Devices". | The next save fails the same way. |
| Input changes | Not applicable. | Not applicable. |

A rejected token (401) does not sign the extension out by itself. The stored token stays until the user signs out or signs in again.

## Interactions with other systems

**Permissions.** The browser asks for access to the server's address once; this is the only permission the extension requests at run time. A device token made in the app is full access. A scoped token must include `read:workspace` for the profile and `write:settings` to save preferences ([API tokens](../external/api-tokens.md)). Any member can use the extension and change the workspace's preferences from it.

**Encryption.** The extension holds no encryption key. Signing in with it never unlocks encrypted content, and it never shows encrypted content.

**Offline and sync.** None. The server address, token, workspace and profile are kept on this device in the browser's storage. Sign-in needs the server to be reachable. See [records and sync](../foundations/records-and-sync.md) for what the app does instead.

**Other devices and members.** The sign-in creates a device session shown in the app under Settings, Devices, where it can be revoked. Preference changes reach the app's windows within 30 seconds.

**History and undo.** No undo. A preference is changed back by choosing the old value.

**Containers.** Not applicable.

**Archived and locked state.** Not applicable.

**Workspace folder.** Not involved.

**Publishing.** Not involved.

**Extensions.** The extension's own storage is separate from an app extension's ([manage extensions](../extensions/manage-extensions.md)).

**AI and MCP.** The Ask group's "AI enabled" and model fields can be changed here, as in the app.

**Notifications and webhooks.** None sent by sign-in. Changing preferences fires no webhook that this document knows of. Not confirmed.

**Preferences.** The fields shown are the shared preference fields; the extension keeps its own copy of the list, and a kept test checks it matches the app's. "Sync integrations every" here is also how often the toolbar badge refreshes (at least 1 minute for the badge, 5 for the setting).

## Edge cases

- **Wrong address, right server.** An address with a path or a trailing slash is kept as typed. Not confirmed whether it is trimmed.
- **Address refused permission.** The server address is already saved when the permission is refused. Reopening the page shows it, still unconnected.
- **Server changed after sign-in.** Saving a new address starts the server step again; the old token is not valid on the new server and is not cleared until the user signs out or signs in. Not confirmed.
- **GitHub code lost.** If the user loses the code, pressing "Sign in with GitHub" again starts a new one.
- **Two pages open.** Signing in on one does not update the other until it is reopened.
- **Token shown once.** The app shows a new device token only at creation. A lost token cannot be read back; make a new one.

## Open questions and verification

- **Product call: the app's token form makes full-access tokens only.** The extension is told to use "a device token", with no way to limit it from the app. See [API tokens](../external/api-tokens.md).
- **Not confirmed:** whether the address is cleaned up on save, the behaviour when the address is changed while connected, and whether the browser keeps the optional access after the extension updates.
- **Not confirmed:** whether a 401 should send the user back to sign-in; today the popup tells them to check Settings, Devices and nothing more.
- **Looks like a bug (low): the daily report label.** The setting here reads "Email tomorrow's plan at the end of the workday", but the daily email sends what was done today. See [email](../external/email.md).
- Kept tests: `test/clients/preference_fields_test.rb` "the extension carries the same preference fields as the shared module" is owned here. The other two tests in that file, "every preference has a field in the clients" and "the field options match the model's lists", belong to [preferences](../settings/preferences.md). No kept test covers the sign-in, the permission request or the sign-out; the extension has no suite of its own. The server's sign-in endpoints are covered by `test/integration/sign_in_flow_test.rb`, owned by [sign-in](../start/sign-in.md).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
