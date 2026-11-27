# Today dashboard

## Summary

Today is the screen for the current day. It is a dashboard of cards in the main view: a task summary, the next task, the schedule, tasks due, overdue tasks, today's routines and the week card. The user can add, remove, move, resize and reset cards in edit mode. Cards can also hold pane widgets such as a task list, a note or the counts. The arrangement is the `today_dashboard` preference.

The day's data comes from the server in one answer (`/today`), read again when the change feed brings a change to a task, page, project or routine ([records and sync](../foundations/records-and-sync.md#the-change-feed)). The task summary is counted from this device's tasks, so it moves the instant a task is completed. The week card has its own document, [week report](week-report.md).

## The simple case

The user opens Today. The heading reads "Today" with the date beside it. The summary card shows "3 of 8 done", a progress bar and four counts: "Left today", "Overdue", "Inbox" and "Planned". Below it, the next task shows its title and time. They click the title: the task opens in its sheet. They tick the task done from the schedule; the summary now reads "4 of 8 done" at once.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Viewing
    Viewing --> Editing: "Edit"
    Editing --> Viewing: "Done"
    Editing --> Adding: "Add card"
    Adding --> Editing: pick a card kind (or a record for note, task, routine)
    Editing --> Dragging: press the grip and move past the drag threshold
    Dragging --> Editing: drop before or after a card, or Escape (nothing moved)
    Editing --> Editing: arrows, width, remove, "Reset"
