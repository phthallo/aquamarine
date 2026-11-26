# Inbox

## Summary

The inbox is not a place the user puts tasks. It is a status: every open task with no scheduled time is in the inbox, and every task that gets a scheduled time leaves it. The server sets the status each time a task is saved. A task's due date, project and tags do not matter.

There is no Inbox screen. The inbox is the status filter "Inbox" of the Tasks screen. It is shown as a count (on the "Tasks" entry in the sidebar, on Today as "Inbox", on the project row's "Inbox" chip and in the Counts pane widget). The counts on Today, in the Counts widget and on the project row's chip open the Tasks list view filtered to the inbox, with the same task cards as any other filter ([task views](task-views.md)). Quick capture ("Capture", "Add to inbox") is the fastest way to put tasks in; it splits pasted text into several tasks and reads each line with the title rules ([title parsing](title-parsing.md), [quick capture](../shell/quick-capture.md)).

## The simple case

The user presses Ctrl+N, types "Call the dentist tomorrow 15m #home" in the "Capture" dialog and presses Enter. The dialog closes. The sidebar's count on "Tasks" goes up by one at once. A moment later the line is replaced by the parsed task, "Call the dentist", due tomorrow, 15 minutes, tag "home". It is still in the inbox, because it has a due date but no scheduled time.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Typing: Capture dialog opens
    Typing --> Closed: Escape or click outside (discard)
    Typing --> Sent: Enter or "Add to inbox" (commit)
    Sent --> InInbox: the line is shown at once, then replaced by the server's tasks
    InInbox --> Planned: a scheduled time is set
    Planned --> InInbox: "Unschedule", or the scheduled time cleared
    InInbox --> Done: complete
    Done --> InInbox: reopen, if it has no scheduled time
```

### Starting

A task enters the inbox when the user:

- **Captures.** Ctrl+N (Cmd+N), the "Capture" button in the sidebar and top bar, the palette entry "Capture", the browser extension, Slack, the Android app or the API. The dialog has a text box with the hint "Call the dentist tomorrow 15m #home" and the button "Add to inbox".
- **Saves a task without a scheduled time** in the task editor ([task editor](task-editor.md)).
- **Unschedules a task:** "Unschedule" in the task editor, clearing the "Scheduled" field, or dropping a scheduled task on the project row's "Inbox" chip ([drag tasks](drag-tasks.md)).
- **Reopens a done task** that has no scheduled time ([complete, pause and reopen](complete-pause-and-reopen.md)).

The inbox is opened from the "Inbox" count on Today, the "Inbox" chip in the project row, the "Inbox" entry in the palette, the "Inbox" link in the sidebar (hidden until shown from "Show hidden" in a link's context menu, [sidebar](../shell/sidebar.md)), and the Inbox count in the Counts widget. Each opens the Tasks list view with the filter "Inbox" ([task filters](task-filters.md)). If a tab with that exact filter exists, it is shown instead of a new one. The old route `inbox` (in a saved tab, a pane widget or a notification link) opens the same list. The sidebar highlights "Tasks" there.

The list has no "Done today" section and no empty-state message with a "Quick add" button. When the workspace has tasks but none is in the inbox, the list shows "No tasks match the filters." with "Clear filters". A task in the inbox shows any change the AI proposed for it on its card, with Accept and Skip, and Undo once accepted ([proposed actions](../ai/proposed-actions.md)).

### Ending at once

Pressing Enter or the button with a blank box does nothing. Escape or a click outside closes the dialog and the typed text is lost, with no confirmation.

### Becoming extended

In the dialog, Enter adds and Shift+Enter starts a new line. While the add is running the button is disabled so a second press does nothing.

### While extended

The captured text appears in the inbox at once as one task whose title is the whole text typed, with no fields, before the server has read it. If the text had several lines, this single entry holds all of them until the server answers. Offline, it stays as that entry until the device can reach the server.

### Finishing

When the server answers, the entry is replaced by the tasks it made. The text is split like this:

- A text of one line makes one task. A leading bullet, number or check box mark is dropped.
- A text of several lines makes one task per bullet line. Bullets are "-", "*", "•", "1." or "1)", and "[ ]" or "[x]". Lines without a bullet are dropped in that case, so a heading above a bullet list is not a task.
- A text of several lines with no bullet makes one task per line, but only when there are five lines or fewer. Six or more plain lines make no task.
- Blank lines are ignored.

Each line is then read with the title rules. A line that gives a clock time is scheduled, so it does not stay in the inbox. The task count of each capture is kept with the capture. Text is limited to 20,000 characters.

The count updates as tasks arrive. Nothing marks which tasks are new.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| One line | One task. | No effect. |
| Bulleted list | One task per bullet; unbulleted lines are dropped. | No effect. |
| Up to five plain lines | One task per line. | No effect. |
| Six or more plain lines | No task. | No effect. |
| Offline | One entry holding the whole text, until sent. | Same. |
| Source | "web", "extension", "desktop", "android" or "api" is stored with the capture. | No effect. |
| Narrow window | Same; the dialog fits the width. | No effect. |
| Encrypted workspace | Same; the text goes to the server in plain text ([privacy model](../../privacy-model.md)). | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the dialog; text lost. | Not applicable: the dialog closes when the add starts. |
| Click outside | Same. | Same. |
| Navigate away | Cannot happen while the dialog is open. | The capture continues. |
| Switch workspace | Not confirmed. | A capture still queued is lost ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | The typed text is lost. | The queued capture is kept and sent next time. |
| Server unreachable | The text can still be added; it waits in the outbox. | The inbox shows the single entry until the server answers. |
| Signed out | The app returns to sign-in. | A queued capture is lost. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The count follows the change within 30 seconds. | Same. |
| Deleted elsewhere | The task leaves the count. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can capture. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks and captures are not encrypted.

**Offline and sync.** A capture is one queued write ([records and sync](../foundations/records-and-sync.md)). Because the whole text is shown as one entry until sent, offline captures of lists look like one long task.

**Other devices and members.** They see the new tasks and counts within 30 seconds.

**History and undo.** No undo. Delete the tasks one by one.

**Containers.** A hashtag in the text can set a project ([projects](projects.md)).

**Archived and locked state.** Archived projects are not matched.

**Workspace folder.** On the desktop app, inbox tasks are written to `Tasks/Inbox.md` after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** The browser extension sends captures with the source "extension" ([browser extension](../browser-extension/capture-from-the-browser.md)).

**AI and MCP.** The MCP tool "tasks_list" lists tasks with the status "inbox". The AI can read and change inbox tasks like any other.

**Notifications and webhooks.** Each task made fires `task.created`. Slack messages with the capture emoji become inbox tasks ([integrations](../external/integrations.md)).

**Preferences.** The Settings choice "Show the inbox count on Today until it is empty" (key `inbox_zero_required`) has no effect: the Inbox count on Today always shows. "Default task length" does not apply to inbox tasks until they are scheduled.

## Edge cases

- **Due but not scheduled.** A task due today with no time is in the inbox and also counted in "Left today".
- **Counts include only top-level tasks.** Subtasks never count ([subtasks](subtasks.md)).
- **The "Inbox" chip count** is the whole inbox, whatever the other filter parts are.
- **A task dropped on Today** keeps its status. It gets a due date and stays in the inbox unless it was scheduled ([drag tasks](drag-tasks.md)).
- **A scheduled task whose time is cleared** returns to the inbox with its due date.
- **Reopened scheduled tasks** are counted in the inbox until the server answers ([complete, pause and reopen](complete-pause-and-reopen.md)).
- **Done tasks** are never in the inbox.

## Open questions and verification

- **Looks like a bug (medium): six or more unbulleted lines create no task.** The capture is stored with a count of 0, the temporary entry disappears and no message tells the user.
- **Looks like a bug (low): a heading line above a bulleted list is dropped** without notice.
- **Looks like a bug (low): the preference "Show the inbox count on Today until it is empty" does nothing.** Product question: remove it or make it work?
- **Looks like a bug (low): an offline capture of several lines shows as one task** with all the text as its title.
- Kept tests: `test/models/capture_test.rb` "a bulleted paste becomes one task per bullet"; "a short plain paste becomes one task per line". `test/integration/api_test.rb` "captures create tasks". `clients/app/test/store.test.js` "capture adds the task and updates preferences". No kept test covers six plain lines, the inbox count display or Unschedule.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
