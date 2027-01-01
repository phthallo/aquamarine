# Import and export

## Summary

Export saves the workspace's data as a file. Import reads an export from another app (Obsidian or any folder of Markdown, Notion, Logseq, Google Keep or Things) and shows what it would add as one change set: the user accepts all of it, some of it or none, and undoes it as a whole. Both are on the "Data" tab of Settings, in two groups, "Export" and "Import". Import is also offered during onboarding under "What are you working on right now?" ([profile and onboarding](../start/profile-and-onboarding.md)). There is no keyboard shortcut and no palette entry for either.

Export offers four rows, each with a "Download" button: "Everything as JSON", "Notes as Markdown" (hint: "Zip file"; Obsidian opens the unpacked folder), "Tasks as CSV" and "Calendar as .ics" (hint: "Events from 60 days ago to 400 days ahead."). The last two, and exports of one note, a selection, a task list, the calendar's days or an extension's records, are made on this device and described in [export](../settings/export.md). Import has one row, "Import" (hint: "Obsidian, Notion, Logseq, Google Keep or Things."), with a "Choose files" button. After files are chosen, a dialog "Import from <app>" lists what the import would add before anything is written.

Export needs the server to be reachable, except the Markdown export of an encrypted workspace, which runs on this device. Import always reads the files on this device and sends only the rows the user accepts. The desktop app's continuous copy of the notes as files is a separate feature, the [workspace folder](../workspace-folder/workspace-folder.md).

## The simple case

The user opens Settings, then "Data", and presses "Download" on "Notes as Markdown". The button reads "Preparing" for a moment. On the web, the browser saves a file named like "my-notes-2026-11-11.zip". In the desktop app, a save dialog titled "Save export" opens with that name; the user picks a place and confirms. A status note says "Saved my-notes-2026-11-11.zip". Opening the zip shows one Markdown file per note, in folders named after the note's parents.

For import, the user presses "Choose files" and picks a Notion export zip. The button reads "Reading" while this device reads the zip, then the dialog "Import from Notion" opens. Its first line sums up the rows, such as "Add 14 notes", with "Add 14" and "Dismiss". Below it each row has a checkbox, the note's title and, in muted text, where it goes ("Work › Plans"). A last line reads "3 already here" and "1 skipped" with "Show skipped". The user unticks two notes; the button now reads "Add 12". They press it, the dialog closes, and a status note says "Added 12 notes" with "Undo". The new notes are in the notes tree.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Preparing: Download pressed
    Preparing --> Saved: file received, saved (note "Saved <name>")
    Preparing --> Idle: dialog cancelled (no note)
    Preparing --> Idle: server refuses (error note)
    Idle --> Choosing: Choose files pressed
    Choosing --> Idle: dialog cancelled
    Choosing --> Reading: files chosen
    Reading --> Idle: no importer reads them (note)
    Reading --> Idle: nothing new (note)
    Reading --> Review: "Import from <app>" dialog
    Review --> Idle: Dismiss all, Escape or close (nothing written)
    Review --> Writing: Add N
    Writing --> Added: note "Added …" with Undo
    Writing --> Idle: refused (error note, Retry when part was written)
    Added --> Idle: Undo (everything added is taken back)
