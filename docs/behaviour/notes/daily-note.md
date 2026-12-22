# Daily note

## Summary

The daily note is the note for today's date. One action opens it, and makes it first if it does not exist. It is titled with the ISO date (for example "2026-11-11"), kept in a folder named "Daily notes", and started from the note titled "Daily note" if the workspace has one ([templates](templates.md)). There is no calendar of daily notes and no way to open another day's note from this action.

The action is reached three ways: "Daily note" in the sidebar's "More new items" menu, beside "New note", "Daily note" in the palette (aliases "journal" and "today's note"), and the "Today's note" button in the header of the Notes screen. There is no keyboard shortcut. Nothing shows that it is "active"; the user lands on the note, in edit mode.

It works offline and in an encrypted workspace, with differences described below.

## The simple case

The user opens "More new items" beside "New note" in the sidebar and picks "Daily note". The current tab shows a note titled "2026-11-11" in edit mode. If the workspace has a note called "Daily note", the new note starts with its text, with `{{date}}` and `{{title}}` both replaced by "2026-11-11". The note is in a new folder, "Daily notes", at the top level of the page tree. The next time the user picks it that day, the same note opens.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Looking: click, palette entry or Notes screen button
    Looking --> Open: a note titled today's date exists (open it)
    Looking --> Asking: none on this device, server reachable
    Asking --> Open: server found or made it
    Asking --> Local: server cannot be reached (make it here)
    Asking --> Idle: server refuses (error note)
    Local --> Open: note and folder made on this device, queued
