# Import and export

## Summary

Export saves the workspace's data as a file. Import reads Markdown notes from a zip or from separate files and turns them into pages. Both are on the "Data" tab of Settings, in two groups, "Export" and "Import". Import is also offered during onboarding under the last question ([profile and onboarding](../start/profile-and-onboarding.md)). There is no keyboard shortcut and no palette entry for either.

Export offers two rows. "Everything as JSON" has a "Download" button. "Notes as Markdown" (hint: "A zip that opens in Obsidian, one folder per note with subpages.") has a "Download" button. Import has one row, "Markdown zip or files" (hint: "Folders become subpages, and a note with the same name as a different note is imported as a copy."), with a "Choose files" button. After files are chosen, a dialog "Import notes" previews what the import would do before anything is written.

Both need the server to be reachable, except in an encrypted workspace, where the Markdown export and the import run on this device. Neither is queued: they wait for the server and are not part of the outbox ([records and sync](../foundations/records-and-sync.md)). The desktop app's continuous copy of the notes as files is a separate feature, the [workspace folder](../workspace-folder/workspace-folder.md).

## The simple case

The user opens Settings, then "Data", and presses "Download" on "Notes as Markdown". The button reads "Preparing" for a moment. On the web, the browser saves a file named like "my-notes-2026-11-11.zip". In the desktop app, a save dialog titled "Save export" opens with that name; the user picks a place and confirms. A status note says "Saved my-notes-2026-11-11.zip". Opening the zip shows one Markdown file per note, in folders named after the note's parents.

For import, the user presses "Choose files" and picks that zip. The button reads "Reading" while the app works out what each file would do, then the "Import notes" dialog opens with a summary such as "12 new notes, 3 as copies, 2 unchanged." and a table of each file's path and result. A file whose note has other text reads "Imported as a copy beside the existing note". The user presses "Import", the button reads "Importing", and a status note says "15 notes added." (the 12 new notes and the 3 copies). The new notes are in the notes tree.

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
    Reading --> Idle: no Markdown notes found (note)
    Reading --> Preview: "Import notes" dialog
    Preview --> Idle: Cancel or Escape (nothing written)
    Preview --> Importing: Import
    Importing --> Idle: counts shown in a status note
    Importing --> Idle: refused (error note)
```

### Starting

The user presses a button on the "Data" tab. A plain click acts at once.

Export asks the server for the file, except the Markdown zip of an encrypted workspace, which this device builds. Import opens the system file chooser. It accepts `.zip` and `.md` files and several at once.

### Ending at once

Cancelling the chooser does nothing: no request, no note. Cancelling the desktop save dialog after the export is ready discards the file and shows no note. Choosing no files does nothing. Pressing Cancel or Escape in the "Import notes" dialog writes nothing; the "Import" button is disabled when no file would add a note.

### Becoming extended

- **Export.** The pressed button reads "Preparing". Both Download buttons are disabled until it finishes.
- **Import.** The "Choose files" button reads "Reading" and is disabled while this device reads the files, the zip included, and matches each one against the notes it holds. Nothing is sent. In an encrypted workspace it first waits for the device to open its encrypted notes. In the dialog, "Import" reads "Importing" while it works. A workspace that is not encrypted sends the files to the server then; an encrypted one seals the notes on this device and sends them in batches.

### While extended

The user can use the rest of the app. There is no progress bar and no way to cancel an import in progress; Cancel is disabled while it runs. Leaving Settings does not stop the request; the result note still shows on whatever screen the user is on.

### Finishing

**Export, JSON.** The file "aquamarine-<workspace name>-<date>.json" holds the workspace name and preferences, every page (including archived ones and the template mark), projects, tasks, calendar events, focus sessions and routines with their steps and runs. It is for keeping; the app has no way to import it. In an encrypted workspace, a row the server cannot read is exported as its ciphertext and key version in place of its text.

**Export, Markdown zip.** The file "<workspace name>-notes-<date>.zip" holds one `.md` file per active note (archived notes are left out; folders and sections are not files). A note's file path is its parents' titles (folders only; sections are not part of the path) then its own title plus ".md". The characters `\ / : * ? " < > |` in a title become `-`, a blank title becomes "Untitled", and two notes with the same path get " (2)", " (3)" and so on before ".md". A note whose body has no frontmatter gets one with its tags, aliases, icon and created and updated dates; a body that already has frontmatter is written unchanged. The zip also holds each attachment by its name at the top level, next to the notes, stored uncompressed. In an encrypted workspace the device decrypts them. Files that cannot be downloaded are left out, and the saved message adds "N files couldn't be downloaded." In an encrypted workspace the server cannot write this file; it refuses with "pages are end-to-end encrypted; the desktop app's workspace folder holds them as Markdown", and an error note shows.

