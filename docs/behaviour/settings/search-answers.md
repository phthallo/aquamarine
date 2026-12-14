# Search answers

## Summary

The "Search answers" subpage of the "Models and tools" tab of Settings says which of the member's own models answers questions typed on the Search page. It heads with the line "Questions typed on the Search page are answered from your notes by one of your own models." There is no workspace key: answers run on the models each member sets up under "Models" ([models and servers](../ai/models-and-servers.md)), Anthropic or any OpenAI-compatible endpoint. The one preference on the page, `ask_model`, is each member's own. Asking questions is in [ask](../search/ask.md).

The subpage depends on two things the member has already set: the "Use AI" switch on the "Behaviour" tab, and at least one saved model.

## The simple case

A member has "Use AI" on and one saved model. They open Settings, then "Models and tools", then "Search answers". The row "Model that answers" shows a select reading "Same as Models (<name of the chosen model>)". They leave it alone, and questions on the Search page use the model chosen under "Models".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> AiOff: Use AI off
    [*] --> NoModel: Use AI on, no model
    [*] --> Choosing: Use AI on, a model saved
    Choosing --> Choosing: pick an option (saved at once)
```

### Starting

Opening the subpage reads the member's models and the "Use AI" switch. Below the intro line it shows one of three things:

- With "Use AI" off: "Turn on Use AI under Behaviour to get answers." "Behaviour" links to `#/settings/behaviour`.
- With "Use AI" on and no models: "Set up a model under Models to get answers." "Models" links to `#/settings/models-and-tools/models`.
- Otherwise the row "Model that answers" with a select. The first option, with a blank value, reads "Same as Models (<name of the chosen model>)". It is followed by one option per model, reading "<name> · <model>".

### Ending at once

Nothing to cancel: the page has no form and no Save button.

### Becoming extended

Choosing an option saves `ask_model` at once, like any other preference ([preferences](preferences.md)). The blank option stores a blank value; a model option stores that model's id.

### While extended

Nothing is pending. The next question typed on the Search page uses the saved choice.

### Finishing

The select shows the saved choice. "Same as Models" means the model chosen under "Models" answers: the selected one, or the oldest when none is selected. A saved id that is not one of the member's own models, such as a deleted model or another member's, is ignored and the chosen model answers.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| "Use AI" off | The line "Turn on Use AI under Behaviour to get answers." and no select. | Turning it on elsewhere shows the select the next time the page opens. |
| "Use AI" on, no model | The line "Set up a model under Models to get answers." and no select. | Same. |
| Models saved | The select. | Same. |
| Narrow window | Same. | No effect. |
| Web app or desktop app | Same. | No effect. |
| Encrypted workspace | Same. Sealed notes add nothing to an answer ([ask](../search/ask.md)). | No effect. |
| Owner, admin or member | The same page; each member picks for themselves. | No effect. |
| Token scope | `read:settings` reads `GET /settings/ask`; `write:settings` changes `ask_model`. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No handler. | No handler. |
| Click outside | No effect. | No effect. |
| Navigate away | The subpage closes. | A choice already made is kept. |
| Switch workspace | The member's models and choice are read for the other workspace. | Same. |
| Window hidden or closed | Nothing to keep. | A choice already made is kept. |
| Server unreachable | Preferences are saved on this device first and sent later ([preferences](preferences.md)). | Same. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | Cannot happen. | Cannot happen. |
| Changed elsewhere | Shown when the page is opened again. | The last write wins. |
| Deleted elsewhere | A deleted model drops out of the list; a saved choice that named it is ignored. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Every member picks for themselves; nothing on this page is managed by admins. `ask_model` is one of each member's own preferences, so the select is never greyed out. A token acts as its user and needs `write:settings` to change it.

**Encryption.** The member's model keys are saved as under "Models" and never sent back to the app. They are not protected from the server, which uses them to call the provider.

**Offline and sync.** The choice is a preference: saved on this device first, sent when the device is online. Asking itself needs the server.

**Other devices and members.** The choice follows the member to every device and changes nothing for anyone else. Members do not share models.

**History and undo.** None. The user picks another option to change it back.

**Containers.** The choice belongs to the member in this workspace.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension with `read:settings` can read `GET /settings/ask`, which answers `{ "ai_enabled", "answering": { "id", "name", "model" } | null }`: the member's "Use AI" switch and which of their models answers, or null when they have none.

**AI and MCP.** The answer uses the same provider code and error messages as the AI bar. `PATCH /settings/ask` and `PUT /settings/ask` no longer exist. MCP clients do not use this page.

**Notifications and webhooks.** None.

**Preferences.** `ask_model` is the id of one of the member's own models, or blank. The server refuses a value that is neither blank nor a UUID with 422 "Ask model is invalid". The workspace preferences `ai_enabled` and `ai_model` and the stored workspace key were removed by the migration `20261214100000_drop_ai_api_key_from_accounts.sql` ([preferences](preferences.md)).

## Edge cases

- **Use AI off.** Nothing is sent to any provider. The Search page shows no Ask button.
- **Model removed after choosing it.** The choice is ignored and the chosen model answers; the select shows "Same as Models".
- **Another member's model id.** Ignored in the same way.
- **No selected model under "Models".** The oldest model is the one chosen.

## Open questions and verification

- **Saved model removed.** When the saved id no longer matches one of the member's models, the select shows "Same as Models" and the chosen model answers.
- Kept tests: contract case `ai/ask-own-model` (`crates/aquamarine-contract/tests/cases/ai.rs`); fixture `crates/aquamarine-core/tests/api/settings_ask_show.json`; client `clients/app/test/search.test.tsx` "offers Ask only on a model of the member's own, and says where to add one while Use AI is on". No client test covers the `AskModel` subpage (`clients/app/src/screens/settings/ask_model.tsx`) itself.
