# Workspaces

## Summary

A workspace holds one set of tasks, pages, routines and settings. After sign-in the user must have one chosen. This document covers the workspace screen (choose or create), creating another workspace later, switching between workspaces, and deleting one. Switching away from a workspace and creating another keep the first one's unsent writes on this device and send them when the user returns to it. Deleting a workspace discards its unsent writes without warning ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)).

## The simple case

The user belongs to two workspaces. After sign-in the screen headed "Workspaces" lists them by name. They click one. The app empties this device's copy of the records, starts a full fetch of the chosen workspace, shows the workspace folder screen on desktop if the workspace has no folder, then onboarding if the workspace has not been through it, then the shell. With exactly one workspace the screen is skipped.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List: several or no workspaces
    List --> Chosen: click a workspace (commit)
    List --> Naming: "New workspace"
    Naming --> List: cancel
    Naming --> Chosen: "Create" accepted (commit)
    Naming --> Naming: server refuses (error note)
    Chosen --> [*]
    Chosen --> Switching: switcher dialog, Settings select or palette
    Switching --> Chosen: records emptied, full fetch (unsent writes kept for the old workspace)
    Chosen --> Confirm: Settings, "Delete workspace"
    Confirm --> Chosen: Cancel, or server refuses (error note)
    Confirm --> Confirm: 409 names published pages not listed yet
    Confirm --> List: deleted (its unsent writes discarded)
    Confirm --> Chosen: deleted, one workspace left (its unsent writes discarded)
