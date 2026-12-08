# Community extensions

## Summary

Four extensions ship in the repository's `community/` folder and appear in the index every server serves at `/extensions/index.json`: Word count 1.0.1, Recipes 1.7.1, People 2.5.0 and Personal 2.0.0. They are installed and turned on like any other extension ([manage extensions](manage-extensions.md)). They return HTML, which the app cleans and draws in a sandboxed frame ([views and widgets](extension-views-and-widgets.md)). They keep their data in records ([extension records](extension-records.md)) and claim reference prefixes for notes ([reference picker](reference-picker.md)). The extension index lists each by name, description and author "Aquamarine". The server's index carries the "Official" badge.

| Extension | Adds | Scopes | Reference prefix |
|---|---|---|---|
| Word count | A widget and a command "Count every note". | `read:notes` | None. |
| Recipes | A "Recipes" tab, and MCP tools to list, get, update and import recipes. | None. | "%" (keyword "recipe"). |
| People | A "People" tab. | `write:tasks`, `read:calendar`, `write:calendar` | "@" (keyword "people"). |
| Personal | A "Personal" tab over the notes tagged `personal`, and a daily update run by the app. | `read:notes`, `write:notes` | None. |

## The simple case

The person installs and turns on Recipes. A "Recipes" entry appears under "Extensions" in the sidebar. They open it, press "New recipe", enter a name and steps, and press "Save". The recipe shows with its ingredients grouped by kind. In a note they type "%pa" and pick the recipe; the note holds a pill for it. Opening the pill opens the recipe, which lists the notes that mention it under "Linked from".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Index
    Index --> Installed: Install (commit)
    Installed --> Running: Enable, confirm (commit)
    Running --> Tab: open the tab
    Tab --> Form: New or Edit
    Form --> Tab: Save (commit)
    Form --> Tab: Cancel (discard)
    Tab --> Tab: Delete, Undo
