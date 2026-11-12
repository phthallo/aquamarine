# Bug triage

Every suspected defect found while drafting or verifying, merged by root cause. Severity: **high** loses work, traps the user, or affects every feature; **medium** is wrong but recoverable; **low** is cosmetic. Decision: `fix` or `product call`. Nothing here has been confirmed against the running product yet.

## Summary

| # | Title | Severity | Decision |
|---|---|---|---|
| 1 | Switching workspace discards queued writes | high | fix |
| 2 | Renaming a locked note is refused | medium | fix |
| 3 | Editor save undoes a rename made in the tree | medium | fix |
| 4 | Rename field has no length limit | low | fix |
| 5 | Escape in a rename field may commit on desktop engines | medium | fix if confirmed |
| 6 | Renaming does not update links to the old title | medium | product call |

## 1. Switching workspace discards queued writes

- **Where the user meets it:** they make changes offline (or while writes are waiting), then switch workspace from the sidebar switcher, Settings, or the palette. Deleting a workspace and signing out do the same; the sign-out confirmation does not mention waiting writes.
- **What happens:** every queued write for the old workspace is dropped. The changes are gone from this device and never reach the server. No warning.
- **Expected:** the old workspace's writes are kept and sent, or the user is warned with the number of waiting writes before switching or signing out.
- **Reproduction:** go offline; rename a page; switch workspace; switch back and go online. The rename is gone.
- **Cause:** `clients/app/src/store.ts` `clearRecords()` empties `outbox`; it is called from `chooseWorkspace` (used by `switchWorkspace`), `deleteWorkspace` and `dropSession`.
- **Note:** discarding on a 401 is covered by a kept test ("a 401 on a write signs out and forgets the workspace data") and may be intended; switching is not.
- **Raised by:** [records and sync](foundations/records-and-sync.md#open-questions-and-verification), [rename a page](notes/rename-a-page.md#cancel-and-interrupt).

## 2. Renaming a locked note is refused

- **Where the user meets it:** in an encrypted workspace, on a device without the key, they rename a note from the tree or the editor title.
- **What happens:** the new title shows, then the server refuses the write; the title reverts and an error note shows.
- **Expected:** either rename works (the code comment in the editor says it does), or Rename is unavailable on locked notes.
- **Cause:** `clients/app/src/sealing.ts` seals title and body together; a title-only update needs the body, which this device cannot open. `clients/app/src/screens/pages.tsx` save comment "A note this device cannot decrypt can still be renamed."
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification).

## 3. Editor save undoes a rename made in the tree

- **Where the user meets it:** a note is open in the editor with unsaved typing ("Editing") or saving; the user renames it in the tree.
- **What happens:** the editor does not take the new title while editing, and its next save sends its own title, putting the old one back.
- **Expected:** the rename survives.
- **Cause:** `clients/app/src/screens/pages.tsx` applies outside title changes only when not "Editing" or saving, and its save sends `title` with the body.
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification).

## 4. Rename field has no length limit

- **Where the user meets it:** renaming a page to more than 200 characters.
- **What happens:** the title shows, the server refuses it, the title reverts and the typed text is lost.
- **Expected:** the field stops at 200 characters, or says so before committing.
- **Cause:** `clients/app/src/screens/page_tree.tsx` rename input has no `maxlength`; `app/models/page.rb` validates 200.
- **Raised by:** [rename a page](notes/rename-a-page.md#edge-cases).

## 5. Escape in a rename field may commit on desktop engines

- **Where the user meets it:** pressing Escape in the tree's rename field after typing.
- **What happens:** expected to discard. If the engine reports focus leaving as the field is removed, the blur handler commits the text instead.
- **Cause:** `clients/app/src/screens/page_tree.tsx` Escape removes the field; `onBlur` commits.
- **Status:** unconfirmed; P1 verification row on each desktop engine.
- **Raised by:** [rename a page](notes/rename-a-page.md#open-questions-and-verification), [actions and input](foundations/actions-and-input.md#open-questions-and-verification).

## 6. Renaming does not update links to the old title

- **Where the user meets it:** renaming a note that other notes link to with `[[Old title]]`.
- **What happens:** those links point at a missing page; the renamed note loses them as backlinks.
- **Expected:** a product decision: rewrite links (as Obsidian offers), add the old title as an alias, or leave as is.
- **Raised by:** [rename a page](notes/rename-a-page.md#edge-cases).
