# Manage extensions

## Summary

Extensions are installed, turned on, updated and removed in Settings, Integrations, "Extensions". An extension is a manifest plus a script. It is installed on this device, then turned on per workspace; turning it on creates an extension-kind device token holding only the scopes the manifest asks for. See the [extensions guide](../../extensions/guide.md) for the API; this document covers what the user sees.

## The simple case

The user opens Settings, Integrations. The "Community index" lists Word count, Recipes and People. They press Install on Word count. A confirm "Enable Word count?" says "It asks to: ... It gets a token with only these scopes." They confirm. A Word count widget becomes available to add to a pane, and the row shows Disable and Uninstall.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed: in the index
    Listed --> Installed: Install
    Installed --> Enabled: Enable, confirm
    Enabled --> Installed: Disable
    Installed --> [*]: Uninstall, confirm
    Enabled --> UpdateOffered: index has a newer version
    UpdateOffered --> Enabled: Update to X
    UpdateOffered --> Held: update asks for more scopes
    Held --> Enabled: Allow access
```

### Starting

The list has rows "None installed", "Folder skipped", "Community index" and "Extensions folder". An index entry from the server's own index shows an "Official" badge; an entry from a custom index ("Change index", an address that must start with http:// or https://) is unofficial, also after a restart. "Refresh" reads the index again; "Rescan folder" reads `<workspace folder>/.aquamarine/extensions/<name>/` on the desktop.

An install is refused when the index entry's manifest claims another id. A manifest is refused with a message when it breaks a rule: the id must be lowercase letters, digits and hyphens (2 to 64), "aquamarine" is reserved, the version must be semver, `minAppVersion` must not be newer than the app, collection names are lowercase with underscores, reference prefixes must be one of `@ % & ^ ~ $ !`, a reference keyword is 2 to 20 lowercase letters, at most 10 links. Limits: 10 widgets, 5 views and 20 commands per extension.

### Ending at once

Cancel, Escape or a click outside a confirm changes nothing.

### Becoming extended

Enable confirms first, then registers the extension's collections with the server and mints the token. Disable revokes the token.

### While extended

Buttons wait for the server. An extension that throws while loading is recorded as failed and the others still start.

### Finishing

- **Enable:** its widgets, tabs and commands appear ([views and widgets](extension-views-and-widgets.md)). An extension asking for no access says "It asks for no access to your data."
- **Disable:** token revoked; its tabs and widgets go away.
- **Uninstall:** confirm "Uninstall <name>?" with "Its token is revoked and its settings on this device are removed." The server keeps its records.
- **Update:** the row shows "Update to X" when the index has a newer version, and stays enabled. If the new version asks for more scopes it stays off until "Allow access".
- **Start:** enabled extensions start again on the next launch. An extension whose manifest asks for more than it was granted does not start.
- **Sign-out:** all tokens are revoked.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Server index | "Official" badge. | No effect. |
| Custom index | Unofficial. | No effect. |
| Extension from the workspace folder | Desktop only; loaded after a workspace switch. An index install is blocked for a folder extension. | No effect. |
| Web app | Index installs only. | No effect. |
| Workspace | Tokens and enabled state are per workspace. | Switching loads that workspace's. |
| Declares MCP tools | The tools are MCP tools behind the extensions scopes. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm. | Same. |
| Click outside | Same. | Same. |
| Navigate away | Nothing changes. | The call continues. Not confirmed. |
| Switch workspace | Other workspace's enabled list applies. | Not confirmed. |
| Window hidden or closed | Installed state is kept on this device. | An enable not finished may leave no token. Not confirmed. |
| Server unreachable | Install from the index fails with an error; enable fails. | Same. |
| Signed out | Tokens revoked and cleared. | Same. |
| Key unavailable | No effect on management. | No effect. |
| Changed elsewhere | An enabled list changed elsewhere is cleaned lazily on start. | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Enabling shows the scopes the extension asks for. Other scoped tokens cannot mint an extension token to skip them.

**Encryption.** An extension collection can be encrypted ([encrypt a collection](../encryption/encrypt-a-collection.md)); disabling and enabling keeps it encrypted.

**Offline and sync.** Installing and enabling need the server. Extension records are not queued ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Enabled state is per workspace per device. Not confirmed whether it syncs.

**History and undo.** None; uninstall keeps records, so re-installing finds them.

**Containers.** Per workspace.

**Archived and locked state.** None.

**Workspace folder.** Folder extensions live there and are rescanned.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Declared tools become MCP tools.

**Notifications and webhooks.** None.

**Preferences.** The index address and enabled state are kept on this device.

## Edge cases

- A declaration cannot reach outside its own schema or take another tool's name.
- Only record ids are accepted where the API path takes one.

## Open questions and verification

- Whether enabled state syncs between devices: Not confirmed.
- Kept tests (`clients/app/test/extensions.test.tsx`): "fills defaults and refuses what the app cannot honour", "refuses a reference claim the editor could not offer", "gives every method a known scope", "installs the sample word-count extension from the index and runs it", "starts enabled extensions again on the next launch", "loads the extensions of the open workspace's folder after a switch", "marks an extension from a custom index as unofficial, also after a restart", "lists each extension at its manifest's version in the index", "offers an update when the index has a newer version, and keeps it enabled", "holds an update that asks for more scopes until they are allowed", "refuses an index entry whose manifest claims another id", "keeps tokens per workspace and revokes all of them on sign-out", "only takes record ids where the API path takes one", "does not start an extension whose manifest asks for more than it was granted", "records an extension that throws on load without stopping the others".
- Server: `test/integration/api_extension_records_test.rb` "a declaration cannot reach outside its own schema or take another tool's name", "other scoped tokens need the extensions scopes, and cannot mint an extension token to skip them"; `test/models/extension_docs_test.rb` "the reference is current", "the client spec names the server's scopes"; `test/integration/mcp_test.rb` "a registered extension's declared tools are MCP tools behind the extensions scopes".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
