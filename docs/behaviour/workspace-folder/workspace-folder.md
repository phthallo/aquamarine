# Workspace folder

## Summary

On the desktop app, every workspace has a folder on disk, the workspace folder. The app writes the workspace's notes into it as Markdown files, writes the task lists, settings and layout beside them, and reads back changes made to the files. The notes open as an Obsidian vault, and the app has them when the server is away. The server stays the record of truth.

The web app has no workspace folder: nothing in this document applies to it, and Settings shows no "Folder" row there.

The folder is chosen before anything else in a desktop workspace (the "Workspace folder" screen, see [navigation](../foundations/navigation.md)). After that it works without being asked: a run happens after changes, and the user can see its state in Settings, "Workspace" tab, in the "Folder" row. Palette entry: "Open workspace folder" (aliases "files", "reveal") opens it in the system file manager.

The "Folder" row shows the path (the home directory shortened to "~"), a status line, and the buttons "Open", "Change" and, only when the last run failed, "Retry". The status reads "Not mirrored yet", "Writing", "Mirrored <time ago>", or the error text.

Each workspace needs its own folder. The Workspaces list in the sidebar menu shows each workspace's folder, or "No folder yet".

## The simple case

The user signs in on the desktop app and reaches the "Workspace folder" screen, which says "Notes already in a folder are kept." They press "New folder", pick a parent such as `~/Documents`, and the app makes `~/Documents/<workspace name>`. Within a moment the folder holds one `.md` file per note, folders named after parent pages, `Tasks/Inbox.md`, `Tasks/Planned.md`, `Tasks/Done.md`, and a hidden `.aquamarine` folder. They open it in Obsidian, edit "Trip plan.md" and save. A few seconds later the note in the app shows the edit.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NoFolder
    NoFolder --> Reading: folder chosen (New folder or Use existing folder)
    Reading --> Writing: files read, store updated
    Writing --> Idle: store written to files ("Mirrored <time>")
    Idle --> Reading: file changed on disk, or store changed
    Writing --> Error: read or write fails (status shows the error)
    Error --> Reading: Retry, or the next change
    Idle --> Reading: Change (another folder chosen)
```

### Starting

A run starts in these ways:

- Choosing the folder. "New folder" asks "Choose where to make the workspace folder" and makes `<picked>/<workspace name>` (with the characters `\ / : * ? " < > |` in the name replaced by `-`). "Use existing folder" asks "Choose the workspace folder" and uses the picked folder as is. Both are on the "Workspace folder" screen, which also offers "Sign out". "Change" in Settings asks "Move the workspace to another folder".
- A change in the app's records, 300 ms after the last change in a burst, once a sync is not running.
- A change to a file or folder inside the workspace folder, watched by the app (same 300 ms wait).
- "Retry" in Settings.

A folder that another workspace already uses is refused with "That folder belongs to <workspace name>. Each workspace needs its own folder." The picked folder is created if missing.

### Ending at once

Cancelling the folder dialog does nothing. If no file differs from what the app last wrote, a run writes nothing; the status becomes "Mirrored <time ago>".

### Becoming extended

The status reads "Writing" while a run goes. A run first reads the folder (pull), then writes the store to it (mirror), so an edit made on disk is not overwritten. The first run on a new folder fetches the bodies of notes not yet on this device, six at a time.

### While extended

The user can keep using the app and editing files. Changes during a run start another run when this one ends. Switching workspace during a run stops it before it writes anything more, so one workspace's notes never land in another's folder.

### Finishing

**Notes to files.** Every active note (archived notes are not written) gets one file. Its path is its parents' titles (folders and notes that have subpages; sections are not part of the path) then its title and ".md". `\ / : * ? " < > |` in a title become `-`, and a title that starts with a dot gets a `-` as its first character instead (".env notes" is written as "-env notes.md"); a blank title becomes "Untitled"; two notes with the same path get " (2)", " (3)" before ".md". The content is the note's body. A body without frontmatter gets frontmatter from the page's tags, icon, category, date and updated day. Folders and sections are not files: a folder is a directory. A file stays at its path until its note's title or parent changes; then the file moves.

