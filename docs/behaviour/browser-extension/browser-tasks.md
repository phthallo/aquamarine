# Browser tasks

## Summary

A browser task is work that the AI does on websites in visible tabs of the member's own browser. The AI suggests one under an answer, and the member starts it. The app shows the task's sites and steps, what waits for the member, and the results, which the member adds to a canvas or discards.

The steps run in the browser extension's Task tab. Sites, permissions and saved logins are chosen there, and every approval is given there. The app never approves a step.

## The simple case

The user asks the AI bar to compare the prices of two laptops. Under the reply a card shows the title "Laptop prices", the request, the sites when the user named some, and "Saves to: A new canvas". The user presses "Start". The card says "Finding sites", then lists the sites with "Open browser". That opens the Task tab, where the user allows the sites and starts. The card lists each site with its last step, and "Now", "Next" or a tick. When the task ends the card shows a reply and one row for each result. "Add to canvas" makes the canvas, and the card links to it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Suggested: the AI suggests a task
    Suggested --> Cancelled: Cancel
    Suggested --> Planning: Start (commit)
    Cancelled --> Planning: Start again (commit)
    Planning --> Ready: the sites are chosen
    Ready --> Running: Open browser, then allow the sites in the Task tab
    Running --> Paused: Pause
    Paused --> Running: resume in the Task tab
    Running --> Ended: finished, failed or out of time
    Planning --> Ended: Stop
    Ready --> Ended: Cancel
    Running --> Ended: Stop
    Paused --> Ended: Stop
    Ended --> Added: Add to canvas (commit)
    Ended --> Discarded: Discard
    Ended --> Planning: Start again, after a failure or an early end without results
