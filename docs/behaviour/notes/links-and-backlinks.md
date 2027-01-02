# Links and backlinks

## Summary

A wikilink is text like `[[Weekly review]]` in a note's body. It points at another note by title or alias. Read mode and edit mode show it as a link; a link to a page that does not exist is marked as missing. A backlink is the other direction: the "Linked from" list under a note shows the notes whose text links to it. Links and backlinks are worked out on this device from bodies, titles and aliases, so they work offline. A note's link graph, which draws the same links with the tasks, events and records that connect to the note, opens from the note's "Note options" menu and from the Links widget. This document owns how a link finds its note, what a click does, what the lists show and the graph.

## The simple case

The note "Trip" contains `[[Packing list]]`. In read mode "Packing list" shows as a link. The user clicks it; after the double-click window the note "Packing list" opens in the current tab, in edit mode. At the bottom of "Packing list" in read mode, "Linked from" lists "Trip", and the footer counts "1 backlink". Clicking "Trip" opens it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Shown
    Shown --> Waiting: plain click on a link (double-click opens a tab is on)
    Waiting --> Opened: window ends (current tab)
    Waiting --> Opened: second click (new tab)
    Shown --> Opened: modified click, Enter
    Opened --> [*]: note exists
    Opened --> NewNote: link is missing (new note with the link text as title)
