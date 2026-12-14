# Search

## Summary

Search finds notes, tasks, projects and routines by text. It is the Search screen, opened from the palette: the "Search" command, or the "Search everything for “<text>”" row that the palette shows under what the user has typed. The user types, results group by kind, and a click opens one. Pressing Enter in the box opens the first result. A "Filter" menu narrows the results by type, tag, change date, task status and archived state. The Ask button, shown only when the workspace has answers turned on and a key saved, asks the notes a question, which is described in [ask](ask.md).

## The simple case

The user opens Search and types "budget". After a short pause the screen lists notes, tasks and projects containing "budget", each under its own heading with a count. They click a note and it opens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty: screen opens
    Empty --> Typing: first character or a filter
    Typing --> Waiting: pause under 250 ms
    Waiting --> Results: server answers
    Waiting --> Results: server unreachable (this device)
    Results --> Typing: more typing or a filter change
    Typing --> Empty: text and filters cleared
    Results --> [*]: result opened
```

### Starting

The screen opens with the box focused, placeholder "Search". A route `search/<query>` opens with the query filled and searched at once. The palette hands over its query this way.

### Ending at once

Leaving the box empty, with no filter chosen, shows no results. Opening and leaving does nothing else.

### Becoming extended

Typing or changing a filter starts a search 250 ms after the last change. Each new change cancels the one waiting, and a slow answer to an older query never replaces the results of a newer one. Any answer shown from a question to Ask is cleared.

### While extended

- **Filters.** "Filter" opens a menu: "Type" (Notes, Tasks, Projects, Routines), "Tag" (only when some note or task has tags), "Changed" (today, this week, this month), "Task status" (Open tasks, Done tasks) and "Archived". Each choice becomes a chip such as "Only notes", "Tagged #garden", "Changed this week", "Open tasks" or "Archived". The chip's × removes it. Alt-click on a "Tagged" or task status chip turns it to its opposite ("Not tagged #garden", "Done tasks"). A filter with no text finds everything it allows; "Nothing matches these filters" shows when nothing does.
- **What matches.** The server matches note titles and bodies, task titles and notes, project names and routine names, ignoring case, as a substring. It returns at most 20 notes and 20 tasks, newest change first for notes. Projects and routines have no limit. Folders and sections are not results.
- **Snippets.** When a note's body or a task's notes matched, the row shows one line of that text around the first match, with the match in bold, Markdown marks and frontmatter left out, and "…" where it was cut. A subtask's row says "in <parent task>". Archived items are left out unless the "Archived" filter is on, which also leaves out tasks.
- **Encrypted workspaces.** The server cannot read sealed note bodies and matches their titles only. This device searches the notes it has opened and adds those it finds to the results.
- **Headings.** Results show under "Notes", "Tasks", "Projects" and "Routines", each with a count. When nothing matches, the screen says "Nothing matches “<query>”".
- **Enter.** It opens the first result: the first note, else the first task, else the first project (its task list), else the first routine. If Enter is pressed while results are still loading, it acts when they arrive. With no results it does nothing.
- **Project dots.** A project result shows a dot in the project's colour.
- **Ask.** The Ask button asks ([ask](ask.md)). It shows only when the workspace has answers turned on and a key saved, read from `/settings/ask` and read again when the device is back online. An answer shows above the results, which stay visible.
- **Dragging.** A note, project or routine row can be dragged out of the results, for example onto the page tree ([move a page](../notes/move-a-page.md)).

### Finishing

A result opens as any navigation does: a plain click waits out the double-click window and opens in the current tab; a second click opens a new tab ([navigation](../foundations/navigation.md)). A project result opens the task list filtered to that project at once. The route stays `search/<query>` in the tab it left.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Query from the palette | Opens searched. | Editing the text searches again. |
| Filter chosen | Searches again at once. | Removing the chip searches again. |
| Encrypted workspace, key on this device | Local decrypted results are added. | No effect. |
| Encrypted workspace, no key | Sealed notes match by title only. | No effect. |
| Token without a read scope | Results hold only the families the token reads. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No handler: it does nothing in the box. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | The screen closes; the text and filters are lost. | Same. A search in flight is dropped. |
| Switch workspace | Rebuilt for the other workspace. | Same. |
| Window hidden or closed | No effect. | The text is lost on close. |
| Server unreachable | Search runs over this device's records. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Sealed notes match by title only. | Same. |
| Changed elsewhere | Results are not refreshed until the next search. | Same. |
| Deleted elsewhere | A result for a deleted record can still show until the next search. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token sees only the families its read scopes allow.

**Encryption.** See Edge cases and the [privacy model](../../privacy-model.md).

**Offline and sync.** Offline, search runs over this device's copy of notes (archived ones too, with the "Archived" filter), tasks, projects and routines, and matches the same fields.

**Other devices and members.** Everyone in the workspace searches the same records.

**History and undo.** No search history is kept.

**Containers.** Search covers the current workspace only.

**Archived and locked state.** Archived records show only with the "Archived" filter ([delete and restore a page](../notes/delete-and-restore-a-page.md)). Locked notes cannot match by body.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension records are not searched here.

**AI and MCP.** Ask uses the same screen ([ask](ask.md)). MCP clients have a `notes_list` tool with a text query.

**Notifications and webhooks.** No interaction.

**Preferences.** No interaction.

## Edge cases

- A query of only spaces with no filter searches nothing.
- Searching is plain substring, so "bud" finds "budget".
- Local search results can differ from the server's: they have no 20-result limit.
- A "Tag" filter lists the tags found on this device's notes and tasks only.

## Open questions and verification

- Not confirmed: whether a result for a deleted record can still show, and the screen's behaviour on a slow network beyond the 250 ms pause.
- Kept tests: `clients/app/test/search.test.tsx` "opens the first result on Enter, also when Enter comes before the results"; "does nothing on Enter when nothing matches, and hides Ask without a key"; "keeps the results under an answer from the Ask button". `clients/app/test/search_filters.test.ts` (the filters and "archived keeps archived notes"). `clients/app/test/palette.test.tsx` "finds pages by scattered letters and hands the query to the full search". `clients/app/test/store.test.js` "opens the daily note, a cached page and search from this device while the server is down". Server, `crates/aquamarine-contract/tests/cases/workspace.rs`: `workspace/search-show`, `workspace/search-filters` (includes `archived=1`) and `workspace/search-trims-to-scopes`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
