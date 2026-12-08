# Workspace folder

## Summary

On the desktop app, every workspace has a folder on disk, the workspace folder. The app writes the workspace's notes into it as Markdown files, writes the task lists, settings and layout beside them, and reads back changes made to the files. The notes open as an Obsidian vault, and the app has them when the server is away. The server stays the record of truth.

The web app has no workspace folder: nothing in this document applies to it, and Settings shows no "Folder" row there.

The folder is chosen before anything else in a desktop workspace (the "Workspace folder" screen, see [navigation](../foundations/navigation.md)). After that it works without being asked: a run happens after changes, and the user can see its state in Settings, "Members and folder" tab, in the "Folder" row. Palette entry: "Open workspace folder" (aliases "files", "reveal") opens it in the system file manager; it is listed only on the desktop app.

The "Folder" row shows the path (the home directory shortened to "~"), a status line, and the buttons "Open", "Change" and, only when the last run failed, "Try again". The status reads "Not mirrored yet", "Writing", "Mirrored <time ago>", or the error text.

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

A folder that another workspace already uses is refused with "That folder belongs to <workspace name>. Each workspace needs its own folder." The check compares only the folder paths saved on this device for the user's workspaces, with trailing "/" removed; a folder used on another device, or inside another workspace's folder, is not detected ([bug triage](../bug-triage.md), #83). The picked folder is created if missing.

If the system cannot watch the folder (for example a permission or file-watch limit), the "Folder" row shows "Can't watch the folder for changes: <reason>". The app then reads the folder at every run instead of only after a file change, and the watcher is tried again.

### Ending at once

Cancelling the folder dialog does nothing. If no file differs from what the app last wrote, a run writes nothing; the status becomes "Mirrored <time ago>".

### Becoming extended

The status reads "Writing" while a run goes. A run first reads the folder (pull), then writes the store to it (mirror), so an edit made on disk is not overwritten. The first run on a new folder fetches the bodies of notes not yet on this device, six at a time.

### While extended

The user can keep using the app and editing files. Changes during a run start another run when this one ends. Switching workspace during a run stops it before it writes anything more, so one workspace's notes never land in another's folder.

### Finishing

**Notes to files.** Every active note (archived notes are not written) gets one file. Its path is its parents' titles (folders and notes that have subpages; sections are not part of the path) then its title and ".md". `\ / : * ? " < > |` in a title become `-`, and a title that starts with a dot gets a `-` as its first character instead (".env notes" is written as "-env notes.md"); a blank title becomes "Untitled"; two notes with the same path get " (2)", " (3)" before ".md". The content is the note's body. A body without frontmatter gets frontmatter from the page's tags, icon, category, date and updated day. Folders and sections are not files: a folder is a directory. A file stays at its path until its note's title or parent changes; then the file moves.

**Files to notes.** On each run, a note file that differs from what the app last wrote is read back. A changed file replaces the note's body and keeps the title, through the normal queue ([records and sync](../foundations/records-and-sync.md)); it goes through the usual conflict check ([conflict copies](../notes/conflict-copies.md)). A changed file that looks cut off (empty while the note had text, or under a fifth of a note longer than 200 characters) still replaces the note's body, but the note's text from before is first kept as a new top-level note titled "<title> (earlier version)", and a warning says "<path> in the workspace folder looks cut off. The note's earlier text was kept as "<title> (earlier version)"." A file with no known note becomes a new note titled by the file name without ".md" and without a trailing " (N)", placed under the page that its directory is named after (a folder or a note with that path). When a directory has no such page, the app makes a folder page for it, with its parent folders. A file that has moved or been renamed without other edits is found by its text, which still matches what the app last wrote: its note is renamed and moved to match (a note keeps its title when only the characters a file name cannot hold changed). A file whose note no longer exists also becomes a new note, in the same way, when its text differs from what the app last wrote (once the workspace has synced, since until then the note may only not be loaded yet); so does the file of a note made from the folder that this device lost before sending it, edited or not. A file whose only change is its line endings or trailing newlines counts as unchanged. The file of a note made on this device and then discarded (including a note the server refused) is not read back: the app removes it. If it was edited since, it is the person's text, so the next run reads it back once as a new note. The app never removes a note file whose text differs from what it last wrote. A file that has been deleted puts its note in the trash (archived); it can be restored from the archive ([delete and restore a page](../notes/delete-and-restore-a-page.md)). When the folder holds no note files at all but the index lists notes (for example a disk that is not mounted), the run stops with "The workspace folder has no notes in it. Nothing was changed." and archives nothing. Hidden files and folders (names starting ".") and the three task list files are ignored. Only `.md` files are notes; other files are left alone.

**Tasks.** `Tasks/Unscheduled.md`, `Tasks/Planned.md` and `Tasks/Done.md` hold one line per task in the Obsidian Tasks form: `- [ ] title #tag ⏫ ⏳ 2026-11-12 📅 2026-11-14 ✅ 2026-11-11`. Priority marks are 🔽, 🔼, ⏫. Lines the app can read are tasks; other lines (headings, notes) stay at the top of the file. An edit to a list updates the matching tasks, adds a task for each new line and deletes the task for each line that is gone. A line left as written is not touched; a line whose title is unchanged updates that task, even if it moved to another list; a line edited in place (same list, same position) updates the task at that position. A list file that is missing is written again. A leftover `Tasks/Inbox.md` is read as an ordinary note and deletes no tasks. Task lists already in a folder that joins the workspace are copied under `.aquamarine/adopted/` and their tasks are added once. The tasks themselves belong to [tasks](../tasks/).

**Settings files.** `.aquamarine/tasks.json` (every task as the server sends it), `layout.json` (the signed-in member's layout), `theme.css` (the member's custom CSS), `settings.json` (appearance and time preferences: theme, accent, font, density, panels, widget placement, theme tokens, theme style, themes, clock, week start and start page) and `sections.json` are written each run. Edits to them are not read back, except `sections.json`.

**Sections.** A section has no directory. `.aquamarine/sections.json` lists each section with its name, id and the top-level folders and notes it groups, by path ("Work" for a folder, "Ideas.md" for a note). If the user edits it, the app renames sections, makes sections with no known id, archives sections left out of the list, and moves the listed top-level items into sections. Paths inside folders are skipped. A file that is not valid JSON, or not a list, changes nothing.

**The index.** `.aquamarine/index.json` records, for each note, its file path, a hash of what was written, its title and its parent, and the workspace id. It decides whether a file changed. When the index is missing, cannot be read or belongs to another workspace, a file whose `aquamarine-id` names an active note of this workspace is matched to that note again, and the index is rebuilt; only the other files are adopted as new pages. With no index nothing tells an edit from an older copy of the folder (a backup or a clone), so a matched file is never sent as an edit. Once the note's text is on this device, the app compares the file with it, and until then it does not write over the file. A file that holds the note's text, apart from line endings, trailing blank lines and front matter the app wrote, becomes the note's file again, and the app rewrites its front matter. A file that differs is kept as a new note titled "<title> (from folder)" beside the note. The note keeps its text, and the app then writes that text to the file. One warning says how many files were kept this way: "N files in the workspace folder differed from their notes and were kept as new notes ending in "(from folder)"." A copy already made by a run that stopped before the index was written is not made again. When more than five files differ, none is kept and nothing changes, neither the files nor the notes: a warning says "N files in the folder differ from your notes. Nothing was changed." with "Import as new notes", which keeps them all as "(from folder)" notes. Until then, any differing file waits for that choice, even when five or fewer are left, and deleting one of those files leaves its note as it is. The warning shows again when another file starts to differ, and once each time the app starts. An entry from an earlier version of the index that has no body is not treated as matched by id: an edit to its file is sent as usual.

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
| Encrypted workspace, note locked on this device | A locked note has no body on this device, so its file is not written. Not confirmed whether an old file stays. | No effect. |
| Member (not owner) | Same as owner. Each member's device has its own folder, and the settings files hold that member's own look and layout. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the folder dialog; nothing changes. | Cannot cancel a run. |
| Click outside | Closes the dialog or does nothing. | No effect. |
| Navigate away | The run goes on in the background. | Same. |
| Switch workspace | The mirror follows the new workspace's folder. A workspace with no folder shows the "Workspace folder" screen. | The run in progress stops before its next write. A file edit not yet read stays in the folder and is read when that workspace is open again. A read edit not yet sent stays in the outbox, which is kept for that workspace and sent when it is open again ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | File edits stay on disk and are read at the next start. | Each note file and the index are written to a copy named "<file>.aquamarine-tmp" beside it, then renamed over it, so a file is either the old one or the new one, never half written. A leftover copy is not read as a note; the next run that reads the folder removes the copy of a note file, and the next write replaces the copy of the index. |
| Server unreachable | Files are written from what this device has. File edits are read and queued; they are sent when the server is back. Notes whose bodies this device never fetched keep their file and are fetched later. After a start with no network in a workspace whose notes are encrypted (or one this device never loaded online), edits in note files are not read in, and a run that would read them stops with "Go online to unlock your notes." before it writes any file, so the edited files stay as they are. It tries again on the next change. The run stops the same way, with the reason, whenever this device cannot seal notes, for example before it is approved for the workspace's key. | Same. |
| Signed out | The folder and its files are left as they are. The records on this device are forgotten. | Same. |
| Key unavailable | Locked notes are not written. | Same. |
| Changed elsewhere | A change arrives by sync and is written to the file on the next run. | If a file edit and a server change meet, the conflict check decides ([conflict copies](../notes/conflict-copies.md)). |
| Deleted elsewhere | The note's file is removed, once the workspace has synced. A file edited since the app wrote it is kept and becomes a new note. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the folder holds the last complete write, plus any file edits not yet read.

## Interactions with other systems

**Permissions.** The folder is on the user's own disk; the app needs permission to read and write it. On Linux and macOS the desktop app may use everything in the folder except files and folders whose names start with "."; only `.aquamarine` is allowed by name, so `.git` and `.obsidian` stay closed to it. A failure shows in the "Folder" row as the error text. An edit sent from a file needs permission to edit pages, as any edit.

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

- **Deleting a file archives its note.** Deleting a note in the app removes its file. Deleting every note file leaves the notes alone (the empty-folder guard above).
- **Renaming or moving a file renames or moves its note,** provided the file's text is still what the app last wrote. A file renamed and edited before the next run no longer matches: its old note is archived and the file becomes a new note, which does not keep the old note's id, publication or backlinks. The old note can be restored from the archive. The user is not told.
- **Renaming a note in the app moves its file;** an edit made in the old file between the app's rename and the run is lost or becomes a duplicate. Not confirmed.
- **Numbered copies.** A file named "Plan (2).md" becomes a note titled "Plan" (the " (2)" is dropped).
- **A new directory** with notes in it makes a folder page, with its parent folders.
- **Frontmatter** of a file without it is not added to the file, unless the note changes; an adopted note keeps its text as is.
- **The index deleted or cut off.** The notes are matched to their files by the `aquamarine-id` line and nothing is duplicated. A matched file that differs from its note is kept as "<title> (from folder)" and never changes the note; with more than five such files, nothing changes until "Import as new notes" is chosen. A file whose note was deleted or archived becomes a new note. A file without that line, or one whose id names no note of this workspace, becomes a new note.
- **Hidden entries and other files** are ignored.
- **Attachments** are written once at the top level of the folder under their own name, and removed when they are deleted in the app. Files added or changed in the folder are not uploaded; the copy goes one way only. A file whose name equals a note's path is not written.
- **A conflict copy** is written as "<title> (conflict copy).md" at the top level after the next run.
- **Large folders.** The first run fetches missing bodies six at a time.
- **Sections.** Deleting a section from `sections.json` archives it, and what it held moves up a level.

## Open questions and verification

- **Looks like a bug: a folder "owned" by another workspace is detected only from saved paths on this device** ([bug triage](../bug-triage.md), #83), and a path ending in `\` is not stripped (#73).
- **Looks like a bug (low): a rename and an edit in one pass archive the note and make a new one** without telling the user (`clients/app/src/vault.ts` `pull`).
- **Not confirmed.** What happens to a locked note's existing file; whether the desktop app's folder permission lets the rename over a file through on every platform (the tests use a folder in memory); what the status shows while a run waits for a sync; whether the desktop webview's file watcher works on every platform.
- **Product call.** Whether to keep the plain text of an encrypted workspace on disk at all.
- Kept tests, `clients/app/test/vault.test.js`: "mirrors notes, tasks and workspace settings into the folder"; "never writes a page over a task list"; "sends a note edited in the folder to the server and keeps a new one"; "takes edits to the task lists in the folder instead of overwriting them"; "applies an edited sections.json to the sections"; "renames and moves a note whose file was renamed or moved, making the folder it went into"; "puts the note of a deleted file in the trash, unless every note file is gone"; "removes the file of a page that is gone"; "leaves alone a file outside the folder that the index names"; "adopts a folder that already has notes without overwriting or moving them"; "gives each workspace its own folder"; "keeps a note made in the folder while offline under the id the server gives it". The test "names files as the server's export does and fills in frontmatter" is owned by [rename a page](../notes/rename-a-page.md). No kept test covers the Settings row, the "Workspace folder" screen or the file watcher's error status.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
