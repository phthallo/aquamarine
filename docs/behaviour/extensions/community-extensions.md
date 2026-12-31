# Community extensions

## Summary

Five extensions ship in the repository's `community/` folder and appear in the index every server serves at `/extensions/index.json`: Word count, Recipes, People, Personal and Studio. `community/index.json` holds their versions. They are installed and turned on like any other extension ([manage extensions](manage-extensions.md)). They return HTML, which the app cleans and draws in a sandboxed frame ([views and widgets](extension-views-and-widgets.md)). They keep their data in records ([extension records](extension-records.md)) and claim reference prefixes for notes ([reference picker](reference-picker.md)). The extension index lists each by name, description and author "Aquamarine". The server's index carries the "Official" badge. The public [extension gallery](gallery.md) at `/extensions` lists the same index with an Install link for each. `community/examples/reading-list/` is the code of the [extension quickstart](../../extensions/quickstart.md); it is not in the index.

| Extension | Adds | Scopes | Reference prefix |
|---|---|---|---|
| Word count | A widget and the commands "Count every note" and "Change daily word goal". | `read:notes` | None. |
| Recipes | A "Recipes" tab, and MCP tools to list, get, update and import recipes. | None. | "%" (keyword "recipe"). |
| People | A "People" tab. | `write:tasks`, `read:calendar`, `write:calendar` | "@" (keyword "people"). |
| Personal | A "Personal" tab over the notes tagged `personal`, and the "Update Personal pages" workflow. | `read:notes`, `write:notes`, plus what the member picks: none, `read:extensions:people` and `write:extensions:people` (the default), or `read:extensions` and `write:extensions` | None. |
| Studio | A "Studio" tab with six parts (library, moodboards, palettes, commissions, posts, characters), MCP tools, the "Get posts ready" workflow and blueprints. See [studio](studio.md). | `read:notes`, `write:notes`, `read:calendar`, `write:calendar`, `read:workspace`, `write:settings:theme` | None. |

## The simple case

The person installs and turns on Recipes. A "Recipes" tab appears on the [Collections screen](collections.md). They open it, press "New recipe", enter a name and steps, and press "Save". The recipe shows with its ingredients beside the method. In a note they type "%pa" and pick the recipe; the note holds a pill for it. Opening the pill opens the recipe, which lists the notes that mention it under "Linked from".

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

The index lists the five extensions when the server's index is in use. Each description reads as in `community/index.json`: Word count shows the open note's words and reading time, its progress to the note's word goal, and the words written today against a daily goal; Studio is for making art and writing, and is described in [studio](studio.md); Recipes has photos, steps, ingredients grouped by kind, scaling by servings, a table view, filters and sorting, and the notes that mention each recipe; People has photos, ways to reach them, birthdays on the calendar, hangouts, who knows whom, what the people close to the person are to them, gift ideas, money owed and a timeline; Personal lists the notes tagged personal, grouped into themes, years and projects, under the first paragraph of the memory note.

### Ending at once

Cancel on any form returns to the tab and changes nothing. Closing the tab with a form open loses what was typed and not saved.

### Becoming extended

