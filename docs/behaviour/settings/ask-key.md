# Ask key

## Summary

The row "Anthropic API key", on the "Search answers" subpage of the "Models and tools" tab of Settings (the line "A workspace setting for every member, on an Anthropic key the workspace shares. Your models under "Models" are only yours." heads it), stores the key that lets the workspace answer questions about its notes. The key is saved on the server, encrypted, and is never sent back to the app: the row shows only the last four characters. The switch "Answer questions typed on the Search page" and the field "Model" above it are workspace preferences, described in [preferences](preferences.md). Asking questions is in [ask](../search/ask.md).

Unlike preferences, the key goes straight to the server and waits for its answer; it is not queued. The key belongs to the workspace: every member's questions use it. Only the owner and admins can change it; a plain member sees the group greyed out.

## The simple case

An admin opens Settings, then "Models and tools", then "Search answers". They turn on "Answer questions typed on the Search page", paste a key into "Anthropic API key" and press "Save". The note "Key saved" shows, the field empties, and the hint reads "Saved key ending …1a2b. Only used for questions typed on the Search page."

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NoKey
    NoKey --> Typing: type a key
    Typing --> Saving: Save or Enter
    Saving --> HasKey: server accepts ("Key saved")
    Saving --> Typing: server refuses (error note, text kept)
    HasKey --> Typing: type a replacement
    HasKey --> Confirming: Remove
    Confirming --> NoKey: confirm
    Confirming --> HasKey: cancel
```

### Starting

Opening the tab reads the key state. The hint is empty until the answer arrives. If the read fails, the hint shows the error text.

With no key the field is a password field with the placeholder "sk-ant-…" and the hint "Only used for questions typed on the Search page." With a key the placeholder is "Replace key", the hint is "Saved key ending <hint>. Only used for questions typed on the Search page." and a "Remove" button shows.

### Ending at once

"Save" is disabled while the field is empty or only spaces; Enter in an empty field does nothing.

### Becoming extended

Typing makes the field dirty and enables "Save". Nothing is sent.

### While extended

The text shows as dots. The rest of Settings works. The key is held in the field only, not in the store, so it is not saved on this device.

### Finishing

**Save.** The key is trimmed and sent. A blank value never replaces a saved key. When the server accepts, the field empties, the hint shows the last four characters, "Remove" appears and the note "Key saved" shows for 2.5 seconds. The server does not check the key with Anthropic: a wrong key is saved and fails only when a question is asked, with "The model key was rejected. Check it in Settings > Models and tools." (the message names the tab, not the subpage). If the server refuses, an error note shows and the text stays in the field.

**Remove.** Asks "Remove the Anthropic API key?" with the body "Search stops answering questions until a key is saved again." and the buttons "Remove" and "Cancel". On confirming, the key is deleted on the server. The hint returns to the no-key text and "Remove" disappears. Questions then fail with "ask not set up".

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Key saved | "Replace key" placeholder, "Remove" shown. | No effect. |
| Switch off | The key is kept but questions are not allowed. | No effect. |
| Narrow window | Same. | No effect. |
| Web app or desktop app | Same. | No effect. |
| Encrypted workspace | Same. The key is stored encrypted by the server. Not confirmed: whether an encrypted workspace can answer for sealed notes. | No effect. |
| Owner or admin | The group is active. | No effect. |
| Member | The group is greyed out under "Only the workspace owner and admins can change these." | No effect. |
| Token scope | `write:settings` to save or remove, and the token's user must be an owner or admin. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | The "Remove" confirmation treats it as Cancel. Otherwise no effect. | Does not clear the field. |
| Click outside | The "Remove" confirmation treats it as Cancel. | No effect; the key is not saved. |
| Navigate away | The tab closes. | The typed key is lost. A request already sent completes. |
| Switch workspace | The state is read for the other workspace. | The typed key is lost. |
| Window hidden or closed | Nothing to keep. | The typed key is lost. |
| Server unreachable | The hint shows the error. | "Save" or "Remove" fails with an error note; nothing is queued; the text stays. |
| Signed out | The app returns to sign-in. | Same; the key is lost. |
| Key unavailable | Cannot happen. | Cannot happen. |
| Changed elsewhere | Shown when the tab is opened again. | Saving replaces the key set elsewhere. |
| Deleted elsewhere | Cannot happen. | Cannot happen. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the "Search answers" subpage, with the key either as it was or as saved.

## Interactions with other systems

**Permissions.** Only the owner and admins save or remove the key and change "Answer questions typed on the Search page" or "Model". The client greys the group out for a member, and the server answers "Only workspace admins can do that." to anyone else, through `/settings/ask` and through `PATCH /me`. A token acts as its user and needs `write:settings`.

**Encryption.** The key is encrypted at rest on the server and never returned. It is not protected from the server itself, which uses it to call Anthropic.

**Offline and sync.** Not queued. Offline, "Save" and "Remove" fail.

**Other devices and members.** All members use the same key. Another admin removing it stops questions for everyone.

**History and undo.** None. A removed key cannot be recovered; the user pastes it again.

**Containers.** The key belongs to the workspace.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction. The key is not written to the folder.

**Publishing.** No interaction.

**Extensions.** An extension with `read:settings` sees only whether a key is set and its last four characters.

**AI and MCP.** The key is used only for questions typed on the Search page, not by MCP clients.

**Notifications and webhooks.** None.

**Preferences.** "Answer questions typed on the Search page" and "Model" must be set for questions to work ([preferences](preferences.md)). They belong to the workspace, not to each member.

## Edge cases

- **Spaces** around a pasted key are removed.
- **Replacing** a key needs no removal first.
- **Switch on, no key.** Questions fail with "ask not set up".
- **Model name.** The server refuses an empty name, one with characters other than letters, digits, `_`, `.` and `-`, or one over 80 characters.

## Open questions and verification

- **Not confirmed:** behaviour for sealed notes; whether the field is cleared on workspace switch.
- Kept tests: contract cases `settings/ask` and `settings/ask-key-kept-and-cleared` (`crates/aquamarine-contract/tests/cases/settings.rs`), `settings/workspace-settings-managed-by-admins-only`; client `clients/app/test/settings.test.tsx` "locks workspace settings for a plain member and lets the owner set roles". No client test covers the key row itself.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
