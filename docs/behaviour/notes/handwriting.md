# Handwriting on notes, tasks, the calendar and extension views

## Summary

With Handwriting on (Settings › AI › While writing, or Settings › Appearance › E-ink display; set per device, off by default), a pen writes on a note in read mode, on a task's notes in the task editor and on an event's description. On the calendar and in extension views that opt in, ink is written on boxes (an event, a day, a record) rather than on words; see [Ink on boxes](#ink-on-boxes). Ink is kept as groups of strokes, and each group is tied to the words it was written on. When the text is edited or laid out at another width, each group is drawn again over the same words: an underline under a phrase stays under that phrase, and a note in the margin stays beside its line. A group whose words are gone is kept and listed under Loose ink. In an end-to-end encrypted workspace ink is sealed like the note it is on.

## The simple case

The user opens a note in read mode on a Supernote and underlines "Lunch with Anna" with the pen. The line shows as they draw it. Six tenths of a second after the pen lifts with no new stroke, the strokes are saved as one group. They switch to edit mode, add a paragraph above, and go back to read mode: the underline is under "Lunch with Anna" in its new place. On a phone, where the same sentence wraps over two lines, the underline is drawn in two pieces, one under each line.

## The interaction, event by event

### Turning it on

- Settings › AI › While writing has the switch Handwriting, and so has Settings › Appearance › E-ink display. Both are the same setting. It is stored on the device. With it off, nothing about ink shows or loads, and ink other devices wrote stays on the server unseen.
- With it on, the note's toolbar in read mode has a Pen icon button. It shows only when the note is saved to the server and is not a canvas. The task editor has no button: the pen writes on the notes field directly once the task is saved.

### Pointers

| Pointer | On the surface |
|---|---|
| Pen | Writes, whatever the Pen button says. Its eraser end erases. While the pen hovers the surface, the page does not scroll under it, so a stroke is not cut off. |
| Pen on a link, button, field or the ink toolbar | Does what it would do without ink. |
| Mouse | Selects text and follows links as before. With the Pen button pressed it writes with the left button; the toolbar it shows has Pen, Eraser and Undo. It has a line of its own above the note's first words and stays in view as the note scrolls. On an e-ink display, where the note turns by pages, it stays on the first page. |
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

- The pen's eraser end, or the Eraser tool with a mouse, erases whole groups it passes within 8 px of. They fade while it is pressed (on e-ink they hide) and go when it lifts. A notice such as "Erased ink in Plan" (or "Erased 3 groups of ink in Plan") has Undo.
- Each group drawn is on the app's [undo list](../foundations/actions-and-input.md), so Ctrl+Z (Cmd+Z) outside a text field takes it back in order with other changes, and Redo brings it back. While a group is not yet saved, Ctrl+Z takes back its last stroke first. The notice names where the ink is, because that can be on another screen: "Undone: Drew ink in Plan". Ink on an extension's record is named by the text under it, and ink on a day by its date.
- In the task or event dialog, Ctrl+Z takes back only ink drawn or erased since the dialog opened, and the change whose Undo the notice offers.
- The toolbar's Undo takes away the last group drawn on this surface since it opened, or the last stroke of a group not yet saved. It skips erased groups until the erase is undone, and groups whose change is no longer among the undo list's last 100.

### Loose ink

- Groups whose words are gone are listed under the text, under "Loose ink" with their count, each drawn small with an Erase button. They are never deleted for the user. Writing the words back brings the group back to its place.
- Groups sealed under a key this device does not hold are counted there as "1 group can't be opened on this device".

### Event descriptions

A saved event's description field in the event editor takes ink as a task's notes do, tied to its words. A repeating event's description ink is on the one occurrence it was written on. A connected calendar's or a feed's event takes none, since its description is not kept here.

## Ink on boxes

On the calendar and in extension views, ink is tied to a box rather than to words: an event's block, a day's column, or a record that a view marks.

### The calendar

- With Handwriting on, the calendar header has a Pen icon button. Ink shows whenever Handwriting is on. Writing needs Pen pressed, for a pen as for a mouse, because a pen drag on the calendar otherwise makes, moves and resizes events. With Pen pressed, Eraser and Undo show in a small toolbar pinned to the bottom right of the grid, and a press that writes or erases does not open the event under it. They are kept out of the header so that on a phone the week's dates in the header title are not cut short. A finger scrolls as before.
- A group is saved to the box under its middle: the smallest one, so an event wins over its day, and the nearest one when it is outside every box.
- An event's ink moves with the event to another time or day. A repeating event's ink is on one occurrence, kept on the series with that occurrence's date, so it stays when that occurrence alone is changed. A day's ink is placed on the whole day, so it stays at its hour when the hours shown change or are paged on e-ink.
- Deleting an event deletes its ink. A day's ink stays.

### Extension views

- A view registered with `ink: true` takes ink on each element it marks with `data-ink-key="<collection>/<record id>"`, optionally with `/<part>` for one part of the record. With Handwriting on, a Pen button shows above the view; a pen writes whether it is pressed or not, except on a link, button or field, and a mouse writes with Pen pressed. Ctrl+Z works as it does in notes. In one of the view's own text fields the keys for Undo and Redo change only the typing there.
- The view runs in a sandboxed frame. The frame reports where the marked elements are and the strokes drawn over them; the app anchors and saves the groups and sends back the paths to draw. Neither the extension's code nor the frame gets access to the app, and the extension's code never sees the ink.
- Only records in the extension's own collections take ink, and the server checks that the record is in the collection named. Deleting the record deletes its ink.

### How a box keeps its ink

- A group as wide as most of its box (60% or more) stretches with the box, so a line through an event stays across it when the event is resized. A smaller group keeps its size, at its place relative to the box's top-left corner, and shrinks only to fit when the box becomes smaller than it, never below a quarter of its size.
- When the box's key no longer shows (a record's key changed in the view), a box of the same target whose text starts with the first 64 characters of the box's text at writing time is used.
- Pen pressure, grouping (600 ms), erasing and the Undo notice are as for notes. Supernote's Fast pen ink is not used on boxes, so the app draws the live stroke there.