- **Word count:** the widget counts the open note when the pane shows a note, and "Open a note to count it" otherwise. The heading is the note's title, on at most two lines, and under it the number of words is the one large figure, followed by "<n> min read" in a widget at least 300 px wide. The number is the one in the note's own footer (`aquamarine.notes.words`): frontmatter, embeds and Markdown signs don't count, and a link counts by its label. The goals and "Count every note" use the same count. In an app too old to have `notes.words`, every run of characters between spaces counts. "Count every note" and "Daily goal: <n>" (or "Daily goal: off") are in the widget's ⋯ menu. "Count every note" reads every note, so it can take a while. The command is limited to 2 minutes. When the note's frontmatter has `word_goal: <number>`, the widget also shows a "Note goal" bar with "<words> / <goal>". Once a daily goal is set it shows a "Today" bar with "<words today> / <daily goal>". In a widget under 300 px wide each bar is below its label and figures, which stay on one line. With both goals, a widget under 300 px wide and under 260 px tall shows only "Today". The menu row "Daily goal" and the command "Change daily word goal" move the daily goal one step through Off, 250, 500, 1,000 and 2,000 and back to Off. The day's words are the words added since the start of the day to notes the widget showed on this device: a note's first count each day is its starting point, and a note's contribution is never below zero, so deleting words takes them off the day's count but not below its starting count.
- **Recipes, People:** a form saves a record. People also puts a yearly birthday event on the calendar and can turn a date into a task; a birthday more than 2 days away gives it a reminder 2 days before. A photo is shrunk to at most 1024 pixels a side before it is stored as an encrypted file.
- **Personal:** "New page" (or `n`) makes a note titled "Untitled" with the frontmatter `tags: [personal]` and `category: theme`, and opens it. "Write memory note" in the "⋯" menu, shown when no note is titled "Memory" in any case, makes a note titled "Memory" in the top-level folder "System" (`notes.systemFolder`, which makes the folder when missing) and opens it; an answer saved with no memory note makes it there too. Drawing the tab moves a memory note still at the top level into "System". The pages the last run of "Update Personal pages" made at the top level or in "System" move into the folder picked under "Folder for new pages", or into "System" when none is picked or the picked one was removed. The picked folder and the pages filed and opened are the member's own and follow them to each of their devices (`aquamarine.state`); before a device has synced, such as offline, the tab acts as if no folder were picked. "Turn on" on the status line sets up the "Update Personal pages" workflow for the member (`aquamarine.workflows.ensure`). It needs "Use AI" on.
- **Personal's later questions:** Personal asks twelve fixed questions, one at a time, as a tray question in Today's tray (see [extension views and widgets](extension-views-and-widgets.md)). The list is the `QUESTIONS` constant in `community/personal/main.js`. The first question shows the first day Personal runs. After that there is one a day for the first seven days, then one a week. It shows once it has a place in [the limit](../today/asks-by-itself.md) on what asks by itself. A question shown today stays until it is answered. After an answer, nothing more is asked that day. A question put off with "Not now" comes back at the next turn. An answer is appended to the note titled "Memory" (in any case) as `## <heading>` followed by the answer, and a note titled "Memory" is made if none exists. The assistant reads that note, and the "Update Personal pages" workflow picks the change up on its next run. The questions and the answers are the same with AI on or off. After the twelfth answer nothing more is asked.
  - Only in a workspace with one member. In a shared workspace the memory note is shared, and the answers belong in the member's own "About me" setting, which extensions cannot reach yet, so no question shows there. The days still count there.
  - Encrypted notes: a memory note this device cannot open turns the answer down with "The memory note is locked on this device. Unlock it and try again." The text stays in the box.
  - The days and the answered questions are kept for the member per workspace, the same on each of their devices (`aquamarine.state`). A device that has not synced yet, such as one opened offline, asks nothing. A question answered on another device after this one showed it is turned down with "That question was already answered", and the row goes.
  - **Questions on the Personal tab:** in a workspace with one member, the side column shows the link "Answer 12 questions about you", with the number left, while any are unanswered, and nothing once all are. The link opens a page with all twelve questions, each a quiet heading over a borderless field (`ui.writingField`) that holds the text under its heading in the memory note, and "Open memory note" in the page's heading row once that note exists. A field saves a second after typing stops and when it loses focus, with no Save button: the text replaces what was under `## <heading>`, the section is added at the end when missing, and a cleared field takes the section out and counts the question as unanswered again. A first answer counts as that day's answer, so the tray asks nothing more that day. Saves to the memory note go one at a time. A locked memory note shows "The memory note is locked on this device." in place of the fields.

### While extended

Word count's widget shows "Loading" while the note body is still being fetched. Recipes and People show list, detail, edit and delete paths. Personal's "Update Personal pages" workflow starts every day at 07:00 and runs on a device ([workflows](../workflows.md), "Runs on a device" and "Set up by extensions"). An open app that is signed in, has synced and has "Use AI" on sends the notes changed since the last successful run, at most 40, and the model proposes changes with the note tools: a summary paragraph first on each page, source notes cited as `[[wikilinks]]`, no new note with a title already in use, no section cut to under half its length, and never a change to the note titled "memory". What a person is to the member goes to their People record's `close` through People's `update` tool, unless the member picked "No other extensions": then the run is not offered People's tools and skips this. Every change waits on "Ask" until the member changes the level in Workflows.

### Finishing

