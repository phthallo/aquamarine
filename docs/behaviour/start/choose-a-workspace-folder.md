# Choose a workspace folder

## Summary

On the desktop app, every workspace is mirrored to a folder of Markdown files on this device ([workspace folder](../workspace-folder/workspace-folder.md)). The first time a workspace is opened on a device it has no folder, so the app shows a screen headed "Workspace folder" and does not continue until one is chosen. This document covers only that screen. The web app has no folder and never shows it.

## The simple case

The user opens a workspace on a new laptop. The screen shows the workspace name under the heading, says "Notes already in a folder are kept." and offers "New folder" and "Use existing folder". They press "New folder", and a system dialog titled "Choose where to make the workspace folder" opens. They pick a location and confirm. The app makes a folder named after the workspace inside that location, remembers it for this workspace, writes the first mirror into it and opens onboarding or the shell.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Asking: desktop, no folder for this workspace
    Asking --> Picking: New folder or Use existing folder
    Picking --> Asking: dialog cancelled
    Picking --> Checking: folder picked
    Checking --> Asking: saved for another workspace on this device (error note)
    Checking --> Saved: path saved (commit)
    Saved --> [*]: screen replaced, first mirror runs
    Asking --> SignedOut: Sign out
```

### Starting

The screen opens when the desktop app has a signed-in, chosen workspace and no saved folder path for it on this device: after sign-in, after creating a workspace, or after switching to one. It comes before onboarding. Buttons: "New folder", "Use existing folder", "Sign out". "New folder" is disabled until the workspace name is known.

### Ending at once

Cancelling the system dialog returns to the screen with nothing saved.

### Becoming extended

"New folder" opens a system dialog titled "Choose where to make the workspace folder"; the folder used is a new one inside the picked location, named after the workspace. "Use existing folder" opens a system dialog titled "Choose the workspace folder"; the picked folder itself is used. The app compares the path with the folder paths saved on this device for the user's other workspaces. It does not read the folder for this check.

### While extended

Both buttons are disabled while the app makes the folder if it does not exist. Notes already in the folder are kept and are not overwritten or moved.

### Finishing

The folder path is saved on this device for this workspace and the screen is replaced by onboarding or the shell at once; the first mirror is written after that. If the folder cannot be made, its error shows as an error note and nothing is saved. If the path is already saved for another workspace on this device, the error note "That folder belongs to <name>. Each workspace needs its own folder." shows and nothing is saved. The folder can be changed later on the Workspace tab of Settings, in the "Folder" row: "Open", "Change" (a system dialog titled "Move the workspace to another folder"), and "Retry", which appears only when the last mirror failed.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Desktop | Screen shown. | No effect. |
| Web app | Never shown. | Cannot happen. |
| New folder | The picked location is the parent; a folder named after the workspace is made inside it. If that folder already exists, it is used as it is. | No effect. |
| Existing folder with notes | Adopted without overwriting. | No effect. |
| Folder saved for another workspace on this device | Refused. A folder used by another workspace on another device, or one inside another workspace's folder, is not detected. | No effect. |
| Windows paths | The check and the "New folder" path strip and join with `/` only, so a trailing `\` is not removed. Whether the system dialog ever returns one is Not confirmed. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the screen; the system dialog closes. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the screen has no navigation. | Cannot happen. |
| Switch workspace | Not offered here. | Not offered. |
| Window hidden or closed | Nothing saved. | The path is saved as soon as the folder exists; closing during the first mirror keeps the path, and the mirror runs again after the next start, since every store change schedules a run. |
| Server unreachable | No effect on the screen. | No effect. |
| Signed out | "Sign out" signs out at once with no confirmation. | Same. |
| Key unavailable | Not applicable. | Not applicable. |
| Changed elsewhere | Not applicable. | Not applicable. |
| Deleted elsewhere | Not applicable. | Not applicable. |
| Input changes | No effect. | No effect. |

The user is left on this screen, or past it with the folder saved.

## Interactions with other systems

**Permissions.** The user needs file access to the picked folder.

**Encryption.** Not confirmed whether notes are written to the folder as plain Markdown in an encrypted workspace; see [workspace folder](../workspace-folder/workspace-folder.md).

**Offline and sync.** Works offline.

**Other devices and members.** The path is per device.

**History and undo.** None.

**Containers.** One folder per workspace.

**Archived and locked state.** None.

**Workspace folder.** This document owns only the first choice.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** None; the path is stored per device and workspace.

## Edge cases

- Picking the same folder for two workspaces on this device is refused, also when one path ends in `/` and the other does not. Picking the folder already saved for the same workspace is allowed.
- The folder screen comes before onboarding.
- Before the per-workspace folders, one folder served every workspace. On first start after that change, it is kept as the folder of the workspace that is open.

## Open questions and verification

- **Looks like a bug:** the folder screen's "Sign out" skips confirmation (`clients/app/src/screens/onboarding.tsx`).
- Not confirmed: whether the Windows system dialog returns a path with a trailing `\`, which the check would not strip (`clients/app/src/vault.ts` ownerOf; `clients/app/src/screens/onboarding.tsx` choose).
- Kept tests: none for this screen directly. `clients/app/test/vault.test.js` "gives each workspace its own folder" proves the refusal and that a switched-to workspace needs a folder; it and "adopts a folder that already has notes without overwriting or moving them" belong to [workspace folder](../workspace-folder/workspace-folder.md).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
