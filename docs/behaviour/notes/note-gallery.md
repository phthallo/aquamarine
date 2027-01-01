# Note gallery

## Summary

The Notes screen shows the workspace's notes in one of two views: Gallery, a grid of cards, and List, the [page tree](page-tree.md). Two icon buttons in the screen's header switch between them, before "Today's note": a grid icon named "Gallery view" and a list icon named "List view". The current one is pressed. The choice belongs to the device (`localStorage` key `aquamarine.notes-view`) and is not synced. Until one is picked, a device with the e-ink look on ([theme](../settings/theme.md)) shows Gallery and every other device shows List.

## The simple case

The user opens Notes. Folders at the top level come first, as one row of outlined boxes, each with a folder icon, its name and the number of items in it. Below them are the notes and canvases at the top level, newest edited first, as cards. A card shows the note's title on up to two lines, the start of its text as plain lines (no frontmatter, code blocks, heading marks, list marks, link syntax or table lines) and, at the bottom, when it was edited and its first tag. A card opens its note. A folder opens at `#/pages/<folder id>`: the header shows the folder's name, a line under it reads "Notes › Projects" with each folder above as a link, and the cards are the notes in that folder.

## The interaction, event by event

- **Switching view.** Pressing "Gallery view" or "List view" redraws the screen at once and saves the choice. In List view the Archived section shows under the tree as before; in Gallery it does not.
- **Opening a folder.** The route changes to `pages/<id>` and the same screen shows that folder; Back returns to the level before. List view ignores the folder in the route and shows the whole tree.
- **New items.** "New note" and "New canvas" in Gallery put the new item in the folder that is open. "New folder" and "New section" switch the screen to List view for that visit only, so the new item can be named in the tree; the saved choice of Gallery or List does not change. It has nothing to do with [saved views](../tasks/saved-views.md), whose views of notes have no tab on this screen.
- **Card text.** The list of notes leaves bodies out, so each card asks for its note's body when it comes within 200 px of view. Until it arrives the card shows only its title and date.

## Paging on e-ink

With the e-ink look on, Gallery does not scroll. As many cards fit as the pane allows, at least 240 px wide and 170 px high: two columns held upright on a Supernote Nomad, three on its side. A bar at the bottom shows "Previous", "Page 2 of 5" and "Next"; PageUp and PageDown do the same while focus is in the gallery. Folders show only on the first page. When the pane changes size (the tablet turned), the page shown is the one holding the first card of the page shown before, so that card stays in view.

## Edge cases

- **Sections.** A section is a heading in the tree, not a place to open. Its notes show among the cards of its level with the section's name before the date, and its folders among the folder boxes.
- **Encrypted notes.** A note this device cannot open shows a lock and "Encrypted" instead of text. No text is decrypted for a card that the note itself would not show.
- **Empty.** A note with no text shows "Empty". A canvas shows its cards as outlined boxes, or "Empty" with none. A level with nothing in it shows "No notes yet", a folder with nothing in it "No notes in this folder".
- **Templates** are left out of the cards.

## Open questions and verification

- Tests: `clients/app/test/note_gallery.test.tsx` ("shows cards on an e-ink display and the tree elsewhere, and keeps the view picked on this device"; "shows each note's start as plain text, newest first, with Encrypted for a locked note and Empty for a blank one"; "opens a folder at pages/<id> with a trail back to Notes, and shows a section's notes at its level under its name"; "pages the cards on e-ink, by the bar or PageUp and PageDown, and keeps the first card of the page shown when the tablet turns").
- The card and page sizes assume a device pixel ratio of 2 on the Nomad; not yet read off the device.
