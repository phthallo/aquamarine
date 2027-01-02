# Files: PDFs, images, videos, sounds, versions and annotation

## Summary

A PDF or an image attached to a note or a canvas opens in the file viewer, a dialog over the app. A PDF shows its pages, and text selected on a page can be highlighted; each highlight keeps the passage it marks, so it still finds that passage in a new version of the file. Any file can get a new version under the same name, and its earlier versions stay in "History", where one can be compared with the current file and restored. An image can be annotated: "Annotate" makes a canvas drawn over the image, to write on with the pen and put cards on.

A video or a sound plays in the note that embeds it, and in the viewer. Other files download.

## The simple case

The user has a paper as `paper.pdf` in a note. In read mode they click the link. The viewer opens with the file name at the top, the pages below it, and the highlights list beside them ("No highlights"). They select a sentence on page 3, and a "Highlight" button appears above it. They press it: the sentence is tinted, the list shows it with "Page 3", and a note says "Highlighted" with Undo.

A week later the author sends a corrected paper. The user opens `paper.pdf`, chooses "New version" and picks the new file. The pages are redrawn from the new bytes, a note says "Added a new version of paper.pdf" with Undo, and the highlight is now on page 4, where the sentence moved. "History" lists the earlier version by the time it was saved and shows its pages beside the current ones.

## Opening a file

- In read mode, a click on a link to a stored file, or on an embedded image, opens it (`clients/app/src/screens/pages.tsx`, `Reader`, `click`).
- In the editor, Ctrl+click (Cmd+click on macOS) on a file link or an embedded file opens it (`clients/app/src/editor/rich.ts`, `handleClickOn`). An embedded file that is not stored does nothing, and is never made into a note.
- On a canvas, the name on a file card, or Enter or a double-click on the card, opens it (`clients/app/src/canvas/cards/index.tsx`, `FileCard`; `clients/app/src/canvas/canvas_page.tsx`, `open`).
- A PDF (by type `application/pdf` or a `.pdf` name), an image, a video or a sound opens in the viewer; any other file downloads (`clients/app/src/screens/file_view.tsx`, `openFile`).
- The viewer and pdf.js load only when a file opens, so they add nothing to the app's start.

The header holds the file name and the actions. For a PDF: "Zoom out" and "Zoom in" as icon buttons around the zoom level (such as "100%"), then "Highlights" (shows or hides the list) and "History". For an image: "Annotate" and "History". For a video or a sound: "History". "New version", "Download" and "Add to Saved" ([Saved](../extensions/saved.md)) are in the "More file actions" menu; the last is left out where the person turned Saved off. In a narrow window, "History" moves into that menu when it stops fitting. Escape, a click outside or the close button shuts the viewer.

## What else has the file

