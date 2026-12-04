# Templates

## Summary

A template is a note whose body is copied into new notes, with the text `{{date}}` replaced by a date and `{{title}}` replaced by a title. The app has no screen that makes a note into a template or back. The "template" mark can be set only through the API, and the only template the app makes itself is the "Weekly review" note that the optional starter content adds during onboarding. A template looks like an ordinary note everywhere in the app: it is in the page tree, opens in the page editor, is found by search and links, and nothing marks it as a template.

Templates are used in two ways. The user duplicates a template, which makes a new note with the placeholders filled in. And the first note of each day, the daily note, is started from the template titled "Daily note" if one exists ([daily note](daily-note.md)).

Duplicating belongs to [page actions](page-actions.md); this document covers what it does to a template and the placeholders.

## The simple case

The user has the starter content, so the tree shows "Weekly review" with the body "# Week of {{date}}" and three headings. They right-click it, choose "Duplicate", and wait a moment. A note titled "Weekly review" opens in the current tab with the body "# Week of 2026-11-11" and the same headings; the original is unchanged. The new note sits next to the original in the tree. The user types in it as in any note. It is not a template.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Row
    Row --> Waiting: Duplicate (context menu or palette)
    Waiting --> Copied: server makes the copy (accepted)
    Waiting --> Row: server refuses or cannot be reached (error note)
    Copied --> Row: moved beside the original, opened
