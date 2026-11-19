# Page editor

## Summary

The page editor shows one note in a tab, a pane widget or the new-note screen. It has three modes: read, edit (a rich text editor) and source (the Markdown text). In edit and source mode it saves by itself. The title is a field above the text. Properties (tags, category, date and any other frontmatter) show above the text and are covered by [page properties](page-properties.md).

The editor owns every interaction with a note that is open: mode, title edits, the save state, autosave and what happens when the note changes elsewhere. Creating a note is in [create a page](create-a-page.md). Links inside the text are in [links and backlinks](links-and-backlinks.md).

## The simple case

The user opens the note "Weekly review". It shows in read mode. They press Ctrl+E; the editor switches to edit mode with the cursor in the text. They type a sentence. The footer reads "Editing", then 800 ms after the last key it reads "Saving" and then "Saved". They press Ctrl+E again and the note is back in read mode with the new sentence.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Read
    Read --> Edit: Ctrl+E, Edit button, or click in a new note
    Edit --> Source: Ctrl+E
    Source --> Read: Ctrl+E
    Edit --> Editing: first change
    Source --> Editing: first change
    Editing --> Saving: 800 ms without a change, Ctrl+S, mode change, leaving
    Saving --> Saved: write applied on this device
    Saving --> NotSaved: write refused
    Saved --> Editing: next change
