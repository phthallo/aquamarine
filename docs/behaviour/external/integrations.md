# Integrations

## Summary

Three services can be connected to a workspace: Slack, Google Calendar and Todoist. Once connected, each exchanges data with Aquamarine without the user doing anything: Slack turns reacted messages into unscheduled tasks and posts the day's plan; Google Calendar shows events in the calendar, keeps scheduled tasks the same as their events on Google's calendar and, once an admin turns that on, sends calendar events there; Todoist mirrors tasks and projects both ways.

Connecting, disconnecting and the settings rows are under Settings, Integrations, covered in [connections](../settings/connections.md). This document covers what happens afterwards, as the user meets it. A provider only appears as connectable if the server's owner has set its credentials; otherwise the row reads "Not set up on this server". The accounts that members connect for the AI, such as Gmail and GitHub, are covered there too, and so is [what a service does for a member](../settings/connections.md#what-it-does).

## The simple case

The user has Slack connected. In Slack they add the ✅ reaction to a message "Send the invoice to Sam". Within five minutes (sooner if Slack pushes the event) an unscheduled task "Send the invoice to Sam" exists, with the message text and its Slack link in the notes. Later they complete the task in Aquamarine; Slack gets a reply in that message's thread, "Done: Send the invoice to Sam".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Connected
    Connected --> Syncing: change here, provider event, Sync now, or the 5 minute check
    Syncing --> Connected: pull and push succeed
    Syncing --> Error: provider or network error
    Error --> Syncing: next attempt
    Connected --> Expired: provider refuses the stored login
    Expired --> Connected: user connects again
    Connected --> [*]: Disconnect
