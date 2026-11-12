# Quick capture

## Summary

Quick capture is a small dialog titled "Capture" for adding tasks from anywhere. Ctrl+N or Cmd+N opens it, as do the "Capture" button in the sidebar header (tooltip "Capture (Ctrl N)" on every platform), the "Capture" button in the bar at the top of a narrow window, and the palette's "Capture" row. The text area's placeholder is "Call the dentist tomorrow 15m #home"; below it are the "Add to inbox" button and the hint "Enter to add, Shift+Enter for a new line". The user types, presses Enter, and a task appears at once on this device. The raw text is queued and the server parses it when it is sent: dates, clock times, repeats, places, durations, priority, tags and project.

## The simple case

The user presses Ctrl+N, types "Buy milk tomorrow" and presses Enter. The dialog closes and "Buy milk tomorrow" is in the task inbox. When the server accepts the capture, its parsed version replaces it: "Buy milk", due tomorrow.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Empty: Ctrl+N, Cmd+N, a "Capture" button or row
    Empty --> Closed: Escape, click outside or close button (discard)
    Empty --> Dirty: first change to the text
    Dirty --> Closed: Escape, click outside or close button (discard)
    Dirty --> Queued: Enter or "Add to inbox" (commit)
    Empty --> Empty: Enter with blank text (nothing)
    Queued --> Closed: local task shown, capture queued
```

### Starting

The dialog opens with an empty focused text area. Nothing is saved. Ctrl+N and Cmd+N work on every platform, including from inside a text field, but not while another dialog is open or when the focused control has already handled the key.

### Ending at once

Enter or "Add to inbox" with text that is empty after trimming spaces does nothing. Escape, a click outside or the close button closes it, and focus returns to what had it before.

### Becoming extended

The first typed character makes the text dirty.

### While extended

The text exists only on screen. Shift+Enter adds a new line. App shortcuts do not act while the dialog is open.

### Finishing

Enter (without Shift) or "Add to inbox" commits the trimmed text. The dialog closes, a local task appears in the inbox with the whole text as its title, and the raw text is queued as a "capture" write ([records and sync](../foundations/records-and-sync.md)). When accepted, the server's tasks replace the local one: the first task takes its place and any further tasks are added. The server splits the text this way: a single non-blank line is one task; with several lines, only lines starting with a bullet ("-", "*", "•", "1." or "1)", "[ ]", "[x]") become tasks; if no line has a bullet and there are at most 5 lines, every non-blank line becomes a task; otherwise no task is made and the local task is removed.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Linux, Windows | Ctrl+N. | No effect. |
| macOS | Cmd+N; Ctrl+N also works. | No effect. |
| Offline | Works; sent later. | No effect. |
| Input method composing | The Enter handler has no composition check, so Enter that confirms a composition also submits. Not confirmed in a running app. | Same. |
| Narrow window | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes. | Closes; text lost. |
| Click outside | Closes. | Closes; text lost. |
| Navigate away | App shortcuts do not act while it is open. | The same. |
| Switch workspace | Cannot be started while the dialog is open. A capture still queued when the user later switches is dropped with the rest of the outbox. | The same. |
| Window hidden or closed | Gone. | Text lost. A committed capture stays in the outbox, which is kept on this device. |
| Server unreachable | Works; waits in the outbox. | Same. |
| Signed out | Not confirmed whether the open dialog closes; it is mounted outside the signed-in app. A queued capture is dropped with the outbox. | Text lost if the dialog closes. Not confirmed. |
| Key unavailable | Not applicable. | Not applicable. |
| Changed elsewhere | None. | None. |
| Deleted elsewhere | None. | None. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A refused capture (for example text over 20,000 characters) removes the local task, and an error note says why.

**Encryption.** Tasks are not end-to-end encrypted, also in an encrypted workspace: only pages and calendar events are sealed, so the server reads the capture text.

**Offline and sync.** Queued; the server parses on send.

**Other devices and members.** They see the task after sync.

**History and undo.** None.

**Containers.** The task goes to the current workspace. Locally it is in the inbox; a project word in the text sets the project when the server parses it.

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** None.

**Notifications and webhooks.** Each task the server creates sends the "task.created" webhook.

**Preferences.** The parse does not write a duration when the text has none; where a duration is needed, "Default task length" stands in.

## Edge cases

- A refused capture removes the local task.
- Several lines may make several tasks; more than 5 lines with no bullets make none, and the local task is removed.
- Pressing Enter again while the first save is still running does nothing.
- The sidebar button's tooltip says "Capture (Ctrl N)" on macOS too.

## Open questions and verification

- **Looks like a bug:** the textarea submits on Enter without an IME composition check (`clients/app/src/screens/tasks.tsx`, CaptureDialog).
- **Looks like a bug:** text of more than 5 lines without bullets shows a task locally, then makes no task on the server, and the local task disappears with no note (`app/models/capture.rb`, `extract`).
- Not confirmed: whether an open capture dialog closes when the device is signed out.
- Kept tests: `clients/app/test/store.test.js` "capture adds the task and updates preferences".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
