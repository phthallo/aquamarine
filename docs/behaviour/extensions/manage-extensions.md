# Manage extensions

## Summary

Extensions are installed, turned on, updated and removed in Settings, on the "Extensions" tab (under the "Workspace" heading). The tab has two groups: "Installed" and "Available". An extension is a manifest plus a script. It is installed for one workspace on this device, then turned on there. Turning it on mints an extension-kind token that holds only the scopes the manifest asks for. See the [extensions guide](../../extensions/guide.md) for the API; this document covers what the user sees.

The tab is the same in the desktop app and the web app. Only the workspace folder source needs the desktop app. Where extensions come from (the index address and the workspace folder) is set at the end of the "Extensions" tab, in the "Sources" group.

Installing, turning on and uninstalling need a workspace owner or admin. A member sees the line "Only the workspace owner and admins can change these." above the list. Install and Uninstall are disabled for them, and so is the switch while the extension is off. A member can still turn an extension off.

## The simple case

The owner opens Settings, Extensions. "Installed" says "No extensions installed". "Available" lists Word count, Recipes, Trackers and others, each with Install. They press Install on Word count. A confirm "Install Word count?" says "It asks to: read notes. It can do only these things." They press Install. Word count appears under "Installed" with its switch on, and a Word count widget appears in the widget tray. Its row in "Available" stays where it was with "Installed" in place of the button, so nothing under the pointer moves. Cancel installs nothing. Trackers asks for no access, so its Install button installs and turns it on without a confirm. An extension with a scope question asks it in the install dialog instead. The sidebar's "Extensions" heading ends with "Add extensions", which opens Settings, Extensions; owners and admins see it even before any extension is installed, and members don't see it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed: in the index
    Listed --> Installed: Install (commit)
    Installed --> Enabled: switch on, Enable (commit)
    Installed --> Installed: switch on, Cancel (discard)
    Enabled --> Installed: switch off (commit)
    Installed --> [*]: Uninstall, confirm (commit)
    Enabled --> UpdateOffered: index has a newer version
    UpdateOffered --> Enabled: Update, confirm (commit)
    Enabled --> Held: new scopes arrive without Update
    Held --> Enabled: Allow access, confirm (commit)
```

### Starting

"Installed" lists each installed extension with its name and its version. The row is one line: an error, when there is one, follows the version. Each row has a switch labelled "<name> on for all your devices" and an actions menu. Its "Details" opens a dialog titled "<name> <version>", with a check mark badge ("Official") when the copy came from the server's own index, and the description and one line joining the scopes in words (or "No data access") and, for a copy that is not official, where it came from ("From <host>" for a custom index, or "From the workspace folder"). Extensions installed from an index also have Uninstall in that menu. Extensions loaded from the workspace folder have no Uninstall: remove the folder to remove them.

"Available" lists the index entries that are not installed, with name, description and "by <author>", and an Install button. An entry installed from this list keeps its row, marked "Installed", until the person leaves the Extensions tab; the page scrolls by the height of the new "Installed" row so the list stays under the pointer. Highlights and Meetings are parts of the app, which turns them on by itself, so neither list has them, unless one was loaded from the workspace folder ([PDF highlights](../notes/files.md#highlights), [meetings](meetings.md)). "Refresh" reads the index again. While it loads the group shows "Loading", and with nothing to offer "Nothing else to install". An index that cannot be read shows its error as a note and an empty list.

The index is `<server>/extensions/index.json` unless the person set another in the "Sources" group of the "Extensions" tab (Index, Change). The form takes an `https://` address, or an `http://` one on this computer, the local network or Tailscale: loopback, `10.x`, `172.16.x` to `172.31.x`, `192.168.x`, `169.254.x`, `100.64.x` to `100.127.x`, IPv6 `fc00::/7` and `fe80::/10`, and names ending in `.localhost`, `.local`, `.lan`, `.home.arpa` or `.ts.net`. An empty address goes back to the server's index. Anything else is refused with "The index address must start with https:// (http:// only on this computer, the local network or Tailscale)". The server serves the community index from its `community/` folder.

Install reads the entry's `manifest.json` and script, checks the manifest and saves both on this device. It is refused when the manifest's `id` differs from the entry's, when the manifest breaks a rule (an id of 2 to 64 lowercase letters, digits and dashes, "aquamarine" reserved, a `major.minor.patch` version, `minAppVersion` not newer than the app, only scopes the API lists, at most one `scopeChoices` question with 2 to 5 options whose default is one of them, collection names of lowercase letters, digits and underscores, at most 10 `links`), when the extension is already loaded from the workspace folder, when the code is over 512 KB, or when the entry gives a `sha256` that the code doesn't match ("<name>'s code doesn't match the index").

### Ending at once

Cancel, Escape or a click outside a confirm changes nothing. The switch returns to its saved state until the answer is known.

