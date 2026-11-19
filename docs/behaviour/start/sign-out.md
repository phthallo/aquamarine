# Sign out

## Summary

Sign out ends this device's session. The "Sign out" button on the Account tab of Settings and the palette entry "Sign out" ask "Sign out of this device?" first. On the profile ("What should we call you?"), workspace and workspace folder screens a "Sign out" button signs out at once. A 401 answer from the server signs out the same way, without asking. All of them forget the token and the workspace's data on this device.

## The simple case

The user presses "Sign out" on the Account tab of Settings, in the row "Signed in as <name>". A dialog asks "Sign out of this device?" with "Sign out" and "Cancel". They press "Sign out". The app forgets the token, records and keys, shows the sign-in screen, and then tells the server to end the session. The server address is kept.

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

Four ways in: the "Sign out" button on the Account tab of Settings, the palette entry "Sign out" (also found by "log out"), the "Sign out" buttons on the profile, workspace and workspace folder screens, and a 401 on any request. The Settings button and the palette entry ask first.

### Ending at once

"Cancel", Escape or a click outside the confirmation changes nothing.

### Becoming extended

After confirmation the app stops sync and forgets this device's session and data first, then asks the server to end the session. A 401 forgets the same data and sends no request to end the session.

### While extended

The server call may fail; the sign-out has already happened on this device.

### Finishing

This device forgets: the token, the chosen workspace, the change feed position, the copy of the workspace's records, the outbox (queued writes are lost, and the confirmation does not say so), the snapshot, the link index and the keys held in memory. Extension tokens for every workspace are removed from this device and each is sent a request to end its session. It keeps: the server address and sign-in method flags, the sidebar order, hidden items and width, and each workspace's folder path. The app shows sign-in. The session on the server is removed when the request reaches it.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Settings button or palette entry | Asks first. | No effect. |
| Profile, workspace or folder screen button | No question. | No effect. |
| 401 | No question, no message. | No effect. |
| Writes waiting | Lost. | No effect. |
| Web app | Ends the "Web app" device token; the browser's own session cookie stays, so reloading signs back in with a "Web app" device token. That reload clears the browser's local storage for the app, including the sidebar order, hidden items and width. | No effect. |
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

**Offline and sync.** Queued writes are lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)).

**Other devices and members.** Other devices stay signed in.

**History and undo.** None.

**Containers.** The chosen workspace is forgotten.

**Archived and locked state.** None.

**Workspace folder.** Files stay on disk; the saved folder path is kept.

**Publishing.** None.

**Extensions.** Running extensions stop. Every extension token on this device, in every workspace, is removed and a request is sent to end its session.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** Device-level choices stay; workspace preferences are fetched again on next sign-in.

## Edge cases

- Signing out with the server down works, and leaves the device token valid on the server.
- A 401 on a background sync signs out with no message.

## Open questions and verification

- **Looks like a bug:** web-app sign-out leaves the browser session, so a reload signs back in (`app/controllers/app_controller.rb`; `clients/app/src/store.ts` signOut; [bug triage](../bug-triage.md), #11).
- **Looks like a bug:** the outbox is lost on sign-out and the confirmation does not mention it ([bug triage](../bug-triage.md), #1).
- Product questions: should web sign-out end the browser session; should the profile, workspace and folder screen buttons confirm.
- Kept tests: `clients/app/test/store.test.js` "sign out clears local state even when the server call fails"; "a 401 on a write signs out and forgets the workspace data". `clients/app/test/extensions.test.tsx` "keeps tokens per workspace and revokes all of them on sign-out". Further 401 tests are listed in [records and sync](../foundations/records-and-sync.md). Server: `test/integration/sign_in_flow_test.rb` "sign out ends the browser session" covers the server's own sign-out for the browser session, which the web app's "Sign out" does not use.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
