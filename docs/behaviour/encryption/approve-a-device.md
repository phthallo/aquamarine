# Approve a device

## Summary

A new device cannot read encrypted data until a desktop that holds the whole account key approves it. The new device registers a device key and shows a pairing code. The user checks that code on the approving desktop, approves, and the new device then asks the user to trust the approval by comparing codes. Both steps are in Settings, Encryption, "Account key" ([account key](account-key.md)). A desktop can be approved with the whole key ("Approve"), which lets it approve others, or "to read and write", which lets it read and change encrypted data but not approve. A browser can only be approved "to read and write".

The web app can be approved and then read, but it cannot approve anyone.

## The simple case

On a second computer the user opens Settings, Encryption, "Account key". It shows "Approve this device" and a pairing code. On the desktop that holds the key, the same group lists the new device with the buttons "Approve" and "Approve to read and write" ("Approve" is missing for a browser). The user compares the code and presses "Approve to read and write". A native dialog "Approve a device?" shows the code again; they press "Approve". On the new device they press "Check again"; the group shows "Trust the approval" and a code, and they press "Codes match". The device now opens encrypted notes.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Registered: device key registered
    Registered --> Waiting: shows pairing code
    Waiting --> Waiting: Check again (not approved yet)
    Waiting --> Approved: approving desktop confirms
    Approved --> Trusted: Codes match
    Approved --> Waiting: user does not trust it
    Waiting --> Declined: dialog declined on the desktop
```

### Starting

A device registers its public key once; sending the same key again succeeds. The key is a P-256 key kept in the OS keychain on desktop, in a file in the app data folder when there is no keychain, and as a non-extractable key in IndexedDB in the web app. Opening the section on a device with no approval shows "Approve this device" with its pairing code.

On the approving desktop, each device that is not approved has "Approve" (the whole key, desktop devices only) and "Approve to read and write". The dialog text reads: Approve “name”? It will be able to read, change and share your encrypted data, and approve other devices (whole key), or read and change your encrypted data (decrypting device). It asks the user to check that the device shows the same code.

### Ending at once

Declining the dialog or choosing Cancel approves nothing. "Check again" on a device still waiting changes nothing visible.

### Becoming extended

The approving desktop signs a certificate for the device and sends it to the server. The new device waits; nothing refreshes by itself, so "Check again" is how it learns.

### While extended

The pairing code is eight groups of five digits and does not change while it waits. Another device can register at the same time and appears as its own row.

### Finishing

On the new device the approval is not trusted until the user compares the code and presses "Codes match" in "Trust the approval", or the native dialog "Trust this account key?" ("The codes match"). A browser opens only collection keys its own account key signed and ignores unsigned grants, counting them as skipped. After the first trust, an unsigned key wrapped to the browser is not taken. A key the server swapped in is not trusted.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Approve | The desktop holds the whole key: reads, changes, shares and approves. | No effect. |
| Approve to read and write | The device reads and changes encrypted data. | No effect. |
| New device is the web app | Shows the same pairing code as the desktop. Cannot approve others. | No effect. |
| New device is a desktop with no keychain | Device key in a file; the section says so. | No effect. |
| Locked keychain | No key is made; the keychain message shows. | Unlocking and trying again works. |
| Key held by an earlier version in localStorage | Moved to the keychain; opens keys as before. | No effect. |
| Member (not owner) | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the native dialog if it has focus; nothing approved. | Same. |
| Click outside | Same. | Same. |
| Navigate away | Nothing changes. | An approval already sent stays; the device is approved though not trusted. |
| Switch workspace | The section is rebuilt. | The approval is per account, not per workspace. Not confirmed. |
| Window hidden or closed | Nothing to keep. | Same. |
| Server unreachable | The device cannot register or check; an error shows. | Approval fails and nothing changes. |
| Signed out | The device key stays; keys held in memory are dropped. | The action ends. |
| Key unavailable | The keychain message shows; no second key is made if the server already has one for this session. | Same. |
| Changed elsewhere | A device revoked elsewhere is no longer approved. | Same. |
| Deleted elsewhere | The device row disappears. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Only a device with the full key can approve, re-key or make tokens. A device the account key never approved cannot. A decrypting device only reads and writes.

**Encryption.** The approval is a certificate from the account key. See the [privacy model](../../privacy-model.md).

**Offline and sync.** Not queued; needs the server ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Approved devices appear in the list. Members verify each other by safety number ([account key](account-key.md)).

**History and undo.** "Revoke" removes an approval, after a confirm; there is no undo.

**Containers.** Per account.

**Archived and locked state.** Until approved, encrypted records show as locked ([locked records](locked-records.md)).

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** Key tokens are separate from device approval ([encrypt a collection](encrypt-a-collection.md)).

**Notifications and webhooks.** None. Not confirmed whether the approving device is notified.

**Preferences.** None.

## Edge cases

- Two screens loading keys at once register one device key, and no private key is kept in `localStorage`.
- If the server already holds a key for this session and the keychain holds none, no second key is made.

## Open questions and verification

- Whether the new device learns of approval without pressing "Check again": Not confirmed.
- Kept tests, client: `clients/app/test/account_keys.test.ts` "signs the same device message as the server and checks its signatures", "shows the same pairing code as the desktop app", "opens only collection keys its own account key signed, after the person confirms the approval", "takes no unsigned key wrapped to this browser once it trusted an account key", "does not trust a key the server swapped in". `clients/app/test/extensions.test.tsx` "registers one device key when two screens load the keys at once, and keeps no private key in localStorage", "registers the key the keychain holds", "makes no key elsewhere when the keychain is locked", "makes no second key when the server has one for this session and the keychain holds none", "moves a key an earlier version kept in localStorage into the keychain", "still opens its keys with a device key an earlier version kept in localStorage".
- Server, `crates/aquamarine-contract/tests/cases/keys.rs`: `keys/identity-key-lifecycle` and `keys/identity-key-refusals`. No kept test covers the "Approve" and "Approve to read and write" buttons or the native dialogs.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