### Becoming extended

Turning the switch on confirms first. The app then tells the server the extension's collections and tools (when this version is not registered yet), mints the token, saves it on this device and starts the extension.

A manifest with `scopeChoices` asks its question in the confirm instead, such as Personal's "What can Personal reach in your other extensions?". Each option is a radio with its label, and under it, in muted text, one sentence on what the option allows and one on what it can't do. The manifest's default is checked, or the option picked before. The line under the options lists the permissions the checked option gives ("It asks to: …") and changes as another option is checked. Enable mints the token with the manifest's scopes plus the option's, sends them to the server as the scopes the extension's workflows are limited to, and saves the option with the approval that turns the extension on for the person's other devices.

### While extended

An extension whose code throws while it loads, or whose registration is invalid, stays listed. The error shows after the row's version and the other extensions still start. A start-up error also shows when a version asks for more scopes than were granted ("It now asks for <scopes> and stays off until you choose Allow access."), when notes are end-to-end encrypted and the extension reads them but its collections are not encrypted ("Notes are end-to-end encrypted, so it cannot save <collections> until you encrypt them under Settings, Encryption."), or when the server did not take its data ("The server did not take its data: <reason>"). A workspace folder whose manifest fails shows a row "<folder> folder" with "Not loaded: <reason>". A saved install that no longer loads shows a row with its id and the same "Not loaded:" line.

### Finishing

- **Enable:** the extension's widgets, commands and tabs appear. Turning the switch back on asks "Enable <name>?" with the scopes, and an extension that asks for no scopes turns on without a confirm.
- **Disable:** no confirm. The token is revoked on the server, the extension stops and its widgets and commands go. Its MCP tools are removed from the server and come back when it is turned on again. Its records stay.
- **Uninstall:** the confirm "Uninstall <name>?" says "Its token is revoked and its settings on this device are removed." The registration and its MCP tools are removed from the server. Its records stay, so installing it again finds them.
- **Updating by itself:** an official extension, from the server's own index, moves to a newer version on its own when the app starts and at most every 30 minutes after, on a manager's device, unless the new version asks for a scope the installed one does not have. That one keeps its "Update to X" button. While one of its views shows a form with unsaved changes, or the cursor is in a form, the update waits, so the form keeps what was typed; it installs once the form is unchanged and the cursor has left it, once that view closes or moves to another page, or at the next start. The server adds "Updated <name> to <version>" to the notifications list once per new version, whichever device installed it, and the entry opens Settings, Extensions. Extensions from another index, or from the workspace folder, never update by themselves.
- **Update:** an "Update to X" button shows when the index the copy came from has a newer version. While a version installs, the row shows "Updating…" in its place; "Update all" shows it on every row at once and installs them one after another. It opens "Update <name> to <version>?", which lists "Source" and "Access", and for each change "Adds" or "Removes" a scope, or "Adds", "Removes" or "Changes" an "AI tool <name>". An update with no change reads "No change to access or AI tools". Update installs the new version and, for an enabled extension, grants the scopes it adds with a new token. If the server refuses the new version's data, the old version stays installed and the error reads "The server refused <name> <version>: <reason>". If the manifest changed since the person looked, it reads "<name> changed since you reviewed it. Try again."
- **Another index's copy:** when an extension was installed from a different index than the current one, the row offers "Install from <host>" in place of an update. The confirm "Install <name> from <host>?" says it replaces the copy, stays off until enabled, and can read the records the old copy saved. The new copy starts with no token or settings in any workspace.
- **Change what it can reach:** a turned-on extension with `scopeChoices` shows an outline button named after the option picked, such as "People only". It opens the same question titled "Change what <name> can reach?", with Save. Saving another option revokes the token, mints one with the new scopes, sends the declaration again so the server limits the extension's workflows to them, and updates the approval. The person's other devices see the new option when their preferences sync and mint their own new token. Members see the button disabled.
- **Held version:** a version that gains scopes without going through Update (a rescanned workspace folder) does not start. The row shows "Allow access". The confirm "Allow <name> more access?" says "It now also asks to: <scopes>. It stays off until you allow this." Allow mints a new token.
- **Access ended:** when the server refuses the extension's own token (the person was removed from the workspace, or signed the token out under "Apps and tokens"), the extension stops on this device and its row reads "Its access ended." with one button, "Reconnect". Several refused requests at once show this once. No new token is minted until Reconnect is pressed or the person signs out and in again, which turns approved extensions on with new tokens. Reconnect mints a token with the scopes approved for the old one, never the manifest's current ones, and starts the extension again. If the installed version asks for scopes not yet approved, the row offers "Allow access" instead of Reconnect. Reloading the app tries the old token again.
- **Start:** enabled extensions start again when a workspace opens. An approved one with no saved token shows "Enable it again to give it a token." One that is not approved is turned off, with no message. The exception is a person whose approvals have never been saved: each enabled extension that has a token stays on and is approved, and those come first in the sidebar, by name. A workspace folder extension whose folder is gone is turned off and its token revoked.

