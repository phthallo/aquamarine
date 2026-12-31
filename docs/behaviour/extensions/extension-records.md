# Extension records

## Summary

An extension stores its own records in collections its manifest declares, each with a JSON Schema. Records belong to one workspace and one extension. The extension's code reads and writes them with `aquamarine.records.*`, and images with `aquamarine.files.*`. No scope is needed for the extension's own collections. Another extension's token cannot reach them. An extension and [its part](manage-extensions.md#parts) can read, not write, each other's collections, named as `<extension>/<collection>`; the app answers with the owner's token. Where notes or that collection are end-to-end encrypted, an extension without `read:notes` gets no text from one that has it, because it could write that text to a task or an event: Study gets each card's ids, state and dates and a stand-in for the deck's name, which the app fills in on the page. For a pair that is not official the call fails.

The calls work in the desktop app and the web app. The app answers every call with the extension's own token, not the person's session. The extension code never sees the token. When the person encrypted a collection ([encrypt a collection](../encryption/encrypt-a-collection.md)), the app seals records on the device before sending and opens them after reading, and searches them on the device.

Records appear in the extension's tab or widget, in notes as reference pills ([reference picker](reference-picker.md)), and to MCP clients through the tools the manifest declares.

## The simple case

In People, the person presses "New person", fills the form and presses "Save". The extension creates a record in `people`, and the tab goes to the new person. Later they delete it: the tab deletes it without asking and shows the list with a status line and an Undo button. Undo puts the record back under its old id.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Form: Add
    Form --> Form: problem shown, text kept
    Form --> Detail: Save (commit)
    Form --> List: Cancel (discard)
    Detail --> Form: Edit
    Detail --> List: Delete (commit)
    List --> List: Undo (commit)
