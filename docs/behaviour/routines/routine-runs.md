# Routine runs

## Summary

A routine run is one go through a routine's steps. The run screen shows one step at a time with its icon, name, a clock counting down against the step's predicted time, a bar, and an estimate of when the whole routine will finish. The user presses "Done", "Skip" or "Later" for each step, or "Stop" to abandon the run. When the last step is settled the screen reads "Done" with the total time.

The routine itself, its steps and its editor belong to [routines](routines.md). Run actions go straight to the server and are not queued, so a run needs a connection ([records and sync](../foundations/records-and-sync.md#starting)).

## The simple case

The user clicks "Start" on "Morning" in the Routines list. The screen shows the first step, "Shower", a clock at "5:00" counting down, and "Done around 07:42 · 25m left". They finish and press "Done". The next step starts at once. After the last step the screen shows a tick, "Done", "24:10 in total" and a "Back to routines" button.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Opening: open routines/<id>
    Opening --> Running: no run in progress, a new one starts
    Opening --> Running: a run in progress is resumed
    Opening --> List: the server cannot be reached (error note)
    Running --> Running: "Done", "Skip", "Later"
    Running --> Finished: last step settled
    Running --> Stopped: "Stop" then confirm
    Running --> Running: "Stop" then Cancel
    Finished --> [*]: "Back to routines"
    Stopped --> [*]: "Back to routines"
```

### Starting

A run starts by opening the route `routines/<id>`: the "Start" button on a routine row, a routine pill on Today, the palette, a routine widget's start button, or a notification link. There is no confirmation. If a run is already in progress for that routine, on this or another device, it is resumed instead of starting a second one. Otherwise a new run starts with the first step running.

While the server answers, the screen shows the routine's icon and name only.

### Ending at once

There is no "ending at once": opening the screen starts the run. Leaving without pressing anything leaves the run in progress, and opening the routine again resumes it.

### Becoming extended

The run is in progress as soon as the first step shows. The first step's clock starts when the run starts.

### While extended

For the current step the screen shows:

- The step's icon (or the routine's) and name.
- A button with the title of the step's linked note, if it has one; it opens the note.
- The clock. While time is left it counts down from the step's predicted time ("4:12"). Past the prediction it shows a negative time and turns the over style, and the bar fills fully in the over colour. A step with no prediction counts up.
- The pace line: "Done around <time> · <duration> left". It adds the time left in this step (never below zero) to the predicted times of every step still waiting, including optional ones.
- The bar, filling as the step's predicted time is used.
- The four buttons below.
- The list of all steps. The current one is marked, finished ones show the time they took, waiting ones show their predicted time.

The clock updates every second. Buttons are disabled while one of them is being answered, so a press cannot be doubled.

**"Done"** ends the step with the outcome done and starts the next one. **"Skip"** ends it as skipped and starts the next one. **"Later"** (title "Move this step to the end") puts the step at the end of the list, resets its clock, and starts the next waiting step. **"Stop"** asks "Stop this routine?" with the buttons "Stop" and "Cancel". Cancel, Escape and a click outside return to the run.

### Finishing

- After the last waiting step is settled, the run is finished. The screen shows a tick, "Done", the time as "<time> in total" (the sum of the steps' times) and "Back to routines".
- After "Stop" is confirmed, the current step is marked skipped, the run is abandoned and the screen shows "–", "Stopped", the total time and "Back to routines".
- "Back to routines" opens the Routines screen in the same tab.

A finished run counts in the [week report](../today/week-report.md) and feeds the predicted times of later runs.

### Predicted times

A step's predicted time is its estimate until the routine has two finished runs of it; after that it is the median of its recent actual times, so one slow morning does not move it. The predicted total on the routine's row and on Today is the sum of its steps' predicted times. When a run is started with a finish-by time (the API can, the app does not), the required steps' times are scaled down to fit, to at most a quarter.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Run already in progress | Resumed at its current step, with its own clock. | No effect. |
| Optional step | In the run list like any step. The pace line counts it. | "Skip" ends it. |
| Step with a linked note | Shows a note button. | No effect. |
| Step over its prediction | Clock negative and styled over. | Pressing "Done" ends it. |
| Routine deleted | The screen reads "This routine was deleted." | Same. |
| Narrow window or compact tile | Same content. | No effect. |
| Web app and desktop app | Same. | No effect. |
| Encrypted workspace | Same; routines are not sealed (not confirmed). | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cancels the "Stop this routine?" dialog if open. Otherwise no effect. | Same. |
| Click outside | Same as Escape for the dialog. | Same. |
| Navigate away | The run stays in progress on the server; the clock stops showing. Opening the routine again resumes it. | Same. |
| Switch workspace | The screen closes; the run stays in progress on the server. | Same. |
| Window hidden or closed | The run stays in progress. Time keeps passing, so the clock reads the elapsed time when the screen is shown again. | Same. |
| Server unreachable | Opening shows an error note and returns to Routines. | A button press shows an error note ("Can't reach the server..." or the failure message) and the screen stays on the same step; the press is not queued. |
| Signed out | The screen is gone; the run stays in progress on the server. | Same. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | A run advanced on another device shows its new step only the next time the screen loads, and the next press on this device applies to the current step on the server. Not confirmed. | Same. |
| Deleted elsewhere | The screen switches to "This routine was deleted." | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** A token needs the routines scope.

**Encryption.** None.

**Offline and sync.** Not available offline: starting, resuming and every button call the server directly and are not queued (this differs from [records and sync](../foundations/records-and-sync.md#starting), which lists only some direct writes). The routine itself, if known to this device, still shows the title.

**Other devices and members.** A run belongs to the routine, not a person. Another member opening the same routine resumes the same run.

**History and undo.** No undo for "Done", "Skip" or "Stop". A step cannot be reopened.

**Containers.** A run belongs to its routine.

**Archived and locked state.** An archived routine can still be opened by route; a run starts on it.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** The API starts and advances runs, with the same predictions.

**Notifications and webhooks.** A routine reminder's link opens this screen and so starts the run ([notifications](../shell/notifications.md)).

**Preferences.** None apply to the run. The routine's "Halfway cue" and "Sound" do nothing (see Open questions).

## Edge cases

- Opening a routine with no steps starts a run with no step: the screen shows the routine's name and the finished state. Not confirmed.
- Pressing "Later" on the only waiting step moves it to the end of the same list and starts it again with a fresh clock.
- The total time shown at the end is the sum of the steps' own times, which can be less than the run's wall clock (time between steps is zero; "Later" resets a step's clock).
- A routine opened twice in two tabs shows the same run in both; each tab's presses go to the same server run.

## Open questions and verification

- **Product question:** opening `routines/<id>` always starts or resumes a run with no prompt. This includes the routine widget, the notification link and any link to a routine, so looking at a routine can start the clock.
- **Looks like a bug (low): the pace line counts optional steps** that the server's own estimate leaves out (`clients/app/src/screens/routines.tsx:298` against `app/models/routine_run.rb`, `predicted_finish_at`), so the two disagree on the finish time.
- **Looks like a bug (medium): "Halfway cue" and "Sound" are never used during a run** (no consumer in the client or server).
- **Not confirmed:** what the screen shows for a routine with no steps.
- Kept tests: `clients/app/test/routines.test.tsx` "starts without asking, shows the estimated finish, then walks the steps to the end". Server: `test/integration/api_test.rb` "routines run from the api with time prediction"; `test/models/routine_test.rb` "prediction uses the estimate until there are two runs", "prediction is the median of recent runs so one slow morning is ignored", "start now runs the first step immediately", "finish by scales the required steps into the time left", "behind seconds grows when a step overruns", "done, skip and later move through the steps", "abandon closes the run", "streak counts consecutive days".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
