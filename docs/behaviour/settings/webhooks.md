# Webhooks

## Summary

The "Webhooks" subpage, opened from a row below the integrations on the "Integrations" tab of Settings (route `settings/integrations/webhooks`), lets an owner or admin tell another server when something happens in the workspace. Each webhook is an address plus a set of events. When an event happens, Aquamarine sends a signed JSON request to the address. The user can add, switch off and on, and remove webhooks. There is no test button and no log of deliveries. Settings and its tabs are described in [preferences](preferences.md).

Webhook changes go straight to the server and wait for its answer; they are not queued. The workspace's webhooks are shared by all members, but a plain member sees the group greyed out under "Only the workspace owner and admins can change these."

## The simple case

An admin opens Settings, then "Integrations", then "Webhooks", and presses "Add webhook". The form "New webhook" opens. They type `https://hooks.example.com/aq`, leave all twelve events ticked and press "Add webhook". A row "New secret" appears with a long secret, shown once, and a row for the address with its events. The user copies the secret into their server. From then on each ticked event, such as a task created or a note deleted, sends a request to that address.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Typing: Add webhook, then type or change ticks
    Typing --> Listed: Cancel
    Typing --> Waiting: Add webhook or Enter
    Waiting --> Listed: server accepts (secret shown once)
    Waiting --> Typing: server refuses (error note, form kept)
    Listed --> Waiting: switch off or on
    Listed --> Confirming: Remove (from the actions menu)
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
```

### Starting

Opening the tab reads the webhooks. While the list loads the group shows "Loading". If the read fails it shows "Failed to load" with the error and "Try again". With none, the list reads "No webhooks". A list of more than 8 webhooks is paged ([preferences](preferences.md#paging-in-lists)).

Each existing webhook is a row: the address as the label, its events separated by commas as the hint, a switch (labelled "Send to <address>") that is on when the webhook is enabled, and an actions menu (labelled "<address> actions") with "Remove".

Below the list is a button "Add webhook". Pressing it opens the form "New webhook": an address field (placeholder `https://hooks.yourserver.com/aquamarine`), twelve checkboxes, all ticked, under four headings: "Tasks" ("Created", "Updated", "Completed", "Deleted": `task.created`, `task.updated`, `task.completed`, `task.deleted`), "Notes" ("Created", "Updated", "Deleted": `page.created`, `page.updated`, `page.deleted`), "Calendar events" ("Created", "Updated", "Deleted": `calendar_event.created`, `calendar_event.updated`, `calendar_event.deleted`) and "Routines and focus" ("Routine finished", "Focus session finished": `routine_run.finished`, `focus_session.finished`). Hovering a checkbox's label shows its event name. Then come the buttons "Add webhook" and "Cancel".

### Ending at once

An empty address is not sent; the browser asks for one. An address the browser's check rejects is not sent. With no event ticked the form still sends; the webhook is made but never fires. "Cancel" closes the form and sends nothing.

### Becoming extended

Typing or unticking changes the form only. Nothing is sent.

### While extended

The rest of Settings works. The list does not refresh by itself.

### Finishing

**Add.** The address is trimmed and sent with the ticked events. The server refuses an address that does not start with `http://` or `https://`, is not a valid address, is over 2000 characters, or whose host resolves to a private or loopback address (the error reads "Url points at a private or local address"), and refuses an unknown event. On acceptance the secret shows once in "New secret" (hint "It is shown once."), the new row is added at the end, the form closes and the address field clears (the ticks stay as they were). On refusal an error note shows the reason and the form is kept.

**Switch off or on.** Sends at once. If the server refuses, the switch goes back. A webhook that is off is kept and sends nothing.

**Remove.** Asks "Remove this webhook?" with the address as body and "Remove" and "Cancel". The row disappears when the server accepts. Removal cannot be undone and the secret is gone.

