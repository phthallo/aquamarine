# Community extensions

## Summary

The repository ships three extensions in `community/`, listed in `community/index.json`: Word count 2.0.0, Recipes 2.0.0 and People 3.0.0. They are installed like any extension ([manage extensions](manage-extensions.md)) and are the examples the extension guide leans on. All three draw kit trees, not HTML.

Only Word count works in the desktop app today. Recipes and People store records and call `records.*`, `calendar.*` and `tasks.create`, which the app does not answer yet, and the app has no tab for a view. Their behaviour below is what the tests in `crates/aquamarine-ext/tests/community.rs` check against a stand-in for the app.

## The simple case

The user enables Word count. They add the "Word count" widget to a pane and open a note. The widget shows the word count, the character count and the reading time. They press "Count every note", and the widget shows "Every note: N words". The extension also returns a line for the status line, which the app does not show yet.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Installed
    Installed --> Enabled: Enable
    Enabled --> Widget: add the widget to a pane
    Widget --> Counted: Count every note
    Counted --> Widget: widget draws again
```

### Starting

- **Word count** 2.0.0 asks for `read:notes`. It has a widget and a command "Count every note". It counts 200 words per minute, with a minimum of 1 minute. With no open note it says "Open a note to count it."; before the body loads, "Loading". In a compact tile it shows the word count alone, with the reading time as a hint.
- **Recipes** 2.0.0 asks for no scopes. It has a Recipes view, a collection `recipes` (name and steps required; servings, times, photo, source URL, credits, keywords, view) and a reference prefix "%". Its MCP tools are import, list, get and update. Empty list: "Write one in, or ask Claude or another MCP client to import a recipe from a web page." with a "Write a recipe" button; with filters: "No recipe matches these filters." and "Show all recipes".
- **People** 3.0.0 asks for `write:tasks`, `read:calendar` and `write:calendar`. It has a People view, four collections (people, gifts, debts, interactions) and a reference prefix "@". Its MCP tools add, find, get and update people, and log, list and add interactions, gifts and debts. Empty list: "Keep birthdays, how you met and when you last talked, for everyone you know." A person with no details: "Add how you met, their birthday and how to reach them."

### Ending at once

Pressing Cancel on a form changes nothing.

### Becoming extended

Saving a recipe or a person writes a record. Records are not answered by the app yet; see [extension records](extension-records.md).

### While extended

- Word count counts the open note when the widget draws, and every note when the command runs. It keeps the last total in the extension's settings on this device, and shows it as "Every note: N words".
- Recipes scales amounts by servings with "Fewer", "More" and "Reset", switches between a steps view and a table view, groups ingredients by category (produce, meat, fish and beans, dairy and eggs, grains and bread, baking, spices and herbs, sauces and oils, other), and filters and sorts the list. A narrow pane always shows steps, because the table needs room.
- People sorts by name, next birthday, last talked or recently added, shows everyone, favorites, people due a catch-up or archived people, and keeps a timeline, gifts, money owed and notes on separate tabs for each person.

### Finishing

A person's birthday is put on the calendar as a yearly all-day event "<name>'s birthday", moved when edited and removed when cleared. A date in the person's list can become a task. Deleting a person removes their calendar entries and their photo, and removes them from the log entries, gifts and debts they share with others; those stay with the other people.

## Not supported yet

- Images. The kit has no node that draws an image or chooses one, so Recipes and People show no photos.
- Pickers for notes, tags and records, and the "Linked from" list of what links to a record. People and Recipes name other records by choosing from a list of options instead.
- The reference picker. The `%` and `@` prefixes in the manifests are not read by the app.
- Opening web addresses from a link.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Recipe view steps or table | Stored on the recipe. | Changeable. |
| Birthday without year | Written "--MM-DD"; no age shown. | No effect. |
| Archived person | Hidden from the list, reminders and coming-up dates. | No effect. |
| Compact tile | Word count shows the count alone. | Follows the tile. |
| MCP client | Can add and read through declared tools. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cancels a form. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | Form text is lost. | Same. |
| Switch workspace | Extensions stop and start for the other workspace. | Same. |
| Window hidden or closed | Form text is lost. | Same. |
| Server unreachable | A save fails and the form shows the error. | Same. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Word count skips locked notes. | Same. |
| Changed elsewhere | Widgets draw again after the change feed. | Same. |
| Deleted elsewhere | A message that the record was deleted. | Same. |
| Input changes | No effect. | No effect. |

The person is left on the form with their text, or on the record.

## Interactions with other systems

**Permissions.** As listed above for each extension.

**Encryption.** Locked notes are not counted. Record encryption is covered in [extension records](extension-records.md).

**Offline and sync.** Records need the server.

**Other devices and members.** Records are shared. Word count's last total stays on this device.

**History and undo.** None.

**Containers.** Per workspace.

**Archived and locked state.** Archived people are hidden from the list.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Installed and enabled as in [manage extensions](manage-extensions.md).

**AI and MCP.** Recipes and People declare MCP tools.

**Notifications and webhooks.** People can create tasks and calendar events, which fire the normal events.

**Preferences.** Word count stores its last total in extension settings.

## Edge cases

- Old person fields email, phone, address and links are moved into contacts and socials on the next edit.
- A debt can be split between several people, each with their own debt.

## Open questions and verification

- Which release of the app answers `records.*`, `calendar.*` and `tasks.create`, and opens views: not decided.
- Kept tests (`crates/aquamarine-ext/tests/community.rs`): `word_count_counts_the_open_note_and_every_note_on_request`, `word_count_keeps_to_the_word_count_in_a_compact_tile`, `recipes_saves_a_new_recipe_with_its_ingredients_parsed`, `recipes_adding_a_step_keeps_what_was_typed_and_combines_the_step_before`, `recipes_scales_servings_switches_to_the_table_and_deletes`, `recipes_list_filters_by_search_and_clears`, `people_saves_a_person_with_their_birthday_on_the_calendar_and_contacts`, `people_logs_a_hangout_splits_a_bill_and_deleting_keeps_what_others_share`.

Verified against Aquamarine commit `90841c9a9cb3f28632056735bdaad637b158a943`.
