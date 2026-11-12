# Extension records

## Summary

An extension stores its own records in collections its manifest declares, each with a JSON Schema. Records belong to one workspace and one extension; another extension's token cannot reach them. Extensions can also store images and (with scopes) change their own calendar events. Extensions that use `ui.crud` get a whole tab for a collection: list, search, sort, filters, a form built from the schema, detail, edit, and delete with Undo.

## The simple case

In People, the user presses "New person", fills the form and saves. The status note says "Saved" and the tab shows the new person. Later they delete it: the confirmation "Delete this person?", then a status note "Deleted person" with Undo. Undo creates the record again and shows "Restored".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Form: New item
    Form --> Form: errors shown, text kept
    Form --> Detail: Saved
    Detail --> Form: Edit
    Detail --> ConfirmDelete: Delete
    ConfirmDelete --> List: confirmed, Undo offered
    List --> Detail: open a row
```

### Starting

An empty collection shows the extension's empty text and a "New <item>" button. A list loads every record, a page at a time, so search and sorting see all of them. A record that cannot be found shows "This <item> is gone."

### Ending at once

Cancel on a form, or a confirm closed with Escape, changes nothing.

### Becoming extended

Records are written straight to the server with the extension's own token, not the user's and not through the outbox ([records and sync](../foundations/records-and-sync.md)). The write waits for the answer.

### While extended

Fields are checked against the schema before saving; errors show beside the field and what was typed is kept, as is a draft after a failed save. A server error shows on the form.

### Finishing

On success the view goes to the record. The server checks the record against the declared schema again. Records of an encrypted collection are sealed before sending, so the server stores only ciphertext, and are searched on the device ([encrypt a collection](../encryption/encrypt-a-collection.md)). Listing supports limit and offset, filters on contained values and text search.

Images: `files.put` takes png, jpeg, webp or gif up to 1 MB; each is sealed with its own key kept in the handle, and drawn where the view placed it. An extension's files are ciphertext only its own token reaches.

A yearly event an extension puts on the calendar shows every year, and its token can change only its own events. Pages list the notes that refer to an extension's record.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain collection | Stored as JSON, encrypted at rest on the server. | No effect. |
| Encrypted collection | Sealed on the device. | No effect. |
| Token scope | Records calls need no scope; calendar and tasks calls do. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Leaves the form or closes a confirm. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | Form text is lost, except a draft kept for a failed save. | The save continues. |
| Switch workspace | Frames rebuilt. | A write may still land. Not confirmed. |
| Window hidden or closed | Text lost. | Not confirmed. |
| Server unreachable | Reads and writes fail with an error. | The form shows the error and keeps the text. |
| Signed out | Stops. | Same. |
| Key unavailable | Encrypted records cannot be read or saved. | Same. |
| Changed elsewhere | Lists read again after the feed. | A form keeps typed text. |
| Deleted elsewhere | "This <item> is gone." | A save fails with an error. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Own collections only. Another workspace's records are out of reach.

**Encryption.** See above.

**Offline and sync.** Not queued; they wait for the server.

**Other devices and members.** Shared workspace members see the same records.

**History and undo.** Undo for a crud delete is on the status note, for 8 seconds; the restored record gets a new id. Not confirmed whether links to the old id are repaired.

**Containers.** Per workspace; kept on the server when the extension is uninstalled.

**Archived and locked state.** Locked records show "Unavailable".

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Declared tools create, list, get and update records for MCP clients.

**Notifications and webhooks.** Not confirmed.

**Preferences.** None.

## Edge cases

- A restored record is a new record.
- Fields set to null are dropped on create.

## Open questions and verification

- Whether restoring after Undo breaks references to the old id: Not confirmed.
- Kept tests (`clients/app/test/extensions.test.tsx`): "writes with the extension's own token, not the user's", "reaches only the extension's own declared collections", "runs a collection's whole tab from ui.crud: schema form, errors, edits, every page of records, and delete with undo", "puts an extension's yearly event on the calendar and lets it change only its own", "stores an image only as ciphertext and draws it where the view placed it".
- Server: `test/integration/api_extension_records_test.rb` "an extension's token reaches its own records and no other extension's", "an extension's files are ciphertext its own token reaches and no other extension's does", "records are checked against the declared schema and encrypted at rest", "listing pages through matches with limit and offset", "listing filters by contained values and searches text", "another workspace's records and registrations stay out of reach"; `test/integration/api_test.rb` "pages list the notes that refer to an extension's record", "an extension's yearly event shows every year, and its token changes only its own events".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
