# Account key

## Summary

The account key is what makes end-to-end encryption possible. It is made once, on the desktop app, in Settings, Account, "Account key". Every encrypted collection key is wrapped to it, and every device that reads encrypted data is approved by it. The server calls it the identity key and never holds its private half.

The desktop app holds the whole key. A browser holds only the half that decrypts, so the web app can read encrypted data once it is approved but cannot make, replace, recover or approve anything: it shows "Set up the account key in the desktop app first." and the error "Only the desktop app can do this: it holds the whole account key." This document covers making the key, the states the section shows, replacing it, recovering it and revoking a device. Approving a device is in [approve a device](approve-a-device.md); turning encryption on is in [encrypt a collection](encrypt-a-collection.md); what a device without a key sees is in [locked records](locked-records.md). What the server can and cannot see is in the [privacy model](../../privacy-model.md).

## The simple case

The user opens Settings, Account on the desktop app. "Account key" shows "End-to-end encryption on this device". They choose "Set up the account key". A native window titled "Your recovery code" shows a code with the text "Write this code down... not shown again". They write it down and close the window. The section now shows the device as approved. Nothing is encrypted yet; the "Notes and calendar" rows below offer "Encrypt end to end".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Start: open Account key
    Start --> NoKey: no device key available
    Start --> Set up: server has no account key
    Start --> Approve: server has a key, this device not approved
    Start --> Approved: this device approved
    Set up --> RecoveryCode: Set up the account key
    RecoveryCode --> Approved: window closed
    Approved --> Replace: Replace
    Replace --> Approved: confirm, new key and new recovery code
    Replace --> Approved: Cancel
    Approve --> EnterCode: Enter recovery code
    EnterCode --> Approved: code matches
    EnterCode --> Approve: code wrong or window closed
    Approved --> Revoked: Revoke a device, confirm
