# Workspace folder

## Summary

On the desktop app, every workspace has a folder on disk, the workspace folder. The app writes the workspace's notes into it as Markdown files, writes the task lists, settings and layout beside them, and reads back changes made to the files. The notes open as an Obsidian vault, and the app has them when the server is away. The server stays the record of truth.

The web app has no workspace folder: nothing in this document applies to it, and Settings shows no "Folder" row there.

The folder is chosen before anything else in a desktop workspace (the "Workspace folder" screen, see [navigation](../foundations/navigation.md)). After that it works without being asked: a run happens after changes, and the user can see its state in Settings, "Members and folder" tab, in the "Folder" row. Palette entry: "Open workspace folder" (aliases "files", "reveal") opens it in the system file manager; it is listed only on the desktop app.

The "Folder" row shows the path (the home directory shortened to "~"), a status line, and the buttons "Open", "Change" and, only when the last run failed, "Try again". The status reads "Not saved to the folder yet", "Saving to folder", "Saved to folder <time ago>", the error text, or that a task list looks cut off.

Under the row, a list holds what the folder needs the user to look at: files that differ from their notes ("Import as new notes"), notes with no file ("Archive those notes"), files of notes that are gone ("Remove those files"), files of archived notes left alone, and task lines kept as an earlier version. Each item has "Dismiss". An item stays, also across restarts (the list is kept in the index), until its button or "Dismiss" is pressed or what it says is no longer so. A dismissed item does not come back, also across restarts, until the notes or files it is about change. An item's button acts only on the notes or files the item named, and is dropped when the workspace or its folder changes before it runs. When the list has items, a note says "The workspace folder needs a look." with "Show", which opens this tab; it shows once each time the app starts.

Each workspace needs its own folder. The Workspaces list in the sidebar menu shows each workspace's folder, or "No folder yet".

## The simple case

The user signs in on the desktop app and reaches the "Workspace folder" screen, which says "Notes already in a folder are kept." They press "New folder", pick a parent such as `~/Documents`, and the app makes `~/Documents/<workspace name>`. Within a moment the folder holds one `.md` file per note, folders named after parent pages, `Tasks/Unscheduled.md`, `Tasks/Planned.md`, `Tasks/Done.md`, and a hidden `.aquamarine` folder. They open it in Obsidian, edit "Trip plan.md" and save. A few seconds later the note in the app shows the edit.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NoFolder
    NoFolder --> Reading: folder chosen (New folder or Use existing folder)
    Reading --> Writing: files read, store updated
    Writing --> Idle: store written to files ("Mirrored <time>")
    Idle --> Reading: file changed on disk, or store changed
    Writing --> Error: read or write fails (status shows the error)
    Error --> Reading: Try again, or the next change
    Idle --> Reading: Change (another folder chosen)
```

### Starting

A run starts in these ways:

- Choosing the folder. "New folder" asks "Choose where to make the workspace folder" and makes `<picked>/<workspace name>` (with the characters `\ / : * ? " < > |` in the name replaced by `-`). "Use existing folder" asks "Choose the workspace folder" and uses the picked folder as is. Both are on the "Workspace folder" screen, which also offers "Sign out". "Change" in Settings asks "Move the workspace to another folder".
- A change in the app's records, 300 ms after the last change in a burst, once a sync is not running.
- A change to a file or folder inside the workspace folder, watched by the app (same 300 ms wait).
- "Try again" in Settings.

A folder that another workspace already uses is refused with "That folder belongs to <workspace name>. Each workspace needs its own folder." A folder inside another workspace's folder, or one that holds it, is refused with "That folder is inside the folder of <workspace name>, or holds it. Each workspace needs its own folder." Both checks compare the folder paths saved on this device for the user's workspaces, with trailing "/" and "\" removed. A folder synced from another device is refused the same way when its `.aquamarine/index.json` names another of the user's workspaces; one that names a workspace the user no longer has is taken over. The picked folder is created if missing.

If the system cannot watch the folder (for example a permission or file-watch limit), the "Folder" row shows "Can't watch the folder for changes: <reason>". The app then reads the folder at every run instead of only after a file change, and the watcher is tried again.

### Ending at once

Cancelling the folder dialog does nothing. If no file differs from what the app last wrote, a run writes nothing; the status becomes "Mirrored <time ago>".