```

### Starting

The user picks "Daily note" in the sidebar's "More new items" menu or in the palette, or presses "Today's note" in the Notes screen's header. A plain click opens at once. There is no double-click wait because the controls are a menu item and a button, not links ([actions and input](../foundations/actions-and-input.md#starting)).

### Ending at once

If a note titled with today's date is already on this device, the tab shows it at once, with no request. This is the usual case after the first use each day. Nothing is created.

### Becoming extended

If this device has no such note, it asks the server for today's daily note. The tab does not change while the server answers.

- The server looks for any active note titled with today's date, wherever it is in the tree, and ignores notes marked as templates. If it finds one, it returns it.
- Otherwise it looks for a top-level folder titled "Daily notes" (a note by that title is not used), makes a folder with that name if there is none, and makes today's note inside it. The body is the template's text with `{{date}}` and `{{title}}` replaced by the date, or empty if there is no active note titled "Daily note" that is marked as a template.

What counts as today is decided by the server, in the workspace's time zone.

### While extended

The user can keep working in the current tab; there is no spinner. If the server is slow, nothing happens until it answers.

If the server cannot be reached, this device makes the note itself, as below.

### Finishing

The current tab shows the note in edit mode, as every note opens ([page editor](page-editor.md)). The server also tells the app whether it just made the note, and the app ignores that.

**Made on this device.** When the server is unreachable (or the workspace is encrypted, see Encryption), this device finds a top-level folder titled "Daily notes" that is not a template, or makes one, makes a note titled with today's date inside it, and fills it from the active note titled "Daily note" that is marked as a template, if this device has its body. A template whose body this device has never loaded gives an empty note. Both the folder and the note are queued writes like any other ([records and sync](../foundations/records-and-sync.md)); they reach the server later. An error note about being offline shows when the attempt to reach the server fails.

> Technical note: the date comes from the app's last read of today's plan. If the app has never read it, an offline attempt has no date and shows the error instead.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Sidebar button, palette, or Notes screen button | Same result. | No effect. |
| Ctrl, Cmd, Shift or Alt held | No effect; it opens in the current tab. | No effect. |
| "Double-click opens in a new tab" | No effect. | No effect. |
| Narrow window | Same, from the drawer; the drawer closes when the screen opens. | No effect. |
| Web app | Same. | No effect. |
| Desktop app | Same. The note is also written to the workspace folder after the next sync. | No effect. |
| Encrypted workspace, key on this device | Made or found on this device. The server is not asked. | No effect. |
| Encrypted workspace, no key on this device | Refused with "Notes are end-to-end encrypted and this device has no key for them." | No effect. |
| Member (not owner) | Same as owner. | No effect. |
| A note queued for creation on this device | A note already created here but not yet sent is found by its title and opened. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen. The action has no field or dialog. | Cannot happen. |
| Click outside | Cannot happen. | The request goes on; the note opens when it arrives. |
| Navigate away | Cannot happen before the request is sent. | If the user opens another screen while the server answers, the answer still opens the daily note in the current tab afterwards. Not confirmed. |
| Switch workspace | Cannot happen. | The answer belongs to the old workspace. Whether it opens in the new one is not confirmed. |
| Window hidden or closed | Nothing to keep. | A note the server already made exists on the server and is found next time. A note made on this device is in the outbox and is sent next start. |
| Server unreachable | The note is made on this device and opened, with an error note. | Same. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | Refused with an error note; nothing is made. | Cannot happen. |
| Changed elsewhere | The note shown is the one this device has; a newer version arrives by sync. | Same. |
| Deleted elsewhere | If today's note was archived elsewhere, it is not found on this device after sync, and the action makes a new one. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the user is on the daily note, or on the screen they were on with an error note.

## Interactions with other systems

**Permissions.** Any member can open or make the daily note. An API token needs a scope that writes pages for the server to make it; reading only finds an existing note. Not confirmed for each scope.

**Encryption.** The server cannot read sealed titles, so it cannot tell if today's note exists. In an encrypted workspace this device waits for its notes to be opened, looks for a note titled with today's date, and otherwise makes it here, in a "Daily notes" folder found or made here. Without the key it refuses. The folder and the template are matched by title on this device.

**Offline and sync.** The note can be made offline. It is created with a local id and replaced by the server's when the create is accepted. If another device made today's note in the meantime, both exist after sync, with the same title; the app finds the first one it knows. The same can happen if two requests are sent at once.

**Other devices and members.** Members share the workspace, so the daily note is the workspace's, not the user's. Another member opening the daily note the same day gets the same note. A member's own notes in it are visible to all.

**History and undo.** No undo. A daily note can be deleted like any note.

**Containers.** New notes go in the "Daily notes" folder at the top level. The page tree lists that folder's daily notes by year and month ([page tree](page-tree.md#starting)), but there are no year or month folders: the notes themselves stay directly in "Daily notes". An existing note with the date title is found wherever it is, in any folder, section or the top level; moving today's note out of the folder does not make the next click create another.

**Archived and locked state.** An archived note with today's title is ignored; the action makes a new one. Archived folders named "Daily notes" are ignored and a new folder is made.

**Workspace folder.** The folder and note are written as "Daily notes/2026-11-11.md" after the next sync. Renaming the file there makes a new note instead of renaming this one ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction. A daily note can be published like any note.

**Extensions.** Whether the extension API lets an extension open the daily note is not confirmed.

**AI and MCP.** The API endpoint for the daily note is available to API clients. MCP use is not confirmed.

**Notifications and webhooks.** Making the note fires `page.created`. Editing it fires `page.updated`.

**Preferences.** The date format preference does not change the stored title, which is always the ISO date. Wherever a note's title shows in a row (the page tree, search results, the command palette, backlinks, tabs, link pickers, graph labels, dialogs and undo notes), a title that is an ISO date shows as that date in the chosen date format, as a link to the note does: "21 Nov", "Nov 21", "21/11/2026", "11/21/2026" or "2026-11-21". The year is added to "21 Nov" and "Nov 21" when the date is not in this year. The title field in the editor still shows the ISO date. Link pickers and the palette find the note by either form, and inserted links keep the ISO title. "Start page" and other preferences do not apply.

**The note's date.** Every note has a `date` field, which the note agents, the related-notes strip, a workflow's "daily note" condition and the People pages agent use to tell a daily note from an ordinary one. A plain note whose title is an ISO date has that day as its date, whether the server or a device made it, and renaming it to other words clears it. A `date` in the note's frontmatter comes first. In an encrypted workspace the server can't read the title, and the date is stored in plain text, so only a frontmatter date is kept, and turning encryption on removes a date that repeats the title.

## Edge cases

- **Found by title, not by place.** Any active note whose title is today's date, in any folder, is "today's daily note". A note by that title the user wrote by hand is used as is.
- **Renaming.** Renaming today's note means the next click makes a new one; renaming the "Daily notes" folder means a new folder is made next time; renaming the "Daily note" template means new notes start empty ([rename a page](rename-a-page.md#edge-cases)).
- **A template note by the date's title** is not counted as the daily note.
- **A note titled "Daily notes"** at the top level is not taken for the folder, on the server or on this device; a folder by that name is made beside it.
- **Midnight.** This device takes the date from its last read of today's plan. Just after midnight, before that read refreshes, a click may open the previous day's note. Not confirmed.
- **Placeholder dates.** Both `{{date}}` and `{{title}}` become the note's date in a daily note, since its title is the date.
- **Two clicks in a row, or two devices at once,** get the same note: the server takes a lock for the workspace before it looks for today's note, so the second request waits and finds the first one's note. Two devices that each make the note while offline, or in an encrypted workspace, still make two.

## Weekly notes

"Weekly note" in the palette (this week) and in the calendar's "More actions" menu (the week on screen) opens the week's note, and makes it when this device has none.

- **Title.** The ISO week, as "2026-W50": the ISO week of the Monday among the week's seven days, so a week that starts on Sunday or Saturday by the week start setting gets the number of the ISO week it mostly overlaps. Any active note by that title, in any folder, is the weekly note; a template is not.
- **Where and from what.** A new weekly note goes in a top-level "Weekly notes" folder, made when missing, and starts from the template titled "Weekly note" if there is one, with `{{date}}` as the week's first day and `{{title}}` as the week's title. When the template's body is not on this device yet it is loaded first; offline it cannot be, and the note starts blank.
- **Made on this device.** Unlike today's daily note, the server never makes a weekly note. Two devices offline in the same week can make two.
- **Encrypted workspaces** follow the daily note's rules: no key, no note; a note whose title this device cannot read yet stops a new one being made ("The note for 2026-W50 isn't on this device yet.").
- **Archived.** When the only note by that title is archived, the action says "The note for 2026-W50 is archived." and makes nothing.

## Open questions and verification

- **Not confirmed.** What the screen shows when the user navigates away before the answer; whether a template note in a section matches; the effect of two "Daily note" templates.
- The code finds today's note by title anywhere and uses the folder only when making one.
- **Product call.** Whether the daily note should be a per-user note rather than a shared one.
- Kept tests: `crates/aquamarine-contract/tests/cases/pages.rs` cases `pages/daily` and `pages/daily-date`; `clients/app/test/store.test.js` "opens the daily note, a cached page and search from this device while the server is down" and "files a daily note made on this device under a folder, never a note titled like the folder"; `clients/app/test/extensions.test.tsx` "makes the daily note on this device, since the server cannot find it by its encrypted title"; `clients/app/test/format.test.js` "titles a daily note by its date in the … format" (all five date formats); `clients/app/test/note_titles.test.ts` (link picker matches by either form). No kept test covers the sidebar button, the palette entry or the Notes screen button, the template being used on the server path, or an archived "Daily notes" folder.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