- **Word count:** after "Count every note" the widget shows "Every note: <n> words on <day of the count>" as its last line. The total is saved in the extension's settings for this workspace on this device. The daily goal, and each note's starting and latest count for the day, are saved in the same settings and start again each day. On a day that began under version 1.2.0, which counted Markdown signs too, the words already written that day stay in the total, and each note gets a new starting count.
- **Recipes:** a saved recipe appears in the list and in the `%` picker. The list is a grid of cards, each with the recipe's photo, name and total time; a recipe with no photo shows an icon in its place. "Search recipes" above it works as in People, with sort, "Tag" and "Time" menus from ten recipes. A card has "Edit" and "Delete recipe" in the menu that a right click or a long press opens. A recipe's page shows the ingredients beside the method, or above it in a narrow pane. Up to ten ingredients are one list; more are grouped by kind. Under each step is a line with the ingredients it uses, separated by semicolons. An MCP client can import a recipe from the web. In the app, "New recipe" starts with an "Import from a web page" field: pasting a page's address and pressing Import (or Enter, while the recipe has no name) fills the form from the recipe data the page publishes (schema.org `Recipe`), for the person to check and save. Each ingredient goes to the first step that names it; the ones no step names go to the first step with ingredients. The photo is not imported. A page without recipe data, or one the server cannot reach, leaves the form as it was and says why above it. The server fetches the page and answers its JSON-LD (`aquamarine.web.read` with `as: "jsonld"`, `POST /api/v1/web/read`), Recipes finds the recipe in it on the device, and the server keeps nothing of it.
- **People:** a saved person appears in the list and the `@` picker. The search box, "Search people", shows from the first person, and the list follows as you type. A search finds archived people too, marked "Archived". The sort, "Show" and "Tag" menus appear from ten people, or while one of them is in use. A search or filter that matches nothing leaves "Nothing matches “<search>”", or "Nothing matches these filters" with "Clear filters". "Coming up" and "Get in touch" show three rows each, with "Show all <n>" under them when there are more. "Everyone" lists each person once by name, favorites first with a star, 50 at a time. A row shows the person's job and company, or what they are to you when neither is set, and "Talked 21 days ago" at the right when a talk is logged. The Overview tab has the box for logging, "Add a note for next time" (or the note itself, once written), "Latest" with the three newest entries dated up to today, the notes and "Linked from" in the main column, and "Reach", "About" and "People they know" beside them; in a narrow pane "Reach" comes first. With nothing recorded beside them, the page reads "No details yet". "Linked from" is left out while nothing links the person. "About" lists the person's other names. The edit form adds them under "Other names" (in "Add details" while there are none), one a row, with "Add a name" until there are 20, each of at most 120 characters; empty ones, repeats and the person's own name are dropped on save, whatever their case and spacing. Names that were not changed in the form are not sent, so those another device added stay. The search box and the `@` picker find a person by any of them. A birthday creates or moves one yearly calendar event. Under "How you met", the edit form has "What they are to you", "Since" and "About the two of you". When the first is filled, "About" on the person's Overview tab shows it with the Markdown summary, and the list's "Show" menu finds them under "Close to you". "Since" takes a year, a year and month, or a full date; another value, or a "Since" or summary without "What they are to you", keeps the form open with an error. Clearing "What they are to you" and the other two removes the block. The Overview tab ends with "From your notes", what notes say about the person ([facts](../ai/facts.md#the-list)), and so does the side column of an organisation or place.
- **Subscriptions:** "Search subscriptions" looks in the names, categories, notes and websites. A search shows only the matching rows, by name, with "Paused" on a paused one, and leaves out the totals, the "Date" and "Category" switch and the groups until it is cleared. The "Cancel or keep <name>?" task is due the chosen number of days before the renewal, or today if that day has passed when the task is made. The due date is set again only when the renewal or the reminder setting changes, so a date the user gives the task stays until then, and an unanswered task becomes overdue. The task's notes follow the price and the renewal date, and anything the user wrote there stays.
- **Personal:** the tab shows, from the top: the status line; a line "Move <n> old pages into notes" with "Move" while version 1 pages or a briefing remain, and "<n> old relationships to copy into People" with "Show"; the first paragraph of the newest note titled "memory" (case and spaces ignored), which opens it; the sections Themes, Years and Projects with the notes tagged `personal` whose frontmatter `category` is `theme`, `year` or `project` (case ignored), years newest first and the others by title; and the side column below. A row shows the title, the updated date and the note's first paragraph after the frontmatter and any heading, without Markdown or link syntax, clamped to 3 lines, or in full on e-ink. Rows show their titles at once and fill in each paragraph when the note's body reaches the device; a locked note shows no paragraph, and a compact pane shows titles only. "Search personal notes", under the title while any note is tagged, looks in the titles and first paragraphs; a search shows only the matching rows under their headings, without the memory note's paragraph, the "Move" line and the side column. "Move" turns each page into a note with that frontmatter, the summary as the first paragraph, the body, an "About" list of its record links and a "Sources" list of `[[note title]]` links, and adds each briefing to the end of the memory note (or makes one, once). A record is deleted only after its note saves; a note already there with the same title and exactly the text "Move" would write counts as saved, and a record that could not be moved stays and the line counts it. "Show" lists each old relationship's person, what they are to you, since when and its summary, to copy by hand into the person's "What they are to you", with "Remove" to delete it and "Undo" in its toast. Where notes are end-to-end encrypted and the relationships are not, the server would not take the relationship back, so "Remove" first checks that the relationship can be written. When it can't, "Remove" deletes nothing and says "Not removed, because it could not be put back:" with the server's reason.
- **Personal's side column:** "People close to you" lists each person People marks as close, with their initials, name and what they are to you, each opening their page; with none, or with People out of reach, the block is left out. "Daily update" has a switch in its heading row, from `aquamarine.workflows.status`. Not set up, the switch is off and turning it on asks "Turn on the daily update?" with what is sent and that each update can be undone, then sets it up (`workflows.ensure`). Paused, the switch is off and turning it on resumes it with no question. On, turning it off pauses it (`workflows.pause`). Under the heading, at most one muted line: running "Updating now.", due on a device "Runs the next time the app is open.", failed "Last update failed: <reason>.", stopped "The last update was stopped.", done with changes "Changed <n> pages <relative time>." with "Undo" while undoable and "Show changes", done otherwise "Last run <relative time>". "<n> changes waiting" is added while changes wait. With Use AI off the block reads "Needs AI, which is off." with "Open Settings" in place of the switch. "Update now" sits in the page's menu. When the status cannot be read, such as offline, the block is left out.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Extension off | The tab says "This tab's extension is off." A widget pane says "Word count is off", with the extension's own name, and "Turn it on". | Turning it on draws it again. |
| Encrypted workspace | Notes are sealed. Word count and Personal read them decrypted on the device, and a note Personal makes is sealed on the device. Personal's pages are notes, so they follow the workspace's note encryption, where its old records could be encrypted collection by collection. | People and Recipes collections can be encrypted separately. |
| Notes encrypted and collection plain | Recipes needs no note scope, so it saves as usual. Personal reads notes, so its extension row asks to encrypt its old `pages`, `relationships` and `briefing` collections. "Move" and "Remove" still delete their records, since the server refuses only writes, but Undo after "Remove" fails. | No effect. |
| Member | Cannot turn extensions on. | Can use ones an admin turned on. Not confirmed: whether another member's turned-on state shows. |
| AI off | "Turn on" fails and the workflow does not run. | Turning AI on lets a due run start the next time the app checks. |
| Encrypted workspace, the update | The run gets `notes_create` and `notes_append` only, and sees only the notes the app sent. A device seals what it writes. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm. A form stays open. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | Unsaved form text is lost. | A save in flight continues. |
| Switch workspace | The extensions stop. | A run of the update already started continues on the server. |
| Window hidden or closed | Unsaved text is lost. | A due update waits for the next open app; its claim lapses after 10 minutes. |
| Server unreachable | Saves fail with an error shown in the tab. | Same. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Encrypted records cannot be opened or saved. | Same. |
| Changed elsewhere | The tab renders again when its records change. | A form keeps the text typed. |
| Deleted elsewhere | The tab shows its not-found message. | A save fails. |
| Input changes | No effect. | No effect. |

