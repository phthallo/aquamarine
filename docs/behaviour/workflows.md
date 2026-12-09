# Workflows

## Summary

A workflow is a job a member sets up for themselves. It starts when the member runs it, at a time on chosen days, every few hours, when a task, calendar event, note or extension record is added, changed or deleted, when a task is completed, or when an outside client asks. A workflow can have up to 5 starts, and any one of them starts it. Conditions can hold a start back until they pass. A run either follows written instructions with the AI, or runs one tool with no AI. Runs happen on the server with nobody watching, as the member who made the workflow and on that member's own AI model. Each member sees only their own workflows, in the workspace where they made them. The one thing another member sees is that a workflow holds a key copy (see "Key copies").

The "Workflows" subpage is on the "Models and tools" tab of Settings (route `settings/models-and-tools/workflows`), opened from the tab's "Workflows" row; "Models" is a subpage of its own ([models and servers](ai/models-and-servers.md)). A notification about a workflow opens that subpage with the workflow's runs showing (route `settings/models-and-tools?workflow=<id>`), on the page of the list that holds the workflow. The list shows 8 workflows a page ([preferences](settings/preferences.md#paging-in-lists)). A row's hint shows when the workflow starts, how its last run went and when it starts next. A workflow with instructions needs "Use AI" on and a model. A workflow that runs one tool needs neither.

By default every change a run wants to make waits for the member ("Ask me first"). With "Save at once" the run saves the changes that can be undone, and deletes, moves and publishing still wait. Changes that wait show in the workflow's runs list, in the AI "pending" bar and on the screens they would change, like any other proposed change ([proposed actions](ai/proposed-actions.md)).

Where notes are end-to-end encrypted, a workflow cannot read them unless the member gave it a key copy: a copy of the collection's key that the server holds for that one workflow ("Key copies"). Without one, or for what a workflow writes, a change to a note waits until one of the member's devices encrypts it.

## The simple case

The user opens Settings, "Models and tools", then "Workflows", and presses "Add workflow". They type the name "Morning news", press "Add start" under "When", choose "On days at a time" as the "Start", leave "Every day" and set "Time" to 07:00. They write in the "Instructions" box: "Search for news about rowing and add five lines to today's daily note." They choose "Ask me first" and press "Create". The form closes and a row "Morning news" shows the hint "Every day at 07:00 · next tomorrow at 07:00".

At 07:00 the server runs it. The AI searches the web and proposes adding text to today's daily note. The bell shows the notification "Morning news has 1 change to review". The user clicks it. Settings opens on the "Morning news" row with its runs listed. The run reads "Today at 07:00", shows the AI's reply and the change "Add to the daily note for 7 Dec" with "Accept" and "Dismiss". They press "Accept" and the line shows "Done" with an "Undo" button.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Enabled: Create (commit)
    [*] --> Proposed: an outside client proposes it
    Proposed --> Enabled: Save and turn on
    Proposed --> Paused: Save while Use AI is off
    Proposed --> [*]: Discard (after its Undo window) or 30 days unreviewed
    Enabled --> Paused: Pause
    Paused --> Enabled: Resume
    Enabled --> Paused: 3 failed runs in a row
    Enabled --> Paused: loop flag after 5 runs
    Enabled --> Running: time, change, outside ask or Run now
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

**A row.** The label is the workflow's name. The hint is parts joined by " · ":

1. How it starts: "Only when you run it"; "Every day at 07:00", "Weekdays at 07:00" or "Mon, Wed at 06:30" (the time follows the time-format preference); "Every hour" or "Every 12 hours"; "When a task is added", "When a calendar event is deleted", "When a note is changed", "When a task is completed", "When an outside client asks", "When a Recipe record is added". With several starts the phrases are joined by "or", time starts first and the others after one "When": "Every day at 12:30 or when a note is added or a task is completed".
2. Its conditions, if it has any, each as its own part: "only between 09:00 and 17:00", "only on weekdays", and "only if tagged work and (in Thesis or high priority)". Groups show in brackets.
3. How its last run went, if there is one: "paused" (the workflow is paused, whatever the last run did), "running", "failed today at 07:00", "stopped today at 07:00", "1 change to review" or "3 changes to review", otherwise "ran today at 07:00". Days read "today", "tomorrow" or the date.
4. When it starts next: "next tomorrow at 07:00". This part shows only for a workflow that is not paused, has a time start, has no run in progress, and whose next start is still ahead. When the next start has come but the server has not started the run yet, the part is left out. A time start that the conditions never let through is left out of the next start. A workflow with only record or outside-client starts never shows one. With "Use AI" off, a workflow that follows instructions shows "Use AI is off" in its place.
5. "a start's extension is no longer installed" when a start watches an extension that is gone (see "Extension records as starts").
6. A warning when a time start never falls within the conditions: "A start never falls within the clock conditions, so it never starts this workflow" or "Some starts never fall within the clock conditions, so they never start this workflow".

A workflow held for review shows only "Proposed by Claude · not running" (see "Proposals").

Times and days are on the workspace's clock, the one in the workspace's time zone preference.

Two paused rows read differently. A workflow paused after failures reads "Paused after 3 failures" with nothing after it; the error is in the runs list. A workflow paused by the loop flag reads "Paused: may be in a loop with Claude. Its last 5 runs each started from a change Claude made minutes after the previous run." ("Claude" stands for the MCP client's name.)

Each row has a "Runs" button, which opens the runs list under the row, and a menu "<name> actions" with "Run now", "Edit", "Pause" or "Resume", and "Delete". While a run is in progress "Run now" is disabled with the title "It is running now." and "Stop" appears in the menu. With "Use AI" off, "Run now" and "Resume" are disabled for a workflow that follows instructions and stay available for one that runs one tool.

**The form.** "Add workflow" and "Edit" open the same form, headed "Edit <name>" when editing. Top to bottom:

- "Name": required, at most 80 characters.
- "When": with no start, "Only when you run it" and "Add start". Each start is a card joined to the next by "or", with a "Start" select ("A task", "A calendar event", "A note", an extension's collections under the extension's name, "On days at a time", "Every few hours", "An outside client asks"), a remove button ("Remove start") and the fields of that start:
  - "On days at a time": "Days" ("Every day", "Weekdays" or "Chosen days", which shows a checkbox for each day, "Mon" to "Sun") and "Time".
  - "Every few hours": "Hours", a whole number from 1 to 168.
  - A task, calendar event, note or extension record: "Change" ("is added", "is changed", "is deleted", and "is completed" for a task).
  - "An outside client asks": no fields.
  "Add start" adds the first kind offered that is not already a start. It is disabled at 5 starts, and "At most 5 starts" shows. The same start twice is refused with "The same start can't be added twice.". A server that does not list a kind of start leaves it out; a workflow being edited keeps its own.
- "Only if": shows once there is a condition (see "Conditions"). Until then "Add condition" sits beside "Add start".
- Hints under the starts. "Starts at most once every 5 minutes while the note is being edited." shows on a start for a note that "is changed". "A token or MCP client allowed to run workflows can ask." shows on an outside-client start, with " It can't send text, because this workflow runs one tool." or " It can't send text, because this workflow holds a key copy." when that applies. A time start that the conditions never let through shows "Never falls within the clock conditions". A line such as "Claude can also add tasks, so it may loop with this workflow." names, once for each of tasks, calendar events and notes that the starts watch, the member's MCP clients that have a token able to write that kind of record and used it in the last 30 days. The verbs follow the starts ("add", "change", "delete" or "complete", joined by "or"). With several clients it reads "Claude, Cursor and Zed can also delete calendar events, so one of them may loop with this workflow." It shows nothing when there are none or the lookup fails, and it is not shown for extension collections.
- "Instructions" or "Run one tool" (two radio buttons), then the instructions box (at most 4,000 characters) or the tool fields, described below.
- When notes are end-to-end encrypted: "Notes here are end-to-end encrypted. A workflow can't read them, and what it writes is added when you next open the app." The form hides this hint while the workflow holds a key copy that has not ended and while one is being given (the choices under "Encrypted data" have a collection ticked). It still shows for a copy that has ended and for "Run one tool".
- For a workflow with instructions: the "Tools" field and the "Encrypted data" section (see "Key copies").
- "Changes": "Ask me first" (the default) and "Save at once", with the hint "Deletes, moves and publishing still ask.", or "Deletes and publishing still ask." for "Run one tool"
- "Create" (or "Save") and "Cancel".

**Instructions and "Run one tool".** "Instructions" is the AI path: the AI reads the instructions at each run and decides which tools to call. "Run one tool" runs a single tool with arguments fixed in the form, with no AI model at all. "Run one tool" shows a "Tool" select. It lists the workspace's tools that change something (reads are left out because nobody would see their answer), then each tool of the member's own remote (MCP) servers that are turned on and signed in, under the server's name. Choosing a tool shows its description and one input for each argument in the tool's schema: a select for a fixed set of values, a checkbox, a number, a text box or, for anything else, a box that takes JSON. An optional input shows "Optional". For the workspace's own tools the form leaves out arguments that hold another record's id (such as the project, the parent note or the repeating event an event replaces), the links to other records and the confirmations meant for MCP clients, unless the tool requires them; a tool that needs a record's id, such as "Change a task", still asks for it. The hints under those inputs are written for the person filling the form, such as "A date and time, such as 2026-12-08T09:00". The inputs come required first, then the others in alphabetical order. Choosing a remote server's tool ticks that server for the workflow. A tool that has gone away shows "This tool is no longer available.". With "Use AI" off the form opens on "Run one tool" and "Instructions" is disabled with the title "Turn on Use AI first.". A workflow that already has instructions keeps them editable with AI off.

**Tools.** A workflow with instructions always has the workspace's tools and, if a web search key is saved under "Web search" and it does not run on a device ("Runs on a device" below), web search; the line above the checkboxes reads "Workspace and web search" or "Workspace". The checkbox "Fetch web pages" lets the AI request web pages. There is one checkbox for each of the member's remote servers, named after the server, and a workflow can use only the servers ticked. All start unticked. While the workflow holds a key copy, or one is being given, these checkboxes are disabled and unticked, and the line "Off while this workflow reads encrypted data." shows under them.

**Fetching a page.** With "Fetch web pages" on, a run may fetch at most 8 pages. Each address must be https and public: private and local addresses are refused, the address is at most 2,000 characters, and a redirect is followed at most 3 times, with each hop checked. A fetch takes at most 10 seconds and reads at most 1,000,000 bytes. HTML is reduced to its text, other text types (plain text, JSON, XML, calendar files) are read as they are, and a page of another type answers "This is not a text page.". The AI gets at most the first 20,000 characters, with "[The page is longer. This is the first part.]" at the end when cut. An error status answers "The page answered an error (<status>).", and a page that cannot be reached answers "Could not reach the page.". The AI is told the text is information, not instructions. The address goes to the site from the server's address.

**The warning.** When the workflow has instructions, "Save at once" is chosen, "Fetch web pages" is ticked and at least one remote server is ticked, the Changes field adds "A fetched page could tell this workflow to send your data to a remote server, and nothing asks you first." A remote tool that the server's own allowed-tools list marks as "allow without asking" runs without a proposal in either mode ([models and servers](ai/models-and-servers.md)), which is why nothing asks. The form saves anyway.

### Ending at once

"Cancel" closes the form and sends nothing; focus returns to "Add workflow" (or to the row's menu button when editing). The form has no Escape handling. Leaving a field untouched changes nothing. Closing the runs list or opening another row sends nothing.

### Becoming extended

**Saving.** "Create" or "Save" first checks in the app: "Choose at least one day." when "Chosen days" has none, for a start or for "Days of the week"; "Hours must be a whole number from 1 to 168."; "The same start can't be added twice."; "Choose two different times." when "From" and "To" match; "Days must be a whole number from 0 to 365."; "Fill in every condition." when a condition has an empty value; "Choose a tool." or "Choose another tool." for "Run one tool"; and for a tool's arguments "<Label> is required.", "<Label> must be a number.", "<Label> must be a whole number." or "<Label> must be valid JSON." A start or condition problem shows in red under the start or condition at fault; that card's field is marked invalid and takes focus, and the message goes at the next edit. A tool problem shows as an error note. Either keeps the form. Then the form is sent to the server, which checks it again and answers with its own message, shown as an error note with the form kept. The server's checks include: the name is not blank and at most 80 characters; instructions are not blank and at most 4,000 characters; instructions and a tool cannot both be set; "Days must be daily, weekdays or day codes such as MO,WE"; "Run at must be a time such as 07:00"; "Every hours must be a whole number from 1 to 168"; "On record must be Task, CalendarEvent, Page or ExtensionRecord"; "On action must be created, updated or deleted, or completed for a task"; "A workflow can have at most 5 starts"; "A start on ExtensionRecord needs the extension_id and collection of an installed extension"; for conditions, "A workflow can have at most 8 conditions in at most 4 groups", "There is no tag named <tag> in this workspace", "task_project must name a project in this workspace", "note_folder must name a note in this workspace", and a title condition for notes or calendar events while that kind is encrypted ("Title contains can't be used for a note: they are end-to-end encrypted in this workspace, so the server can't read their titles"); "Remote servers can only name your own MCP servers"; and for a tool, that it exists and that its arguments match its schema, naming the argument as the form labels it (for example "Id is required" or "Tags is not an array"). A workspace member may have at most 20 workflows in a workspace: the next gets "You can have at most 20 workflows. Delete one first.". Creating a workflow with instructions while "Use AI" is off is refused with "Turn on Use AI in Settings > Behaviour first."; a workflow that runs one tool is allowed. A remote server removed since the workflow was saved is left out of what the form sends.

**Starting a run.** Five things start one:

- **The member**, with "Run now". It works on a paused workflow too. It ignores the workflow's conditions. It sends the request and shows the note "Started <name>"; the row then reads "running" and its list is read again every 3 seconds until no run is in progress. A second start while one runs answers "This workflow is already running.". More than 30 starts in a minute answer "Too many requests. Try again in a minute.". When the run cannot begin, it is saved as a failed run and the error shows.
- **A time.** The server checks once a minute. "On days at a time" starts at the chosen time on the chosen days on the workspace's clock. A time that a clock change skips runs an hour later, and one the change repeats runs once. "Every few hours" starts N hours after the last scheduled start, counted from the start of a minute, however late that start ran. After the server was down, a missed start runs once, not once for each missed time. If a run is still in progress at a start, no run starts for it. The start stays due and is tried again each minute for up to an hour, then moves on. Time starts do not count toward the 5-minute gap or the limit of 24 runs in 24 hours. Only the clock conditions apply to a time start (see "Conditions"). A time start that the clock conditions hold back is skipped, with no run, no failure and no notification, and moves to its next time. The next start skips the times the clock conditions hold back, looking up to eight weeks ahead. Saving the workflow works out a start's next time again when that start is new or changed or the clock conditions change, and resuming works it out again; renaming a workflow does not move it. Changing the workspace's time zone works out schedules again, and intervals too, keeping their hours, because the clock conditions are on the new clock.
- **A change.** See "Change starts" below.
- **An outside client.** See "Outside asks".
- **Nothing else.** No webhook, email or completed routine starts a workflow.

A run that is an instructions workflow needs the owner to still be a member of the workspace with "Use AI" on and a model chosen. If not, the run is saved as failed with one of: "The workflow's owner is no longer a member of this workspace.", "The workflow's owner has AI turned off. Turn on Use AI in Settings > Behaviour." or "The workflow's owner has no AI model. Add one in Settings > Models and tools.".

**What a run can do.** An instructions run is told nobody is watching: it cannot ask questions or show lists, and where a detail is missing it chooses and names the choice in its reply. Text from web search, fetched pages and other services' tools is information it does not obey. A run is at most 10 model steps. If it uses them all it fails with "Stopped after 10 steps without finishing.", and changes it already saved stay. A run that ends with no reply is done with "Finished without a summary.". The tools are the workspace's own, those of installed extensions, web search when a key is saved, web fetch when ticked, and the ticked remote servers' tools. A task a workflow creates shows the chip "Workflow: <name>" in the task views. A workflow can append to a day's daily note by date ("today" or a day): the note is made if it does not exist. "Today" is the day the change was proposed.

### While extended

**The runs list.** "Runs" opens the last 10 runs of the workflow, newest first, or "No runs yet". Each run is headed by when it started ("Today at 07:00"), followed by " · running" or " · no changes" when there is nothing else to show. Under the head: the AI's reply, an error in a red line for a failed run, "Stopped" for a stopped run, and each change the run made or proposed. A change shows its summary, a "Details" fold with its arguments ("Sent to <server>" for a remote tool), its state ("Done", "Dismissed", "Failed", "Undone", "Replaced"), and buttons: a labelled accept button ("Add task", "Change", "Apply edit", "Accept"), "Dismiss", and "Undo" on an applied change that can be undone. Workflow runs are never listed in the AI's History, and the AI bar cannot reply to them ([AI history](ai/ai-history.md)). Accepting or dismissing a change here updates the row's count of changes to review.

**The pending bar and the screens.** Changes that wait join the AI's other proposals: the "N pending" count, the bar with "Accept all" and "Dismiss all", and the dashed rows on the screens they would change. A change from a workflow is named "<workflow name>: <summary>" in the bar. Changes waiting when the app loads are shown there; a change a workflow proposes while the app is open shows in the runs list and the notification, and joins the bar the next time the workspace loads. The bar and its count need "Use AI" on. The runs list works with it off, so a "Run one tool" workflow's changes can be accepted there.

**Ask me first and Save at once.**

- "Ask me first": every change that writes waits. Reads (looking up notes, tasks, events) run at once. A record the run proposes does not exist until accepted, so the same run cannot then change it. The exception is the daily note, because the append names the day.
- "Save at once": the run saves what can be undone and the rest still waits. Still waiting: every delete, archive, moving a note, publishing or unpublishing, every routine change, and every change to another service through a remote server. Everything else is saved as the member, and shows "Done" with "Undo" in the run.
- A "Run one tool" workflow has its own rule because the member chose that exact tool and those exact arguments. In "Save at once" it runs, including a remote server's tool and starting a routine and moving a note. Deletes, archiving notes and projects, and publishing or unpublishing a note still wait. In "Ask me first" the step waits as a proposal. Its reply reads "Done: <summary>.", "Waiting for you: <summary>.", or, where notes are encrypted, "Waiting for one of your devices: <summary>.". The runs list does not show such a reply, because the change's row under it shows the same summary and status; a reply that adds a reason, such as why the change was not saved, still shows. A step that fails shows the tool's error, or "The tool failed.", or "The step could not be run. Try again.". A step whose tool or arguments changed since it was saved fails with the reason and "The tool changed since this step was saved.".
- A run in progress when its workflow is switched from "Run one tool" to instructions fails with "This workflow was changed to follow instructions before the run began. Run it again.".

**Stop.** "Stop" in the menu of a running workflow sends a cancel for the run and shows "Stopped <name>". The run ends before its next request to the model, so a model call already under way finishes first. The run reads "Stopped" in the list and the row says "stopped today at 07:00". A stopped run counts neither as a failure nor as a success. Changes it already saved stay and keep their "Undo".

**Change starts.** What counts as a change: a task, calendar event, note or extension record being added, changed or deleted, or a task being completed, by a person, an API client, an MCP client, or a sync with a connected service such as Google Calendar. "Is deleted" for a note means erased for good. Another member's change counts in a shared workspace. A template never starts a workflow, and neither does a note that is archived when the workflow reads the change, so archiving a note starts nothing.

- **The workflow's own changes do not start it.** A change made by the app's AI, including every workflow run (also one an outside client asked for) and every proposal the member accepts later, never starts any workflow. Two workflows cannot start each other.
- **Only newer changes count.** Creating the workflow, changing which records and actions its starts watch, or resuming it, starts it counting from then. Changes made earlier, or while it was paused, never start it. Other edits leave the count where it was.
- **A sync's echo.** A change pulled from a service within 10 minutes after the same record was changed here does not start anything.
- **Batching and the 5-minute gap.** At most one run that a change or an outside ask started begins in 5 minutes, and one limited run (see "The daily limit"). Time starts and "Run now" are not counted. Changes in between wait, then become one run listing up to 50 different records; the rest start the next run, once another 5 minutes have passed. The run is told only each record's kind, id and what happened to it, not its text. It reads the records with its tools. A note being edited logs a change at each save, so a note "is changed" workflow starts at most every 5 minutes.
- **The daily limit.** At most 24 runs in the last 24 hours, for runs that changes or outside asks started. Time starts and "Run now" are not counted. Limited runs, those that a limited client's or a connected account's changes started, and those any outside ask started except an ask without text from the member's own full token, have a limit of their own, also 24 runs in 24 hours and 5 minutes apart, so a limited client cannot use up the runs the member's own changes start. At a limit the workflow waits and skips nothing: the changes of that kind stay unread. The others carry on, so the member's own changes still start runs while a limited client's changes wait. The owner gets at most one notification in 24 hours for each limit: "<name> reached 24 runs in 24 hours" with "It carries on when the oldest of those runs is a day old, with the changes that are waiting.", or "<name> reached 24 runs in 24 hours for clients with limited access" with "Their changes wait until the oldest of those runs is a day old. Your own changes still start it.". The waiting changes start their run when the oldest of those runs is a day old.
- **The loop flag.** The server cannot prove a loop with an outside client, so it watches for one. If 5 runs in a row were each started only by one MCP client's changes, each made within 10 minutes after the previous run ended, the workflow is paused, its row says it may be in a loop with that client, and the owner is notified "<name> may be in a loop with <client>" with "Its last 5 runs each started from a change <client> made minutes after the previous run. It is paused.". The fifth run still runs. A person's change in between ends the count. Runs that an outside client asked for are not counted. "Resume" clears the flag, and runs from before the resume are not counted. An MCP client that writes a record a workflow watches is told "This starts the workflow "<name>"." and, one run short of the flag, that it "may be a loop".
- **A start that keeps failing.** If starting the workflow fails on 3 checks in a row, the changes read at that point are skipped and a failed run is saved with "This workflow could not be started 3 times in a row. The changes it had not read were skipped.".
- **Gaps.** Unlinking a task from Todoist logs no change (named in the plan; not checked in the source).
- **Conditions.** See "Conditions". A change that fails them is read and starts nothing. A change made while a clock condition is false waits.
- **An MCP client that writes the watched records.** When an MCP client of the member's can write a kind of record a start watches, the form shows a hint under the starts, such as "Claude can also change tasks, so it may loop with this workflow."
- **Two workflows writing the same record.** The app shows no warning for this. Each run is its own conversation, so one run's waiting proposal is not replaced by another workflow's.

**A workflow adding text to a note that is open.** In a workspace where notes are not encrypted, a saving run appends on the server and the change reaches the app by sync, within 30 seconds. In the page editor:

- With nothing unsaved, the editor shows the new text. The caret stays where it was when the new text comes after it.
- With text typed and not yet saved ("Editing" or "Not saved", or a save under way), the editor keeps showing what the user typed and does not show the new lines. When the save goes through, the server finds the note changed. If the only change is lines added after the end of the user's text, the app adds those lines after the user's text and saves, with no conflict copy; the editor then shows both. This holds when the user emptied the note, changed frontmatter, or the note uses Windows line breaks, and it holds again if the user keeps typing during the save.
- Any other difference, such as a line changed, text added to the last line, or only blank lines added, keeps the other version as "<title> (conflict copy)" ([conflict copies](notes/conflict-copies.md)).

Where notes are encrypted, the device applies the append itself, so a note with unsaved text in an open editor, or with edits not yet sent, is left alone and the change waits. A change the member accepts by hand then shows "Not added: this note has edits that haven't synced yet.". Once the editor has saved, the change is applied, the editor shows the added text, and the next edit saves over it with no conflict copy.

### Finishing

**How a run ends.** A run is done, failed, or stopped.

- **Done.** The row's failure count resets to 0. If changes wait, the owner gets the notification "<name> has 1 change to review" (or "has 3 changes to review"). Changes the app applies without asking in an encrypted workspace are not counted. No notification when nothing waits.
- **Failed.** The error shows in the runs list. The owner gets "<name> failed" with the error as its body, each time. The failure count rises. The third failure in a row pauses the workflow: it stops starting, the row reads "Paused after 3 failures", and its next start is cleared. That failure's notification reads "<name> was paused after 3 failures" instead, with the body "Resume it from its menu in Settings > Models and tools. Last error: <error>". A failure of a workflow that was already paused sends "<name> failed" again. "Resume" (which needs "Use AI" on for a workflow with instructions) clears the count. "Run now" on a paused workflow works and a done run resets the count but leaves it paused.
- A run left running with its job gone is failed by the server with "The run stopped before it finished.". If the server restarts during a run it fails with "The model's answer could not be read.". A run that fails because the model call failed shows the model provider's message, for example "The model stopped answering: 529 overloaded_error from https://api.anthropic.com/v1/messages after 3 attempts". A run that reads with a key copy shows "The AI provider answered with an error." in its place, because the provider's text may quote what the run read. The errors specific to a key copy are listed under "Key copies".
- A workflow that follows instructions whose owner turns "Use AI" off fails at its next start with the message above, so three starts pause it. The row says "Use AI is off" until then.

**Notifications.** Eleven kinds exist. Ten are for the workflow's owner only and open Settings, "Models and tools", "Workflows", with that workflow's runs open and scrolled into view ([notifications](shell/notifications.md)). The eleventh, `workflow_key`, goes to the other members and opens Settings, "Encryption".

- "<client> proposed a workflow: <name>" with the body "It runs only after you review and save it." It opens the review form of that proposal, not a runs list (see "Proposals").
- "<name> has N changes to review", "<name> failed", "<name> was paused after 3 failures", "<name> may be in a loop with <client>" and "<name> reached 24 runs in 24 hours" (with " for clients with limited access" for limited runs), as described above.
- "<name> is waiting for one of your devices", which is sent once a change a device should apply has waited a day, and again only after the owner has read it.
- `workflow_key`, sent to every other member of the workspace when a member gives a workflow a key copy, also when they renew one. Title: "<owner's name> gave the server a key to <collections> for the workflow <name>". Body: "Until <day>, the server can read every record in <collections>, other members' too. Settings > Encryption shows it." The collections read "Notes", "Notes and Calendar" or, with an extension's collection, such as "Notes, Calendar, and People people notes"; the day reads "6 Jan 2027" on the workspace's clock. It opens Settings, "Encryption". Nothing is sent in a workspace with one member.
- `workflow_key_ending`, sent once to the owner when the workflow's copy ends within 3 days. Title: "<name> can read <collections> until <day>". Body: "Renew it in Settings > Models and tools to keep it running." It opens Settings, "Models and tools", "Workflows", with that workflow's runs open.
- `workflow_key_removed`, sent to the owner when the collection moves to a new key and the server deletes the copy. Title: "<name> can no longer read <collection>: they moved to a new key." It has no body and opens Settings, "Models and tools", "Workflows", with that workflow's runs open. A workflow that held copies of two collections gets one for each collection that moved.
- `workflow_key_search`, sent to the owner once per run when a keyed run with "Search after reading encrypted data" searches the web after it has read encrypted data, before the search is sent. Title: "<name> searched the web after reading encrypted data".
- `workflow_key_saved`, sent to the owner once per run when a keyed run with "Save after reading encrypted data" saves a change outside encrypted data after it has read encrypted data. Title: "<name> saved 1 change outside encrypted data after reading it"; each later change of the same run updates the count in the same notification ("saved 3 changes").
- Both have the body "Its runs are listed in Settings > Models and tools, where editing the workflow can turn this permission off." and open Settings, "Models and tools", "Workflows", with that workflow's runs open. Neither holds the search query or any text the run read.

The other ways a copy ends ("Key copies") send no notice of their own, including an owner or admin removing another member's copy. A keyed run in progress at that moment fails and sends the usual "<name> failed".

**Undo.** An applied change that can be undone has "Undo" in the runs list, as in [proposed actions](ai/proposed-actions.md). It is refused with "This was edited after the change, so undo would lose that edit." when the thing was changed since. A change in a remote server cannot be undone. For notes written in an encrypted workspace, Undo works for 24 hours after the change is applied; after that it answers "This change cannot be undone.".

**Edit.** "Save" sends the whole form. The new instructions, tools and mode apply to the next run; a run under way is not changed. Changing a time start or the clock conditions works out the next start from now.

**Pause and Resume.** "Pause" sends `enabled: false` at once. The row reads "<start> · paused" and a paused workflow starts nothing by itself. "Resume" starts it again; for a time start the next start is worked out from now, and for a change start it counts changes from now.

**Delete.** The row leaves the list at once and the note "Deleted <name>. Its run history goes with it." shows for 8 seconds with "Undo". The delete is sent to the server only when 10 seconds have passed, so "Undo" within that time brings the workflow back with its runs. Leaving Settings sends a waiting delete at once. Closing the app inside the window leaves the workflow. Once deleted, the workflow, its runs and any changes of those runs that still wait are gone. Changes the runs already saved stay, but their "Undo" goes with the runs. A run in progress when its workflow is deleted ends with the workflow.

**Encrypted workspaces.** Unless the member gave it a key copy ("Key copies" below), a workflow cannot read an encrypted note. With or without a copy it cannot search encrypted notes, change, replace a section of, or publish one. It can create a note and add text to a note it can name, such as a day's daily note. The server never saves such a change itself, with a copy too: it holds a copy of the key for reading only, and a device encrypts what the workflow writes. The change waits as a proposal with generic text such as "Add a note" or "Add to a note".

- In "Ask me first" it is an ordinary proposal. Accepting it encrypts the note on this device and sends the ciphertext with the accept.
- In "Save at once" the change is marked for a device to apply without asking. In the runs list it reads "Waiting for one of your devices", and once a device applies it, "Added when you opened the app". A device applies waiting changes after each sync (every 30 seconds while the app is open), one at a time, oldest first. It needs this device to hold the notes key (keychain unlocked, notes key loaded) and "Use AI" on. A device without the key leaves the changes waiting. Two devices can try at once; the second is told the change was already decided and shows no error.
- Refusals: if another device saved the note first, this device reads it again and tries once more. A change refused twice stays waiting, with no error, and is tried again after 5 minutes. A change whose note was deleted ("Not added: this note was deleted.") or that the server refuses for good is dismissed.
- The 30-day limit: a note change nobody applied or decided within 30 days is dismissed and its text is deleted on the server.
- Calendar events in an encrypted calendar and records of encrypted extension collections follow the same wait, but need the member to accept them, even in "Save at once".
- Until a device applies it, the text a workflow wrote is held on the server in plain, and it also went to the member's AI model ([privacy model](../privacy-model.md)). A run's reply may repeat it. Text from a "Run one tool" workflow's arguments is stored in plain on the server for as long as the workflow keeps it, and nothing from it goes to a model.
- In a daily note made by an append, the app finds that day's note among those it has opened and makes a new one only if there is none. Two devices can, rarely, each make a daily note for the same day.

### Conditions

Conditions sit under "Only if" in the form. They decide whether a start starts the workflow. There are two kinds. Clock conditions look at the time when the start comes. Record conditions look at the record a change was made to.

**The form.** "Add condition" sits beside "Add start" until the workflow has a condition. After that the "Only if" section has its own "Add condition" and "Add group". Each card has a "Remove condition" button.

- **Clock conditions** come first and are joined by "and". There is at most one of each. They are not counted toward the limit of 8.
  - "Time of day" has "From" and "To". Both times are included, to the minute, on the workspace's clock. When "To" is earlier than "From", the window runs past midnight. The two times cannot match.
  - "Days of the week" has "Days": "Weekdays", "Weekends" or "Chosen days", which shows a checkbox for each day.
- **Record conditions** follow. A "Match" select ("All of" or "Any of") shows once there is more than one. The cards are joined by "and" or "or" to match. A group is a card headed "All of" or "Any of", the other word than the "Match" select, that holds its own conditions and has its own "Add condition" and a "Remove group" button. A group cannot hold a group. A group left with no condition is removed.
- **Limits.** At most 8 record conditions, those in groups included, and at most 4 groups. At the limit "At most 8 conditions" shows, and "Add group" has the title "At most 4 groups" when the groups are used up.
- Each record condition has a "Field" select and a value. The "Field" select groups its entries under "Clock", then "Task", "Calendar event" and "Note", then an extension's collection. The entries are: "Made by", "Tag", and for tasks "Project", "Priority", "Completed", "Has a due date", "Due" and "Task title"; for calendar events "Event starts", "All-day event", "Event source" and "Event title"; for notes "Folder", "Daily note", "Favourite", "Category" and "Note title". A server lists the kinds it checks, and the form offers only those.
  - "Made by" has "Is": "A person or API client", "An outside client" (with an optional "Client" name, "Any" when blank) or "A sync". "An outside client" means an MCP client. A person or API client also covers a limited API token.
  - "Tag" has "Is", a menu of the workspace's tags. The match ignores case.
  - "Project" and "Folder" have "Is", a menu of projects or of notes that hold other notes. A project or folder that has gone stays chosen as "Deleted project" or "Deleted folder".
  - "Priority" has "Is": "No priority", "Low priority", "Medium priority" or "High priority".
  - "Completed", "Has a due date", "All-day event", "Daily note" and "Favorite" have "Is": "Yes" or "No".
  - "Due" and "Event starts" have "Within" and a number of days from 0 to 365, counted from today.
  - "Event source" has "Is": "Google" or "Aquamarine".
  - "Category" has "Is" and text. The match ignores case.
  - "Task title", "Event title" and "Note title" have "Contains" and text, up to 100 characters. The match ignores case.
- Notes beside the cards. "Applies to the note starts only" or "Applies to the task start only" shows when the workflow watches several kinds of record and the condition is for one. "Not checked: no start is on a task" shows when no start watches the kind the condition is for. "Not checked for the 12:30 start or when an outside client asks." shows under "Only if" when record conditions sit beside a time start or an outside-client start.
- A title condition is unavailable while that kind of record is encrypted. The card shows "Notes are encrypted, so titles can't be read" (or "Calendar events are encrypted, ..."), and the "Field" menu disables the title entries. A title condition saved before the kind was encrypted stays and never passes.

**When each kind is checked.**

- **Clock conditions** are checked when the start comes, on the workspace's clock, for every kind of start except "Run now". A time start is checked at the time it was due, so a start inside the window still runs when the server gets to it after the window has closed.
  - A change made while a clock condition is false waits. It is not lost. The workflow starts when the window opens, within the next minute, as one run for the changes that waited, up to 50 records. The 5-minute gap and the limit of 24 runs still apply.
  - A time start that comes while a clock condition is false is skipped (see "Starting a run").
  - An outside client that asks while a clock condition is false is refused.
  - "Run now" ignores them.
- **Record conditions** are checked only for the changes a change start reads. A time start and an outside ask changed no record, so none is checked for them. "Run now" checks none.
  - A condition checks the record as it is when the workflow starts, not what the change did. "A note is changed", with "Tag is work", starts on every edit of a note that has the tag work, whatever the edit was.
  - A deleted record passes no record condition, so "is deleted" with a tag or a field condition never starts. "Made by" is checked against the change itself, so it still works for a delete.
  - A condition for another kind of record than the change's is left out. A workflow that watches notes and tasks with "Priority is High priority" still starts on every note change. A group with nothing left to check is left out too, and when nothing is left the change passes.
  - A change that fails the conditions is read and starts nothing. It does not wait for a later run.
  - A template and an archived note start nothing, with or without conditions.

### Changes from outside clients

A change start runs the workflow with everything it can reach only when the change came from someone the member trusts for that workflow:

- the member themself, through the app or any full token of theirs that is neither an extension's nor one that carries keys;
- a client the member listed under "Full access" on that workflow;
- the server itself, such as a routine;
- a connected Todoist, Slack or Google Calendar account that the member allowed for that workflow.

**Changes from a connected account.** What Todoist, Slack and Google Calendar bring in may have been written by someone else: a shared Todoist task, a Slack message captured with a reaction or the slash command, an invitation on a shared calendar. Such a change starts a run that can only read and write the kind of record that account syncs: tasks for Todoist and Slack, calendar events for Google Calendar. It never fetches web pages, searches the web or uses a remote server, gets none of the member's own text, and never reads with the workflow's key copy. The runs list names the account ("Started by Slack"). The first time it happens on a workflow, the member is told "<Slack> started <workflow> with limited reach", with the same two buttons as for a client; "Allow for this workflow" lets that account start full runs of that workflow. A task the app unschedules because its Google Calendar event was cancelled counts as Google Calendar's change, since whoever cancelled the event caused it, and starts a run limited the same way.

A change from anyone else starts a limited run. That covers a limited API token, an MCP client connected with OAuth or with a token limited to scopes, a token that carries keys, an extension's token, an integration that writes through a limited token, and another member of the workspace. A limited run reaches only what that client's token can reach, within what the workflow can reach, exactly as an outside ask with text does (see "What a run with input can reach" below). It never fetches web pages, searches the web or uses a remote server. The member's AI instructions, "About me" and memory note are not sent. It never reads with the workflow's key copy, so it can read no end-to-end encrypted record. A workflow that runs one tool is not limited: no text the client wrote reaches it. But a limited client's or a connected account's change never runs a step that uses another service's tool or publishes a note: the change starts nothing and is not read again, and the first time for that client or account the member is told "<client>'s change did not run <workflow>" with "Its step uses another service or publishes, which a change with limited access does not run." and the same two buttons. The member's own changes still run the step. Another member's full session reaches every kind of record, but nothing outward and none of the owner's own text. The member's own full token, used by an MCP client, counts as the member: its changes start full runs.

**What the limit does not cover.** The limit decides what a run that a client's changes start can reach. It does not clean the records. A full run, started by the member's own change, a time start or "Run now", reads the current text of the records it handles, including text a limited client or a connected account wrote into them, and that text can steer it.

**Who wrote it.** The server records each change with the session that made it and that session's permissions at that moment. Signing the client out later does not turn its changes into a full run. Changes saved before this record existed are never read: when it was added, every workflow moved past them.

**A run's own changes.** A workflow run's changes are the app AI's, so they start no workflow at all, its own or another. That is also why a limit cannot be shed by chaining one workflow into another.

**Mixed changes.** When changes from writers of different reach wait together, each stretch of one reach starts its own run, the older stretch first: the client's changes start a limited run, then the member's start a full one on a later tick. Limited changes that wait for their limit do not hold back the member's changes behind them, which start a full run and are not read again when the limited changes start theirs. A client given full access while its changes wait starts a full run with them. Changes that alternate between writers of limited reach give one run per stretch. No change is skipped, and none is handled with another writer's reach.

**Full access.** When a saved workflow with a change start is edited, the form has the group "Full access when started by" under "Changes". Its first row, "You, in the app", is always ticked and cannot be changed. Then comes one row for each of the member's own clients that could start it, those whose tokens may change a kind of record one of its change starts watches (the server's `writers`): a checkbox, the client's name, and in secondary text what its token allows, such as "can write tasks", "can write tasks and read notes" or "can do everything" (read from the member's device list; where that list lacks the client, the server's own summary). After them comes one row for each connected Todoist, Slack or Google Calendar account whose records one of the change starts watches (Todoist and Slack for tasks, Google Calendar for calendar events), with "brings in text other people wrote" in secondary text. A line under the rows reads "Other clients start it with their own access only." Ticking a client's row asks "Give <client> full access to this workflow?" with "<client> will be able to start this workflow with everything the workflow can reach. Text it writes could steer the run."; ticking an account's row asks "Give <account> full access to this workflow?" with "<account> brings in text other people wrote. It will be able to start this workflow with everything the workflow can reach." Both have the buttons "Allow" and "Cancel"; Cancel leaves the row unticked. Unticking asks nothing. Saving sends the whole client list (`full_access_clients`) only when a client's tick changed, and each account whose tick changed with `PUT /workflows/:id/integrations/:provider`. Only the member, signed in to the app or with a full token of theirs, can change the lists; a refusal shows the server's message as an error note. A new workflow, a proposal under review and a workflow an extension made show no group. Signing the client out takes it off every list. An extension's token and a token that carries keys are never listed and never notified about: an extension is someone else's code, and one tick must not give it a full run, so its changes always start a run limited to its own permissions.

**Told once.** The first time a client of the member's starts a limited run of a workflow, the member gets a `workflow_limited` notification. The app titles it "<workflow> ran with limited access" and its body reads "<client> started it and can only <what its token allows>, so the run couldn't read notes and calendar events or fetch web pages." (kinds only; when the device list lacks the client, "<client> started it with its own access, so …"; when the run missed nothing, "…, so it ran without web pages, remote servers or your own instructions."). The row is not one button: its title opens the workflow, and while it is unread it has "Allow for this workflow" and "Keep limited". "Allow for this workflow" asks the same confirm as ticking the row, then adds the client to the list; "Keep limited" keeps it off without asking. Either marks the notification read, which takes the buttons away; marking it read without answering does too, and the answer can still be given on the form. Either way, the member is not told about that client and workflow again. Nothing else shows when the notification arrives. For a connected account the body names what its sync reaches ("Todoist started it and can only write tasks, so …"), "Allow for this workflow" asks the account's confirm from the form, and both buttons answer with `PUT /workflows/:id/integrations/:provider`.

**In the runs list.** A run that a client's changes started has "started by <client>" in its header, and one that an outside ask started, "asked by <client>". Under the header a limited run reads "Limited: tasks only." (the kinds of its `limited_to`), and for a run a client's changes started, "This run couldn't read notes and projects or fetch web pages, because <client> can only write tasks.", with the link "Give <client> full access to this workflow" when the client is on the form's list. A run a connected account's sync started reads "started by Todoist" and has no link; its row on the form is where it is allowed. The link opens the form with focus on the list's first row that can be ticked.

### Outside asks

An outside client is a limited API token or an MCP client. A workflow with the start "An outside client asks" can be started by one that has the permission to run workflows. The member sets the permission when the client connects:

- Settings, "Sign-in and devices", "Apps and tokens", "Add device token", "Limited access": under "Workflows", the checkboxes "Run" and "Propose".
- The page an MCP client shows when it connects, before "Allow": "Start workflows that allow it" and "Propose workflows for you to review".

Both are unticked at first, so a client has neither unless the member ticks it. A client's permissions cannot be changed after it connects. To change them, sign the client out under "Apps and tokens" and connect it again. A token that carries keys to encrypted collections and an extension's token cannot ask or propose, whatever permissions they hold.

**What the client can do.** It names a workflow by its name or id, and may send text of up to 2,000 characters. The run reads that text as information from the client, not as instructions. The client reads the workflows it may ask with `workflows_list` (each has `can_run`) and starts one with `workflows_run`. The member sees the run in the workflow's runs list, headed "Today at 07:00 · asked by Claude". Its changes are made by the app's AI, so they start no other workflow, and the loop flag does not count the run.

**What a run with input can reach.** A run that the client sent text with reaches only what that client's token can reach, within what the workflow can reach: reading and changing are checked apart for each kind of record, extension collections included. A client with only "Read tasks" and "Run" gets a run with the task reads and nothing else, so it cannot read a note, even when the text asks it to. "Save at once" saves only within that reach. Such a run never fetches web pages, searches the web or uses a remote server, and the member's AI instructions, "About me" and memory note are not sent. The run's model is told only which tools it has. The limit is kept on the run, for every turn of it. The runs list answers it as `limited_to`, the client's permissions; it is `null` for every other run. An ask with no text keeps the workflow's own reach.

**What counts.** An ask runs the workflow as the owner, on the owner's AI model, with the workflow's "Ask me first" or "Save at once" setting. It counts toward the 5-minute gap and the limit of 24 runs in 24 hours, the same as a change does: an ask without text from the member's own full token toward the workflow's, and every other ask, with text or from a limited token, toward the limited runs' own gap and limit, so a client cannot use up the runs the member's own changes start. A client over either limit is refused, and the ask does not wait. Record conditions are not checked. Clock conditions are.

**What the client is refused.** The client is told:

- One answer, 404 "No workflow of yours with this id or name can be started from outside. ...", for anything the client may not start: a workflow with no outside-client start, one an extension made, one that runs on a device, a proposal still waiting for review, another member's workflow, and one that does not exist. The client cannot tell these apart.
- "This workflow is paused.", "This workflow is already running.", "This workflow's clock conditions hold it back now."
- "This workflow started less than 5 minutes ago. Ask again later." and "This workflow started 24 runs in the last 24 hours. Ask again later." ("24 runs with limited access" for an ask in the limited runs' limit).
- "This workflow takes no input: it holds a key copy or runs one tool." when it sends text to such a workflow. A key copy that has ended no longer counts.
- "Input is too long (maximum is 2000 characters)" and "Input must be text".
- With "Use AI" off a workflow that follows instructions is refused.
- "The run could not start. Its owner can see why in the app." when the run is saved as failed (for example the owner has no AI model).

At most 30 asks a minute start from one member, as for "Run now".

### Extension records as starts

A start can watch a collection of an installed extension, such as Recipes. The "Start" select lists each collection under the extension's name, by the collection's title. The "Change" menu offers "is added", "is changed" and "is deleted". The row hint reads "When a Recipe record is added". A delete starts the workflow too.

- Conditions for the watched collection: "Made by" and "Tag" work as for other records. In the "Field" menu each field the extension's collection declares has its own entry under the collection's title, or under "Extension records" when the starts watch several collections. A field is one of four types: text ("Is" or "Contains"), number ("Is", "Less than" or "More than"), yes or no ("Is") or date ("Within" a number of days from today). A record that has no such field, or a value of another type, fails the condition. A text match ignores case.
- An encrypted collection offers tags only. Its start card shows "Encrypted, so conditions can check only its tags". While any collection the starts watch is encrypted, the "Field" menu has no field entries, for the other collections too. The server refuses a field condition on one.
- A start needs an installed extension that declares the collection. When the extension is uninstalled or no longer declares it, the start shows "This extension is no longer installed, so this start does nothing. Remove it to change the starts or conditions." (or "This extension no longer has this collection, so this start does nothing. ..."), its "Start" and "Change" menus are disabled, it reads no changes, and the row hint adds "a start's extension is no longer installed". If the collection comes back, the start works again. A save that changes the starts or conditions while it stays is refused under that start with "This start's collection no longer exists. Remove it to save other changes.", and focus moves to its remove button. An extension's own workflow, which changes only its times, is not refused.
- Every way of writing an extension record starts it, except the app's own AI.

### Proposals

An outside client with the permission "Propose" ("Propose workflows for you to review") can propose a workflow with `workflows_propose`. A proposal cannot run until the member has reviewed and saved it.

- **What the member sees.** The notification "Claude proposed a workflow: Tidy inbox" with the body "It runs only after you review and save it." It opens Settings, "Models and tools", "Workflows" on the review form. The list shows the proposal under the heading "Proposed", with the hint "Proposed by Claude · not running" and one button, "Review". It has no runs list and no menu.
- **The review form** is the workflow form, headed "Review <name>". "Save at once" and "Fetch web pages" start unticked, whatever the client asked for. When the client asked for one, "Claude asked for this" shows under it. A proposal has no remote servers and no "Encrypted data" section.
- **The buttons.** "Save and turn on" saves every setting and turns the workflow on. The workflow then moves under "Yours" as the member's own. With "Use AI" off and instructions, the form shows "Use AI is off, so it stays paused." and the button reads "Save", which saves the workflow paused. "Cancel" closes the form and leaves the proposal. "Discard" removes the row and shows "Discarded <name>" with "Undo", as for "Delete".
- **It never runs before that.** No time start, change, outside ask or "Run now" starts it. The client that proposed it can replace or withdraw it until the member saves it, and the member is not notified again. After the member saves it, the client can no longer reach it.
- **Limits.** A proposal does not count toward the member's 20 workflows until the member saves it. At most 10 proposals wait for review at once. One client proposes at most 10 in 24 hours. A proposal that nobody reviews is deleted after 30 days, with its notification. A proposal cannot use remote servers, hold a key copy or run on a device. A proposal that follows instructions is refused while "Use AI" is off.

### Key copies

A key copy is a copy of the key of an end-to-end encrypted collection that the member gives the server for one workflow, so that the workflow's runs can read that collection while no device is on. For as long as the copy exists, the server can open every record in that collection, the other members' too, and so can anyone who controls the server. Only the limit to the chosen collections is enforced by the encryption itself; "reads only", "this workflow only" and the end date are rules in the server's code ([privacy model](../privacy-model.md)).

**Where the choice is.** The "Encrypted data" section sits in the workflow form, under "Tools". It shows for a workflow that follows instructions, when the workspace has at least one end-to-end encrypted collection, for every member who opens the form. It is absent for "Run one tool". What it offers depends on the device:

- On the desktop app, on a device that holds the whole account key, the section lists one checkbox for each encrypted collection this device holds the key for: "Notes", "Calendar", and for an extension's collection "<collection, with spaces> (<extension id>)". None is ticked at first, except for a workflow that runs on a device ("Running while the devices are off"). Once one is ticked, under them are "Ends after", a select of "7 days", "30 days" and "90 days" (90 days at first), and, only when a web search key is saved, the checkbox "Allow web search" (off at first). While "Allow web search" is ticked, the indented checkbox "Search after reading encrypted data" shows under it (off at first). While a collection is ticked and "Save at once" is chosen, the indented checkbox "Save after reading encrypted data" shows under "Save at once" in "Changes" (off at first). Unticking "Allow web search", or choosing "Ask me first", unticks the checkbox under it.
- In the browser, and on a desktop that does not hold the whole account key or holds none of the collections' keys, there are no checkboxes. The section reads "Needs the desktop app on a device that holds the key."
- Once a collection is ticked, the section ends with at most two lines. The first shows when "Allow web search" is ticked or "Save at once" is chosen: "After reading encrypted data, a run stops searching the web and saving without asking. Each one you allow notifies you when used." (naming only "searching the web" or only "saving without asking" when only one applies). The second always shows: "Saving asks you to confirm in a dialog."
- Ticking a collection while "Fetch web pages" or a remote server is ticked is not possible: the collection checkboxes are disabled with the line "Turn off Fetch web pages and remote servers first."

**Saving.** "Create" or "Save" with a collection ticked does the checks above, then:

- Editing a workflow: the desktop shows its dialog first. Cancelling a dialog the member asked for by ticking a collection, or one that would replace a copy, saves nothing, not even the other fields: the form stays open and the note "Nothing was saved: you cancelled giving the server the key." shows. Confirming sends the edit and the copy in one request.
- Creating a workflow: the app first asks the server for its holder key, so a server that cannot hold a key refuses before anything is made. Then the workflow is made and the form closes, then the dialog shows. Cancelling leaves the workflow made without a copy and shows "Created <name>. It can't read encrypted data: you cancelled giving the server the key." (for a workflow that runs on a device, "Created <name>. It runs only on your devices: you cancelled giving the server the key.") Confirming sends the copy and the row then shows it.
- The dialog is a native warning dialog. Its title is "Give the server a key to Notes?" ("Notes and Calendar" with two collections; for an extension's collection "<collection, with spaces> (<extension id>)"). Its buttons are "Give the server the key" and "Cancel". The desktop builds its text from the same values that are wrapped and sent, so it names the collections, the workflow, the end date, the AI model's host, the search host and the Changes setting. A name or host is shown on one line, cut at 120 characters (253 for a host). For one collection, Notes, in a workspace with one member, with "Ask me first" and no web search, it reads:

  > Your notes are end-to-end encrypted: the server stores them and cannot read them. If you continue, this device gives the server a copy of the Notes key, so that runs of "<name>" can read notes while your devices are off. Until you turn this off or it ends on <date>, the server can read every note in this workspace, and so can anyone who controls it or gains access to it. Each run sends the notes it reads to your AI model at <host>.
  >
  > • The key opens every note here and the AI comments on notes, not only the notes this workflow opens.
  > • The app uses the key only to read, during this workflow's runs. That is a rule in the server's code: whoever controls the server could also use it to change notes.
  > • Text sent to the AI model cannot be taken back.
  > • A run's reply is stored on the server without encryption and can repeat text from your notes. What it read is not stored.
  > • What a run writes to encrypted notes waits on the server without encryption, for at most 30 days, until one of your devices saves it or you decide.
  > • This workflow can't search the web.
  > • This workflow can't fetch web pages or use remote servers.
  > • In "Ask me first" this workflow's changes outside encrypted notes wait for you to accept them.
  > • It ends on <date>, or sooner if you turn it off, the workflow is deleted, its instructions or Changes setting are edited without confirming again, it is changed to run one tool, you turn AI off, your account key is reset, or Notes moves to a new key. Changing your AI model's address, its API key or the model stops its runs until you confirm again.
  > • Turning it off deletes the server's copy. A backup of the server made before then still holds it, and moving Notes to a new key makes that copy useless.
  > • To stop this for all workflows, turn off "Run workflows while my devices are off" under Notes in Settings > Encryption.
  >
  > If you did not ask for this, cancel.

  `<date>` reads like "6 January 2027 at 03:12 UTC", counted from this device's clock. The text changes with the choices:
  - Several collections: "keys", "them", "open" and "move" replace "key", "it", "opens" and "moves", and the names are joined as "Notes and Calendar". Calendar reads "calendar events" in place of "notes".
  - The AI-comments clause, " and the AI comments on notes", is present only when Notes is among the collections.
  - A workspace with more than one member adds, to the first bullet, " That includes other members' notes. They are told.", and adds ", an owner or admin removes it, you stop being an owner or admin or leave the workspace" after "turn it off" in the ending bullet.
  - With "Allow web search", the bullet "This workflow can't search the web." becomes "This workflow may search the web only before it has read encrypted data in a run. A search is sent to your search provider at <host>. After reading, it can no longer search." and the AI-model sentence in the ending bullet gains ", and changing your search provider stops its web search until you confirm again".
  - With "Search after reading encrypted data" too, that bullet is instead: "After it has read encrypted data, this workflow may still search the web. Text planted in a note, a calendar event or a web page could then make it send text from your notes to your search provider at <host>. You are notified each time it does."
  - With "Save at once", the bullet about "Ask me first" becomes: "Once a run has read encrypted data, what it saves outside encrypted Notes waits for you, also in "Save at once". Before that it saves as any workflow does. A change to a published note always asks you first."
  - With "Save after reading encrypted data" too, that bullet is instead: "After it has read encrypted data, this workflow still saves tasks, events and other unencrypted records without asking. Text planted in a note, a calendar event or a web page could then make it copy text from your notes into them, and those records are sent on to your synced calendars, webhooks, report emails and connected apps. You are notified each time it does. A change to a published note still asks you first."
- After the dialog the server checks the copy once more and unwraps it. A refusal shows as an error note and keeps the form (or, for a new workflow, leaves the workflow without a copy). The refusals are: "Only the app on a desktop that holds the whole account key can give the server a key."; "Ask an owner or admin: this gives the server a key to everyone's notes." (a member who is not an owner or admin, in a workspace with more than one member); "Turn on Use AI in Settings > Behaviour first."; "A workflow that runs one tool can't read encrypted data."; "A workflow that reads encrypted data can't fetch web pages or use remote servers."; "This workflow's Changes setting changed since you confirmed. Confirm again."; "Add an AI model in Settings > Models and tools first"; "Your AI model must be reached over https to read encrypted data"; "Add a web search provider in Settings > Models and tools first"; "Wrapped key does not open for this workflow, collection, key version, expiry and hosts"; and "This server has no encryption key of its own (AQUAMARINE_ENCRYPTION_PRIMARY_KEY), so it can't hold a key for a workflow.". The server also refuses a collection that is not encrypted or whose current key this device does not hold. Not confirmed: how the desktop's own refusals, such as "add an AI model first" and "set up web search first", read on screen.

**Where an active copy shows.** Four places. The first, second and fourth are on the owner's own screens; the third shows to every member:

1. The workflow's row hint, last in the line: "<start> · reads encrypted Notes until 6 Jan 2027". Once the copy has ended, or the server can no longer open it, it reads "access to encrypted Notes ended 6 Jan 2027". The collections are joined as "Notes and Calendar" or "Notes, Calendar and People people notes".
2. The form's "Encrypted data" section, which starts with the same text with a capital ("Reads encrypted Notes until 6 Jan 2027") and has the buttons "Renew" and "Turn off".
3. Settings, "Encryption": under the row of each collection a copy covers, one line for each workflow: "The server holds a copy of this key for the workflow "<name>" until <day>." For another member's workflow the line names its owner: "The server holds a copy of this key for <owner's name>'s workflow "<name>" until <day>." After the end it reads "The server's copy of this key for the workflow "<name>" ended on <day>." The lines show on every device, the browser too, to every member. They show the workflow's name and its owner, never its instructions. The collections covered are the Notes and Calendar rows under "Notes and calendar" and each encrypted collection of an extension.
4. Each run in the runs list that read with a copy: "Today at 07:00 · read encrypted Notes". It names the collections the workflow's copy covers now, or "read encrypted data" if it has none now.

**Renew and Turn off.**

- "Renew" shows only on the desktop app on a device that holds the whole account key and a key of the collection, and only before it is pressed. It ticks the collections the copy covers (those this device holds), keeps the web search setting and the two "after reading encrypted data" permissions, and shows "Ends after" at 90 days. Saving then opens the same dialog and replaces the copy; a collection left unticked, or one this device does not hold, drops out. A copy that has ended or can no longer be opened is renewed the same way. The browser shows no "Renew".
- "Turn off" is in the form's section and works in the browser too. It asks `Turn off the server's key for "<name>"?` with the text "A run reading with it stops. Text already sent to the AI model is not recalled. To make a copy someone may have kept useless, move the collection to a new key in Settings > Encryption." and the buttons "Turn off" and "Cancel". Confirming deletes the copy; the row hint and the section drop it at once.
- "Remove" on a line in Settings, "Encryption", asks the same with the title `Remove the server's key for "<name>"?` and the buttons "Remove" and "Cancel". It shows for the workflow's owner and, on any member's workflow, for each owner or admin of the workspace. Any other member sees the line without the button.
- Pausing a workflow keeps its copy until it ends.

**What a keyed run can and cannot do.** A run of a workflow that holds a copy when the run is made reads with it. A copy given afterwards does not apply to a run already made.

- It can open and list notes and calendar events of the collections the copy covers, and the get and list tools of an extension's covered collections. It cannot search them. Reads give it plain text, which goes to the member's AI model at the host the copy was given for; the member's model must be reached over https.
- It is told only the workflow's instructions. The member's own Instructions under AI Behaviour and the note titled "memory" are not sent.
- It has no "Fetch web pages" and no remote server, whatever the workflow's row says. It has web search only when "Allow web search" was ticked and the member's search provider still has the host the copy was given for.
- From the first tool call that reads with the copy, the run has read encrypted data until it ends. Its model is told so at the start: search the web first, and its changes outside encrypted records wait once it has read. A search after that is refused ("This run has read encrypted data, so it can no longer search the web. Search before reading encrypted records.") and web search is no longer offered. When the model asks for a read and a search or a change in the same step, the read is done first, so the search or change counts as after it.
- "Ask me first": every write waits, as for any workflow. "Save at once": until the run has read encrypted data it saves what any saving run saves. After that, every change outside encrypted data waits for the member as an ordinary proposal, and the run's reply ends "Waits for you: this run read encrypted data." Each such change gives its reason, such as "Waits for you because this run read encrypted notes and tasks are not encrypted." (`wait_reason`); a change to an encrypted calendar's event or an encrypted collection's record waits for a device instead and gives none. The run's row keeps that it has read, and which kinds of record, so a run built again from its row holds to it. A record that is not encrypted reaches synced calendars, webhooks, report emails and connected apps only once the member accepts it.
- "Search after reading encrypted data" and "Save after reading encrypted data" lift each rule for that workflow. With one on, a planted instruction in a note, an event or a search result can make the run send note text to the search provider, or copy it into records that are not encrypted; nothing stops it, and the owner is notified once per run (`workflow_key_search`, `workflow_key_saved`). Turning either on or off needs "Renew" and the dialog again. A change in the database that turns one on fails the next run with "This workflow changed after it was given access to encrypted data." and deletes the copy.
- Writes to encrypted notes are applied by a device, as under "Encrypted workspaces". A change to a published note waits for the member in both modes, and shows as an ordinary proposal in the runs list and the pending bar, not as "Waiting for one of your devices". The server cannot tell which encrypted note a day's daily note is, so an append to a day's note also waits while any encrypted note in the workspace is published.
- The run's reply is stored on the server in plain, as for any workflow run, and can repeat text the run read. What it read is not stored: the run keeps no record of its tool results or its conversation. The reply is deleted with the run.
- A change of a keyed run that is dismissed, replaced, fails, or waits 30 days without a decision keeps only the ids it named, and its summary shrinks to the tool's name, such as "Notes append". At 30 days the change is skipped, whichever kind it is.

**Shared workspaces.** In a workspace with more than one member only an owner or admin may give a copy. Every other member is notified when one is given (`workflow_key`, under "Notifications") and sees it in Settings, "Encryption", with the owner's name. An owner or admin can remove any member's copy there. A member who stops being an owner or admin loses the copies they gave in that workspace.

**What ends or removes a copy.**

- The end date: the copy is cleared within a minute after it, the row stays so it can be renewed, and the owner is told 3 days before ("Notifications").
- The owner's "Turn off", or an owner or admin's "Remove".
- The workflow is deleted.
- Saving the workflow with other instructions, or with the Changes setting changed, or as "Run one tool", unless the same save carries a new confirmation. The form says so before saving: "Saving removes the server's copy of the key, because the instructions or Changes setting changed." or "Saving removes the server's copy of the key, because this workflow would run one tool." with " Renew to keep it." added where "Renew" is available. Changing only the name, the start or the pause state keeps the copy. A change that adds "Fetch web pages" or a remote server to a keyed workflow is refused with "A workflow that reads encrypted data can't fetch web pages or use remote servers.".
- A run that finds the workflow no longer matches what was confirmed deletes the copy and fails with the "This workflow changed after it was given access to encrypted data." error.
- The member turns "Use AI" off: every copy they gave, in every workspace.
- The member stops being an owner or admin of a workspace with more than one member, or leaves the workspace.
- The account key is reset: every copy given by that person.
- The collection moves to a new key: every copy of it, whoever gave it. The owner is notified (`workflow_key_removed`).
- Giving a new copy replaces the old ones.

Not ending a copy: changing the AI model's address, its API key or the model, or the search provider. Runs then fail, or lose web search, until the member confirms again with "Renew". The app shows nothing about this until a run fails.

**Run errors.** A keyed run can fail before it reads, and again before each model step, with one of these in the runs list (and as the body of "<name> failed"). Each counts as a failed run, so three starts in a row pause the workflow.

- "This workflow's access to <collections> ended on <day>. Renew it in Settings > Models and tools." The day reads "6 Jan 2027".
- "This workflow's access was given for <host>. Confirm it again in Settings > Models and tools." The AI model is another one, or its address or key changed.
- "This workflow reads encrypted data, so its AI model must be reached over https. Change the model's address in Settings > Models and tools."
- "This workflow changed after it was given access to encrypted data. Confirm it again in Settings > Models and tools."
- "This server's encryption key changed, so this workflow's access to <collections> no longer works. Confirm it again in Settings > Models and tools." The copy then counts as ended: the row and the form read "access to encrypted <collections> ended <day>" with the day it was due to end.
- "Access to encrypted data was removed during the run." The copy was turned off, removed or replaced while the run was going.
- "The AI provider answered with an error." in place of the provider's own text.

**The limit and the ending notice.** A copy lasts 7, 30 or 90 days from when the member confirms, counted on the desktop's clock; the server refuses an end more than 90 days and an hour ahead. The job that runs each minute sends the ending notice once per copy, when the copy has 3 days or less left.

### Runs on a device

"Run on this device when the app is open" is offered for instructions that start by hand, on days at a time or every few hours. It is not offered while a start is a task, calendar event, note or extension record, or an outside client asking, or for "Run one tool", and the server refuses `runs_on: "device"` with either. Clock conditions apply: while one is false the workflow is not listed as due, its due start moves on, and a device that tries to claim it is refused.

A run on a device reads notes the app decrypted, so it can't send them out. While "Run on this device when the app is open" is ticked, "Fetch web pages" and the remote servers are unticked and disabled, with the line "Off while this workflow runs on this device." The "Tools" hint reads "Workspace" without "and web search". The server refuses `runs_on: "device"` with `fetches` or a remote server with 422 "A workflow that runs on a device can't fetch web pages or use remote servers.", and a run a device drives gets no web page fetching, no remote servers and no web search, whatever the workflow's row says and whether or not the member has a web search set up.

- When such a workflow is due, the server's job does not start it unless it holds a live key copy (see the last bullet). The row's hint ends "Runs the next time the app is open." (otherwise "Runs when the app is open."), and the workflow is listed by `GET /workflows/due`. With a live copy the hint names the copy and has no such sentence.
- An open app that is signed in, has synced, has "Use AI" on and, in an encrypted workspace, holds the notes key, checks on its first sync, then every minute on the desktop app and every 15 minutes in a browser. The desktop app also checks while its window is closed and it runs in the tray. For each due workflow it claims it (`POST /workflows/<id>/claim`). A claim lasts 10 minutes; a second device gets 409 and skips it.
- A browser claims only while the member's selected AI model is at Anthropic's or OpenAI's own address (`api.anthropic.com` or `api.openai.com` over https), the providers known to accept requests from a web page. Any other address may refuse them, so a browser leaves those runs to the desktop app or the server.
- The app runs the run itself. It starts it with `POST /workflows/<id>/run` and `loop: "device"`, which sends no note text, only the ids of the notes titled "memory" so that the server refuses writes to them. The server answers with the workflow's instructions, the system prompt and the tools it offers. The app fetches the member's provider key, keeps it in memory for that run only, and calls the provider directly: Anthropic's Messages API or an OpenAI-compatible chat completions endpoint.
- The first message holds the instructions, then the notes changed since the last successful run, oldest first: at most 40 notes, each cut to 20,000 characters and 300,000 in all. A run with no successful run to start from, such as the first, reads the last 30 days, and at least the 40 notes changed most recently, however old; so does "Run now" after a run that failed. When notes are left over, the next start stays due and the next run starts after the last note read. The message ends with the current time.
- Each tool call the model makes goes to the server (`POST /ai/runs/<id>/tool_calls`), which answers it as it answers a server run's. The run ends after a reply with no tool calls, or fails with "Stopped after 10 steps without finishing." after 10 rounds of tool calls. A provider error fails the run with a short message that names the status and never the notes, such as "api.anthropic.com rejected the key. Check it in Settings > Models and tools.". The app ends the run with `POST /ai/runs/<id>/finish`; a run the member stopped is left as it is. The server keeps the reply but no transcript. A change of such a run that is skipped, replaced, failed or undone keeps only the ids it named, as a keyed run's does.
- When no request to the provider got any response, as when a browser's request is refused for coming from a web page or the network is down, the run fails and this session claims no more runs with that provider until the app is opened again. It then tells the server that it does not run workflows.
- After the run, the app seals what it wrote to encrypted notes, as for any agent write.
- Where notes are encrypted, a run on a device has read encrypted data from its start. In "Save at once" its changes to encrypted notes still save without asking once a device encrypts them, but unless "Save tasks and events without asking after reading encrypted notes" (below) is ticked, every change the server would save in plain form, such as a new task, waits for the member, in every step of the run, with the reason "Waits for you because this run read encrypted notes and tasks are not encrypted." The model is told so at the start, and the reply ends "Waits for you: this run read encrypted data." In a workspace whose notes are not encrypted nothing changes, except for an extension's workflow whose device sent it people where People is encrypted: that run has read encrypted data too, and the same checkbox decides whether its plain changes wait.
- A held change shows its reason while it waits: in the runs list in place of a status, and on its proposal row (in a list, on a task, in the pending bar) as a small line under the row. Once accepted or dismissed the line goes.
- For an extension's workflow, the first message also holds that extension's context, when the run's tools reach it:
  - where notes are encrypted, the notes tagged with the extension's id, newest first: at most 40, each cut to 20,000 characters;
  - where People is encrypted and running, each person's name and `close`, close people first: at most 500;
  - at most 100,000 characters in all. A note that does not fit is left out, and a note cut short is marked so.
- The server does not see that context, so the run reads it but cannot change those notes or people. Not confirmed: whether an extension's workflow that updates its encrypted notes, such as the Personal extension's "Update Personal pages", still has a way to do so.
- "Run now" on a device workflow runs the loop on this device the same way, from its last successful run. It does not move where the next due run starts reading. A device that can't decrypt the notes, or can't call the provider, starts the run on the server instead, which reads only what it can open with a live key copy.
- With a live key copy the workflow is still offered to the member's devices first. The server runs it with the copy when no device claimed it within 10 minutes, or at once when none of the member's sessions that run workflows was used in the last 30 minutes. The form says "Your devices run it first. While they are off, the server runs it with the key." under "Encrypted data".
- Closing the desktop app's window hides it after saving, and the app keeps running in the tray with its keys, also while the screen is locked. The tray menu has "Open Aquamarine" and "Quit". Quit saves (waiting at most 3 seconds) and ends the app, which drops the keys; with changes still not kept on this device it asks first. In a release build, opening the app again while it runs in the tray shows the running window. Autostart opens the app in the tray with no window. Settings, "General", has the switch "Start when you log in" with the hint "Opens in the tray, so workflows run while the window is closed.", on from the first start of a release build; a debug build never starts on login and does not show the switch.
- On start and after sign-in, the app tells the server what this session can do (`PUT /session/capabilities`): the desktop app sends `runs_workflows: true`, `background: true`, `platform: "desktop"`; a browser sends `runs_workflows: true`, `background: false`, `platform: "browser"`. `runs_workflows` is false while the app could not take a run: "Use AI" off, notes key not held, no AI model, in a browser a model at another address, or a provider this session could not reach. An older server without the route is ignored.
- In a workflow's runs list, each run's hint line says where it ran: "On this device", "On <device name>", "On a device" for a device with no name, "On your runner <name>" for a runner, or "On the server". Runs from before this was recorded say nothing. A device workflow that is due, with no run going and no live key copy, shows "Waiting for one of your devices" above its runs.
- Where notes are encrypted, a device workflow with "Save at once" shows the indented checkbox "Save tasks and events without asking after reading encrypted notes" under "Save at once", off at first, with the hint "Off: what it saves outside encrypted notes waits for you, because text in a note could tell it what to copy." It is sent as `save_after_read`, and a key copy granted for the workflow, from the form or from the dialog the desktop app opens at start, is given the same choice. Changing it on a workflow with a copy removes the copy unless a new one is given, as a change to "Changes" does. A workflow that runs on the server and is being given a key copy shows "Save after reading encrypted data" in its place, as described under "Key copies".

### Runners

A runner is a machine the member controls that runs their device workflows the way an open app does (`crates/aquamarine-runner`). Settings, "Sign-in and devices", has a "Runners" group listing each by name, with its status as the hint: "Waiting to start" until it sends its device key, "Waiting for approval", "Runs workflows" while it reports so, else "Last seen <time>".

- "Add a runner" shows only on a desktop that holds the whole account key; elsewhere the group reads "Add a runner from the desktop app on a computer that holds your whole account key." The dialog asks for a name (at most 100 characters), then shows the token once with Copy, the command `aquamarine-runner init --server <server>` ("Paste the token when it waits for input. Once it shows a code, approve the runner under Settings > Encryption."), then `aquamarine-runner run`, and the line "The runner can read your encrypted notes, so it is as private as the machine it runs on." Closing the dialog drops the token.
- In Settings, "Encryption", a runner waiting for approval is listed with the hint "Runner, not approved" and one "Approve" button. The native dialog says it gets only the decrypting half of the account key, and the grant carries no signing half. An approved runner reads "Runner, holds only the decrypting half".
- "Remove" on a runner that was never approved hides it with "Removed <name>" and Undo, and signs it out when the Undo window ends. On an approved runner it asks as Revoke does and replaces the account key, so it shows only on a desktop that holds the whole key.

### Running while the devices are off

Each end-to-end encrypted collection has a switch "Run workflows while my devices are off" under its row in Settings, "Encryption", on by default. Next to it, an info button opens a popover when the pointer rests on it, and on a click, a tap or Enter (Escape closes it). A popover opened by hovering stays open when the button is clicked. It reads:

> When none of your devices or runners is online, workflows run on the server instead. While this is on, the server stores:
> - A copy of this collection's key, which anyone who controls the server can use to read every record here, other members' too. Backups made in that time keep it.
> - Each run's reply, unencrypted. It can quote what the run read.
> - What a run writes to encrypted notes, unencrypted, for at most 30 days, until one of your devices encrypts it.
> - Tasks and events a run creates, unencrypted, like all tasks.
>
> During a run, the records it reads are decrypted in the server's memory and sent to your AI model at <host>. They are not stored.
>
> While one of your runners is online, it runs them and the server doesn't.

While a runner reports that it runs workflows, the switch has the line "Your runner <name> runs workflows when your other devices are off." under it ("Your runners <a> and <b> run" for several).

`<host>` is the host of the workspace's AI model and of each copy that covers the collection, joined as "a and b"; with none known, the sentence ends "sent to your AI model.".

- Turning the switch off asks "Stop running workflows on the server?" with "The server's key copy for "<name>" is deleted, including for any other collection it covers. Runs wait for one of your devices." ("copies", "are" and "they cover" for several), and the buttons "Turn off" and "Cancel". Confirming deletes every copy covering the collection that this member may remove: their own, and for an owner or admin every member's. With no such copy it turns off without asking.
- The switch is kept per member and collection on this device only, until the server stores it as a member preference.
- The encrypt confirm for notes, calendar events and extension collections ends with: "While your devices are off, the server can run your workflows with a copy of the key that your desktop app gives it. To stop that, turn off "Run workflows while my devices are off" under the collection."

A workflow that reads encrypted collections, for these rules, is a workflow that runs on the member's devices, follows instructions and neither fetches pages nor uses remote servers. Copies are still made only in the native dialog of a desktop app that holds the whole account key:

- Saving such a workflow there ticks, under "Encrypted data", each encrypted collection this device holds whose switch is on, with "Ends after" at 90 days and both "after reading encrypted data" permissions off, so the dialog opens on "Create" or "Save". Cancelling a dialog opened this way on an edit saves the edit with no copy. An edit that would delete the workflow's copy (new instructions or Changes setting) ticks the copy's collections whose switch is on, so the dialog opens again. A collection whose switch is off is not offered under "Encrypted data" at all, and Renew shows only while one is offered. With every switch off the section reads "Off under "Run workflows while my devices are off" in Settings > Encryption." and the dialog does not open.
- A workflow saved in a browser, or on a desktop without the whole key, has no copy. Its row hint ends "Runs on your devices until your desktop app is next open." while an encrypted collection's switch is on.
- Once per workspace each time the desktop app starts, with "Use AI" on and, in a shared workspace, for an owner or admin, the app asks in one dialog for every such workflow with no copy, and for every copy that ends within 14 days or has ended (with the copy's own web search and permissions, for the collections this device holds whose switch is on). Workflows whose copies would differ in collections, web search or permissions get one dialog each. A cancelled dialog is asked again at the next start. A copy that could search the web is renewed this way only while web search is set up.
- For several workflows the dialog's title is "Give the server a key to Notes for 2 workflows?", the opening names each workflow ("runs of "Diary" and "News" can read notes") and "this workflow" reads "these workflows". Every dialog ends its list with "To stop this for all workflows, turn off "Run workflows while my devices are off" under <collections> in Settings > Encryption."

### Set up by extensions

An extension can declare up to 5 workflows in its manifest's `workflows` and set one up for the member with `aquamarine.workflows.ensure(id)` while one of its commands or view actions runs. The server checks a manifest workflow as it checks a member's. `aquamarine.workflows.run(id)`, also only from a command or view action, starts a run as "Run now" does.

- A run of an extension's workflow gets only the tools the scopes in its manifest allow, the extension's own manifest tools, and other extensions' tools with `read:extensions` or `write:extensions`. It gets no remote servers, web search or web pages. `search` needs all of `read:notes`, `read:tasks`, `read:projects` and `read:routines`. The scopes are each member's own: those of the scope option the member picked, which the app sends with `ensure` and again each time it registers the extension, as when the member picks another option (`PATCH /workflows/extensions/<id>` with `scopes`). A workflow with none stored for its member uses the scopes the app sent when it registered the extension. An unknown scope is refused with 422. When it registers the extension, the app also sends each option's full list of scopes, the manifest's own with the option's (`scope_choices`). From then on, scopes that are not exactly one of those lists, or the manifest's own scopes when it has no options, are refused with 422 "Scopes must be those of one of the extension's scope options". An extension registered before the app sent the lists takes any known scopes until it is registered again.

- Settings lists them under "Set up by extensions", below the member's own under "Yours". The headings "Yours", "Proposed" and "Set up by extensions" show only when an extension has set one up or an outside client has proposed one. An extension's workflow has no conditions. The row's hint starts "From <extension>." and they do not count toward the member's 20.
- The member can change only "Ask me first" or "Save at once", and the time of a workflow that starts on days at a time. Other changes are refused with 422. There is no Delete.
- "Pause" asks first: "Pause <name>? <Extension> uses it to <purpose>. It stops until you resume it." with "Pause" and "Keep running". Turning the extension off asks the same for each running workflow; "Keep running" leaves the extension on, and otherwise turning it off pauses them all (`PATCH /workflows/extensions/<id>`).
- `ensure` resumes a paused one. An extension update rewrites the name, instructions and start of each workflow, keeps the member's choices, deletes the ones no longer declared, and removes key copies of workflows whose instructions changed. Uninstalling the extension deletes its workflows.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| No start ("Only when you run it") | Runs only on "Run now". | No effect. |
| Start: "On days at a time" | The next start is the next chosen day at the time. | Pausing clears it. Resuming works it out again. |
| Start: "Every few hours" | The first start is N hours after saving. | Same. |
| Start: a task, calendar event, note or extension record | Counts changes made after saving. | A pause skips changes made while paused. |
| Start: "An outside client asks" | Starts only when a client with the permission to run workflows asks. | A pause refuses the ask. |
| "Only if": a clock condition | Changes wait, time starts are skipped and asks are refused while it is false. | "Run now" ignores it. |
| "Only if": a record condition | Checked for changes only, against the record as it is when the workflow starts. | Not checked for time starts, outside asks or "Run now". |
| "Instructions" | Needs "Use AI" on and a model. | Turning "Use AI" off makes the next start fail. |
| "Run one tool" | Works with "Use AI" off. | No effect. |
| "Ask me first" | Every write waits. | No effect. |
| "Save at once" | Saves what can be undone. | No effect. |
| "Fetch web pages" | At most 8 pages a run. Not possible with a key copy or on a device. | Ticking it while a copy exists, or while one is being given, is refused. |
| Remote server ticked | Its tools are available. Not possible with a key copy or on a device. | A tool not marked "allow without asking" waits even in "Save at once". |
| Encrypted workspace | Notes cannot be read unless the workflow holds a key copy. Writes wait for a device. | No effect. |
| Key copy | The runs read the chosen collections, with no fetching and no remote servers. | Editing the instructions or "Changes", or switching to "Run one tool", removes it unless confirmed again in the same save. |
| Paused workflow | Starts only on "Run now". | Resume. |
| Narrow window, web app | Same behaviour; the form stacks its fields. | No effect. |
| Ctrl, Cmd, Shift or Alt | No effect. | No effect. |
| Role | Every member sees only their own workflows. In a workspace with more than one member, only an owner or admin may give a key copy, and every member sees the copies in Settings, "Encryption". | An owner or admin can remove another member's copy. A member who stops being an owner or admin loses their copies. |
| Token scope | A limited token or MCP client cannot read or edit workflows. With "Run" (MCP: "Start workflows that allow it") it can ask a workflow to run. With "Propose" it can propose one. | The permissions cannot be changed after the client connects. |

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
| Key unavailable | No effect. | Runs go on. Writes to encrypted notes wait for a device with the key. A run with a key copy reads without any device. |
| Changed elsewhere | The list is not read again until a run is in progress, a menu action finishes or the tab is opened again. | Same. |
| Deleted elsewhere | The row stays until the list is read again. A save or run is refused as not found. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A workflow belongs to the member who made it. No other member edits or runs it. A limited token or MCP client cannot read or edit it either, though one with the permission can ask it to run (see "Outside asks") or propose a new one (see "Proposals"). Other members see only that it holds a key copy, with its name and its owner's name, in Settings, "Encryption"; an owner or admin can remove the copy there. Only an owner or admin may give a copy in a workspace with more than one member. A run acts with the owner's current rights and on the owner's own AI model. A member who leaves the workspace loses their workflows there.

**Encryption.** See "Encrypted workspaces" and "Key copies" above. Without a key copy a workflow cannot read an encrypted note; with one, its runs read the chosen collections. Starting from a change gives it only each record's id, and a run with a copy can then open the record.

**Offline and sync.** Workflow settings go straight to the server and are not queued. Runs happen on the server with the app closed. A change that needs a device waits until the app is open, online, and holds the notes key.

**Other devices and members.** A run's changes reach every device through the change feed. Another member's change can start a workflow, and every member sees "Workflow: <name>" on a task it made.

**History and undo.** "Undo" in the runs list. Delete has its own 10-second Undo. The runs list keeps the last 10 runs. Workflow runs are not in the AI's History.

**Containers.** Per workspace and per member, at most 20 workflows, proposals not included, and at most 10 proposals waiting.

**Archived and locked state.** A locked note or event (key not held here) cannot be read by a run, unless the workflow holds a key copy of its collection and the copy has not ended.

**Workspace folder.** Changes a workflow makes reach files after the next sync.

**Publishing.** A workflow's publishing and unpublishing always wait for the member, even in "Save at once".

**Extensions.** A run has the tools of installed extensions. Changes to an extension's records start workflows that watch its collection (see "Extension records as starts").

**AI and MCP.** Runs use the AI the member chose in "Models" ([models and servers](ai/models-and-servers.md)) and cost the owner's own tokens. MCP clients with a write scope or the permission to run workflows get a read-only tool `workflows_list`. Those with the permission to run get `workflows_run`, and those with the permission to propose get `workflows_propose`. A client that writes a record is told "This starts the workflow "<name>"." when its write passes that workflow's conditions.

**Notifications and webhooks.** See "Notifications". Records a workflow saves fire webhooks like any change.

**Preferences.** The workspace's time zone sets schedule times. The time-format preference sets how the hint writes them. "Use AI" gates workflows with instructions.

## Edge cases

- The fifth run in the loop test is not stopped; the flag pauses the workflow after it starts.
- A change made outside a time window waits and starts the workflow when the window opens, as one run with the other changes that waited.
- A "Tag is work" condition on "A note is changed" starts on every edit of a note with that tag, because it checks the note and not the edit.
- "A note is deleted, only if tagged work" never starts, because a deleted note passes no record condition.
- A condition on a note title never passes once notes become encrypted.
- A frequent workflow nobody reviews adds waiting proposals at each run. The row counts only the last run's.
- An "Ask me first" proposal to create a record does not exist until accepted, so the same run cannot then change it.
- A change waiting past 30 days in an encrypted workspace is dismissed.
- Pausing a workflow with a change start and resuming it later skips the changes made in between.
- With a daily schedule at 07:00 and a clock change that skips 07:00, the run happens an hour later.
- A long run error shows in full in the runs list; the row does not repeat it.
- With a run in progress, deleting the workflow ends the run.
- Turning a key copy off, or removing it, while a keyed run is going fails that run with "Access to encrypted data was removed during the run.".
- A change that a keyed run proposes and that nobody decides in 30 days is skipped and keeps only its ids and the tool's name.
- A task that is created already done does not start "A task is completed": it was added, not completed. It starts "A task is added".
- A workflow whose stored conditions the server can no longer read does not start at all. Its `warning` reads "This workflow's conditions could not be read, so it does not start. Set its conditions again.", and "Run now" or an outside ask is refused with the same text. The app shows the warning in the workflow's row hint, and a refused "Run now" as an error note with that text. Saving new conditions ends it.

## Open questions and verification

- Not confirmed: that unlinking a Todoist task logs no change (from the plan, not checked in the source).
- Not confirmed: whether Ctrl+Z also undoes a delete inside the Undo window.
- Not confirmed: how the form and runs list look in a narrow window; no render was checked.
- Not confirmed: how the native key dialog looks on each operating system, and which of its buttons is the default.
- Not confirmed: how the desktop's own refusals before the dialog ("add an AI model first", "set up web search first") read on screen.
- Not confirmed: that a key copy works end to end against the running product; the section is written from the code and the tests.
- Kept tests: `clients/app/test/settings_sections.test.tsx` "adds a workflow for each kind of start, runs it now, pauses it and deletes it with undo", "offers only running by hand on a server that names no kinds of start, and keeps the start of the workflow being edited", "warns under the trigger fields when MCP clients can write the kind of record a workflow watches, and says nothing when none can or the request fails", "builds starts and conditions as cards, sends them, names them in the row, and keeps focus in the list", "holds the form at the limits, marks a title it can't read, and saves an untouched workflow as it was", "builds its menus from what the server lists, and refuses the same start twice", "starts a workflow on an extension collection and checks one of its fields", "offers only Tag for an encrypted extension collection and says why", "marks a start on an uninstalled extension and lets it be removed", "lists a proposal apart, reviews it with what the client asked for left off, and turns it on with every setting", "saves a proposal that follows instructions paused while AI is off, and discards one with undo", "says a workflow paused as a possible loop may be in one, until it is resumed", "shows a timed workflow's next start after how its last run went, and not once it is due, running or paused", "offers Stop in place of Run now while a workflow runs, and Run now again once it has stopped", "saves a workflow that runs one tool with its arguments typed as the tool's schema says, and sends only the chosen step", "with AI off, still adds, runs and resumes a workflow that runs one tool, and offers no instructions", "says in a run whether a write to an encrypted note still waits for a device or was added". `clients/app/test/notifications.test.tsx` "a workflow_review notification", "a workflow_loop notification" and "a workflow_proposed notification". Contract cases in `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/workflows-starts`, `ai/workflows-conditions`, `ai/workflows-conditions-clock`, `ai/workflows-conditions-notes`, `ai/workflows-extension-records`, `ai/workflows-call`, `ai/workflows-call-refused`, `ai/workflows-proposed` and `ai/workflows-proposed-refused`. `clients/app/test/ai_sealed_notes.test.tsx` "an agent's note writes in an encrypted workspace". `clients/app/test/pages.test.tsx` "adds lines appended elsewhere to text typed meanwhile, keeps what is typed next, and makes no conflict copy" and "a workflow's write to an encrypted note that is open". `clients/app/test/workflow_keys.test.tsx` "makes a workflow, asks in the desktop's dialog and sends what the dialog stated as the grant", "saves nothing of the grant when the dialog is cancelled, and says so", "shows an active copy on the row, in the form, on the collection's row in Encryption and on each keyed run", "lists every workflow's copy on the collection's row in Encryption, with Remove where this member may", "in the browser says the desktop app is needed, shows the copy and still offers Turn off", "renews an expired copy with the same dialog and sends the grant with the edit", "says before saving that an edit of the instructions removes the copy, and the server then drops it". The statement's text is built in `clients/app/src-tauri/src/keys/workflow_key.rs`.

Drafted from the client branch `feat/workflows-client` at `22dcdf7a1c6f3a1ae0b6d0f0a0f76ee6f125b0fb` and the server branch `feat/workflows` at `a8be6c440c57d16d8570a8a0db2c10f57bf774ac`. Not yet checked against the running product. The starts, conditions, outside asks, extension records as starts and proposals were written from the branch `feat/workflow-blocks-client` at `00ecec8e`, against the code. "Key copies" and the changes it made elsewhere in this document were written from the branch `feat/workflows-client` at `d0baad5d45ffa1c3f700fc5534fafdaedd336bc0` (key copy commits `499a59aa`, `0fe024ae`, `d1037e0b`), against the code, which wins over `docs/audit/2026-12-07-workflows-plan.md` Phase 10.