```

### Starting

The index lists the four extensions when the server's index is in use. Each description reads as in `community/index.json`: Word count counts the open note's words, characters and reading time; Recipes has photos, steps, ingredients grouped by kind, scaling by servings, a table view, filters and sorting, and the notes that mention each recipe; People has photos, ways to reach them, birthdays on the calendar, hangouts, who knows whom, what the people close to the person are to them, gift ideas, money owed and a timeline; Personal lists the notes tagged personal, grouped into themes, years and projects, under the first paragraph of the memory note.

### Ending at once

Cancel on any form returns to the tab and changes nothing. Closing the tab with a form open loses what was typed and not saved.

### Becoming extended

- **Word count:** the widget counts the open note when the pane shows a note, and "Open a note to count it." otherwise. "Count every note" reads every note, so it can take a while. The command is limited to 2 minutes.
- **Recipes, People:** a form saves a record. People also puts a yearly birthday event on the calendar and can turn a date into a task. A photo is shrunk to at most 1024 pixels a side before it is stored as an encrypted file.
- **Personal:** "New page" (or `n`) makes a note titled "Untitled" with the frontmatter `tags: [personal]` and `category: theme`, and opens it. "Write a memory note", shown when no note is titled "memory", makes that note and opens it. Version 2.0.0 has no daily-update controls, and a device that had the daily update on keeps running it.

### While extended

Word count's widget shows "Loading" while the note body is still being fetched. Recipes and People show list, detail, edit and delete paths. Personal's daily update runs once a day on a device where Personal is turned on, AI is on and the app has synced. It sends the notes changed in the last 30 days to the person's model in batches of at most 40 notes, and saves the answer as Personal records.

### Finishing

- **Word count:** after "Count every note" the widget shows "Every note: <n> words" above the button. The total is saved in the extension's settings for this workspace on this device.
- **Recipes:** a saved recipe appears in the list and in the `%` picker. An MCP client can import a recipe from the web.
- **People:** a saved person appears in the list and the `@` picker. A birthday creates or moves one yearly calendar event. Under "How you met", the edit form has "What they are to you", "Since" and "About the two of you". When the first is filled, the person's Overview tab opens with a muted line such as "Climbing partner, since 2021" and the Markdown summary below it, and the list's "Show" menu finds them under "Close to you". "Since" takes a year, a year and month, or a full date; another value, or a "Since" or summary without "What they are to you", keeps the form open with an error. Clearing "What they are to you" and the other two removes the block.
- **Personal:** the tab shows, from the top: a line "Move <n> old pages into notes" with "Move" while version 1 pages or a briefing remain, and "<n> old relationships to copy into People" with "Show"; the first paragraph of the newest note titled "memory" (case and spaces ignored), which opens it; the sections Themes, Years and Projects with the notes tagged `personal` whose frontmatter `category` is `theme`, `year` or `project` (case ignored), years newest first and the others by title; and a row "People close to you", which opens People's list. People's list filters belong to People, so it opens unfiltered. A row shows the title, the updated date and the note's first paragraph after the frontmatter and any heading, without Markdown or link syntax, clamped to 3 lines. Rows show their titles at once and fill in each paragraph when the note's body reaches the device; a locked note shows no paragraph, and a compact pane shows titles only. "Move" turns each page into a note with that frontmatter, the summary as the first paragraph, the body, an "About" list of its record links and a "Sources" list of `[[note title]]` links, and adds the briefing to the end of the memory note (or makes one). A record is deleted only after its note saves; a note already there with the same title and exactly the text "Move" would write counts as saved, and a record that could not be moved stays and the line counts it. Personal can't write People's records, so "Show" lists each old relationship's person, what they are to you, since when and its summary, to copy into the person's "What they are to you", with "Remove" to delete it.
- **Personal's daily update:** the status line reads "Updating soon." after "Update now", "Runs the next time the app opens on this device." before the first run, and "Last run <date>: <n> changes." or "nothing new." afterwards. A failed run reads "Last run <date> failed: <reason>". A record whose new text is much shorter than the old one, or too long to save, keeps its old text and the status line counts it.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Extension off | The tab says "This tab's extension is off." Widgets show "Unknown widget". | Turning it on draws it again. |
| Encrypted workspace | Notes are sealed. Word count and Personal read them decrypted on the device, and a note Personal makes is sealed on the device. Personal's pages are notes, so they follow the workspace's note encryption, where its old records could be encrypted collection by collection. | People and Recipes collections can be encrypted separately. |
| Notes encrypted and collection plain | Recipes needs no note scope, so it saves as usual. Personal reads notes, so its extension row asks to encrypt its old `pages`, `relationships` and `briefing` collections. "Move" and "Remove" still delete their records, since the server refuses only writes, but the daily update cannot save to them and Undo after "Remove" fails. | No effect. |
| Member | Cannot turn extensions on. | Can use ones an admin turned on. Not confirmed: whether another member's turned-on state shows. |
| AI off | Personal's daily update does not run. | Turning AI on lets it run on the next change. |
| Official copy | Only the official Personal copy runs the daily update. | A copy from another index does not. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm. A form stays open. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | Unsaved form text is lost. | A save in flight continues. |
| Switch workspace | The extensions stop. | A daily update in flight is saved under the workspace it started in. |
| Window hidden or closed | Unsaved text is lost. | An update that did not finish is run again at the next opportunity. |
| Server unreachable | Saves fail with an error shown in the tab. | Same. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Encrypted records cannot be opened or saved. | Same. |
| Changed elsewhere | The tab renders again when its records change. | A form keeps the text typed. |
| Deleted elsewhere | The tab shows its not-found message. | A save fails. |
| Input changes | No effect. | No effect. |

The person is left on the tab or the record.

## Interactions with other systems

**Permissions.** Word count needs `read:notes`. Personal needs `read:notes` and `write:notes`. People needs `write:tasks`, `read:calendar` and `write:calendar`. Recipes needs none. Registering them needs an owner or admin.

**Encryption.** Records of an encrypted collection are sealed on the device. While notes are end-to-end encrypted, Word count cannot use task or calendar calls, and the extension row says to encrypt any plain collection it declares.

**Offline and sync.** Saves wait for the server. Nothing is queued.

**Other devices and members.** Records are shared with the workspace. Each device runs its own copy of the extension code, and Personal's daily update runs on each device that has it on and AI available.

**History and undo.** Deleting offers Undo in the status line where the tab uses one. Not confirmed for each extension's every delete.

**Containers.** Per workspace.

**Archived and locked state.** People can archive a person ("Everyone is archived." when all are). A locked record shows as not available.

**Workspace folder.** None. They come from the server's index.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Recipes and People declare MCP tools. A client that is signed in with a token for `read:extensions` or `write:extensions` sees tools such as `recipes_list`. Personal declares none: an outside client reads its pages with `notes_list` (query "personal") and `notes_get`, the memory note with `notes_get`, and what a person is to you with People's tools. People's `update` tool tells the assistant to write what a person is to you in `close`, with `kind`, `since` and a Markdown `summary`. An assistant's proposal to add an extension record is sealed on the device when the collection is encrypted. Personal's daily update goes through `POST /ai/personal_summary`, which keeps none of the text.

**Notifications and webhooks.** None.

**Preferences.** Word count's widget has no setting. Personal keeps whether the daily update is on, and its last run, in extension settings on this device for the workspace.

## Edge cases

- Word count's total is saved per workspace on this device. Signing out removes it.
- A recipe or person name on a note pill follows a rename in the extension.
- People's birthday event and Recipes' MCP import are described in the extension's own tab and MCP tool descriptions.
- A memory note over 2,000 characters shows "The assistant reads the first 2,000 characters." under its paragraph.
- Personal shows the memory note in a workspace with several members too, where the assistant does not read it; the SDK does not tell an extension how many members a workspace has.
- A note tagged `personal` with no `category`, or another one, shows in no section.

## Open questions and verification

- Not confirmed: that another member's turned-on state is visible to an admin.
- The index entry versions in this document (1.0.1, 1.7.1, 2.5.0, 2.0.0) will change when an extension updates; `community/index.json` is the source.
- Kept tests in `clients/app/test/extensions.test.tsx`: "installs the sample word-count extension from the index and runs it", "registers the recipes extension's collections, saves through its token, and lays a recipe out as a table", "groups a recipe's ingredients by category and filters and sorts the recipe list", "keeps the people extension's log with each person and turns a date into a task", "saves what a person is to you from the edit form, shows it on their overview and lists them under Close to you", "lists the notes tagged personal by category under the memory note's first paragraph, filling paragraphs in after the titles", "shows an empty Personal index as one line and New page, even when its old records cannot load", "makes a new Personal page as an encrypted note with its frontmatter when notes are encrypted", "moves Personal's old pages and briefing into notes, keeps a record whose delete failed without copying it twice, and lists relationships to copy by hand", "updates Personal from notes changed since its last run, once a day, and only for the official extension", "sends a backlog of long notes over several Personal updates, within what the route takes", "encrypts a record the assistant proposed for an encrypted collection when it is accepted", "links a recipe from a person's timeline and credits a person on a recipe, naming each only in the app", "puts an extension's yearly event on the calendar and lets it change only its own". Contract case `extensions/community-index` in `crates/aquamarine-contract/tests/cases/extensions.rs`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
