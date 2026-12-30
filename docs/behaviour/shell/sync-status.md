# Sync status

## Summary

The sync status is the button at the left of the footer bar along the bottom of the window. It shows where sync stands as a short line of text: "Synced 2 min ago, 3 changes waiting", "Offline, 3 changes waiting", "Syncing" or "Sync failed". Clicking it runs a sync at once instead of waiting for the next one. The mechanics of the outbox, the change feed and refusals belong to [records and sync](../foundations/records-and-sync.md); this document covers only what the button shows and does.

A phone has no footer bar. It says "Offline" under the title in the header instead ([losing the connection](#losing-the-connection)). Beside the status the footer also shows a "Reload to update" button that reloads the tab when the server is newer than the web app. A tab left open across a deploy may ask for a lazily loaded file the server no longer has; the first such failure reloads the tab, and a second within a minute shows the note "Aquamarine was updated. Reload to get the latest version." with a Reload button instead of reloading again. While the tab is offline the same failure only shows "You're offline. Reload when you're back online." with a Reload button. In the web app, if the page's own entry script fails to load (during a deploy the old and new server both answer for about a minute), the page shows "Aquamarine didn't finish loading." with a Reload button instead of a blank page, and reloads on its own after 3 seconds. The same one-a-minute limit applies, so a second failure within a minute leaves the message up.

Before the app's code runs, in the web, desktop and Android apps, a check tests the browser for `:has()`, container queries and `dvh` units, which together mean Chrome 108, Safari 16 or Firefox 121 or newer. If any is missing, the app does not start; the page shows "This browser is too old for Aquamarine. It needs Chrome 108, Safari 16 or Firefox 121, or newer; this one is <browser and version>." followed by the user agent and each test's result. The clause naming the browser is left out when the user agent names none of the three.

Unsent writes are kept in the browser's IndexedDB, apart from the record cache, and are kept through sign-out and a workspace switch ([records and sync](../foundations/records-and-sync.md)). If they cannot be saved there, a [warning](#losing-the-connection) shows until they are saved or sent.

## The simple case

The user works for a while. The footer reads "Synced 1 min ago". They complete a task; the line stays the same, since the write is sent at once and accepted. They turn off Wi-Fi and rename a note: after the next send attempt the line reads "Offline, 1 change waiting". They turn Wi-Fi on. Within 30 seconds the line reads "Synced just now".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty: app opened, no sync yet
    Empty --> Syncing: first sync starts
    Synced --> Syncing: 30 s timer, window visible, click on the button
    Syncing --> Synced: sync succeeds
    Syncing --> Offline: server cannot be reached
    Syncing --> Failed: a write is refused
    Offline --> Syncing: next sync, network back, window visible, click
    Failed --> Syncing: next sync
    Failed --> Synced: next incremental sync succeeds
```

### Starting

The line is always on screen in the footer. A sync starts by itself every 30 seconds, when the window becomes visible, when the system reports that the network is back, and when the user clicks the line.

### Ending at once

A click while a sync is already running does nothing visible: the line already reads "Syncing". Not confirmed whether the click queues a second sync.

### Becoming extended

The line changes to "Syncing" and its icon spins. Offline and failed states change the colour of the line: offline in the warning colour, failed in the danger colour.

### While extended

The line shows the first of these that applies:

1. "Offline", or "Can't sync" when the device has a connection and the server doesn't answer, followed by ", N changes waiting" when N writes are queued.
2. "Sync failed: " and the reason.
3. "Syncing".
4. "Synced <relative time>", followed by ", N changes waiting" when N writes are queued. The time is relative to the last successful sync, for example "just now" or "2 min ago".
5. Nothing, when no sync has finished since the app opened.

So offline wins over failed, and failed wins over syncing. "N changes waiting" is shown only with "Offline" and "Synced"; during "Syncing" and after "Sync failed" the count is hidden.

### Finishing

When a sync finishes, the line shows "Synced just now". If the server could not be reached, it shows "Offline"; a gap of a few seconds, as during a deploy, is waited out as "Syncing" ([records and sync](../foundations/records-and-sync.md#finishing)). If the server refused a write, the write is dropped, an error note shows the server's message for 6 seconds, and the line shows "Sync failed" ([records and sync](../foundations/records-and-sync.md#finishing)).

"Sync failed" stays until a later sync completes without error. It does not clear when the next write is accepted. Not confirmed whether the next full refresh also clears it; see Open questions.

### Losing the connection

"Offline" means that the device has no connection. When it has one and the server doesn't answer, every place below says "Can't sync" instead.

**In a wide window** the footer line changes to "Offline" at once. No note shows when the connection goes or comes back.

**On a phone** a small line under the title in the header says "Offline, 2 changes waiting", or "Offline" when nothing waits. Where that doesn't fit, it is shortened to "Offline, 2 waiting", then to "Offline". Where not even the word fits beside its icon, the word takes the title's place, or the icon alone where the word is too wide for that (an e-ink screen 320 px wide). The header keeps its height and the page doesn't move.

- The line shows once the connection has been gone for 4 seconds in a row with the app on screen. Hiding the app takes the line away, and the time starts over when the app is opened again. Shorter breaks show nothing, and waiting changes are still sent when the connection returns.
- "Retry" on a failed sync, and "Sync now" in the command list, show the line at once if the server can't be reached.
- The line goes as soon as the connection is back. The header is hidden while its search field is open, so the line is too. Sheets and full-screen views cover it.

**Changes held only in memory.** When this device couldn't save some unsent changes, a [status note](notifications.md#status-notes) warns at every width: "Some changes aren't saved on this device yet. Keep the app open until they sync." It shows at once if the server can't be reached, and otherwise after the changes have waited for 4 seconds. It stays until they are saved on the device or sent, also over an open sheet. Another note takes its place for that note's time, then the warning shows again.

**Screen readers** hear "Offline" when the line shows. When the server answers again they hear "Back online", or "Syncing again" after "Can't sync", but only if the line or the warning showed. The warning is read once.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Web app | Same line and behaviour. | No effect. |
| Desktop app | Same line and behaviour. | No effect. |
| Narrow window | There is no footer. "Offline" shows under the title in the header, a failed sync as a row under the header, and the full line in the More button's sheet. | No effect. |
| Encrypted workspace | Same. | No effect. |
| Member without write permission | Writes are refused, so the line shows "Sync failed" after a write. | No effect. |
| Never synced since start | The line is empty. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. A sync has no cancel. |
| Click outside | No effect. | No effect. |
| Navigate away | No effect. The footer stays on screen in every screen. | No effect. |
| Switch workspace | The line is empty until the new workspace has loaded, then shows its state. | A sync for the old workspace may still finish; its answer is ignored. Queued writes are discarded ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | A sync runs when the window becomes visible. Whether the 30 second timer keeps running while hidden is not confirmed. | Same. The outbox is kept on this device. |
| Server unreachable | The line changes to "Offline". | Same. |
| Signed out | The app returns to sign-in; the line is gone. | Same. |
| Key unavailable | Writes that need a key are refused, so the line shows "Sync failed". | Same. |
| Changed elsewhere | The next sync brings the change; the line shows "Synced just now". | Same. |
| Deleted elsewhere | A later write to it is refused and the line shows "Sync failed". | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A refused write for lack of permission shows the server's message and the line shows "Sync failed".

**Encryption.** A write sealed on this device that fails for lack of a key is refused as any other write.

**Offline and sync.** This document shows the state; [records and sync](../foundations/records-and-sync.md) owns the mechanics.

**Other devices and members.** Their changes arrive on the next sync; the line gives no sign of them.

**History and undo.** None. The line does not list the waiting writes.

**Containers.** The line belongs to the current workspace. Switching workspace resets it.

**Archived and locked state.** No interaction.

**Workspace folder.** The folder is written after every sync; the line does not show folder state.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** No interaction.

**Notifications and webhooks.** Losing the connection adds nothing to the notifications list.

**Preferences.** None. The 30 second interval is fixed.

## Edge cases

- The count in "N changes waiting" is the number of queued writes, not the number of records.
- The line is empty only before the first sync; after that it always shows one of the four states.
- A relative time such as "2 min ago" is computed when the line is drawn. Not confirmed whether it refreshes while nothing else changes.

## Open questions and verification

- **Looks like a bug: "Sync failed" can stay after the cause is gone.** A refused write sets the error; a successful full refresh does not clear it. Only a later incremental sync does (`clients/app/src/store.ts`, `refresh` and `fail`).
- **Not confirmed:** whether a click on the line during a running sync queues another sync.
- Kept tests: `clients/app/test/store.test.js` "keeps writes made while the server is down and sends them in order when it is back" covers the queue the line counts; it is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification). `clients/app/test/shell_routes.test.tsx` "losing the connection on a phone" covers the line under the title, the 4 seconds and the warning.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
