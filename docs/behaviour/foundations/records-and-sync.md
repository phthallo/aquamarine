# Records and sync

## Summary

Everything the user makes in Aquamarine is a record (see the [glossary](../glossary.md#records-and-sync)): tasks, projects, pages, routines, focus sessions, calendar events, notifications, preferences and extension records. Each belongs to one workspace. The server holds the record of truth; each device keeps a copy of the current workspace's records so the app opens with data and keeps working while the server cannot be reached.

Every change the user makes follows the same path: it is applied on this device at once, queued in the outbox, sent in order, and then accepted, refused, or (for note bodies) answered with a conflict copy. Changes made elsewhere arrive through the change feed. This document owns that path, its timings, and what is kept or lost when the session or workspace changes. The sync status in the footer bar along the bottom of the window ([sync status](../shell/sync-status.md)) shows where it stands ("Synced 2 min ago, 3 changes waiting", "Offline, 3 changes waiting", "Syncing", "Sync failed").

## The simple case

The user completes a task. The checkbox fills at once and the task moves to Done. In the background the write is sent; when the server accepts it, nothing visible changes. Thirty seconds later the client asks the server what changed since it last looked, and a task another member added appears in the list.

## The interaction, event by event

The action here is one write, from the user's commit to the server's answer.

```mermaid
stateDiagram-v2
    [*] --> SavedLocally: user commits a change
    SavedLocally --> Queued: added to the outbox
    Queued --> Sent: it is the oldest waiting write and the server is reachable
    Sent --> Queued: server unreachable (kept)
    Sent --> Accepted: server applies it (commit)
    Sent --> Refused: server rejects it (discard, record reverts)
    Sent --> ConflictCopy: note body changed elsewhere since this device read it
    ConflictCopy --> Accepted: server's body saved as a copy, this device's body saved on the page
    Queued --> Held: sign-out, 401 or workspace switch (kept for the same person and workspace)
    Held --> Queued: same person opens the same workspace again
    Queued --> Lost: workspace deleted (discard)
    Accepted --> [*]
    Refused --> [*]
```

### Starting

A write starts when a feature commits a change. The change is applied to the record on this device in the same instant, so every screen showing that record redraws before anything is sent. A record created on this device gets a local id and appears in lists at once.

The same instant, the write joins the end of the outbox. The outbox is saved on this device in the browser's IndexedDB (in the desktop app too), apart from this device's copy of the records, under the server, workspace, person and tab (`<server>|<workspace>|<person>|tab-<id>`). The copy of the records is per workspace: the `localStorage` keys `snapshot:`, `cursor:` and `refreshed_at:` each end in `<server>|<workspace>`, and a tab writes only its own workspace's keys, only while storage holds its own session. A switch keeps the copy of the workspace left and shows the copy of the one opened, also offline, until its refresh lands. When `localStorage` is full, the copies of other workspaces are deleted except the one refreshed most recently, and the save is tried once more; a failed snapshot save never stops a write from being sent. The change feed position (`cursor:`) is written only with the copy it belongs to; after a copy that could not be saved, `refreshed_at:` is removed, so the next start refreshes in full. A copy made by an earlier version under single keys is moved over at start; the single keys are deleted only once the new ones are written, and until then the copy is read from them. Each tab holds a Web Lock for its tab id. When a tab loads its outbox, and again at the start of each sync (coming back online starts one), it takes over the outboxes of closed tabs for the same server, workspace and person (and one with no tab part from an earlier version, and ones kept before the person was known), under a lock for that workspace. The writes are merged in the order they were queued, and the merged outbox is written and the ones taken over deleted in one IndexedDB transaction, so a crash cannot keep a write twice. Writes kept before the person was known are taken, or dropped with the person's own for a workspace they left, only by the person who last used that workspace on this device, as recorded in `localStorage` (`last_person:<server>|<workspace>`, kept through sign-out, and in the web app through a sign-in that brings a new session). When no person had used it here, the record names the session instead (`session_mark`, deleted at sign-out, and in the web app by a sign-in that brings a new session), so the writes go to whoever signs in before that session ends, and to no one after. The record goes when that person's kept writes for the workspace are dropped, or the workspace is deleted. When a person whose they are not loads an outbox for that workspace, in the web app or the desktop app, those writes are deleted from this device first, before that person is recorded, so they are never sent under another person's sign-in. Until then they stay on this device. The sign-in screen counts them ("N changes in <workspace> weren't sent. Sign in as the same person and open <workspace> to send them.") from the sign-out that kept them until another session's count replaces it or they are deleted; in the web app a sign-in that brings a new session keeps the count only when it is the signing-in person's. The sign-in screen offers no way to discard them, since the person signing in may not be the one who made them; they also go when the workspace is deleted on this device. Without the Web Locks API no tab can tell that another is closed, so a tab takes over only its own outbox, ones it kept under a new key, and the one from an earlier version; a closed browser tab's outbox then stays on this device unsent rather than risk being sent twice. The desktop app has one window and keeps its tab id in `localStorage`, so each start reads the outbox the start before kept. A second copy of the desktop app started while one runs (the first holds a lock on `instance.lock` in the app's data folder) keeps its tab id for that start only and takes over no outbox but the ones it kept itself, since it cannot see the first copy's Web Locks. Its own unsent writes are taken over by a later start once it has closed. When the person loses a workspace, the open desktop window's own kept writes for it are dropped like a closed tab's. A duplicated tab, which copies the tab id, takes a new id before it keys its outbox. A full local storage, or the web page clearing its storage for a new token, therefore does not take it; that clearing also keeps the outboxes saved in `localStorage` (`outbox:` keys) when IndexedDB could not be used, except that one kept before the person was known stays only when the person signing in is the one who last used that workspace. It survives closing the app, reloading the page, signing out and switching workspace. Where the workspace encrypts, the saved writes are sealed. A write that has to be sealed and cannot be (the keys did not load) is never saved plain: it and every write after it are held only in memory. If saving fails, or a write is held only in memory, the note "Couldn't save unsent changes on this device. Keep the app open until they sync." shows once (while offline, [the offline warning](../shell/sync-status.md#losing-the-connection) shows instead), and the unsent changes exist only in memory. While writes are held in memory, closing the web page asks the browser's "Leave site?" question. Closing the desktop window saves and hides it to the tray; the app keeps running, so nothing is lost and nothing is asked. The tray's Quit waits up to three seconds for the save; if anything is still not kept on this device then (writes held in memory, a save still running, capture messages not kept), the window shows, comes to the front and asks "Quit and lose unsaved changes?" ("Some changes aren't saved on this device yet. Keep the app open until they're saved or synced.") with "Quit anyway" and "Keep open". The app keeps running unless "Quit anyway" is chosen, and another Quit while the question is open does nothing. When the window does not answer a Quit at all within five seconds, the app ends anyway. That holds for each Quit, so a window that stopped responding after the question showed is ended by the next Quit.

A few writes do not go through the outbox and wait for the server instead: onboarding steps, sign-in, workspace creation and deletion, publishing, extension records, routine run actions (start, resume, Done, Skip, Later, Stop), autoplan, title parsing, and settings forms that call the server directly. Their documents say so.

### Ending at once

When the server is reachable and the outbox was empty, the write is sent immediately. A write the user undoes before it is sent is still sent, followed by its undo; writes are not merged, except that a burst of preference changes is folded into the one preference write still waiting.

### Becoming extended

A write becomes extended when it cannot be sent at once: the server is unreachable, or earlier writes are still ahead of it. The sync status shows "N changes waiting".

### While extended

- **Order.** Writes are sent one at a time, oldest first. A write to a record created on this device waits for that record's create, and is sent with the server's id once the create is accepted.
- **Unreachable.** If the server cannot be reached, sending stops and the write stays first in the outbox. The status shows "Offline, N changes waiting". While some writes are held only in memory, a warning also shows ([sync status](../shell/sync-status.md#losing-the-connection)). Sending resumes on the next sync (every 30 seconds), when the system reports the network is back, or when the window becomes visible.
- **Local wins while waiting.** A record with a write still waiting keeps this device's version. The change feed and full refreshes do not overwrite it; the server's version arrives with the answer to the write.
- **Newer local edits win.** If the answer to an older write arrives while a newer write to the same record is still waiting, the older answer is ignored, so the screen never steps back to an older value.
- **Reading while offline.** Screens show this device's copy. The calendar is built from the last fetched ranges (the last 12 date ranges are kept) and this device's tasks. The daily note, cached pages and search over this device's records work offline.

### Finishing

- **Accepted.** The write leaves the outbox. The record takes the server's version, including a server id for a record created here. Nothing visible changes unless the server changed something itself (for example parsed a title).
- **Refused.** Any answer other than "unreachable" or "signed out" refuses the write: invalid data, not allowed, not found, too long. The write leaves the outbox, the record on this device goes back to the server's version (a record the server no longer has disappears), and an error note shows the server's message for 6 seconds. Writes after it are still sent. If a refused change to a task's notes has a later one waiting, the later one also carries the refused text.
- **Refused create: a draft.** A new note, folder, section, task, subtask or capture the server refuses stays on this device as a draft with its typed text. It shows "Not saved" with the server's reason: in the notes tree and the subtask list (reason on hover), and as a line at the top of the note or task editor. A task shows "Not saved: <reason>" with "Try again" and "Discard" under its title in every Lists view (compact cards too), on Today's timeline and in the Task list widget; in This week its row reads "Not saved" instead of its time, with the reason on hover; a timed task's calendar block has a dashed red outline and reads "Not saved" instead of its time. No error note is shown for a refused draft, and the sync itself is not marked failed: the sync status adds "· N not saved", and on a phone a banner under the top bar reads "1 change not saved" (or "N changes") with "Show", which opens the first one still on this device (for a capture whose first task was deleted, the next of its tasks). A refusal for want of an encryption key still shows its note with "Open settings". The create waits in the outbox, with the writes made to the draft since, and counts among the changes that have not synced when signing out. Saving the task, renaming the subtask, or "Try again" on the note sends it again with the record as it now reads; refused again, it stays a draft. "Discard" on the note, or deleting it, drops it without sending anything. "Discard" on a task (its line or the task editor) shows "Discarded <title>" with Undo, and the draft is dropped once the Undo window ends, as a delete is. In an encrypted workspace the draft and its queued create are kept sealed on this device like any unsent write, and are sent sealed; after a restart, trying again waits until this device can open the draft. A new project the server refuses is not a draft: its form stays open with the typed values and the reason. Routines and events refused on create still disappear.
- **Encryption turned on elsewhere.** If the server refuses a write because the workspace has since become encrypted, the client reloads the keys and tries that write once more, sealed. If that fails too, the write is refused as above.
- **Trash after publishing elsewhere.** If a delete of a page meets a page that another device published since, the delete is refused with "Not archived: this note was published from another device."
- **Conflict copy.** Only an edit of a note's body or of a task's notes is checked for conflicts when the outbox sends it. For a note body: if the note on the server was updated in any way since this device last read it (the check compares its updated time, so a title, tag, folder or favorite change elsewhere counts), and the server's body differs from the body being sent, the lines and words that only one side changed are merged into the note. When both sides changed the same text, the server's body is saved as a new note titled "<title> (conflict copy)" at the top level of the tree, then this device's body is saved on the original note. Both appear after the next sync. A task's notes are merged the same way when the server's notes are not the ones the edit started from, but with no copy: where both sides changed the same text, the task keeps both versions, this device's first. A line that neither side removed always stays. In long notes that both sides changed a lot, the task keeps this device's order, and the lines added elsewhere go at the end. When the task changes on the server while the edit is sent, the edit is merged and sent again, up to two more times; after that it stays queued and is tried again later. Notes that an extension changes are merged the same way. A change queued by a version of the app that didn't keep the earlier notes is sent without a merge. Title, icon, tags and every other field, and every other kind of record, are last-write-wins with no copy. See the conflict copies document.

### The change feed

While the window is visible the client holds one live stream from the server (`GET /api/v1/live`). It carries change notices, each only the newest change id and the record types, never record text, the text of the user's own AI runs while AI is on, and an empty notice when what [Working now](../today/working-now.md) lists for the user changed. A notice newer than the client's last read starts a sync at once. Without the stream (it failed, the server is older, or the window is hidden), a focused window syncs every 5 seconds; with it, only the 30-second sync runs. The stream reconnects after 1 to 60 seconds and syncs once on reconnecting, and the server closes each stream after 5 minutes so that sign-out and scope changes take effect.

Every 30 seconds while signed in to a workspace, on a change notice, and when the window becomes visible, the client sends the outbox and then reads the change feed: the records changed since its last read. Each change replaces this device's copy unless that record has a write waiting. A deleted record disappears. Preference, onboarding and tag colour changes cause the profile to be read again. A change to a task, page, project or routine causes Today to be read again.

On start, if this device's copy is less than 24 hours old the client continues from the feed; otherwise it fetches every record again. The server keeps the feed for 90 days.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Web app | Same path. The copy is kept in this browser's local storage for this site, one per workspace, and the outbox in its IndexedDB, one per tab. | No effect. |
| Desktop app with a workspace folder | Same path. After every change the workspace folder is written from this device's copy; edits made in the folder become writes. | No effect. |
| Encrypted workspace, key on this device | Page titles and bodies (and encrypted collections) are sealed before sending; the server sees ciphertext. Changing only a title sends the body too, sealed with it. | No effect. |
| Encrypted workspace, no key on this device | Writes that need sealing are refused (see Finishing). | No effect. |
| Member without permission, or a token without the scope | Writes are refused. | No effect. |
| Preference writes | A burst of changes becomes one write. | Later changes fold into the waiting write. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen: a committed write has no cancel. | Cannot happen. |
| Click outside | No effect. | No effect. |
| Navigate away | No effect. The write continues. | No effect. |
| Switch workspace | Every way off a workspace (switch, making a new workspace, accepting an invitation, sign-out, a 401, a removed or deleted workspace, the shared token changing in another tab) runs one routine. When the server can be reached (switch, sign-out), the write being sent gets its answer (up to 10 seconds) and capture messages being written land (up to 3 seconds). After a 401 or a removed workspace it waits at most 3 seconds for the write being sent, and after a token change it waits for none. Then open editors queue their drafts, held deletes (the Undo window of tasks, projects, routines, tags and workflows) end and are queued or sent, the outbox is kept under the workspace's own key, and the records and undo history are cleared. A tag or workflow delete goes straight to the server, so it is sent only to the workspace it was made in, while that workspace is open; after a 401 or a token change it is not sent, and the tag or workflow stays. A note editor whose save was still waiting on the encryption check queues its text at once, in the workspace left. A failure while keeping does not stop the change. A workspace that is gone keeps nothing. Capture messages not yet written are kept for the workspace left, including ones sent just before the leave. A write still on its way that has not been sealed or sent yet stops and stays queued for the old workspace: it is never sent there plain, or sealed with the new workspace's keys. The note editor and the event sheet write nothing into the next workspace. The encryption keys and the list of encrypted collections are the new workspace's from the moment it opens; until its keys load, the collections this device saw encrypted before are treated as encrypted. Each tab of the web app holds its own workspace (in that tab's `sessionStorage`); the shared `account` key only names the workspace the next tab or start opens. A web address of the form `/<workspace>/app` opens that workspace instead, and the address follows the workspace the tab has open. When another tab opens a different workspace, this tab changes nothing. When another tab removes or replaces the shared token, this tab signs out the ordinary way, keeping its unsent writes for the same person and never sending them with the other token. | The old workspace's queued writes stay saved on this device, apart from the new workspace's, and are sent when the same person opens that workspace again. They are not sent while another workspace is open. No warning is shown. Deleting a workspace discards its queued writes, also with no warning. |
| Window hidden or closed | The outbox is saved on this device and sent when the app next runs signed in to the same workspace. Held deletes (the Undo window) are sent only when the page really goes (pagehide, desktop window close), with keepalive for the deletes sent straight to the server (tags, workflows). Hiding the page keeps them undoable while their Undo window runs; hiding it after the window ran out (its timer stopped in the background) sends them then, as a mobile browser may close a background tab without a pagehide. | Same. |
| Server unreachable | The write becomes extended. | Stays queued; sending resumes as described above. |
| Signed out | Sign-out and a 401 answer forget the token and every workspace's copy of the records on this device (only while storage still holds this tab's own session), and keep the queued writes. They are sent once the same person signs in to the same workspace again; the sign-in screen says "N changes weren't sent." A different person or workspace does not send them. Sign-out from Settings and the palette, and from the profile, workspace, folder and onboarding screens when writes are waiting, asks "N changes haven't synced yet" first. | Same. |
| Key unavailable | The write is refused and the record reverts. | Same. |
| Changed elsewhere | Not visible until the write is answered: this device's version is kept while it waits. Last write wins, except note bodies (merged, or a conflict copy) and task notes (merged). | Same. |
| Deleted elsewhere | The write is refused (not found), the record disappears on this device. | Same. |
| Input changes | No effect. | No effect. |

After an interrupt the user is left with this device's copy as the outcome above describes, and the sync status shows how many writes are still waiting.

## Interactions with other systems

**Permissions.** The server checks role and token scope on every write. A refused write reverts locally with the server's message.

**Encryption.** Sealing happens on this device as the write is sent, not when it is queued. A workspace that becomes encrypted elsewhere makes the next write reload keys and retry once. See the [privacy model](../../privacy-model.md).

**Offline and sync.** This document owns it.

**Other devices and members.** Their changes arrive within a second while the live stream is open, otherwise within 5 seconds in a focused window and 30 seconds in another, or when the window becomes visible. While this device has a write waiting for the same record, their change is not shown until that write is answered. Some preferences belong to the member (look, layout, click, sidebar and report email choices), and the rest to the workspace: a workspace preference changed by one member reaches every member, a member's own does not ([preferences](../settings/preferences.md)).

**History and undo.** The outbox is not a history. A refused write cannot be retried by the user; they make the change again.

**Containers.** Records belong to one workspace. Switching workspace clears the records in memory and starts a full fetch of the new one. The copy of the workspace left is kept, and so are its unsent writes.

**Archived and locked state.** Archived records stay records and sync like any other. Locked records sync as ciphertext and show as locked.

**Workspace folder.** The folder is written from this device's copy after every change; task lists are written, the files of deleted notes removed and notes archived from it only after a sync. Two removals happen at once: the file of a note renamed or moved on this device, offline too, moves to its new path, and the file of a note made on this device and then dropped (discarded, or refused by the server) is removed, unless it was edited since ([workspace folder](../workspace-folder/workspace-folder.md)). A file edited in the folder becomes a write. A push from the folder that fails leaves the file as it is, and the next pass tries again.

**Publishing.** Publishing and unpublishing go straight to the server. A note published with edits still queued is published with those edits.

**Extensions.** Extension records are not in the outbox; extensions call the server directly. An extension token minted after the workspace changed is revoked at once. A change to any extension record in the feed tells open extension views to read again.

**AI and MCP.** Changes made by the AI on the server or by an MCP client arrive through the change feed like any other device's changes.

**Notifications and webhooks.** Webhooks fire when the server accepts a write, not when it is queued.

**Preferences.** Preference changes apply at once, fold into one waiting write, and are laid over the server's values until sent, so they do not flicker back.

## Edge cases

- A record created and then deleted on this device before its create was sent is forgotten without anything being sent (blank new notes use this).
- A refresh started before a workspace switch does not put its records into the new workspace.
- A refresh asked for during a sync runs once that sync ends.
- A capture line the server splits into several tasks: the local task becomes the first, the others appear when accepted.
- A focus session run while offline is sent with its own start and end times.
- Writes made on this device while offline do not produce conflict copies against themselves.

## Open questions and verification

- **Looks like a bug:** deleting a workspace discards its queued writes without warning ([bug triage](../bug-triage.md), #1). Switching, signing out and a 401 keep them.
- Not confirmed: a 401 while the desktop keychain is locked is ignored, so nothing is held or sent until the keychain opens.
- A write refused for an invalid value gives the user no way to see what they had typed; the record reverts. Confirm this is intended.
- How long a write being sent waits before it counts as unreachable is set by the platform's network stack; not confirmed.
- Kept tests (`clients/app/test/store.test.js`): "still switches, and sends the next workspace's writes, when keeping the last one's fails"; "sends a workflow delete still in its Undo window to the workspace left, before the switch"; "drops the token on 401"; "a 401 on a write signs out, keeps the unsent write and sends it once the same person signs in again"; "keeps unsent writes through sign-out for the same person only"; "keeps a workspace's unsent writes through a switch and sends them on the way back"; "keeps the outbox apart from the snapshot, so it outlives a dropped snapshot"; "says unsent changes are at risk when the outbox cannot be saved"; "a refresh started before a workspace switch does not land in the new one"; "sign out clears local state even when the server call fails"; "applies the change feed and refetches today when records change"; "picks up a theme and onboarding finished on another device"; "folds a burst of preference changes into one write without flickering back"; "keeps a page body across list refreshes and feed updates"; "restores the snapshot before the first sync"; "starts from the change feed after a recent refresh and refetches everything after an old one"; "keeps writes made while the server is down and sends them in order when it is back"; "shows the calendar while the server is down, from the last fetch and the tasks on this device"; "keeps calendar event writes made while the server is down and sends them once it is back"; "reorders and archives projects locally and sends the writes, with the new project's server id, once back online"; "queues routine, page and task actions offline and sends them in order, with a new task's server id in the reorder"; "runs a focus session and marks notifications offline, sending the session with its own times once back"; "opens the daily note, a cached page and search from this device while the server is down"; "keeps a newer local edit when the answer to an older write arrives"; "puts a record back to the server's version when the write is refused"; "keeps a refused task as a draft until a fixed title is sent, and sends nothing for a discarded one"; "keeps every line of a refused list capture as a draft, and sends the lines as they read once retried"; "keeps a page out of the trash when it was published from another device before the trash flushed"; "publishes a page with the edits still queued on this device". `clients/app/test/two_tabs.test.ts`. `clients/app/test/leave.test.tsx` "on %s, keeps the open draft, the held delete and the queued write for the workspace left, and puts none of them in the next". `clients/app/test/save_on_close.test.ts` "keeps a delete undoable while the page is only hidden, and sends it once the page goes"; "on Quit asks after three seconds when sealing hangs, and ends the desktop app only if told to quit anyway". Conflict copy tests belong to the conflict copies document. Contract cases (`crates/aquamarine-contract/tests/cases/sync.rs`): "sync/create-repeats-answer-the-record", "sync/page-update-refuses-stale-base", "sync/changes-reset-after-prune".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
