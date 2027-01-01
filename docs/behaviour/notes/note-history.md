# Note history

## Summary

The server keeps earlier text of each note. "History" in the note's … menu, or the palette command "Note history", opens a dialog that lists those versions and shows the picked one against the note as it is now. A version can be given a name, which keeps it until the name is removed. "Restore this version" makes the version's title and body the note's text, with Undo. The link "Activity for this note" at the dialog's foot, shown also when there are no earlier versions, closes the dialog and opens the note's History in [Activity](../shell/activity.md): who changed it and when. A note's context menu has no "History" row of its own, so "History" on a note always means this dialog.

## The simple case

The user rewrites a paragraph in the morning and regrets it in the afternoon. They open the note's … menu and choose "History". The dialog lists "Today 09:40", "Yesterday 18:12" and older times. The newest is picked; its preview shows the text that would go struck through in red and the text that would come back highlighted. They pick "Today 09:40" and press "Restore this version". The dialog closes, the editor shows the old paragraph, and a note says "Restored an earlier version" with Undo.

## When a version is kept

- A save that changes a note's title or body keeps the text it replaces, unless the note already has a version from the last 10 minutes. A burst of saves while typing therefore keeps one version, the text from before the burst. When a member saves after an AI run, an extension or another app wrote, or the other way round, the replaced text of a note that isn't encrypted is kept whatever the time. Restoring a version always keeps the text it replaces. An API client can ask for the same with `keep_version`. For one note and one token that keeps a version at most once in 10 minutes, unless something else changed the text in between.
- A blank note keeps no version, so a new note's first save keeps nothing.
- Each note keeps its newest 50 unnamed versions; older ones are deleted as new ones are kept. Named versions don't count towards the 50, and neither do those kept within 10 minutes of the one before, of which the newest 50 stay too. The version that is being restored isn't deleted to make room for the text it replaces: the next oldest goes.
- The time listed is when the note last held that text, on the workspace's clock.
- Every way of saving counts: the editor, the workspace folder, the AI, the API and MCP.
- Deleting a note for good deletes its versions, named ones too. Archiving keeps them.

## Named versions

- **Save the current text.** With "Current" picked, "Save version" opens a field for the name. "Save" keeps the note's text as it is now under that name. The button is disabled for a blank note.
- **Name an earlier version.** With an unnamed version picked, "Add name" opens the same field above the preview.
- **Rename.** With a named version picked, the pencil opens the field with its name. "Remove name" makes it an unnamed version again, with Undo. It then counts towards the 50, so the next version kept can push it out. Ctrl/Cmd+Z undoes the removal while the notice shows.
- **Limits.** A note has up to 20 named versions. At 20, "Add name" is hidden, "Save version" is disabled, and the dialog says "This note has 20 named versions. Remove a name to save another." A name has up to 100 characters.
- Escape or "Cancel" closes the field with nothing saved, and the dialog stays open. While a name is being saved, neither does anything. Picking another version during a save doesn't stop the save, and the picked version stays picked.
- The list shows a name above its time, and stays in order of time.

## Encrypted notes

In a workspace whose notes are end-to-end encrypted, a version is the ciphertext the note had, and the device opens it with the pages key. Names are encrypted too. A device without the key lists "Encrypted name" for a named version, and its preview says "This note is end-to-end encrypted and this device has no key for it." A name or text that the server sends unencrypted reads the same way, because no device wrote it. "Encrypted name" can't be renamed or removed.

Turning encryption on, and every later move of the notes to a new key, deletes the unnamed versions of every note in the workspace. Plain versions would otherwise outlive the move, and sealed ones would be under the key the move drops. The device encrypts the named versions again with the new key and sends them with the notes. The server makes the whole change at once: if a named version is missing, was renamed meanwhile or isn't encrypted, it refuses the move and keeps every version as it was.

The question before such a move says how many versions are deleted and how many are kept, and counts the earlier versions of files, which the move also deletes: "312 unnamed versions of notes are deleted. 4 named versions are kept. 9 earlier versions of files are deleted." When a member leaves, the notes move to a new key with no question. Someone who loses their account key loses their named versions with their notes.

## Restoring

- Opening History first saves an edit still in the editor, so the restored text is not overwritten by it.
- Restoring saves the version's title and body as an ordinary edit. The text it replaces is kept as a version, also when the note already has one from the last 10 minutes.
- Undo changes nothing once the note was edited after the restore: "This was edited after the change, so undo would lose that edit. The text from before the restore is in History." Redo refuses in the same way after an edit that followed the undo.
- The sentence about History shows only when the server kept that text. It is left out while the restore waits to be sent, and when the note was blank. When another device saved the note before the restore arrived, and its changes were merged in, Undo says "Another device changed this note before the restore was saved, so undo would lose that change." When the server refused the restore, it says "The restore wasn't saved, so there is nothing to undo."
- Redo of a restore keeps the text it replaces as a version too, as the restore does.
- On a device that has no key for the note, Undo and Redo of a restore change nothing and say "This note is end-to-end encrypted and this device has no key for it. Approve this device in Settings > Encryption." They work again once it has the key.
- Undo and Redo of a restore say "This note was deleted." once the note was deleted for good. The next Ctrl/Cmd+Z then undoes the change before it.
- The editor shows the restored text at once.

## On a phone

At 600 px or narrower the list is above the preview. The preview has no scrolling of its own: the dialog scrolls.

## Ending

Escape, a click outside or "Close" shuts the dialog. Names already saved stay.

## Errors

- Offline, or when the server does not answer, the dialog says "Couldn't load this note's history. Check your connection and try again."
- A note with no versions shows "No earlier versions yet" under "Current", which can still be saved as a named version.
- "Save version" while the note has an edit that the server doesn't have yet saves nothing and says "Not saved: this note has edits that haven't synced yet."
- "Save version" when another device has changed the note since the dialog showed it saves nothing and says "Not saved: this note changed on another device. Check its text, then save again." The preview then shows the new text, and the field keeps the name.
- "Restore this version" when the note's text is no longer the one in the comparison changes nothing and says "Not restored: this note changed on another device. Check the comparison, then restore again." The preview then compares with the new text.
- A restore the server refuses leaves the note as it was and shows the error.
