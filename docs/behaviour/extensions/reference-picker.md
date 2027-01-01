# Reference picker

## Summary

The reference picker is the list that opens in a note while the person types a one-character prefix such as "@" or "%", or a keyword and a colon such as "people:". It lists records of the extension that claims the prefix. Choosing one inserts a reference: a pill that shows the record's current name and opens the record. The same picker opens on "[[" and lists notes, to insert a [[wikilink]] ([references and mentions](../notes/references-and-mentions.md) and [links and backlinks](../notes/links-and-backlinks.md) own that).

An extension claims a prefix in its manifest `references` list. Each claim names a prefix (one of `@ % & ^ ~ $ !`), an optional keyword (2 to 20 lowercase letters, by default the collection name made singular), an optional icon, the collection, the fields shown as title and subtitle, and the tab that opens a record. The community extensions claim "@" (People), "%" (Recipes) and "~" (Personal, keyword "about"). The picker works in the note editor in every mode, in the desktop app and the web app. It works only for extensions that are turned on ([manage extensions](manage-extensions.md)).

## The simple case

In a note, the person types "@An". After a short pause a list opens under the cursor with the People records that match, such as "Anna" with her nickname as a subtitle. They press Enter. The text "@An" is replaced by a pill reading "Anna" with the People icon, followed by a space. In the note's Markdown it is `[@Anna](aquamarine:people/<record id>)`. Clicking the pill opens Anna in the People tab.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Choosing: prefix typed, several claims
    Closed --> Listing: prefix typed, one claim
    Choosing --> Listing: extension chosen
    Listing --> Listing: more characters typed
    Listing --> Closed: Enter, Tab or click on a row (commit)
    Listing --> Dismissed: Escape (discard)
    Choosing --> Dismissed: Escape (discard)
    Listing --> Closed: text no longer matches a prefix (discard)
    Dismissed --> Closed: cursor moves elsewhere
