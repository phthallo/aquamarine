# Webhooks

## Summary

The "Webhooks" group, on the "Integrations" tab of Settings, lets the user tell another server when something happens in the workspace. Each webhook is an address plus a set of events. When an event happens, Aquamarine sends a signed JSON request to the address. The user can add, disable, enable and remove webhooks. There is no test button and no log of deliveries. Settings and its tabs are described in [preferences](preferences.md).

Webhook changes go straight to the server and wait for its answer; they are not queued. The workspace's webhooks are shared by all members.

## The simple case

The user opens Settings, then "Integrations". In "New webhook" they type `https://hooks.example.com/aq`, leave all six events ticked and press "Add webhook". A row "New secret" appears with a long secret, shown once, and a row for the address with its events. The user copies the secret into their server. From then on each task created, updated or completed, and each other ticked event, sends a request to that address.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Typing: type an address or change ticks
    Typing --> Waiting: Add webhook or Enter
    Waiting --> Listed: server accepts (secret shown once)
    Waiting --> Typing: server refuses (error note, form kept)
    Listed --> Waiting: Disable or Enable
    Listed --> Confirming: Remove
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
```

### Starting

Opening the tab reads the webhooks. Each existing one is a row: the address, and a hint of its events separated by commas, starting with "disabled" when it is off, with the buttons "Disable" (or "Enable") and "Remove".

The form "New webhook" has the hint "Each event is sent as a signed JSON POST.", an address field (placeholder `https://hooks.yourserver.com/aquamarine`) and six ticks, all on: "task.created", "task.updated", "task.completed", "page.updated", "routine_run.finished", "focus_session.finished".

### Ending at once

An empty address is not sent; the browser asks for one. An address the browser's check rejects is not sent. With no event ticked the form still sends; the webhook is made but never fires.

### Becoming extended

Typing or unticking changes the form only. Nothing is sent.

### While extended

The rest of Settings works. The list does not refresh by itself.

### Finishing

**Add.** The address is trimmed and sent with the ticked events. The server accepts addresses that start with `http://` or `https://`, are valid and are at most 2000 characters; it refuses an unknown event. On acceptance the secret shows once in "New secret" (hint "Sign requests with it. It is shown once."), the new row is added at the end, and the address field clears (the ticks stay as they were). On refusal an error note shows the reason and the form is kept.

**Disable or Enable.** Sends at once. The row's button and hint change when the server accepts. A disabled webhook is kept and sends nothing.

**Remove.** Asks "Remove this webhook?" with the address as body and "Remove" and "Cancel". The row disappears when the server accepts. Removal cannot be undone and the secret is gone.

**What is sent.** When the server accepts a change that matches an event for an enabled webhook, it queues a request. The request is a POST of JSON with the event name, the workspace id, the record type and id, the record, and the time sent. Headers `X-Aquamarine-Event` (the event) and `X-Aquamarine-Signature` (`sha256=` and the HMAC-SHA256 of the body with the secret). Events: "task.created" and "task.updated" for a task (a task changed to done sends "task.completed" instead of "task.updated"; a deleted task sends nothing); "page.updated" for a page change; "routine_run.finished" when a routine run finishes; "focus_session.finished" when a focus session ends. A failed connection is tried again up to four times with growing waits; an answer with an error status (such as 500) is not retried. The last status is stored but not shown in the app.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Events ticked | Decide which events fire. | Changing them after adding is not possible; remove and add again. |
| Disabled | Nothing is sent. | Enable sends from then on; events in between are not sent later. |
| Narrow window | Same. | No effect. |
| Web app or desktop app | Same. | No effect. |
| Encrypted workspace | Same. Records are sent readable to the address, including note text of a page that is not locked. Sealed fields are sent as the server holds them. Not confirmed. | No effect. |
| Member, admin or owner | A plain member sees the list greyed out under "Only the workspace owner and admins can change these." | No effect. |
| Token scope | `read:settings` to list, `write:settings` to change. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not clear the form. |
| Click outside | A confirmation dialog treats it as Cancel. | No effect. |
| Navigate away | The tab closes. A displayed secret is lost. | The typed address is lost. A request already sent completes. |
| Switch workspace | The list is read again for the other workspace. | The typed address is lost. |
| Window hidden or closed | Nothing to keep. | The typed address is lost. |
| Server unreachable | Reading fails with an error note. | The action fails with an error note; the form is kept; nothing is queued. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | Cannot happen. | Cannot happen. |
| Changed elsewhere | Shown when the tab is opened again. | An action on a row removed elsewhere is refused as not found. |
| Deleted elsewhere | The row stays until the tab is reopened. | The action is refused as not found. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Integrations tab. A secret that was shown is not recoverable; the user removes the webhook and adds it again.

## Interactions with other systems

**Permissions.** Every member sees every address. Only the owner and admins add, change and remove webhooks; the server answers "Only workspace admins can do that." to anyone else. A token acts as its user and needs `write:settings`.

**Encryption.** The address and secret are stored by the server. The records sent are not end-to-end protected by Aquamarine once they reach the address.

**Offline and sync.** Not queued. Requests are sent by the server, so they do not depend on the user's device.

**Other devices and members.** All members see the same webhooks.

**History and undo.** None.

**Containers.** Webhooks belong to the workspace.

**Archived and locked state.** Archiving a page is a page update and fires "page.updated". Not confirmed for locked notes.

**Workspace folder.** A change made in the folder and pushed becomes a normal write, and fires events like any other.

**Publishing.** No interaction.

**Extensions.** Extension records do not fire events.

**AI and MCP.** Changes made by AI or MCP fire events like any other change. An MCP client with `write:settings` can add webhooks.

**Notifications and webhooks.** This document owns webhooks. Notifications are in [notifications](../shell/notifications.md).

**Preferences.** None.

## Edge cases

- **Slow or failing server.** A connection error is retried up to four times; an error status is not.
- **Private addresses.** Addresses on the server's own network are accepted. Looks like a bug; see below.
- **Many changes.** One request per change; there is no batching.

## Open questions and verification

- **Looks like a bug: no check for private addresses.** `app/models/webhook.rb` accepts any http(s) address, so a webhook can point at an internal service. Severity low to medium.
- **Looks like a bug: last delivery is never shown.** `last_status` and `last_delivered_at` are stored by `app/jobs/deliver_webhook_job.rb` and not shown in `clients/app/src/screens/settings/webhooks.tsx`.
- **README says this document covers testing.** There is no test action; the README line should change.
- **Not confirmed:** what encrypted fields are sent.
- Kept tests: `clients/app/test/settings_sections.test.tsx` "shows a new webhook's secret once". Server: `test/integration/api_settings_test.rb` "webhooks show the secret on create only, toggle and delete".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