**What is sent.** When the server accepts a change that matches an event for an enabled webhook, it queues a request. The request is a POST of JSON with the event name, the workspace id, the record type and id, the record, the time sent, and `delivery_id`, a UUID that stays the same when a request is tried again, so the receiver can ignore one it already handled. The record is read when the request is sent, so it is `null` for a deleted task, note or calendar event, and for any record deleted before its request went out. Headers `X-Aquamarine-Event` (the event), `X-Aquamarine-Signature` (`sha256=` and the HMAC-SHA256 of the body with the secret) and `X-Aquamarine-Delivery` (the same id as `delivery_id`). The signature covers the body only, not the headers: a receiver that drops repeats should read the id from `delivery_id`, which the signature covers. Events: "task.created" and "task.updated" for a task (a task changed to done sends "task.completed" instead of "task.updated"; a deleted task sends nothing); "page.updated" for a page change; "routine_run.finished" when a routine run finishes; "focus_session.finished" when a focus session ends. A request that times out or cannot connect is tried again, up to four attempts in all; an answer with an error status (such as 500) is not retried. Redirects are not followed. The server checks the host again at delivery and does not send to a private or loopback address. When the receiving server answers, its status and the time are stored, and the row's hint adds them after the events, as in "task.created. Last answer 500, 2 h ago". A request that never got an answer stores nothing, so the hint keeps the previous answer.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Events ticked | Decide which events fire. | Changing them after adding is not possible; remove and add again. |
| Switched off | Nothing is sent. | Switching on sends from then on; events in between are not sent later. |
| Narrow window | Same. | No effect. |
| Web app or desktop app | Same. | No effect. |
| Encrypted workspace | Same. Records are sent readable to the address, including note text of a page that is not locked. Sealed fields are sent as the server holds them. Not confirmed. | No effect. |
| Owner or admin | The group is active. | No effect. |
| Member | The group is greyed out under "Only the workspace owner and admins can change these." | No effect. |
| Token scope | `read:settings` to list, `write:settings` to change; the token's user must be an owner or admin to change. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not close or clear the form. |
| Click outside | A confirmation dialog treats it as Cancel. | No effect. |
| Navigate away | The tab closes. A displayed secret is lost. | The typed address is lost. A request already sent completes. |
| Switch workspace | The list is read again for the other workspace. | The typed address is lost. |
| Window hidden or closed | Nothing to keep. | The typed address is lost. |
| Server unreachable | Reading fails with "Failed to load" and "Try again". | The action fails with an error note; the form is kept; nothing is queued. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | Cannot happen. | Cannot happen. |
| Changed elsewhere | Shown when the tab is opened again. | An action on a row removed elsewhere is refused as not found. |
| Deleted elsewhere | The row stays until the tab is reopened. | The action is refused as not found. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the "Webhooks" subpage. A secret that was shown is not recoverable; the user removes the webhook and adds it again.

## Interactions with other systems

**Permissions.** Every member can read the list through the API with `read:settings`, but the app greys the group out for a member. Only the owner and admins add, change and remove webhooks; the server answers "Only workspace admins can do that." to anyone else. A token acts as its user and needs `write:settings`.

**Encryption.** The address and secret are stored by the server. The records sent are not end-to-end protected by Aquamarine once they reach the address.

**Offline and sync.** Not queued. Requests are sent by the server, so they do not depend on the user's device.

**Other devices and members.** All members share the same webhooks.

**History and undo.** None.

**Containers.** Webhooks belong to the workspace.

**Archived and locked state.** Archiving a page is a page update and fires "page.updated". Not confirmed for locked notes.

**Workspace folder.** A change made in the folder and pushed becomes a normal write, and fires events like any other.

**Publishing.** No interaction.

**Extensions.** Extension records do not fire events.

**AI and MCP.** Changes made by AI or MCP fire events like any other change. An MCP client with `write:settings` can add webhooks if its user is an owner or admin.

**Notifications and webhooks.** This document owns webhooks. Notifications are in [notifications](../shell/notifications.md).

**Preferences.** None.

## Edge cases

- **Slow or failing server.** A timeout or connection error is retried, up to four attempts; an error status is not.
- **Private addresses.** An address whose host resolves to a private or loopback address is refused when saved and again at delivery. A server run with `AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS` on skips both checks; `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS` does not.
- **A host that changes later.** A host that resolved to a public address at save and to a private one later is refused at delivery, and the row shows nothing.
- **Many changes.** One request per change; there is no batching.

## Open questions and verification

- **README says this document covers testing.** There is no test action; the README line should change.
- **Not confirmed:** what encrypted fields are sent.
- Kept tests: client `clients/app/test/settings_sections.test.tsx` "shows a new webhook's secret once". Server: contract cases `settings/webhooks`, `settings/webhooks-refusals`, `settings/webhooks-delivery`; unit test `private_and_loopback_urls_are_refused_at_save` in `crates/aquamarine-server/src/routes/settings_webhooks.rs`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