```

### Starting

The list opens when the text before the cursor, at the start of a line or after a space or an opening bracket, is a prefix or "<keyword>:" followed by up to 40 characters of a name. A prefix typed alone follows the rule of `/` in the [page editor](../notes/page-editor.md): it shows the faint hint "Tab to link" after it, Tab opens the list with nothing typed, and Esc or any other key leaves it as text. No prefix is read in a code block, a code span or a link, or after a letter, digit, `/` or another prefix, so "a@b.com", "C++" and "x/@y" stay text. Touch screens show no hint; the list opens once a name is begun, or from the insert list's "Link to" rows. It opens below the cursor.

Two prefixes belong to the app. `@` lists, in one list, the records of every extension that claims `@` (People), the workspace's [agents](../settings/members.md#agents), the notes whose title matches, and open tasks, people first, then agents, notes and tasks, each row with its kind's icon. An agent's row has the bot icon and reads "Agent" under its name. The 8 rows are shared out in turn between the kinds. A note is inserted as a [[wikilink]] (or a Markdown link, under the link setting), a task as a reference like `task:` inserts, and a person as before. Picking an agent makes a task assigned to it, titled with the line's text before the `@` (after any list marker or checkbox), or "Task for <name>" when there is none, and records the note as the task's source. Once the server has the task, that text and the `@` name are replaced with a reference to the task, unless they were changed in the meantime. Offline the task waits in the queue and the text stays as typed. `+` lists projects and inserts a project reference; its pill shows the project's name with the folder icon. `+` is not one of the characters an extension may claim.

Three layouts were compared for `@`: asking first which kind of record, as the list does for a prefix that several extensions claim; one list with a heading over each kind (Notion); and one list with the kind shown by each row's icon (Slack, Linear). The last was picked. A mention is usually a name the person already knows, so one list finds it in one step, and the icons tell the kinds apart without headings taking rows. With no match `@` reads "Nothing matches “<words>”". Matches come 120 ms after the last key. While it waits it reads "Searching". With no matches it reads "No <extension name> match", and with nothing typed yet "Type a name".

When several extensions claim the same prefix, the list first reads "Several kinds of record use <prefix>. Which one?" with one row for each extension name. Choosing a row shows that extension's records.

The app also keeps the keywords "note:", "task:" and "event:" for its own notes, tasks and events. An extension that uses the same keyword is offered alongside them. Words that start links, such as "https", cannot be keywords.

The record field in an extension's form (`ui.recordPicker`) and the "Linked" field of tasks and calendar events list the same extension records, then the notes, tasks, events, projects and routines on this device whose name matches, at most 8 in all. A form's field can name the kinds it takes (`kinds`), and then lists only those: Project on a goal lists projects, and "Shared with" on a subscription lists people. An app of version 0.1.11 or older lists every kind there, and the save says beside the field when another kind was chosen. Archived projects and routines are not offered. A chip shows the current name with the kind's icon. Opening a linked project shows its task list, and opening a linked routine shows the routine's page. A note's local graph draws a linked project or routine as a record.

### Ending at once

Moving the cursor away, deleting the typed text, or typing a character that cannot be part of the name closes the list and leaves the text as typed.

### Becoming extended

Arrow Up and Arrow Down move through the rows and wrap. Enter or Tab inserts the highlighted row. For a bare keyword such as "note:" with no name typed, Enter and Tab stay with the text, because those words also start ordinary sentences. They insert only after a name is begun or the person moved with the arrow keys.

### While extended

Each key typed searches the extension's records again. The search reads as the extension, so an encrypted collection is searched on the device. The list shows at most 8 records. A search that fails shows no rows.

### Finishing

Enter, Tab or a click on a row replaces the typed prefix and name with the reference and a trailing space, and puts the cursor after it. The reference stores the record's name as saved, with the prefix, and the address `aquamarine:<extension>/<record id>`.

The pill shows the record's current name, so a rename shows in every note. Until the name loads it shows the saved label. When the record cannot be read (the extension is off, the record is gone, or its key is locked), the pill reads "Not available" and its tooltip says "<saved label> cannot be read right now". Clicking a pill opens the record in the extension's tab. When the extension is off, a note reads "Turn on <name> under Settings, Extensions to open this." When it is not installed, "This links to the <extension> extension, which is not installed."

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Prefix or keyword | Either opens the same list. The keyword is not case sensitive. A prefix alone waits for Tab. | Typing more of the name filters. |
| `@` or `+` | `@`: people, notes and tasks in one list. `+`: projects. | Typing more of the name filters every kind. |
| Several extensions claim the prefix | A first list asks which one. | Escape closes it. |
| Claim with an icon | The pill and rows show the icon in place of the prefix. | No effect. |
| Encrypted collection | Records are searched on the device. | No effect. |
| Extension off | No list opens, and existing pills read "Not available". | Turning it on draws the names again. |
| Narrow window | Same. The list is kept inside the window's width. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the list and keeps the text. The list does not reopen at that spot until the cursor moves elsewhere. | Same. |
| Click outside | The list closes when the cursor leaves the typed text. | Same. |
| Navigate away | The list closes. The note keeps the typed text. | Same. |
| Switch workspace | The editor closes. | Same. |
| Window hidden or closed | The note saves as it does for any typing ([page editor](../notes/page-editor.md)). | Same. |
| Server unreachable | A search that needs the server shows no rows. | Same. |
| Signed out | Extensions stop and no list opens. | Same. |
| Key unavailable | An encrypted collection gives no rows. | Same. |
| Changed elsewhere | The next search reads the new records. | A list on screen is not refreshed. |
| Deleted elsewhere | A row for a deleted record may show until the next search. Inserting it makes a pill that reads "Not available". | Same. |
| Input changes | A click or tap on a row inserts it. Not confirmed for a pointer cancel. | Same. |

The person is left in the note with the typed text, or with the pill inserted.

## Interactions with other systems

**Permissions.** The picker reads records as the extension, with its own token. No scope is needed.

**Encryption.** An encrypted collection is searched and opened on the device. The note stores only the extension id and the record id, never the record's name or content, in the reference address. For a plain note linking an encrypted record, the saved label carries the kind of record and not its name.

**Offline and sync.** Search reads the extension's records from the server. Not confirmed whether it works offline.

**Other devices and members.** A reference shows on every device and for every member. A member without the extension turned on on that device sees "Not available".

**History and undo.** Inserting is one edit and undoes with the editor's undo.

**Containers.** None.

**Archived and locked state.** A locked record gives "Not available".

**Workspace folder.** The note file holds the Markdown link `[@Anna](aquamarine:people/<record id>)`.

**Publishing.** Not confirmed how a published page shows an extension reference.

**Extensions.** Owned here, with the `references` and `links` manifest keys. `links` lists which records link a note, task, event or record. Extension tabs list them under "Linked from".

**AI and MCP.** Note suggestions can link names the AI finds to People and Recipes records, and offer to add a missing person.

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- Each extension claims a prefix once. A manifest that claims one prefix twice is refused.
- A rename in the extension shows in every note without editing the notes.
- The label stored in the note keeps the prefix, so "@Anna" stays "@Anna" for an extension without an icon.

## Open questions and verification

- Not confirmed: whether the search works while the server is unreachable.
- Not confirmed: how a published page shows an extension reference.
- Kept tests in `clients/app/test/editor.test.ts`: "shows Tab to link after a record trigger …" (a table of places, code, links and addresses among them). In `clients/app/test/extensions.test.tsx`: "lists people, notes and tasks after @ and projects after +, opening on Tab or a name, and never in code or mid-word", "inserts the record picked after @, people: or task: and shows it as a pill with the claim's icon", "refuses a reference claim the editor could not offer", "shows a reference whose record cannot be read as not available", "saves the kind of record, not its name, when a plain note links an encrypted record", "lists the notes, tasks, events and records that link a record in the extension's view without the extension reading them", "finds mentions in encrypted bodies on this device and never sends which records a note refers to", "offers projects and routines in the record picker, names them and opens their screens".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
