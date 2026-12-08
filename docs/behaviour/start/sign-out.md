# Sign out

## Summary

Sign out ends this device's session. The "Sign out" button on the Sign-in and devices tab of Settings and the palette entry "Sign out" ask "Sign out of this device?" first, or "N changes haven't synced yet" when writes are waiting. The "Sign out" buttons on the profile ("Name your workspace"), workspace, workspace folder and onboarding screens sign out at once, and ask only when writes are waiting. A 401 answer from the server signs out without asking. All of them forget the token and the workspace's data on this device. Writes that were still waiting are kept on this device and sent when the same person signs in to the same workspace again.

## The simple case

The user presses "Sign out" on the Sign-in and devices tab of Settings, in the row "Signed in as <name>". A dialog asks "Sign out of this device?" with "Sign out" and "Cancel". They press "Sign out". The app forgets the token, records and keys, shows the sign-in screen, and then tells the server to end the session. The server address is kept. On the web app the browser then goes to the server's sign-in page.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Asking: Settings "Sign out" or palette "Sign out"
    Asking --> [*]: Cancel, Escape or click outside
    Asking --> SignedOut: "Sign out" (commit)
    [*] --> SignedOut: profile, workspace or folder screen "Sign out", or a 401
    SignedOut --> Ending: local state forgotten, sign-in shown
    Ending --> [*]: server call finished or failed
```

### Starting

Four ways in: the "Sign out" button on the Sign-in and devices tab of Settings, the palette entry "Sign out" (also found by "log out"), the "Sign out" buttons on the profile, workspace, workspace folder and onboarding screens, and a 401 on any request. The Settings button and the palette entry always ask. The gate and onboarding buttons ask only when writes are waiting, with "N changes haven't synced yet" and the line "It syncs when you sign in again on this device." (or "They sync").

### Ending at once

"Cancel", Escape or a click outside the confirmation changes nothing.

### Becoming extended

After confirmation the app stops sync and saves the waiting writes (sealed where the workspace encrypts, and waiting at most a short time for that), then forgets this device's session and data, then asks the server to end the session. A 401 does the same without the request to end the session.

### While extended

The server call may fail; the sign-out has already happened on this device.

### Finishing

This device forgets: the token, the chosen workspace, the change feed position, the copy of the workspace's records, the snapshot, the link index and the keys held in memory. Extension tokens for every workspace are removed from this device and each is sent a request to end its session. It keeps: the server address and sign-in method flags, each workspace's folder path, and the outbox (the unsent writes, in the browser's IndexedDB, under the server, workspace and person). It also keeps the capture messages the tray could not write to the daily note, in IndexedDB under the server, workspace and person, plain when notes are not encrypted and sealed when they are (with their count beside them in plain); `dropped_notes`, the ids of notes made on this device and discarded; `encrypted_collections`, each workspace's encrypted collection names and key versions; and `held_writes`, the count of unsent writes and the workspace's name, shown at the next sign-in. The sidebar order, hidden links and width are in the member's preferences on the server, so they come back after the next sign-in. The app shows sign-in, with "N changes weren't sent." when writes are held. The outbox and the capture messages are kept however long the next sign-in takes, as long as the workspace is still the person's. They are dropped only when the person discards them, or when a sign-in's workspace list from the server no longer has the workspace (the person left or was removed, or it was deleted); the note "N unsent changes for <workspace> were dropped because you no longer have access." then shows once. Until the app has heard the server's list, as when it starts with no network, nothing is dropped. The session on the server is removed when the request reaches it.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Settings button or palette entry | Asks first. | No effect. |
| Profile, workspace, folder or onboarding screen button | Asks only when writes are waiting. | No effect. |
| 401 | No question, no message. | No effect. |
| Writes waiting | Kept on this device; sent when the same person signs in to the same workspace again. A different person or workspace does not send them. | No effect. |
| Web app | Ends the "Web app" device token and, with the page's CSRF token, `DELETE /session` ends the browser's own session. The browser then goes to `/session/new?return_to=<screen>` and comes back to the same screen after signing in. | No effect. |
| Desktop | Folder files on disk are left as they are. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cancels the confirmation. | No effect. |
| Click outside | Cancels. | No effect. |
| Navigate away | Cannot happen while a dialog is open. | Cannot happen. |
| Switch workspace | Not offered during the dialog. | Not offered. |
| Window hidden or closed | The dialog is gone; still signed in. | Local data is forgotten before the server call is sent, so this device is signed out; if the call had not reached the server, the server session stays. |
| Server unreachable | Sign-out still clears local state. | Same. The server session stays: a device token has no expiry, so it lasts until it is removed from the device list in Settings on another device. |
| Signed out | Already signed out. | Already. |
| Key unavailable | Not applicable. | Not applicable. |
| Changed elsewhere | Not applicable. | Not applicable. |
| Deleted elsewhere | A session removed elsewhere gives a 401 on the next request, which signs out. | Same. |
| Input changes | No effect. | No effect. |

The user is left on sign-in.

## Interactions with other systems

**Permissions.** Any user can sign out.

**Encryption.** Keys held in memory are dropped; the user needs the key again after signing in ([account key](../encryption/account-key.md)).

**Offline and sync.** Queued writes are kept and sent after the same person signs in again ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). If the outbox cannot be saved, the note "Couldn't save unsent changes on this device. Keep the app open until they sync." shows.

**Other devices and members.** Other devices stay signed in.

**History and undo.** None.

**Containers.** The chosen workspace is forgotten.

**Archived and locked state.** None.

**Workspace folder.** Files stay on disk; the saved folder path is kept.

**Publishing.** None.

**Extensions.** Running extensions stop. Every extension token on this device, in every workspace, is removed and a request is sent to end its session.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** Preferences are on the server and are fetched again on the next sign-in.

## Edge cases

- Signing out with the server down works, and leaves the device token valid on the server.
- A 401 on a background sync signs out with no message.

## Open questions and verification

- Fixed since the first draft: web-app sign-out ends the browser session ([bug triage](../bug-triage.md), #11), and sign-out no longer discards waiting writes ([bug triage](../bug-triage.md), #1, which still applies to deleting a workspace).
- Not confirmed: whether the 401 path keeps writes when the keychain is locked; with the keychain locked a 401 is ignored (`store.fail`).
- Kept tests: `clients/app/test/store.test.js` "sign out clears local state even when the server call fails"; "a 401 on a write signs out, keeps the unsent write and sends it once the same person signs in again"; "keeps unsent writes through sign-out for the same person only"; "in the web build, sign out also ends the browser session the app was opened from"; "drops the token on 401". `clients/app/test/app.test.tsx` "sends the web app to the server's sign-in page on sign-out, set to come back to the same screen". `clients/app/test/extensions.test.tsx` "keeps tokens and settings per workspace and drops all of them on sign-out". Further tests are listed in [records and sync](../foundations/records-and-sync.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