```

### Starting

An exchange starts in one of four ways:

- **A change made in Aquamarine.** Creating, editing, completing or deleting a task (and, for Todoist, a project; for Google Calendar, a scheduled task, and calendar events when "Send calendar events to Google" is on) queues a push to every connected provider that cares about it.
- **A message from the provider.** Slack events and slash commands, Google Calendar notifications and Todoist webhooks are stored and processed in the background, once each.
- **"Sync now"** in Settings. The app shows "Sync started"; the work runs in the background.
- **The regular check.** Every 5 minutes the server syncs each connected provider whose last sync is older than the workspace's "Sync every" setting on the Integrations tab (15 minutes by default, 5 to 120).

### Ending at once

- A change that came from the provider is not sent back to it.
- A Slack message that already became a task is skipped.
- A push for a provider that has nothing to do with the record (for example a project in Slack) does nothing.

### Becoming extended

A sync is a background job; the screen shows no progress. The provider's row in Settings, Integrations shows a status chip ("Connected", "Sync failed" or "Sign-in expired") and, in its hint, the team name, "Synced <time>." or "Not synced yet." and the last error. The calendar screen's "Calendars" dialog lists the calendar providers, with "Sync now" for the owner and admins, and a line "Connect or disconnect a calendar under Settings, Integrations."

### While extended

- The user can keep working. Changes made meanwhile are pushed after.
- A second "Sync now" queues another run.
- A failed push is tried up to 5 times with growing waits. Only the provider that failed gets the change again.
- <a id="asked-to-wait"></a>When a provider says how long to wait, nothing is sent to it or read from it before that time is over, or for a day at most. Then the connection syncs and the waiting changes go out; the wait uses none of their 5 tries. Up to an hour, Settings shows nothing of it: the connection stays "Connected" with the time of its last sync. A longer wait is an error, as under "Errors" below. "Sync now" is refused meanwhile with "<Provider> asked to wait. Try again in <N> minutes."

### Finishing

**Slack.**
- A message with the capture emoji (default `white_check_mark`; set in Settings, "Capture emoji") becomes an unscheduled task. The title is the message text, cut to 140 characters; the notes hold the full text and a link to the message. A message is captured once.
- The reaction can come as a push event (the server checks Slack's signature) or be found by the regular check.
- The slash command adds its text as an unscheduled task; Slack shows the user, privately, "Added to your Aquamarine inbox."
- When a captured task is done, Slack gets a thread reply "Done: <title>", if "Reply in the thread when a captured task is done" is on (default on). If Slack refuses the reply, it is tried again. If Slack's answer is lost, the reply may not have arrived; it is not sent again, and the connection shows the error. A reply waiting to be tried again is dropped once a later one for the same task was sent.
- The daily plan is posted to the channel named in "Channel for the daily plan", at the end of the workday, when it is set and the day has scheduled tasks.

**Google Calendar.**
- Events from Google show in the calendar ([calendar events](../calendar/calendar-events.md)). Cancelled events are removed.
- When "Add scheduled tasks to the calendar" is on (default on), scheduling a task adds an event to the chosen calendar ("Calendar", default primary) with the task's title, notes and time. A later change to one of these is sent to the event; finishing or unscheduling the task, or deleting it, removes the event. While it is off, nothing about tasks is written to Google. It has no effect on calendar events.
- A change in Google to a task's event is read into the task: its title, its description as the task's notes, and its time. The description is read as plain text, and the notes stay as they are when only its formatting differs. An empty title is ignored. A title is cut to 300 characters and a duration to 24 hours.
- If a task's event is made all-day in Google, the task moves to the event's first day and keeps its time of day and duration. The event stays all-day until the task's time is changed in Aquamarine.
- Deleting a task's event in Google unschedules the task. If the task's time was changed here and not sent yet, the task keeps the new time and a new event is made.
- When "Send calendar events to Google" is on (default off), creating, changing or deleting an event in Aquamarine does the same in Google: its title, location, description and times. This includes changes to events that came from Google. While it is off, no calendar event is written to Google. It has no effect on tasks.
- An event already in Google that is changed here while "Send calendar events to Google" is off waits. The change goes with the first sync after the option is turned on, within about 5 minutes. If the same field is changed in Google after the change here, Google's value is kept and read in. Deleting an event while the option is off never deletes it in Google.
- Events made before it was turned on are not sent by themselves. An admin can send those that have not ended with "Earlier events" on the Google Calendar page ([connections](../settings/connections.md)). A task scheduled before Google was connected is sent at its next change.
- Google can refuse a change, for example to an event that someone else organises. The change stays in Aquamarine, Google keeps its own version, and the event's sheet says so ([calendar events](../calendar/calendar-events.md)). It is not sent again until the event changes again.
- An event sent once is never made twice, even when Google's answer is lost. A change that fails to send waits and is tried again by the next push and by every sync. If the option for tasks or events is turned off meanwhile, the change waits until it is turned on again.
- If the event also changed in Google, the fields changed here are sent and the others are read in. This applies to tasks and calendar events, except calendar events changed while sending is off, as above. A calendar event changed in Google and deleted here before that change was read stays in Google and comes back here. A calendar event deleted in Google and changed here stays here and is no longer linked.
- Repeating events are not sent. Google's copy of an event that is made repeating here is left as it was.
- If the connection's permissions do not cover writing, its status becomes "Sign-in expired" and nothing is sent until an admin connects again. The changes wait.
- Google mails no guests about changes made this way, and the meeting link is not sent.
- When another calendar is chosen, new events go there. Events already linked stay in the calendar they are in.
- If the server is reachable over https, Google pushes changes; otherwise they arrive with the regular check. A message from Google for a calendar that is no longer connected is refused and starts nothing. When Google's stored position has expired, the next sync reads everything again.

**Todoist.**
- Projects and tasks are copied in, including finished and deleted ones. Priority, due date, time, description and project are kept. A task ticked or unticked in Todoist follows. A date cleared in Todoist clears the time and the deadline here.
- Finishing a task here that repeats in Todoist moves it to its next date there. The next sync after Todoist has answered opens the task here again, with that date. Each finish here counts once in Todoist, also when its answer is lost and the task is reopened and finished again before the retry. Changing a done task to won't do is not another finish, nor is changing it from won't do to done.
- New Aquamarine tasks are sent to Todoist when "Send new Aquamarine tasks to Todoist" is on (default on); later edits update the same Todoist task. New projects are always sent.
- If Todoist rejects a change, the connection shows an error and the change is tried again. A rate limit is [waited out](#asked-to-wait).
- A task or project is added to Todoist once, even when Todoist's answer is lost. This relies on Todoist, which remembers a change it has done for at least 14 days. Todoist names the new task only in its first answer. When that answer was lost, the task is looked for among those that Todoist got while it was being sent and that have no copy here: first by the name it was sent with, and else, as it can have been renamed there, it is the only one left. Edits made here since it was sent are kept and sent to Todoist, also when the same field changed there. A field that was only changed in Todoist keeps that change, which a sync copies here. A move to another project and an archived project are kept here, but Todoist is not told of them. The one exception is a [merge of two projects](../records/merge.md) and its Undo, which move the tasks in Todoist too. A task that is under another one there moves with it. Until Undo, a task that is added to the old project there goes to the kept project here.
- When Aquamarine can't tell the added task from one that the member made in Todoist, it links neither, so the task can then be here twice. This is so when Todoist has more tasks with that name from that time than are being looked for, when another one from that time was changed there and can be the added one renamed, or when Todoist sends all its tasks because its sync token has expired. The task here also stays without a copy when nothing is found or when it was deleted in Todoist. It is never sent to Todoist again, nor are its later changes. What is still in Todoist is copied in by a sync as a separate task, and the member can delete either one.
- A new task without a project goes to Todoist's Inbox. Neither sending it nor reading it back moves the task to a project here. A task made in Todoist's Inbox, or moved there from another project, goes to the project Inbox here.
- If a task or project is deleted here while it is not known whether Todoist has it, it is deleted there once a push or sync finds out. It is found only by the name it was sent with. When it has another name there, or can't be told from another task as above, none is deleted, and what is there is copied in. If Todoist refuses the delete, it is tried again like any other change.
- A task or project deleted here doesn't come back when it changes in Todoist before Todoist has deleted it, or when a sync that is running had already read it. One that is restored in Todoist after that comes back with the next sync, as a new one here.
- Sending a change never hides one made in Todoist: the next sync reads everything that changed there since the last one. An edit here sends only the fields that were edited, and a sync writes only the fields that changed in Todoist. A deadline beside a scheduled time, a move to another project and an archived project, which Todoist is not told of, therefore stay until Todoist changes the date, the project or the archiving. An edit that is still to be sent stays too, also when the same field changed in Todoist. When every try to send it failed, it goes with the next edit, or for a finished or reopened task with the next change of that. If Todoist already had the edit and only its answer was lost, a later change there replaces the edit once a retry is answered, however many syncs come before that, and also when another field was changed here in the meantime. When the same field was edited here again after the lost answer, that newest edit is kept and sent. Until the retry is answered or the last one fails, each sync reads again from the same position, and writes nothing twice. If Todoist no longer accepts that position, one sync reads everything meanwhile, and one more may do so after the retry is answered.
- For a task or project that was linked before Aquamarine noted what Todoist had, the edits here are found in the log of changes, which goes back 90 days. An older move or archiving here is replaced by what Todoist has when the task or project next changes there. A later one stays that time, also when Todoist changed the same after it.
- When a project is deleted here, Todoist deletes its tasks too. Here they stay, without a project, and later edits to them are kept here without an error. When the project is restored in Todoist, it comes back here as a new one with the tasks that were in it, and Todoist gets those edits. A task that was put in another project here, or taken out of the project before it was deleted, stays where it is. A task that was moved to another project in Todoist before the delete, or that is restored there in another project, goes to that project here.
- When a project is deleted in Todoist, the tasks that Todoist reports as deleted with it are deleted here too. Others stay as above. When it is restored there, it comes back with its tasks.
- Two syncs of one connection at the same time copy each task and project in once.
- When Todoist no longer accepts the stored position, the next sync reads everything once, and later ones go on from there. Tasks and projects that didn't change in Todoist keep their edits here. Todoist leaves out what was finished or deleted there in the meantime, so that stays as it is here.

**Disconnecting.** Google is first told to stop its notifications, for up to 5 seconds. Then the provider is told to revoke the login, and the connection is removed. An error in either is ignored. Items already copied stay, on both sides. Task and calendar event changes that were waiting to go to Google are dropped with the connection; the tasks and events themselves stay. A task that is being sent to Todoist at that moment can still arrive there. After connecting to the same Google account again, events made in Aquamarine are linked to their copies in Google without changing either.

<a id="connecting-again"></a>**Connecting the same account again.** Tasks and projects that were in Todoist, and events that came from Google, are matched by the provider's own id, so none is made twice. What changed on one side while the service was disconnected is then on both, except that an event edited here only goes to Google with its next edit. Where both changed the same field, a Todoist task or project keeps what is here, and an event takes Google's value. An event from before Aquamarine noted what Google had keeps what is here. A task or event that was deleted here comes in again as a new one. What was finished or deleted in Todoist meanwhile stays as it is here, and a task finished there is added there again when it is next edited here. Another Todoist or Google account brings its own items; the earlier ones stay.

**Errors.** When a regular sync fails, the connection's status becomes "error", the last error is kept, and a notification "<Provider> sync failed" is created, with a link to Settings ([notifications](../shell/notifications.md)). Later successful syncs clear the error.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Slack capture emoji | The chosen emoji decides what is captured. | A change applies to later reactions. |
| Slack reply on done off | No reply in the thread. | Applies to the next completion. |
| Slack plan channel empty | No plan is posted. | Applies to the next day's plan. |
| Google "Add scheduled tasks" off | Tasks are not sent to Google. | Existing Google events for tasks stay, and changes to them in Google are still read. Changes made here to those tasks are sent once it is on again. |
| Google "Send calendar events" off | Calendar events are not sent to Google. | Events already in Google stay. Changes made here to those events are sent once it is on again, unless Google changed the same field later; deletions are never sent. |
| Todoist "Send new tasks" off | New tasks stay in Aquamarine; tasks already linked still update. | Applies to the next new task. |
| Server not on https | Google changes arrive by the regular check only. | No effect. |
| Not configured by the server's owner | Row reads "Not set up on this server". | Not applicable. |
| Web or desktop | The same. OAuth opens in the system browser on the desktop. The browser needs its own sign-in to the server (a cookie session): without one it goes to the sign-in page, and the person presses "Connect" again after signing in. This is a decision, not a gap: a start link that worked without the cookie could connect a provider account into someone else's workspace. | No effect. |
| Member who is not an admin | "Connect", "Disconnect" and the settings are shown but disabled, under "Only the workspace owner and admins can change these." "Sync now" is not shown. | Not applicable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cancels the "Disconnect <provider>?" confirmation. | Not applicable. |
| Click outside | Same. | Not applicable. |
| Navigate away | Sync continues in the background. | Same. |
| Switch workspace | Connections belong to the workspace; the other one has its own. | Background work continues for the first. |
| Window hidden or closed | No effect: the server does the work. | No effect. |
| Server unreachable | Settings shows an error; "Sync now" fails with an error note. | A push already queued on the server is not affected. |
| Signed out | Same; the connection stays. | Same. |
| Key unavailable | Cannot happen. Providers get plain tasks and events. See Encryption. | Cannot happen. |
| Changed elsewhere | A change in the provider arrives at the next sync or push. | If both sides change the same item, the later write wins; there is no conflict copy. Not confirmed for each provider. For Google Calendar, tasks and events alike, fields changed on one side only are kept, and a field changed on both sides takes the value set here. |
| Deleted elsewhere | A deleted Todoist task or Google event is deleted here. A task whose Google event is deleted is unscheduled. | Same. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Any member can see connections. Connect, changing a setting, "Sync now" and "Disconnect" need the workspace owner or an admin; the server refuses a member with "Only workspace admins can do that." The Integrations tab disables the controls for a member under "Only the workspace owner and admins can change these." "Sync now" is not shown to a member, there or in the calendar's "Calendars" dialog. Provider events are accepted without a login but only with a valid signature or token for that provider.

**Encryption.** Titles and notes of tasks and events are sent to the provider as plain text. Encrypted pages are never sent. The server cannot read an encrypted calendar event, so a new one is not sent to Google at all, and an event already in Google that is encrypted later gets only its time changes. The provider's login tokens are stored encrypted on the server.

**Offline and sync.** The server does the exchange; the app being offline does not stop it. This is separate from the app's own outbox ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Tasks and events from a provider reach every member's devices through the change feed within 30 seconds.

**History and undo.** There is no undo for a sync. A deleted Todoist task cannot be recovered through Aquamarine.

**Containers.** A Todoist project becomes an Aquamarine project; a Todoist task goes into its project.

**Archived and locked state.** A Todoist archived project is archived here.

**Workspace folder.** Not involved; tasks and events are not files.

**Publishing.** Not involved.

**Extensions.** Not involved.

**AI and MCP.** The app's AI can use other MCP servers; that sign-in is separate ([models and servers](../ai/models-and-servers.md)).

**Notifications and webhooks.** A failed regular sync creates the notification above. Changes from a provider fire the same webhooks as local changes ([webhooks](../settings/webhooks.md)).

**Preferences.** "Sync integrations every" sets the interval of the regular check. The daily plan to Slack uses the end of the workday ("Workday").

## Edge cases

- **Slack reaction removed.** Removing the reaction does not remove the task.
- **Same message, two reactions.** Captured once.
- **Slack bot not in the channel.** Not confirmed whether posting works in a private channel.
- **Google all-day events** come in as all-day events, except a task's own event, which only moves the task's day.
- **Task with a date but no time** is not sent to Google; only scheduled tasks are.
- **Todoist due times** are sent in UTC and read back in the workspace's time zone.
- **Repeated delivery.** A provider that sends the same event twice has it processed once.
- **Wrong signature** is answered with 401 and the event is dropped. A request older than 5 minutes is refused for Slack.

## Open questions and verification

- **Known limit:** Google gives one time of change for a whole event. If an event changed while sending is off had two changes in Google that were read together, one before and one after the change here, both count as later.
- **Not confirmed:** Slack posting to a private channel.
- **Not confirmed:** the daily plan's post time, given by the workspace's end of workday; the job also sends the report email ([email](email.md)).
- **Not confirmed:** field mapping for Google Calendar and Todoist beyond what is listed above.
- Kept tests, contract cases in `crates/aquamarine-contract/tests/cases/integrations.rs`: "integrations/oauth-start-and-callback", "integrations/slack-events", "integrations/slack-commands", "integrations/google-notifications", "integrations/todoist-webhooks-need-the-client-secret"; and in `settings.rs`: "settings/connections", "settings/connections-update-sync-and-destroy".
- `settings/connections-google-calendar` covers the settings and refusals of sending events. The rules for sending are unit tests in `crates/aquamarine-server/src/integrations/google/events.rs`, and those for reading a task's event in `scheduled.rs` beside it; the test "events_reach_google_once_and_nothing_is_lost" in `events.rs` runs the pull and push of events and tasks against a stand-in for Google, needs Postgres and is not part of CI.
- The "service-sync/" contract cases in `sync_retries.rs` cover changes sent to Todoist and Slack again after a failure, and Todoist syncs after an expired position, after changes sent from here, after changes on both sides, after a restore, while Todoist asks to wait, and Todoist and Google Calendar after connecting again.
- No kept test covers the rest of the pull and push logic of Slack and Todoist, the regular 5-minute check, or the connections screen.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
