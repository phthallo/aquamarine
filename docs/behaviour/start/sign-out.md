# Sign out

## Summary

Sign out ends this device's session. The "Sign out" button on the Sign-in and devices tab of Settings and the palette entry "Sign out" always ask first. The "Sign out" buttons on the profile ("Name your workspace"), workspace, workspace folder and onboarding screens ask only when writes or files are waiting, or when the device can't check for waiting files or another window doesn't answer. A 401 answer from the server signs out without asking. In the web app, a tab also signs out when another tab removes or replaces the shared token. All of them forget the token and every workspace's copy on this device, unless another tab has already signed in again. Writes that were still waiting are kept on this device and sent when the same person signs in to the same workspace again.

## The simple case

The user presses "Sign out" on the Sign-in and devices tab of Settings, in the row "Signed in as <name>". A dialog asks "Sign out of this device?" with "Sign out" and "Cancel". They press "Sign out". The app forgets the token, the device copies of every workspace and the keys, shows the sign-in screen, and then tells the server to end the session. The server address is kept. On the web app the browser then goes to the server's sign-in page.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Asking: Settings "Sign out" or palette "Sign out"
    Asking --> [*]: Cancel, Escape or click outside
    Asking --> SignedOut: "Sign out" (commit)
    [*] --> Asking: gate or onboarding "Sign out" with something to ask about
    [*] --> SignedOut: gate or onboarding "Sign out" with nothing waiting, or a 401
    SignedOut --> Ending: local state forgotten, sign-in shown
    Ending --> [*]: server call finished or failed
