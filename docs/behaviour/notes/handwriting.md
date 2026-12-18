# Handwriting on notes and tasks

## Summary

With Handwriting on (Settings › AI › While writing; set per device, off by default), a pen writes on a note in read mode and on a task's notes in the task editor. Ink is kept as groups of strokes, and each group is tied to the words it was written on. When the text is edited or laid out at another width, each group is drawn again over the same words: an underline under a phrase stays under that phrase, and a note in the margin stays beside its line. A group whose words are gone is kept and listed under Loose ink. In an end-to-end encrypted workspace ink is sealed like the note it is on.

## The simple case

The user opens a note in read mode on a Supernote and underlines "Lunch with Anna" with the pen. The line shows as they draw it. Six tenths of a second after the pen lifts with no new stroke, the strokes are saved as one group. They switch to edit mode, add a paragraph above, and go back to read mode: the underline is under "Lunch with Anna" in its new place. On a phone, where the same sentence wraps over two lines, the underline is drawn in two pieces, one under each line.

## The interaction, event by event

### Turning it on

- Settings › AI › While writing has the switch Handwriting. It is stored on the device. With it off, nothing about ink shows or loads, and ink other devices wrote stays on the server unseen.
- With it on, the note's toolbar in read mode has a Pen icon button. It shows only when the note is saved to the server and is not a canvas. The task editor has no button: the pen writes on the notes field directly once the task is saved.

### Pointers

| Pointer | On the surface |
|---|---|
| Pen | Writes, whatever the Pen button says. Its eraser end erases. While the pen hovers the surface, the page does not scroll under it, so a stroke is not cut off. |
| Pen on a link, button, field or the ink toolbar | Does what it would do without ink. |
| Mouse | Selects text and follows links as before. With the Pen button pressed it writes with the left button; the toolbar it shows has Pen, Eraser and Undo. |
| Finger | Scrolls and taps as before. It never writes. |

- The live stroke is drawn as the pointer moves, from every point the device reports (coalesced events), with no predicted points. On a Supernote with Fast pen ink on, the device's own pen drawing shows the live stroke and the app draws the group once the pen rests.
- Strokes less than 600 ms apart are one group. A group also ends when the other kind of pointer starts a stroke, when the note or task closes, and when the app is hidden.

### What a group is tied to

- On saving, the app finds the characters under the strokes. A group most of whose points are on lines of text is tied to that text: each point keeps its place relative to the character nearest it, so the group follows the words when they wrap differently. A group mostly in the margin or between paragraphs, or with a stroke that ends near where it began (a circle round a word), is pinned: all of its points are kept relative to the character under its middle, and it keeps its shape.
- A group written below the end of the text is pinned to the last character. The surface grows to hold groups that reach past the text.
- The text tied to is what is shown in read mode (headings, list items and table cells included, not Markdown syntax), up to 4,000 characters per group.

### After the text changes

Each group is found again in this order:

1. The same words with the same 32 characters around them. Of several matches, the one whose surroundings match best, then the one nearest where it was.
2. The words between what came before and after them, when the words themselves were edited.
3. One half of the words next to at least 8 characters of what surrounded them.

If none is found, the group is loose. A group whose words grew or shrank is spread over the words it now covers.

### Erasing

- The pen's eraser end, or the Eraser tool with a mouse, erases whole groups it passes within 8 px of. They fade while it is pressed (on e-ink they hide) and go when it lifts. A notice "Erased ink" (or "Erased 3 groups of ink") has Undo.
- Ctrl+Z (Cmd+Z), or the toolbar's Undo, takes away the last group drawn on this surface since it opened, or the last stroke of a group not yet saved. It does nothing while a field is focused.

### Loose ink

- Groups whose words are gone are listed under the text, under "Loose ink" with their count, each drawn small with an Erase button. They are never deleted for the user. Writing the words back brings the group back to its place.
- Groups sealed under a key this device does not hold are counted there as "1 group can't be opened on this device".

## Modifiers

| Variant | Behaviour |
|---|---|
| Edit mode (notes) | Ink is not shown or written. Read mode shows it. |
| Narrow window or phone | Ink tied to text is drawn over the words where they now wrap; pinned ink keeps its shape and moves left to stay inside the width. |
| E-ink display | Ink is drawn in the ink colour with no fade; erased groups hide at once. |
| End-to-end encrypted workspace | Each group is sealed under the pages key with the words it is tied to; the server holds no strokes and no quote. A device that cannot open it lists it under Loose ink as one it can't open. |
| Token scopes | Reading ink on a note needs read:notes and writing it write:notes; on a task, read:tasks and write:tasks. |
| Archived note or task | Its ink is kept, and comes back with it. Deleting it for good deletes its ink. |
| Workspace folder | With Handwriting on, `.aquamarine/ink/<page or task>-<id>.json` holds each note's or task's groups, written from the server only. The note's Markdown file is unchanged, so Obsidian opens it as before, and a note edited in the folder keeps its ink tied to the words. |

## Cancel and interrupt

| Event | Effect |
|---|---|
| Escape | Nothing; the stroke being drawn goes on. |
| Click outside | Ends the stroke being drawn when the pointer lifts, as usual. |
| Navigate away | A group not yet saved is saved first. When another note opens in the same tab within the 600 ms, the group is dropped, since its words are no longer on screen. |
| Switch workspace | As navigate away. |
| Window hidden or closed | A group not yet saved is saved when the page is hidden. |
| Server unreachable | Groups and erases are kept on the device and sent in order once the server is back. The device copy is shown meanwhile. |
| Signed out | Unsent groups stay on the device under that workspace and are sent at the next sign-in. |
| Key unavailable | Writing a group that cannot be sealed keeps it on screen for this session only. Groups that cannot be opened are listed under Loose ink. |

## Edge cases

- A note or task keeps at most 2,000 groups; the server refuses more with "A page keeps at most 2000 groups of ink; erase some first". A group is at most 64 KB.
- Strokes are kept at 1/64 em and simplified to 0.3 px, keeping every point where the nearest character changes.
- A group written on another device shows here when the change arrives.
- Ink is tied to the text as rendered, so a change of font or size moves it with the words.

## Open questions and verification

- **Not built yet.** Ink in a note's edit mode, ink on canvas cards, colours and pen sizes, and searching handwriting.
- **Known edge.** A group sent sealed under a key that was replaced before it reached the server is refused, and is then gone from this device.