```

### Starting

- **Writing a link with `[[`.** Typing `[[` in edit or source mode opens a list of up to 8 note titles under the cursor. Typing narrows it: titles that start with the typed text come first, then titles with a word that starts with it, then titles that hold it, then titles within one typo. An empty query lists the first notes the device holds. Arrow keys move, Enter or Tab chooses, and Escape closes the list and leaves `[[` as typed. The open note and titles that cannot sit in a link (they contain `]`, `|` or `#`) are not listed. Choosing writes `[[Title]]`. With no match the list reads "No Notes match".
- **Writing a link with the Link button.** Selecting text in edit mode shows the formatting toolbar; its Link button opens a "Note or link" field. Typing lists matching notes, and, when the text looks like an address, a row "Link to <address>" (chosen first in that case). Choosing a note replaces the selection with `[[Title]]`, or `[[Title|selected text]]` when the selected words differ from the title. Choosing the address row makes an ordinary web link. An empty field with Remove takes a link off. Ctrl/Cmd+Shift+K in the editor opens the same field.
- **Aliases and shown text.** Text after a pipe, `[[Title|shown text]]`, is the text shown. A link to an alias is written the same way.
- **Markdown links to notes.** A Markdown link to a note's file, `[the list](Lists/Packing%20list.md)` as Obsidian writes with wikilinks off, is a link to that note: it shows its own words, opens the note, counts as a backlink and is rewritten on rename. Only a relative address ending in `.md` counts; a web address, one starting with `/` or `#`, and other files do not. The note is found by the file name, without its folders. `![text](Note.md)` counts as a link too. A link whose words are a daily note's title, `[2026-11-21](2026-11-21.md)`, shows the day in the workspace's date format, as `[[2026-11-21]]` does.
- **Link style.** Settings, General, "Link style" ("Wikilinks [[Note]]", the default, or "Markdown links [text](note.md)") sets how the app writes links: the `[[` list, the Link button, the insert menu's Note row, AI suggestions in the margin and a task or event converted to a note. With Markdown links, choosing "Trip plan" in the folder "Projects" writes `[Trip plan](Projects/Trip%20plan.md)`, and the Link button writes the selected words, `[the plan](Projects/Trip%20plan.md)`. The address is the note's path in the workspace folder, with spaces as `%20` and `( ) # % [ ]` and the characters a file name cannot hold encoded or replaced as the folder names files. Links already in notes stay as they are: changing the setting never rewrites text. The AI's note writes follow the setting as well ([note suggestions](../ai/note-suggestions.md)).
- **Heading links.** `[[Title#Heading]]` opens the note Title at the top; the heading part is ignored. Read mode labels it "Title" and edit mode "Title#Heading" when there is no alias.
- **Reading.** Read mode, the "Note" pane widget and previews show links as links with the shown text. A link to a missing page is marked as missing, in read mode and in edit mode, wikilink or Markdown link. In edit mode a Markdown link whose words are a daily note's title shows the day, as `[[2026-11-21]]` does, until the cursor enters it. `![[Note]]` is a plain link, not an embed. `![[photo.png]]` shows the attached image of that name, and `![[photo.png|300]]` sets its width to 300 px. `[[report.pdf]]` to an attached file shows as a link, and clicking it in read mode or the Note widget downloads the file. A file link is matched by file name only, ignoring any folder in it ("img/photo.png" finds "photo.png") and ignoring case. A file with no attachment of that name shows "Image not available" or "File not available" and links nowhere. A published page shows only some images ([publishing](publishing.md)).
- **Links outside notes.** Links in search answers, AI replies, a task's notes in a widget and canvas cards open the same notes, records and files, and a footnote number scrolls to its footnote. On a canvas card, the link back from a footnote shows the start of the card's text. A link to a missing note creates nothing there: a notice says `No note is named “Title”`, or `No file is named “report.pdf”` for a file name, with a daily note named as its day.
- **Backlinks.** Under the text, a "Links" section lists what the note links ("In this note") and what links to it ("Links here"), side by side in a wide note and stacked below 600 px. It shows when the note has at least one link either way. The footer counts backlinks ("1 backlink", "N backlinks"). Notes are sorted by title. Daily notes come after them, newest date first, and more than 3 fold into one row, "N daily notes", that opens and closes. Each list shows its first 8 rows, then "Show N more", which shows the rest; a single row left over is shown instead of "Show 1 more". "Open graph" at the top right of the section opens the Links widget, or brings it forward when a pane already has it; on a phone it opens the graph as a sheet. The Links widget's List mode shows the same lists.
- **Other records in "Links here".** "Links here" also names the tasks, events, projects, routines and records of extensions that link to the note, and the member's workflows with a step that names it, each with its kind. What only has the same web address or file as the note comes last of these, with a globe and "Same address" or a paperclip and "Same file" in place of the kind, and a note that is under "In this note" isn't named again for that ([the same web address](../ai/about.md#the-same-web-address)). They load after the note is drawn, so the note opens without waiting for them. A project links to a note that is its note, and a routine to a note that one of its steps opens. The server gives at most 200 of each kind; when it holds more, the list ends with "N more". In an encrypted workspace the encrypted ones come from this device ([references and mentions](references-and-mentions.md)).
- **The link graph.** Described in its own section below.

### Ending at once

A click with Alt, or Enter on a focused link, opens at once in the current tab ([actions and input](../foundations/actions-and-input.md#starting)). In the web app, a click with Ctrl, Cmd or Shift on a link to a note opens the note in a new browser tab or window. In the desktop app, and on a link to a missing note, a record or a file, it opens at once in the current tab. A click inside edit mode places the cursor and does not follow the link. Not confirmed on every platform.

### Becoming extended

A plain click waits out the double-click window with nothing changing.

### While extended

A second click on the same link opens the note in a new tab instead.

### Finishing

**Resolving.** The target is found by title first and aliases second, among active notes, then among archived ones. Then, for a name no title or alias matches, by the name the note's file has in the workspace folder, so `[q](Q4-%20plan.md)` finds "Q4: plan". Then the same without a trailing " (2)", the number the folder adds to a second file of the same name, so "Report (2)" finds "Report (2)" when it exists and "Report" when it does not. Matching ignores case. If two notes share a title, the first found wins. Which one is not confirmed. The server resolves links the same way for its own backlinks and for publishing.

**Existing target.** The note opens in edit mode.

**Missing target.** A new note screen opens with the link text as its title ([create a page](create-a-page.md)). Nothing is created until the user types. Leaving it blank discards it.

**Backlinks.** A note's backlinks are the notes whose bodies link to its title or one of its aliases. They are worked out from the notes this device has: a note whose body has not loaded may be missing until it loads. A note is never listed as linking to itself.

**Renaming.** Renaming a note from the page tree, or from the editor's title field once the title edit ends, rewrites `[[Old title]]` in the notes that linked to it ([rename a page](rename-a-page.md)), and the file name in Markdown links to it, keeping their words and folders: `[the trip](Trips/Trip.md)` becomes `[the trip](Trips/Japan%202026.md)`. Links by an alias are untouched. A note this device cannot read or load keeps its old link, which becomes missing; an alias for the old title ([page properties](page-properties.md)) keeps it working.

### The link graph

The graph shows a note's neighbourhood: the notes and records it links on one side, and the notes, tasks, events and records that link to it on the other. It is drawn from what this device holds, so it works offline and in an encrypted workspace, and a locked note has no graph.

- **Opening it.** The Links widget, a pane widget that follows the open note, draws it. "Open graph" in the note's Links section, "Graph" in the "Note options" menu (the … button in the toolbar) and "Show graph for this note" in the palette open that widget as a pane on the right, or bring it forward when a pane already has it. Below 600 px of window width they open the graph as a sheet from the bottom instead, and where there are no panes as a dialog. Choosing a node, or Escape from a node, closes the sheet or dialog.
- **Layout.** The graph is laid out by forces, as Obsidian's local graph is: linked nodes pull together, all nodes push apart, and no two nodes overlap. The open note is held in the middle and drawn in the accent colour. Links out lean to its right and links in to its left. Nodes are small circles, larger the more links they have, joined by thin lines. The same note is laid out the same way each time. The layout settles before it is drawn, so the graph appears still; it only moves after a node is dragged, until it settles again, and it stops moving while off screen. With reduced motion (the system setting or this device's motion setting) a dragged node moves alone and nothing else follows.
- **What is drawn.** One node per linked note, a dashed node for a link to no note and no stored file (its label as written), and nodes for tasks, events and extension records that link to or from the note. Archived notes, templates and conflict copies are left out, and so are links to itself. More than 5 daily notes are drawn as one node, "N daily notes"; choosing it draws each of them, and "Group daily notes" in the options menu folds them again. Past 120 nodes the furthest are folded into "+N more" per side; choosing one opens a list of its members with "Back to graph".
- **Labels.** Each label sits under its node, or over it when the space under is taken, cut with "…" past 24 characters. Labels never overlap each other or cover another node: a label with no free place is left out, and nodes with more links are labelled first. Zoomed out below 70%, only the open note and the hovered or focused node keep their labels. Those two are always labelled, up to 48 characters.
- **Hover and focus.** Hovering or focusing a node draws it in the accent colour, draws its lines in the accent colour, and dims every node, line and label not linked to it.
- **A node.** A node is a link: click or Enter opens the note, a missing node opens a new note with that title, a tag node opens the tag's notes, and a task, event or record opens in its tab or sheet. Ctrl or Cmd with a click, or a middle click, opens a note in a new tab. Tab moves through the nodes, the open note first. Dragging a node moves it; it does not drag the note to a pane, as the lists' links do. Each node's accessible name says its relation ("Weekly review, linked both ways", "Budget, links here, 2 steps", "Packing list, not created yet").
- **Pan and zoom.** Dragging the background pans; the wheel, or a pinch on a touch screen, zooms about the pointer, from 20% to 400%. "Fit graph" shows the whole graph again. Until the view is panned or zoomed by hand, the graph refits when the tile changes size.
- **Options.** The "Graph options" menu holds "1 step out" or "2 steps out" (two steps adds the notes linked with the first-step notes), and the checkboxes "Daily notes" (on), "Tags" (off: each tag of a drawn note as a node "#name" joined to its notes), "Notes not created yet" (on) and "Arrows" (off: an arrowhead at the linked end of each line). In the Links widget each choice is saved in the widget's settings.
- **Empty.** A note with no links shows "No links yet. Type [[ in the note to link one."
- **The Links widget.** A bar holds "Graph" and "List", "Fit graph" and "Graph options". The mode is saved in the widget's settings, Graph by default. List shows the same lists as the note's Links section. A tile narrower than 300 px keeps only "Graph options" in the bar, with Graph and List in the menu. A tile with less than 140 × 100 px for the drawing shows the lists. With no note open or a locked note it reads "No note open", and "Loading" while the body is fetched.
- **Screen readers.** The graph is a group named "Link graph of <note>" holding focusable links with names. Its text alternative is List mode.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain click, preference on | Waits, then opens in the current tab. | A second click opens a new tab. |
| Plain click, preference off | Opens at once. | Not applicable. |
| Ctrl, Cmd or Shift | In the web app, opens the note in a new browser tab or window. In the desktop app, opens at once in the current tab. | No effect. |
| Alt | Opens at once in the current tab. | No effect. |
| Link with a pipe | Shows the text after the pipe. | No effect. |
| Link to an alias | Opens the note that has the alias. | No effect. |
| Link to a missing page | Opens a new note with that title. | No effect. |
| Link to an archived note | Opens it when no active note matches. | No effect. |
| Encrypted workspace, note locked | Its links and backlinks are unknown on this device. | No effect. |
| Page widget | A click opens the target in a tab. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the `[[` list, the link form or the graph dialog. | Same. |
| Click outside | Closes the picker. | The waiting open runs first. |
| Navigate away | A waiting open runs, then the new navigation ([navigation](../foundations/navigation.md#while-extended)). | Same. |
| Switch workspace | The screen closes. | The waiting open may land in the new workspace. Not confirmed. |
| Window hidden or closed | No effect. | No effect. |
| Server unreachable | Links resolve from this device's copy. | Same. |
| Signed out | The screen is gone. | Same. |
| Key unavailable | Links in locked notes are not read. | Same. |
| Changed elsewhere | Links and backlinks update within 30 seconds. | Same. |
| Deleted elsewhere | A link to the deleted note shows as missing. | A click opens a new note with that title. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Links work for every member.

**Encryption.** Links are in the sealed body, so a locked note's links are unknown on this device and it is not listed in other notes' backlinks. Not confirmed on the server's own backlink list.

**Offline and sync.** Resolved on this device from its copy.

**Other devices and members.** Their edits to titles, aliases and bodies change the links here within 30 seconds.

**History and undo.** None.

**Containers.** Links ignore folders and sections. Two notes in different folders with the same title are ambiguous.

**Archived and locked state.** Archived notes are found after active ones. Locked notes are not.

**Workspace folder.** Links in files use the same title syntax. Obsidian link definitions are kept as written.

**Publishing.** A link to a note in a published note, wikilink or Markdown link, opens that note's public page only if it is published, and otherwise shows only its words ([publishing](publishing.md)).

**Extensions.** Extensions can read link lists. Not confirmed.

**AI and MCP.** The AI writes wikilinks; in a workspace whose link style is Markdown links, the server rewrites each `[[Title]]` or `[[Title|words]]` the model puts in a note as a Markdown link to the note's file before saving, leaving embeds, heading links, code, frontmatter and lines the note already had alone. MCP clients and workflow steps the owner wrote save their text as sent.

**Notifications and webhooks.** No interaction.

**Preferences.** "Double-click opens in a new tab", "Double-click speed" and "Link style".

## Edge cases

- **Missing links** become real when a note with that title or alias is created.
- **Links in code blocks and spans** are not links, and neither are links inside `%%` or `<!-- -->` comments. Read mode, backlinks, rename rewriting and the published page all skip them.
- **Links to a block** (`[[Note#^id]]`) are not supported; the part after `#` is ignored.
- **Many matches.** Duplicate titles give an ambiguous link: active notes beat archived ones and titles beat aliases, and among equals the first note the device holds wins.
- **A web link labelled with its own address**, or a piece of it such as `%20Start.pdf`, shows a readable label in read mode and in the editor: the file name without its extension and the type, "Computer Science - T1 2026 Start (PDF)", or the host and the last part of the path, "unsw.edu.au/handbook". The page text keeps the address. In the editor the address shows again while the cursor is in the link. Published pages, rendered by the server, show the address.
- **Many notes.** The app loads the note list in pages of 200 until the server has no more, so link resolution sees every note, archived ones included ([page tree](page-tree.md)).

## Open questions and verification

- A link to a heading or block opens the note at the top: confirmed. Whether a locked note counts in the server's own backlink list is Not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "renders links and backlinks in read mode and opens a missing page as new"; "offers notes by title after [[, writes the chosen one as a link, and leaves [[ as typed on Escape"; "renaming a note rewrites links to its title in other notes, not links by an alias or in locked notes". `clients/app/test/markdown.test.js`: "renders wikilinks with their target title, marking missing pages"; "labels a link written as its own address with the file or page name"; "renders the parity fixture as the published renderer does"; "counts words and link targets without the frontmatter". `clients/app/test/editor.test.ts` "is a wikilink by default and a Markdown link to the note's file where the workspace writes those"; "shows a Markdown link to … as a wikilink would, until the cursor enters it". Markdown links: `clients/app/test/note_links.test.ts` (writing and reading back); `clients/app/test/markdown.test.js` "counts Markdown links to notes' files as links", "reads a note full of unclosed links once"; `clients/app/test/store.test.js` "Markdown links to notes' files"; `crates/aquamarine-core/tests/note_links.rs`; `crates/aquamarine-server` unit test `markdown_links_to_note_files_are_links_too`; contract cases `published/markdown-links` and `ai/markdown-links-in-note-writes`. `clients/app/test/app_links.test.tsx` "opens its note, record or footnote in the app from …" and "makes no note when no … is named …, and says so in the link's words" (links outside notes), and "has it for …+click on a note link in read mode". `clients/app/test/link_graph.test.ts`: the `graphAround` tests (sides, missing notes, canvases, archived notes, records, the filters and tag nodes, the +N more cap, speed); `foldDaily`; the force layout (same seed, same layout; settled with no nodes touching, links out right and links in left; nodes kept in place when the graph changes); `placeLabels` (no overlaps, forced labels, zoomed out); the link rows (daily notes by date, folding, "Show N more"); the "Links widget" tests (opening, new tabs, saved settings, List mode, a small tile, the phone sheet); and "note footer links".
Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
