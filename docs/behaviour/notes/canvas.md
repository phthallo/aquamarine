# Canvas

## Summary

A canvas is a note with kind "canvas" that shows its cards on a surface the user can pan and zoom. Its body is a JSON Canvas 1.0 file, the same `.canvas` file Obsidian opens. "New canvas" in the New note menu of the Notes screen makes a canvas titled "Canvas" and opens it.

The surface fills the note area. An empty canvas shows "Drag notes or records here, or double-click to write." The word and character counts under a note are not shown for a canvas.

This document covers the surface (moving around, selecting, moving and resizing cards, deleting, undo, arrows, groups and the keyboard) and what each card shows. Pen drawing comes with phase 5 and is not covered here. How two devices' versions of a canvas merge is in [conflict copies](conflict-copies.md).

## The simple case

The user opens the New note menu on the Notes screen and picks "New canvas". A note titled "Canvas" opens with the empty-state line. The user double-clicks an empty spot; an empty text card appears there and starts editing. The user presses Escape, which ends editing and leaves the card selected, then presses Ctrl+D. A copy of the card appears 24 px down and to the right. The user drags the copy to a new place and drags a round handle from the first card onto it. An arrow with an arrowhead at the second card joins them.

## The interaction, event by event

### Opening

On open the view fits all cards. Zoom never goes in past 100% for this fit.

### Pan and zoom

- **Pan.** Drag empty space, hold Space and drag, drag with the middle mouse button, use two fingers, or use the mouse wheel. Shift+wheel pans sideways.
- **Zoom.** Ctrl+wheel and trackpad pinch zoom at the pointer. Two-finger pinch zooms on touch. The + and - keys zoom about the centre of the view. The 0 key fits every card, never past 100%.
- **Range.** 5% to 400%.

### Levels of detail

- At 50% and above, cards are drawn in full.
- From 20% to 50%, only titles.
- Below 20%, every card is a plain rectangle.
- When more than 300 cards (150 on a touch device) would be drawn, the next simpler level is used.
- Only cards in view and a quarter screen around the view are drawn.

### Select

- Click a card to select it. Shift+click adds it to the selection or removes it.
- Shift+drag on empty space draws a selection box. Cards wholly inside it are selected.
- Click empty space or press Escape to clear the selection.
- Tab and Shift+Tab move through the cards in reading order (rows top to bottom, left to right). Each card is selected and panned into view.

### Move and resize

- Drag a selected card to move it. All selected cards move together.
- Arrow keys move the selection 8 px. Shift+arrows move it 64 px.
- Moving a group moves the cards wholly inside it.
- The square handle at a selected card's bottom right corner resizes it. The smallest size is 60 by 40.

### Arrows

A selected card shows four round handles on its sides. Dragging one onto another card connects them. An arrow is a straight line between the facing sides, with an arrowhead at the target.

Click an arrow to select it. Double-click it to type a label. Enter saves, Escape cancels, and an empty label removes the label.

### Editing and opening

- Enter on a selected text card or group starts editing it. Enter on a note or link card opens it. Double-click does the same.
- Double-click on empty space adds an empty text card there and starts editing it.

### Cards

At the full level of detail each card shows its contents:

- **Note or canvas card** (a file node naming a note or canvas). The note's title and as much of its rendered body as fits; resizing the card shows more. A canvas card shows only its title. The card finds its note by the id saved in `x_aquamarine_page`, so a renamed or moved note stays on its card. Without that id, or when that note is in the trash, it finds the note at the card's path, then a note with the title the path names. Enter or a double-click opens the note.
- **Encrypted note this device has no key for.** The card shows "Encrypted note" and no title.
- **Missing note or file.** When no note or attachment matches, the card has a dashed border and shows the file name in muted ink, as missing links do.
- **Image or other attachment** (a file node naming an attachment). An image fills the card. Any other file shows its name; clicking it downloads the file.
- **Record card** (a text card whose whole text is one `aquamarine:` link, such as `[Buy milk](aquamarine:aquamarine/task-<id>)`). The record's chip, with its icon and current name; clicking the chip opens the record. A task has a tick box that completes it (with Undo) or reopens it. An event shows its start time, or "All day". A record that cannot be read shows its saved name in the missing style.
- **Text card.** The text rendered as Markdown. An empty text card shows "Double-click to write".
- **Link card.** The site's host name, which opens the address in a new window, and the full address under it.
- **Group.** Its name, or "Group" when it has none.

Every note and record card carries `data-ref`, so Ctrl+J can point at it.

### Editing text and group names

- Editing a text card opens the rich editor in the card. The text is saved as Markdown when editing ends (Escape, or a click outside the card), as one undo step. Escape keeps what was typed.
- Editing a group's name opens a field over the name. Enter or a click outside keeps the new name; Escape puts the old one back. A blank name removes it.

### Dropping notes and records

Dragging a note or canvas from the Notes tree, or a task, event, project or routine from a list, the calendar or the Links widget, onto the canvas adds a card centred where it is dropped:

- A note or canvas becomes a 400 by 400 file card whose path is the note's file path in the workspace folder, with the note's id in `x_aquamarine_page`.
- A task, event, project or routine becomes a 260 by 60 record card holding one link to it, which Obsidian shows as a link.
- A folder, a deleted record, or the canvas itself cannot be dropped. Nothing can be dropped on a read-only canvas.

### Delete and undo

- Delete or Backspace deletes the selection, with the arrows to and from deleted cards. A note reads "Deleted a card", "Deleted N cards" or "Deleted an arrow", with an Undo button. Undo puts back what was deleted in its old place and does not undo later changes.
- Ctrl+Z undoes a canvas change. Ctrl+Shift+Z and Ctrl+Y redo it. These work while the canvas is open.

### Duplicate, group and order

- Ctrl+D duplicates the selection 24 px down and to the right. Arrows between duplicated cards are copied too.
- Ctrl+G draws a group around the selection, 24 px out on every side, behind the cards.
- Ctrl+] brings the selection to the front. Ctrl+[ sends it to the back.

## Modifiers

| Variant | Behaviour |
|---|---|
| Touch device | Two-finger pan and pinch. The detail limit is 150 cards. |
| Mouse | Wheel pans; Ctrl+wheel zooms. |
| Locked note, or keys not yet available in an encrypted workspace | The canvas is read-only. Pan, zoom and select work. Nothing changes. |

## Cancel and interrupt

| Event | Effect |
|---|---|
| Escape while an arrow label or group name is being edited | Cancels that edit. |
| Escape while a text card is being edited | Ends editing and keeps the text. |
| Escape otherwise | Clears the selection. |
| Click outside the editing field | Leaves editing. |
| Navigate away | The canvas keeps its saved changes. Ctrl+Z works only while the canvas is open. |

## Edge cases

- Zoom stops at 5% and 400%. Fit never zooms in past 100%, so a single small card does not fill the screen.
- Undo of a delete restores the cards where they were, even if the canvas has changed since.
- A read-only canvas keeps its selection and view; only changes are refused.

## Open questions and verification

- **Not covered here.** Pen drawing (phase 5).
- **Not built yet.** Dropping a block of a note, and pasting a web address or an image to make a card.
- Behaviour above is from the canvas code in `clients/app/src/canvas/` (`surface.tsx`, `viewport.ts`, `edit.ts`, `edges.tsx`, and `cards/` for the cards).