```

### Starting

- **Opening a note.** The note opens in read mode. If this device has only the note's title, the body loads first and the text area shows "Loading". A note that was deleted shows "This page was deleted."
- **Changing mode.** Ctrl+E cycles read, edit and source. The toolbar buttons do the same and the palette has a command for each. Ctrl+S saves now.
- **Edit mode.** The rich text editor shows headings, lists, task lists, quotes, code, bold, italic, strike and highlight as formatted text. Tables, HTML blocks and callouts show as raw blocks that are written back exactly as they were. A formatting toolbar offers bold, italic, strike, code, three heading levels, bullet, numbered and task lists, quote and link. A link opens a small form for the address.
- **Source mode.** The Markdown text, including the frontmatter, in a code editor. The same formatting buttons wrap or prefix the selection with Markdown.
- **The footer** shows the save state, and word and character counts.
- **Title.** The title field above the text is edited in place in edit and source mode. In read mode the title is plain text.

### Ending at once

- Opening a note and leaving it without typing changes nothing and sends nothing.
- Switching from edit to source and on to read without typing leaves the body exactly as it was. The editor does not rewrite text it did not change: untouched blocks are written back byte for byte, and only an edited block is rewritten.
- A new note that is left blank and never typed in is discarded ([create a page](create-a-page.md)).

### Becoming extended

The first change to the text or the title makes the editor dirty. The footer reads "Editing". Nothing is sent yet, and the note on other screens still shows the previous text.

### While extended

- Each change restarts the 800 ms autosave timer.
- Typing in the title or the text does not move the tree row or change other tabs until the save.
- A note in another tab or pane that shows the same page updates after the save.
- Properties are edited in the same body. A change to a property field is a change to the text and is saved with it.
- While the user is typing, a change that arrives from the server for this note is not applied to the editor ([records and sync](../foundations/records-and-sync.md)). See Open questions.

### Finishing

**Saving.** After 800 ms without a change, on Ctrl+S, on a mode change, and when the user leaves the screen, the editor saves. The footer reads "Saving", then "Saved". The title and the body are sent as one page write ([records and sync](../foundations/records-and-sync.md)). If the body on the server changed since this device read it, the server's body becomes a conflict copy and this device's body stays on the original ([records and sync](../foundations/records-and-sync.md#finishing)).

**Refused.** If the server refuses the write, the footer reads "Not saved", an error note shows the reason, and the page goes back to the server's version after the next refresh. The typed text is not kept.

**Leaving.** Leaving the screen saves first ([navigation](../foundations/navigation.md#finishing)). If the window unloads while a change is still on its timer, the change is saved on this device as the window closes and sent next time.

**Locked notes.** In an encrypted workspace, a note this device cannot open shows a message in place of the text, and edit and source mode are not available.

> Technical note: the editor saves with `updatePage` carrying title and body. The conflict check uses the `updated_at` the editor last read as `base`, and it is renewed after each accepted page write.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Read, edit or source mode | Decides what keys do. | Ctrl+E saves, then changes mode. |
| Ctrl+S | Saves at once. | Saves at once. |
| New note | Starts in edit mode with the title field focused. | The first typing creates the note. |
| Encrypted workspace, key on this device | Same for the user. Title and body are sealed together. | No effect. |
| Encrypted workspace, note locked | Message instead of text. | Not applicable. |
| Pane widget | Shows the note in read mode with "Open". | Not applicable. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |
| Published note | Same. | After the save, the note shows "Changes not published". |
| Archived note | Opens and can be edited. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes an open link form or picker. Otherwise no effect. | Same. The text is not discarded. |
| Click outside | No effect. | No effect. The autosave timer keeps running. |
| Navigate away | The screen closes with nothing to save. | The editor saves first, then the screen closes. |
| Switch workspace | The editor closes. | The change on its timer is lost, and a queued save is lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). Not confirmed for the change on its timer. |
| Window hidden or closed | No effect. | A change on its timer is saved on this device as the window unloads, and sent when the app next runs. |
| Server unreachable | No effect. | The save works on this device, the state reads "Saved", and the write waits in the outbox. |
| Signed out | The editor is gone. | The change and the queued save are lost. |
| Key unavailable | Edit and source mode are not offered. | A save the server refuses reverts the page and shows an error note. |
| Changed elsewhere | The editor shows the new text. | The text typed here stays. See Open questions. |
| Deleted elsewhere | The editor shows "This page was deleted." | The typed text is lost. Not confirmed whether the save is attempted. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the same note in the same mode, or on the screen they went to, and the text is either saved or lost as the row says.

## Interactions with other systems

**Permissions.** Any member can edit any page. A token scope applies to API clients only.

**Encryption.** Title and body are sealed together, so a title change sends the body too. See [locked records](../encryption/locked-records.md) and the [privacy model](../../privacy-model.md).

**Offline and sync.** Edits are saved on this device and queued. Conflict check only applies to body edits ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** They see the saved text within 30 seconds. Two people editing at once get a conflict copy when the second save arrives after the server's body has changed.

**History and undo.** Undo and redo work inside the open editor until the user leaves. There is no page history afterwards.

**Containers.** The editor does not move the page.

**Archived and locked state.** Archived notes open and can be edited. Locked notes are read-only with a message.

**Workspace folder.** On the desktop app the file is rewritten after the next sync, and a file edited on disk becomes a write ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** Saving makes a published note show "Changes not published" ([publishing](publishing.md)).

**Extensions.** Extensions that read pages see the new text after the save.

**AI and MCP.** The AI and MCP clients can read and change the same body. Their changes arrive through the feed.

**Notifications and webhooks.** An accepted save fires the `page.updated` webhook.

**Preferences.** None change the editor's behaviour. Not confirmed for the theme's editor font.

## Edge cases

- **Leaving a note with both title and body unchanged** sends nothing.
- **An empty title** is saved as an empty title and shown as "Untitled" in lists.
- **Titles over 200 characters** are refused by the server after the save; the field does not limit them.
- **Pasting** keeps plain text and links; other formatting is dropped. Not confirmed for all content.
- **Source mode** keeps Obsidian syntax, link definitions and line breaks exactly.
- **A property edited in the fields and in source mode** at the same time: the last change wins.

## Open questions and verification

- **Looks like a bug: a rename from the tree is lost under an open editor.** While the user is typing, the editor does not apply a title change that arrived from elsewhere, and its next save sends its own old title. See [rename a page](rename-a-page.md).
- **Looks like a bug: a locked note still offers a title field.** `clients/app/src/screens/pages.tsx`, as noted in [rename a page](rename-a-page.md).
- Whether a change from another device is applied to an editor that is not dirty, and how, is not confirmed.
- The editor font and spell check are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "passes a page through edit mode into source mode unchanged and unsaved"; "keeps an edit still on its timer when the window unloads". `clients/app/test/editor.test.ts`: "writes an untouched page back byte for byte"; "rewrites only the edited block"; "keeps Obsidian syntax and line breaks in an edited paragraph"; "reads ==highlights== as formatting and writes them back"; "puts back link definitions when the block before them is rewritten"; "shows tables, HTML blocks and callouts as raw blocks"; "keeps a heading and its paragraph together when the heading is rewritten"; "separates a rewritten paragraph from a list that followed it directly"; "turns a plain list into a task list and back"; "reads task items and writes them back after an edit"; "links the selection"; "does not escape callout or wikilink brackets in edited text"; "keeps a record reference as one unit written back as it was"; the "%s writes Markdown" and "%s again turns it off" tables; and the "source formatting" tests. `clients/app/test/markdown.test.js`: "renders callouts, highlights and task lists"; "removes script content"; "lists headings outside code fences". Store: `clients/app/test/store.test.js` "keeps a page body across list refreshes and feed updates" is listed in [records and sync](../foundations/records-and-sync.md).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
