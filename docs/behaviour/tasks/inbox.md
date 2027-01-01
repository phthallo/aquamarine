# Unscheduled tasks

## Summary

Unscheduled is not a place the user puts tasks. It is a status (stored as `inbox`): every open task with no scheduled time is unscheduled, and every task that gets a scheduled time leaves it. The server sets the status each time a task is saved. A task's due date, project and tags do not matter.

There is no Unscheduled screen. Unscheduled tasks are the status filter "Unscheduled" of the Lists screen. They are shown as a count on Lists' "Unscheduled" tab, as "Unscheduled" in the cards layout of Today and in the Counts pane widget. Each opens the Lists screen in the list view filtered to the status `inbox`, with the same task cards as any other filter ([task views](task-views.md)). Writing in the tray's write box puts tasks in fastest: each line written as "- [ ] task" becomes a task, and "Make it a task" makes one of an entry; both are read with the title rules ([title parsing](title-parsing.md)). Ctrl+N (Alt+N in the web app) docks that tray. It writes to the day's note and can also make tasks ([quick capture](../shell/quick-capture.md)).

## The simple case

The user presses Ctrl+N and, in the tray's write box, types "Call the dentist tomorrow 15m #home" and presses Enter. With the AI off, they point at the new entry and click "Make it a task". The "Unscheduled" tab's count goes up by one at once, with the task "Call the dentist", due tomorrow, 15 minutes, tag "home". The entry stays in the note. The task is unscheduled, because it has a due date but no scheduled time.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Typing: the tray's write box
    Typing --> Closed: Escape or Close (text lost)
    Typing --> Sent: "Make it a task" or a "- [ ]" line (commit)
    Sent --> Unscheduled: the line is shown at once, then replaced by the server's tasks
    Unscheduled --> Planned: a scheduled time is set
    Planned --> Unscheduled: "Unschedule", or the scheduled time cleared
    Unscheduled --> Done: complete
    Done --> Unscheduled: reopen, if it has no scheduled time
