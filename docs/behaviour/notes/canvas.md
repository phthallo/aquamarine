# Canvas

## Summary

A canvas is a note with kind "canvas" that shows its cards on a surface the user can pan and zoom. Its body is a JSON Canvas 1.0 file, the same `.canvas` file Obsidian opens. "New canvas" in the New note menu of the Notes screen, or in the command palette, makes a canvas titled "Canvas" and opens it. Clicking a link to a missing `[[Board.canvas]]` makes a canvas titled "Board" and opens it. A canvas is listed in the page tree with a grid icon, like a note (it opens, it is archived with Undo, it is never offered as a place to move notes). It also appears in Recent in search and the palette, and in the Recent notes widget.

The surface fills the note area. An empty canvas shows "Drag notes or records here." and an "Add text card" button, which adds an empty text card in the middle of the view and starts editing it. The button is not shown on a read-only canvas. The word and character counts under a note are not shown for a canvas.

This document covers the surface (moving around, selecting, moving and resizing cards, deleting, undo, arrows, groups and the keyboard), what each card shows, dropping records, asking the AI, the pen, export, and the list a phone can show instead. How two devices' versions of a canvas merge is in [conflict copies](conflict-copies.md).

## The simple case

The user opens the New note menu on the Notes screen and picks "New canvas". A note titled "Canvas" opens with the empty-state line. The user double-clicks an empty spot and presses Enter; an empty text card appears there and starts editing. The user presses Escape, which ends editing and leaves the card selected, then presses Ctrl+D. A copy of the card appears 24 px down and to the right. The user drags the copy to a new place and drags a round handle from the first card onto it. An arrow with an arrowhead at the second card joins them.

## The interaction, event by event

### Opening

On open the view fits all cards. Zoom never goes in past 100% for this fit. In the narrow layout, a fit below 20% would show only rectangles, so the canvas opens at 20% instead, with the first card in reading order at the top left. The 0 key still fits every card.

The fit is only for the first time a canvas opens after the app starts. After that it opens where it was left, pan and zoom included, whether it comes back from the phone's list view or from another note.

### Pan and zoom

- **Pan.** Drag empty space, hold Space and drag, drag with the middle mouse button, or use the mouse wheel. Shift+wheel pans sideways. On touch, one finger pans, even when it starts on a card.
- **Zoom.** Ctrl+wheel and trackpad pinch zoom at the pointer. On touch, two fingers pinch to zoom about their midpoint and pan as they move. When one of the two lifts, the other pans on from where it is. The + and - keys zoom about the centre of the view. The 0 key fits every card, never past 100%.
- **Range.** 5% to 400%.

### Levels of detail

- At 50% and above, cards are drawn in full.
- From 20% to 50%, only titles.
- Below 20%, every card is a plain rectangle in its own fill and border colour, and a group is a dashed outline.
- When more than 300 cards (150 on a touch device) would be drawn, the next simpler level is used.
- Only cards in view and a quarter screen around the view are drawn. A card that leaves that area stays loaded but hidden, so panning back shows it without rebuilding it; past 300 loaded cards (150 on a touch device), the one out of view longest is unloaded. A selected card or the card being edited is never hidden, and an arrow is hidden only when both its cards are.

### Select

