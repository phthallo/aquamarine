# Encrypt a collection

## Summary

Encryption is turned on per collection, from Settings, Account, "Account key", "Notes and calendar" (pages and calendar events) and "Extension data encryption" (each extension collection, desktop only). A collection has its own key, wrapped to the [account key](account-key.md). After it is on, this device seals records before sending, the server stores ciphertext, and devices without the key see [locked records](locked-records.md). A collection can later be moved to a new key. The same keys can be given to an MCP client in a key token.

## The simple case

On the desktop, with an approved account key, the user opens "Notes and calendar" and chooses "Encrypt end to end" on the pages row. After a confirm, the app sends any waiting edits, makes a collection key, re-encrypts every note and shows "End-to-end encrypted, key 1". Notes open as before. A second device that is not approved shows them as locked.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Plain: Encrypted on the server
    Plain --> Confirm: Encrypt end to end
    Confirm --> Plain: Cancel
    Confirm --> Sealing: confirm
    Sealing --> Encrypted: all records re-encrypted
    Sealing --> Plain: a record changed meanwhile (refused)
    Encrypted --> Confirm2: Move to a new key
    Confirm2 --> Encrypted: new key number
```

### Starting

Each row shows its state. For the core collections the hint is "Encrypted on the server" or "End-to-end encrypted, key N", with "; this device has no key" added when the device lacks it. The buttons are "Encrypt end to end" and "Move to a new key". They need the full account key, so they are on the desktop app only; the web app shows "Set up the account key in the desktop app first." Pages seal their title and body together; events seal title, location, meeting link and linked records. Events that came from Google stay plain.

### Ending at once

Cancel, Escape or a click outside the confirm changes nothing.

### Becoming extended

On confirm for the core collections, the app first sends the outbox ([records and sync](../foundations/records-and-sync.md)), then re-encrypts every record on this device. Extension collections do not flush first.

### While extended

The records are read, sealed and sent. A record that changed on the server since this device read it makes the re-encryption refuse. A write checked against the collection's old key state is refused once the collection has moved to a new key.

### Finishing

The row shows the new key number. Other devices with a key open the records; others show them locked. A page sealed before titles were sealed keeps its title readable until a re-key seals it. A device writing to a sealed collection gets a locked refusal if encryption was turned on elsewhere; the client reloads keys and retries once.

Search over encrypted records runs on this device. Linked records, mentions, the daily note and imports are worked out on the device, since the server cannot read titles. A plain note that links an encrypted extension record saves the kind of record, not its name.

**Key tokens.** "New MCP token with keys" (Settings, Devices, desktop only) asks for an expiry of 7, 30, 90 or 365 days and a "Can change records" checkbox. The token carries collection keys for pages, calendar events, extension records and MCP only. Before the token is made, a native dialog "Make a token that reads encrypted data?" lists the collections it will read; "Make the token" goes on and cancelling makes nothing. It never appears in a URL, a log or a response, expires, can be revoked, and failed checks from one address are throttled. "Revoke and re-key" cuts one token off and keeps the others working.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Pages | Title and body sealed together. | No effect. |
| Calendar events | Text fields sealed; Google events stay plain. | No effect. |
| Extension collection | Own row under "Extension data encryption". Disabling and enabling the extension keeps it encrypted. | No effect. |
| Web app | Cannot turn on or move a key. | No effect. |
| Shared workspace | The key goes to every member's key; signatures are checked. | A member who leaves loses their keys. |
| Read-only key token | Reads and searches. | No effect. |
| "Can change records" token | Also writes. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the confirm. | Cannot cancel a running re-encryption. |
| Click outside | Same. | Same. |
| Navigate away | Nothing changes. | The work continues. Not confirmed. |
| Switch workspace | Row is rebuilt. | Not confirmed. |
| Window hidden or closed | Nothing to keep. | Re-encryption may stop partway. Not confirmed. |
| Server unreachable | Buttons fail with an error. | The turn-on fails; the collection stays as it was. Not confirmed for a partial run. |
| Signed out | Keys are dropped. | The action ends. |
| Key unavailable | Buttons are not available. | Same. |
| Changed elsewhere | The hint changes on the next load. | A changed record refuses the re-encryption. |
| Deleted elsewhere | The record is skipped or refused. Not confirmed. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Needs the desktop with the full key. A key token cannot use a collection it carries no key for.

**Encryption.** This is the feature. See the [privacy model](../../privacy-model.md).

**Offline and sync.** Waiting edits are sent first for the core collections; the turn-on needs the server.

**Other devices and members.** They see locked records until approved or given the key.

**History and undo.** No undo; a collection can move to another key but not back to plain. Not confirmed.

**Containers.** One device holds keys for the same collection in two workspaces.

**Archived and locked state.** See [locked records](locked-records.md).

**Workspace folder.** Not confirmed how encrypted notes are written to the folder.

**Publishing.** Publishing a sealed page takes the body the device sends and leaves the page sealed.

**Extensions.** An extension's encrypted records are searched on this device and sent only as ciphertext ([extension records](../extensions/extension-records.md)).

**AI and MCP.** Key tokens give an MCP client these collections.

**Notifications and webhooks.** Not confirmed.

**Preferences.** None.

## Edge cases

- Importing a vault into an encrypted workspace seals its notes on this device.
- The daily note is made on the device, since the server cannot find it by its encrypted title.

## Open questions and verification

- What a partly finished re-encryption leaves behind after an interrupt: Not confirmed.
- Whether the extension encrypt confirm should also send the outbox first: it does not, the core one does.
- Kept tests, client (`clients/app/test/extensions.test.tsx`): "opens a sealed calendar event, which carries extension_id like extension records do", "finds what encrypted events link on the device, and next time opens only the events that changed", "sends an encrypted collection's records only as ciphertext and searches them on the device", "saves the kind of record, not its name, when a plain note links an encrypted record", "opens a title and body on this device, sends edits only as ciphertext, and publishes the decrypted text", "resolves links to an encrypted note's title and aliases on this device", "imports a vault on this device and sends its notes only as ciphertext", "makes the daily note on this device, since the server cannot find it by its encrypted title", "finds mentions in encrypted bodies on this device and never sends which records a note refers to".
- Server (`test/integration/end_to_end_collections_test.rb`): "a token carrying a collection's key reads, searches and writes it while the server stores only ciphertext", "a token cannot use a collection it carries no key for", "sealed pages: the server stores only ciphertext, a key token reads and writes them, and the app's session cannot write plain text", "publishing a sealed page takes the body the device sends, and leaves the page sealed", "a page sealed before titles were keeps its title readable until a re-key seals it", "sealed calendar events keep their text off the server, and events from Google stay plain", "a key-carrying token reaches nothing but pages, calendar events, extension records and MCP", "disabling and enabling an extension keeps its collections encrypted", "one device holds keys for the same collection in two workspaces", "a write checked against a collection's old key state is refused once the collection moved to a new key", "expired, revoked and plain-token uses of a key-carrying session are refused", "a key-carrying token never appears in a URL, the log or a response", "failed key-token checks from one address are throttled".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