```

### Starting

A task becomes unscheduled when the user:

- **Captures.** The tray's write box (Ctrl+N, Alt+N in the web app, the "Capture" button or the palette entry "Capture"), the browser extension, Slack, the Android app or the API ([quick capture](../shell/quick-capture.md)).
- **Saves a task without a scheduled time** in the task editor ([task editor](task-editor.md)), or with "New task" on the Lists screen.
- **Unschedules a task:** "Unschedule" in the task editor, clearing the "Scheduled" field, or dropping a scheduled task on Lists' "Unscheduled" tab or on a sidebar link to unscheduled tasks ([drag tasks](drag-tasks.md)).
- **Reopens a done task** that has no scheduled time ([complete, pause and reopen](complete-pause-and-reopen.md)).

Unscheduled tasks are opened from the "Unscheduled" tab in Lists, the "Unscheduled" count in the cards layout of Today and in the Counts widget, the "Unscheduled" entry in the palette (also found by typing "inbox"), and an "Unscheduled" link in the sidebar (hidden until shown from a link's context menu, [sidebar](../shell/sidebar.md)). Each opens the Lists screen in the list view with the filter "Unscheduled" ([task filters](task-filters.md)). If a tab with the same route and filter keys exists, it is retargeted to the new filter and shown instead of a new tab. The old route `inbox` (in a saved tab, a pane widget or a notification link) opens the same list.

The list has no "Done today" section. When the workspace has no task at all, Lists shows "No tasks yet", and "New task" stays in the header. When it has tasks but none fits the filters, the list shows "Nothing matches these filters" with "Clear filters". A project with no open tasks shows "No open tasks". An unscheduled task shows any change the AI proposed for it on its card, with Accept and Skip, and Undo once accepted ([proposed actions](../ai/proposed-actions.md)).

### Ending at once

Pressing Enter with a blank write box does nothing. Escape inside the tray or "Close" closes it, and text typed and not sent is there when it opens again ([composer](../shell/composer.md#unsent)).

### Becoming extended

In the write box, Enter sends and Shift+Enter starts a new line. A task is made from a "- [ ]" line, or from an entry with "Make it a task" ([quick capture](../shell/quick-capture.md#make-it-a-task)). There is no preview of how a line parses.

### While extended

The captured text appears among the unscheduled tasks at once, before the server has read it, with no fields. A text of one line shows as one task titled with the line. A text of several lines shows as one task per line the server will make, by the same bullet and heading rules below, each titled with its line minus the bullet and already carrying its heading's project or tag. Offline, they stay like that until the device can reach the server; each can be completed, edited or deleted meanwhile, and the change follows the capture. When the server answers, its tasks replace these in order.

### Finishing

When the server answers, the entry is replaced by the tasks it made. The text is split like this:

- A text of one line makes one task. A leading bullet, number or check box mark is dropped.
- A text of several lines makes one task per bullet line. Bullets are "-", "*", "•", "1." or "1)", and "[ ]" or "[x]". Lines without a bullet make no task in that case.
- A line without a bullet directly above bullet lines is their heading, read without its leading "#"s and trailing ":". Each task under it, up to the next heading, goes to the project the heading names (by name or keyword, or else by an other name that only one project has, ignoring case and emoji) unless its own line names a project; otherwise the heading becomes a tag on each, in tag form: lowercase words joined by "-", at most 40 characters ("# work stuff" gives `work-stuff`). A heading of only emoji or punctuation gives nothing. Other lines without a bullet, such as a heading with no list under it, are dropped.
- A text of several lines with no bullet makes one task per line, at any number of lines.
- Blank lines are ignored.

Each line is then read with the title rules. A line that gives a clock time is scheduled, so it does not stay unscheduled. The task count of each capture is kept with the capture. Text is limited to 20,000 characters; longer text is refused with "Text is too long (maximum is 20000 characters)". A refused capture's local tasks stay as drafts, each showing "Not saved: <reason>" under its title. Saving any of them in the task editor sends the capture again as the drafts' titles now read, one line each, without lines deleted since; "Discard" or deleting a draft removes it ([records and sync](../foundations/records-and-sync.md)).

The count updates as tasks arrive. Nothing marks which tasks are new.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| One line | One task. | No effect. |
| Bulleted list | One task per bullet; the line above a list is its heading, giving its tasks a project or tag; other unbulleted lines are dropped. | No effect. |
| Plain lines, no bullets | One task per line. | No effect. |
| Offline | One entry holding the whole text, until sent. | Same. |
| Source | "web", "extension", "desktop", "android" or "api" is stored with the capture. | No effect. |
| Narrow window | Same; the tray docks at the bottom of the page. | No effect. |
| Encrypted workspace | Same; the text goes to the server in plain text ([privacy model](../../privacy-model.md)). | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the tray; unsent text lost. | The capture continues. |
| Click outside | No effect. | No effect. |
| Navigate away | The tray stays docked. | The capture continues. |
| Switch workspace | Not confirmed. | A capture still queued is kept on this device for that workspace and sent when the same person is back in it ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | The typed text is lost. | The queued capture is kept and sent next time. |
| Server unreachable | The text can still be sent; it waits in the outbox. | The unscheduled list shows the single entry until the server answers. |
| Signed out | The app returns to sign-in. | A queued capture is kept and sent after the same person signs in again. |
| Key unavailable | Cannot happen. Tasks are not encrypted. | Cannot happen. |
| Changed elsewhere | The count follows the change within 30 seconds. | Same. |
| Deleted elsewhere | The task leaves the count. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can capture. An API token needs a scope that writes tasks.

**Encryption.** No interaction. Tasks and captures are not encrypted.

**Offline and sync.** A capture is one queued write ([records and sync](../foundations/records-and-sync.md)). An offline capture of a list shows as one task per line until sent. If the server refuses it, every one of those tasks goes.

**Other devices and members.** They see the new tasks and counts within 30 seconds.

**History and undo.** No undo, except for a task dropped on "Unscheduled" in the sidebar ([drag tasks](drag-tasks.md)). Delete the tasks one by one.

**Containers.** A hashtag in the text can set a project ([projects](projects.md)).

**Archived and locked state.** Archived projects are not matched.

**Workspace folder.** On the desktop app, unscheduled tasks are written to `Tasks/Unscheduled.md` after the next sync ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** No interaction.

**Extensions.** The browser extension sends captures with the source "extension", and queues them when the server is unreachable ([browser extension](../browser-extension/capture-from-the-browser.md)).

**AI and MCP.** The MCP tool "tasks_list" lists tasks with the status `inbox`. The AI can read and change unscheduled tasks like any other.

**Notifications and webhooks.** Each task made fires `task.created`. Slack messages with the capture emoji become unscheduled tasks ([integrations](../external/integrations.md)).

**Preferences.** "Default task length" does not apply to unscheduled tasks until they are scheduled.

## Edge cases

- **Due but not scheduled.** A task due today with no time is unscheduled. In the timeline layout of Today it shows in each row of free time it fits, or in "Without a time".
- **Counts include only top-level tasks.** Subtasks never count ([subtasks](subtasks.md)).
- **The "Unscheduled" tab's count** is all unscheduled tasks, whatever the other filter parts are.
- **A task dropped on Today** keeps its status. It gets a due date and stays unscheduled unless it was scheduled ([drag tasks](drag-tasks.md)).
- **A scheduled task whose time is cleared** becomes unscheduled again, with its due date.
- **Done tasks** are never unscheduled.

## Open questions and verification

- Kept tests: `clients/app/test/store.test.js` "shows an unsent list capture as one task per line, and a line deleted before sending is deleted once it is", "shows an unsent capture's heading as the project or tag of the tasks under it" (a table of headings) and "keeps every line of a refused list capture as a draft, and sends the lines as they read once retried". `crates/aquamarine-server/src/routes/captures.rs` unit tests `a_paste_becomes_one_task_per_bullet_or_else_per_line` and `a_heading_above_a_list_puts_its_tasks_in_the_project_it_names_or_tags_them`. Contract cases `tasks/captures-create`, `tasks/captures-bullets` and `tasks/unschedule`. `clients/app/test/task_screens.test.tsx` "open the Tasks list filtered to the inbox or to that project".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