- Click a card to select it. Shift+click adds it to the selection or removes it. A click on a card that is part of a larger selection, without dragging, selects only that card.
- Shift+drag on empty space draws a selection box. Cards wholly inside it are selected.
- Shift and Ctrl (Cmd on macOS) work the same with every tool. With Hand, Pen or Eraser on, Shift+click on a card or an arrow adds it to the selection or removes it, and Shift+drag on empty space adds a selection box, without panning, drawing or erasing.
- While Ctrl (Cmd) is held, the canvas acts as if Select were on, and the toolbar shows Select. Ctrl+click selects only that card or arrow, Ctrl+drag on a card moves the selection, Ctrl+drag on empty space draws a selection box, and Ctrl+Shift+click adds to the selection. Releasing Ctrl goes back to the tool that was on. Ctrl+wheel still zooms and the Ctrl shortcuts still work.
- Pen strokes are selected the same way as cards: a click within 6 screen pixels of a stroke's edge, Shift+click, a selection box that wholly holds it, Ctrl+A and Tab. Strokes are drawn over the cards, so a click near a stroke that crosses a card selects the stroke. A selected stroke shows the selected card's outline round its box. The selection bar shows Duplicate, Delete and More for strokes, and its colour only when cards or arrows are selected too, so it never changes a stroke's colour. A double-click on a stroke does nothing.
- Click empty space or press Escape to clear the selection.
- Ctrl+A selects every card, group and pen stroke.
- Tab and Shift+Tab move through the cards and groups in reading order (rows top to bottom, left to right), then through the pen strokes in reading order. Each one is selected and panned into view; a screen reader reads a stroke as "Pen stroke". Tab after the last one moves focus on to the pen tools and out of the canvas, and Shift+Tab before the first card moves focus out of the canvas. Either way it skips the links and buttons inside cards.
- A screen reader reads the canvas as "Canvas, N cards", and each card or group by its title, followed by "Selected." when it is and then its arrows ("Arrow to B: label.", "Arrow from C."). Ctrl+A and keyboard arrow-making are announced.
- On touch, a tap selects a card or a pen stroke, and a tap on empty space clears the selection. A tap on the only selected card does what Enter does.
- On touch, holding a finger still on a card for half a second adds it to the selection. The phone gives a short buzz where it can.

### Move and resize

- Drag a selected card or pen stroke to move it. All selected cards and strokes move together, by the same whole-pixel step. On touch, the finger that held a card still drags the selection without lifting. The move is one change, and a second finger landing during it puts the cards back.
- Arrow keys move the selection 8 px. Shift+arrows move it 64 px.
- Moving a group moves the cards and pen strokes wholly inside it.
- The square handle at a selected card's bottom right corner resizes it. The smallest size is 60 by 40.

### Arrows

A selected card shows four round handles on its sides. Dragging one onto another card connects them. The arrow has an arrowhead at the target.

An end dropped on a card attaches to it and routes as above. An end dropped within 16 screen pixels of a card (28 on touch, 32 in e-ink mode) attaches to the side it was dropped beside. While dragging, the card that will take the end is outlined and a dot marks where the end will attach. Groups never take an end. An end dropped anywhere else stays where it was dropped, as a free end, and Alt held while dropping keeps an end free even next to a card. An end dropped back on the card at the arrow's other end cancels the drag, and a handle pressed and let go without moving changes nothing. A selected arrow shows a handle on each end, which drags that end to a card or a new point. The handles on cards and arrows stay the same size on screen at any zoom.

An arrow with both ends on cards is saved as a JSON Canvas edge. An arrow with a free end is saved in a top-level `x_aquamarine_arrows` list, with each end a card (`fromNode`, `toNode`) or a whole-number point (`from`, `to`), and it keeps its id as it moves between the two lists. Obsidian keeps the list but does not draw it. A free arrow is copied, duplicated, coloured, labelled and deleted like any arrow, and goes when the card at its other end is deleted. A selection box takes a free arrow whose points are all inside it, and moving the selection, by dragging or with the arrow keys, moves those points; an end on a card follows the card. Merges, export, the published page, search on arrow labels and what the AI reads ("to": null for a free end) include free arrows, and a screen reader reads one as "Arrow to a point." on its card. It leaves from the handle's side. When the target lies past that side and off to one side of it, the arrow bends once and enters the target from above or below (or from the left or right, for a top or bottom handle). Otherwise it is a straight line to the target's facing side. An arrow from a `.canvas` file that names both sides bends once when the sides are at right angles and the corner lies outside both cards, and is straight otherwise. A label sits on the bend, or halfway along a straight arrow.

Click an arrow to select it. Double-click it to type a label. Enter saves, Escape cancels, and an empty label removes the label.

