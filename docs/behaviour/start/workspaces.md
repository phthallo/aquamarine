# Workspaces

## Summary

A workspace holds one set of tasks, pages, routines and settings. After sign-in the user must have one chosen. This document covers the workspace screen (choose or create), creating another workspace later, switching between workspaces, and deleting one. Switching, deleting and creating a workspace from the shell empty the outbox on this device without warning ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)).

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
    Switching --> Chosen: records emptied, full fetch (outbox emptied)
    Chosen --> Confirm: Settings, "Delete workspace"
    Confirm --> Chosen: Cancel, or server refuses (error note)
    Confirm --> Confirm: 409 names published pages not listed yet
    Confirm --> List: deleted (outbox emptied)
    Confirm --> Chosen: deleted, one workspace left (outbox emptied)
```

### Starting

- **After sign-in** with several workspaces or none, or after a delete that leaves none or more than one. With none, the screen is headed "Name your workspace" and shows the "Workspace name" field and "Create" in place. Otherwise it is headed "Workspaces", lists each workspace as a button with its name, and has a "New workspace" button that opens a dialog titled "New workspace" with the same field and button. Both have a "Sign out" button ([sign out](sign-out.md)).
- **Create later** from the "New workspace" button in the switcher dialog, the "New workspace" button on the Workspace tab of Settings, or the palette entry "New workspace". Each opens the "New workspace" dialog.
- **Switch** from the workspace button at the top of the sidebar (it shows the workspace name and has the tooltip "Switch workspace"), which opens a dialog titled "Workspaces" listing every workspace with a check mark on the current one and, on desktop, each one's folder path or "No folder yet". Also from the select on the Workspace tab of Settings (shown only with more than one workspace) or the palette entries "Switch to <name>" (one per other workspace).
- **Delete** from the "Delete workspace" button on the Workspace tab of Settings, in the "Danger" group, on the row "Delete this workspace" with the hint "Only the owner can. Tasks, pages and members go with it."

### Ending at once

Clicking the current workspace in the switcher dialog closes the dialog and changes nothing; the palette does not list the current workspace. Cancelling the "New workspace" dialog or the delete confirmation changes nothing. A blank name does nothing when "Create" is pressed.

### Becoming extended

Creating sends the name to the server when "Create" or Enter is pressed and waits; "Create" is disabled while it waits. Deleting first asks `Delete the workspace "<name>" and everything in it for every member?` with "Delete workspace" and "Cancel". When this device knows of live published pages, the confirmation also says "1 published page goes offline for good: <list>." or "N published pages go offline for good: <list>.". After "Delete workspace" the app sends the delete and waits. Switching empties this device's copy at once and starts a full fetch of the other workspace.

### While extended

The user waits on the server; neither create nor delete is queued. Sync keeps running during a delete. During a switch the records are empty until the fetch lands; the workspace name shown stays the old one until the fetch brings the new one. A refresh begun before the switch does not land in the new one.

### Finishing

- **Create.** The server makes the workspace with the user as owner. The client chooses it, which empties this device's records and outbox, then the folder screen (desktop) and onboarding follow before the shell.
- **Switch.** The queued writes of the old workspace are discarded. The chosen workspace is remembered for the next start.
- **Delete.** Only the owner can delete; any other member gets the error note "Only the owner can delete a workspace." after confirming. If the workspace has live published pages, the server answers 409 with the list. If that list names a page the confirmation did not show, the app asks again with the full list; otherwise it repeats the delete with the take-down confirmed, without asking again. Everything in the workspace is removed on the server. On this device the records and outbox are emptied. With exactly one workspace left, that one is chosen; otherwise the user is on the workspace screen.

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
| Deleted elsewhere | Requests for the deleted workspace are answered "not found"; the sync status shows "Sync failed" and the user stays on the workspace with its local copy. The client does not return to the workspace screen. | Same. |
| Input changes | No effect. | No effect. |

The user is left on the previous workspace, the new one, or the workspace screen.

## Interactions with other systems

**Permissions.** Only the owner deletes. Any signed-in user creates workspaces.

**Encryption.** Each workspace has its own encryption state and keys.

**Offline and sync.** Create and delete wait for the server. Switching empties the local copy at once, so the other workspace has no records on this device until the server is reached.

**Other devices and members.** On other devices, requests for a deleted workspace fail with "not found" and the sync status shows "Sync failed"; they stay on it until the user switches or signs out.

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

- **Looks like a bug:** switch, delete and sign-out empty the outbox with no warning ([bug triage](../bug-triage.md), #1). Creating a workspace from the shell does the same, because it chooses the new workspace (`clients/app/src/store.ts` createWorkspace, chooseWorkspace).
- **Looks like a bug:** a member sees "Delete workspace" and is refused only after confirming (`clients/app/src/screens/settings.tsx`).
- **Looks like a bug:** a workspace deleted elsewhere leaves this device on it with "Sync failed" and no way back to the workspace screen except switching or signing out (`app/models/session.rb` workspace_for; `clients/app/src/store.ts` fail).
- Product question: should switch, create and delete warn about queued writes?
- Not confirmed: after a create from the workspace screen whose answer never arrived, whether the next start lists the new workspace.
- Kept tests: `clients/app/test/app.test.tsx` "asks for a workspace when the account has none"; "opens the workspace menu and the palette from the shell". `clients/app/test/workspace.test.js` "opens the other workspace's saved active tab after a switch and saves nothing into it". Server: `test/integration/api_test.rb` "only the owner deletes a workspace, and everything in it goes"; `test/integration/publishing_test.rb` "deleting a workspace with published pages needs confirming"; `test/controllers/app_controller_test.rb` "serves the client build signed in with a device token for the workspace". `test/integration/sign_in_flow_test.rb` "a second workspace is created in the browser and opens in the web app" covers the server's own workspace list page, not the client's screen. Store tests in [records and sync](../foundations/records-and-sync.md): "a refresh started before a workspace switch does not land in the new one".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