### Becoming extended

The status reads "Writing" while a run goes. A run first reads the folder (pull), then writes the store to it (mirror), so an edit made on disk is not overwritten. The first run on a new folder fetches the bodies of notes not yet on this device, six at a time.

### While extended

The user can keep using the app and editing files. Changes during a run start another run when this one ends. Switching workspace during a run stops it before it writes anything more, so one workspace's notes never land in another's folder. A run that stops or fails part way still writes the index, recording each file it wrote or removed, so the next run takes none of those files for an edit, a new note or a deleted one.

### Finishing

**Notes to files.** Every active note (archived notes are not written) gets one file. Its path is its parents' titles (folders and notes that have subpages; sections are not part of the path) then its title and ".md". `\ / : * ? " < > |` in a title become `-`, and a title that starts with a dot gets a `-` as its first character instead (".env notes" is written as "-env notes.md"); a blank title becomes "Untitled"; two notes with the same path get " (2)", " (3)" before ".md". The content is the note's body. A body without frontmatter gets frontmatter from the page's tags, icon, category, date and updated day. Folders and sections are not files: a folder is a directory. A file stays at its path until its note's title or parent changes; then the file moves.

**Files to notes.** On each run, a note file that differs from what the app last wrote is read back. A changed file replaces the note's body and keeps the title, through the normal queue ([records and sync](../foundations/records-and-sync.md)); it goes through the usual conflict check ([conflict copies](../notes/conflict-copies.md)). A changed file that looks cut off (empty while the note had text, or under a fifth of a note longer than 200 characters) still replaces the note's body, but the note's text from before is first kept as a new top-level note titled "<title> (earlier version)", and a warning says "<path> in the workspace folder looks cut off. The note's earlier text was kept as "<title> (earlier version)"." A file with no known note becomes a new note titled by the file name without ".md" and without a trailing " (N)", placed under the page that its directory is named after (a folder or a note with that path). When a directory has no such page, the app makes a folder page for it, with its parent folders. A file that has moved or been renamed is found by the `aquamarine-id` line in its front matter, also when it was edited as well: its note is renamed and moved to match, and the edit is sent as usual (a note keeps its title when only the characters a file name cannot hold changed). A moved or renamed file whose id line was removed is found by its text when that is still what the app last wrote, or, when it kept its name and went to another folder, when at least 60% of its non-blank lines are what the app last wrote. A file whose note no longer exists also becomes a new note, in the same way, when its text differs from what the app last wrote (once the workspace has synced, since until then the note may only not be loaded yet); so does the file of a note made from the folder that this device lost before sending it, edited or not. The file of a note made from the folder whose server id this device no longer knows (the app restarted, or the workspace switched, before the index followed the id) is first matched, once the workspace has synced, to a note with the same title and text that has no file of its own: that note keeps the file and nothing new is made. While such a note's text cannot be fetched, the file waits. A file whose only change is its line endings or trailing newlines counts as unchanged, and sends nothing. The file of a note made on this device and then discarded (including a note the server refused) is not read back: the app removes it. If it was edited since, it is the person's text, so the next run reads it back once as a new note. The app never removes a note file whose text differs from what it last wrote. A file that has been deleted puts its note in the trash (archived); it can be restored from the archive ([delete and restore a page](../notes/delete-and-restore-a-page.md)). No note is archived for a missing file until the workspace has synced since the app started or the workspace changed. When more than five notes have no file in one run (for example a sync tool that brought the index before the notes, or a partial restore), none is archived and their index entries stay: the list under the "Folder" row says "N notes have no file in the folder. Nothing was changed." with "Archive those notes", which archives the notes it counted that still have no file. In the same way, when more than five notes are gone (deleted elsewhere) in one run, none of their files is removed: the list says "N files belong to notes that are gone. Nothing was changed." with "Remove those files". A note file or task list that is there and cannot be read (a link to nothing, no permission) fails the run: it writes nothing to the folder and applies nothing from it, the "Folder" row shows the error, and a notice says "Couldn't write to the workspace folder: <error>". The next run tries again. When the app writes a note to a new path and finds a file there that the index does not track (made in another editor since the last read), it does not write over it: the note gets the next free name (" (2)", " (3)"), and the next run reads the other file as a new note. When the folder holds no note files at all but the index lists notes (for example a disk that is not mounted), the run stops with "The workspace folder has no notes in it. Nothing was changed." and archives nothing. Hidden files and folders (names starting ".") and the three task list files are ignored. Only `.md` files are notes; other files are left alone.