From the keyboard, C on a selected card (not a group) starts an arrow from it to the next card in reading order, which is outlined, with a preview arrow. Tab and the arrow keys move the target forward or back through the cards. Enter connects them and selects the new arrow; Escape, or a click, cancels. Enter on a selected arrow types its label, and Delete removes it.

### Editing and opening

- Enter on a selected text card or group starts editing it. Enter on a note or link card opens it. Double-click does the same.
- Below 20%, where cards are only painted, a double-click on a card brings it into view and then does the same.

### Adding a card

A small list of kinds opens where the user points: Text, Note, Task, Project, Person, Event, Link and "Search every kind". A dot marks where the card will go. Person is there only while the People extension is on. Text is picked when the list opens, so Enter right after a double-click adds a text card and starts writing.

| Action | Opens | The card goes |
|---|---|---|
| Double-click on empty space | The kinds | At the pointer |
| Right-click on empty space, or a hold on touch | The kinds, then Add shape, Paste, Select all, Zoom to fit and Background | Where the user pressed |
| Add a card (+) in the toolbar | The kinds | In the middle of the view |
| Shift+F10 or the Menu key, with nothing selected | The kinds and the canvas menu, as a right-click | In the middle of the view |
| `[[` | The search of every kind | At the pointer, or in the middle when it is not over the canvas |

- A double-tap on touch adds nothing, because two quick taps while panning are common. A double-click whose second press becomes a drag adds nothing either.
- With cards or arrows selected, Shift+F10 opens their own menu.
- Text goes exactly where asked from a double-click or a right-click. Any other card that would cover one there moves the shortest way that clears it, 12 px off.
- Link opens a field for an address, "Paste an address". Enter or "Add <host>" adds the card. An address typed without `https://` gets it. Anything else says "Not a web address".
- Every other kind but Text opens a search held to that kind, at the same place. Before anything is typed it lists the notes last edited, the open tasks by due date, the projects, the people by name, or the events from today on. "Search every kind" lists the notes and tasks opened lately, and also finds routines and other extensions' records. Arrow keys and Enter pick; Backspace in the empty field, or Back to kinds, returns to the list; Escape closes it.
- On a phone the list is a sheet along the bottom, with Paste, and the rest of the canvas menu under More. The search is the palette's dialog.
- Adding a card is one change that Ctrl+Z undoes.
- A read-only canvas has no kinds: a right-click shows Select all and Zoom to fit.

### Cards

At the full level of detail each card shows its contents:

- **Note or canvas card** (a file node naming a note or canvas). The note's title and as much of its rendered body as fits; resizing the card shows more. A canvas card shows only its title. The card finds its note by the id saved in `x_aquamarine_page`, so a renamed or moved note stays on its card. Without that id, or when that note is in the trash, it finds the note at the card's path, then a note with the title the path names. Enter or a double-click opens the note.
- **Encrypted note this device has no key for.** The card shows "Encrypted note" and no title.
- **Missing note or file.** When no note or attachment matches, the card has a dashed border and shows the note's title (the file name without `.md`), or another file's full name, in muted ink, as missing links do. A screen reader reads it as "Missing note: Plan", "Missing canvas: Board" or "Missing file: photo.png".
- **Image or other attachment** (a file node naming an attachment). An image fills the card. Any other file shows its name; clicking it opens a PDF, a video or a sound in the [file viewer](files.md) and downloads the rest.
- **Record card** (a text card whose whole text is one `aquamarine:` link, such as `[Buy milk](aquamarine:aquamarine/task-<id>)`). The record's chip, with its icon and current name; clicking the chip opens the record. A task has a tick box that completes it (with Undo) or reopens it. An event shows its start time, or "All day". A record that cannot be read shows its saved name in the missing style.
- **Project card** (a record card whose record is a project). The project's name over its next open tasks, by due date with undated ones last, each with its tick box, title and day. As many show as the card's height holds, then "N more"; subtasks don't count. The name and "N more" open the project. Ticking a task completes it with Undo; the row stays, struck through, for 0.7 seconds before the next one moves up. A card too low for its tasks shows the name and "N open", one with none "No open tasks", and an archived project "Archived". It follows renames and changes made elsewhere. A project that is deleted, or that this member can't see, shows its saved name in the missing style and no tasks. The file holds only the link, so Obsidian and older versions of the app show the name.
- **Text card.** The text rendered as Markdown. An empty text card shows "Double-click to write", or "Tap to write" on a touch device.
- **Link card.** The page's title, which opens the address in a new window, over the name of its site, and the page's picture above them when it has one and the card is at least 140 high. Until the page is read, and when it can't be, the card shows the host name over the address. A screen reader reads it as "Link: " and the title or the address; Tab to it and Enter opens it. See [Reading a link's page](#reading-a-links-page).
- **Group.** Its name, or "Group" when it has none.

### Reading a link's page

A link card made by pasting an address or with Link is read by the server (`POST /web/read`, see [reading a web page](../external/web-read.md)), which keeps nothing. The card says "Loading" meanwhile.

- **The question.** Before the first address leaves the device the app asks "Let the server open links you add?", with "Allow" and "Not now", in every workspace. It isn't asked when the member already allowed it for [Saved](../extensions/saved.md), and a yes here counts for Saved too. The switch "Server opens links you add" in Settings turns it off for both. "Not now" sends nothing, and new cards don't ask again. The answer is kept on the device for the person and workspace.
- **Addresses never sent.** The same as for Saved: any that isn't https, local and internal ones, and ones that may hold a secret. The part after "#" is never sent.
- **What is kept.** The title, the site's name and the picture's file name, in the card's `x_aquamarine_link` with the address they are of. They show only while that is the card's address. Obsidian and older versions of the app keep the field and show the address. The picture is an attachment, encrypted where notes are. All of it is outside text and shows as text only.
- **Size.** A card without a picture shrinks to its text, and one that was as low as a line grows for its picture, unless someone sized it.
- **Undo.** Reading a page is no step of its own: Ctrl+Z right after takes the card away, also while the page is being read, and a redo brings it back with its title.
- **Later.** Pages are read one at a time, and an address on two cards is read once. When the server can't be reached or has read enough pages for now (30 in 10 minutes), the rest show their address and are tried again each minute, and when the canvas opens again on this device.
- **Can't be read.** A page that asks to sign in, answers an error or has no title leaves the address on the card.
- **Edit** in a link card's menu opens its address. Saving it reads the page again, and asks again after a "Not now". Cards from before this version stay as they are until then.
- A paste with more than one address in it stays a text card.

Every note and record card carries `data-ref`, so Ctrl+J can point at it.

### Editing text and group names

- Editing a text card opens the rich editor in the card. The text is saved as Markdown when editing ends (Escape, or a click outside the card), as one undo step. Escape keeps what was typed.
- Editing a group's name opens a field over the name. Enter or a click outside keeps the new name; Escape puts the old one back. A blank name removes it.

### Dropping notes and records

Dragging a note or canvas from the Notes tree, or a task, event, project or routine from a list, the calendar or the Links widget, onto the canvas adds a card centred where it is dropped:

- A note or canvas becomes a 400 by 400 file card whose path is the note's file path in the workspace folder, with the note's id in `x_aquamarine_page`.
- A task, event or routine becomes a 260 by 60 record card holding one link to it, which Obsidian shows as a link. A project becomes one 300 wide, as high as its open tasks need, up to five and "N more" (three on touch).
- A folder, a deleted record, or the canvas itself cannot be dropped. Nothing can be dropped on a read-only canvas.

### Asking the AI

With AI on and asking beside what is pointed at, Ctrl+J on a canvas asks about:

- **Several selected cards**, when pressed over one of them. Notes, tasks, events and projects go as the records themselves. An extension's record goes as that record with its name, as anywhere else in the app, so the name of a record in an encrypted collection goes only once the workspace's AI opt-in is given. Text, groups, links, routines and records of an extension that is off go as their text, one card a line, with a text card cut to its first 200 characters. The thread is named after the first card, "and N more".
- **One card**, when pressed over a card outside a larger selection. A card that shows a note, task, event or project is asked about as that record, the same as anywhere else in the app. Other cards follow the rules above.
- Where notes are encrypted, that text is the canvas's encrypted content: the AI card says "Encrypted. The text isn't sent." and only the canvas's id goes, until "Send text too" asks for the workspace's AI opt-in, the same one the capture chat asks for once.
- **The whole canvas**, from an empty spot or with the canvas itself focused. The AI reads its cards and arrows, and the thread is named after the canvas. The spot is kept for the answer.

While a canvas is open, each finished text answer shows a drag handle and "Place on canvas" beneath it:

- Dragging the handle onto the canvas adds a 360-wide text card where it lands. The card starts with the question in bold, followed by the answer, and its height follows the length of the text.
- "Place on canvas" adds the same card at the spot the thread was asked from, else in the middle of the view, or at the nearest place where it covers no other card. It goes on the canvas the thread was asked from, else the one on screen, else the only one open. It is one change that Ctrl+Z undoes. Nothing is added to a read-only canvas.
- Records an answer lists (tasks, events, notes) can be dragged onto a canvas, where they become the same cards as a drop from a list. Dragged anywhere else, they do nothing: a calendar or a list never moves a record dragged out of an answer.

### Delete and undo

- Delete or Backspace deletes the selection, with the arrows to and from deleted cards. A note reads "Deleted a card", "Deleted N cards", "Deleted a pen stroke", "Deleted N pen strokes" or "Deleted an arrow", naming cards first when there are any, with an Undo button. Undo puts back what was deleted in its old place and does not undo later changes.
- Ctrl+Z undoes a canvas change. Ctrl+Shift+Z and Ctrl+Y redo it.

### Duplicate, group and order

- Ctrl+D duplicates the selection, pen strokes included, 24 px down and to the right. Arrows between duplicated cards are copied too. Copy and paste carry selected strokes in the same JSON Canvas text as the cards, under `x_aquamarine_ink`.
- Ctrl+G draws a group around the selection, strokes included, 24 px out on every side, behind the cards. Deleting a group deletes only its box, so the cards inside stay where they are.
- Ctrl+] brings the selection to the front. Ctrl+[ sends it to the back.

### Pen

- A toolbar at the bottom left (on a phone, a bar along the bottom of the canvas) has Select, Pen (P) and Eraser (E), Add a card (see [Adding a card](#adding-a-card)), and Add text card, which puts an empty text card at the centre of the view and opens it for editing, as the empty canvas's button does. When a card already sits on that spot, the new one goes 24 px down and to the right, as many times as needed. With Pen on it also shows three sizes (thin, medium, thick) and a dot in the current colour that opens the seven colours: the ink colour and the six JSON Canvas presets. In the light theme, preset strokes and card borders use a darker shade of the preset than the card's tint, so they stand at 3:1 or more against the page. A click or tap on a colour picks it and closes them; arrow keys move between them. On a phone the sizes are in the same popover as the colours. P or E pressed again goes back to Select, and so does Escape, which then keeps the selection and any editing. The keys do nothing while a field or card is being edited.
- A stylus draws with its own pressure. With Select on, a stylus on a card, a handle, an arrow or a card's control selects, moves, resizes, connects or presses as a mouse would, and draws only on empty space; with Pen on it draws everywhere. Its eraser end, or the eraser tool, erases. A mouse draws or erases with the left button only while Pen or Eraser is on and neither Shift nor Ctrl is held; with Select it pans and selects as before. A finger never draws: touch always pans, pinches and selects. While a stroke is being drawn, fingers on the canvas are ignored until they lift, and a card a finger was dragging goes back.
- Space+drag pans with every tool. A double-click or double-tap whose presses drew or erased opens no list.
- Only strokes on screen and in a margin around it are drawn. The margin is a quarter screen each way, and the drawn region moves when the view leaves it or zooms in to a quarter of its width.
- The stroke shows as it is drawn and is saved when the pointer lifts, as one change that Ctrl+Z undoes. Points are kept to half a pixel and at most 2,000 per stroke.
- The eraser removes whole strokes it passes within 8 screen pixels of. They fade while the button is held and go when it lifts, as one change, however many there were.
- Strokes are stored in the canvas file's top-level `x_aquamarine_ink` list, which Obsidian keeps but does not draw. Each is a list of points (vector, not an image), so a moved stroke is saved as the same stroke with its points shifted and syncs and merges by its id like a card. A read-only canvas shows its strokes and no toolbar.

### Export

- The note's options menu (the "..." beside the title, or the top bar's More on a phone) has Export as SVG and Export as PNG on a canvas. Either saves the whole canvas, whatever the view: every card, group, arrow and stroke, with a margin around them, in the current theme's colours and fonts. The file is named after the note, and a toast says it was exported.
- Cards show their title or text, wrapped to the card and cut with an ellipsis where it runs out. Note, record and link previews are not drawn, only their titles. A PNG has two pixels per canvas unit, fewer when that would pass 8,192 pixels a side.

## Modifiers

| Variant | Behaviour |
|---|---|
| Touch device | One-finger pan, two-finger pinch, tap to select, hold a card to drag it, hold empty space for the list of kinds. Handles are larger. The detail limit is 150 cards. |
| Phone width | The page toolbar has a "Show as list" button. It shows the cards as a list in reading order, drawn as on the canvas (Markdown rendered, a task with its checkbox), with groups as headings. A tap on a text card edits it with the canvas's editor, and the change saves when it loses focus; a tap on its checkbox, a link or a record does not. A tap on a note card opens its note, and only web addresses become links. Positions and arrows are unchanged. A screen reader reads each row by the same name as on the canvas: the card's title, a record card by its record's name, a link as "Link: " and its address, and a missing note or file as "Missing note: Plan". Rows that edit or open take focus with Tab, say "Enter to edit" or "Enter to open", and do that on Enter. "Show as canvas" goes back, and so does the next visit. |
| Mouse | Wheel pans; Ctrl+wheel zooms. |
| Locked note, or keys not yet available in an encrypted workspace | The canvas is read-only. Pan, zoom and select work. Nothing changes. |

## Cancel and interrupt

| Event | Effect |
|---|---|
| Escape while an arrow label or group name is being edited | Cancels that edit. |
| Escape while a text card is being edited | Ends editing and keeps the text. |
| Escape or a click while an arrow is being picked from the keyboard | Cancels it. No arrow is made. |
| Escape otherwise | Clears the selection. |
| Click outside the editing field | Leaves editing. |
| Navigate away | The canvas keeps its saved changes. Ctrl+Z works only while the canvas is open. |

## Edge cases

- Zoom stops at 5% and 400%. Fit never zooms in past 100%, so a single small card does not fill the screen.
- Undo of a delete restores the cards where they were, even if the canvas has changed since.
- A read-only canvas keeps its selection and view; only changes are refused.
- When a change arrives from another tab or device, the cards are replaced and the view stays where it is. Selected cards that are still there stay selected. Ctrl+Z then has nothing to undo from before the change. If the change deletes the card being edited, the arrow whose label is being typed, or a card in a keyboard arrow being made, that editing or arrow-making ends.
- A card with a custom hex colour is tinted and bordered like a preset card, on the canvas, in the phone list, in the far-zoom rectangles and in the export. Its border is the colour itself, moved toward the text colour in 10% steps only as far as it takes to stand at 3:1 on the card surface, in either theme.

## Open questions and verification

- **Not covered here.** Exporting a selection rather than the whole canvas.
- **Not built yet.** Dropping a block of a note, and a card for each of several pasted addresses.
- Keyboard and screen readers: `clients/app/test/canvas_surface.test.tsx` has "lets Tab leave the canvas after the last card and Shift+Tab before the first", "takes Tab past the last card to the next control after the canvas", "reaches a group with Tab before the cards inside it", "selects cards with Tab in reading order and moves them with the arrows, by 64 with Shift" and "connects two cards from the keyboard with C, picking the target with Tab, and names the arrow on both cards". `clients/app/test/canvas_cards.test.tsx` "cards for screen readers" covers the missing and link names, and Tab then Enter on a link card.
- Opening and levels of detail: `clients/app/test/canvas_viewport.test.ts` covers the fit, the phone's opening view, culling, which cards stay loaded and reading order. `clients/app/test/canvas_surface.test.tsx` has "shows only the cards in view and a quarter screen around it, in full once zoomed in, keeping the others mounted but hidden".
- Cards: `clients/app/test/canvas_cards.test.tsx`, and in `clients/app/test/canvas_surface.test.tsx` "edits the card under a double-click that pointer capture aimed at the surface, adding no card". Checked in a running build: pen strokes draw over cards, a double-click edits the card under it with the pen off and edits none with the pen on, and typing P in a card's editor does not switch to the pen.
- Touch: `clients/app/test/canvas_touch.test.ts` covers the gesture model. `clients/app/test/canvas_surface.test.tsx` has "starts no text card when empty space is double-tapped", "selects a card with a tap and starts editing it with a second tap", "pans when a finger drags a card at once, and moves a long-pressed card in canvas units as one undo step" and "puts a held card back when a pen comes down, and ignores fingers while the pen draws". Not tried on an Android device.
- The list: `clients/app/test/canvas_card_list.test.tsx` covers reading order, drawing, tap to edit and open, names and keyboard, and read only.
- AI: `clients/app/test/canvas_point.test.ts` covers what Ctrl+J asks about. `clients/app/test/canvas_cards.test.tsx` has "makes a text card from a dragged answer block, the question in bold above it" and "makes cards for records listed in an answer, by their own payload, and none for the canvas itself". `clients/app/test/ai_answer.test.tsx` has "asks about the whole canvas from an empty spot, and Place on canvas puts the answer there as a text card"; `clients/app/test/canvas_ai.test.ts` covers what each card sends. Dragging the handle onto a canvas was checked in headless Chromium on 2026-12-15, not in a test.
- Pen: `clients/app/test/canvas_ink_layer.test.tsx` "saves a pen stroke as one change, beside the cards, without the surface seeing the pen"; "leaves touch to the surface, and a mouse too until P or E picks a tool"; "removes every stroke one eraser press crosses in one change, and keeps the rest"; "leaves a pen on a card to the surface with the select tool, and inks over it with the pen tool"; "keeps a double-click that drew from the surface, so it starts no text card"; "pans instead of drawing while Space is held, with the pen tool on"; "takes Escape to leave the pen tool only, and lets it through to the surface with the select tool"; "draws only the strokes on screen and in the margin around it, and follows a pan"; "saves the next stroke in the colour picked from the toolbar's colour button". `clients/app/test/canvas_ink.test.ts` covers storage, rounding and simplifying, eraser hit tests and which pointer inks.
- Free arrows: `clients/app/test/canvas_arrows.test.ts` covers where an end snaps and moving an arrow between the two lists with its id; `clients/app/test/canvas_surface.test.tsx` has "leaves an arrow dropped on empty space with a free end, and snaps an end dropped just outside a card to it, keeping the arrow's id". The server's checks and published copy are tested in `crates/aquamarine-server/src/routes/pages/canvas.rs`.
- Project cards were checked in headless Chromium on 2026-12-31: a tick with Undo, 300 open tasks, none, a low card, an archived and a missing project.
- Link cards: `clients/app/test/canvas_links.test.ts` covers that nothing is sent without a yes, and that Undo and Redo keep what was read. The rest was checked in headless Chromium on 2026-12-31 with a stand-in for the server's answer.
- Export: `clients/app/test/canvas_export.test.ts` "draws cards, arrows and ink in the look's colours, framing all of them" and the text-wrapping test. The theme colours, the menu items and the saved files were checked by hand in Chromium, light and dark.
- Behaviour above is from the canvas code in `clients/app/src/canvas/` (`surface.tsx`, `viewport.ts`, `edit.ts`, `edges.tsx`, `touch.ts`, `card_list.tsx`, `ink*` for the pen, `cards/` for the cards and `export.ts` for export, `links.ts` and `link_info.ts` for link cards).