## Modifiers

| Variant | Behaviour |
|---|---|
| Edit mode (notes) | Ink is not shown or written. Read mode shows it. |
| Narrow window or phone | Ink tied to text is drawn over the words where they now wrap; pinned ink keeps its shape and moves left to stay inside the width. |
| E-ink display | Ink is drawn in the ink colour with no fade; erased groups hide at once. |
| End-to-end encrypted workspace | Each group is sealed under the pages key with the words it is tied to; the server holds no strokes and no quote. A device that cannot open it lists it under Loose ink as one it can't open. |
| End-to-end encrypted calendar or extension collection | Ink on an event or a day is sealed under the calendar key and ink on a record under its collection's key, each apart from the pages key: a sealed calendar's ink is sealed while notes stay plain, and the reverse. Moving a collection to a new key seals its ink again. The device copy keeps sealed rows sealed. |
| Token scopes | Reading ink on a note needs read:notes and writing it write:notes; on a task, read:tasks and write:tasks; on an event or a day, read:calendar and write:calendar; on a record, read:extensions and write:extensions. |
| Archived note or task | Its ink is kept, and comes back with it. Deleting it for good deletes its ink. |
| Workspace folder | With Handwriting on, `.aquamarine/ink/<page or task>-<id>.json` holds each note's or task's groups, written from the server only. Calendar and record ink is not written to the folder. The note's Markdown file is unchanged, so Obsidian opens it as before, and a note edited in the folder keeps its ink tied to the words. |

## Cancel and interrupt

| Event | Effect |
|---|---|
| Escape | Nothing; the stroke being drawn goes on. |
| Click outside | Ends the stroke being drawn when the pointer lifts, as usual. |
| Navigate away | A group not yet saved is saved first. When another note opens in the same tab within the 600 ms, the group is dropped, since its words are no longer on screen. |
| Switch workspace | A group not yet saved is saved first, in the workspace it was written in. A stroke that ends after the switch is dropped. Ctrl+Z in the next workspace takes back neither. |
| Window hidden or closed | A group not yet saved is saved when the page is hidden. |
| Server unreachable | Groups and erases are kept on the device. They are sent in order at the next sync, or when the app next opens, even if the note stays closed. The device copy is shown meanwhile. |
| Refused by the server | The group stays on screen and on this device, also after a reload, and is not sent again. An error note says "Couldn't save your handwriting: " with the server's reason; several refused at once give one note. The other groups are still sent. Erasing the group or undoing it removes it. A refused erase brings the group back. |
| Signed out | Unsent groups and erases stay on the device and are sent when the person who made them next opens that workspace. Anyone else who signs in on the device doesn't see them. If the session ends before the app learns who is signed in, those made in it are deleted ([signing in](../start/sign-in.md#finishing)). |
| Key unavailable | Writing a group that cannot be sealed keeps it on screen for this session only. Groups that cannot be opened are listed under Loose ink. |

## Edge cases

- A note, task, event, record or day keeps at most 2,000 groups; the server refuses more with "A page keeps at most 2000 groups of ink; erase some first". Those stay on the device that drew them (see [Cancel and interrupt](#cancel-and-interrupt)). A group is at most 64 KB.
- Strokes are kept at 1/64 em and simplified to 0.3 px, keeping every point where the nearest character changes.
- A group written on another device shows here when the change arrives. When the app fetches everything again, it reads the ink of the open notes, tasks and views again too, and that of a closed one when it next opens. Until that answer it shows the ink it had, so a group erased elsewhere can show for a moment. A read that fails is tried again at the next sync.
- A group drawn, erased or deleted elsewhere while the app reads ink stays as it now is when the answer is older, and the ink is read once more.
- Ink is tied to the text as rendered, so a change of font or size moves it with the words.

## Open questions and verification

- **Not built yet.** Ink in a note's edit mode, ink on canvas cards, colours and pen sizes, and searching handwriting.
- **Known edge.** A group sent sealed under a key that was replaced before it reached the server is refused, and then shows only on this device.