After a successful export, the web app shows "Saved <file name>" as soon as the browser has been told to download; it cannot tell if the user then cancels. The desktop app shows the same note only after the file is written.

**Import.** For each `.md` file, hidden paths (any segment starting with ".") are skipped, and a file that is not valid UTF-8 is skipped; the import does not count it, but the result note adds it from the preview. The title is the file name without ".md". Each folder in the path becomes a folder page, matched by name ignoring case under the same parent, or made if missing. If a note with the same title, ignoring case, already exists under the same parent with an identical body, it is left alone and not counted. A note with the same title and a different body is also left alone: the file becomes a new note beside it titled "<title> (imported)", then "<title> (imported 2)" and so on, unless one of those already holds the same body, and counts as "added". The encrypted path does the same on this device. An import never counts "updated". Otherwise a new note is made and counts as "added". Titles and folder names are cut to 200 characters. Files over 2 MB are skipped and counted. A zip of more than 5000 entries is refused whole with "The archive has more than 5000 files.". The server refuses an upload over 100 MB with "The upload is larger than 100 MB.", and the notes read from one zip may not add up to more than 100 MB. While one import of a workspace is running, another is refused with "An import is already running in this workspace. Try again when it finishes.". The server's import runs in one step: if it fails part way, nothing is imported.

Files that are not notes (not `.md`, and not hidden like `.obsidian/`) are uploaded as attachments under their own file name, before the notes. A file whose name and bytes already exist is not uploaded again, so re-importing the same vault adds nothing. A file whose name is taken by different bytes gets the next free name, and only links to that file in the imported notes are rewritten to the new name. Links find files as Obsidian does: a link with a folder (`![[b/photo.png]]`) goes to the file whose path ends with it, and a bare name goes to the file of that name in the note's own folder, else the one with the shortest path. Links inside code spans and code blocks are left as written. An encrypted workspace seals the files. The result note adds "N files added" and "N files not uploaded".

The status note joins the counts: "N notes added" ("1 note added" for one), "N skipped" (files over 2 MB, not UTF-8 or without a title, as the preview listed them), ending with a full stop. If there is nothing, it reads "No Markdown notes found.". After a result that added anything, this device reloads its pages. The chosen files stay unchanged on disk.

If both a zip and other files are chosen, only the zip is used. If the file named ".zip" is not an archive, an error note says "That file is not a zip archive.".

> Technical note: on an encrypted workspace the import reads the files on this device, seals every folder and note, and sends them with `POST /pages/batch`, which writes each batch in one transaction: all of it or none. A batch holds at most 200 pages and about 12 MB, so most imports are one batch; folders go before the notes in them. It first sends any queued writes and reads the pages again, then waits for this device to open its encrypted pages, so that existing titles can be matched, including notes from a batch whose answer was lost. It needs the key and refuses without it: "Notes are end-to-end encrypted and this device has no key for them." Nothing goes through the outbox. If a batch is refused after earlier ones were written, those stay, and an error note reads "<N> of <total> notes imported. <reason>" with a "Retry" button. Retry imports the same files again; the notes already written now match and are left alone, so only the rest are written. If the first batch is refused, nothing is written and the error note shows the reason. Its matching and limits are the same as the server's.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Export JSON or Markdown | Same flow, different file. | Both buttons are disabled. |
| Web app | Browser download, no dialog. | No effect. |
| Desktop app | Save dialog "Save export". | The dialog is modal. |
| Ctrl, Cmd, Shift or Alt with the click | No effect. | No effect. |
| "Double-click opens in a new tab" | No effect. | No effect. |
| Narrow window | Same. | No effect. |
| Import of one `.md` file | The file name is the title; the note is made at the top level. | No effect. |
| Import of a zip | Paths decide folders. | No effect. |
| Encrypted workspace, key on this device | Import done on this device; Markdown export refused; JSON export holds ciphertext for sealed rows. | No effect. |
| Encrypted workspace, no key on this device | Import refused. JSON export works and holds ciphertext. | No effect. |
| Member (not owner) | Same as owner. Not confirmed whether any role limit exists. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the chooser or save dialog; nothing happens. | Cannot happen. The dialogs are system ones; the request has no cancel. |
| Click outside | Cannot happen. | Cannot happen. |
| Navigate away | Nothing happens. | The request goes on. The result note shows on the new screen. A desktop save dialog still opens. |
| Switch workspace | Nothing happens. | A server request completes in the old workspace and the note shows. An encrypted import's batch already sent completes in the old workspace and no more are sent; the error note reads "<N> of <total> notes imported. The workspace changed during the import." with no Retry. |
| Window hidden or closed | Nothing happens. | A server import that reached the server completes; the result note is lost. An encrypted import keeps the batches that were written and sends no more; importing the same files again writes the rest. An export not yet saved is lost. |
| Server unreachable | An error note shows; nothing happens. | Export: the error note shows and no file is saved. Import: the error note shows. Nothing was imported on the server path; on the encrypted path the batches before the failure stay and the note offers "Retry". |
| Signed out | Returns to sign-in. | Same; the result is dropped. |
| Key unavailable | Import is refused with the message above. Markdown export is refused. | Cannot happen. |
| Changed elsewhere | The export holds what the server holds at the time. | Same. |
| Deleted elsewhere | Not applicable. | Pages deleted before the server reads them are left out. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the user is on the same screen. The button is back to its normal label and either nothing changed or the file or notes exist.

