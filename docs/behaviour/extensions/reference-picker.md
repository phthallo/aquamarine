# Reference picker

## Summary

In the note editor, typing a prefix an extension claims (such as "@" for people or "%" for recipes) or a keyword ("people:", "task:") opens a list of records to refer to. Choosing one inserts a link `[@Anna](aquamarine:people/<id>)` that shows as a pill with the extension's icon. This document covers the list in the note editor; the same suggestions feed the "Link people, notes, tasks or other records" field on tasks and events. How references are kept and searched belongs to [references and mentions](../notes/references-and-mentions.md).

## The simple case

The user types "@An" in a note. A list under the cursor shows "Anna" and "Anders" with their nicknames. They press Down, Enter. The text "@An" becomes a pill "@Anna". Clicking the pill opens Anna in People.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Typing
    Typing --> Open: prefix or keyword typed after space or bracket
    Open --> ChooseKind: several extensions claim the prefix
    ChooseKind --> Open: kind chosen
    Open --> Typing: Escape (dismissed at this position)
    Open --> Typing: Enter, Tab or click (record inserted)
    Open --> Typing: text no longer a trigger
```

### Starting

The list opens when the text before the cursor ends with a claimed prefix, or a keyword and a colon, at the start of the text or after a space or "(" and followed by up to 40 characters with no space or bracket. Built-in claims cover notes, tasks and events. An extension's claim needs a prefix from `@ % & ^ ~ $ !` and optionally a keyword.

### Ending at once

Escape closes the list and keeps it closed until the person types elsewhere. Moving the cursor away closes it.

### Becoming extended

Searching starts 120 ms after typing stops. The list shows "Searching", then results, "Type a name" for an empty query, or "No <extension> match".

### While extended

When several extensions claim the same prefix the list first reads "Several kinds of record use <prefix>. Which one?" and names each. Up and Down move and wrap; the mouse also selects. A bare keyword such as "task:" leaves Enter and Tab to the text until a name is begun or the arrows were used. Searches return at most 8 records.

### Finishing

Enter, Tab or a click inserts the Markdown link at the typed trigger, replacing it. The pill shows the saved label at once, then the record's current name; if the record cannot be read it shows "<saved> cannot be read right now". Clicking the pill opens the record in the view the claim names; if the extension is off, a note says "Turn on <name> under Settings, Extensions to open this."; if it is not installed, "This links to the <id> extension, which is not installed."

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Prefix | Opens on the character. | No effect. |
| Keyword | Opens on "word:" (case ignored). | No effect. |
| Extension off | Its claims are not offered. | No effect. |
| Source mode | Not confirmed. | Not confirmed. |
| Narrow window | Same. | No effect. |
| Encrypted collection | Searched on the device. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Dismisses at this position. | Same. |
| Click outside | List closes (mouse-down on the list is ignored by the editor). | Same. |
| Navigate away | List closes. | Same. |
| Switch workspace | Closes. | Same. |
| Window hidden or closed | Closes. | Same. |
| Server unreachable | Results fail and show none. | Same. |
| Signed out | Closes. | Same. |
| Key unavailable | Records that cannot be read are not offered. Not confirmed. | Same. |
| Changed elsewhere | Results are from the last search. | Same. |
| Deleted elsewhere | Existing pills read "cannot be read right now". | Same. |
| Input changes | A newer search replaces an older one. | Same. |

## Interactions with other systems

**Permissions.** Needs the extension on in this workspace.

**Encryption.** A plain note that links an encrypted record stores the kind of record, not its name ([encrypt a collection](../encryption/encrypt-a-collection.md)).

**Offline and sync.** Searches are calls to the server for plain collections.

**Other devices and members.** Another member without the extension sees the link text.

**History and undo.** Normal editor undo.

**Containers.** Per workspace.

**Archived and locked state.** Unreadable records show as not readable ([locked records](../encryption/locked-records.md)).

**Workspace folder.** The link is stored in the note's Markdown.

**Publishing.** Not confirmed how a reference appears on a published page.

**Extensions.** Owned with [manage extensions](manage-extensions.md): claims must be valid.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- A title with brackets or line breaks is escaped or flattened when inserted.
- The record field on tasks and events searches the same claims, with 150 ms delay.

## Open questions and verification

- Whether the picker opens in source mode: Not confirmed.
- Kept test (`clients/app/test/extensions.test.tsx`): "inserts the record picked after @, people: or task: and shows it as a pill with the claim's icon".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
