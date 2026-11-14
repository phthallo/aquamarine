# Extension records

## Summary

An extension stores its own records in collections its manifest declares, each with a JSON Schema. Records belong to one workspace and one extension; another extension's token cannot reach them. The server stores them encrypted and checks each against the schema. The extension's code reads and writes them with `aquamarine.records.*`.

The desktop app does not answer `records.*` yet. A call rejects with "records.<method> is not available in this version of the app yet", so no extension can read or write records through the app today. The server side is built: the REST routes, the schema check, the limits and the MCP tools declared by a manifest. The tests in `crates/aquamarine-ext/tests/community.rs` run the community extensions against an in-memory stand-in.

## The simple case

In People, the user presses "Add person", fills the form and presses "Save". The extension creates a record in `people`, and the view goes to the new person. Later they delete it: a confirmation page, then the list. This is what the tests show; the app cannot do it yet.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Form: Add
    Form --> Form: problem shown, text kept
    Form --> Detail: Save (commit)
    Form --> List: Cancel (discard)
    Detail --> Form: Edit
    Detail --> ConfirmDelete: Delete
    ConfirmDelete --> List: Delete (commit)
```

### Starting

An empty collection shows the extension's empty text and a button to add the first record. A record that cannot be found shows a message that it was deleted: `records.get` fails with "not found".

### Ending at once

Cancel on a form changes nothing.

### Becoming extended

An extension's records are written straight to the server with the extension's own token, not the person's and not through the outbox ([records and sync](../foundations/records-and-sync.md)). The write waits for the answer. The app calls through the person's session instead of the extension's token today; this is one more reason `records.*` is refused.

### While extended

An extension checks its own fields and shows a problem beside a field or on the form, and keeps what was typed. The server checks the record against the declared schema again and answers an error the extension can show.

### Finishing

On success the view goes to the record. Records of an encrypted collection are sealed before sending ([encrypt a collection](../encryption/encrypt-a-collection.md)). Listing supports `limit`, `offset`, a text `query` and a `filter` of contained values.

A collection holds at most 5000 records of at most 256 KB each. An extension declares at most 5 collections and 20 tools; a schema is at most 32 KB.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain collection | Stored as JSON, encrypted at rest on the server. | No effect. |
| Encrypted collection | Sealed on the device. | No effect. |
| Token scope | Records calls need no scope; calendar and tasks calls do. | No effect. |
| Narrow pane | Same. | No effect. |
| Web app | Extensions do not run. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not confirmed. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | Form text is lost. | The save continues. |
| Switch workspace | Extensions stop. | A write may still land. Not confirmed. |
| Window hidden or closed | Text is lost. | Not confirmed. |
| Server unreachable | Reads and writes fail with an error. | The form shows the error and keeps the text. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Encrypted records cannot be read or saved. | Same. |
| Changed elsewhere | A view reads again when it next draws. | A form keeps typed text. |
| Deleted elsewhere | A message that the record was deleted. | A save fails with an error. |
| Input changes | No effect. | No effect. |

The person is left on the form with their text, or on the record.

## Interactions with other systems

**Permissions.** An extension's own token reaches its own collections and no other extension's. Another token needs `read:extensions` or `write:extensions`. A call with a collection the manifest does not declare is refused before it leaves the extension.

**Encryption.** See above.

**Offline and sync.** Not queued. They wait for the server.

**Other devices and members.** Members of the workspace see the same records.

**History and undo.** None. A deleted record is gone.

**Containers.** Per workspace. The server keeps the records when the extension is uninstalled.

**Archived and locked state.** A record of an encrypted collection that this device cannot open is unavailable.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Declared tools create, list, get, update and delete records for MCP clients, each tool on one collection.

**Notifications and webhooks.** Not confirmed.

**Preferences.** None.

## Edge cases

- An update merges its fields into the record, and a field set to null is removed.
- Images stored with `files.put` are not deleted with the record that holds their handle. `files.*` is not answered by the app yet either.

## Open questions and verification

- Not confirmed: whether the app will call records with the extension's own token or the person's session. The outline of the code uses the person's.
- Kept tests: `crates/aquamarine-ext/tests/community.rs` `recipes_saves_a_new_recipe_with_its_ingredients_parsed`, `recipes_scales_servings_switches_to_the_table_and_deletes`, `people_saves_a_person_with_their_birthday_on_the_calendar_and_contacts` and `people_logs_a_hangout_splits_a_bill_and_deleting_keeps_what_others_share`.

Verified against Aquamarine commit `90841c9a9cb3f28632056735bdaad637b158a943`.
