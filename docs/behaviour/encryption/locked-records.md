# Locked records

## Summary

A record is locked on a device that has no key for its collection: the device is not approved, or the key was never shared with it. The device still receives the record as ciphertext. Screens show a placeholder instead of the content, and actions that need the text are refused. Locked state is not stored; it is worked out from the record and this device's keys, so it ends as soon as the device is approved ([approve a device](approve-a-device.md)). The server also cannot read these records, except while a member has given it a key copy of the collection for a workflow, which lets it read them during that workflow's runs ([workflows](../workflows.md#key-copies)).

## The simple case

On a new browser the user opens a note in an encrypted workspace. The tree shows "Untitled". The note opens to "This note is end-to-end encrypted and this device has no key for it. Approve this device under Settings, Encryption." There is no editor, no source mode and no read mode; the toolbar's mode switch does nothing.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Locked: record has no key on this device
    Locked --> Open: device approved or key shared
    Open --> Locked: keys dropped (sign-out)
    Locked --> Locked: edit or action needing text (refused)
```

### Starting

A locked page has `locked` set, a null body and an empty title. Where it appears:

- **Page tree and links:** "Untitled".
- **Note screen:** the message above. Edit and Source are blocked. The title field is read-only and the tree's "Rename" is disabled with "No key on this device".
- **Reference pill** to a record that cannot be read: it shows as "Unavailable", with the tooltip "<saved name> cannot be read right now".
- **Search and wikilinks:** the note has no title or body text on this device, so it matches nothing by text. An empty title may match a search. Not confirmed.
- **Record links field:** the chip reads "Unavailable".
- **Settings:** the core collection hint adds ". This device has no key".
- **Extension collections:** a device with no key cannot read the collection.

**Started without the server.** The keys load from the server's answers about the workspace's encrypted collections, its wrapped keys and its account keys. Each successful load keeps those answers on this device, per server, workspace and person, so after the app starts with no network the keys load from the last ones kept, with the same checks as a live load: notes and events open, edits are sealed and queued, and nothing below applies. The kept answers are used only when the server cannot be reached at all; after a refusal or an error the server's answer stands, and the first load once it answers again replaces them, so a grant revoked meanwhile closes the keys then. Without kept answers (never loaded on this device, or after sign-out), the keys cannot load. Which collections are encrypted then comes from this device: the list it keeps of each workspace's encrypted collections, or, for a workspace with no entry in that list yet (one last opened by an earlier version), its saved copy of the workspace. A saved copy holding sealed or locked records counts notes and events as encrypted; a synced copy without them counts the workspace as plain. Notes counted as encrypted are refused up front rather than queued. Calendar events, new or changed, are queued instead, kept sealed to this device's key until the keys load (only in memory on a device whose key is kept only in memory). A workspace with neither a list entry nor a saved copy refuses both, with "Go online once to finish setting up this workspace." A plain workspace stays writable offline. Notes and events stay readable from this device's copy only where they were kept unsealed. The note editor shows "Go online to unlock your notes." with no settings link and stays read-only; it checks again when the system reports the network is back and after each sync. Text typed in a note before the keys failed to load is not lost: it is queued, held only in memory with the note "Couldn't save unsent changes on this device. Keep the app open until they sync.", covered by the close warnings, and sent sealed once the keys load. Until then the editor's save state reads "Not kept on this device yet" instead of "Saved". The event sheet shows "Go online to unlock your calendar events." as soon as it opens and checks again in the same way. Save queues the new or changed event, kept sealed to this device's key (see "An edit this device has no key for"). When the server answers with an error instead, the line is "The server didn't answer, so this device can't check this workspace's encryption. Try again in a moment." Edits made in the workspace folder are not read in, and the folder run stops with the same line before it writes any note file.

### Ending at once

Opening and leaving a locked note changes nothing.

### Becoming extended

Not applicable; nothing is typed.

### While extended

Not applicable.

### Finishing

Actions that need the text throw "This page is end-to-end encrypted and this device has no key for it." with a locked flag, and show as an error note: publishing, duplicating, today's daily note on a locked note, importing over one. A write refused with a locked 403 from the server (encryption turned on elsewhere) reloads keys and retries once ([records and sync](../foundations/records-and-sync.md)).

**An edit this device has no key for.** A note edit or new note that this device cannot encrypt because it has no key for the collection's current version (not approved yet, or the key was moved to a new version that was not shared with it) is not undone. It stays queued, and the note shows "Not saved: waiting for this device's key" with Open settings, as does an error note when the write is first refused. Other writes go on; later writes to the same record wait behind it. On the device it is kept encrypted to this device's own key, never as plain text, so it survives a restart. Each time the app goes to send its queued writes (after an edit, and on every sync), it loads the keys again, and once this device can encrypt the collection (or it is no longer encrypted), the edit is sent, encrypted with the collection key. After a restart the note shows the held text again, and a held new note is back in the tree. A device whose key is kept only in memory (a browser without site storage) keeps the edit only in memory, as before. An edit kept for a device key this device no longer holds cannot be opened. The note shows "Not saved: this device no longer has the key this edit was kept for" with Discard edit; later writes to the same note wait behind it, and other writes are sent. Discard edit deletes it and puts the server's version of the note back; a held new note is removed and the Notes list opens. Later edits to the note are then sent as usual. A new event is kept the same way: the event sheet saves it, its block shows in the calendar with a dashed outline and "Not saved yet" after its time, and it is sent once this device can encrypt the calendar. An edit to an existing event, from its sheet or a drag, is kept the same way, and the sheet says "Not saved yet: waiting for this device's key". A new or changed event kept for a device key this device no longer has offers "Discard edit" in its sheet, as a note does. A rename from the tree or the editor of a locked note is refused for the same reason ([rename a page](../notes/rename-a-page.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Device not approved | All encrypted records locked. | Approval unlocks them on the next key load. |
| Key for pages only | Extension records still locked. | No effect. |
| Web app | Same placeholders. | No effect. |
| Narrow window | Same. | No effect. |
| Member | Locked until shared. | No effect. |
| Note open in a tab when keys drop | Shows the message. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. |
| Click outside | No effect. | No effect. |
| Navigate away | Leaves the message. | Same. |
| Switch workspace | Other workspace's keys apply from the moment it opens; until they load, the collections this device saw encrypted in it count as encrypted. | Same. |
| Window hidden or closed | Nothing to keep. | Same. |
| Server unreachable | Placeholder stays; ciphertext on device. After a start with no network, the keys load from the answers kept at the last load; without them, new writes to encrypted notes and events are refused (see "Started without the server"). | Same. |
| Signed out | Keys are dropped; every encrypted record is locked until sign-in. | Same. |
| Key unavailable | This is the state. | Same. |
| Changed elsewhere | An approval elsewhere unlocks on the next key load. | Same. |
| Deleted elsewhere | "This page was deleted." | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Locking is by key, not role.

**Encryption.** Owned here for what each screen shows; the server side is in the [privacy model](../../privacy-model.md).

**Offline and sync.** Ciphertext syncs as usual.

**Other devices and members.** The same record is readable on a device with the key.

**History and undo.** None.

**Containers.** A locked page stays in its place in the tree.

**Archived and locked state.** Owned here.

**Workspace folder.** Locked notes cannot be written as readable files. Not confirmed.

**Publishing.** Refused on a locked page.

**Extensions.** A host call to an encrypted collection without a key fails. Extensions never see which note refers to a record.

**AI and MCP.** A key token reads only collections it carries keys for.

**Notifications and webhooks.** Not confirmed.

**Preferences.** None.

## Edge cases

- A locked note can be moved, archived, restored, deleted for good and made a favourite in the tree; text changes (rename, duplicate, publish) are refused.
- A saved edit to a locked note's other fields never sends the body: the editor leaves it out.

## Open questions and verification

- Whether search matches locked notes by an empty title: Not confirmed (`clients/app/src/store.ts`, search over this device).
- Kept tests (`clients/app/test/extensions.test.tsx`): "cannot read an encrypted collection on a device that holds no key for it", "keeps a body it has no key for locked, and sends no plain text in its place", "shows a reference whose record cannot be read as not available". `clients/app/test/sealing_guards.test.ts`: "refuses new note writes up front in a workspace this device saw encrypted, or never saw at all". `clients/app/test/offline_keys.test.ts`: "keeps an edit this device has no key for sealed to the device key, and sends it once the key arrives"; "keeps the other device's text as a conflict copy when a held edit is sent after the note changed"; "sends other writes when a held edit was kept for a device key this device no longer has"; "drops a held edit whose device key is gone when discarded, and sends the note's later edits"; "keeps a new event this device has no key for, through a restart, and sends it once the key arrives"; "offers Discard edit in the sheet of a held new event whose device key is gone, and drops it". `clients/app/test/extensions.test.tsx`: "keeps a new event this device has no key for as waiting for the key, and sends nothing"; "keeps an edit to an event this device has no key for as waiting for the key, says so in its sheet, and sends nothing". No kept test covers the editor's or the event sheet's line.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