The person is left on the tab or the record.

## Interactions with other systems

**Permissions.** Word count needs `read:notes`. Personal needs `read:notes` and `write:notes`. Its enable prompt asks "What can Personal reach in your other extensions?" with three options, each with what it allows and what it can't do:

- "No other extensions": "Personal reads and writes only your notes." and "It can't see or change People, so what people are to you is not kept up to date."
- "People only", the default, adds `read:extensions:people` and `write:extensions:people`: "Personal can read and update what people are to you in People." and "It can't see any other extension's records."
- "All extensions" adds `read:extensions` and `write:extensions`: "Personal can read and change every extension's records, such as Recipes, not only People." and "Nothing is kept from it, so any extension's records can end up in your Personal pages."

The pick limits the "Update Personal pages" runs, which get only the tools of the extensions it reaches. Settings, Extensions shows the pick as a button on Personal's row, which changes it ([manage extensions](manage-extensions.md)). Personal 2.0.1 had `read:extensions` and `write:extensions` without asking; updating to 2.0.2 lists them as removed and the People scopes as added. People needs `write:tasks`, `read:calendar`, `write:calendar` and, from 2.6.3, `read:workspace`, for the workspace's currency: a person's Money tab shows amounts in it ("They owe you A$17.50"), labels each field of the form ("Who owes", "Amount (AUD)", "What for", "Split with"), and shows "How to split" only once someone else is picked. Recipes needs none. Registering them needs an owner or admin.

