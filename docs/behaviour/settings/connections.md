# Connections

## Summary

The "Integrations" tab of Settings lists every service Aquamarine can connect to, one row each, under "Connected" and "Available". A connected row opens the service's page. "Connect" on an available row starts the sign-in, or opens the service's page when there is more than one way to connect or something to fill in.

There are two kinds of connection:

- **The workspace's**, to Slack, Google Calendar and Todoist, shared by its members. Only the owner and admins can connect, change, sync and disconnect it.
- **The member's own account**, at Slack, Gmail, GitHub, Linear, Notion, Todoist and Atlassian, which the AI uses for that member only. Each member connects their own. It needs AI to be on. It is an MCP server whose address and permissions Aquamarine sets ([models and servers](../ai/models-and-servers.md)).

Slack and Todoist can have both, on the same page. Connecting happens in the system browser, because the provider asks for sign-in and permission there. What the workspace's integrations do afterwards is in [integrations](../external/integrations.md). Settings and its tabs are described in [preferences](preferences.md). Below the lists, once the workspace has a connection, is "Sync every", a workspace preference ([preferences](preferences.md)).

Connection actions go straight to the server and are not queued. A plain member sees the workspace's settings greyed out under "Only the workspace owner and admins can change these.", and can still connect their own accounts.

The Calendar screen also lists the calendar providers, with "Sync now" once connected for the owner and admins, and a line "Connect or disconnect a calendar under Settings, Integrations." with a link to this tab. That list can only sync. During onboarding, "What are you working on right now?" offers a Todoist row with "Connect" when the server has Todoist credentials and the member is an owner or admin ([profile and onboarding](../start/profile-and-onboarding.md)).

Provider summaries: Slack, "React to a message to send it to your inbox. Post today's plan to a channel."; Google Calendar, "Events show in your calendar. Scheduled tasks become events."; Todoist, "Tasks and projects sync both ways."

## The simple case

An admin opens Settings, then "Integrations", and presses "Connect" on the Google Calendar row. The system browser opens at Google's permission page. They accept; the browser lands on the Aquamarine web app. They switch back to the desktop app. The Google Calendar row is now under "Connected". Its page has the row "Workspace account" with "Sync now" and "Disconnect", and the settings "Add scheduled tasks to the calendar" (on) and "Calendar".

A member presses "Connect" on the Linear row. The system browser opens at Linear's sign-in page. They accept and return to the app, and the row is under "Connected". Its page has "Your account" with "Disconnect". The AI asks before each call to Linear.

