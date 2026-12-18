# Page editor

## Summary

The page editor shows one note in a tab, a pane widget or the new-note screen. It has three modes: read, edit (a rich text editor) and source (the Markdown text). In edit and source mode it saves by itself. The title is a field above the text. Properties (tags, category, date and any other frontmatter) show above the text and are covered by [page properties](page-properties.md).

The editor owns every interaction with a note that is open: mode, title edits, the save state, autosave and what happens when the note changes elsewhere. Creating a note is in [create a page](create-a-page.md). Links inside the text are in [links and backlinks](links-and-backlinks.md).

## The simple case

The user opens the note "Weekly review". It opens in edit mode. They type a sentence. The toolbar's save state reads "Editing", then 800 ms after the last key it reads "Saving" and then "Saved". They press Ctrl+E twice (edit, source, read) and the note shows in read mode with the new sentence.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Edit: open a note
    Read --> Edit: Ctrl+E, Edit button, or "Empty note. Click to write."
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

- **Opening a note.** Every note opens in edit mode: from the tree, a link, a tab, the palette or the daily note button. If this device has only the note's title, the body loads first and the editor stays hidden until it arrives, so a failed load can never be typed over. A failed load shows its error with "Try again". A note that was deleted shows "This page was deleted." A locked note shows no editor (see Locked notes).
- **Changing mode.** The toolbar's "Read", "Edit" and "Source" buttons switch directly. On a phone the toolbar has neither these buttons nor the note's ··· menu: the top bar's More sheet shows the three buttons first, then "Note options", which opens the note's menu under More. Ctrl+E cycles read, edit, source and back to read, and the palette has a command for each mode except the current one ("Read mode", "Edit mode", "Markdown source"). Ctrl+S saves now.
- **Edit mode.** The rich text editor shows headings, lists, task lists, quotes, code, bold, italic, strike and highlight as formatted text, and callouts and column layouts as blocks that can be edited and moved. Callouts of any type that a published page shows as callouts are callouts here too, with the type and any `|metadata` written back as typed. A footnote reference `[^label]` shows raised with the number read mode gives it, and a definition `[^label]: text` as that number followed by its text, including the paragraphs indented under it; typing either turns it into one. A reference with no definition shows as the text `[^label]`, and a definition nothing refers to shows its label in grey. Tables are edited cell by cell. Tab and Shift+Tab move to the next and previous cell, and Tab in the last cell adds a row. Enter goes to the cell below, and in the last row it adds a row. "+ Row" under a table and "+" on its right (shown on hover; on touch screens only "+ Row", always shown) add a row or a column at the end. Right-clicking a cell offers "Delete row" (not for the header row) and "Delete column" (not for the last one). A table that was not changed is written back exactly as it was; a changed one is written with its columns padded to line up, keeping each column's alignment, and with `|` in a cell written as `\|`. A line break in a cell is written as a space. Only HTML blocks show as raw blocks, written back exactly as they were. Selecting text opens a floating toolbar above the selection, or below it when the room above, under the note's title and toolbar, is too small. It has bold, italic, strike, code, three heading levels, bullet, numbered and task lists, quote, callout, link and "Ask about this" (the last only when AI is on). Link opens a "Note or link" field that offers notes matching what is typed, then the typed text as an address when it looks like one ([links and backlinks](links-and-backlinks.md)). Holding Ctrl (Cmd on macOS) alone for 400 ms shows each button's shortcut.
- **Toolbar above the keyboard.** On a touch screen, while the editor has focus, a toolbar docks above the on-screen keyboard (or the bottom bar) in place of the floating one. On a phone it holds Undo, Task list, Indent, Outdent, `[[` (link to a note) and "More formatting", with "Hide keyboard" pinned at its right end; the row scrolls sideways under Hide keyboard when the window is too narrow. More opens a panel above the toolbar, the keyboard staying up, with Redo, Bold, Italic, Strikethrough, Heading, Link, Bulleted list, Insert, Align left, Align centre, Align right and, when AI is on, "Ask about this"; picking one closes it, as do More again, Esc, a tap in the note and typing. A wider touch screen shows all of these in the one row, with no More. Undo, Redo, Indent and Outdent are dimmed and do nothing when there is nothing to undo or redo, or the caret is not in a list item that can move. Hide keyboard takes focus from the editor, which keeps its selection. Every button is 44 px (48 px with the e-ink look).
- **Typing Markdown.** Typed Markdown turns into what it stands for as it is typed: `# ` a heading, `> ` a quote, `- `, `* ` or `+ ` a list, `1. ` a numbered list, `---`, `***` or `___` as the whole of a line outside lists, quotes and tables a divider (on the third character, with the caret on the now empty line after it; Backspace turns it back into the text; in a note without frontmatter, a divider on the first line is written `***` when a later line is `---`, so it is not read as frontmatter), `[ ] ` at the start of a list item a task, `**bold**` and the other marks once closed, and a closing `]]` makes `[[Target]]`, `[[Target|label]]` or `![[file]]` a link, a dangling one when no note has that title. Enter in a list item starts the next item of the same kind. A list marker typed at the start of that new, empty item (`- `, `- [ ] `, `* `, `1. `) is taken as its marker, not a list inside it: the text goes, and a different kind switches the item (bullet to task and back) or a bullet list to numbered and back. Tab nests an item and Shift+Tab takes it out a level. Enter on an empty item takes it out of the list, so a second Enter at the end of a list ends it and the next line is a plain paragraph; in a nested list it goes up one level. A list typed one item per line is written with no blank lines between items; a list that had blank lines between its items in the source keeps them.
- **Inserting.** A `/` typed at a line start or after a space shows the faint hint "Tab to insert" after it, except inside code and on touch screens. Tab opens the insert list at the caret. Typing after the slash filters it by the start of a word in a row's name (with no match the list reads "Nothing to insert by that name"), and arrows and Enter or Tab pick a row, which replaces the slash and what was typed after it. Esc, or any other key while the hint shows, leaves the slash as text, and that slash shows no hint again. "+ Insert" on the floating toolbar, and Insert on the toolbar docked above the keyboard on touch screens (under More on a phone), opens the same list at the caret. The list: Table (a three-by-three table with a header row, the caret in its first cell), Image (a file picker; on touch screens "Photo" and "Camera"), Divider, Code block, Callout and Task list, then a "Link to" group: Note `[[`, Mention `@`, Project `+`, Task `task:`, Event `event:` and each extension's reference trigger, shown at the row's end, which types the trigger and opens its picker ([reference picker](../extensions/reference-picker.md)). This is how a touch screen, which has no Tab key, opens the picker on `@` or `+` with no name typed yet.
- **Code colours.** A fenced code block whose language is one of Rust, TypeScript or JavaScript (`ts`, `tsx`, `js`, `jsx`), Python, Go, Ruby, shell (`sh`, `bash`, `zsh`), SQL, CSS, JSON, YAML, TOML or a C-like language (`c`, `cpp`, `java`, `cs`, `kotlin`, `swift`) shows keywords, strings, numbers and comments in colour in edit mode and read mode, and the same words on a published page, since one tokenizer in core marks all three. Other languages and fences with no language stay plain. Colours come from the theme's hues mixed a fifth of the way to the text colour, which keeps 4.5:1 on the code background in light, dark and every style preset; on e-ink, keywords are bold and the rest stays black. Source mode shows code as written. The text of the block never changes. A block replaces an empty line, or goes after the line the caret is in. In a table cell Table, Divider and Code block are left out, and Callout or Task list is left out where the caret already has one.
- **Block handles.** Pointing at a block shows a drag handle. Dragging it moves the block, a list item, or a whole column layout by its outer handle, and dropping a block at the edge of another makes a column layout. A layout's column boundary drags to resize the columns. Layouts are written as `%% col-start %%`, `%% col-break:40 %%` and `%% col-end %%` lines, which Obsidian's Advanced Multi Column plugin reads too.
- **Source mode.** The Markdown text, including the frontmatter, in a code editor, with the placeholder "Write in Markdown. [[Link]] notes, #tag lines, > [!note] callouts." It has no toolbar. A table's lines show in the monospace font, so its columns line up. The formatting keyboard shortcuts wrap or prefix the selection with Markdown, and `[[` and the reference prefixes open the same pickers as in edit mode.
- **Read mode.** The note drawn as HTML. It matches how a published page renders the same Markdown for footnotes, `%%` comments, wikilinks, highlights and callouts of any type; the differences are listed under Edge cases. A note with no text shows the button "Empty note. Click to write.", which switches to edit mode. A note with two or more headings shows its outline as links that scroll to each heading. Properties show above the text, and a note linked from other notes lists them under "Linked from". With "Work out sums" on, a line ending in "=" that edit mode answers shows its answer after the "=" here too ("3 * 12.50 = 37.5"); lines in code blocks are left as typed ([sums](sums.md)). The assistant's "Edited by the assistant" bar, which undoes an edit it already made, shows in edit and source mode only.
- **Writing mode.** The toolbar button "Writing mode", or Ctrl/Cmd+Shift+Enter, makes this note's pane fill the window and hides everything else. In read mode it first switches to edit mode. Escape or the "Leave writing mode" button ends it.
- **The footer** shows the word and character counts (a link counts by its label; embedded files and images, and marks with no letter or digit such as a list's `-`, count as no words) and, when other notes link here, "N backlinks". The save state ("Editing", "Saving", "Saved", "Not saved") and "Edited <time>" are on the toolbar above the text.
- **Attaching files.** Pasting or dropping one or more files into the editor, in edit or source mode, inserts `![[name]]` for an image (png, jpg, jpeg, gif, webp, svg, avif, bmp, by extension) or `[[name]]` for any other file. The link goes at the cursor or the drop point, followed by a space, at once, and the file uploads in the background. A pasted image with the browser's generic name (image.png) is named "Pasted image YYYYMMDDHHmmss.ext". Other names keep the file's name, with `\ / : * ? " < > | [ ] # ^` and control characters replaced by `-`, leading dots removed and at most 200 characters. Names are unique per workspace, ignoring case. A clash gets " 1", " 2" and so on before the extension ("photo 1.png"). If the server picked another name because another device took it meanwhile, the link in the note changes to the new name, also when the note is no longer open. A paste that holds text as well as files (cells from a spreadsheet, a paragraph from a word processor or a web page, which also put a picture of what was copied on the clipboard) pastes the text and adds no file. Files copied in a file manager, whose text is only their paths, and an image copied from a browser with only its address as text are added as files.
- **Upload status.** Only the note a file was added to shows its upload. In edit mode an embedded image shows a small spinner and "Uploading" beside its link while it goes up. If the upload fails, the embed gets a dashed red outline and "Not uploaded: <reason>" (for example "Files can be at most 25 MB", or "Can't reach the server. Try again when you're online." when there is no connection). One line under the note sums up: "Uploading <name>" or "Uploading N files", then "<name> not uploaded: <reason>" or "N files not uploaded" with "Try again" and "Discard". A file the server refuses as too large offers only "Discard". When the workspace's files would pass the workspace's limit (5 GB unless the server sets another), the reason reads "the workspace's files are at their 5 GB limit. Delete attachments to make room." and "Try again" stays, since deleting files makes room. The link stays in the note until Discard, which removes it.
- **Showing attachments.** Images show inline in the editor, the read mode and the Note widget, loaded from the server with the person's session. "Loading image" shows until the image has loaded. A pasted or dropped image shows in the editor as soon as its upload ends, in place of its link. `![[name|300]]` sets a width of 300 px. A link to a file that is not an image shows as a link with a file icon and its size ("report.pdf · 19 KB"), and clicking it in read mode or the Note widget, or Ctrl/Cmd+clicking it in edit mode, downloads the file and never makes a note of that name. A link is matched by file name only, ignoring any folder in it ("img/photo.png" finds "photo.png"), and ignoring case. More in [links and backlinks](links-and-backlinks.md).
- **Under the text,** set apart by space with no rule, the note lists its tasks under "Tasks" and their count, with an "Add task" button on the right. It also lists the projects and routines whose steps point at it, and the records of other extensions that link to it ([references and mentions](references-and-mentions.md)). With no tasks there is no heading: only a quiet "Add task" in line with the text.
- **Toolbar.** The toolbar is a row of its own above the title, whatever the title's length: the edited time on its left, the note's buttons on its right. In a compact tile the mode buttons and Writing mode move to a second row under it; on a phone the row has the edited time, Publish, Favorite and Writing mode, as More holds the mode buttons and the note's menu.
- **Title.** The title field above the text takes the full width and wraps onto more lines as it grows. It is edited in place in edit and source mode; in read mode, and on a locked note, it is read-only. Pasted line breaks become spaces. Pressing Enter in it moves to the text. A cleared title is saved as "Untitled".

### Ending at once

- Opening a note and leaving it without typing changes nothing and sends nothing.
- Switching from edit to source and on to read without typing leaves the body exactly as it was. The editor does not rewrite text it did not change: untouched blocks are written back byte for byte, and only an edited block is rewritten. Moving a block rewrites only where it stands, and a block keeps its own text as written.
- A new note that is left blank and never typed in is discarded ([create a page](create-a-page.md)).

### Becoming extended

The first change to the text or the title makes the editor dirty. The save state reads "Editing". Nothing is sent yet, and the note on other screens still shows the previous text.

### While extended

- Each change restarts the 800 ms autosave timer.
- Typing in the title or the text does not move the tree row or change other tabs until the save.
- A note in another tab or pane that shows the same page updates after the save.
- Properties are edited in the same body. A change to a property field is a change to the text and is saved with it.
- While the user is typing, a body that arrives from the server for this note is not applied to the editor, and the text typed here stays ([records and sync](../foundations/records-and-sync.md)). A title renamed elsewhere does show, unless the title field has an unsaved edit of its own.
- Typing `[[` opens a list of note titles and typing a reference prefix opens the matching record list ([links and backlinks](links-and-backlinks.md), [references and mentions](references-and-mentions.md)). Escape closes a list and leaves the typed text.
- Ending the title edit (leaving the field, or Enter) saves the title, then rewrites `[[Old title]]` to `[[New title]]` in the notes that linked to the old one, as the tree rename does ([rename a page](rename-a-page.md)). The links are not rewritten on each autosave, so a half-typed title never breaks them. A cleared title is saved as "Untitled" and rewrites nothing. In the open note's own text the links change in the editor and are saved with it.

### Finishing

**Saving.** After 800 ms without a change, on Ctrl+S, on a mode change, and when the user leaves the screen, the editor saves. The save state reads "Saving", then "Saved". The title and the body are sent as one page write, and only the parts that differ from the saved ones are included ([records and sync](../foundations/records-and-sync.md)). Ctrl+S with nothing to save shows the status note "Saved". If the body on the server changed since this device read it, the server's body becomes a conflict copy and this device's body stays on the original ([records and sync](../foundations/records-and-sync.md#finishing)). The note then shows "Conflict copy: Another device changed this note at the same time. Its version was kept as “<title>”." with an "Open conflict copy" button ([conflict copies](conflict-copies.md)). When the server's write meets another change to the note or its tags twice in a row, it writes nothing and answers 409 "The note or one of its tags changed meanwhile. Try again."; the write stays queued, the sync status shows that text with its Retry, and the next sync sends it again. No conflict copy is made.

**Refused.** If the server refuses the write, the save state reads "Not saved", an error note shows the reason, and the page goes back to the server's version after the next refresh. If this device has no key for an encrypted note, the edit is still saved on this device, encrypted to the device's own key, and the note shows "Not saved: waiting for this device's key" with Open settings until the key arrives and the edit is sent ([locked records](../encryption/locked-records.md)). Before anything is typed, "<reason> Open settings" shows above the text.

**Leaving.** Leaving the screen saves first ([navigation](../foundations/navigation.md#finishing)). If the window unloads while a change is still on its timer, the change is saved on this device as the window closes and sent next time.

**Locked notes.** In an encrypted workspace, a note this device cannot open shows "This note is end-to-end encrypted and this device has no key for it. Approve this device under Settings, Encryption." in place of the text. Edit and source mode are not available, the title is read-only, and a save never sends a body for it.

> Technical note: the editor saves with `updatePage`, passing the body it started editing from as `base`. The queued write carries that base; the conflict check compares the server's body with it and with the body sent ([records and sync](../foundations/records-and-sync.md#finishing)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Read, edit or source mode | Decides what keys do. | Ctrl+E saves, then changes mode. |
| Ctrl+S | Saves at once. | Saves at once. |
| New note | Starts in edit mode with the title field focused. | The first typing creates the note. |
| Writing mode (Ctrl/Cmd+Shift+Enter) | Hides everything but this note's pane. | Escape ends it. |
| Encrypted workspace, key on this device | Same for the user. Title and body are sealed together. | No effect. |
| Encrypted workspace, note locked | Message instead of text. | Not applicable. |
| "Note" pane widget | Shows the note drawn as in read mode, with an "Open" link. It does not edit. | Not applicable. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |
| Published note | Same. | After the save, the note shows "Changes not published". |
| Archived note | Opens and can be edited. The toolbar shows "Restore" and "Delete for good" buttons ([delete and restore a page](delete-and-restore-a-page.md)). | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes an open link form or picker, and ends writing mode. Otherwise no effect. | Same. The text is not discarded. |
| Click outside | No effect. | No effect. The autosave timer keeps running. |
| Navigate away | The screen closes with nothing to save. | The editor saves first, then the screen closes. |
| Switch workspace | The editor closes. | The editor flushes its change on leaving, so it is queued in this workspace's outbox and sent when the user returns to the workspace ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). Not confirmed for a change still being sealed. |
| Window hidden or closed | No effect. | A change on its timer is saved on this device as the window unloads, and sent when the app next runs. |
| Server unreachable | No effect. | The save works on this device, the state reads "Saved", and the write waits in the outbox. |
| Signed out | The editor is gone. | A queued save is kept on this device and sent when the same person signs in to the same workspace again. |
| Key unavailable | Edit and source mode are not offered. | A save the server refuses reverts the page and shows an error note. A missing key on this device is caught before the save: the text stays in the editor with an "Open settings" link. |
| Changed elsewhere | The editor shows the new text and title. | The text typed here stays and wins on save; the other device's body is kept as a conflict copy ([conflict copies](conflict-copies.md)). |
| Deleted elsewhere | The editor shows "This page was deleted." | The typed text is lost. Not confirmed whether the save is attempted. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the same note in the same mode, or on the screen they went to, and the text is either saved or lost as the row says.

## Interactions with other systems

**Permissions.** Any member can edit any page. A token scope applies to API clients only. Attachments follow the rules for writing notes: `read:notes` lists and downloads files, `write:notes` uploads and deletes them. The size limit is 25 MB per file by default (server setting `AQUAMARINE_ATTACHMENT_MAX_MB`). A deleted attachment's bytes are removed once the delete is saved, unless another attachment has the same bytes. In production the server also removes, at start and then daily, stored bytes no attachment uses and uploads that broke off more than a day ago. Deleting a workspace deletes its files.

**Encryption.** Title and body are sealed together, so a title change sends the body too. Attached files are encrypted on the device before upload ([import and export](import-and-export.md)). See [locked records](../encryption/locked-records.md) and the [privacy model](../../privacy-model.md).

**Offline and sync.** Edits are saved on this device and queued. Conflict check only applies to body edits ([records and sync](../foundations/records-and-sync.md)). A queued edit survives closing the app and signing out.

**Other devices and members.** They see the saved text within 30 seconds. Two people editing at once get a conflict copy when the second save arrives after the server's body has changed.

**History and undo.** Undo and redo work inside the open editor until the user leaves. Changes an input rule or undo makes briefly flash. There is no page history afterwards.

**Containers.** The editor does not move the page.

**Archived and locked state.** Archived notes open and can be edited. Locked notes are read-only with a message.

**Workspace folder.** On the desktop app the file is rewritten after the next sync, and a file edited on disk becomes a write ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** Saving makes a published note show "Changes not published" ([publishing](publishing.md)).

**Extensions.** Extensions that read pages see the new text after the save.

**AI and MCP.** The AI and MCP clients can read and change the same body. Their changes arrive through the feed. While the AI proposes an edit to the open note, a diff stands in for the text and an edit in progress is saved first ([proposed actions](../ai/proposed-actions.md)). Inline suggestions under the text are in [note suggestions](../ai/note-suggestions.md).

**Notifications and webhooks.** An accepted save fires the `page.updated` webhook.

**Preferences.** None change the editor's behaviour. Not confirmed for the theme's editor font.

## Edge cases

- **Leaving a note with both title and body unchanged** sends nothing.
- **Arabic or Hebrew** in the title or a paragraph lines up on the right, with its punctuation at its end; each paragraph takes its direction from its first letter.
- **An empty title** is saved as "Untitled", so the note is then a link target for `[[Untitled]]` and gets that title on disk and in an export.
- **Titles over 200 characters** are refused by the server after the save; the field does not limit them.
- **Pasting** keeps plain text and links; other formatting is dropped. Not confirmed for all content.
- **Source mode** keeps Obsidian syntax, link definitions and line breaks exactly.
- **A property edited in the fields and in source mode** at the same time: the last change wins.
- **Read mode and a published page.** Read mode matches the published renderer for footnotes (`[^1]`, numbered by first use, with back links), `%%` and `<!-- -->` comments (removed outside code), `==highlights==` and wikilinks (read only outside code), callouts of any type (`> [!my-note]`, `[!faq|meta]`, spaces become hyphens) and `![[photo.png]]` (an attached image shows as the image; on a published page, only as [publishing](publishing.md) describes). It still differs in three ways: raw HTML such as `<details>` renders in the app after sanitising but shows as text on a published page; link schemes such as `tel:` stay links in the app, while a published page keeps only http, https, mailto and relative links and shows the rest as text; and a remote image shows as a link "Image: <alt>" in the app but loads on a published page ([publishing](publishing.md)).- **A heading link** `[[Note#Heading]]` opens the note at the top in both modes; edit mode labels it "Note#Heading" when there is no alias, read mode labels it "Note".

## Open questions and verification

- **Looks like a bug: the title field has no length limit** (bug triage #4).
- Whether a change from another device is applied to an editor that is not dirty, and how, is not confirmed beyond the title and body rules above.
- The editor font and spell check are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "passes a page through edit mode into source mode unchanged and unsaved"; "keeps an edit still on its timer when the window unloads"; "keeps a rename made elsewhere while the body has an unsaved edit"; "shows no editor for a note whose text could not be loaded, and loads it on Try again"; "shows a note's newest conflict copy and opens it". `clients/app/test/editor.test.ts`: "writes an untouched page back byte for byte"; "rewrites only the edited block"; "keeps Obsidian syntax and line breaks in an edited paragraph"; "reads ==highlights== as formatting and writes them back"; "puts back link definitions when the block before them is rewritten"; "reads tables as rows of cells, with their header and alignment, and callouts as callouts"; "writes an edited table with its columns lined up, keeping alignment and escaping pipes"; "moves between cells with Tab and Shift-Tab, and Tab in the last cell adds a row"; "keeps a heading and its paragraph together when the heading is rewritten"; "separates a rewritten paragraph from a list that followed it directly"; "turns a plain list into a task list and back"; "reads task items and writes them back after an edit"; "links the selection"; "does not escape callout or wikilink brackets in edited text"; "keeps a record reference as one unit written back as it was"; "selects a table on the first Backspace and removes it on the second"; "grows from the word to the line, the list and the page, and shrinks back"; "shows Tab to insert after a slash …" (a table of places, code among them); "opens the menu on Tab at the slash, and on Esc keeps the slash as text with no hint"; "puts a … in place of an empty line, and after a line with text". `clients/app/test/pages.test.tsx` "adds a photo or a table from the Insert list in the toolbar on a touch screen"; "indents and undoes from the toolbar above a phone's keyboard, keeps the rest under More, and hides the keyboard"; the table of notes that open focused or not ("an empty note with a title opens with the caret in its body" and the rest). `clients/app/test/task_editor.test.tsx` "on a touch screen, opening … focuses its title only when it is new" (new and existing tasks and events). `clients/app/test/blocks.test.ts` covers block moves and column layouts ("moves the block whose handle is dragged to where it is dropped", "resizes two columns by the boundary between them"). `clients/app/test/markdown.test.js`: "renders callouts, highlights and task lists"; "removes script, style and form content"; "renders the parity fixture as the published renderer does"; "lists headings outside code fences". Typing Markdown: the "typing Markdown in the rich editor" tables in `clients/app/test/editor.test.ts` (markers on continued items, leaving a list, a loose list kept loose, typed `[[links]]`, the release checklist). Store: `clients/app/test/store.test.js` "keeps a page body across list refreshes and feed updates" is listed in [records and sync](../foundations/records-and-sync.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
