# Integrations

## Summary

Three services can be connected to a workspace: Slack, Google Calendar and Todoist. Once connected, each exchanges data with Aquamarine without the user doing anything: Slack turns reacted messages into inbox tasks and posts the day's plan; Google Calendar shows events in the calendar and puts scheduled tasks on Google's calendar; Todoist mirrors tasks and projects both ways.

Connecting, disconnecting and the settings rows are on the Settings screen, covered in [connections](../settings/connections.md). This document covers what happens afterwards, as the user meets it. A provider only appears as connectable if the server's owner has set its credentials; otherwise the row reads "Not set up on this server".

## The simple case

The user has Slack connected. In Slack they add the ✅ reaction to a message "Send the invoice to Sam". Within five minutes (sooner if Slack pushes the event) an inbox task "Send the invoice to Sam" exists, with the message text and its Slack link in the notes. Later they complete the task in Aquamarine; Slack gets a reply in that message's thread, "Done: Send the invoice to Sam".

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

- **A change made in Aquamarine.** Creating, editing, completing or deleting a task (and, for Todoist, a project; for Google Calendar, a task's schedule) queues a push to every connected provider that cares about it.
- **A message from the provider.** Slack events and slash commands, Google Calendar notifications and Todoist webhooks are stored and processed in the background, once each.
- **"Sync now"** in Settings. The app shows "Sync started"; the work runs in the background.
- **The regular check.** Every 5 minutes the server syncs each connected provider whose last sync is older than the workspace's "Sync integrations every" setting (15 minutes by default, 5 to 120).

### Ending at once

- A change that came from the provider is not sent back to it.
- A Slack message that already became a task is skipped.
- A push for a provider that has nothing to do with the record (for example a project in Slack) does nothing.

### Becoming extended

A sync is a background job; the screen shows no progress. The row in Settings shows the status in brackets after the provider's name ("connected", "expired", "error"), the team name, "Synced <time>." or "Not synced yet." and the last error.

### While extended

- The user can keep working. Changes made meanwhile are pushed after.
- A second "Sync now" queues another run.
- Failed pushes are tried again up to 5 times with growing waits.

### Finishing

**Slack.**
- A message with the capture emoji (default `white_check_mark`; set in Settings, "Capture emoji") becomes an inbox task. The title is the message text, cut to 140 characters; the notes hold the full text and a link to the message. A message is captured once.
- The reaction can come as a push event (the server checks Slack's signature) or be found by the regular check.
- The slash command adds its text to the inbox; Slack shows the user, privately, "Added to your Aquamarine inbox."
- When a captured task is done, Slack gets a thread reply "Done: <title>", if "Reply in the thread when a captured task is done" is on (default on).
- The daily plan is posted to the channel named in "Channel for the daily plan", at the end of the workday, when it is set and the day has scheduled tasks.

**Google Calendar.**
- Events from Google show in the calendar ([calendar events](../calendar/calendar-events.md)). Cancelled events are removed. A change in Google to an event that came from a task moves the task's schedule.
- When "Add scheduled tasks to the calendar" is on (default on), scheduling a task adds an event to the chosen calendar ("Calendar", default primary); rescheduling moves it; finishing or unscheduling the task, or deleting it, removes it.
- If the server is reachable over https, Google pushes changes; otherwise they arrive with the regular check. When Google's stored position has expired, the next sync reads everything again.

**Todoist.**
- Projects and tasks are copied in, including finished and deleted ones. Priority, due date, time, description and project are kept. A task ticked or unticked in Todoist follows.
- New Aquamarine tasks are sent to Todoist when "Send new Aquamarine tasks to Todoist" is on (default on); later edits update the same Todoist task. New projects are always sent.
- If Todoist rejects a change, the connection shows an error and the change is tried again. A rate limit is reported with the delay.

**Disconnecting.** The provider is told to revoke the login (an error there is ignored) and the connection is removed. Items already copied stay.

**Errors.** When a regular sync fails, the connection's status becomes "error", the last error is kept, and a notification "<Provider> sync failed" is created, with a link to Settings, Connections ([notifications](../shell/notifications.md)). Later successful syncs clear the error.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Slack capture emoji | The chosen emoji decides what is captured. | A change applies to later reactions. |
| Slack reply on done off | No reply in the thread. | Applies to the next completion. |
| Slack plan channel empty | No plan is posted. | Applies to the next day's plan. |
| Google "Add scheduled tasks" off | Only events come in; nothing goes out. | Existing Google events for tasks stay until the tasks change. Not confirmed. |
| Todoist "Send new tasks" off | New tasks stay in Aquamarine; tasks already linked still update. | Applies to the next new task. |
| Server not on https | Google changes arrive by the regular check only. | No effect. |
| Not configured by the server's owner | Row reads "Not set up on this server". | Not applicable. |
| Web or desktop | The same. OAuth opens in the system browser on the desktop. | No effect. |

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
| Changed elsewhere | A change in the provider arrives at the next sync or push. | If both sides change the same item, the later write wins; there is no conflict copy. Not confirmed for each provider. |
| Deleted elsewhere | A deleted Todoist task or Google event is deleted here. | Same. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Any member can see connections. Who can connect or disconnect is not confirmed here. Provider events are accepted without a login but only with a valid signature or token for that provider.

**Encryption.** Titles and notes of tasks and events are sent to the provider as plain text. Encrypted pages are never sent. The provider's login tokens are stored encrypted on the server.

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
- **Google all-day events** come in as all-day events.
- **Task with a date but no time** is not sent to Google; only scheduled tasks are.
- **Todoist due times** are sent in UTC and read back in the workspace's time zone.
- **Repeated delivery.** A provider that sends the same event twice has it processed once.
- **Wrong signature** is answered with 401 and the event is dropped. A request older than 5 minutes is refused for Slack.

## Open questions and verification

- **Product question:** who may connect or disconnect providers, owner only or any member? Not confirmed from the code read.
- **Not confirmed:** conflict behaviour when both sides edit the same item, and Slack posting to a private channel.
- **Not confirmed:** the daily plan's post time, given by the workspace's end of workday; the job also sends the report email ([email](email.md)).
- Kept tests, `test/integrations/slack_test.rb`: "oauth callback exchanges the code and stores both tokens", "a callback with the wrong state is refused", "pull turns messages with the capture emoji into tasks, once", "pull honours the emoji chosen in settings", "completing a captured task replies in its thread", "the reply stays off when the setting is off", "the daily plan posts to the chosen channel", "events endpoint answers the url challenge and verifies signatures", "a reaction event captures the message for the matching workspace", "a slash command adds to the inbox", "a provider error during sync marks the connection and notifies".
- `test/integrations/google_calendar_test.rb`: "oauth uses pkce and the callback stores the refresh token", "a declined consent screen leaves no connection", "an expired access token is refreshed before use", "pull creates events, applies cancellations and keeps the sync token", "an expired sync token falls back to a full pull", "pulled events do not get pushed back", "scheduling a task inserts an event, rescheduling patches it, finishing deletes it", "push stays off when the setting is off", "moving the event in google moves the task here", "push notifications are accepted only with the stored channel token".
- `test/integrations/todoist_test.rb`: "oauth callback exchanges the code with the pkce verifier", "disconnect revokes the token with the provider", "pull mirrors projects and items, including completed and deleted ones", "an incremental pull uses the stored token and unchecks reopened items", "new tasks and projects are pushed with temp ids, later edits update by id", "a rejected command marks the connection and is retried", "rate limits surface the retry delay", "webhooks are verified with the client secret".
- No kept test covers the regular 5-minute check or the connections screen.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