```

### Starting

- **After sign-in** with several workspaces or none, or after a delete that leaves none or more than one. With none, the screen is headed "Name your workspace" and shows the "Workspace name" field and "Create" in place. Otherwise it is headed "Workspaces", lists each workspace as a button with its name, and has a "New workspace" button that opens a dialog titled "New workspace" with the same field and button. Both have a "Sign out" button ([sign out](sign-out.md)).
- **Create later** from "New workspace…" in the workspace menu or the palette entry "New workspace". Each opens the "New workspace" dialog.
- **Switch** from the workspace button at the top of the sidebar (it shows the workspace name and has the tooltip "Switch workspace"; a dot labelled "Pending invitation" appears on it when the user has an invitation), which opens a menu under the name on desktop and a sheet titled "Workspaces" on a phone. It lists every workspace, the current one first with a check mark. A workspace nobody has finished onboarding in shows "Not set up" under its name, and on desktop each one shows its folder path or "No folder yet". Each pending invitation is listed below with the workspace's name, the hint "Invitation", and the buttons "Join" and "Decline". "Join" joins the workspace and switches to it; when that workspace has finished onboarding, the member first gets their own two onboarding steps, "AI model (optional)" and the four questions, each with a way to skip ([profile and onboarding](profile-and-onboarding.md)). "Decline" removes the invitation. The last rows are "New workspace…", which opens the "New workspace" dialog, "Workspace settings", which opens the Workspace tab of Settings, then "Rename workspace…" for the owner and admins and "Delete workspace…" for the owner, both hidden while offline. Escape closes the menu and puts focus back on the workspace button. Also from the palette entries "Switch to <name>" (one per other workspace). The Workspace tab of Settings shows the current workspace's name in its "Name" field under the heading "Workspace" and has no switcher.
- **Rename** from "Rename workspace…" in the workspace menu, a dialog "Rename workspace" with the field "Workspace name" filled in and a "Rename" button (Enter also renames), or from the "Name" field on the Workspace tab of Settings, which saves when it loses focus. Only the owner and admins can; for members the field is disabled with the hint "Only the owner and admins can rename it." The name is trimmed; a blank name puts the old one back, and more than 100 characters is refused (`PATCH /accounts/:id`).
- **Delete** from "Delete workspace…" in the workspace menu (the same confirmation) or the "Delete workspace" button on the Workspace tab of Settings, in the "Danger" group, on the row "Delete this workspace" with the hint "Only the owner can. Tasks, pages and members go with it."

### Ending at once

Clicking the current workspace in the switcher dialog closes the dialog and changes nothing; the palette does not list the current workspace. Cancelling the "New workspace" dialog or the delete confirmation changes nothing. A blank name does nothing when "Create" is pressed.

### Becoming extended

Creating sends the name to the server when "Create" or Enter is pressed and waits; "Create" is disabled while it waits. Deleting first asks `Delete the workspace "<name>" and everything in it for every member?` with "Delete workspace" and "Cancel". When this device knows of live published pages, the confirmation also says "1 published page goes offline for good: <list>." or "N published pages go offline for good: <list>.". After "Delete workspace" the app sends the delete and waits. Switching empties this device's copy at once and starts a full fetch of the other workspace.

### While extended

The user waits on the server; neither create nor delete is queued. Sync keeps running during a delete. During a switch the records are empty until the fetch lands; the workspace name shown stays the old one until the fetch brings the new one. A refresh begun before the switch does not land in the new one.

### Finishing

- **Create.** The server makes the workspace with the user as owner. The client chooses it, which empties this device's copy of the records, then the folder screen (desktop) and onboarding follow before the shell. Coming from another workspace, they have the same steps as a first run, with that workspace's hours and "Back to <workspace>" ([profile and onboarding](profile-and-onboarding.md)). Unsent writes of the previous workspace stay saved on this device.
- **Switch.** The queued writes of the old workspace are kept on this device, apart from the records, under the server, workspace and person, and go out when the user opens that workspace again. They are not sent while another workspace is open. Switching does not ask about waiting writes. Files that aren't uploaded yet are kept the same way. If the device couldn't keep one, switching asks first, as leaving loses the file ([photos and files](../shell/composer.md#photos-and-files)); so do joining and creating a workspace. The chosen workspace is remembered for the next start. A workspace switched to that has not been through onboarding gets every onboarding step, with "Back to <the workspace switched from>" in place of "Sign out".
- **Delete.** Only the owner can delete; any other member gets the error note "Only the owner can delete a workspace." after confirming. If the workspace has live published pages, the server answers 409 with the list. If that list names a page the confirmation did not show, the app asks again with the full list; otherwise it repeats the delete with the take-down confirmed, without asking again. Everything in the workspace is removed on the server. On this device the records are emptied and the workspace's unsent writes and files are deleted, with no warning. With exactly one workspace left, that one is chosen; otherwise the user is on the workspace screen.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| One workspace | Chosen automatically. | No effect. |
| No workspace | "Name your workspace". | No effect. |
| Owner | May delete. | No effect. |
| Member | "Delete workspace" is shown and refused after confirmation. | No effect. |
| Encrypted workspace | Keys are loaded after choosing ([locked records](../encryption/locked-records.md)). | No effect. |
| Desktop | The folder screen follows for a workspace without a folder on this device ([choose a workspace folder](choose-a-workspace-folder.md)). The switcher dialog shows each workspace's folder path or "No folder yet". | No effect. |
| Web app | The URL names the workspace and the page load sets it as the chosen one. The switcher changes the workspace inside the tab without changing the URL, so a reload returns to the workspace the URL names. | No effect. |
| Narrow window | The workspace button is in the sidebar drawer, so the dialog opens from the drawer. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the "New workspace" dialog, the switcher dialog or the delete confirmation. The inline form on "Name your workspace" has no dialog, so Escape does nothing there. | Closes the "New workspace" dialog; a create already sent still completes and opens the new workspace. A delete already sent still completes. |
| Click outside | Closes the dialog. | Same. |
| Navigate away | Cannot happen on the workspace screen. | A switch in progress finishes. |
| Switch workspace | This is the action. | A second switch replaces the first; the first fetch is ignored. |
| Window hidden or closed | Nothing to keep. | A create that reached the server stays, but the client never chose it. From the shell, the app opens on the previous workspace next time and the new one appears in the list after the next fetch. From the workspace screen, whether the list shows it next time is Not confirmed. |
| Server unreachable | Error note "Could not reach <address>". | Same; nothing created or deleted. A switch still empties the records, so the other workspace shows empty until the server is reached. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Opens; notes show as locked. | Same. |
| Changed elsewhere | The workspace list is replaced by the server's list on each full fetch, and on a sync when the server reports a workspace change. | Same. |
| Deleted elsewhere | The next sync or full fetch is answered "not found" (or "forbidden" when this person was removed). The client then asks for the list of this person's workspaces; if the list leaves the workspace out, the records and unsent writes for it are deleted on this device, the user moves to the only workspace left or to the workspace screen, and the error note "<name> was deleted, or you no longer have access to it." shows. If the list still names it (a proxy answered "not found"), the sync status shows "Sync failed" and nothing is deleted. | Same. |
| Input changes | No effect. | No effect. |

The user is left on the previous workspace, the new one, or the workspace screen.

## Interactions with other systems

**Permissions.** Only the owner deletes. Any signed-in user creates workspaces.

**Encryption.** Each workspace has its own encryption state and keys.

**Offline and sync.** Create and delete wait for the server. Switching empties the local copy at once, so the other workspace has no records on this device until the server is reached.

**Other devices and members.** Other devices leave a deleted workspace at their next sync, as described under "Deleted elsewhere".

**History and undo.** No undo for delete.

**Containers.** This document owns the container. Each workspace has its own layout, active tab and workspace folder.

**Archived and locked state.** None.

**Workspace folder.** Each desktop workspace needs its own folder.

**Publishing.** Deleting takes down the workspace's public pages after confirmation.

**Extensions.** Installed extensions are per workspace.

**AI and MCP.** Tokens and connections are per workspace.

**Notifications and webhooks.** Webhooks are per workspace and removed with it.

**Preferences.** The last chosen workspace is remembered on the device.

## Edge cases

- A workspace name is limited to 100 characters by the server; the field has no limit. A longer name is refused with an error note.
- Two workspaces can share a name.
- The only workspace deleted leaves the user on "Name your workspace".
## Open questions and verification

- **Looks like a bug:** deleting a workspace discards its unsent writes with no warning ([bug triage](../bug-triage.md), #1; switching, creating and signing out no longer lose writes).
- **Looks like a bug:** a member sees "Delete workspace" and is refused only after confirming (`clients/app/src/screens/settings.tsx`).
- **Looks like a bug:** a workspace deleted elsewhere leaves this device on it with "Sync failed" and no way back to the workspace screen except switching or signing out (`clients/app/src/store.ts` fail).
- Not confirmed: after a create from the workspace screen whose answer never arrived, whether the next start lists the new workspace.
- Not confirmed: whether the gate's workspace screen lists pending invitations; invitations are accepted when the profile is made, and the "Workspaces" dialog in the shell lists them.
- Kept tests: `clients/app/test/app.test.tsx` "asks for a workspace when the account has none"; "opens the workspace menu and the palette from the shell". `clients/app/test/workspace.test.js` "opens the other workspace's saved active tab after a switch and saves nothing into it". `clients/app/test/store.test.js` "keeps a workspace's unsent writes through a switch and sends them on the way back". Contract case "signin/magic-link-profile-and-workspaces" (`crates/aquamarine-contract/tests/cases/signin.rs`) covers the server's workspace list at sign-in. Not confirmed: a contract case for deleting a workspace. Store tests in [records and sync](../foundations/records-and-sync.md): "a refresh started before a workspace switch does not land in the new one".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
