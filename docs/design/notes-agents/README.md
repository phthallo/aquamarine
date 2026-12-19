# Notes agents: suggestion popover and sheet

Options for the G16 (Link gardener) and G18 (Contradiction check) suggestions, drawn with the app's own stylesheets (`marks-options.html?v=a|b&w=1280|390`).

| Option | 1280 popover | 390 Changes sheet |
| --- | --- | --- |
| A | `option-a-1280.png`: writer and time in the head, the reason as a quiet line ("Close to “Venue options”", "Newer: Venue confirmed (12 Dec)"), then the line as it would read, then Link or Update line and Ignore | `option-a-390.png`: each suggestion row keeps the writer, what and where, with labelled Link or Update line and Ignore buttons under it |
| B | `option-b-1280.png`: the reason replaces the writer in the head, the change shown as a strike-through and the new words | `option-b-390.png`: check and cross icon buttons at the end of each row |

Picked A for both:

- The head matches the change popover that 7.1 shipped (writer, time), so changes and suggestions read the same way.
- B's head truncates at 248 px ("Newer: Venue confirmed (12 D…") and drops which agent wrote it.
- Showing the whole new line lets the member check the link or the new value in place, without reading a diff.
- On the phone, labelled buttons say what will happen. A check mark could mean Link, Update line or "seen".
- One outline button and one ghost button per suggestion keeps a single focal action per row.

As built, from the app through `script/drive.mjs` against a real server running both passes:

- `real-link-1280.png`: the Link gardener's near link, "Close to “Catering”", with Link and Ignore.
- `real-update-1280.png`: the Contradiction check's "Newer: Venue confirmed (19 Dec)" and the line as it would read. "Update line" is wider than "Add", so the "2 of 2" counter and its arrows wrap under the buttons as one group.
- `real-sheet-390.png`: the Changes sheet on a phone, each row with its own buttons. The button stays while a suggestion waits, since a phone has no margin for its ring.