## Interactions with other systems

**Permissions.** Any signed-in member reaches both. An API token needs the scope for settings data. Not confirmed for each scope.

**Encryption.** See Finishing and the technical note. The server never sees the text of notes imported on an encrypted workspace, nor the name or content of imported files. See the [privacy model](../../privacy-model.md) and [encrypt a collection](../encryption/encrypt-a-collection.md).

**Offline and sync.** Offline, both fail with an error note, the encrypted import included: it is not queued.

**Other devices and members.** Imported pages arrive on other devices by sync. Nothing tells other members.

**History and undo.** No undo. An import changes no existing note, so nothing is lost. To undo an import, delete the added pages one by one ([delete and restore a page](delete-and-restore-a-page.md)).

**Containers.** Imported folders are folder pages. Existing sections are not matched; a folder with the same name as a section is made anew. An existing folder or note with the folder's name, in the same parent, is used as the parent.

**Archived and locked state.** Matching ignores archived pages, so a note with the same title that is archived is not matched; a new one is made. Locked notes are not matched on the server path (it cannot read them); on the encrypted path they are not open on this device and so are not matched either.

**Workspace folder.** The Markdown zip uses the same file names and frontmatter as the workspace folder ([workspace folder](../workspace-folder/workspace-folder.md)). Import and the workspace folder are separate: importing never writes to the folder directly, though the new pages reach it after the next sync.

**Publishing.** Imported notes are not published, and an import changes no published note ([publishing](publishing.md)).

**Extensions.** Export JSON holds core records only; extension records are not in it. Not confirmed for extensions that keep their own export.

**AI and MCP.** No interaction. The AI clients have no import or export tool. Not confirmed.

**Notifications and webhooks.** On the server path an import fires `page.created` for each note it adds and updates none.

**Preferences.** No preference changes either. The JSON file includes the workspace preferences.

## Edge cases

- **Titles are matched, not paths.** A note imported under a different folder than the existing note of the same title is a new note.
- **Re-importing the same zip** adds nothing. A note edited since is kept, and the file is added once as an "(imported)" copy; a later re-import matches that copy.
- **Wikilinks** in imported bodies are linked after the import by title or alias, once all notes exist.
- **Template placeholders** in imported text are left as written.
- **Several files with one title in one folder** (differing in case): the later one updates the earlier.
- **Files in the zip not ending ".md"** (images, other files) are uploaded as attachments, except hidden paths such as `.obsidian/`.
- **A file name with only spaces before ".md"** has a blank title and is skipped; the result note counts it from the preview.
- **Export of a very large workspace** builds the whole file in memory on the server before sending.
- **Same file twice** in one chooser pick: counted once as added; the second copy changes nothing and is not counted. Two files whose names differ only in case and whose text differs: the first is added and the second comes in as its "(imported)" copy, as the preview says.

## Open questions and verification

- **Not confirmed.** Any role limit on import or export; whether the web app shows "Saved <name>" when the user cancels the browser's download; what happens to a very long import on a slow connection.
- **Product call.** Whether there should be a JSON import, and progress or a cancel button.
- Kept tests: `crates/aquamarine-contract/tests/cases/settings.rs` cases `settings/import`, `settings/import-vault-zip`, `settings/export`, `settings/export-vault-zip` and `settings/export-zip-refuses-sealed-pages`. The encrypted import is owned by [encrypt a collection](../encryption/encrypt-a-collection.md); `clients/app/test/extensions.test.tsx` "imports a vault on this device and sends its notes only as ciphertext" covers its "(imported)" copies, and "keeps the batches written before a refused one, says how many, and imports the rest on a retry", "does not import notes twice when a written batch's answer was lost" and the contract case `pages/batch-sealed` (with unit tests in `crates/aquamarine-server/src/routes/pages/batch.rs`) cover the batches. `clients/app/test/settings_sections.test.tsx` "shows what an import will do and sends nothing until it is confirmed" covers the preview dialog. No kept test covers the save dialog or the 5000-entry limit.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
