# Reference picker

## Summary

The reference picker is not built in the new app. Typing a prefix such as "@" or "%" in a note does not open a list of extension records, and no extension can add a reference kind. Built-in references to notes, tasks and events are covered by [references and mentions](../notes/references-and-mentions.md).

The manifest key `references` is still accepted, so a manifest that has it installs. The app does not read it. Records are not available to extensions in the app yet either (see [extension records](extension-records.md)), so there would be nothing to list.

## The simple case

The user types "@An" in a note. Nothing opens. The text stays as typed.

## The interaction, event by event

There is no interaction. The text is not treated as a trigger.

### Starting

Not built.

### Ending at once

Not built.

### Becoming extended

Not built.

### While extended

Not built.

### Finishing

Not built.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Extension declares `references` | The manifest installs; the key is ignored. | No effect. |
| Extension declares `links` | The manifest installs; the key is ignored. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No picker to close. | Same. |
| Click outside | Same. | Same. |
| Navigate away | Same. | Same. |
| Switch workspace | Same. | Same. |
| Window hidden or closed | Same. | Same. |
| Server unreachable | Same. | Same. |
| Signed out | Same. | Same. |
| Key unavailable | Same. | Same. |
| Changed elsewhere | Same. | Same. |
| Deleted elsewhere | Same. | Same. |
| Input changes | Same. | Same. |

The person is left with the text as typed.

## Interactions with other systems

**Permissions.** None.

**Encryption.** None.

**Offline and sync.** None.

**Other devices and members.** None.

**History and undo.** None.

**Containers.** None.

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** The manifest keys `references` and `links` are kept for a later version. See the [extensions guide](../../extensions/guide.md).

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- A note that already holds a link such as `[@Anna](aquamarine:people/<id>)` keeps the text. Whether the app draws or follows it is not confirmed.

## Open questions and verification

- Not decided: when the picker and the records it needs will be built.
- Kept tests: none cover this behaviour.

Verified against Aquamarine commit `90841c9a9cb3f28632056735bdaad637b158a943`.
