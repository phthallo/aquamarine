# Account key

## Summary

The account key is what makes end-to-end encryption possible. It is made once, on the desktop app, in Settings, Encryption, "Account key". Every encrypted collection key is wrapped to it, and every device that reads encrypted data is approved by it. The server calls it the identity key and never holds its private half.

The desktop app holds the whole key. A browser holds only the half that decrypts, so the web app can read encrypted data once it is approved but cannot make, replace, recover or approve anything: it shows "Set up the account key in the desktop app first." and the error "Only the desktop app can do this: it holds the whole account key." This document covers making the key, the states the section shows, replacing it, recovering it and revoking a device. Approving a device is in [approve a device](approve-a-device.md); turning encryption on is in [encrypt a collection](encrypt-a-collection.md); what a device without a key sees is in [locked records](locked-records.md). What the server can and cannot see is in the [privacy model](../../privacy-model.md).

## The simple case

The user opens Settings, Encryption on the desktop app. The "Account key" group shows "End-to-end encryption on this device" with a "Start" button. They press "Start", which makes this device's key and checks for an account key. The group then shows "Set up the account key". They press "Set up". A native window titled "Your recovery code" shows a code with the text "Write this code down and keep it somewhere safe. It is the only way back into your encrypted data if you lose every device, and it is not shown again." They write it down and close the window. The group now says "This device holds the whole key and can approve others." Nothing is encrypted yet; the "Notes and calendar" rows below offer "Encrypt end to end".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NoDeviceKey: open Account key
    NoDeviceKey --> Start: Start
    Start --> Set up: server has no account key
    Start --> Approve: server has a key, this device not approved
    Start --> Trust: approval is new on this device
    Start --> Approved: this device approved
    Set up --> RecoveryCode: Set up
    RecoveryCode --> Approved: window closed
    Approve --> EnterCode: Enter recovery code
    Approve --> RecoveryCode: Replace, confirm
    EnterCode --> Approved: code matches
    EnterCode --> Approve: code wrong or window closed
    Trust --> Approved: Codes match
    Approved --> Revoked: Revoke a device, confirm
    Approved --> RecoveryCode: Make a new recovery code, confirm