```

### Starting

The screen opens from the sidebar, Ctrl+1, a new tab on the start page, or an old route (`report` and `notifications` open Today). Its header has three buttons: "This week", "Autoplan" and "Edit". In edit mode they are replaced by "Reset", "Add card" and "Done". "Edit" is disabled until the profile has loaded. In a narrow tile the less important buttons collapse into a "More actions" menu ([narrow window](../shell/narrow-window.md)).

Until the day's data arrives, the screen shows "Loading", or the error text if the store has one.

### Ending at once

Clicking "Edit" and then "Done" with no change leaves the dashboard as it was and writes nothing.

### Becoming extended

Editing starts with "Edit". Each card header then shows a grip, "Move earlier" and "Move later" arrows, a width toggle and a remove button ("Remove card"). Nothing is changed until one of them is used.

### While extended

- **Move.** Drag the grip, or use the arrows. A drop line shows before or after the card under the pointer: left or right of a half-width card, above or below a full-width one. "Move earlier" is disabled on the first card and "Move later" on the last.
- **Width.** The width toggle (labelled "Full width" on a half-width card and "Half width" on a full-width one) switches the card between half and full width.
- **Remove.** "Remove card" takes the card away at once and shows the note "Card removed" with an "Undo" button for 8 seconds. "Undo" puts the dashboard back as it was before the removal. Its content is not lost; it is added again later.
- **Add card.** "Add card" shows a row of buttons, one per kind: the built-in cards (Task summary, Next up, Schedule, Due today, Overdue, Routines, This week) and the pane widgets (Calendar, Task list, Note, Task, Routine, Counts, Recent pages, Tags and extension widgets). The table of contents, links and screen widgets are left out because they follow the open note. A Note, Task or Routine card first asks which record (a picker opens); closing the picker adds nothing. A new card goes to the end of the list.
- **Reset.** Replaces all cards with the default set.
- Each change is saved as a preference write at once (not after a 400 ms delay) and shown on other devices after sync.

The default set is: Task summary (full width), Next up (full width), Schedule, Due today, Overdue, Routines and This week (full width).

### Finishing

"Done" leaves edit mode. The cards stay as saved.

**What the cards show**

| Card | Content |
|---|---|
| Task summary | "<done> of <total> done" and a percentage, or "Nothing due today"; a progress bar; counts "Left today", "Overdue", "Inbox" and "Planned" (time of scheduled tasks left today, "0 min" when none). |
| Next up | The server's next task: today's first scheduled open task that has not ended, otherwise the first task due today, otherwise the first overdue task. Its title opens the task. Its time is shown when scheduled. Empty: "Nothing left for today". |
| Schedule | Calendar events and scheduled tasks together in time order. All-day events show "all day". Empty: "Nothing scheduled". |
| Due today | Open, unscheduled tasks due today. Empty: "Nothing due". |
| Overdue | Open tasks past their due date, oldest first, with the due date. Empty: "Nothing overdue". |
| Routines | Today's active routines (by the routine's days) with the predicted time. Click opens the routine: the run in progress if there is one, otherwise the Start view, which starts a run only on "Start" ([routine runs](../routines/routine-runs.md#starting)). Empty: "No routines today". |
| This week | See [week report](week-report.md). |
| A pane widget | The widget, adapted to the card's size. |
| Unknown | "Unknown card". |

The counts in the task summary open the matching task list in a tab: "Left today" with today's date range, "Overdue" with everything up to yesterday, "Inbox" with the status filter "Inbox" (the Tasks list view; there is no Inbox screen). "Planned" is not a button.

An empty dashboard shows "No cards. Use Edit, then Add card."

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| View or edit mode | View hides the card tools. | Edit shows them. |
| Half or full width card | Half-width cards sit two to a row. | The width toggle switches. |
| Tile size | Each card measures its own size: compact (under 420 px wide), medium (under 640 px) or full. Cards adapt their content. | Follows the card when the window resizes. |
| Narrow window | One column; header buttons collapse into a menu. | No effect. |
| Offline | Shows this device's last day data; the summary counts this device's tasks. "Autoplan" is disabled with the title "Autoplan needs the server". | Same. |
| Web app and desktop app | Same. | No effect. |
| Encrypted workspace | Task titles show as the tasks do elsewhere. Not confirmed for locked records. | No effect. |
| A saved dashboard that is missing or malformed | The default cards show. | Editing saves a valid one. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Cancels a card drag. Does not leave edit mode. |
| Click outside | No effect. | The card picker stays open until "Add card" or a pick closes it (not confirmed that a click outside closes it). |
| Navigate away | The screen closes. | Edit mode and the card picker close. No change is lost, because every change was already saved. |
| Switch workspace | The other workspace's dashboard shows. | Edit mode is dropped (not confirmed). |
| Window hidden or closed | Nothing to lose. | A card drag is cancelled. |
| Server unreachable | The screen shows the last data; saves queue. | Same. |
| Signed out | The screen is gone. | Same. |
| Key unavailable | Note cards on locked notes show a message. | Same. |
| Changed elsewhere | A dashboard saved on another device replaces this one on the next sync. A task completed elsewhere moves the counts. | A change arriving while the user edits may redraw the cards. Not confirmed. |
| Deleted elsewhere | A card for a deleted note, task or routine shows its widget's message. | Same. |
| Input changes | No effect. | A pointer cancel ends a drag with nothing moved. |

## Interactions with other systems

**Permissions.** The dashboard is per user. Reading the day needs the workspace, tasks, calendar and routines scopes for an API token.

**Encryption.** The dashboard holds kinds and ids, not text.

**Offline and sync.** Works offline from this device's copy except "Autoplan". Preference writes fold into the one waiting.

**Other devices and members.** Each user has their own dashboard.

**History and undo.** Removing a card offers "Undo" for 8 seconds. "Reset" has no undo.

**Containers.** Each workspace has its own dashboard.

**Archived and locked state.** Archived tasks are not in any card.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** Extension widgets can be added as cards.

**AI and MCP.** No interaction.

**Notifications and webhooks.** A notification link `today` opens this screen ([notifications](../shell/notifications.md)).

**Preferences.** `today_dashboard`; "Start page"; "Week starts"; "Default task length" (a scheduled task without a length counts for this in "Planned").

## Edge cases

- The day is the date the server answers with, in the workspace's timezone. The screen does not change at midnight by itself. Not confirmed whether it refreshes at midnight.
- A completed task counts as done today by its completion time in the workspace's timezone.
- Sub-tasks are not counted in the summary.
- A scheduled task counts as left today by its day, an unscheduled one by its due date.
- "Overdue" in the summary counts tasks dated before today; the Overdue card reads the server's overdue list. The two can differ for a moment.
- A card dropped on itself does nothing.

## Open questions and verification

- **Not confirmed:** whether the screen refreshes when the date changes at midnight.
- **Not confirmed:** whether a click outside closes the add-card picker.
- Kept tests: `clients/app/test/today.test.tsx` "shows the default cards with a summary of today's tasks"; "saves cards moved, removed and added in edit mode"; "falls back to the default cards for a missing or malformed saved dashboard". Server: `test/integration/api_test.rb` "today returns the plan for the day".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