On the desktop app the browser must already be signed in to the server. If it is not, the start link sends it to the server's sign-in page and the connection is not made. The person signs in there, then presses "Connect" again in the app. This is a decision: the start link works only for a browser session, so a link sent to a browser with no session cannot connect a provider account into another workspace.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Browser: Connect (browser opens)
    Browser --> Listed: window regains focus (list read again)
    Listed --> Waiting: Sync now, setting change
    Waiting --> Listed: server accepts
    Listed --> Confirming: Disconnect
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
```

### Starting

Opening the tab reads the providers and the services. While it loads the tab shows "Loading". If the read fails, it shows "Failed to load" with the error and "Try again". The list of calendars shows 8 entries a page, with a pager under it when there are more ([preferences](preferences.md#paging-in-lists)).

An available row has the service's name and its summary. If the last attempt to connect failed, the error replaces the summary. A connected row has the name and one fact under it: the account, the team, the last error or when it last synced. It shows a chip only when something is wrong: "Sync failed", "Sign-in expired" or "Error".

A provider the server has no credentials for, which members can't connect themselves either, is not a row. A line under the lists names them: "Not set up on this server: Google Calendar" (hover text "Set the provider credentials on the server").

"Connect" is disabled with a reason in the row when the member can't use it: AI is off, or only the owner and admins can connect it.

On a service's page, the workspace's connection is the row "Workspace app" for Slack and "Workspace account" for the others. Its settings follow it. Slack: "Capture emoji" (text, default `white_check_mark`), "Channel for the daily plan" (text), "Reply in the thread when a captured task is done" (tick box, on). Google Calendar: "Add scheduled tasks to the calendar" (tick box, on), "Send calendar events to Google" (tick box, off), "Calendar" (a list, default the account's main calendar). Todoist: "Send new Aquamarine tasks to Todoist" (tick box, on).

**The "Calendar" list.** The app asks Google for the account's calendars each time the page opens, and the list shows "Loading" until they arrive. Calendars the account can't write to are in a group "Read only" at the end; when one is chosen, the row reads "Read only: nothing can be sent to it". A chosen calendar that Google no longer lists stays selected under its id, and the row reads "Not in this Google account any more". If Google doesn't answer, the row shows the error and "Try again" in place of the list. If the connection was made before Aquamarine asked for the list of calendars, or Google refuses the sign-in, the row shows "Sign in again", which opens the same sign-in as "Connect" and keeps the settings. A member who isn't an admin sees the saved id in a greyed-out text field.

**Earlier events.** While "Send calendar events to Google" is on and events made before then can still be sent, a row "Earlier events" under it has the button "Send <N> events". If some can't be sent, the row says how many: "3 repeating and 1 encrypted can't be sent". Only events that have not ended count. After the button is pressed the row reads "Sending <N> events" until the page is left. A member who isn't an admin doesn't see the row.

<a id="what-it-does"></a>**What a service does.** The page of Slack, Gmail, GitHub, Google Calendar and Todoist has up to three jobs, such as "Turn requests into tasks". Linear, Notion and Atlassian have none, and their page is as before.

- **Right after connecting.** Until the member chooses, the page shows the jobs with an example each, all ticked, then what turning them on allows ("Nothing has been read yet. Turning this on lets Aquamarine search mail and read threads."), "Turn on" and "Not now". The sentence follows the ticks, and leaves out its first part once a run read something from the service. The page opens by itself when the member comes back to the list from the sign-in, and the web app's sign-in ends on it. A connection from before this has its jobs as switches, all off, and keeps the reads it had. A chosen page stays chosen when the member signs in again.
- **Turn on** allows the reads that the ticked jobs need, exactly those that the sentence names, and sets each job up as a workflow of the member's in this workspace, on Ask, with a first run at once. Without AI or a model it is disabled, with the reason and a link.
- **The first run.** The page reads "Reading Gmail from the last 7 days" with "Stop", which stops the runs, turns the jobs off, takes the reads away and asks again. Then "Found in the last 7 days" lists the changes with a tick each, as in [Needs you](../today/needs-you.md), where they wait too. When all are decided a line says what was added, with "Undo". With nothing found one line says so, a run that ended otherwise without a change reads "No suggestions", and a failed run shows its reason. The state is kept while the app is open.
- **After that** each job is a switch above "Allowed without asking". A switch that would allow more says so under it ("Allows “Search mail”."), and one that is on without a read it needs says "“Search mail” is off.". Turning a job off stops its run and leaves the reads as they are.
- **Whose they are.** A job belongs to the member, in the workspace they turned it on in, and only they see what it finds.
- **Disconnecting** turns the service's jobs off in every workspace and stops their runs. Connecting again asks again, and turning a job on goes on with the same workflow. What a job may do, and that it makes no second task of a message, is in [workflows](../workflows.md#service-jobs).
- **Google Calendar and Todoist** have ready-made agents as jobs: Meeting prep and Deadline watcher, Inbox sorter and Stuck detector ([standing agents](../agents/standing.md)). They read the events and tasks that the sync brings in, which starts when the service is connected, not with "Turn on". The member who connected it is asked. Any other member finds the switches. Their "Stop" turns the agents' workflows off and doesn't ask again. When the service is disconnected the agents go on with what is in the workspace, until they are turned off in Workflows and agents.

The member's own connection is the row "Your account", which stands under the jobs while the connection works. For Slack, Gmail, GitHub and Todoist, "Allowed without asking" has a switch for each kind of reading, all off at first, and "Send messages" (Gmail: "Save drafts"; GitHub: "Comment" and "Open and edit issues"; Todoist: "Comment" and "Change tasks and projects") with "Always asks". "Save drafts" is a switch while the member allows it by [an offer](../agents/standing.md#offering-to-always-allow-a-tool); turned off, it always asks again. While a switch for reading is off, the AI can't make those reads: the call is refused, and the AI is told to say which switch turns it on. A switch covers only the reading tools Aquamarine lists. If Slack or Todoist renames a tool, the new one asks before each call. If a tool's inputs change, or for Todoist its description, its switch goes off. That includes a switch the member turns on while the list of tools is being read, because they allowed the earlier inputs. Any other switch they change meanwhile stays as they set it. The other services have no listed reading tools yet, so every call asks. A workflow's step "What's new" reads Gmail and GitHub with the same switches: it needs "Search mail" and "Search issues and pull requests" ([workflows](../workflows.md)). Disconnecting a service, or signing in to it again, deletes how far each of the member's workflows had read it.

**Your own Slack app.** Slack accepts only registered apps. When the server has a Slack app, members sign in with it, and "Use your own Slack app" is there for a workspace that doesn't allow it. When the server has none, the page starts with the steps for making one: copy the manifest, create the app from it at Slack, check that the MCP server is on, and paste the client ID and client secret. The secret is stored encrypted and never shown again. "Connect" saves the app and opens Slack's sign-in page. Gmail and GitHub work the same way, with their own steps and the redirect address to copy in place of the manifest.

**GitHub's repositories.** The AI reaches private repositories, and can comment or change issues, only where the GitHub App is installed. While it is installed nowhere, the page has the row "GitHub App", hinted "Not installed on any repository.", with "Install on GitHub", which opens the app's installation page. For the member's own app the button is "Open on GitHub", which opens the list of the apps they registered. When the server has no `AQUAMARINE_GITHUB_APP_SLUG`, its app's page isn't known, so there is no button and the hint adds "Ask the server's owner for its install page." Aquamarine asks GitHub again when the page opens and each time the window regains focus. Once the app is installed, the row is "Repositories" with "Choose on GitHub", which opens the installation page, or without the slug or for the member's own app, GitHub's list of installed apps. An organisation's owner may have to approve the app before it reaches the organisation's repositories.

**Signing in again.** GitHub accepts a refresh token only once. When two requests need new tokens at the same time, one asks GitHub and both use the answer. A request that GitHub refuses reads the saved tokens again and goes on with them if they changed. The member has to sign in again only when they didn't. During an update of Aquamarine two servers run for a short time, and both may ask GitHub. If the refused one ends first, the service shows as signed out until the other one has saved its new tokens. New tokens are dropped when the member disconnected the service or changed its app or address meanwhile. When the new tokens can't be saved at once, the server keeps them in memory, uses them and tries again until they are saved. Tokens renewed again meanwhile take their place, and older ones never replace newer ones. A server that stops before then loses them.

### Ending at once

Pressing "Connect" and closing the browser tab without finishing leaves the list unchanged. Cancelling the disconnect confirmation changes nothing.

### Becoming extended

"Connect" asks the server for a start address and opens it in the system browser. The start address is valid for 10 minutes and works only for the user who asked. The app shows no waiting state; it waits for the window to get focus again.

### While extended

The user is in the browser. In the app, nothing changes until the window regains focus; then the list is read again. If the user comes back before finishing, the list is read and shows no connection. The list is read again on every later return to the window while the tab is open, so finishing in the browser after an early return still shows the connection when the user comes back.

### Finishing

**Connect.** When the provider accepts, the browser is sent to the web app and the connection exists. From the web app the browser lands on the service's page in Settings, Integrations; from the desktop app it lands on the web app's start. If the person declines at the provider, the browser returns to the web app with an alert "<Provider> declined the connection." and nothing is connected. If the link is stale or belongs to someone else, the browser shows an error and nothing is connected. The app shows the connection when it next reads the list.

**Sync now.** Sends at once; the note "Sync started" shows for 2.5 seconds, then the list is read again. While the service has asked Aquamarine to wait, the server refuses it and the note says for how long ([integrations](../external/integrations.md#asked-to-wait)). The sync itself runs in the background, so the "Synced" time and any error may appear only after the next read. The server also syncs on its own every "Sync every" minutes ([preferences](preferences.md)).

**Setting change.** A text setting commits when focus leaves or on Enter; a tick box and the "Calendar" list commit at once. When the server refuses another calendar, the list goes back to the saved one. The row is replaced with the server's answer.

**Disconnect.** Asks `Disconnect <provider>?` with the body "Synced items stay." and "Disconnect" and "Cancel". On accepting, the server has Google stop its notifications, asks the provider to revoke access (ignoring a failure there), removes the connection, and the row goes back to "Connect". Items already brought in, such as events and tasks, stay. For the member's own account the body is "Changes waiting for your approval there are dropped. Notes and tasks stay." The server deletes the tokens and skips the changes waiting for approval. It asks the service to revoke access only when the member used their own Slack app: with the server's app, that could also end the workspace's connection. GitHub isn't asked: the app stays authorized in the member's GitHub settings until they revoke it there.

**Sign-in expired.** When a service refuses the member's sign-in, the page shows "Sign in again". A workflow run that needed it names the service. A chat names it when a request needs that service.

**Too many requests, or no permission.** When a service answers that it allows no more requests, or refuses permission for one repository or channel, the AI is told which of the two it was. The connection stays as it is.

**A service refuses the registration.** "Connect" shows an error note with the service's reason, and nothing opens.

A refusal shows an error note with the server's message for 6 seconds.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Provider not configured | "Not set up on this server"; no button. | No effect. |
| Connected | "Sync now", "Disconnect" and the settings show on the service's page. | No effect. |
| Desktop app | "Connect" opens the system browser, which needs a signed-in browser session on the server. | The return is detected by window focus. |
| Web app | "Connect" opens the address in the browser (a new tab); the browser ends on the service's page in Settings, Integrations. | Same. |
| Narrow window | Same. | No effect. |
| Encrypted workspace | Same. Synced items are stored as in an unencrypted workspace. Not confirmed for calendar text. | No effect. |
| Owner or admin | The tab is active. | No effect. |
| Member | The workspace's settings are greyed out under "Only the workspace owner and admins can change these.", without "Sync now". Their own accounts are active. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not stop the browser step. |
| Click outside | A confirmation dialog treats it as Cancel. | No effect. |
| Navigate away | The tab closes. | The list stops being read on return. A connection finished in the browser still exists and shows when the tab is opened again. |
| Switch workspace | The list is read for the other workspace. | The connection finished in the browser lands in the workspace the start address was made for. |
| Window hidden or closed | Nothing to keep. | The browser step can still finish; the connection exists next time the tab is opened. |
| Server unreachable | Reading fails with "Failed to load" and "Try again". | The action fails with an error note; "Connect" does not open the browser. |
| Signed out | The app returns to sign-in. | A browser step that was started finishes only if its start link is still valid and the browser session is still signed in. |
| Key unavailable | Cannot happen. | Cannot happen. |
| Changed elsewhere | Shown when the tab is opened again. | An action on a connection removed elsewhere is refused as not found. |
| Deleted elsewhere | The row stays until the tab is reopened. | The action is refused as not found. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Integrations tab. Whether a connection exists is decided by the server, not by what the list showed.

## Interactions with other systems

**Permissions.** Only the owner and admins connect, change, sync and disconnect the workspace's connections. The client greys them out for a member and hides "Sync now", and the server answers "Only workspace admins can do that." to anyone else. A token acts as its user and needs `write:settings`.

**Encryption.** Provider credentials are stored by the server. Items synced from a provider arrive as plain records.

**Offline and sync.** Not queued. A sync runs on the server and its result arrives like any change from the feed ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** All members share the workspace's connection. Items it brings in appear on every device. A member's own account is theirs alone, on all their devices.

**History and undo.** None. Disconnecting does not remove synced items.

**Containers.** A connection belongs to the workspace and is made by one user; the start link is tied to that user.

**Archived and locked state.** No interaction.

**Workspace folder.** Synced pages and tasks are written to the folder like any record.

**Publishing.** No interaction.

**Extensions.** None.

**AI and MCP.** An MCP client with `write:settings` can change connection settings, sync and disconnect, if its user is an owner or admin, but the sign-in at the provider still needs a browser.

**Notifications and webhooks.** A synced task fires the same events as any other. Slack's daily plan is posted to the chosen channel. A failing sync sends the notification "<Provider> sync failed".

**Preferences.** "Sync every" sets the polling interval.

## Edge cases

- **Start link.** Lasts 10 minutes. A second click on "Connect" makes a new one.
- **Last error.** A failing sync keeps its message in the hint until a later sync succeeds.
- **Slack channel** is a free text field; a wrong name is not checked until a plan is posted.
- **Same provider twice.** A workspace has one connection per provider, and a member one per service.

## Open questions and verification

- **Not confirmed:** whether synced calendar text is protected in an encrypted workspace; where the browser lands after a connect started from the desktop app (the code redirects to `/<workspace id>/app`).
- Kept tests: contract cases `settings/connections`, `settings/connections-update-sync-and-destroy` (`crates/aquamarine-contract/tests/cases/settings.rs`); client `clients/app/test/settings.test.tsx` "lists the calendar providers and syncs a connected one, then re-reads the list and the calendar" and "offers Sync now to the owner and admins only". The "Calendar" list and "Earlier events": the tests under "the Google Calendar page" in `clients/app/test/integrations.test.tsx`; neither has been tried against a real Google account. The member's own accounts: contract cases `ai/services`, `ai/service-sign-in` and `ai/service-registration-refused` (`crates/aquamarine-contract/tests/cases/ai.rs`); client `clients/app/test/integrations.test.tsx`. What a service does: contract cases `service-jobs/` (`crates/aquamarine-contract/tests/cases/service_jobs.rs`), with stand-ins for Slack and Gmail. No client test covers Disconnect.
- **Not confirmed:** signing in at the services themselves. Linear, Notion, Todoist and Atlassian accepted Aquamarine's registration on 2026-12-22; nothing after that step has been tried. Slack's tool names have not been checked against its server, and Todoist's only against its published code (14.0.5); a listed tool that the server doesn't have shows no switch.
- **Not confirmed:** signing in at GitHub. It has not been tried whether GitHub's tool server accepts the token of a GitHub App, or whether `@me` in a search there means the member. The contract case `integrations/github-tool-server` runs against a stand-in.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
