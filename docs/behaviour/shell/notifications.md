# Notifications

## Summary

Two different things are called notifications in the app, and this document covers both.

- **The notifications list.** Records made by the server (a routine that must start now, a failed integration sync). A bell button in the sidebar header opens a popover that lists them. The bell shows the number of unread ones.
- **Status notes.** The short message at the bottom of the window that reports what just happened ("Back online.", an error). They are not records and are not in the list.

The old Notifications screen no longer exists; the route `notifications` opens Today ([navigation](../foundations/navigation.md)). Notification records follow [records and sync](../foundations/records-and-sync.md) like any other record.

## The simple case

An integration sync fails. The server makes a notification and the bell shows a badge with "1". The user clicks the bell. The popover lists the notification in bold with the time it was made. They click it. It turns read and the badge goes away. If its link points at a screen the app has (for example Settings), that screen opens; an integration error with no such link only turns read.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: click on the bell, or palette "Notifications"
    Open --> Closed: Escape, click outside
    Open --> Followed: click a row
    Followed --> Closed: path has a screen, row marked read
    Open --> Open: "Mark all read"
```

### Starting

The popover opens from the bell button in the sidebar header or from the palette entry "Notifications". The bell is in the sidebar; in a narrow window it is reachable through the drawer, and the palette entry opens the same popover. Not confirmed whether the popover shows correctly when opened from the palette while the drawer is closed.

The popover is 360 px wide and at most 60% of the window high; longer lists scroll.

### Ending at once

Closing the popover without a click on a row changes nothing. Unread notifications stay unread.

### Becoming extended

There is no extended phase for the list: each click is one complete step.

### While extended

The list shows unread notifications first, then read ones; inside each group the newest is first. Each row shows the title, the body after it in a muted colour (when there is one) and the time since it was made, such as "2 h ago". Unread rows have a stronger title. An empty list shows "Nothing yet".

The heading "Notifications" has a "Mark all read" button, shown only while something is unread.

### Finishing

- **Click on a row.** If it was unread, it is marked read on this device at once and the write is queued ([records and sync](../foundations/records-and-sync.md)). Then the row's link is followed. The link is an address the server made; the app turns it into a route:
  - `routines/<id>` opens that routine: the run in progress if there is one, otherwise the Start view, which starts a run only on "Start" ([routine runs](../routines/routine-runs.md#starting)).
  - `pages/<id>` opens that note.
  - `tasks/<id>` opens that task.
  - an address beginning with `settings` opens Settings.
  - `today` or `tasks` open that screen. `inbox` opens the Tasks list view filtered to the status "Inbox".
  - any other address opens nothing. The row is still marked read.
- **"Mark all read".** Every unread notification on this device is marked read at once, and one write is queued.
- A refused read write shows the server's message as an error note, and the row goes back to unread.

The row does not become unread again once read; there is no "mark as unread" in the interface.

## Status notes

- A note shows at the bottom of the window for 2.5 seconds. Errors and warnings stay for 6 seconds. A note with a button, such as Undo, stays 8 seconds.
- One note at a time; a new note replaces the old one.
- An action that fails without a message shows "That didn't work. Try again."
- A write the server refuses shows its message as an error note.
- Losing the server shows the warning "Can't reach the server. Changes are kept on this device and sync when it's back." Getting it back shows "Back online." ([sync status](sync-status.md)).

Timings are owned by [actions and input](../foundations/actions-and-input.md).

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Unread notifications | Bold title, count on the bell. | Marking read removes the weight and lowers the count. |
| Nothing unread | No badge; no "Mark all read" button. | No effect. |
| Narrow window | Same list and popover. | No effect. |
| Web app and desktop app | Same. No system notification is shown by the app. | No effect. |
| Encrypted workspace | Same. Notification text is not sealed (not confirmed). | No effect. |
| Member | Each member has their own notifications. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the popover. | Same. |
| Click outside | Closes the popover. | Same. |
| Navigate away | The popover closes when the screen changes (not confirmed for every route). | Same. |
| Switch workspace | The list is replaced by the new workspace's. | Same. |
| Window hidden or closed | The popover is not saved. Read marks are queued and kept on this device. | Same. |
| Server unreachable | Marking read works offline: it is queued. | Same. |
| Signed out | The list is cleared. | Same. |
| Key unavailable | No interaction. | No interaction. |
| Changed elsewhere | A notification read on another device shows as read within 30 seconds. | Same. |
| Deleted elsewhere | Not confirmed whether the interface can delete a notification. It shows no delete control. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Notifications belong to the signed-in user. An API token needs the notifications scope to read or mark them.

**Encryption.** Not confirmed. The kinds that exist carry a routine name or an integration error, not note text.

**Offline and sync.** Notifications arrive through the change feed. Reading them and marking them read both work offline; the writes wait in the outbox.

**Other devices and members.** Read state follows the user across their devices.

**History and undo.** No undo for marking read.

**Containers.** Notifications belong to one workspace.

**Archived and locked state.** A notification whose link points to an archived or deleted item opens it as navigation does ([navigation](../foundations/navigation.md#interactions-with-other-systems)).

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** No interaction.

**Notifications and webhooks.** The server creates notifications of two kinds: a routine reminder (checked every 5 minutes; see Open questions for why none arrive) and an integration sync error. The server also accepts the kinds "task_due", "daily_report" and "weekly_report", but no code creates them. The daily and weekly reports go by email ([week report](../today/week-report.md)).

**Preferences.** "Remind me when a routine has to start to finish on time" controls the routine reminders that make notifications (see Open questions).

## Edge cases

- The badge shows the count itself, not a capped "9+". Not confirmed for large counts.
- A notification with no link or an unknown link is marked read and nothing opens.
- Two clicks on the same unread row queue one read write; the second click only follows the link again.

## Open questions and verification

- **Looks like a bug (low):** the kinds "task_due", "daily_report" and "weekly_report" are accepted but never created (`app/models/notification.rb:5`).
- **Looks like a bug (medium):** routine reminders can never fire for a routine saved by the app. The editor clears "finish by" on every save ("finish_by is retired", `clients/app/src/screens/routines.tsx:158`) and the reminder job only looks at routines with one (`app/jobs/routine_reminder_job.rb:9`). The setting "Remind me when a routine has to start to finish on time" is still shown and on by default. See [routines](../routines/routines.md#open-questions-and-verification).
- **Not confirmed:** whether the popover closes after a row is followed, and whether the palette entry works while the drawer is closed.
- Kept tests: `clients/app/test/notifications.test.tsx` "maps the Rails paths notifications carry to client routes"; "lists unread first, marks one read on click and follows its path". Server: `test/integration/api_test.rb` "notifications list unread first, mark read and read all". The offline read test, "runs a focus session and marks notifications offline, sending the session with its own times once back" (`clients/app/test/store.test.js`), is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