### Parts

An extension can be a part of another: Flashcards ("Study cards") is a part of Study. The part's manifest and its entry in the index name the whole in `partOf`, and the whole's manifest names the part in `parts`, with the scopes the part may ask for. Both must come from the same place. A part never replaces a copy of the same extension from another place, and an extension that names a whole which doesn't name it keeps a row of its own. The part has its own code, token, records, AI tools, widgets and commands, but no place of its own: its views count as the whole's in the sidebar and tab titles, it isn't in "Available" or in the gallery, and its row in Settings is the whole's.

- **Access.** The scopes shown for the whole, in the install prompt, in Details, in an update and in the gallery, are its own and its part's. Each token gets only its own. A part is not turned on while the whole waits for "Allow access".
- **On and off.** Turning the whole on or off, uninstalling it and reconnecting it do the same to its part.
- **An error** of the part shows in the whole's row.
- **Becoming a part.** With the update check, on a manager's device and with the server's own index, a member who has the part on and the whole off gets the whole turned on, with no question, and the whole's sidebar link opens the part's tab the first time. Where both are on, the whole updates by itself, because the part's access was given already. Where only the whole is on, its update waits for "Update to X", which lists the scopes the part adds. Where neither is on, nothing changes. No record is moved or changed.
- **Older versions of the app** read the same records and show the part as an extension of its own. Turning off only the whole there turns the part off too, on the next sync of a newer app that has the whole on. Turning off only the part there leaves the part off until the whole is turned off and on again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Server index | "Official" badge. | Changing the index removes the badge from new installs. |
| Custom index | Source reads "From <host>". Updates come only from that index. | Emptying the address restores the server's index. |
| Workspace | Installs, turned-on state and tokens are per workspace on this device. A new workspace starts with none installed. | Switching stops the extensions and loads the other workspace's. |
| Owner or admin | Can install, turn on and uninstall. | Same. |
| Member | Sees "Only the workspace owner and admins can change these." Install, Uninstall and turning on are disabled. | Turning off still works. |
| Workspace folder | Extensions in `<workspace folder>/.aquamarine/extensions/<name>/` are listed as "From the workspace folder". Desktop only. | Rescan (Folder) in the "Sources" group of the "Extensions" tab reads the folder again. |
| Web app | Same tab. No workspace folder. | No effect. |
| Declares MCP tools | The tools register with the server when the extension is turned on. | Turning it off removes them. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm and changes nothing. | Not confirmed. |
| Click outside | Same as Escape. | Not confirmed. |
| Navigate away | Nothing changes. | The call continues and the list is drawn again when it ends, if the tab is open. |
| Switch workspace | The other workspace's list and tokens apply. | The extensions stop. A call in flight may still finish. Not confirmed. |
| Window hidden or closed | Installed files stay on this device. | An Enable that did not finish may leave a token the app did not save. Not confirmed. |
| Server unreachable | Refresh fails with an error note. | Enable and Update fail with an error note and change nothing. |
| Signed out | Extensions stop and every extension token on this device is ended, in every workspace. Their settings are removed, and nothing stays turned on. The installed copies stay in the desktop and phone apps; a browser drops them at the next sign-in. Whoever signs in next gets the ones they had approved turned on, each with a new token; others stay off. The notifications item "turned on from your other devices" leaves out an extension that was on here for the same person when they signed out. When the desktop app starts and can't read its keychain, tokens and settings stay until someone signs in. | Same. |
| Key unavailable | No effect on management. | An extension with encrypted collections cannot read them. |
| Changed elsewhere | A newer index entry shows "Update to X" after Refresh. | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

The person is left with the extension in its last settled state: installed or not, on or off.

## Interactions with other systems

**Permissions.** The token holds exactly the scopes the manifest asks for, plus those of the `scopeChoices` option picked. The server's copy of the extension's scopes is per workspace, so when two managers pick different options, the last one saved limits its workflows. Registering and removing an extension need an owner or admin on the server ("Only workspace admins can do that."). The client disables the buttons for members. Update is not disabled for members. Not confirmed what a member sees when an update needs the server to register new data.

**Encryption.** An extension collection can be encrypted ([encrypt a collection](../encryption/encrypt-a-collection.md)). An extension with `read:notes` cannot use `tasks.*`, `routines.start` or calendar writes while notes are end-to-end encrypted. Management itself does not touch keys.

