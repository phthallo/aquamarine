# Sync status

## Summary

The sync status is the button at the left of the footer bar along the bottom of the window. It shows where sync stands as a short line of text: "Synced 2 min ago · 3 waiting", "Offline · 3 waiting", "Syncing" or "Sync failed". Clicking it runs a sync at once instead of waiting for the next one. The mechanics of the outbox, the change feed and refusals belong to [records and sync](../foundations/records-and-sync.md); this document covers only what the button shows and does.

A status note also tells the user when the connection is lost and when it comes back. Notes are described in [notifications](notifications.md#status-notes) and the timings in [actions and input](../foundations/actions-and-input.md). Beside the status the footer also shows a "Reload to update" button that reloads the tab when the server is newer than the web app, and the running focus session. A tab left open across a deploy may ask for a lazily loaded file the server no longer has; the first such failure reloads the tab, and a second within a minute shows the note "Aquamarine was updated. Reload to get the latest version." with a Reload button instead of reloading again. While the tab is offline the same failure only shows "You're offline. Reload when you're back online." with a Reload button. In the web app, if the page's own entry script fails to load (during a deploy the old and new server both answer for about a minute), the page shows "Aquamarine didn't finish loading." with a Reload button instead of a blank page, and reloads on its own after 3 seconds. The same one-a-minute limit applies, so a second failure within a minute leaves the message up.

Before the app's code runs, in the web, desktop and Android apps, a check tests the browser for `color-mix()`, `:has()` and `CSS.registerProperty`, which together mean Chrome 111, Safari 16.4 or Firefox 128 or newer. If any is missing, the app does not start; the page shows "This browser is too old for Aquamarine. It needs Chrome 111, Safari 16.4 or Firefox 128, or newer; this one is <browser and version>." followed by the user agent and each test's result. The clause naming the browser is left out when the user agent names none of the three.

Unsent writes are kept in the browser's IndexedDB, apart from the record cache, and are kept through sign-out and a workspace switch ([records and sync](../foundations/records-and-sync.md)). If they cannot be saved there, the note "Couldn't save unsent changes on this device. Keep the app open until they sync." shows.

## The simple case

The user works for a while. The footer reads "Synced 1 min ago". They complete a task; the line stays the same, since the write is sent at once and accepted. They turn off Wi-Fi and rename a note: after the next send attempt the line reads "Offline · 1 waiting" and a note says "Can't reach the server. Changes are saved on this device and sync once you're back online." They turn Wi-Fi on. Within 30 seconds the line reads "Synced just now", and a note says "Back online."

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

1. "Offline", followed by " · N waiting" when N writes are queued.
2. "Sync failed".
3. "Syncing".
4. "Synced <relative time>", followed by " · N waiting" when N writes are queued. The time is relative to the last successful sync, for example "just now" or "2 min ago".
5. Nothing, when no sync has finished since the app opened.

So offline wins over failed, and failed wins over syncing. "N waiting" is shown only with "Offline" and "Synced"; during "Syncing" and after "Sync failed" the count is hidden.

### Finishing

When a sync finishes, the line shows "Synced just now". If the server could not be reached, it shows "Offline". If the server refused a write, the write is dropped, an error note shows the server's message for 6 seconds, and the line shows "Sync failed" ([records and sync](../foundations/records-and-sync.md#finishing)).

"Sync failed" stays until a later sync completes without error. It does not clear when the next write is accepted. Not confirmed whether the next full refresh also clears it; see Open questions.

**Back online.** When the state changes from offline to online, a note says "Back online." for 2.5 seconds. It shows only after an earlier offline note; the app opening online shows nothing.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Web app | Same line and behaviour. | No effect. |
| Desktop app | Same line and behaviour. | No effect. |
| Narrow window | The footer stays at the bottom of the window, below the main view, outside the drawer. | No effect. |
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
| Server unreachable | The line changes to "Offline" and the note appears. | Same. |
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

**Notifications and webhooks.** The offline and back-online messages are status notes ([notifications](notifications.md#status-notes)). They are not entries in the notifications list.

**Preferences.** None. The 30 second interval is fixed.

## Edge cases

- The count in "N waiting" is the number of queued writes, not the number of records.
- The line is empty only before the first sync; after that it always shows one of the four states.
- A relative time such as "2 min ago" is computed when the line is drawn. Not confirmed whether it refreshes while nothing else changes.

## Open questions and verification

- **Looks like a bug: "Sync failed" can stay after the cause is gone.** A refused write sets the error; a successful full refresh does not clear it. Only a later incremental sync does (`clients/app/src/store.ts`, `refresh` and `fail`).
- **Not confirmed:** whether a click on the line during a running sync queues another sync.
- **Not confirmed:** whether "Back online." shows when the app starts offline and later connects.
- Kept tests: `clients/app/test/store.test.js` "keeps writes made while the server is down and sends them in order when it is back" covers the queue the line counts; it is listed by [records and sync](../foundations/records-and-sync.md#open-questions-and-verification). No kept test reads the footer text.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
