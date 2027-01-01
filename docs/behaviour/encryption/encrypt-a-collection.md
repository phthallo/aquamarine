# Encrypt a collection

## Summary

Encryption is turned on per collection, from Settings, Encryption: the "Notes and calendar" rows under "Account key" (pages and calendar events) and "Extension data encryption" (each extension collection, desktop only). A collection has its own key, wrapped to the [account key](account-key.md). After it is on, this device seals records before sending, the server stores ciphertext, and devices without the key see [locked records](locked-records.md). A collection can later be moved to a new key. The same keys can be given to an MCP client in a key token. A member can also give the server a copy of a collection's key for one workflow (a key copy); while it exists, the server can read that collection during that workflow's runs ([workflows](../workflows.md#key-copies)).

## A new collection where notes are encrypted

A [collection made without an extension](../extensions/collections.md#collections-made-without-an-extension) in a workspace whose notes are end-to-end encrypted is encrypted from the start. The server can't make its key, so it takes no record until a device has: an agent that sent records with the new collection is told that they weren't added and why.

- **A computer with the whole account key** gives it the key by itself when it hears of the collection, with no question. When two do so at once the first one's key counts and the other loads it. Nothing is left half done if one stops: it is one request, tried again when the collection is next read or the app next starts.
- **A phone, or a browser,** that doesn't hold the whole key can't. Until a computer has, the collection's records say "Lent books takes no records yet: it waits for its encryption key. Open Aquamarine on a computer that has your account key.", and so does an attempt to add one. Settings, Encryption says "Waits for its encryption key".
- **Offline** nothing happens until the connection is back.
- **Members:** the key goes to the members that the computer's user has verified. A member without an account key, one who joins meanwhile, or one not verified gets it once a member who has it verifies them or shares it with them in Settings, as for the notes' key. Until then they read "This device has no key for Lent books."

**The type of a field** in an encrypted collection changes on a device that has the key: it opens every record, converts it by the server's rules, and sends the fields and the sealed records in one request, which is saved whole or not at all. When a record was saved meanwhile it reads them all again, up to four times. What doesn't fit is counted before anything is saved. Values of removed fields stay in the sealed records for the 30 days in which the field can be put back, and go at a record's next save after that. Turning encryption on for a collection that had plain records still drops them, and the confirm says so.

## The simple case

On the desktop, with an approved account key, the user opens "Notes and calendar" and chooses "Encrypt end to end" on the Notes row. After a confirm, the app sends any waiting edits, makes a collection key, re-encrypts every note and shows "End-to-end encrypted, key 1". Notes open as before. A second device that is not approved shows them as locked.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Plain: Not end-to-end encrypted
    Plain --> Confirm: Encrypt end to end
    Confirm --> Plain: Cancel
    Confirm --> Sealing: confirm
    Sealing --> Encrypted: all records re-encrypted
    Sealing --> Plain: a record changed meanwhile (refused)
    Encrypted --> Confirm2: Move to a new key
    Confirm2 --> Encrypted: new key number
```

### Starting

Each row shows its state. For the core collections the hint is "Not end-to-end encrypted. Readable by members and by whoever runs this server" or "End-to-end encrypted, key N". "Extension data encryption" has one line for all its collections instead: "Extension records are encrypted on the server, not end to end." (the server encrypts them at rest), "Extension records are end-to-end encrypted.", or "2 of 9 extension collections are end-to-end encrypted. The rest are encrypted on the server." Its rows are behind a closed disclosure, "Each collection (9)". A row is named for what it holds: "People" for an extension's collection of its own name, otherwise like "Gifts in People". A row that is not end-to-end encrypted has no hint; one that is shows "End-to-end encrypted, key N". While a workflow's key copy of the collection has not expired, ". The server can read it for workflows" is added, and ". This device has no key" comes last when the device lacks the key. The buttons are "Encrypt end to end" and "Move to a new key". They need the full account key, so they are on the desktop app only; a browser shows "Set up the account key in the desktop app first." before a key exists, and no buttons after. The confirm for notes reads "Titles and bodies are encrypted on this device. So are attachments' names, types and contents; ones added before are uploaded again encrypted and their plain copies deleted. The server still sees each note's tags, category, date, icon, folder and when it changed, and each attachment's size. The server can no longer search inside notes or export them as a zip, and publishing a note sends its text from this device. Tasks made from note text stay readable to the server." The confirm for calendar events says that titles, locations, meeting links, descriptions and linked records are encrypted, and that times, time zones and repeat rules stay readable. Pages seal their title and body together; events seal title, location, meeting link, description and linked records. Events that came from Google stay plain. While a workflow holds a key copy of the collection, a line under its row reads "The server holds a copy of this key for the workflow "<name>" until 6 Jan 2027." (for another member's workflow, "...for <owner's name>'s workflow "<name>"..."; after the end, "The server's copy of this key for the workflow "<name>" ended on 6 Jan 2027."), with a "Remove" button for the workflow's owner and for an owner or admin. In an extension collection's row the button reads "Encrypting" or "Re-encrypting" while it works, and every button in the group is disabled.

### Ending at once

Cancel, Escape or a click outside the confirm changes nothing.

### Becoming extended

On confirm for the core collections, the app first sends the outbox ([records and sync](../foundations/records-and-sync.md)), then re-encrypts every record on this device. Extension collections do not flush first.

### While extended

The records are read, sealed and sent. Moving notes to a new key also re-seals each encrypted attachment's name, type and file key; the file bytes stay as uploaded, since each file has its own key. A record that changed on the server since this device read it makes the re-encryption refuse. A write checked against the collection's old key state is refused once the collection has moved to a new key.

Once notes are encrypted, the app uploads each attachment added while they were plain again, encrypted, one at a time and under the same name, so links in notes keep finding it; the plain copy is deleted only after the encrypted one is on the server. Each encrypted copy names the plain one it replaces, so the server leaves the plain copy's size out of the workspace's file limit and a full workspace can still be encrypted. Under the Notes row an "Attachments" row reads "Encrypting attachments, 2 of 5" while this runs after the confirm, and "N attachments are still being encrypted" while some are left. A file that fails (no network, the server refuses it, or another attachment already has its name) stays plain and is tried again: any device that holds the notes key tries the rest each time it loads the workspace's attachment list, so a run cut short finishes there. A file whose encrypted copy went up but whose plain copy was not deleted is not uploaded again; the next run only deletes the plain one.

### Finishing

Moving a collection to a new key removes every key copy of it, whoever gave it, and each owner of a workflow that held one is notified. The row shows the new key number. Other devices with a key open the records; others show them locked. A page sealed before titles were sealed keeps its title readable until a re-key seals it. A device writing to a sealed collection gets a locked refusal if encryption was turned on elsewhere; the client reloads keys and retries once.

Search over encrypted records runs on this device. Linked records, mentions, the daily note and imports are worked out on the device, since the server cannot read titles. A plain note that links an encrypted extension record saves the kind of record, not its name.

**Earlier AI answers.** When a collection is first encrypted, the server clears what earlier answers kept of it. An answer that used one of its tools becomes "Removed: this answer read Aquamarine records that are now end-to-end encrypted.", without its lists and buttons. An answer that had searched [earlier conversations](../ai/ai-bar.md#earlier-conversations) and got one of those answers goes too, and so does the rest of its conversation from there on and any answer that got it in turn. It becomes "Removed: this answer read an earlier conversation, which can hold text that is now end-to-end encrypted.". When notes are encrypted, every answer that got an earlier conversation goes. Other answers keep their reply as it was written, even where it repeats a record's text, such as a reply from the notes that were sent along with the question. In them, the lists and sources keep the records but not the stored titles or people's names. On a device with the key, the app fills in the titles of notes and events; an event reads "Untitled" on a device without it. Follow-up buttons, the headings of lists, the reasons beside records, links from a capture to a record, where a capture was filed, and other saved cards go from every earlier answer, as their text may quote a record. An answer that is still being written loses the stored titles, the headings and the reasons when it ends, and is removed then if it used one of the collection's tools or got such an earlier conversation. Encrypting notes also clears the prompts and quotes of earlier runs.

**Reminders already sent.** When events are first encrypted, the reminders already in the notification list take the title "Event". Digests keep how many notifications they bundled and lose the list of them.

**Key tokens.** "New MCP token with keys" (Settings, Sign-in and devices, on the "MCP clients" subpage, desktop only, once a collection is end-to-end encrypted) asks for an expiry of 7, 30, 90 or 365 days and a "Can change records" checkbox. The token carries collection keys for pages, calendar events, extension records and MCP only. Before the token is made, a native dialog "Make a token that reads encrypted data?" lists the collections it will read; "Make the token" goes on and cancelling makes nothing. It never appears in a URL, a log or a response, expires, can be revoked, and failed checks from one address are throttled. "Revoke and re-key" cuts one token off and keeps the others working.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Notes | Title and body sealed together. | No effect. |
| Calendar events | Text fields sealed; Google events stay plain. | No effect. |
| Extension collection | Own row in "Each collection" under "Extension data encryption". Disabling and enabling the extension keeps it encrypted. | No effect. |
| Web app | Cannot turn on or move a key. | No effect. |
| Shared workspace | The key goes to every member's key; signatures are checked. | A member who leaves loses their keys. |
| Read-only key token | Reads. Server search does not match sealed notes. | No effect. |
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

- Importing a vault into an encrypted workspace seals its notes on this device and sends them in batches of up to 200, each written whole or not at all ([import and export](../notes/import-and-export.md)).
- Attached files in an encrypted workspace: the device encrypts each file with its own random key (AES-GCM) before upload and seals the name, content type, key and the file's SHA-256 under the notes key. The server sees only the size. A device without the notes key cannot list names or open files, and a plain upload is refused while notes are encrypted ([page editor](../notes/page-editor.md)).
- The daily note is made on the device, since the server cannot find it by its encrypted title.

## Open questions and verification

- Files attached before notes were encrypted stay unencrypted; turning on encryption does not seal them again. Whether it should is open.
- What a partly finished re-encryption leaves behind after an interrupt: Not confirmed.
- **Looks like a bug: encrypting an extension collection does not send the outbox first.** The core rows call `store.flush()` before re-keying (`clients/app/src/screens/settings/account_key.tsx` `encryptCore`); the extension rows do not (`clients/app/src/screens/settings/collection_encryption.tsx` `move`), so a queued plain write can be refused once encryption is on (bug triage #36).
- Kept tests, client (`clients/app/test/extensions.test.tsx`): "opens a sealed calendar event, which carries extension_id like extension records do", "finds what encrypted events link on the device, and next time opens only the events that changed", "sends an encrypted collection's records only as ciphertext and searches them on the device", "saves the kind of record, not its name, when a plain note links an encrypted record", "opens a title and body on this device, sends edits only as ciphertext, and publishes the decrypted text", "resolves links to an encrypted note's title and aliases on this device", "imports a vault on this device and sends its notes only as ciphertext", "makes the daily note on this device, since the server cannot find it by its encrypted title", "finds mentions in encrypted bodies on this device and never sends which records a note refers to".
- Server, `crates/aquamarine-contract/tests/cases/keys.rs`: `keys/collection-keys`, `keys/collection-keys-refusals`, `keys/encryption-pages`, `keys/encryption-pages-clears-ai-prompts`, `keys/encryption-clears-titles-in-ai-answers` and `keys/encryption-refusals`. No kept test covers key tokens' expiry and throttling, the native dialog, or the extension rows' buttons.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