```

### Starting

The AI can suggest a task only when the member could start one: AI is on, and the chosen model is one that the server can reach. A suggestion starts nothing.

"Saves to" names the canvas that the conversation started on, or else the canvas on screen, or else "A new canvas".

### Ending at once

"Cancel" on a suggestion leaves the line "Cancelled “Laptop prices”" with "Start again". Nothing is sent to the server. The device remembers the last 50 suggestions that were started or cancelled, so a card looks the same when the answer is opened again.

### Becoming extended

"Start" makes the task on the server, which chooses the sites. "Open browser" opens the Task tab. The task then belongs to that browser. "Open browser" is offered again while the task is paused and no Task tab is connected. In the same browser it opens the task again, paused, and the member resumes it there. In another browser the Task tab says "Already started in another browser".

### While extended

The card shows one line of status, then what waits for the member, the buttons, and the sites:

| Status | When |
|---|---|
| Finding sites | The server is choosing the sites. |
| Ready to open | The sites are chosen and the Task tab has not opened. |
| Start it in the Task tab | The Task tab is open and waits for the member to start. |
| Running in your browser | Steps are being taken. |
| Waiting for you in the Task tab | A step needs an approval or an answer. The card says which, such as "Pay on shop-a.example: “Place order”, 349.00 EUR" or "Press “Accept and continue” on shop-b.example". |
| Paused. Resume in the Task tab | The task is paused, and the Task tab is connected. |
| Paused. The Task tab isn't connected | The Task tab closed or lost its connection. |
| Can't reach the server | The first request failed, or the last two did, so the rest of the card may be out of date. |

Each site has its last step in fixed words, such as "Read the page" or "Filled in a field". Text from the page and typed values are not part of a step. The label and the total of a waiting approval come from the page, and show as plain text.

"Pause" and "Stop" act from the app. Resuming is done in the Task tab.

### Finishing

The card shows the reply, or the error of a failed task, then "Add to canvas" and "Discard", then the results. When the canvas already exists, "Adds to" names it. Each result has a name, what its price is made of, a link to the page it was read on, and the total. "Add to canvas" adds one card for each result to the canvas and leaves "Added to …" with "Undo". "Discard" leaves "Discarded". A task that was stopped or ran out of time still offers the results it had saved.

"Start again" under the answer makes a new task from the same suggestion. It is offered after a failure, and when a task ended before it finished and left no results: it was stopped, was not started within a day, was paused too long, or reached its limit of steps or time.

## Where else a task shows

**Working now** lists a task from its start until it ends, with "finding sites", "ready to open", "2 of 4 sites", "needs you" or "paused", and the site at work with its last step. The title opens the task in a sheet beside the screen, with the same content as the card. A failed task is also under "Recently finished", and its row opens the same sheet. A task that could be started again has one button there. On the device that started it, "Open in AI chat" opens the conversation that suggested the task, with the card and its "Start again" in view. Another device does not know that conversation, so there, and when the conversation was deleted, the button is "Start again". It makes a new task from this one's request and sites, whose results go on a new canvas, and the sheet then shows it. A phone that did not start the task has no button, as a task starts from a computer.

**Needs you** has a card for a task that waits for an approval or an answer. "Open task" opens the same sheet. The results of an ended task wait there too until they are added or discarded, with the same two buttons above them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Touch screen | Buttons are 44 px high, and a site's row 56 px. "Pause" and "Stop" share the width. | No effect. |
| Phone or Android tablet | A suggestion says "Start it from a computer" and has no "Start", "Start again" or "Open browser". A task started on a computer can be watched, paused and stopped, and its results added. When no Task tab is connected, a paused one reads "Paused. Open it from a computer". | No effect. |
| E-ink | The card has a border. Its buttons are 48 px high. | No effect. |
| Encrypted notes | The app that starts the task runs it: that app asks the model, and the server can read nothing of the pages. "Open browser" shows in that window only. "Start" fails with a notice when this device has no key for the notes, or when the app can't call the model, as a web page can call only Anthropic and OpenAI. | The task ends 15 minutes after that window was closed or reloaded, with "The task stopped because the app that ran it was closed.". The results it had saved are still offered. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sheet. | Closes the sheet. The task goes on. |
| Click outside | No effect. | No effect. |
| Navigate away | The suggestion stays in the conversation. | The task goes on. |
| Switch workspace | Same. | The sheet closes. The task goes on. With encrypted notes, its steps and results are kept once its workspace is open again in that window. |
| Window hidden or closed | No effect. | The task goes on as long as the Task tab is open. |
| Server unreachable | "Start" fails with a notice. | After two failed requests in a row the status reads "Can't reach the server". The last state stays under it and is asked for again every 5 seconds. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | With encrypted notes, "Start" fails with a notice. | A device without the key shows the task without its steps and results. |
| Changed elsewhere | A task started on another device does not change the suggestion here. | Shows with the next refresh. |
| Deleted elsewhere | No effect. | The card reads only "This task was deleted". |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Starting, pausing and showing a task need a full session. The Task tab signs in with the scope `browser:tasks`, and one task's key.

**Encryption.** See Modifiers. The Task tab of an older extension says "This task takes only encrypted messages. Update the Aquamarine extension.". A Task tab opened without the app's link says "Open this task from the Aquamarine app that started it".

**Offline and sync.** A task needs the server. The app is told of each step over the live stream, and asks every 5 seconds while no stream is open.

**Other devices and members.** The member's other devices show the task in Working now and Needs you. Other members do not see it.

**History and undo.** Steps on websites cannot be undone. Adding the results can.

**AI and MCP.** The task gets the request, and one note when a caller names it. It gets nothing else from the workspace. The results are a [proposed action](../ai/proposed-actions.md).

**Notifications and webhooks.** No push notification is sent for a task that waits.

**Preferences.** No preference changes a task.

## Edge cases

- A task ends after 60 steps or 20 minutes of running, and after 24 hours paused.
- A result with no total shows its parts only.
- The app cannot tell whether an extension is signed in. The page that "Open browser" opens says so when none is.
- When the Task tab loses its connection the server sends no notice, so "Paused" can take 30 seconds to show.
- Until the member allows the sites, an open Task tab counts as not connected, so "Open browser" stays beside "Start it in the Task tab". A second Task tab for the same task says "Waiting for another task" until the first is closed.

## Open questions and verification

- Contract cases: `browser/`, `working/`.
- Client cases: `clients/app/test/browser_task.test.tsx`; `clients/app/test/browser_drive.test.ts` "sends page text to the model only, and what it kept of it sealed".

Verified against Aquamarine commit: Not yet verified against a running build.