```

### Starting

The user presses a button on the "Data" tab. A plain click acts at once.

Export asks the server for the file, except the Markdown zip of an encrypted workspace, which this device builds. Import opens the system file chooser. It accepts `.zip`, `.md`, `.json` and `.txt` files and pictures, and several at once.

### Which app the files come from

This device unzips what was chosen (and zips inside the zip, one level deep, as Notion splits large exports) and asks each importer how sure it is that the files are its export. The surest one reads them, and the dialog's title names it.

| App | Recognised by | What it makes |
|---|---|---|
| Things | A `.json` file, or a `things:///json?data=` link saved as text, in the Things JSON format | Projects, and to-dos as tasks: the deadline as the due date, a "when" date as snoozed until, checklist items as subtasks, the area and list as tags, completed ones done. Headings are dropped. Canceled to-dos are skipped. |
| Google Keep | Takeout `Keep/*.json` notes | Notes in a "Keep" folder, archived ones in "Keep › Archive". Lists become checkboxes, labels tags, and the created day and pinned state frontmatter. A note with no title takes its first line. Trashed notes are skipped. Attachments are imported. |
| Logseq | A `logseq/config.edn`, or `pages/` and `journals/` with outline Markdown | Pages in a "Logseq" folder, with namespaces (`a/b`, `a___b.md`) as folders under it. Journals become daily notes ("2024-01-15" in the daily notes folder). `title::`, `tags::` and `alias::` become frontmatter; block properties such as `id::` and `collapsed::` are dropped. Block references and embeds become the block's text. TODO, DOING, NOW, LATER and WAITING become `[ ]`, and DONE and CANCELED become `[x]`. Assets are imported. |
| Notion | File names ending in Notion's 32-character id | Notes titled by their first heading, with subpages in a folder named after their page. Links between pages become wikilinks; images and files in the export are imported. A database's rows become notes in a folder named after it, their property lines frontmatter. |
| Markdown (Obsidian and others) | Any `.md` file | One note per file, titled by its file name, with folders as folder pages and the body as written, but for [links to files of the import](#file-links). Other files are imported as attachments. |

<a id="file-links"></a>**Pictures and files in Markdown.** A picture `![fox](pictures/fox.png)` whose file is in the import becomes the embed `![[fox.png|fox]]`, and a link to an attached file `[[brief.pdf|the brief]]`. The path is read from the note's own folder, then from the root of the import (or the one folder that holds everything), with "../", "./", percent codes, `<angle brackets>`, a title after it, and letter case that differs. Two pictures of one name in two folders each go to their own note. Web and `data:` addresses, links in code and in frontmatter, links to notes and canvases, and links whose file is not in the import stay as written. Pictures chosen beside `.md` files are found by their name, as the browser doesn't tell their folder; when the notes name two folders for that name, none is taken.

A picture that a note names and that is neither in the import nor, for an `![[embed]]`, in the workspace counts as skipped, with the reason "not found".

Files over 2 MB, files that are neither UTF-8 nor UTF-16 text, notes with no title and the skipped cases above are listed under "Show skipped" with their reason. Hidden paths (any segment starting with ".", such as `.obsidian/`) and `__MACOSX/` are passed over. File names are compared in their composed Unicode form, so a zip made on macOS matches. A zip of more than 5000 entries is refused whole with "The archive has more than 5000 files.", and a single file over 100 MB is skipped. If no importer reads the files, a note says "No notes or tasks found in those files.". If a file named ".zip" is not an archive, an error note says "That file is not a zip archive.".

### Matching against the workspace

Before the dialog opens, the device reads the workspace again (an encrypted workspace first waits until this device has opened its notes) and matches each row:

- **Folders** match a folder or note of the same name, ignoring case, under the same parent. A folder inside a note is made as a note, since a folder cannot sit in a note.
- **Notes** match a note of the same title, ignoring case, in the same place. A note with the same text adds nothing and is counted as "already here", also when an earlier import wrote its links by the names its files got. One with other text comes in as "<title> (imported)", then "(imported 2)" and so on, unless one of those already holds the same text. If the export holds two notes with one title, both come in, the second as the copy.
- **Projects** match an active project of the same name, and **routines** an active routine of the same name. **Tasks** match an open task of the same title in the same project. A match adds nothing.
- Titles and folder names are cut to 200 characters.

If nothing is left to add, no dialog opens: a note says "Nothing new. N already here." or "Nothing to add.".

### The dialog

The dialog lists one row per note, project, task, routine and workflow, and every row starts ticked. A folder the import makes is not a row: it is made when a note in it is kept. A note inside another imported note (at any depth), or a task in an imported project, depends on it: unticking the parent unticks it, and ticking it ticks the parent. The button counts the ticked rows, "Add 12"; it is disabled when nothing is ticked. "Dismiss", Escape and the close button close the dialog and write nothing. Rows are 44 px tall. On a narrow window the dialog fills the screen.

### Writing

Pressing the button writes the ticked rows in this order:

1. Attachments. A file whose name and bytes exist already is not uploaded again. A file whose name is taken by other bytes gets the next free name, or the one that an earlier import gave it, and only the links to it in the imported notes are changed.
2. Folders and notes, outer ones first, with `POST /pages/batch`. Where notes are end-to-end encrypted, this device seals them first.
3. Projects, tasks with their subtasks, and routines, through the usual writes and the outbox.

Workflows come only from an extension's blueprint ([templates](templates.md)). The dialog stays open while it writes, with its buttons hidden.

When it finishes, the dialog closes and a status note sums up what was added, such as "Added 12 notes and added 3 tasks", with "Undo". Undo archives the pages (notes before the folders that hold them) and deletes the projects, tasks and routines it added. A task edited since, or with a subtask added since, stays with its subtasks and its project, also when the server finds the subtask only after an Undo made offline. A note, project or routine edited since stays too, a note with the folders it is in, and the note says how many stayed: "Undone, except 3 records edited since." Moving a note is no edit. A project that stays keeps every task in it, also those the import didn't add. Attachments stay, and importing the same files again adds none of them.

> Technical note: `POST /pages/batch` writes each batch in one transaction: all of it or none. A batch holds at most 200 pages and about 12 MB, with ids this device chose, so a batch whose answer was lost is not written twice when it is sent again. On a workspace that is not encrypted the batch takes plain pages and links them, including links to pages of an earlier batch. On an encrypted workspace every page must be sealed and the key is needed: "Notes are end-to-end encrypted and this device has no key for them." Queued writes are sent first, so no parent is a page the server lacks. If a batch is refused after earlier ones were written, those stay, the dialog closes and an error note reads "<N> of <total> pages written. <reason>" with "Retry". Retry reads the files again; the pages already written now match and are left out. If the first batch is refused, nothing is written and the error note shows the reason. The server's older `POST /settings/import` still exists for API clients; the app no longer uses it.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Export JSON or Markdown | Same flow, different file. | Both buttons are disabled. |
| Web app | Browser download, no dialog. | No effect. |
| Desktop app | Save dialog "Save export". | The dialog is modal. |
| Ctrl, Cmd, Shift or Alt with the click | No effect. | No effect. |
| "Double-click opens in a new tab" | No effect. | No effect. |
| Narrow window | The import dialog fills the screen. | No effect. |
| Import of one `.md` file | The file name is the title; the note is made at the top level. | No effect. |
| Import of a zip | Paths decide folders. | No effect. |
| Encrypted workspace, key on this device | Import sealed on this device; Markdown export refused; JSON export holds ciphertext for sealed rows. | No effect. |
| Encrypted workspace, no key on this device | Import refused. JSON export works and holds ciphertext. | No effect. |
| Member (not owner) | Same as owner. Not confirmed whether any role limit exists. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the chooser, save dialog or import dialog; nothing is written. | Export: the request has no cancel. Import: the dialog does not close while it writes. |
| Click outside | Closes the import dialog; nothing is written. | Cannot happen. |
| Navigate away | Nothing happens. | The writes go on. The result note shows on the new screen. A desktop save dialog still opens. |
| Switch workspace | Nothing happens. | Export completes in the old workspace. An import's batch already sent completes in the old workspace and no more are sent; the error note reads "<N> of <total> pages written. The workspace changed during the import." with no Retry. |
| Window hidden or closed | Nothing happens. | An import keeps the batches written; importing the same files again writes the rest. An export not yet saved is lost. |
| Server unreachable | Export: an error note. Import: reading the workspace fails, so an error note. | Export: the error note shows and no file is saved. Import: the batches before the failure stay and the note offers "Retry". |
| Signed out | Returns to sign-in. | Same; the result is dropped. |
| Key unavailable | Import is refused with the message above. Markdown export is refused. | Cannot happen. |
| Changed elsewhere | The import matches what the workspace held when the dialog opened. | A note made elsewhere meanwhile with an imported title stays; the import adds its own beside it. |
| Deleted elsewhere | Not applicable. | If an existing folder is deleted before the write, that batch fails; Retry makes the folder anew. |

After any of these the user is on the same screen. The button is back to its normal label and either nothing changed or the file or rows exist.

## Interactions with other systems

**Permissions.** Any signed-in member reaches both. An API token needs the scope for settings data. Not confirmed for each scope.

**Encryption.** The server never sees the text of notes imported on an encrypted workspace, nor the name or content of imported files. Imported notes are not marked `untrusted` and their text is not cleaned the way a clipping's is, because they are the person's own notes ([privacy model](../../privacy-model.md)). See also [encrypt a collection](../encryption/encrypt-a-collection.md).

**Offline and sync.** Offline, the import cannot read the workspace and shows an error note. Imported pages arrive on other devices by sync. Nothing tells other members.

**History and undo.** The status note's Undo takes back the whole import. After the note has gone, delete the added pages one by one ([delete and restore a page](delete-and-restore-a-page.md)). An import changes no existing note or task.

**Containers.** Imported folders are folder pages. Existing sections are not matched; a folder with the same name as a section is made anew. Canvases are not matched.

**Archived and locked state.** Matching ignores archived pages, archived projects and done tasks, so an archived note with the same title is not matched and a new one is made. Locked notes are not open on this device and are not matched.

**Workspace folder.** The Markdown zip uses the same file names and frontmatter as the workspace folder ([workspace folder](../workspace-folder/workspace-folder.md)). Importing never writes to the folder directly, though the new pages reach it after the next sync.

**Publishing.** Imported notes are not published, and an import changes no published note ([publishing](publishing.md)).

**Extensions.** Export JSON holds core records only. An extension's blueprint is added through the same dialog ([templates](templates.md)).

**AI and MCP.** The AI clients have no import or export tool. The dialog uses the same change-set list as AI proposals.

**Notifications and webhooks.** Each page written fires `page.created`; projects, tasks and routines fire their own created events.

**Preferences.** Neither changes a preference. The JSON file includes the workspace preferences.

## Edge cases

- **Titles are matched, not paths.** A note imported under a different folder than the existing note of the same title is a new note.
- **Re-importing the same export** adds nothing. A note edited since is kept, and the file comes in once as an "(imported)" copy; a later re-import matches that copy.
- **Wikilinks** in imported bodies are linked by title or alias once the notes exist, also across batches.
- **Template placeholders** in imported text are left as written.
- **Text in UTF-16** with a byte order mark is read; a UTF-8 byte order mark is dropped.
- **A Keep note with no title** takes its first line as the title, and that line is left out of the body.
- **A Logseq journal** whose daily note exists already comes in as "2024-01-15 (imported)" when its text differs.
- **Export of a very large workspace** builds the whole file in memory on the server before sending.

## Open questions and verification

- **Not confirmed.** Any role limit on import or export; whether the web app shows "Saved <name>" when the user cancels the browser's download.
- **Product call.** Whether there should be a JSON import, progress for long imports, and importers for Roam, Evernote or Apple Notes.
- Kept tests: `clients/app/test/importers.test.ts` "keeps on Undo %s a task that another device gave a subtask, with its steps and project"; it also reads a synthetic export from each app (duplicate titles, missing dates, nested pages, nested zips, UTF-16, macOS file names, files that are not text). There, "shows each note its own picture from the import, on a second import too, and leaves other links as written" and "finds a picture chosen beside single notes by its name, but not one that two folders have" cover the pictures. `clients/app/test/settings_sections.test.tsx` "shows an import as one change set, writes only the ticked notes and undoes them together" covers the dialog. `clients/app/test/extensions.test.tsx` "imports a vault on this device and sends its notes only as ciphertext", "keeps the batches written before a refused one, says how many, and imports the rest on a retry" and "does not import notes twice when a written batch's answer was lost" cover the encrypted path, and `markdown_export.test.ts` covers attachment renames. The contract cases `pages/batch-plain` and `pages/batch-sealed` in `crates/aquamarine-contract/tests/cases/pages.rs`, with unit tests in `crates/aquamarine-server/src/routes/pages/batch.rs`, cover the batch; `settings/export`, `settings/export-vault-zip` and `settings/export-zip-refuses-sealed-pages` cover export. No kept test covers the save dialog or the 5000-entry limit.

Verified against the `wp/4.2-templates-import` branch.
