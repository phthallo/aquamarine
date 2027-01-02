# References and mentions

## Summary

A reference is a link from a note to a record that is not a note: a person, a recipe, a task, a calendar event, or any record an extension keeps. A mention is the other direction: the list of notes, tasks, events and extension records that refer to one record, shown as "Linked from" on that record's page. Notes can also link to other notes; that is a wikilink and belongs to [links and backlinks](links-and-backlinks.md).

A reference is text in the note body, written as `[@Anna](aquamarine:people/<record id>)`: the label, then the address `aquamarine:<extension>/<record id>`. The app's own tasks, events and notes use the extension name "aquamarine" with ids that start `task-`, `event-` and `note-`. In the editor the text shows as a pill with the record's current name and an icon. A task's icon is an empty circle while the task is open, a ticked one when it is done and a crossed one when it is marked won't do; it changes when the task does. A task that isn't on this device has a dashed circle. Nothing about a reference is stored outside the body, except that the server keeps a list of the addresses found in each readable body so it can answer "which notes refer to this record".

Typing a reference, choosing the record and the pill's look belong to the [reference picker](../extensions/reference-picker.md). This document covers what a reference is, what it shows, what opening it does, what happens when the record is missing or the extension is off, and the "Linked from" list. Tasks and calendar events have a separate "Linked" field that holds the same kind of address; it is described here only where it feeds mentions.

## The simple case

A note says "Lunch with [@Anna](aquamarine:people/p1)". In read mode and in the editor the user sees a pill "Anna" with the People icon. Anna was renamed to "Anna Smith" yesterday, so the pill shows "Anna Smith", though the saved label in the note still reads "@Anna". The user clicks the pill. The current tab opens Anna's page in People. On Anna's page, a "Linked from" list names the note "Trip plan" with the label "Note".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Pill: note shown
    Pill --> SavedLabel: saved label shown at once
    SavedLabel --> CurrentName: record read, name replaces label
    SavedLabel --> Unavailable: record cannot be read
    CurrentName --> Opened: click on the pill
    Unavailable --> Opened: click on the pill
    Opened --> Record: view or editor opens
    Opened --> Told: extension off or not installed (status note)