```

### Starting

A template is used by choosing "Duplicate" on its row in the page tree (right click, the context menu), or "Duplicate page" in the palette while the template is open. Both work on any note, template or not. Folders and sections have no "Duplicate" item.

### Ending at once

Closing the context menu without choosing an item does nothing. Nothing else about a duplicate can end at once: choosing the item always sends a request.

### Becoming extended

Duplicating is not saved locally first. It is sent to the server directly and waits for the answer; there is no copy on screen and no "waiting" mark until the answer arrives. If the page editor is open on the note, its pending text is saved first (palette path only).

### While extended

The user can keep using the app. Choosing "Duplicate" twice makes two copies.

### Finishing

When the server answers, the copy is added to this device's notes. It has:

- the original's title, unchanged (no "copy" added);
- the original's body with every `{{date}}` replaced by today's date and every `{{title}}` replaced by the original's title;
- the original's icon and tags;
- the template mark off, whatever the original had.

From the tree, the copy is then moved to the original's folder or section (a second write that is queued like any move) and opens in the current tab. From the palette the copy stays at the top level and opens. The copy is an ordinary note. Placeholders in it are text already filled in; editing it never changes the template.

The date is today's date in the workspace's time zone, written as year, month and day with dashes (for example 2026-11-11). The user's date format preference is not used. In an encrypted workspace the server cannot read the body, so the copy is made on this device with the date of this device's clock; see Encryption.

Only the two placeholders are replaced. Text such as `{{time}}` stays as typed. The match is exact: `{{ date }}` with spaces is not replaced.

> Technical note: the same replacement runs for every note that is duplicated, not only templates. A note whose text contains `{{date}}` or `{{title}}` on purpose has it replaced in the copy.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Duplicate from the tree | Copy is moved beside the original, then opened. | No effect. |
| Duplicate from the palette | Copy stays at the top level, then opened. | No effect. |
| Template made by the daily note | The template titled "Daily note" is used when today's note is made. Placeholders both become the note's date. See [daily note](daily-note.md). | No effect. |
| Ctrl, Cmd, Shift or Alt with the menu click | No effect. | No effect. |
| "Double-click opens in a new tab" | No effect on duplicating. | No effect. |
| Narrow window, web app, desktop app | Same. | No effect. |
| Encrypted workspace, key on this device | The copy is made on this device from the decrypted body and sent sealed. | No effect. |
| Encrypted workspace, note locked on this device | Refused with "This page is end-to-end encrypted and this device has no key for it." | No effect. |
| Member (not owner) | Same as owner. | No effect. |
| Published template | The copy is not published. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the context menu or palette; nothing is made. | Cannot happen. There is nothing on screen to cancel while the server is answering. |
| Click outside | Closes the context menu; nothing is made. | The request goes on and the copy opens when it arrives. |
| Navigate away | Nothing is made. | The request goes on. The copy is made, and then opened in the current tab, even though the user has moved to another screen. Not confirmed. |
| Switch workspace | Nothing is made. | The copy is made in the workspace the request was sent to. Whether it opens in the new workspace is not confirmed. |
| Window hidden or closed | Nothing is made. | If the request reached the server, the copy exists and is seen after the next sync. If not, nothing is made and nothing is queued. |
| Server unreachable | Choosing "Duplicate" shows an error note and makes nothing. Duplicating is not queued. | Same. |
| Signed out | Returns to sign-in. | Same. The answer is dropped. |
| Key unavailable | Refused with "This page is end-to-end encrypted and this device has no key for it." | Cannot happen. |
| Changed elsewhere | The copy takes whatever the server holds when the request arrives. | Same. |
| Deleted elsewhere | The server refuses ("not found") and an error note shows. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the user is on the same screen as before, with either no copy or one copy.

## Interactions with other systems

**Permissions.** Any member can duplicate a note. An API token needs a scope that writes pages to duplicate or to set the template mark. Setting the mark is a normal page update with `template` in it.

**Encryption.** In an encrypted workspace the server cannot expand placeholders in a sealed body. The app reads the note on this device, replaces the placeholders with this device's clock and the note's title, makes a new note and then sets the icon and tags in a second write. The copy's title is the original's. A locked note cannot be duplicated.

**Offline and sync.** Duplicating needs the server. Offline it shows an error note and does nothing. The daily note is the exception: it can be made offline from a template this device already holds ([daily note](daily-note.md)).

**Other devices and members.** The copy appears on other devices after their next sync. The template mark syncs with the note.

**History and undo.** No undo. To remove a copy, delete it ([delete and restore a page](delete-and-restore-a-page.md)).

**Containers.** A template can be in any folder or section. The copy is placed beside it when duplicated from the tree, and at the top level when duplicated from the palette. The daily note looks the template up by title anywhere in the workspace's active notes, not only at the top level.

**Archived and locked state.** An archived template is not used for new daily notes. An archived note can be duplicated by the server, but the app offers "Duplicate" only on notes in the tree. Locked: see Encryption.

**Workspace folder.** A template is written to the folder as an ordinary file with its placeholders unexpanded. The template mark is not written anywhere in the file or the index, so a template edited in the folder stays a template (the mark is on the page record). A copy is written as a new file at its path.

**Publishing.** A template can be published like any note; its placeholders then show as typed. The copy is a new note and is not published.

**Extensions.** Whether extensions can read or set the mark is not confirmed.

**AI and MCP.** The page record the API returns carries the `template` field. Whether AI and MCP clients can read or set it is not confirmed.

**Notifications and webhooks.** Duplicating creates a page; no webhook fires for a creation. Changing the template mark fires `page.updated`.

**Preferences.** The date format preference does not apply to `{{date}}`.

## Edge cases

- **Two templates named "Daily note".** The server uses the first one it finds by title. Which one is not confirmed.
- **A template renamed.** Renaming "Daily note" stops it being used for new daily notes; see [rename a page](rename-a-page.md#edge-cases).
- **Placeholders inside code.** They are replaced in code fences and inline code too.
- **No way to undo the mark.** The app shows no way to see which notes are templates. A note someone marked through the API shows no difference.
- **Duplicating a template produces a normal note**, so it can be duplicated again without a mark.
- **Different dates on the two paths.** The server uses the workspace's time zone; the encrypted path uses the device clock. Near midnight in another zone these can differ by a day.
- **Offline daily note with a template that was never opened.** The body of a template not yet fetched to this device is empty, so the daily note starts blank.

## Open questions and verification

- **Product call.** No screen sets or clears the template mark and nothing shows it. Whether the Rust client should offer "Make template" and "New from template" is for the owner. [STATUS.md](../../../STATUS.md) lists it as planned.
- **Looks like a bug: placeholders are replaced in any duplicated note.** A note that holds `{{date}}` or `{{title}}` as plain text loses them in its copy (`rendered_body` and `duplicate` in `crates/aquamarine-server/src/routes/pages.rs`; bug triage #52).
- **Looks like a bug: two clocks for `{{date}}`.** The server uses the workspace's time zone, the device path uses the device's clock (`clients/app/src/store.ts` `renderTemplate`).
- **Not confirmed.** Whether AI or MCP can set the mark; what the screen shows if the user navigates away while a duplicate is pending; which "Daily note" template wins if there are several.
- Kept tests: `crates/aquamarine-contract/tests/cases/pages.rs` `pages/duplicate-template`. The daily note's use of a template is covered in [daily note](daily-note.md). No kept test covers duplicating from the tree or palette, the encrypted path, or the refusal for a locked note.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