**Files to notes.** On each run, a note file that differs from what the app last wrote is read back. A changed file replaces the note's body and keeps the title, through the normal queue ([records and sync](../foundations/records-and-sync.md)); it goes through the usual conflict check ([conflict copies](../notes/conflict-copies.md)). A file with no known note becomes a new note titled by the file name without ".md" and without a trailing " (N)", placed under the page that its directory is named after (a folder or a note with that path) or at the top level when there is none. Hidden files and folders (names starting ".") and the three task list files are ignored. Only `.md` files are notes; other files are left alone.

**Tasks.** `Tasks/Inbox.md`, `Tasks/Planned.md` and `Tasks/Done.md` hold one line per task in the Obsidian Tasks form: `- [ ] title #tag ⏫ ⏳ 2026-11-12 📅 2026-11-14 ✅ 2026-11-11`. Priority marks are 🔽, 🔼, ⏫. Lines the app can read are tasks; other lines (headings, notes) stay at the top of the file. An edit to a list updates the matching tasks, adds a task for each new line and deletes the task for each line that is gone. A line left as written is not touched; a line whose title is unchanged updates that task, even if it moved to another list; a line edited in place (same list, same position) updates the task at that position. A list file that is missing is written again. Task lists already in a folder that joins the workspace are copied under `.aquamarine/adopted/` and their tasks are added once. The tasks themselves belong to [tasks](../tasks/).

