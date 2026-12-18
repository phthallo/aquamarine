# Note history

## Summary

The server keeps earlier text of each note. "History" in the note's … menu, or the palette command "Note history", opens a dialog that lists those versions and shows the picked one against the note as it is now. "Restore this version" makes the version's title and body the note's text, with Undo. The link "Activity for this note" at the dialog's foot, shown also when there are no earlier versions, closes the dialog and opens the note's History in [Activity](../shell/activity.md): who changed it and when. A note's context menu has no "History" row of its own, so "History" on a note always means this dialog.

## The simple case

The user rewrites a paragraph in the morning and regrets it in the afternoon. They open the note's … menu and choose "History". The dialog lists "Today 09:40", "Yesterday 18:12" and older times. The newest is picked; its preview shows the text that would go struck through in red and the text that would come back highlighted. They pick "Today 09:40" and press "Restore this version". The dialog closes, the editor shows the old paragraph, and a note says "Restored an earlier version" with Undo.

## When a version is kept

- A save that changes a note's title or body keeps the text it replaces, unless the note already has a version from the last 10 minutes. A burst of saves while typing therefore keeps one version, the text from before the burst.
- A blank note keeps no version, so a new note's first save keeps nothing.
- Each note keeps its newest 50 versions; older ones are deleted as new ones are kept.
- The time listed is when the note last held that text, on the workspace's clock.
- Every way of saving counts: the editor, the workspace folder, the AI, the API and MCP.
- Deleting a note for good deletes its versions. Archiving keeps them.

## Encrypted notes

In a workspace whose notes are end-to-end encrypted, a version is the ciphertext the note had, and the device opens it with the pages key. A device without the key sees "This note is end-to-end encrypted and this device has no key for it." in the preview.

Turning encryption on, and every later move of the notes to a new key, deletes every version in the workspace. Plain versions would otherwise outlive the move, and sealed ones would be under the key the move drops. History starts again from the move.

## Restoring

- Opening History first saves an edit still in the editor, so the restored text is not overwritten by it.
- Restoring saves the version's title and body as an ordinary edit. That edit can itself keep the text it replaces as a version, under the 10-minute rule above; Undo puts the text back either way.
- The editor shows the restored text at once.

## Ending

Escape, a click outside or "Close" shuts the dialog with nothing changed.

## Errors

- Offline, or when the server does not answer, the dialog says "Couldn't load this note's history. Check your connection and try again."
- A note with no versions shows "No earlier versions yet" and "Earlier text is kept when you edit this note, at most once every 10 minutes."
- A restore the server refuses leaves the note as it was and shows the error.
