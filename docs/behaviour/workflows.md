# Workflows

## Summary

A workflow is a job a member sets up for themselves. It starts only when the member runs it, at a time on chosen days, every few hours, or when a task, calendar event or note is added, changed or deleted. It then either follows written instructions with the AI, or runs one tool with no AI. Runs happen on the server with nobody watching, as the member who made the workflow and on that member's own AI model. Each member sees only their own workflows, in the workspace where they made them.

The "Workflows" group is on the "Models and tools" tab of Settings, above "Models" ([models and servers](ai/models-and-servers.md)). A notification about a workflow opens that tab with the workflow's runs showing. A row's hint shows when the workflow starts, how its last run went and when it starts next. A workflow with instructions needs "Use AI" on and a model. A workflow that runs one tool needs neither.

By default every change a run wants to make waits for the member ("Ask me first"). With "Save at once" the run saves the changes that can be undone, and deletes, moves and publishing still wait. Changes that wait show in the workflow's runs list, in the AI "pending" bar and on the screens they would change, like any other proposed change ([proposed actions](ai/proposed-actions.md)).

Where notes are end-to-end encrypted, a workflow cannot read them. What it writes to a note waits until one of the member's devices encrypts it.

## The simple case

The user opens Settings, "Models and tools", and presses "Add workflow". They type the name "Morning news", choose "On days at a time", leave "Every day" and set "Time" to 07:00. They write in the "Instructions" box: "Search for news about rowing and add five lines to today's daily note." They choose "Ask me first" and press "Create". The form closes and a row "Morning news" shows the hint "Every day at 07:00 · next tomorrow at 07:00".

At 07:00 the server runs it. The AI searches the web and proposes adding text to today's daily note. The bell shows the notification "Morning news has 1 change to review". The user clicks it. Settings opens on the "Morning news" row with its runs listed. The run reads "Today at 07:00", shows the AI's reply and the change "Add to the daily note for 7 Dec" with "Accept" and "Dismiss". They press "Accept" and the line shows "Done" with an "Undo" button.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Enabled: Create (commit)
    Enabled --> Paused: Pause
    Paused --> Enabled: Resume
    Enabled --> Paused: 3 failed runs in a row
    Enabled --> Paused: loop flag after 5 runs
    Enabled --> Running: time, change or Run now
    Paused --> Running: Run now
    Running --> Done: the run finishes
    Running --> Failed: the run fails
    Running --> Stopped: Stop
    Done --> Enabled
    Failed --> Enabled
    Stopped --> Enabled
    Enabled --> Hidden: Delete
    Hidden --> Enabled: Undo
    Hidden --> [*]: the Undo window ends or Settings closes