**Encryption.** Records of an encrypted collection are sealed on the device. While notes are end-to-end encrypted, Word count cannot use task or calendar calls, and the extension row says to encrypt any plain collection it declares.

**Offline and sync.** Record saves made offline queue on the device and are sent once the server answers ([extension records](extension-records.md)). People's hangout events and "Add a task" reminders, Subscriptions' renewal reminders, and Personal's tray answers and new pages queue the same way. A birthday change queues for a person whose events this device has listed since the app opened; for anyone else the save shows "Saved, but your calendar could not be updated." Photos and other files still need the server.

**Other devices and members.** Records are shared with the workspace. Each device runs its own copy of the extension code, and each member's "Update Personal pages" workflow is their own. One device claims each due run, and another device skips it.

**History and undo.** Deleting offers Undo in the status line where the tab uses one. Not confirmed for each extension's every delete.

**Containers.** Per workspace.

**Archived and locked state.** People can archive a person, with Undo. The list leaves archived people out until a search or "Show" asks for them, or everyone is archived. A locked record shows as not available.

**Workspace folder.** None. They come from the server's index.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** Recipes and People declare MCP tools. A client that is signed in with a token for `read:extensions` or `write:extensions` sees tools such as `recipes_list`. Personal declares none: an outside client reads its pages with `notes_list` (query "personal") and `notes_get`, the memory note with `notes_get`, and what a person is to you with People's tools. People's `update` tool tells the assistant to write what a person is to you in `close`, with `kind`, `since` and a Markdown `summary`. An assistant's proposal to add an extension record is sealed on the device when the collection is encrypted. Personal's update is a workflow, so its runs and proposed changes show in Workflows.

**Notifications and webhooks.** None.

**Preferences.** Word count's widget has no setting. Personal keeps no setting: the level and the time of its update are the member's, in Workflows.

## Edge cases

- Word count's total, daily goal and day counts are saved per workspace on this device. Signing out removes them. A note's words count toward "Today" only while the widget shows that note, so words written in a note the widget did not show are not counted.
- A recipe or person name on a note pill follows a rename in the extension.
- People's birthday event and Recipes' MCP import are described in the extension's own tab and MCP tool descriptions.
- Personal shows the memory note in a workspace with several members too, where the assistant does not read it; the SDK does not tell an extension how many members a workspace has.
- A note tagged `personal` with no `category`, or another one, shows in no section.

## Open questions and verification

- Not confirmed: that another member's turned-on state is visible to an admin.
- Extension versions change when an extension updates; `community/index.json` is the source.
- Kept tests for Word count's goals in `clients/app/test/extensions/word_count.test.ts`: "shows a note's progress to its word_goal and today's added words against the daily goal, starting again the next day", "counts words as the note's footer does, in the widget and over every note", "keeps the words written today when the day started under version 1.2.0, which counted Markdown signs too". Studio's are listed in [studio](studio.md).
- Kept tests in `clients/app/test/extensions.test.tsx`: "installs the sample word-count extension from the index and runs it", "registers the recipes extension's collections, saves through its token, and lays a recipe out as a table", "groups a recipe's ingredients by category and filters and sorts the recipe list", "keeps the people extension's log with each person and turns a date into a task", "saves what a person is to you from the edit form, shows it on their overview and lists them under Close to you", "lists the notes tagged personal by category under the memory note's first paragraph, filling paragraphs in after the titles", "shows an empty Personal index as one line under the status line and New page, even when its old records cannot load", "makes a new Personal page as an encrypted note with its frontmatter when notes are encrypted", "moves Personal's old pages and briefing into notes, keeps a record whose delete failed without copying it twice, and lists relationships to copy by hand", "shows how the Update Personal pages workflow stands on the index, and turns it on, resumes it and runs it on this device", "asks what Personal may reach when it is enabled, gives its token and workflow those scopes, and changes them from Settings", "gives Personal's token on another device the scopes of an answer changed elsewhere", "limits Personal to People when it updates from the version that reached every extension", "encrypts a record the assistant proposed for an encrypted collection when it is accepted", "links a recipe from a person's timeline and credits a person on a recipe, naming each only in the app", "puts an extension's yearly event on the calendar and lets it change only its own". Contract case `extensions/community-index` in `crates/aquamarine-contract/tests/cases/extensions.rs`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