```

### Starting

A reference is shown whenever a note that contains one is shown: in read mode, in the page editor, in a widget or tab. Opening it starts with a click on the pill, or with Enter on a link in the editor ([page editor](page-editor.md) owns the key). A plain click opens at once; there is no double-click wait ([actions and input](../foundations/actions-and-input.md#starting)).

### Ending at once

A pill first shows the label saved in the note, with the icon of the extension's claim if the label starts with the claim's prefix. This happens at once and needs no request. If the record can be read on this device, the pill then changes to the record's current name, without the prefix. A link to a task or event keeps its label when the label holds a day or time ("call sam on friday about the lease").

### Becoming extended

Reading the current name takes a moment. Until it answers the saved label stays. For a task, event or note reference the name is looked up on this device first. For an extension record the extension is asked.

### While extended

The pill is clickable at any time. Clicking before the name arrives opens the record anyway.

### Finishing

What the click does depends on the address:

- **A note** (`aquamarine/note-...`): the current tab opens the note.
- **A task** (`aquamarine/task-...`): the task editor opens as a sheet over the current screen. If the task is not on this device the editor shows an error.
- **A calendar event** (`aquamarine/event-...`): the event editor opens as a sheet. The event is taken from the days the calendar last showed, or fetched.
- **An extension record**: the current tab opens the view that the extension's reference claim names, at the record's id. When several claims exist for the extension, the one whose prefix starts the saved label is used, else the first.
- **An extension that is off**: nothing opens. A status note shows "Turn on <name> under Settings, Extensions to open this."
- **An extension that is not installed**: a status note shows "This links to the <extension> extension, which is not installed."

If the record cannot be read, the pill shows as unavailable (the label "Unavailable" in the "Links" field on tasks and events; in notes, the saved label stays) and a click still tries to open it. Reading can fail because the record was deleted, the extension is off, or the collection is encrypted and this device has no key.

> Technical note: a reference is written with the prefix inside the label. In an encrypted workspace where the record's collection is encrypted and the note's collection is not, the label saved in the note is the kind of record ("Event", or the extension's name) instead of its name, so the name never reaches the server in the note's text. The pill still shows the current name.

Mentions: on a record's page, "Linked from" appears when the record opens and lists, as the answers arrive, each note, task, event and extension record that refers to it. Each row is the title, with "Note", "Task" or "Event" beside it (extension records show no kind), and "Workflow" with its icon beside a workflow whose steps name the record, which opens the workflow. Only the workflow's owner sees that row. One that only has the same web address or file comes last, with a globe and "Same address" or a paperclip and "Same file" in place of the kind, and only in the first 8 places that the others leave; the rest are in "N more". "Loading" shows as a last row while slower sources answer. Clicking a row opens that record as above. Nothing shows when nothing links. One request to the server finds the readable ones, at most 200 of each kind; when it holds more, the last row is "N more". This device finds the encrypted ones ([about a record](../ai/about.md)).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Plain click on a pill | Opens the record in the current tab or as a sheet. | No effect. |
| Ctrl, Cmd, Shift or Alt held | Opens at once, in the current tab. Whether it opens a new tab is not confirmed. | No effect. |
| "Double-click opens in a new tab" | No effect on a pill. | No effect. |
| Narrow window, web app, desktop app | Same. | No effect. |
| Source editor mode | The reference shows as its Markdown text, not as a pill. Typing the prefix still opens the picker. | No effect. |
| Encrypted workspace, key on this device | Same for the user. Mentions from sealed notes are found on this device. | No effect. |
| Encrypted workspace, note locked on this device | A locked note's references are not shown and its body is not searched for mentions. | No effect. |
| Member (not owner) | Same as owner. | No effect. |
| Published note | A reference is not a link on the public page. It shows as grey text with the label saved in the note, so a record renamed later still shows its old label there ([publishing](publishing.md)). | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen. A pill takes no input of its own. | Cannot happen. |
| Click outside | Cannot happen. | Cannot happen. |
| Navigate away | The pill is gone. | The name that arrives later is dropped. |
| Switch workspace | The note is gone. | The answer is dropped. |
| Window hidden or closed | No effect. | No effect. |
| Server unreachable | The saved label shows. Names for notes, tasks and events come from this device. An extension record's name needs its collection and may stay on the saved label. | Mentions from the server do not arrive; those found on this device do. The status shows "Offline, N changes waiting" if writes wait. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | A reference to an encrypted record shows the saved label or unavailable. Mentions from encrypted records are not listed. | Same. |
| Changed elsewhere | A rename of the record shows after the next sync, the next time the pill is drawn. | The pill is redrawn when the note is. |
| Deleted elsewhere | The pill shows as unavailable after the record is read again; the text in the note is not changed. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the user is on the same screen, with a pill that shows either the saved label, the current name or unavailable.

## Interactions with other systems

**Permissions.** Any member who can read the note sees its references. An extension token needs `read:notes` to read note bodies; the "Linked from" list needs no scope and the extension never sees the notes. An API token needs a scope that reads pages to ask which pages refer to a record.

**Encryption.** The server keeps the list of addresses only for notes it can read; for a sealed note the list is empty. Mentions from sealed notes are found on this device, which opens them and sends nothing about which records a note refers to. Tasks and events that link a record are listed the same way, with sealed events read from an index kept on this device. See [privacy model](../../privacy-model.md) and [locked records](../encryption/locked-records.md).

**Offline and sync.** A reference is part of the body, so it is saved and queued like any body edit. Offline, pills and names come from this device. See [records and sync](../foundations/records-and-sync.md).

**Other devices and members.** Every device shows the same references and resolves their names itself, so a rename shows on each after its next sync.

**History and undo.** Deleting a pill is deleting text in the editor; undo is the editor's. The referred record is not changed.

**Containers.** References have no folder. A reference in a note in an archived folder is still listed as a mention unless the note itself is archived; archived notes are not listed.

**Archived and locked state.** An archived note is not listed in "Linked from". A locked note is not listed. A reference to an archived note still opens it.

**Workspace folder.** The reference is written in the file as the same Markdown, `[@Anna](aquamarine:people/<id>)`. Obsidian and other editors show it as a link that does not open. See [workspace folder](../workspace-folder/workspace-folder.md).

**Publishing.** A reference renders as grey text with its saved label; see Modifiers.

**Extensions.** An extension declares what it lets people refer to under `references` in its manifest (one prefix, an optional keyword, a collection, a title field, a view) and what it shows as mentions under `links`. It can show "Linked from" on a record's page. Turning an extension off leaves the references in notes and makes them open nothing. See [extensions guide](../../extensions/guide.md).

**AI and MCP.** The API can list the pages that refer to a record. Whether AI and MCP clients can write references is not confirmed.

**Notifications and webhooks.** A reference changes only the body; saving it fires `page.updated` like any body edit.

**Preferences.** No interaction.

## Edge cases

- **A task made from a note's words.** A task the device makes from a line in a note ([note suggestions](../ai/note-suggestions.md)) is titled with the line's words as typed, with no capital added, on Auto and when accepted from the margin; a title the AI copies from the line keeps the line's case, and one it rewords keeps the case of the line's first word, so the pill shows "merge the onboarding lazy chunk" as written. A task typed in quick add or the task editor keeps the title as typed there.
- **Saved label out of date.** The label in the note is not rewritten when the record is renamed. Other apps, the workspace folder and the public page show the old label.
- **At most 500 addresses** per note are kept by the server for mentions; any beyond that are shown as pills but not listed as mentions.
- **A task or event cannot link itself.** The "Links" field leaves out the record's own address.
- **Duplicate references** in one note count once in "Linked from".
- **Only the newest 500 records** of each extension collection are checked for the extension's own `links`.
- **A prefix typed inside code or a link** does not open the picker.
- **The picker refuses a bare keyword.** After typing "note:" Enter and Tab stay in the text until a name is begun or a row is chosen with the arrow keys, since the word can start an ordinary sentence.
- **An address that does not match the format** is not a reference and shows as an ordinary link.

## Open questions and verification

- **Looks like a bug: labels go stale.** A renamed record leaves the old label in every note, in the workspace folder and on the public page; only the app's pill shows the new name.
- **Not confirmed.** Whether a modifier key on a pill opens a new tab; whether AI and MCP can write references.
- **Product call.** Whether a rename of a record should rewrite saved labels in notes.
- Kept tests: this document owns none. The tests that cover references are owned by [reference picker](../extensions/reference-picker.md) ("inserts the record picked after @, people: or task: and shows it as a pill with the claim's icon"), [locked records](../encryption/locked-records.md) ("shows a reference whose record cannot be read as not available"), [encrypt a collection](../encryption/encrypt-a-collection.md) ("finds mentions in encrypted bodies on this device and never sends which records a note refers to"; "saves the kind of record, not its name, when a plain note links an encrypted record"), [extension views and widgets](../extensions/extension-views-and-widgets.md) ("lists the notes, tasks, events and records that link a record in the extension's view without the extension reading them"), [extension records](../extensions/extension-records.md) (`crates/aquamarine-contract/tests/cases/pages.rs` `pages/index-by-reference`) and [page editor](page-editor.md) ("keeps a record reference as one unit written back as it was"). No kept test covers opening a reference to an extension that is off or not installed.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