```

### Starting

Opening the section loads the key state from the server and this device's key. The "Account key" group is on the Encryption tab of Settings, above the collection rows. The state decides what shows:

- **Start** ("End-to-end encryption on this device"): this device has no key yet. The device key is made only after the user presses "Start", because reading the keychain can prompt. After 1.5 seconds without an answer the group adds "Waiting for the system keychain. Unlock it if it asks for your password. If no window appears, unlock the keychain yourself (on Linux, the "Login" keyring in your passwords app), then press Start again."
- **Set up** ("Set up the account key" with a "Set up" button): the server has no account key. Desktop only; in a browser the group says "Set up the account key in the desktop app first."
- **Approve this device**: the server has a key and this device is not approved. The group shows a pairing code and a "Check again" button. The user approves it from a desktop that holds the full key ([approve a device](approve-a-device.md)). On a desktop it also shows "Use the recovery code" ("Enter recovery code", typed into a separate window) and "Replace the account key" ("Replace", for when the key and its recovery code are both lost). Danger confirm "Replace the account key?": "Use this only if no device can open your account key and the recovery code is lost. Everything encrypted end to end becomes unreadable, and every device must be approved again."
- **Trust the approval**: this device was approved and the approval is new. The group shows the code and "Codes match".
- **Reset notice**: "Your account key was replaced since this device last trusted it. Continue only if you or your own device did this." It shows above "Trust the approval".
- **Approved**: the group says "This device holds the whole key and can approve others." on a desktop that holds the full key, "This device can read and write encrypted collections. Approving devices needs one that holds the whole key." on a desktop with half, and "This browser can read and write encrypted collections. Approving devices and sharing keys needs the desktop app." in a browser. If the server sent keys that no trusted key signed, the group adds "<n> keys the server sent were not signed by a key this device trusts and were ignored." The device rows, the "Notes and calendar" rows and "Members' keys" show below. On a desktop that holds the full key, a "Recovery code" row ("Make a new one if yours may have leaked.") has "Make a new recovery code", which opens the confirm "Make a new recovery code?": "The current code stops working. The account key is replaced and every encrypted collection moves to a new key."
- **A lost device key**: "This session's key is not on this device. If you keep it in a password manager or keychain app, start or unlock it and reopen Aquamarine; otherwise sign in again to use encryption here."
- With no system keychain the group says so: "This computer has no system keychain, so this device keeps its keys in a file in the app's data folder. Anyone with a copy of the disk can read them. Install a keychain such as GNOME Keyring or KWallet and reopen Aquamarine to move them there." If the keychain refuses, the error is "The system keychain did not give access to this device's key. Unlock it and try again."

### Ending at once

Closing Settings, switching tab or pressing Escape on a confirm changes nothing. A recovery window closed without a code, and a native dialog declined, end the action with nothing changed.

### Becoming extended

Setting up, replacing and revoking wait for the server and for native dialogs: "Trust this account key?" (button "The codes match"), "Make a new account key?" (button "Make a new key"; text "Your account key was reset. A new key replaces it: every other device must be approved again, and keys only the old one held are lost."), "Approve a device?" (button "Approve") and, for members, a safety number confirm. The recovery code is shown once in "Your recovery code".

### While extended

The buttons are disabled while the call runs. A dialog is native and modal to the app. The recovery code is not stored anywhere the app can show again.

### Finishing

- **Set up:** the key is made on the device, the recovery code is shown once, the device is approved.
- **Replace:** a new key is made from scratch with a new recovery code. Every other device must be approved again, and keys only the old key held are lost. The group shows "Replace" only on a desktop that cannot open the current key.
- **Recover:** entering the recovery code in the window titled "Recovery code" restores the key. A wrong code gives "that recovery code does not match this account key", and so does a code that a newer one replaced. A declined window gives "No recovery code was entered."
- **Revoke a device:** on an approved desktop that holds the full key, each other device row has "Approve", "Approve to read and write" or "Revoke". "Revoke" opens "Revoke <name>?": "Signs it out, replaces the account key and moves every encrypted collection to a new key. The keys it kept can't open anything written after this." Under it is the checkbox "Also make a new recovery code", off by default. Confirming rotates the account key and re-keys every collection this device holds. With the box checked, the native "Replace the account key?" dialog adds "You also get a new recovery code, and the current one stops working.", and the new code is shown once in "Your recovery code".
- **Make a new recovery code:** the same rotation and re-keying with no device removed. The new code is shown once in "Your recovery code", which adds "Your old recovery code no longer works." The new key version carries the new recovery key and is signed by the previous version, so other devices follow it without being approved again.
- **Members:** "Members' keys" lists each member with "Safety number": twelve groups of five digits, six for each person's key, in the same order on both sides. Under it the text reads "Compare safety numbers in person or on a call before you verify. Only verified members get keys from you." "Verify" confirms it after comparing the digits; "Share keys" then gives the member the collection keys. A member who has no account key yet shows "No account key yet".

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Desktop app | Can set up, replace, recover, approve, revoke and verify. Key held in Rust. | No effect. |
| Web app | Reads only. Setup actions show "Only the desktop app can do this: it holds the whole account key." | No effect. |
| System keychain available | Device key kept in the OS keychain. | A locked keychain stops setup with the keychain message. |
| No keychain | Device key kept in a file in the app data folder; the group says so. | No effect. |
| Owner or member | Same group. Members see "Members' keys". | No effect. |
| Narrow window | Same. | No effect. |
| Account key newer than the one this device trusts | State "Trust the approval" or the reset notice. | Confirming records the new pin. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm with nothing changed. | Same on a confirm. A native dialog is closed by its own buttons; declining it ends the action. |
| Click outside | Closes a confirm with nothing changed. | No effect on a native dialog. |
| Navigate away | The group closes; nothing was changed. | The call continues; its result is not shown. Not confirmed. |
| Switch workspace | The group is rebuilt for the other workspace. | The call for the old workspace may still finish. Not confirmed. |
| Window hidden or closed | Nothing to keep. | A recovery code not yet written down is lost with the window; the key may already be made. Not confirmed. |
| Server unreachable | The group cannot load the key state and shows an error with a retry. | Setup and replace fail with the error; nothing changes. |
| Signed out | The keys held in memory are dropped. | Same; the action ends. |
| Key unavailable | The keychain message shows and nothing can be set up. | Same. |
| Changed elsewhere | A key replaced elsewhere shows the reset notice and "Trust the approval". | Same on the next load. |
| Deleted elsewhere | A device revoked elsewhere shows as not approved. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Setting up, replacing and recovering need the desktop app. Any signed-in member can have a key; the server checks that new key versions are signed by the previous version.

**Encryption.** This document is the root of it. Rotation signatures chain key versions; a client pins the key it trusts, and a newer key asks the user to trust it. See the [privacy model](../../privacy-model.md).

**Offline and sync.** Key operations are not queued; they wait for the server ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Other devices lose access when a key is replaced or a device revoked, until approved again. Members compare safety numbers.

**History and undo.** No undo. A replaced key cannot be taken back, and a lost recovery code cannot be shown again.

**Containers.** The account key is per user. Collection keys are per workspace; one device holds keys for the same collection in two workspaces.

**Archived and locked state.** Devices without approval see locked records ([locked records](locked-records.md)).

**Workspace folder.** No interaction with the key itself. Encrypted notes are written to the folder as the device reads them. Not confirmed.

**Publishing.** No interaction.

**Extensions.** An extension's encrypted collection keys are re-keyed with the others; a disabled extension's keys are carried into the new version.

**AI and MCP.** "New MCP token with keys" in Settings, Sign-in and devices, on the "MCP clients" subpage, makes a token that carries collection keys. It is offered on the desktop app only. See [encrypt a collection](encrypt-a-collection.md).

**Notifications and webhooks.** No interaction.

**Preferences.** None. The trust pin is kept on this device.

## Edge cases

- When a member leaves a workspace, the first desktop that holds the full key re-keys automatically and shows "A member left the workspace, so <collection> moved to a new key they do not have."
- If the user closes the app between making the key and writing down the recovery code, the key exists and the code cannot be shown again. "Make a new recovery code" gives a new one.
- A server that kept an old version's recovery grant can serve that version as current; the replaced code then opens that old version and the collection keys wrapped to it. Collections the desktop that made the new code held moved to new keys at the change, so records written to them afterwards stay out of reach.
- A browser that kept an earlier unsigned key wrapped to it opens it but seals nothing new with it, and takes no unsigned key once it trusts an account key.

## Open questions and verification

- What happens if the app closes while the code window is open: Not confirmed.
- Kept tests, desktop: `clients/app/src-tauri/src/keys/tests.rs` "a rotation signed by the previous key can replace the recovery code". Server: `crates/aquamarine-server/src/routes/keys.rs` "a rotation changes the recovery key only with a check and the previous signature".
- The native dialog texts are in `clients/app/src-tauri/src/keys/mod.rs`; the tests do not run them.
- Kept tests, client: `clients/app/test/account_keys.test.ts` "signs the same device message as the server and checks its signatures", "shows the same pairing code as the desktop app", "opens only collection keys its own account key signed, after the person confirms the approval", "takes no unsigned key wrapped to this browser once it trusted an account key" and "does not trust a key the server swapped in"; `clients/app/test/collection_crypto.test.ts`; `clients/app/test/extensions.test.tsx` "moves a collection a member who left held to a new key" and "drops the keys it opened on sign-out".
- Server, `crates/aquamarine-contract/tests/cases/keys.rs`: `keys/identity-key-lifecycle`, `keys/identity-key-refusals`, `keys/collection-keys`, `keys/collection-keys-refusals`, `keys/encryption-pages` and `keys/encryption-refusals`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