```

### Starting

An empty collection shows the extension's own empty text and a button to add the first record. A record that cannot be found makes `records.get` fail with "not found", and the extension shows its own message.

### Ending at once

Cancel on a form changes nothing.

### Becoming extended

The write goes straight to the server with the extension's token. It does not use the outbox ([records and sync](../foundations/records-and-sync.md)) and waits for the answer. The extension's calls to the host time out after 5 seconds, and a view's action after 2 minutes.

### While extended

An extension checks its own fields and shows a problem beside a field or on the form, and keeps what was typed. The server checks the record against the declared schema again and answers an error the extension can show. A call with a collection the manifest does not declare fails before it leaves the app.

### Finishing

On success the tab goes to the record or back to the list. An update merges its fields into the record, and a field set to `null` is removed. Listing supports `limit`, `offset`, a text `query`, a `filter` of contained values and a `tag`. The server returns at most 500 records a call. A record that was [merged into another](../records/merge.md) is left out; the app asks for it as well (`merged=1`) when it moves the collection to a new key. Such a record can't be changed or deleted, and goes when the kept one is deleted. Undo of that delete, which makes the record again under its id, brings both back for a day.

A collection holds at most 5000 records of at most 256 KB each. An extension declares at most 5 collections and 20 tools, and a schema is at most 32 KB. Images are PNG, JPEG, WebP or GIF of at most 1 MB, at most 5000 for each extension.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain collection | The server stores the JSON and checks it against the schema. | No effect. |
| Encrypted collection | The device seals records before sending, opens them after reading, and searches them locally. | If another device turns encryption on between a list and a write, the app loads the keys again and reads sealed rows on the device. |
| Token scope | Records calls need no scope. Calendar, task and note calls do. | No effect. |
| Tags | A record's `tags` are workspace tags, shared with pages and tasks, and never end-to-end encrypted. A schema must not declare its own `tags`. | Renaming or deleting a tag in Settings changes every record that has it. |
| Narrow pane | Same. | No effect. |
| Web app | Same as the desktop app. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not confirmed. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | Text typed into a form is lost. | The save continues. |
| Switch workspace | The extension stops. | The extension stops. A write already sent may still land. Not confirmed. |
| Window hidden or closed | Text is lost. | Not confirmed. |
| Server unreachable | Reads and writes fail with an error. | The tab shows the error and keeps the text. |
| Signed out | Extensions stop and their tokens are ended. | Same. |
| Key unavailable | Encrypted records cannot be read or saved. The call fails with the key error. | Same. |
| Changed elsewhere | A tab reads again when its records change or when another path opens. | A form keeps the text typed. |
| Deleted elsewhere | The extension shows its own "not found" message. | A save fails with an error. |
| Input changes | No effect. | No effect. |

The person is left on the form with their text, or on the record.

## Interactions with other systems

**Permissions.** An extension's own token reaches its own collections and no other extension's. Another token needs `read:extensions` or `write:extensions`. Registering a collection needs an owner or admin ([manage extensions](manage-extensions.md)).

**Encryption.** See Modifiers. An extension with `read:notes` cannot save records to a plain collection while notes are end-to-end encrypted. The server refuses the write. The row in Settings shows "Notes are end-to-end encrypted, so it cannot save <collections> until you encrypt them under Settings, Encryption."

**Offline and sync.** A record write made without a connection, or while an earlier write of the same extension still waits, goes into the same outbox as note edits. It is kept through a reload, never expires, and is sent in order once the server answers and the extension runs on the device again. A write the server refuses is dropped, the app shows its message, and the record goes back to the server's version. The device keeps a copy of the records an extension has read, sealed rows still sealed, and forgets it with the workspace's snapshot when the person leaves the workspace or signs out. A list or a read answers from that copy while the server cannot be reached and while a write to the collection waits, so the view shows the change at once. A collection never read on this device still fails offline. A view that failed to render offline renders again once the server answers.

**Other devices and members.** Members of the workspace see the same records. A tab reads again when the app notes that extension records changed on this device. Not confirmed whether a change made on another device shows before the tab is opened again.

**History and undo.** No history. A deleted record is gone unless the extension offers Undo, which creates it again under the same id (`records.create` with `id`).

**Containers.** Per workspace. The server keeps the records when the extension is uninstalled.

**Archived and locked state.** A record of an encrypted collection that this device cannot open is unavailable.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Declared tools create, list, get, update and delete records for MCP clients, each tool on one collection. A tool that adds a record answers with the existing one when a plain collection already has it ([proposed actions](../ai/proposed-actions.md#starting)). Only fields the schema declares are kept from an assistant's proposal for an encrypted collection. The tools are removed while the extension is turned off.

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- Images stored with `files.put` are not deleted with the record that holds their handle. The extension deletes the file itself.
- A record id in a call must be a UUID. Any other value fails with "id must be a record id".
- A calendar event an extension makes carries its `extension_id` and `record_id`. The extension can change and delete only its own events.

## Open questions and verification

- Not confirmed: what a write does when the workspace switches while it is in flight.
- Kept tests in `clients/app/test/extensions.test.tsx`: "writes with the extension's own token, not the user's", "reaches only the extension's own declared collections", "only takes record ids where the API path takes one", "sends an encrypted collection's records only as ciphertext and searches them on the device", "cannot read an encrypted collection on a device that holds no key for it", "keeps an extension that reads encrypted notes from writing plain tasks", "registers the recipes extension's collections, saves through its token, and lays a recipe out as a table", "keeps the people extension's log with each person and turns a date into a task", "stores an image only as ciphertext and draws it where the view placed it", "puts an extension's yearly event on the calendar and lets it change only its own". Contract cases in `crates/aquamarine-contract/tests/cases/extensions.rs`: `extensions/records-create`, `extensions/records-update-and-show`, `extensions/records-index`, `extensions/records-destroy`, `extensions/records-refused`, `extensions/records-tokens`, `extensions/plain-copy-refused`, `extensions/records-search`, `extensions/records-sealed`, `extensions/records-tags`, `extensions/records-sealed-tags` and `extensions/files`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