```

### Starting

Opening the section loads the key state from the server and this device's key. The section is on the Account tab, below "Devices". The state decides what shows:

- **Set up** ("Set up the account key"): the server has no account key. Desktop only.
- **Approve this device**: the server has a key and this device is not approved. The section shows a pairing code and a "Check again" button. The user approves it from a desktop that holds the full key ([approve a device](approve-a-device.md)).
- **Enter recovery code**: offered on a device that has no approval, to take the key back with the recovery code.
- **Trust the approval**: this device was approved and the approval is new. Button "Codes match".
- **Replace**: on an approved desktop, "Replace" makes a new key. Danger confirm "Replace the account key?". Before the key changes, a native dialog with the same title names the devices being removed (or says no device is removed); "Replace" goes on and cancelling changes nothing.
- **Reset notice**: "Your account key was replaced since this device last trusted it. Continue only if you or your own device did this."
- With no system keychain the section says so, and falls back to a file in the app data folder (desktop). While the keychain is slow to answer, "Waiting for the system keychain..." appears after 1.5 seconds. If the keychain refuses, the error is "The system keychain did not give access to this device's key. Unlock it and try again."

### Ending at once

Closing Settings, switching tab or pressing Escape on a confirm changes nothing. A recovery window closed without a code, and a native dialog declined, end the action with nothing changed.

### Becoming extended

Setting up, replacing and revoking wait for the server and for native dialogs: "Trust this account key?" (button "The codes match"), "Make a new account key?" (button "Make a new key"; text "Your account key was reset. A new key replaces it: every other device must be approved again, and keys only the old one held are lost."), "Approve a device?" (button "Approve") and, for members, a safety number confirm. The recovery code is shown once in "Your recovery code".

### While extended

The buttons are disabled while the call runs. A dialog is native and modal to the app. The recovery code is not stored anywhere the app can show again.

### Finishing

- **Set up:** the key is made on the device, the recovery code is shown once, the device is approved.
- **Replace:** a new key version is signed by the previous one and every held collection key is re-wrapped. Devices the new version leaves out are cut off and must be approved again; keys only the old key held are lost.
- **Recover:** entering the recovery code in the window titled "Recovery code" restores the key. A wrong code gives "that recovery code does not match this account key". A declined window gives "No recovery code was entered."
- **Revoke a device:** "Revoke" opens "Revoke <name>?"; confirming rotates the account key and re-keys every collection this device holds.
- **Members:** "Members' keys" lists each member's "Safety number": twelve groups of five digits, six for each person's key, in the same order on both sides. "Verify" confirms it after comparing the digits in person or on a call you trust; "Share keys" then gives the member the collection keys.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Desktop app | Can set up, replace, recover, approve, revoke and verify. Key held in Rust. | No effect. |
| Web app | Reads only. Setup actions show "Only the desktop app can do this: it holds the whole account key." | No effect. |
| System keychain available | Device key kept in the OS keychain. | A locked keychain stops setup with the keychain message. |
| No keychain | Device key kept in a file in the app data folder; the section says so. | No effect. |
| Owner or member | Same section. Members see "Members' keys". | No effect. |
| Narrow window | Same. | No effect. |
| Account key newer than the one this device trusts | State "Trust the approval" or the reset notice. | Confirming records the new pin. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm with nothing changed. | Same on a confirm. A native dialog is closed by its own buttons; declining it ends the action. |
| Click outside | Closes a confirm with nothing changed. | No effect on a native dialog. |
| Navigate away | The section closes; nothing was changed. | The call continues; its result is not shown. Not confirmed. |
| Switch workspace | The section is rebuilt for the other workspace. | The call for the old workspace may still finish. Not confirmed. |
| Window hidden or closed | Nothing to keep. | A recovery code not yet written down is lost with the window; the key may already be made. Not confirmed. |
| Server unreachable | The section cannot load the key state and shows an error. | Setup and replace fail with the error; nothing changes. |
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

**AI and MCP.** "New MCP token with keys" in Settings, Devices makes a token that carries collection keys. It is offered on the desktop app only. See [encrypt a collection](encrypt-a-collection.md).

**Notifications and webhooks.** No interaction.

**Preferences.** None. The trust pin is kept on this device.

## Edge cases

- When a member leaves a workspace, the first desktop that holds the full key re-keys automatically and shows "A member left the workspace, so <collection> moved to a new key they do not have."
- If the user closes the app between making the key and writing down the recovery code, the key exists and the code cannot be shown again. Not confirmed whether the code can be regenerated.
- An earlier version kept the device key in `localStorage`; it is moved into the keychain on first use.

## Open questions and verification

- **Looks like a bug (low): out-of-date copy.** The "Notes and calendar" row for pages says bodies are encrypted and titles stay readable to the server (`clients/app/src/screens/settings/account_key.tsx:13`). The code seals title and body together (`clients/app/src/sealing.ts`, `app/models/page.rb`), and the privacy model says the same.
- Whether the recovery code can be shown again, and what happens if the app closes while the code window is open: Not confirmed.
- Kept tests, client: `clients/app/test/collection_crypto.test.ts` "opens a token, its grant and a record made by the server"; `clients/app/test/extensions.test.tsx` "moves a collection a member who left held to a new key" and "drops the keys it opened on sign-out".
- Server: `test/models/collection_crypto_test.rb` "a token made on the device opens its private key, its grant and a record" and "a grant signed by the desktop verifies"; `test/integration/end_to_end_collections_test.rb` "a new key version needs the previous version's signature and every collection key, and cuts off the devices it leaves out", "a key made from scratch needs a recovery check, and a reset drops the keys wrapped to the old one", "encryption in a shared workspace goes to every member's key, signatures are checked, and a member who leaves loses their keys", "a new key version carries keys of a disabled extension, and is not asked for keys another member signed", "a key wrapped to an account key without its granter's signature is refused", "revoke and re-key cuts the revoked token off and keeps the others working", "a re-key in a shared workspace keeps another member's token working", "re-encrypting refuses records that changed since the device read them".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