**Offline and sync.** Install, Refresh, turning on and Update need the server. Nothing is queued ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** The installed list and the tokens are per workspace on each device; the index address is per device. Turning an extension on saves an approval (its scopes, source and scope option) that syncs to the person's other devices; other members do not see it. A device with the same code asking for no more turns it on by itself. A device without the code installs it by itself only when all of these hold: the approval came from the server's own index, the device reads that index too, the version there asks for no more scopes than were approved, and its code matches the entry's `sha256`. Otherwise (another index, more scopes, or an index that can't be read) nothing is installed, and the extension's tab says "<name> isn't installed on this device. Install it", and the tab strip and the path in the desktop header show the name too. The name comes from the index, which is read when this window hasn't read it yet, also for a tab that wasn't opened since the app started, and again once the connection is back. After the index address changes the new index is read, and the name stays until then, also when the new index can't be read. A name too long for its place ends in an ellipsis. When the index doesn't have the extension or gives it a blank name, or no index could be read, the tab says "This tab's extension isn't installed on this device. Install it", is named "Extension" and has no path. Until the device knows which of these applies (the account's approvals have not loaded yet, or the extension is being installed or turned on by itself), the tab says "Loading" instead, for at most 15 seconds. Uninstalling on a device keeps it from being installed there by itself again until it is installed there by hand. The extensions one load turned on by themselves are named in one unread item in the notifications list, "<names> turned on from your other devices", with "Turn off everywhere", which turns them off and removes the item. The item lasts until the app restarts or the workspace changes.

**History and undo.** None. Uninstalling keeps the records.

**Containers.** Turned-on state, tokens and extension settings are per workspace.

**Archived and locked state.** None.

**Workspace folder.** Extensions in `<workspace folder>/.aquamarine/extensions/` load on the desktop app. A folder whose `id` is already installed from an index is refused with "<name> is already installed. Remove that copy to load this one." While a desktop workspace has no folder yet, nothing from folders starts and nothing is turned off.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Declared tools become MCP tools when an extension is turned on and are removed when it is turned off or uninstalled. A new version's tool changes show in the update confirm.

**Notifications and webhooks.** None.

**Preferences.** The index address, the installed extensions, the list of turned-on ones, and their tokens and settings are kept on this device. Where notes are encrypted, the settings are sealed to this device's key; on a device with no lasting key, or until the key can be read, settings changed since are in memory only, and once they can be stored they don't replace newer ones another window saved, or come back when another window removed them. The order of the changes decides this, not the clock. An extension reads the newest settings that are stored or that its own window holds. Settings that are damaged read as none, and stay stored until the extension saves new ones. The approvals of turned-on extensions are in the person's preferences for the workspace. "Apply custom CSS to extension views and widgets" in the theme settings applies to extension frames.

## Edge cases

- The "Extension settings" item in the right-click menu of an extension's tab, widget or sidebar entry opens this tab, scrolls to that extension's row and highlights it.
- The index and extension files are fetched without the person's sign-in token.

## Open questions and verification

- Decided 2026-12-04 and built: a device turns on an approved extension by itself and mints its own token for it (see "Other devices and members"). See [owner-questions.md](../owner-questions.md), "Follow-ups, 2026-12-04", Extensions 3.
- Not confirmed: what a member sees when pressing Update on an enabled extension whose new version needs the server to register data.
- Kept tests in `clients/app/test/extensions.test.tsx`: "installs the sample word-count extension from the index and runs it", "reads the index once for two missing tabs opened at once, and again after that request failed", in `clients/app/test/extensions.test.tsx` "lets a plain member neither install, enable nor uninstall an extension in Settings", "starts enabled extensions again on the next launch", "loads the extensions of the open workspace's folder after a switch", "marks an extension from a custom index as unofficial, also after a restart", "offers an update when the index has a newer version, and keeps it enabled", "holds an update that asks for more scopes until they are allowed", "takes a disabled extension's MCP tools away and keeps its records, and gives them back when it is enabled", "keeps the installed version when the server refuses an update's data", "offers updates only from the index a copy came from, and installs another index's copy with no token", "lists an update's new scopes and AI tools before installing it, then grants them", "refuses an index entry whose manifest claims another id", "keeps tokens and settings per workspace and drops all of them on sign-out", "does not start an extension whose manifest asks for more than it was granted", "keeps on, and approves, every extension enabled here before approvals synced", "leaves the extensions of someone who signed out off, and unapproved, for the next person to sign in", "turns a person's extensions on again after they sign out and in, and leaves off the ones they turned off", "says that an extension the last person had on turned on from the next person's other devices, and again after they turned it off there", "ends the extension tokens of a session refused before the host started, but keeps them while the keychain is locked", "keeps the extension tokens when the keychain can't be read at start, until someone signs in", "keeps a folder extension on when a sync ends while the folder is still being read", "ignores a folder scan that ends after a switch to another workspace". Contract cases: `extensions/update-and-index`, `extensions/destroy`, `extensions/refused` and `extensions/community-index`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
