# Templates

## Summary

A template is a note whose body is copied into new notes, with the text `{{date}}` replaced by a date and `{{title}}` replaced by a title. Any note becomes a template with "Use as template": a checkbox in the note's … menu, a palette command while the note is open, and an item in its context menu in the page tree. The same places offer "Stop using as template" (the checkbox unticked) to turn it back. The only template the app makes itself is the "Weekly review" note that "Sample tasks and notes" on the Data tab of Settings adds. A template is otherwise an ordinary note: it is in the page tree, opens in the page editor and is found by search and links. The page tree shows "template" after its title, and the editor's status line shows "Template" after "Edited …".

Templates are used in two ways. The user makes a new note from a template ("New note from template", or duplicating the template), which fills in the placeholders. And the first note of each day, the daily note, is started from the template titled "Daily note" if one exists ([daily note](daily-note.md)).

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

A template is used in three ways:

- "New note from template", in the Notes screen's New note menu and in the palette, opens a picker that lists the active templates by title, with each one's icon, and says that `{{date}}` and `{{title}}` are filled in. Below them, [Meetings](../extensions/meetings.md), for owners and admins, and each enabled extension that offers templates has a group under its name, listing its blueprints whose template is not yet in the workspace (see [templates from extensions](#templates-from-extensions)). Picking one of the member's templates duplicates it; the copy stays at the top level. Last comes "Dev" with three templates, while the member has one of the [Dev agents](../agents/dev.md#templates); picking one makes the note at once. With no templates and no offers, the picker says "No templates yet" and how to make one. Cancel, Escape or a click outside closes it with nothing made.
- On a template's row in the page tree the context menu item reads "New note from template" in place of "Duplicate".
- "Duplicate note" in the palette while the template is open.

"Duplicate" works on any note, template or not. Folders and sections have no "Duplicate" item.

### Ending at once

Closing the context menu without choosing an item does nothing. Nothing else about a duplicate can end at once: choosing the item always sends a request.

### Becoming extended

Duplicating is not saved locally first. It is sent to the server directly and waits for the answer; there is no copy on screen and no "waiting" mark until the answer arrives. If the page editor is open on the note, its pending text is saved first (palette path only).

### While extended

The user can keep using the app. Choosing "Duplicate" twice makes two copies.

### Finishing

When the server answers, the copy is added to this device's notes. It has:

- the original's title, unchanged (no "copy" added);
- the original's body, and if the original is a template, with every `{{date}}` replaced by today's date and every `{{title}}` replaced by the original's title;
- the original's icon and tags;
- the template mark off, whatever the original had.

From the tree, the copy is then moved to the original's folder or section (a second write that is queued like any move) and opens in the current tab. From the palette the copy stays at the top level and opens. The copy is an ordinary note. Placeholders in it are text already filled in; editing it never changes the template.

The date is today's date in the workspace's time zone, written as year, month and day with dashes (for example 2026-11-11). The user's date format preference is not used. In an encrypted workspace the server cannot read the body, so the copy is made on this device, with today's date in the same time zone; see Encryption.

Only the two placeholders are replaced. Text such as `{{time}}` stays as typed. The match is exact: `{{ date }}` with spaces is not replaced. A note that is not a template is copied as it is, placeholders included.

### Templates from extensions

An extension's manifest may declare `blueprints`: named sets of notes (any of them marked as templates, with a folder and icon), projects, tasks with checklist steps, routines, the extension's own workflows and saved views ([extension guide](../../extensions/guide.md)). A blueprint is offered in two places while the extension is enabled:

- In the template picker, under the extension's name, when it holds a template note whose title is not yet among the member's templates. Its row shows a template icon and the blueprint's name.
- In the extension's Details dialog in Settings › Extensions, as a row with its name, description and an "Add" button, whether or not it holds a template.

Choosing one opens the same change-set dialog as an import ([import and export](import-and-export.md#the-dialog)), titled with the blueprint's name: one ticked row per note, project, task, routine and workflow, matched against the workspace so that a note, project, task, routine or set-up workflow already there is left out. The user accepts all of it or the ticked rows, or dismisses it. Accepting writes them as an import does and sets up each workflow with the extension's scopes, as `aquamarine.workflows.ensure` does. A status note sums up what was added, with "Undo", which archives the notes, deletes the projects, tasks and routines, and pauses the workflows (the server deletes an extension's workflows only when the extension is uninstalled). What was edited since stays, as after an import. Adding the blueprint again resumes a paused one. From the picker, once the blueprint is added, a note is made from its template and opened, as for the member's own templates.

What a blueprint adds belongs to the member: its template notes are ordinary notes with the template mark, which they may edit, rename or stop using as templates. Turning the extension off or removing it leaves them. The member's own templates stay pages with the mark; blueprints are only a way for an extension to hand some over.

A blueprint may also hold [saved views](../tasks/saved-views.md), each with a name, a source (tasks, notes, events or one of the extension's own collections), a layout and the settings a saved view keeps: the grouping, dates, columns, picture, card line, value, sort, and a filter for tasks or a tag for events. They come last in the dialog, one ticked row each with its source and layout ("Subscriptions, Table"), under a "Saved views" heading when other rows come before them. A view saved under the same name and source is left out. A view the app cannot show, such as one naming a collection the extension does not declare, a field its source lacks or a text field as a calendar's date, is left out with one muted line under the list that names it and says why, such as "Saved view “Next renewals” left out: unknown field “renews”."; the rest of the blueprint is still offered. When nothing else is new, the notice says so and names the left-out views. Accepting saves the ticked views in one change to the member's saved views, and the blueprint's "Undo" deletes them with everything else. Views past the limit of 100 are left out the same way. Subscriptions ships one such blueprint, "Renewal views": a "Renewal checklist" note in a Subscriptions folder, a table of subscriptions sorted by next renewal and a board by category. The note keeps the manifest valid for an app from before blueprint views, which would refuse a blueprint holding only views.

> Design note. The picker had three candidate layouts for blueprints: (A) a group per extension under the member's templates, (B) one "More from extensions" link at the foot of the picker opening a second list, and (C) offers shown only in the empty state. A was picked: it is one list with one focal point, needs no extra step, and groups by source as other note apps' galleries do. B hid offers behind a step and added a second control; C offered nothing once the member had one template.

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

**Encryption.** In an encrypted workspace the server cannot expand placeholders in a sealed body. The app reads the note on this device, replaces a template's placeholders with today's date in the workspace's time zone and the note's title, makes a new note and then sets the icon and tags in a second write. The copy's title is the original's. A locked note cannot be duplicated.

**Offline and sync.** Duplicating needs the server. Offline it shows an error note and does nothing. The daily note is the exception: it can be made offline from a template this device already holds ([daily note](daily-note.md)).

**Other devices and members.** The copy appears on other devices after their next sync. The template mark syncs with the note.

**History and undo.** No undo. To remove a copy, delete it ([delete and restore a page](delete-and-restore-a-page.md)).

**Containers.** A template can be in any folder or section. The copy is placed beside it when duplicated from the tree, and at the top level when duplicated from the palette. The daily note looks the template up by title anywhere in the workspace's active notes, not only at the top level.

**Archived and locked state.** An archived template is not used for new daily notes. An archived note can be duplicated by the server, but the app offers "Duplicate" only on notes in the tree. Locked: see Encryption.

**Workspace folder.** A template is written to the folder as an ordinary file with its placeholders unexpanded. The template mark is not written anywhere in the file or the index, so a template edited in the folder stays a template (the mark is on the page record). A copy is written as a new file at its path.

**Publishing.** A template can be published like any note; its placeholders then show as typed. The copy is a new note and is not published.

**Extensions.** An extension offers templates through its manifest's `blueprints`; see [templates from extensions](#templates-from-extensions). Whether extensions can read or set the mark through their API is not confirmed.

**AI and MCP.** The page record the API returns carries the `template` field. Whether AI and MCP clients can read or set it is not confirmed.

**Notifications and webhooks.** Duplicating creates a page and fires `page.created`. Changing the template mark fires `page.updated`.

**Preferences.** The date format preference does not apply to `{{date}}`.

## Edge cases

- **Two templates named "Daily note".** The server uses the first one it finds by title. Which one is not confirmed.
- **A template renamed.** Renaming "Daily note" stops it being used for new daily notes; see [rename a page](rename-a-page.md#edge-cases).
- **Placeholders inside code.** In a template they are replaced in code fences and inline code too.
- **The mark is a page save.** "Use as template" goes through the outbox like any edit, so it works offline and syncs later. A member cannot mark a task, project or routine as a template; only an extension's blueprint adds those.
- **A blueprint added twice** adds only what is missing: a note, project, task or routine already there is matched and left out, and the picker stops offering a blueprint once its template is in the workspace.
- **Duplicating a template produces a normal note**, so it can be duplicated again without a mark.
- **Offline daily note with a template that was never opened.** The body of a template not yet fetched to this device is empty, so the daily note starts blank.

## Open questions and verification

- **Not confirmed.** Whether AI or MCP can set the mark; what the screen shows if the user navigates away while a duplicate is pending; which "Daily note" template wins if there are several.
- Kept tests: `crates/aquamarine-contract/tests/cases/pages.rs` `pages/duplicate-template` and `pages/duplicate` (a note that is not a template keeps its placeholders); `clients/app/test/pages.test.tsx` "fills placeholders only when copying an encrypted template, with the workspace's date, and sends the copy sealed". The daily note's use of a template is covered in [daily note](daily-note.md). `clients/app/test/templates.test.tsx` covers the picker: active templates only, by title, and the empty state. `clients/app/test/extensions.test.tsx` "offers a blueprint's template in the template picker, adds the ticked parts as one change set and undoes them together" covers blueprints, and "reads blueprints with their defaults and refuses ones the app could not add" the manifest rules. No kept test covers duplicating from the tree or palette, or the refusal for a locked note.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