A note, a canvas, a task or a saved file with the same file as another shows it under "Links here" or "Linked from" with a paperclip and "Same file" ([about a record](../ai/about.md#the-same-file)).

## Videos and sounds

- `![[clip.mp4]]` shows as a card: a video's picture with its length, or a name and a length (`clients/app/src/media_card.ts`). A press loads the whole file, opens it on this device and plays it in the card's place with the browser's own controls (`clients/app/src/ui/media_player.tsx`). Nothing is loaded before that. A file that can't be loaded says "Couldn't open <name>. Try again."
- The picture, at most 160 px and 4,000 base64 characters, and the length are made on the device that adds the file, before the upload (`clients/app/src/media_preview.ts`). They go up after the file, in the body of a request of their own. Where notes are encrypted they are sealed with the file's name. A file added before 31 December 2026, by another program from a format that the browser can't read or on a server from before that date has none, and shows by name.
- A file that this browser can't play, such as an HEVC video in some browsers, reads "This file can't be played here" with "Download".
- `<video>` and `<audio>` written in a note's HTML are removed, and a published note reads "File not available" in place of one.
- The Android app has no full-screen button.

## Reading a PDF

- Pages are drawn as they scroll into view, and pages far from the view are released, so a long file stays light.
- The page in view is shown as "3 / 12" at the bottom left.
- Text can be selected as in any page. The colours of the file are its own, in every theme.
- Nothing is fetched while a PDF is read: no fonts, character maps or other files from a web address. A PDF that needs a font it does not carry is drawn with the system's fonts.

## Highlights

- Selecting text within one page shows a "Highlight" button above the selection. A selection across two pages shows nothing.
- A highlight keeps its page, the boxes it covers and the passage: the selected text with up to 32 characters before and after it, compared with runs of spaces and line breaks counted as one space (`clients/app/src/pdf/anchor.ts`).
- When the file opens, each highlight is drawn where its passage is. It looks on its own page first and then on every page; of several places with the same words, the one whose surroundings match best wins. A highlight whose passage is no longer in the file is listed as "Not in this version" and drawn nowhere. If the page has no text layer, as in a scan, the stored boxes are drawn.
- The list beside the pages shows each highlight's passage and page, in page order. A click goes to the page. On a narrow screen the list covers the pages from the side until "Highlights" is pressed again; on a screen 900 px wide or more it starts open.
- A tap on a highlight in the pages shows "Remove highlight" above it; the list has a remove button on each row. Removing says "Removed a highlight" with Undo.
- Adding says "Highlighted" with Undo.
- The highlights of all files are listed in the [Highlights tab of Saved](../extensions/saved.md#the-highlights-tab). A click there opens the file at that highlight. One that isn't in this version opens the page it was made on.

Highlights are records of the Highlights extension (`community/highlights`, collection `highlights`). The first highlight installs and turns on the extension by itself, with no prompt, because it asks for no access (`clients/app/src/extensions/host.ts`, `ensureOfficial`). It is part of the app, so Settings › Extensions, the gallery and the "turned on from your other devices" note leave it out. A person who turned it off or signed out its token when it was listed gets it back when a PDF opens and the workspace has highlights. Its collection is still listed under Settings › Encryption. A server whose extension index is not its own can't turn it on, and the highlight is not saved.

## Files from extensions

An extension can store an image as a workspace file with `files.put(image, { attach: true, name })` (`clients/app/src/extensions/host.ts`, `attachImage`). It goes up as an image added to a note does: under its own name, renamed when the name is taken, plain where notes are plain and encrypted on the device under the notes' key where they are encrypted. It then opens in the viewer, gets new versions and history, and shows in a note that embeds it, like any other file. The extension can't delete it, since a note may show it. Its own images, stored without `attach`, are encrypted under a key in its record, up to 10 MB each, and never appear among the workspace's files. Both count against the workspace's file storage. See the [extension API](../../extensions/api.md#aquamarinefiles).

Highlights are not References records. WP 5.3 builds References as its own extension (`community/refs`) and links to highlights; it does not take this extension over.

## Encrypted workspaces

Where notes are end-to-end encrypted:

- The viewer decrypts the file on this device, as the note does. The plain bytes are never sent anywhere.
- Before the first highlight is saved, the `highlights` collection is encrypted under a new key. If that fails, the highlight is not saved and the viewer says "Highlights couldn't be encrypted, so this one wasn't saved." A highlight's passage is text of a sealed file, so it is never sent in plain form (`clients/app/src/pdf/highlights.ts`, `sealIfNeeded`). The server also refuses a plain highlight in an encrypted collection.
- A new version is encrypted on the device with a new file key, sealed under the pages key for the same attachment id (`clients/app/src/attachments.ts`, `replace`). The server refuses a plain new version of a sealed file, and a sealed one of a plain file.

## New versions and history

- "New version" picks a file from the device. It takes the place of the current bytes under the same name and id, so every note, canvas card and published page that links the file shows the new one. The bytes it replaces become a version (`crates/aquamarine-server/src/routes/attachments.rs`, `replace`).
- Undo after "Added a new version of …" restores the replaced bytes.
- Each file keeps its newest 20 versions; older ones are deleted as new ones are kept.
- "History" lists the versions, newest first, by when each became the file's bytes. Versions saved in the same minute show seconds too, and versions saved in the same second also show their size. The picked version is shown beside "Current": an image as itself, a PDF a page at a time with "Previous page" and "Next page", any other file by its type and size. A file with no versions shows "No earlier versions yet".
- "Restore this version" makes the picked version the file's bytes again. The bytes it replaces become a version, so nothing is lost, and the note "Restored an earlier version of …" has Undo.
- A version saved while the file was plain can't be restored after the file was encrypted: the server answers "This version was saved before the file was encrypted, so it can't be restored".
- Two devices replacing the same file at once: the second is refused with "this file was encrypted or replaced meanwhile; try again".
- A version takes storage only for bytes no other file or version already holds.
- Turning encryption on for notes, and every later move of the notes to a new key, deletes every file's earlier versions in the workspace, as it deletes the unnamed versions of notes (`crates/aquamarine-server/src/routes/extension_encryptions.rs`, `update`).
- A published note keeps showing the image as it was when it was published. "Update" on the publication shows the current version.
- Deleting a file deletes its versions.

## Annotating an image

- "Annotate" in the viewer of an image opens the canvas already drawn over that image, found by the file its background names rather than by its title, so a renamed canvas is still found. Only when there is none, or it is archived, does it make a new canvas named "<image name> annotated" at the top level of Notes (`clients/app/src/canvas/annotate.ts`).
- The image is the canvas's background: at the top-left corner, at its own size up to 2400 canvas units on its longer side. It can't be selected, moved or erased, and pen strokes, cards and arrows go on top of it. The canvas's dotted or lined background is off.
- The canvas names the image in `x_aquamarine_image` (`clients/app/src/canvas/model.ts`, `IMAGE_FIELD`). Obsidian keeps the field and shows the canvas without the image.
- A new version of the image shows on the canvas. Where the image is missing, a dashed box of its size stands in.
- In an encrypted workspace the image is decrypted on the device, as anywhere else.

## E-ink

With the e-ink display setting on, highlights are a heavy black underline with no tint, the picked one is boxed, pages have a black outline and no shadow, and nothing animates.

## Errors

- The web app doesn't download pdf.js when it installs for offline use: it keeps pdf.js the first time a PDF opens, so offline, PDFs open only on a device that has opened one before (`clients/app/src/sw/precache.ts`).
- A file that can't be read, offline or with no key on this device: "This file couldn't be opened" and "Check your connection, or that this device has the workspace's encryption key."
- A PDF that pdf.js can't read: "This PDF couldn't be read" and "It may be damaged. Download it to open it in another app."
- An image that can't be decoded when annotated: "Couldn't read <name>. Try again."
- A refused new version or restore leaves the file as it was and shows the server's reason.
- History that can't be loaded shows the server's reason, or "Couldn't load this file's history. Check your connection and try again."

## Design choices

Three layouts were weighed for the viewer:

- **A. Full-window dialog (picked).** The file opens over the note and closes back to it, and the same viewer serves notes, canvases and the phone layout. It keeps one focal point, the pages, with the highlights in a side list.
- **B. A route of its own (`file/<id>`).** It would add a screen to the sidebar's history and a back step, for something people open from inside a note and close again.
- **C. A side panel beside the note.** Too narrow for a PDF page at 1280 px with the sidebar open, and on a phone it falls back to A anyway.

The viewer uses the app's dialog, overflow menu and buttons. There is one filled button per area: "Highlight" when text is selected, and "Restore this version" in History.
