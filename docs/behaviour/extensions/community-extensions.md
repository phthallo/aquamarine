# Community extensions

## Summary

The repository ships three extensions in `community/`, listed in `community/index.json`: Word count 1.0.0, Recipes 1.6.0 and People 2.2.0. They are installed like any extension ([manage extensions](manage-extensions.md)) and are the examples the rest of the extension documents lean on.

## The simple case

The user enables Recipes. A Recipes tab appears. They write a recipe with steps and ingredients, and the tab shows it with ingredients grouped by kind. Typing "%" in a note offers it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Installed
    Installed --> Enabled: Enable
    Enabled --> Tab: open the tab
    Tab --> Record: open a record
    Record --> Edit: Edit
    Edit --> Record: Saved
```

### Starting

- **Word count** asks for `read:notes`. It has a widget and a command "Count every note". Word count uses 200 words per minute, minimum 1 minute. With no open note it says "Open a note to count it."; before the body loads, "Loading".
- **Recipes** asks for no scopes. Collection `recipes` (name and steps required; servings, times, photo, source URL, credits, keywords, view). Reference prefix "%". Tools import, list, get and update for MCP clients. Empty list: "Write one in, or ask Claude or another MCP client to import a recipe from a web page." with "Write a ..." button; with filters: "No recipe matches these filters." and "Show all recipes". The record view ends with "Linked from": "Nothing links this recipe yet. Type % in a note, or link it from a task, event or person."
- **People** asks for `write:tasks`, `read:calendar` and `write:calendar`. Collections people, gifts, debts and interactions. Prefix "@". Empty list: "Keep birthdays, how you met and when you last talked, for everyone you know." A person with no details: "Add how you met, their birthday and how to reach them." "Linked from": "Nothing links <name> yet. Type @ in a note, or link them from a task, event or recipe."

### Ending at once

Closing a form without saving changes nothing.

### Becoming extended

Saving waits for the server ([extension records](extension-records.md)).

### While extended

Recipes scales amounts by servings, switches between steps and table views, groups ingredients by category (produce, protein, dairy, grain, baking, spice, sauce, other), and filters and sorts the list. People sorts by name or next birthday, marks people to get in touch with after the number of days set, and keeps a log of interactions with each person.

### Finishing

A person's birthday is put on the calendar as a yearly all-day event "<name>'s birthday", moved when edited and removed when cleared. A date in the person's list can become a task. Deleting a person removes details, photo, log, gifts, money owed, and their calendar entries from every device; log entries that mention other people stay with them. A recipe credit can name a person and a person's timeline can link a recipe, each named only in the app.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Recipe view steps or table | Stored on the recipe. | Changeable. |
| Birthday without year | Written "--MM-DD"; no age shown. | No effect. |
| Archived person | Hidden from the list, reminders and coming-up dates. | No effect. |
| Encrypted collection | Records sealed ([encrypt a collection](../encryption/encrypt-a-collection.md)). | No effect. |
| MCP client | Can add and read through declared tools. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Leaves a form or closes a confirm. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | Form text lost. | Save continues. |
| Switch workspace | Tab closes. | Not confirmed. |
| Window hidden or closed | Text lost. | Not confirmed. |
| Server unreachable | Errors in the view. | Form keeps its text. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Encrypted records unavailable. | Same. |
| Changed elsewhere | Views read again. | Typed text kept. |
| Deleted elsewhere | "This person is gone." style message. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** As listed above for each extension.

**Encryption.** Their collections can be encrypted.

**Offline and sync.** Need the server.

**Other devices and members.** Shared.

**History and undo.** Delete offers Undo on the status note.

**Containers.** Per workspace.

**Archived and locked state.** People has an archived flag.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** See [extension views and widgets](extension-views-and-widgets.md).

**AI and MCP.** Recipes and People declare MCP tools.

**Notifications and webhooks.** People can create tasks and calendar events, which fire the normal events.

**Preferences.** Word count stores its last total in extension settings.

## Edge cases

- Old person fields email, phone, address and links are moved into contacts and socials on the next edit.
- A debt can be split between several people, each with their own debt.

## Open questions and verification

- Behaviour details of People and Recipes beyond those read here (`community/people/main.js`, `community/recipes/main.js`): Not confirmed.
- Kept tests (`clients/app/test/extensions.test.tsx`): "registers the recipes extension's collections, saves through its token, and lays a recipe out as a table", "groups a recipe's ingredients by category and filters and sorts the recipe list", "links a recipe from a person's timeline and credits a person on a recipe, naming each only in the app", "keeps the people extension's log with each person and turns a date into a task".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