**Tasks.** `Tasks/Unscheduled.md`, `Tasks/Planned.md` and `Tasks/Done.md` hold one line per task in the Obsidian Tasks form: `- [ ] title #tag ⏫ ⏳ 2026-11-12 📅 2026-11-14 ✅ 2026-11-11`. Priority marks are 🔽, 🔼, ⏫. Lines the app can read are tasks; other lines (headings, notes) stay at the top of the file. An edit to a list updates the matching tasks, adds a task for each new line and deletes the task for each line that is gone. A line left as written is not touched; a line whose title is unchanged updates that task, even if it moved to another list; a line edited in place (same list, same position) updates the task at that position. A list file that is missing is written again. A leftover `Tasks/Inbox.md` is read as an ordinary note and deletes no tasks. Task lists already in a folder that joins the workspace, or in a folder whose index is lost, are copied under `.aquamarine/adopted/`, after the workspace's first sync since the app started, and only while notes can be written (an encrypted workspace whose keys are not loaded waits) and every list in the folder can be read. A folder with no lists gets them written after that first sync, whether or not notes can be written. Until then the app neither reads nor writes the task lists. No task list is written before the workspace's first sync since the app started or the workspace changed, since this device's copy may hold none of the workspace's tasks: a task added or changed offline is written to its list after that sync, not dropped. Lists are taken over, and note files removed or notes archived, only after a sync. The lists have the names the app writes, so they are taken as an earlier copy of its own, whether or not the folder has `.aquamarine`: no line adds, changes or completes a task, since a line may be a task renamed, completed or deleted since. The lists are written again from the tasks before the index records them, so a run that stops part way never later reads an old line as a new task. Edits made to the lists while the folder had no index are therefore not applied: they are kept in `.aquamarine/adopted/` and, for a list with a line that matches no task or a line whose tick differs from its task's (a task ticked in the file while it is open, or the other way round), in a note "<list> (earlier version)" holding its old text. The list under the "Folder" row then says "Task lines that match no task were kept as "<list> (earlier version)".". A line is matched to a task by the task's line as the app writes it, or else by its title. Once the index records the lists, edits to them are applied as above. The tasks themselves belong to [tasks](../tasks/).

**Settings files.** `.aquamarine/tasks.json` (every task as the server sends it), `layout.json` (the signed-in member's layout), `theme.css` (the member's custom CSS), `settings.json` (appearance and time preferences: theme, accent, font, density, panels, widget placement, theme tokens, theme style, themes, clock, week start and start page) and `sections.json` are written each run. Edits to them are not read back, except `sections.json`.

**Sections.** A section has no directory. `.aquamarine/sections.json` lists each section with its name, id and the top-level folders and notes it groups, by path ("Work" for a folder, "Ideas.md" for a note). If the user edits it, the app renames sections, makes sections with no known id, archives sections left out of the list, and moves the listed top-level items into sections. Paths inside folders are skipped. A file that is not valid JSON, or not a list, changes nothing.

**The index.** `.aquamarine/index.json` records, for each note, its file path, a hash of what was written, its title, its parent and its full text as last written or read; for each task list, which task each line is; and the workspace id. It decides whether a file changed. The text is plain, also for the notes of an encrypted workspace, and it is not removed with the `.md` file: an entry and its text stay in the index until a run drops the entry, and stay longer for a note locked on this device and for notes waiting on "Archive those notes". When the index is missing, cannot be read or belongs to another workspace, a file whose `aquamarine-id` names an active note of this workspace is matched to that note again, and the index is rebuilt; only the other files are adopted as new pages. With no index nothing tells an edit from an older copy of the folder (a backup or a clone), so a matched file is never sent as an edit. Once the note's text is on this device, the app compares the file with it, and until then it does not write over the file. A file that holds the note's text, apart from line endings, trailing blank lines and front matter the app wrote, becomes the note's file again, and the app rewrites its front matter. A file that differs is kept as a new note titled "<title> (from folder)" beside the note. The note keeps its text, and the app then writes that text to the file. One warning says how many files were kept this way: "N files in the workspace folder differed from their notes and were kept as new notes ending in "(from folder)"." A copy already made by a run that stopped before the index was written is not made again. When more than five files differ, none is kept and nothing changes, neither the files nor the notes: the list under the "Folder" row says "N files differ from your notes. Nothing was changed." with "Import as new notes", which keeps them all as "(from folder)" notes. Until then, any differing file waits for that choice, even when five or fewer are left, and deleting one of those files leaves its note as it is. A dismissed item comes back when another file starts to differ. An entry from an earlier version of the index that has no body is not treated as matched by id: an edit to its file is sent as usual.