**Settings files.** `.aquamarine/tasks.json` (every task as the server sends it), `layout.json`, `theme.css` (the workspace's custom CSS), `settings.json` (appearance and time preferences) and `sections.json` are written each run. Edits to them are not read back, except `sections.json`.

**Sections.** A section has no directory. `.aquamarine/sections.json` lists each section with its name, id and the top-level folders and notes it groups, by path ("Work" for a folder, "Ideas.md" for a note). If the user edits it, the app renames sections, makes sections with no known id, archives sections left out of the list, and moves the listed top-level items into sections. Paths inside folders are skipped. A file that is not valid JSON, or not a list, changes nothing.

**The index.** `.aquamarine/index.json` records, for each note, its file path, a hash of what was written, its title and its parent, and the workspace id. It decides whether a file changed. A folder whose index belongs to another workspace, or has none, has all its notes adopted as new pages.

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
| Member (not owner) | Same as owner. Each member's device has its own folder. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the folder dialog; nothing changes. | Cannot cancel a run. |
| Click outside | Closes the dialog or does nothing. | No effect. |
| Navigate away | The run goes on in the background. | Same. |
| Switch workspace | The mirror follows the new workspace's folder. A workspace with no folder shows the "Workspace folder" screen. | The run in progress stops before its next write. A file edit not yet read, or a read edit not yet sent, is lost with the outbox ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | File edits stay on disk and are read at the next start. | A file half written may be incomplete. Not confirmed. |
| Server unreachable | Files are written from what this device has. File edits are read and queued; they are sent when the server is back. Notes whose bodies this device never fetched keep their file and are fetched later. | Same. |
| Signed out | The folder and its files are left as they are. The records on this device are forgotten. | Same. |
| Key unavailable | Locked notes are not written. | Same. |
| Changed elsewhere | A change arrives by sync and is written to the file on the next run. | If a file edit and a server change meet, the conflict check decides ([conflict copies](../notes/conflict-copies.md)). |
| Deleted elsewhere | The note's file is removed, once the workspace has synced. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the folder holds the last complete write, plus any file edits not yet read.

## Interactions with other systems

**Permissions.** The folder is on the user's own disk; the app needs permission to read and write it. A failure shows in the "Folder" row as the error text. An edit sent from a file needs permission to edit pages, as any edit.

**Encryption.** The folder holds the plain text of notes the device can open, including notes of an encrypted workspace. See the [privacy model](../../privacy-model.md); whoever can read the disk can read them.

**Offline and sync.** Files are written from this device's copy, so the folder is current offline up to the last sync. Edits made to files offline are queued and sent later. See [records and sync](../foundations/records-and-sync.md).

**Other devices and members.** Each device writes its own folder. A note edited in the folder on one device reaches the others by sync.

**History and undo.** No undo. Overwrite: a file edit replaces the note's body on this device. Deleting a file does not delete the note; see Edge cases.

**Containers.** A folder page is a directory; a section is not. A new directory with notes in it does not make a folder page; the notes become pages at the top level unless the directory is named after an existing folder or note. Moving a note in the app moves its file.

**Archived and locked state.** Archived notes' files are removed on the next run after sync. Restoring writes them again.

**Workspace folder.** (This document.)

**Publishing.** Not shown in files. An edit to a published note's file marks the note "Changes not published" ([publishing](../notes/publishing.md)).

**Extensions.** Extension records are not written to the folder.

**AI and MCP.** No interaction.

**Notifications and webhooks.** A file edit that updates a note fires `page.updated` when it is sent.

**Preferences.** The folder holds `settings.json` and `layout.json` as copies; the preferences are not read back from them.

## Edge cases

- **Deleting a file does not delete the note.** The note stays in the app and its file is not written again until the note changes. Deleting a note in the app removes its file.
- **Renaming a file creates a new note.** The file with the new name becomes a note titled by it; the original note stays in the app and its file is not written again until it changes. Moving a file to another directory creates a new note the same way.
- **Renaming a note in the app moves its file;** an edit made in the old file between the app's rename and the run is lost or becomes a duplicate. Not confirmed.
- **Numbered copies.** A file named "Plan (2).md" becomes a note titled "Plan" (the " (2)" is dropped).
- **A new directory** with notes in it creates no folder page.
- **Frontmatter** of a file without it is not added to the file, unless the note changes; an adopted note keeps its text as is.
- **The index deleted.** All notes in the folder are adopted again as new pages, so every note appears twice. Not confirmed.
- **Hidden entries and other files** are ignored.
- **A conflict copy** is written as "<title> (conflict copy).md" at the top level after the next run.
- **Large folders.** The first run fetches missing bodies six at a time.
- **Sections.** Deleting a section from `sections.json` archives it, and what it held moves up a level.

## Open questions and verification

- **Looks like a bug: deleting a file in the folder does nothing in the app, and the file is not brought back.** The note stays, with no file, until it is edited (`clients/app/src/vault.ts` `mirror` and `put`).
- **Looks like a bug: renaming a file duplicates the note.** The renamed file becomes a new note and the old note stays (`clients/app/src/vault.ts` `pull`).
- **Looks like a bug: a new directory does not make a folder page.** Notes in a directory the app does not know become top-level pages, so the folder structure made on disk is not kept in the app (`clients/app/src/vault.ts` `parentFor`).
- **Not confirmed.** What happens to a locked note's existing file; a window closed during a file write; what the status shows while a run waits for a sync.
- **Product call.** Whether file deletion and rename should delete or rename the note, and whether to keep the plain text of an encrypted workspace on disk at all.
- Kept tests, `clients/app/test/vault.test.js`: "mirrors notes, tasks and workspace settings into the folder"; "sends a note edited in the folder to the server and keeps a new one"; "takes edits to the task lists in the folder instead of overwriting them"; "applies an edited sections.json to the sections"; "removes the file of a page that is gone"; "adopts a folder that already has notes without overwriting or moving them"; "gives each workspace its own folder"; "keeps a note made in the folder while offline under the id the server gives it". The test "names files as the server's export does and fills in frontmatter" is owned by [rename a page](../notes/rename-a-page.md). No kept test covers the Settings row, the "Workspace folder" screen, a deleted or renamed file, or a new directory.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
