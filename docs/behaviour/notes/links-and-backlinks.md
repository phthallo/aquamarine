# Links and backlinks

## Summary

A wikilink is text like `[[Weekly review]]` in a note's body. It points at another note by title or alias. Read mode shows it as a link; a link to a page that does not exist is marked as missing. A backlink is the other direction: the "Linked from" list under a note shows the notes whose text links to it. Links and backlinks are worked out on this device from bodies, titles and aliases, so they work offline. This document owns how a link finds its note, what a click does and what the lists show.

## The simple case

The note "Trip" contains `[[Packing list]]`. In read mode "Packing list" shows as a link. The user clicks it; after the double-click window the note "Packing list" opens in the current tab. At the bottom of "Packing list", "Linked from" lists "Trip". Clicking it opens "Trip".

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

- **Writing a link.** Typing `[[` in a note, or the "link" button in the formatting toolbar, offers a picker of note titles. Choosing one writes `[[Title]]`. Text after a pipe, `[[Title|shown text]]`, is the text shown. A link to a heading or alias is written the same way. Not confirmed how heading links resolve.
- **Reading.** Read mode, the page widget, and previews show links as links with the shown text. A link to a missing page is marked as missing.
- **Backlinks.** Read mode shows "Linked from" under the text when at least one note links here. The links widget and other lists show the same set.

### Ending at once

A click with Ctrl, Cmd, Shift or Alt, or Enter on a focused link, opens at once in the current tab ([actions and input](../foundations/actions-and-input.md#starting)). A click inside edit mode places the cursor and does not follow the link. Not confirmed on every platform.

### Becoming extended

A plain click waits out the double-click window with nothing changing.

### While extended

A second click on the same link opens the note in a new tab instead.

### Finishing

**Resolving.** The target is found by title first and aliases second, among active notes, then among archived ones. Matching ignores case. If two notes share a title, the first found wins. Which one is not confirmed.

**Existing target.** The note opens in read mode.

**Missing target.** A new note screen opens with the link text as its title ([create a page](create-a-page.md)). Nothing is created until the user types. Leaving it blank discards it.

**Backlinks.** A note's backlinks are the notes whose bodies link to its title or one of its aliases. They are worked out from the notes this device has: a note whose body has not loaded may be missing until it loads. A note is not listed as linking to itself. Not confirmed.

**Renaming.** Links are not rewritten when a title changes ([rename a page](rename-a-page.md)). The old links become missing and the backlinks go; an alias for the old title ([page properties](page-properties.md)) keeps them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain click, preference on | Waits, then opens in the current tab. | A second click opens a new tab. |
| Plain click, preference off | Opens at once. | Not applicable. |
| Ctrl, Cmd, Shift or Alt | Opens at once in the current tab. | No effect. |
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
| Escape | Closes the link picker or form. | Same. |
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

**Publishing.** A link to a note in a published note opens that note's public page only if it is published. Not confirmed.

**Extensions.** Extensions can read link lists. Not confirmed.

**AI and MCP.** The AI and MCP clients write the same syntax.

**Notifications and webhooks.** No interaction.

**Preferences.** "Double-click opens in a new tab" and "Double-click speed".

## Edge cases

- **Missing links** become real when a note with that title or alias is created.
- **Links in code blocks** are not links. Not confirmed.
- **Links to a heading or block** are not confirmed.
- **Many matches.** Duplicate titles give an ambiguous link.
- **A web link labelled with its own address**, or a piece of it such as `%20Start.pdf`, shows a readable label in read mode and in the editor: the file name without its extension and the type, "Computer Science - T1 2026 Start (PDF)", or the host and the last part of the path, "unsw.edu.au/handbook". The page text keeps the address. In the editor the address shows again while the cursor is in the link. Published pages, rendered by the server, show the address.
- **Notes beyond the first 200** that the server sends are not seen by link resolution ([page tree](page-tree.md#open-questions-and-verification)).

## Open questions and verification

- **Looks like a bug: links resolve only against the 200 notes the server sends.** A link to an older note shows as missing and clicking opens a new empty note with that title. `app/controllers/api/v1/pages_controller.rb:12-14`.
- Ambiguous titles, heading links, links in code and a self link are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "renders links and backlinks in read mode and opens a missing page as new". `clients/app/test/markdown.test.js`: "renders wikilinks with their target title, marking missing pages"; "labels a link written as its own address with the file or page name"; `clients/app/test/editor.test.ts` "shows a link labelled with its own address by its file name until the cursor enters it"; "counts words and link targets without the frontmatter". Server `test/models/page_test.rb` "wikilinks become backlinks".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
