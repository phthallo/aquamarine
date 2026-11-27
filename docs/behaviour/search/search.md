# Search

## Summary

Search finds pages, tasks, projects and routines by text. It is the Search screen, opened from the palette or the sidebar. The user types, results group by kind, and a click opens one. Pressing Enter in the box opens the first result. The Ask button, or Enter when nothing matches, asks the notes a question instead, which is described in [ask](ask.md). The quick palette filter on page titles hands its query to this screen ([shell documents](../shell/)).

## The simple case

The user opens Search and types "budget". After a short pause the screen lists pages, tasks and projects containing "budget". They click a page and it opens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty: screen opens
    Empty --> Typing: first character
    Typing --> Waiting: pause under 250 ms
    Waiting --> Results: server answers
    Waiting --> Results: server unreachable (this device)
    Results --> Typing: more typing
    Typing --> Empty: text cleared
    Results --> [*]: result opened
```

### Starting

The screen opens with the box focused, placeholder "Search, or ask a question". A route `search/<query>` opens with the query filled and searched at once. The palette hands over its query this way.

### Ending at once

Leaving the box empty shows no results. Opening and leaving does nothing else.

### Becoming extended

Typing starts a search 250 ms after the last keystroke. Each new character cancels the one waiting.

### While extended

- The server searches page titles and bodies, task titles and notes, project names and routine names, case-insensitively, as a substring. At most 20 pages and 20 tasks are returned. Not confirmed: limits for projects and routines.
- In an encrypted workspace the server cannot read sealed pages. This device searches the pages it can decrypt and adds them to the results.
- An older answer never replaces a newer query's results. Not confirmed in the code beyond the debounce.
- Results show under "Pages", "Tasks", "Projects" and "Routines". When nothing matches, the screen says "Nothing matches “<query>”".
- Enter opens the first result: the first page, else the first task, else the first project, else the first routine. If Enter is pressed while results are still loading, it acts when they arrive.
- Enter asks only when the typed text has no results, and the Ask button always asks ([ask](ask.md)). An answer shows above the results, which stay visible.

### Finishing

A result opens as any navigation does: a plain click waits out the double-click window and opens in the current tab; a second click opens a new tab ([navigation](../foundations/navigation.md)). The route stays `search/<query>` in the tab it left.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Query from the palette | Opens searched. | Editing the text searches again. |
| Encrypted workspace, key on this device | Local decrypted results are added. | No effect. |
| Encrypted workspace, no key | Sealed pages cannot match by body. | No effect. |
| Token without a read scope | Results hold only the families the token reads. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not confirmed. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | The screen closes; the text is lost. | Same. |
| Switch workspace | Rebuilt for the other workspace. | Same. |
| Window hidden or closed | No effect. | The text is lost on close. |
| Server unreachable | Search runs over this device's records. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Sealed pages are not matched by body. | Same. |
| Changed elsewhere | Results are not refreshed until the next search. | Same. |
| Deleted elsewhere | A result for a deleted record can still show until the next search. Not confirmed. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token sees only the families its read scopes allow.

**Encryption.** See Edge cases and the [privacy model](../../privacy-model.md).

**Offline and sync.** Offline, search runs over this device's copy: pages cached, tasks, projects.

**Other devices and members.** Everyone in the workspace searches the same records.

**History and undo.** No search history is kept.

**Containers.** Search covers the current workspace only.

**Archived and locked state.** Not confirmed whether archived pages are included. Locked pages cannot match by body.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension records are not searched here.

**AI and MCP.** Ask uses the same screen ([ask](ask.md)). MCP clients have a `notes_list` tool with a text query.

**Notifications and webhooks.** No interaction.

**Preferences.** No interaction.

## Edge cases

- A query of only spaces searches nothing.
- Searching is plain substring, so "bud" finds "budget".
- Local search results can differ from the server's.

## Open questions and verification

- Not confirmed: Escape in the box, archived pages in results, project and routine limits.
- Kept tests: `clients/app/test/palette.test.tsx` "finds pages by scattered letters and hands the query to the full search". `clients/app/test/store.test.js` "opens the daily note, a cached page and search from this device while the server is down". Server: `test/integration/api_test.rb` "search returns matching pages, tasks, projects and routines"; `test/integration/api_scopes_test.rb` "search and the change feed answer only the families the token reads"; `test/models/task_test.rb` "search matches title and notes".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
