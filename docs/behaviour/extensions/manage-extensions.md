# Manage extensions

## Summary

Extensions are installed, turned on, updated and removed in Settings, Integrations, in the "Extensions" group. The group appears in the desktop app only. An extension is a manifest plus a script. It is installed on this device, then turned on per workspace. Turning it on creates an extension-kind device token that holds only the scopes the manifest asks for. See the [extensions guide](../../extensions/guide.md) for the API; this document covers what the user sees.

Workspace-folder extensions are not supported: the app loads extensions only from its own data folder, which the index installs fill.

## The simple case

The user opens Settings, Integrations. The group lists "None installed" and, under the "Community index" row, Word count, Recipes, People and Personal, each with Install. They press Install on Word count. The index row shows "Installed" and the extension appears in the list above with Enable and Uninstall. They press Enable. A confirm "Enable Word count?" says "It asks to: read:notes. It gets a token with only these scopes." They confirm. The row shows Disable, and a Word count widget becomes available to add to a pane.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed: in the index
    Listed --> Installed: Install (commit)
    Installed --> Enabled: Enable, confirm (commit)
    Installed --> Installed: Enable, cancel (discard)
    Enabled --> Installed: Disable (commit)
    Installed --> [*]: Uninstall, confirm (commit)
    Enabled --> UpdateOffered: index has a newer version
    UpdateOffered --> Enabled: Update to X
    UpdateOffered --> Held: update asks for more scopes
    Held --> Enabled: Allow access, confirm (commit)
```

### Starting

The group lists the installed extensions, then a "Community index" row with its address and a Refresh button, then one row for each entry of the index, then a "Change index" form. With nothing installed the first row reads "None installed" with "Install one from the community index below."

An index from the server shows an "Official" badge. A custom index does not. The index address is read from `<server>/extensions/index.json` unless the person has entered another. "Change index" takes an `https://` address, or an `http://` one on this computer or the local network; an empty address goes back to the server's index. An address that is not an extension index shows the problem in place of the entries.

Each index entry shows its name and version, its description, and Install, or an "Installed" badge. Install reads the entry's `manifest.json` and script, checks the manifest and saves both on this device. It is refused with a message when the manifest's `id` differs from the entry's, or when the manifest breaks a rule: the id must be 2 to 64 lowercase letters, digits and dashes, "aquamarine" is reserved, the version must be `major.minor.patch`, `minAppVersion` must not be newer than the app, a scope must be one the API lists, collection names are lowercase letters, digits and underscores, and at most 10 `links` are allowed. The code may be at most 512 KiB.

### Ending at once

Cancel, Escape or a click outside a confirm changes nothing.

### Becoming extended

Enable confirms first. It then registers the extension's collections and tools with the server, mints the token, saves it in the system keychain and starts the extension. While a button waits for the server, every Install, Update, Enable, Disable and Uninstall button is disabled.

### While extended

An extension that fails to load, or whose code throws while it starts, shows a "Failed" badge and the reason in its row: "Did not start: <reason>". The other extensions still start. A manifest that no longer passes shows the folder name with "Does not load: <reason>".

### Finishing

- **Enable:** the extension's widgets become available in the widget tray. An extension that asks for no scopes says "It asks for no access to your data."
- **Disable:** the token is revoked, the extension stops and its widgets show "This widget's extension is not running."
- **Uninstall:** the confirm "Uninstall <name>?" says "Its token is revoked and its settings on this device are removed." Its records stay on the server.
- **Update:** the row shows "Update to X" when the index has a newer version. Pressing it installs that version, and the extension keeps running if the new version asks for no more scopes than the person allowed. Such an update first registers the new version's collections and tools with the server, as Enable does; if the server refuses, the old version stays installed and the error shows.
- **Held update:** a version that asks for more scopes is installed but does not run. The row reads "This version also asks to: <scopes>." and shows "Allow access". Pressing it confirms the scopes again, revokes the old token and mints a new one.
- **Start:** enabled extensions start again when a workspace opens. An extension whose manifest asks for more than it was granted does not start.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Server index | "Official" badge. | Change index removes the badge. |
| Custom index | No badge. | Emptying the address restores the server's. |
| Workspace | Enabled state and tokens are per workspace on this device. | Switching loads that workspace's. |
| Web app | The group is not shown. | No effect. |
| Declares MCP tools | The tools register with the server when the extension is enabled or updated. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm and changes nothing. | Not confirmed. |
| Click outside | Same as Escape. | Not confirmed. |
| Navigate away | Nothing changes. | The call continues and the list is drawn again when it ends if the group is open. |
| Switch workspace | The other workspace's enabled list applies. | Not confirmed. |
| Window hidden or closed | Installed files stay on this device. | An Enable not finished may leave a token without a saved grant. Not confirmed. |
| Server unreachable | Install and Refresh fail with an error. | Enable fails with an error and enables nothing. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | No effect on management. | No effect. |
| Changed elsewhere | A newer index entry shows "Update to X" after Refresh. | Same. |
| Deleted elsewhere | A token revoked elsewhere is treated as revoked when disabling. | Same. |
| Input changes | No effect. | No effect. |

The person is left with the extension in its last settled state: installed or not, enabled or not.

## Interactions with other systems

**Permissions.** Enabling shows the scopes the extension asks for. The token holds exactly those. A token of another kind cannot be used to skip the confirm.

**Encryption.** An extension collection can be encrypted ([encrypt a collection](../encryption/encrypt-a-collection.md)). Management itself does not touch keys.

**Offline and sync.** Install, Refresh, Enable, Disable and Update need the server. Nothing is queued ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Enabled state is per workspace and per device. The index address is per device.

**History and undo.** None. Uninstalling keeps the records, so installing again finds them.

**Containers.** Per workspace.

**Archived and locked state.** None.

**Workspace folder.** None. Extensions in a workspace folder are not supported.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Declared tools become MCP tools when an extension is enabled. The app does not remove them when the extension is disabled or uninstalled.

**Notifications and webhooks.** None.

**Preferences.** The index address and the enabled extensions are kept on this device, not in the workspace's preferences.

## Edge cases

- Signing out stops the extensions, but the app does not revoke their tokens. Looks like a bug.
- The grant is saved on this device only. A token minted for a grant that failed to save stays on the server.

## Open questions and verification

- Looks like a bug: sign-out does not revoke extension tokens, and Disable and Uninstall do not remove the extension's registration or tools from the server.
- Whether the server serves `/extensions/index.json` and the community folders: Not confirmed. The code that answers them is not in the server yet.
- Kept tests: in `crates/aquamarine-app/tests/ui/settings_extensions.rs`, `installs_from_the_index_enables_with_a_scoped_token_then_disables_and_uninstalls` and `an_update_asking_for_more_is_held_until_access_is_allowed` and `an_update_within_the_granted_scopes_registers_the_new_version`. In `crates/aquamarine-ext/tests/sandbox.rs`, `an_extension_that_allocates_without_end_fails_at_the_memory_limit_and_keeps_running`, `an_infinite_loop_is_interrupted_at_the_deadline` and `a_call_outside_the_manifests_scopes_is_refused_before_it_reaches_the_app`.

Verified against Aquamarine commit `90841c9a9cb3f28632056735bdaad637b158a943`.
