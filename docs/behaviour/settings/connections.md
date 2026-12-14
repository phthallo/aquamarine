# Connections

## Summary

The "Connections" list, on the "Integrations" tab of Settings, connects the workspace to Slack, Google Calendar and Todoist. Each provider is a row with its summary and a button: "Connect", or once connected a status chip with "Sync now" and "Disconnect", plus a few settings for that provider. Connecting happens in the system browser, because the provider asks for sign-in and permission there. What the integrations do afterwards is in [integrations](../external/integrations.md). Settings and its tabs are described in [preferences](preferences.md). Below the list is "Sync every", a workspace preference ([preferences](preferences.md)).

Connection actions go straight to the server and are not queued. A connection belongs to the workspace and is shared by its members. Only the owner and admins can connect, change, sync and disconnect; a plain member sees the whole tab greyed out under "Only the workspace owner and admins can change these."

The Calendar screen also lists the calendar providers with "Sync now" once connected, and a line "Connect or disconnect a calendar under Settings, Integrations." with a link to this tab. That list can only sync. During onboarding, the last question offers a Todoist row with "Connect" when the server has Todoist credentials and the member is an owner or admin ([profile and onboarding](../start/profile-and-onboarding.md)).

Provider summaries: Slack, "React to a message to send it to your inbox. Post today's plan to a channel."; Google Calendar, "Events show in your calendar. Scheduled tasks become events."; Todoist, "Tasks and projects sync both ways."

## The simple case

An admin opens Settings, then "Integrations", and presses "Connect" on the Todoist row. The system browser opens at Todoist's permission page. They accept; the browser lands on the Aquamarine web app. They switch back to the desktop app. The row now reads "Todoist" with the hint "Not synced yet.", the chip "Connected" and the buttons "Sync now" and "Disconnect", and a tick box "Send new Aquamarine tasks to Todoist" (on).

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

Opening the tab reads the providers. While it loads the tab shows "Loading". If the read fails, it shows "Failed to load" with the error and "Try again". With no providers the list reads "This server offers no integrations." The lists of integrations and of calendars show 8 entries a page, with a pager under them when there are more ([preferences](preferences.md#paging-in-lists)).

Each row has the provider's name as its label and a hint. Not connected: the summary. Connected: the account or team name followed by a full stop, then "Synced <time ago>." or "Not synced yet.", then the last error if there is one. A connected row shows a chip: "Connected", "Sync failed" or "Sign-in expired".

A provider the server has no credentials for shows "Not set up on this server" in place of "Connect" (hover text "Set the provider credentials on the server").

Connected rows are followed by one row per setting. Slack: "Capture emoji" (text, default `white_check_mark`), "Channel for the daily plan" (text), "Reply in the thread when a captured task is done" (tick box, on). Google Calendar: "Add scheduled tasks to the calendar" (tick box, on), "Calendar" (text, default `primary`). Todoist: "Send new Aquamarine tasks to Todoist" (tick box, on).

### Ending at once

Pressing "Connect" and closing the browser tab without finishing leaves the list unchanged. Cancelling the disconnect confirmation changes nothing.

### Becoming extended

"Connect" asks the server for a start address and opens it in the system browser. The start address is valid for 10 minutes and works only for the user who asked. The app shows no waiting state; it waits for the window to get focus again.

### While extended

The user is in the browser. In the app, nothing changes until the window regains focus; then the list is read again. If the user comes back before finishing, the list is read and shows no connection. The list is read again on every later return to the window while the tab is open, so finishing in the browser after an early return still shows the connection when the user comes back.

### Finishing

**Connect.** When the provider accepts, the browser is sent to the web app and the connection exists. From the web app the browser lands on Settings, Integrations; from the desktop app it lands on the web app's start. If the person declines at the provider, the browser returns to the web app with an alert "<Provider> declined the connection." and nothing is connected. If the link is stale or belongs to someone else, the browser shows an error and nothing is connected. The app shows the connection when it next reads the list.

**Sync now.** Sends at once; the note "Sync started" shows for 2.5 seconds, then the list is read again. The sync itself runs in the background, so the "Synced" time and any error may appear only after the next read. The server also syncs on its own every "Sync every" minutes ([preferences](preferences.md)).

**Setting change.** A text setting commits when focus leaves or on Enter; a tick box commits at once. The row is replaced with the server's answer.

**Disconnect.** Asks `Disconnect <provider>?` with the body "Synced items stay." and "Disconnect" and "Cancel". On accepting, the server asks the provider to revoke access (ignoring a failure there), removes the connection, and the row goes back to "Connect". Items already brought in, such as events and tasks, stay.

A refusal shows an error note with the server's message for 6 seconds.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Provider not configured | "Not set up on this server"; no button. | No effect. |
| Connected | Chip, "Sync now", "Disconnect" and the settings show. | No effect. |
| Desktop app | "Connect" opens the system browser, which needs a signed-in browser session on the server. | The return is detected by window focus. |
| Web app | "Connect" opens the address in the browser (a new tab); the browser ends on Settings, Integrations. | Same. |
| Narrow window | Same. | No effect. |
| Encrypted workspace | Same. Synced items are stored as in an unencrypted workspace. Not confirmed for calendar text. | No effect. |
| Owner or admin | The tab is active. | No effect. |
| Member | The tab is greyed out under "Only the workspace owner and admins can change these." | No effect. |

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

**Permissions.** Only the owner and admins connect, change, sync and disconnect. The client greys the tab out for a member, and the server answers "Only workspace admins can do that." to anyone else. A token acts as its user and needs `write:settings`.

**Encryption.** Provider credentials are stored by the server. Items synced from a provider arrive as plain records.

**Offline and sync.** Not queued. A sync runs on the server and its result arrives like any change from the feed ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** All members share the connection. Items it brings in appear on every device.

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
- **Same provider twice.** A workspace has one connection per provider.

## Open questions and verification

- **Not confirmed:** whether synced calendar text is protected in an encrypted workspace; where the browser lands after a connect started from the desktop app (the code redirects to `/<workspace id>/app`).
- Kept tests: contract cases `settings/connections`, `settings/connections-update-sync-and-destroy`, `settings/connections-create-refusals`, `settings/connections-settings-must-be-an-object` (`crates/aquamarine-contract/tests/cases/settings.rs`); client `clients/app/test/settings.test.tsx` "lists the calendar providers and syncs a connected one, then re-reads the list and the calendar" and "re-reads the integrations list after Sync now". No client test covers Connect or Disconnect.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