```

### Starting

**The group.** Opening the tab reads the member's workflows. While it loads the group shows "Loading". If the read fails it shows "Failed to load" with the error and "Try again". With none, the list reads "No workflows yet". "Add workflow" shows only once the list has loaded. With "Use AI" off the group still shows, and what needs the AI is disabled with the title "Turn on Use AI first.".

**A row.** The label is the workflow's name. The hint is up to three parts joined by " · ":

1. How it starts: "Only when you run it"; "Every day at 07:00", "Weekdays at 07:00" or "Mon, Wed at 06:30" (the time follows the time-format preference); "Every hour" or "Every 12 hours"; "When a task is added", "When a calendar event is deleted", "When a note is changed".
2. How its last run went, if there is one: "paused" (the workflow is paused, whatever the last run did), "running", "failed today at 07:00", "stopped today at 07:00", "1 change to review" or "3 changes to review", otherwise "ran today at 07:00". Days read "today", "tomorrow" or the date.
3. When it starts next: "next tomorrow at 07:00". This part shows only for a workflow that is not paused, has a time or interval start, has no run in progress, and whose next start is still ahead. When the next start has come but the server has not started the run yet, the part is left out. A change-triggered workflow never shows one. With "Use AI" off, a workflow that follows instructions shows "Use AI is off" in its place.

Times and days are on the workspace's clock, the one in the workspace's time zone preference.

Two paused rows read differently. A workflow paused after failures reads "Paused after 3 failures" with nothing after it; the error is in the runs list. A workflow paused by the loop flag reads "Paused: may be in a loop with Claude. Its last 5 runs each started from a change Claude made minutes after the previous run." ("Claude" stands for the MCP client's name.)

Each row has a "Runs" button, which opens the runs list under the row, and a menu "<name> actions" with "Run now", "Edit", "Pause" or "Resume", and "Delete". While a run is in progress "Run now" is disabled with the title "It is running now." and "Stop" appears in the menu. With "Use AI" off, "Run now" and "Resume" are disabled for a workflow that follows instructions and stay available for one that runs one tool.

**The form.** "Add workflow" and "Edit" open the same form, headed "Edit <name>" when editing. Top to bottom:

- "Name": required, at most 80 characters.
- "Starts": "Only when I run it", "On days at a time", "Every few hours" or "When something changes". A server that does not list a kind of start leaves it out; a workflow being edited keeps its own kind in the list.
- The fields of that start:
  - "On days at a time": "Days" ("Every day", "Weekdays" or "Chosen days", which shows a checkbox for each day, "Mon" to "Sun") and "Time".
  - "Every few hours": "Hours", a whole number from 1 to 168.
  - "When something changes": "Record" ("Task", "Calendar event", "Note") and "Change" ("is added", "is changed", "is deleted").
- Two hints under a change start. "Starts at most once every 5 minutes while the note is being edited." shows for a note that "is changed". A line such as "Claude can also add tasks here. If it reacts to this workflow by itself, the two may loop." names the member's MCP clients that have a token able to write that kind of record and used it in the last 30 days; with several it reads "Claude, Cursor and Zed can also delete calendar events here. If one of them reacts to this workflow by itself, they may loop." It shows nothing when there are none or the lookup fails.
- "Instructions" or "Run one tool" (two radio buttons), then the instructions box (at most 4,000 characters) or the tool fields, described below.
- When notes are end-to-end encrypted: "Notes here are end-to-end encrypted. A workflow can't read them, and what it writes is added when you next open the app."
- For a workflow with instructions: the "Tools" field and, when no web search key is saved, the line "Web search isn't set up, so a workflow can't search the web."
- "Changes": "Ask me first" (the default) and "Save at once", with the hint "Deletes, moves and publishing still ask.", or "Deletes and publishing still ask." for "Run one tool"
- "Create" (or "Save") and "Cancel".

**Instructions and "Run one tool".** "Instructions" is the AI path: the AI reads the instructions at each run and decides which tools to call. "Run one tool" runs a single tool with arguments fixed in the form, with no AI model at all. "Run one tool" shows a "Tool" select. It lists the workspace's tools that change something (reads are left out because nobody would see their answer), then each tool of the member's own remote (MCP) servers that are turned on and signed in, under the server's name. Choosing a tool shows its description and one input for each argument in the tool's schema: a select for a fixed set of values, a checkbox, a number, a text box or, for anything else, a box that takes JSON. An optional input shows "Optional". Choosing a remote server's tool ticks that server for the workflow. A tool that has gone away shows "This tool is no longer available.". With "Use AI" off the form opens on "Run one tool" and "Instructions" is disabled with the title "Turn on Use AI first.". A workflow that already has instructions keeps them editable with AI off.

**Tools.** A workflow with instructions always has the workspace's tools and, if a web search key is saved under "Web search", web search; the line above the checkboxes reads "Workspace and web search" or "Workspace". The checkbox "Fetch web pages" lets the AI request web pages. There is one checkbox for each of the member's remote servers, named after the server, and a workflow can use only the servers ticked. All start unticked.

**Fetching a page.** With "Fetch web pages" on, a run may fetch at most 8 pages. Each address must be https and public: private and local addresses are refused, the address is at most 2,000 characters, and a redirect is followed at most 3 times, with each hop checked. A fetch takes at most 10 seconds and reads at most 1,000,000 bytes. HTML is reduced to its text, other text types (plain text, JSON, XML, calendar files) are read as they are, and a page of another type answers "This is not a text page.". The AI gets at most the first 20,000 characters, with "[The page is longer. This is the first part.]" at the end when cut. An error status answers "The page answered an error (<status>).", and a page that cannot be reached answers "Could not reach the page.". The AI is told the text is information, not instructions. The address goes to the site from the server's address.

**The warning.** When the workflow has instructions, "Save at once" is chosen, "Fetch web pages" is ticked and at least one remote server is ticked, the Changes field adds "A fetched page could tell this workflow to send your data to a remote server, and nothing asks you first." A remote tool that the server's own allowed-tools list marks as "allow without asking" runs without a proposal in either mode ([models and servers](ai/models-and-servers.md)), which is why nothing asks. The form saves anyway.

### Ending at once

"Cancel" closes the form and sends nothing; focus returns to "Add workflow" (or to the row's menu button when editing). The form has no Escape handling. Leaving a field untouched changes nothing. Closing the runs list or opening another row sends nothing.

### Becoming extended

**Saving.** "Create" or "Save" first checks in the app: "Choose at least one day." when "Chosen days" has none; "Choose a tool." or "Choose another tool." for "Run one tool"; and for a tool's arguments "<Label> is required.", "<Label> must be a number.", "<Label> must be a whole number." or "<Label> must be valid JSON." Each shows as an error note and keeps the form. Then the form is sent to the server, which checks it again and answers with its own message, shown as an error note with the form kept. The server's checks include: the name is not blank and at most 80 characters; instructions are not blank and at most 4,000 characters; instructions and a tool cannot both be set; "Days must be daily, weekdays or day codes such as MO,WE"; "Run at must be a time such as 07:00"; "Every hours must be a whole number from 1 to 168"; "On record must be Task, CalendarEvent or Page"; "Remote servers can only name your own MCP servers"; and for a tool, that it exists and that its arguments match its schema (for example "Tool arguments must include id"). A workspace member may have at most 20 workflows in a workspace: the next gets "You can have at most 20 workflows. Delete one first.". Creating a workflow with instructions while "Use AI" is off is refused with "Turn on AI in Settings > Assistant first."; a workflow that runs one tool is allowed. A remote server removed since the workflow was saved is left out of what the form sends.

**Starting a run.** Four things start one:

- **The member**, with "Run now". It works on a paused workflow too. It sends the request and shows the note "Started <name>"; the row then reads "running" and its list is read again every 3 seconds until no run is in progress. A second start while one runs answers "This workflow is already running.". More than 30 starts in a minute answer "Too many requests. Try again in a minute.". When the run cannot begin, it is saved as a failed run and the error shows.
- **A time.** The server checks once a minute. "On days at a time" starts at the chosen time on the chosen days on the workspace's clock. A time that a clock change skips runs an hour later, and one the change repeats runs once. "Every few hours" starts N hours after the last scheduled start, counted from the start of a minute. After the server was down, a missed start runs once, not once for each missed time. If a run is still in progress at a start, no run starts for it, and the next start moves on. Saving the workflow works out the next start again only when the start changes, and resuming works it out again; renaming a workflow does not move it. Changing the workspace's time zone works out schedules again.
- **A change.** See "Change triggers" below.
- **Nothing else.** No webhook, email or completed routine starts a workflow.

A run that is an instructions workflow needs the owner to still be a member of the workspace with "Use AI" on and a model chosen. If not, the run is saved as failed with one of: "The workflow's owner is no longer a member of this workspace.", "The workflow's owner has AI turned off. Turn on Use AI in Settings > Behaviour." or "The workflow's owner has no AI model. Add one in Settings > Models and tools.".

**What a run can do.** An instructions run is told nobody is watching: it cannot ask questions or show lists, and where a detail is missing it chooses and names the choice in its reply. Text from web search, fetched pages and other services' tools is information it does not obey. A run is at most 10 model steps. If it uses them all it fails with "Stopped after 10 steps without finishing.", and changes it already saved stay. A run that ends with no reply is done with "Finished without a summary.". The tools are the workspace's own, those of installed extensions, web search when a key is saved, web fetch when ticked, and the ticked remote servers' tools. A task a workflow creates shows the chip "Workflow: <name>" in the task views. A workflow can append to a day's daily note by date ("today" or a day): the note is made if it does not exist. "Today" is the day the change was proposed.

### While extended

**The runs list.** "Runs" opens the last 10 runs of the workflow, newest first, or "No runs yet". Each run is headed by when it started ("Today at 07:00"), followed by " · running" or " · no changes" when there is nothing else to show. Under the head: the AI's reply, an error in a red line for a failed run, "Stopped" for a stopped run, and each change the run made or proposed. A change shows its summary, a "Details" fold with its arguments ("Sent to <server>" for a remote tool), its state ("Done", "Dismissed", "Failed", "Undone", "Replaced"), and buttons: a labelled accept button ("Add task", "Change", "Apply edit", "Accept"), "Dismiss", and "Undo" on an applied change that can be undone. Workflow runs are never listed in the AI's History, and the AI bar cannot reply to them ([AI history](ai/ai-history.md)). Accepting or dismissing a change here updates the row's count of changes to review.

**The pending bar and the screens.** Changes that wait join the AI's other proposals: the "N pending" count, the bar with "Accept all" and "Dismiss all", and the dashed rows on the screens they would change. A change from a workflow is named "<workflow name>: <summary>" in the bar. Changes waiting when the app loads are shown there; a change a workflow proposes while the app is open shows in the runs list and the notification, and joins the bar the next time the workspace loads. The bar and its count need "Use AI" on. The runs list works with it off, so a "Run one tool" workflow's changes can be accepted there.

**Ask me first and Save at once.**

- "Ask me first": every change that writes waits. Reads (looking up notes, tasks, events) run at once. A record the run proposes does not exist until accepted, so the same run cannot then change it. The exception is the daily note, because the append names the day.
- "Save at once": the run saves what can be undone and the rest still waits. Still waiting: every delete, archive, moving a note, publishing or unpublishing, every routine change, and every change to another service through a remote server. Everything else is saved as the member, and shows "Done" with "Undo" in the run.
- A "Run one tool" workflow has its own rule because the member chose that exact tool and those exact arguments. In "Save at once" it runs, including a remote server's tool and starting a routine and moving a note. Deletes, archiving notes and projects, and publishing or unpublishing a note still wait. In "Ask me first" the step waits as a proposal. Its reply reads "Done: <summary>.", "Waiting for you: <summary>.", or, where notes are encrypted, "Waiting for one of your devices: <summary>.". A step that fails shows the tool's error, or "The tool failed.", or "The step could not be run. Try again.". A step whose tool or arguments changed since it was saved fails with the reason and "The tool changed since this step was saved.".
- A run in progress when its workflow is switched from "Run one tool" to instructions fails with "This workflow was changed to follow instructions before the run began. Run it again.".

**Stop.** "Stop" in the menu of a running workflow sends a cancel for the run and shows "Stopped <name>". The run ends before its next request to the model, so a model call already under way finishes first. The run reads "Stopped" in the list and the row says "stopped today at 07:00". A stopped run counts neither as a failure nor as a success. Changes it already saved stay and keep their "Undo".

**Change triggers.** What counts as a change: a task, calendar event or note being added, changed or deleted by a person, an API client, an MCP client, or a sync with a connected service such as Google Calendar. "Is deleted" for a note means erased for good. Not confirmed: whether archiving a note counts as "is changed". Another member's change counts in a shared workspace.

- **The workflow's own changes do not start it.** A change made by the app's AI, including every workflow run and every proposal the member accepts later, never starts any workflow. Two workflows cannot start each other.
- **Only newer changes count.** Saving the workflow, or changing what it watches, or resuming it, starts it counting from then. Changes made earlier, or while it was paused, never start it.
- **A sync's echo.** A change pulled from a service within 10 minutes after the same record was changed here does not start anything.
- **Batching and the 5-minute gap.** At most one run starts in 5 minutes. Changes in between wait, then become one run listing up to 50 different records; the rest start the next run, once another 5 minutes have passed. The run is told only each record's kind, id and what happened to it, not its text. It reads the records with its tools. A note being edited logs a change at each save, so a note "is changed" workflow starts at most every 5 minutes.
- **The daily limit.** At most 24 runs in the last 24 hours. At the limit the workflow waits and skips nothing: the changes stay unread. The owner gets one notification a day, "<name> reached 24 runs today" with "It carries on tomorrow with the changes that are waiting.". It carries on when the oldest of those runs is a day old.
- **The loop flag.** The server cannot prove a loop with an outside client, so it watches for one. If 5 runs in a row were each started only by one MCP client's changes, each made within 10 minutes after the previous run ended, the workflow is paused, its row says it may be in a loop with that client, and the owner is notified "<name> may be in a loop with <client>" with "Its last 5 runs each started from a change <client> made minutes after the previous run. It is paused.". The fifth run still runs. A person's change in between ends the count. "Resume" clears the flag, and runs from before the resume are not counted. An MCP client that writes a record a workflow watches is told "This starts the workflow "<name>"." and, one run short of the flag, that it "may be a loop".
- **A start that keeps failing.** If starting the workflow fails on 3 checks in a row, the changes read at that point are skipped and a failed run is saved with "This workflow could not be started 3 times in a row. The changes it had not read were skipped.".
- **Gaps.** Unlinking a task from Todoist logs no change (named in the plan; not checked in the source). Changes to extension records do not start workflows.
- **An MCP client that writes the watched records.** When an MCP client of the member's can write the kind of record chosen under "When something changes", the form shows a hint under that choice, such as "Claude can also change tasks here. If it reacts to this workflow by itself, the two may loop."
- **Two workflows writing the same record.** The app shows no warning for this. Each run is its own conversation, so one run's waiting proposal is not replaced by another workflow's.

**A workflow adding text to a note that is open.** In a workspace where notes are not encrypted, a saving run appends on the server and the change reaches the app by sync, within 30 seconds. In the page editor:

- With nothing unsaved, the editor shows the new text. The caret stays where it was when the new text comes after it.
- With text typed and not yet saved ("Editing" or "Not saved", or a save under way), the editor keeps showing what the user typed and does not show the new lines. When the save goes through, the server finds the note changed. If the only change is lines added after the end of the user's text, the app adds those lines after the user's text and saves, with no conflict copy; the editor then shows both. This holds when the user emptied the note, changed frontmatter, or the note uses Windows line breaks, and it holds again if the user keeps typing during the save.
- Any other difference, such as a line changed, text added to the last line, or only blank lines added, keeps the other version as "<title> (conflict copy)" ([conflict copies](notes/conflict-copies.md)).

Where notes are encrypted, the device applies the append itself, so a note with unsaved text in an open editor, or with edits not yet sent, is left alone and the change waits. A change the member accepts by hand then shows "Not added: this note has edits that haven't synced yet.". Once the editor has saved, the change is applied, the editor shows the added text, and the next edit saves over it with no conflict copy.

### Finishing

**How a run ends.** A run is done, failed, or stopped.

- **Done.** The row's failure count resets to 0. If changes wait, the owner gets the notification "<name> has 1 change to review" (or "has 3 changes to review"). Changes the app applies without asking in an encrypted workspace are not counted. No notification when nothing waits.
- **Failed.** The error shows in the runs list. The owner gets "<name> failed" with the error as its body, each time. The failure count rises. The third failure in a row pauses the workflow: it stops starting, the row reads "Paused after 3 failures", and its next start is cleared. "Resume" (which needs "Use AI" on for a workflow with instructions) clears the count. "Run now" on a paused workflow works and a done run resets the count but leaves it paused.
- A run left running with its job gone is failed by the server with "The run stopped before it finished.". If the server restarts during a run it fails with "The model's answer could not be read.". A run that fails because the model call failed shows the model provider's message, for example "The model stopped answering: 529 overloaded_error from https://api.anthropic.com/v1/messages after 3 attempts".
- A workflow that follows instructions whose owner turns "Use AI" off fails at its next start with the message above, so three starts pause it. The row says "Use AI is off" until then.

**Notifications.** All are for the workflow's owner only and open Settings, "Models and tools", with that workflow's runs open and scrolled into view ([notifications](shell/notifications.md)). Kinds: "<name> has N changes to review", "<name> failed", "<name> may be in a loop with <client>", "<name> reached 24 runs today", and "<name> is waiting for one of your devices", which is sent once a change a device should apply has waited a day, and again only after the owner has read it.

**Undo.** An applied change that can be undone has "Undo" in the runs list, as in [proposed actions](ai/proposed-actions.md). It is refused with "This was edited after the change, so undo would lose that edit." when the thing was changed since. A change in a remote server cannot be undone. For notes written in an encrypted workspace, Undo works for 24 hours after the change is applied; after that it answers "This change cannot be undone.".

**Edit.** "Save" sends the whole form. The new instructions, tools and mode apply to the next run; a run under way is not changed. Changing what starts it works out the next start from now.

**Pause and Resume.** "Pause" sends `enabled: false` at once. The row reads "<start> · paused" and a paused workflow starts nothing by itself. "Resume" starts it again; for a time start the next start is worked out from now, and for a change start it counts changes from now.

**Delete.** The row leaves the list at once and the note "Deleted <name>. Its run history goes with it." shows for 8 seconds with "Undo". The delete is sent to the server only when 10 seconds have passed, so "Undo" within that time brings the workflow back with its runs. Leaving Settings sends a waiting delete at once. Closing the app inside the window leaves the workflow. Once deleted, the workflow, its runs and any changes of those runs that still wait are gone. Changes the runs already saved stay, but their "Undo" goes with the runs. A run in progress when its workflow is deleted ends with the workflow.

**Encrypted workspaces.** A workflow cannot read an encrypted note, and it cannot search them, change, replace a section of, or publish one. It can create a note and add text to a note it can name, such as a day's daily note. The server never holds a key, so it never saves such a change itself. The change waits as a proposal with generic text such as "Add a note" or "Add to a note".

- In "Ask me first" it is an ordinary proposal. Accepting it encrypts the note on this device and sends the ciphertext with the accept.
- In "Save at once" the change is marked for a device to apply without asking. In the runs list it reads "Waiting for one of your devices", and once a device applies it, "Added when you opened the app". A device applies waiting changes after each sync (every 30 seconds while the app is open), one at a time, oldest first. It needs this device to hold the notes key (keychain unlocked, notes key loaded) and "Use AI" on. A device without the key leaves the changes waiting. Two devices can try at once; the second is told the change was already decided and shows no error.
- Refusals: if another device saved the note first, this device reads it again and tries once more. A change refused twice stays waiting, with no error, and is tried again after 5 minutes. A change whose note was deleted ("Not added: this note was deleted.") or that the server refuses for good is dismissed.
- The 30-day limit: a note change nobody applied or decided within 30 days is dismissed and its text is deleted on the server.
- Calendar events in an encrypted calendar and records of encrypted extension collections follow the same wait, but need the member to accept them, even in "Save at once".
- Until a device applies it, the text a workflow wrote is held on the server in plain, and it also went to the member's AI model ([privacy model](../privacy-model.md)). A run's reply may repeat it. Text from a "Run one tool" workflow's arguments is stored in plain on the server for as long as the workflow keeps it, and nothing from it goes to a model.
- In a daily note made by an append, the app finds that day's note among those it has opened and makes a new one only if there is none. Two devices can, rarely, each make a daily note for the same day.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Starts: "Only when I run it" | Runs only on "Run now". | No effect. |
| Starts: "On days at a time" | The next start is the next chosen day at the time. | Pausing clears it. Resuming works it out again. |
| Starts: "Every few hours" | The first start is N hours after saving. | Same. |
| Starts: "When something changes" | Counts changes made after saving. | A pause skips changes made while paused. |
| "Instructions" | Needs "Use AI" on and a model. | Turning "Use AI" off makes the next start fail. |
| "Run one tool" | Works with "Use AI" off. | No effect. |
| "Ask me first" | Every write waits. | No effect. |
| "Save at once" | Saves what can be undone. | No effect. |
| "Fetch web pages" | At most 8 pages a run. | No effect. |
| Remote server ticked | Its tools are available. | A tool not marked "allow without asking" waits even in "Save at once". |
| Encrypted workspace | Notes cannot be read. Writes wait for a device. | No effect. |
| Paused workflow | Starts only on "Run now". | Resume. |
| Narrow window, web app | Same behaviour; the form stacks its fields. | No effect. |
| Ctrl, Cmd, Shift or Alt | No effect. | No effect. |
| Role | Every member sees only their own workflows. | No effect. |
| Token scope | A scoped API token is refused. | No effect. |

## Cancel and interrupt

The "before extended" column covers the open form and the menu. "While extended" covers a save in flight, a run in progress and the Undo window of a delete.

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the form. Closes an open menu. | No effect. |
| Click outside | No effect on the form. Closes an open menu. | No effect. |
| Navigate away | The form and what was typed are lost. | A run goes on. A held delete is sent at once. |
| Switch workspace | The screen rebuilds for the other workspace's workflows. | A run goes on in its workspace. A held delete is sent at once. |
| Window hidden or closed | The form is lost. | A run goes on. A delete inside its Undo window is not sent and the workflow stays. |
| Server unreachable | The group shows "Failed to load" with "Try again". | Save, run, pause and delete fail with an error note. Runs go on in the server. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | No effect. | Runs go on. Writes to encrypted notes wait for a device with the key. |
| Changed elsewhere | The list is not read again until a run is in progress, a menu action finishes or the tab is opened again. | Same. |
| Deleted elsewhere | The row stays until the list is read again. A save or run is refused as not found. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A workflow belongs to the member who made it. No other member sees, edits or runs it, and a scoped API token is refused. A run acts with the owner's current rights and on the owner's own AI model. A member who leaves the workspace loses their workflows there.

**Encryption.** See "Encrypted workspaces" above. A workflow cannot read an encrypted note. Starting from a change gives it only each record's id.

**Offline and sync.** Workflow settings go straight to the server and are not queued. Runs happen on the server with the app closed. A change that needs a device waits until the app is open, online, and holds the notes key.

**Other devices and members.** A run's changes reach every device through the change feed. Another member's change can start a workflow, and every member sees "Workflow: <name>" on a task it made.

**History and undo.** "Undo" in the runs list. Delete has its own 10-second Undo. The runs list keeps the last 10 runs. Workflow runs are not in the AI's History.

**Containers.** Per workspace and per member, at most 20 workflows.

**Archived and locked state.** A locked note or event (key not held here) cannot be read by a run.

**Workspace folder.** Changes a workflow makes reach files after the next sync.

**Publishing.** A workflow's publishing and unpublishing always wait for the member, even in "Save at once".

**Extensions.** A run has the tools of installed extensions. Changes to extension records do not start workflows.

**AI and MCP.** Runs use the AI the member chose in "Models" ([models and servers](ai/models-and-servers.md)) and cost the owner's own tokens. MCP clients with a write scope get a read-only tool `workflows_list` and are told when a write starts a workflow.

**Notifications and webhooks.** See "Notifications". Records a workflow saves fire webhooks like any change.

**Preferences.** The workspace's time zone sets schedule times. The time-format preference sets how the hint writes them. "Use AI" gates workflows with instructions.

## Edge cases

- The fifth change-triggered run in the loop test is not stopped; the flag pauses the workflow after it starts.
- A frequent workflow nobody reviews adds waiting proposals at each run. The row counts only the last run's.
- An "Ask me first" proposal to create a record does not exist until accepted, so the same run cannot then change it.
- A change waiting past 30 days in an encrypted workspace is dismissed.
- Pausing a change-triggered workflow and resuming it later skips the changes made in between.
- With a daily schedule at 07:00 and a clock change that skips 07:00, the run happens an hour later.
- A long run error shows in full in the runs list; the row does not repeat it.
- With a run in progress, deleting the workflow ends the run.

## Open questions and verification

- Not confirmed: whether archiving a note counts as "is changed".
- Not confirmed: that unlinking a Todoist task logs no change (from the plan, not checked in the source).
- Not confirmed: whether Ctrl+Z also undoes a delete inside the Undo window.
- Not confirmed: how the form and runs list look in a narrow window; no render was checked.
- Looks like a bug: the server's refusal for AI off says "Settings > Assistant", while the run's error says "Settings > Behaviour"; the setting is "Use AI" on the "Behaviour" tab.
- Looks like a bug: "<name> reached 24 runs today" and "carries on tomorrow" describe a rolling 24 hours, not a calendar day.
- Kept tests: `clients/app/test/settings_sections.test.tsx` "adds a workflow for each kind of start, runs it now, pauses it and deletes it with undo", "offers only running by hand on a server that names no kinds of start, and keeps the kind of the workflow being edited", "warns under the trigger fields when MCP clients can write the kind of record a workflow watches, and says nothing when none can or the request fails", "says a workflow paused as a possible loop may be in one, until it is resumed", "shows a timed workflow's next start after how its last run went, and not once it is due, running or paused", "offers Stop in place of Run now while a workflow runs, and Run now again once it has stopped", "saves a workflow that runs one tool with its arguments typed as the tool's schema says, and sends only the chosen step", "with AI off, still adds, runs and resumes a workflow that runs one tool, and offers no instructions", "says in a run whether a write to an encrypted note still waits for a device or was added". `clients/app/test/notifications.test.tsx` "a workflow_review notification" and "a workflow_loop notification". `clients/app/test/ai_sealed_notes.test.tsx` "an agent's note writes in an encrypted workspace". `clients/app/test/pages.test.tsx` "adds lines appended elsewhere to text typed meanwhile, keeps what is typed next, and makes no conflict copy" and "a workflow's write to an encrypted note that is open".

Drafted from the client branch `feat/workflows-client` at `22dcdf7a1c6f3a1ae0b6d0f0a0f76ee6f125b0fb` and the server branch `feat/workflows` at `a8be6c440c57d16d8570a8a0db2c10f57bf774ac`. Not yet checked against the running product.