```

### Starting

Five ways in: the "Sign out" button on the Sign-in and devices tab of Settings, the palette entry "Sign out" (also found by "log out"), the "Sign out" buttons on the profile, workspace, workspace folder and onboarding screens, a 401 on any request, and, in the web app, the shared token being removed or replaced by another tab (sign-out there, or sign-in as someone else). The Settings button and the palette entry always ask: "Sign out of this device?" when nothing is waiting. The gate and onboarding buttons then sign out at once. When writes are waiting, all of them ask "N changes haven't synced yet", with the line "It syncs when you sign in again on this device." (or "They sync"). While photos or files wait in a write box or aren't uploaded yet, in any workspace on this device or only in another window, all of them ask "N files haven't uploaded yet" instead, with "If you sign out now, you lose them." ([photos and files](../shell/composer.md#photos-and-files)). When the device can't list the files that wait, or it or another window takes over 3 seconds to answer, all of them ask "Waiting files couldn't be checked" with "If you sign out now, you lose any files that haven't uploaded yet, and any changes that this device couldn't keep." So they do for a window of an earlier version. Changes that this window or another one couldn't keep on the device, as when it is full, don't sync at the next sign-in. Text or links in a write box that aren't sent count as one such change for each box, also in other workspaces and from closed tabs ([composer](../shell/composer.md#unsent)). The question then says "If you sign out now, you lose it." (or "them") under "N changes haven't synced yet", or "you lose it and 1 change that hasn't synced yet" beside a file. After "Sign out" is pressed in the question, the app checks again, and asks once more if a file or such a change was added while the question was open. It doesn't ask again about the same ones, or once the user accepted that the files couldn't be checked. Pressing "Sign out" again before the sign-out is done or cancelled does nothing.

### Ending at once

"Cancel", Escape or a click outside the confirmation changes nothing.

### Becoming extended

After confirmation the app stops sync and runs the same routine as any other way off a workspace, in this order. While the server can be reached, the write being sent gets its answer (up to 10 seconds) and capture messages being written to the daily note land (up to 3 seconds). Open editors queue their drafts. Held deletes (the Undo window) end and are queued or sent; deletes sent straight to the server, such as tag deletes, are waited for up to 3 seconds. After a 401 or a token change those are not sent, and the tag or workflow stays. The outbox is kept under the workspace's own key (sealed where the workspace encrypts, and waiting at most a short time for that). The workspace's records are cleared and undo and redo history is cleared. Then the app forgets this device's session and data and asks the server to end the session. A 401 and a token change in another tab do the same without the request to end the session, and they still keep drafts and unsent writes. After a 401 the app waits at most 3 seconds for the write being sent and does not wait for capture messages or tag deletes; after a token change it waits for none of them. Sign-out in the web app also removes the token from memory in this tab.

### While extended

The server call may fail; the sign-out has already happened on this device.

### Finishing

This device forgets: the token, the chosen workspace (`account`), `needs_profile`, the person's id (`signed_in_user`), the keys held in memory, what waits in write boxes, the person's files that aren't uploaded yet (after a 401 both are kept, and the files upload once the same person signs in again), and, for every workspace on this device, the change feed position, the snapshot and the time of the last refresh (the three `localStorage` keys `snapshot`, `cursor` and `refreshed_at`, each ending in `<server>|<workspace>`). When the device can't delete the files, or takes over 3 seconds to, `files_to_drop` keeps the server and the person, and each start tries again until they are gone, except while the app doesn't know yet who is signed in. If the same person signs in here first, their files upload instead. After an [account deletion](../settings/passkeys-and-devices.md), `changes_to_drop` does the same for the person's unsent changes; a sign-out alone keeps them. The device forgets all this only while storage still holds this tab's own session. If another tab has already signed in again, with a different token in storage, this tab leaves storage to that tab. Extension tokens for every workspace are removed from this device and each is sent a request to end its session. It keeps: the server address and sign-in method flags, each workspace's folder path, and the outbox (the unsent writes, in the browser's IndexedDB, under the server, workspace, person and tab). It also keeps the capture messages the tray could not write to the daily note, in IndexedDB under the server, workspace and person, plain when notes are not encrypted and sealed when they are (with their count beside them in plain); `dropped_notes`, the ids of notes made on this device and discarded; `files_dropped`, the server, workspace, person and id of each file sent or discarded whose copy the device hasn't deleted yet; `encrypted_collections`, each workspace's encrypted collection names and key versions; and `held_writes`, the count of unsent writes in every tab's outbox for the workspace and person, and the workspace's name, shown at the next sign-in. The sidebar order, hidden links and width are in the member's preferences on the server, so they come back after the next sign-in. The app shows sign-in, with "N changes weren't sent." when writes are held. The outbox and the capture messages are kept however long the next sign-in takes, as long as the workspace is still the person's. They are dropped only when the person discards them, or when a sign-in's workspace list from the server no longer has the workspace (the person left or was removed, or it was deleted); the note "N unsent changes for <workspace> were dropped because you no longer have access." then shows once. Until the app has heard the server's list, as when it starts with no network, nothing is dropped. The session on the server is removed when the request reaches it.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Settings button or palette entry | Asks first. | No effect. |
| Profile, workspace, folder or onboarding screen button | Asks only when writes or files are waiting, or the check for files fails. | No effect. |
| 401 | No question, no message. | No effect. |
| Writes waiting | Kept on this device; sent when the same person signs in to the same workspace again. A different person or workspace does not send them. | No effect. |
| Web app | Ends the "Web app" device token and, with the page's CSRF token, `DELETE /session` ends the browser's own session. The browser then goes to `/session/new?return_to=<screen>` and comes back to the same screen after signing in. | No effect. |
| Web app, another tab | Signing out in one tab signs the others out the ordinary way: their unsent writes are kept, they are never sent with the other person's token, and no server call is made for this. | No effect. |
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
| Changed elsewhere | In the web app, another tab removing or replacing the shared token signs this tab out the ordinary way. Otherwise not applicable. | Same. |
| Deleted elsewhere | A session removed elsewhere gives a 401 on the next request, which signs out. | Same. |
| Input changes | No effect. | No effect. |

The user is left on sign-in.

## Interactions with other systems

**Permissions.** Any user can sign out.

**Encryption.** Keys held in memory are dropped; the user needs the key again after signing in ([account key](../encryption/account-key.md)).

**Offline and sync.** Queued writes are kept and sent after the same person signs in again ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). If the outbox cannot be saved, the warning "Some changes aren't saved on this device yet. Keep the app open until they sync." shows.

**Other devices and members.** Other devices stay signed in.

**History and undo.** Undo and redo history is cleared. A delete still in its Undo window is queued or sent first.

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
- Kept tests: `clients/app/test/store.test.js` "sign out clears local state even when the server call fails"; "a 401 on a write signs out, keeps the unsent write and sends it once the same person signs in again"; "keeps unsent writes through sign-out for the same person only"; "in the web build, sign out also ends the browser session the app was opened from"; "drops the token on 401". `clients/app/test/app.test.tsx` "sends the web app to the server's sign-in page on sign-out, set to come back to the same screen". `clients/app/test/extensions.test.tsx` "keeps tokens and settings per workspace and drops all of them on sign-out". `clients/app/test/two_tabs.test.ts`. `clients/app/test/leave.test.tsx` "on %s, keeps the open draft, the held delete and the queued write for the workspace left, and puts none of them in the next". `clients/app/test/save_on_close.test.ts` "keeps a delete undoable while the page is only hidden, and sends it once the page goes". Further tests are listed in [records and sync](../foundations/records-and-sync.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