**A folder that already has notes.** Joining the workspace keeps them: they become pages and stay at their paths, and a file already holding a note's body is not rewritten with frontmatter.

**Change.** "Change" makes another folder the workspace's folder and mirrors into it. The old folder keeps its files.

> Technical note: a note made from a file has a local id until the server accepts it; the index follows the id the server gives it. When a send fails, the file stays different from what was last written, so the next run tries again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| New folder | Makes `<picked>/<workspace name>`. | No effect. |
| Use existing folder | Uses the picked folder as is. | No effect. |
| Change (Settings) | Moves the mirror to another folder; the old folder keeps its files. | No effect. |
| Ctrl, Cmd, Shift or Alt with a click | No effect. | No effect. |
| "Double-click opens in a new tab" | No effect. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | No workspace folder; nothing is written. | Not applicable. |
| Desktop app | Everything here. | Same. |
| Encrypted workspace, key on this device | Notes are written decrypted into the folder, as plain Markdown. Edits are sent sealed. | No effect. |
| Encrypted workspace, note locked on this device | A locked note has no body on this device, so its file is not written. A file written earlier stays as it is, and so does its index entry with the text it was written from. | No effect. |
| Member (not owner) | Same as owner. Each member's device has its own folder, and the settings files hold that member's own look and layout. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the folder dialog; nothing changes. | Cannot cancel a run. |
| Click outside | Closes the dialog or does nothing. | No effect. |
| Navigate away | The run goes on in the background. | Same. |
| Switch workspace | The mirror follows the new workspace's folder. A workspace with no folder shows the "Workspace folder" screen. | The run in progress stops before its next write. A file edit not yet read stays in the folder and is read when that workspace is open again. A read edit not yet sent stays in the outbox, which is kept for that workspace and sent when it is open again ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | File edits stay on disk and are read at the next start. | Each file the app writes (notes, task lists, settings files, the index) is written to a copy named "<file>.aquamarine-tmp" beside it, then renamed over it, so a file is either the old one or the new one, never half written. The copy is made with the file's permissions where the desktop app can read them (not yet: it lacks the file system's stat permission, so a replaced file gets the default permissions). A file that is a symbolic link is written through the link instead, so the link stays; such a write can be cut short. When the rename is refused (on Windows, while another program has the file open), the app writes the file in place and removes the copy. A leftover copy is not read as a note; the next run that reads the folder removes the copy of a note file, and the next write replaces the copy of any other file. |
| Server unreachable | Files are written from what this device has. File edits are read and queued; they are sent when the server is back. Notes whose bodies this device never fetched keep their file and are fetched later. After a start with no network in a workspace whose notes are encrypted (or one this device never loaded online), note files are neither read nor written, so edited files stay as they are; the "Folder" row shows "Go online to unlock your notes." and a notice says "Couldn't write to the workspace folder: Go online to unlock your notes." (for a workspace this device never loaded online: "Go online once to finish setting up this workspace."). Task lists, settings files and attachments are still read and written, the task lists only after the first sync. It tries again on the next change. The same happens, with the reason, whenever this device cannot seal notes, for example before it is approved for the workspace's key. | Same. |
| Signed out | The folder and its files are left as they are. The records on this device are forgotten. | Same. |
| Key unavailable | Locked notes are not written. | Same. |
| Changed elsewhere | A change arrives by sync and is written to the file on the next run. | If a file edit and a server change meet, the conflict check decides ([conflict copies](../notes/conflict-copies.md)). |
| Deleted elsewhere | The note's file is removed, once the workspace has synced. A file edited since the app wrote it is kept and becomes a new note. When the files of more than five notes the app has no record of (not archived, not deleted on this device) would go at once, they are kept until "Remove those files". | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the folder holds the last complete write, plus any file edits not yet read.

## Interactions with other systems

**Permissions.** The folder is on the user's own disk; the app needs permission to read and write it. On Linux and macOS the desktop app may use everything in the folder except files and folders whose names start with "."; only `.aquamarine` is allowed by name, so `.git` and `.obsidian` stay closed to it. `.aquamarine` is allowed only in the workspace folders saved on this device and in a folder being made or chosen as one; a folder picked for an import, or any other pick, keeps its `.aquamarine` closed. A folder whose `.aquamarine` is a symbolic link is refused and gets no permission for it. A folder is saved on this device by the path it was picked by, together with the path it leads to once links are resolved, and only when the app may already use that resolved folder, so a path with "." or ".." parts, or a link that leads out of an allowed folder, is never saved. The app may then use the folder by both paths, so one reached through a link (a linked home folder, another mount) works now and after a restart. At start the picked path is allowed again only while it still leads to the saved resolved folder; when a link on it was changed since, only the resolved folder is allowed and the run fails with "Choose the folder again.". When the folder is not there (a drive not connected) at the first run of a start or the first run after a folder change, that run fails with "The workspace folder isn't there. Reconnect the drive or choose the folder again." and the next run checks again. A folder that goes away after that run fails later runs with the system's error text instead. Before the first run of each start, the workspace's folder is saved again through the same checks, which also adds the resolved path to a folder an earlier version saved by its picked path alone. A folder refused when chosen is taken off the saved list; the permission this session gave it lasts until the app closes, since it cannot be taken back. A failure shows in the "Folder" row as the error text. An edit sent from a file needs permission to edit pages, as any edit.

**Encryption.** The folder holds the plain text of notes the device can open, including notes of an encrypted workspace. See the [privacy model](../../privacy-model.md); whoever can read the disk can read them.

**Offline and sync.** Files are written from this device's copy, so the folder is current offline up to the last sync. Edits made to files offline are queued and sent later. See [records and sync](../foundations/records-and-sync.md).

**Other devices and members.** Each device writes its own folder. A note edited in the folder on one device reaches the others by sync.

**History and undo.** No undo in the folder. A file edit replaces the note's body on this device. Deleting a file archives the note, which can be restored; see Edge cases.

**Containers.** A folder page is a directory; a section is not. A new directory with notes in it makes a folder page, and its notes go under it, unless the directory is named after an existing folder or note, in which case they go under that page. Moving a note in the app moves its file, and moving a file moves its note.

**Archived and locked state.** Archived notes' files are removed on the next run after sync. Restoring writes them again.

**Workspace folder.** (This document.)

**Publishing.** Not shown in files. An edit to a published note's file marks the note "Changes not published" ([publishing](../notes/publishing.md)).

**Extensions.** Extension records are not written to the folder.

**AI and MCP.** No interaction.

**Notifications and webhooks.** A file edit that updates a note fires `page.updated` when it is sent.

**Preferences.** The folder holds `settings.json`, `layout.json` and `theme.css` as copies of the signed-in member's preferences; the preferences are not read back from them.

## Edge cases

- **Deleting a file archives its note.** Deleting a note in the app removes its file. Deleting every note file leaves the notes alone (the empty-folder guard above), and so does deleting more than five at once until "Archive those notes" is chosen.
- **Renaming or moving a file renames or moves its note.** A file renamed and edited before the next run is found by its `aquamarine-id` line: its note is moved and renamed, and the edit is sent. When the id line was also removed, such a file no longer matches, unless it only moved to another folder under the same name and kept most of its lines: otherwise its old note is archived and the file becomes a new note, which does not keep the old note's id, publication or backlinks. The old note can be restored from the archive. The user is not told.
- **Renaming a note in the app moves its file;** an edit made in the old file between the app's rename and the run is lost or becomes a duplicate. Not confirmed.
- **Numbered copies.** A file named "Plan (2).md" becomes a note titled "Plan" (the " (2)" is dropped).
- **A new directory** with notes in it makes a folder page, with its parent folders.
- **Frontmatter** of a file without it is not added to the file, unless the note changes; an adopted note keeps its text as is.
- **The index deleted or cut off.** Until the workspace's first sync since the app started, nothing is read from the folder and no note file or task list in it is written over. The notes are then matched to their files by the `aquamarine-id` line, or by the `id:` line an earlier version wrote when it names a note of this workspace, and no note is made twice for one file. A matched file that differs from its note is kept as "<title> (from folder)" and never changes the note, and the file is then written with the note's text; with more than five such files, nothing changes until "Import as new notes" is chosen. A file whose note was deleted becomes a new note; an `id:` line holding a note id (a UUID) is taken out of it, and any other `id:` line is the person's own and kept. A file whose note is archived is left alone, and the list under the "Folder" row says "1 file belongs to an archived note and was left alone." (or "N files belong to archived notes and were left alone."), once for each set of such files, also across restarts (the set is kept in the index). A file without an id line, or one whose id names no note of this workspace, becomes a new note: a copy of a note's file without its id line is such a file, and is duplicated. Task lists add no task, as described under Tasks.
- **Before the first sync with the index in place.** As after a start with no network, the app reads the folder, but a file whose `aquamarine-id`, or whose `id:` line from an earlier version, names a note this device has not loaded yet is left until the first sync, so no second note is made for it.
- **Switching workspace or signing out during a run.** While the app leaves a workspace, a run does nothing. A run already going stops before its next file write or note change, including while it takes over task lists; it writes nothing to the next workspace's folder, and in its own folder only the index, which records each file it wrote or removed before it stopped and nothing else, so the next run there makes, deletes and archives nothing because of the stop. Until the next workspace's first sync, its folder is read but no note file is removed, no task list written and no note archived. A run going when "Change" picks another folder for the same workspace finishes in the old folder; the new folder's run comes after it, with the new folder's own index.
- **Hidden entries and other files** are ignored.
- **Attachments** are written once at the top level of the folder under their own name, and removed when they are deleted in the app. Files added or changed in the folder are not uploaded; the copy goes one way only. A file whose name equals a note's path is not written.
- **A conflict copy** is written as "<title> (conflict copy).md" at the top level after the next run.
- **Large folders.** The first run fetches missing bodies six at a time.
- **Sections.** Deleting a section from `sections.json` archives it, and what it held moves up a level.

## Open questions and verification

- **Looks like a bug (low): a file renamed and edited with its id line removed** in one pass archives the note and makes a new one without telling the user (`clients/app/src/vault.ts` `pull`).
- **Gap: the folder's file permissions are not kept** when a file is replaced, because the desktop app is not granted the file system's stat permission (`clients/app/src-tauri/capabilities/default.json`).
- **Not confirmed.** Whether the desktop app's folder permission lets the rename over a file through on every platform (the Rust tests cover Linux paths, the app tests use a folder in memory); what the status shows while a run waits for a sync; whether the desktop webview's file watcher works on every platform.
- **Product call.** Whether to keep the plain text of an encrypted workspace on disk at all.
- Kept tests, `clients/app/test/vault.test.js`: "mirrors notes, tasks and workspace settings into the folder"; "never writes a page over a task list"; "sends a note edited in the folder to the server and keeps a new one"; "takes edits to the task lists in the folder instead of overwriting them"; "applies an edited sections.json to the sections"; "renames and moves a note whose file was renamed or moved, making the folder it went into"; "puts the note of a deleted file in the trash, unless every note file is gone"; "removes the file of a page that is gone"; "leaves alone a file outside the folder that the index names"; "adopts a folder that already has notes without overwriting or moving them"; "gives each workspace its own folder"; "keeps a note made in the folder while offline under the id the server gives it"; "adds a new task line once while this device cannot write notes"; "adds no task twice for task lists the app wrote when the folder's index is lost"; "sends nothing for a note file saved again with other line endings"; "finds the note of a file made in the folder when the next start no longer knows the id the server gave it"; "archives nothing, and asks, when more than five notes have no file"; "never writes a note over a file the folder's index does not track"; the three tests of a replaced file's mode, links and refused rename. The Rust tests in `clients/app/src-tauri/src/workspace_folders.rs` cover which paths the desktop app may use. The test "names files as the server's export does and fills in frontmatter" is owned by [rename a page](../notes/rename-a-page.md). No kept test covers the Settings row, the "Workspace folder" screen or the file watcher's error status.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
