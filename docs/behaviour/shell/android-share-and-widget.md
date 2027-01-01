# Android share and widget

## Summary

The Android app takes text, links, photos and files from other apps' share sheets, and has seven home-screen widgets. A share opens the capture box, a small window over the other app, with what was shared in it, unsaved. "Today", "Next event" and "Week" show the member's events and tasks. "Add to today's note" opens the capture box, "Ask Aquamarine" opens the AI's box in the app, and "Note and AI" has both. "Needs you" lists what waits for the member, with a tick or Accept and Dismiss where that is safe, and what is running. All of it exists only in the Android app. Needs you asks the server itself. The others show what the app last read from the server, so they work while the phone is offline and are only as new as the app's last read.

## The simple case

In a browser the user picks Share, then Aquamarine. The capture box opens over the browser with the page's title and address in it, on two lines. The user adds a few words and presses Save. The box says "Saved" with Undo, and closes. The phone then sends the entry to the server, which adds it to today's note. In an encrypted workspace the app adds it when it is next opened ([quick capture](quick-capture.md)).

In the photos app the user shares three pictures. They show in the box in one row above the text, each with a button that removes it.

On the home screen the Today widget reads, for example, "Fri 18 Dec", then "All day  Conference", "09:00  Standup", "Overdue  Pay rent". A tap on the widget opens the app. A tap on + opens the capture box with the cursor in it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> InBox: share or +
    InBox --> Draft: box closed (kept)
    Draft --> InBox: box opened again
    InBox --> Saved: Save (commit)
    Saved --> InBox: Undo
    Saved --> InNote: the server writes the entry, or the open app takes it
```

### Starting

Android offers Aquamarine for text and for any kind of file, one or several. The box opens in a window of its own and the app does not start. A share's subject, which browsers fill with the page title, goes on the first line unless the text already contains it or files are shared. Text longer than 20,000 characters is cut there.

The box's + button, Attach, has three of the choices of the box in the app. It can't record a video or a sound:

- **Take photo** opens the phone's camera app.
- **Choose photo** opens the phone's photo picker, for up to 10 photos.
- **Add file** opens the phone's file picker, for any files.

None of them needs a permission.

### Ending at once

A share with neither text nor files opens the box and adds nothing. Leaving the camera or a picker without a choice changes nothing. A widget's write button opens the box with its draft, if it has one.

### Becoming extended

Shared text goes below the text in the box, after an empty line. Files, shared or picked, go in one row above the text, which scrolls sideways when they don't fit:

- **A photo or video** is a small picture. A video has its length on it.
- **A sound** is its name and length. The box can't play it.
- **Any other file**, or a photo or video that can't be shown, is its name and size.

Each file is first copied into the app's private storage, and says "Adding" meanwhile. The box takes 10 files, each up to 25 MB and together up to 100 MB. When more files are shared or picked than fit, the box takes the first ones and says "10 files at most". Attach says the same when the box is full. Shared text that takes the box over 20,000 characters is cut there, and the box says "Text cut at 20,000 characters".

A file that can't be added stays in the row with the reason, the row scrolls to it, and the box says "1 file not added":

- **Too large**: over 25 MB.
- **Over 100 MB in all**: with the other files in the box.
- **Phone is full**: the copy could not be stored.
- **Could not open**: the other app refused, or gave nothing for 30 seconds.

An app that is slow to open one file doesn't hold up the others.

### While extended

The remove button takes a file out, and Undo puts it back until the next change. When the box closes, its text and files are kept as a draft, and the box shows them when it next opens, with Clear. Files go on being copied after the box closes, and the next box shows them. One whose copy failed or was cut short meanwhile is shown as not added.

### Finishing

Save keeps the entry on the phone. If files are still being copied, it waits for them, also after the box closes, and a box opened meanwhile says "Saving". When one of them can't be added, the save stops, the text stays in the box, and the box shows which file it is. A second Save leaves that file out. An entry with files waits on the phone until the app is next open. The app then uploads the files as attachments, which needs the server, and writes their links, one to a line, and then the text to the daily note of the day the entry was saved. An entry without files is sent once its Undo has gone, unless it has to wait for the app too ([quick capture](quick-capture.md)). Undo works for as long as the box shows it and the app has not taken the entry. A file that the server refuses as too large is left out, and a notice names it.

### The widget's days

The app keeps 21 days for its Today, Next event and Week widgets: the whole current week, days already past included, and the two weeks after it. It sends them again when a task, an event or a setting they show changes, and reads the server's calendar again only when a task or an event changes, after a full read such as sign-in, or once 30 minutes have passed. These widgets never read the server themselves.

The Today widget shows the entry for the current date in the workspace's time zone. At midnight there it moves to the next day without the app running, up to ten minutes late, and on a sleeping phone when it next wakes. It also redraws when the phone's clock or time zone is set. On a later day, open tasks whose day and time have passed are listed as "Overdue". When the app has not read today, the Today widget shows "Open the app to load your day", and the Next event and Week widgets show "Aquamarine" above the same line; a tap opens the app.

### The Next event widget

It shows what is on now or next today: the time, the title and the place. An item with a time comes first, then an event that lasts the day, then a task with no time. An event leaves when it ends, and a task when its time comes, up to ten minutes late. Below it are the rest of today and then the next six days' events and timed tasks, labelled "Tomorrow", "Thu" or "Wed 09:00". An event that carries on from the day before is listed once. With nothing left today it shows the date and "Nothing planned", or "Nothing else today" if there was something, above the later days.

A tap on an item opens it, and a tap elsewhere opens today in the calendar. A widget under 240dp wide shows a shorter title of up to two lines, and each time above its item instead of beside it.

### The Week widget

It shows the seven days of the current week, up to three dots a day in the colours of its events, and the events and tasks of one day. That day is today until the user taps another, which stays shown until midnight. Each Week widget keeps its own chosen day. A tap on a row opens that item, and a tap elsewhere opens the shown day in the calendar. The title above the list is left out when the widget is short. With no room for a single row, a tap on a day opens it in the calendar instead. A widget under 240dp wide has no week and shows today.

### The Needs you widget

Its rows come in this order: all that waits in [needs you](../today/needs-you.md) and the server knows of, drafted replies, stuck tasks, then the member's overdue, due and scheduled tasks for today. A card put off with [Tomorrow](../today/needs-you.md#run) is not among them until the next day. Below them, under "Running", is what runs now and since when. The status line says how many rows did not fit and when the rows were last read.

**A row** has its title, and under it one quieter line, cut with an ellipsis: [the project](../today/needs-you.md#project), the reason, then the service and the person that a task or a message is from, as in "Garden, To check" or "Overdue, Slack, Priya in #studio". A name that the title or the line has already is left out. The rows of tasks, stuck tasks and drafted replies have no project, as the server's answers have only its id. A row whose title the server can't read has its reason as the title.

**The count** shows alone in a widget under 180dp wide. It is the number beside Today in the app: the member's tasks for today are listed but not counted. A message drafted for a task that is listed for today is on that task's row, with "Reply to send" and no tick, as completing the task would drop the message. The app also counts what only that device knows, such as an extension's questions and suggestions from the journal, and leaves out a reply while its task's card shows it.

- **A task** has a tick, which completes it. A task that is blocked by others has no tick and opens instead.
- **Proposed changes** have Accept and Dismiss, which decide the whole set. Only changes that add, update, complete, reopen, pause, resume or unschedule tasks, or add or update projects, have them, and only when every change in the set is named on the row. A set that assigns a task to someone, needs a review, depends on a change outside it, or was made after reading encrypted records does not. A short widget shows the two buttons as icons. Where the change or the names would be cut off, the row has no buttons and opens the app. One change reads as its card in [needs you](../today/needs-you.md) does, "Move “Pay rent” to Mon 21 Dec", with the member's date format. A change of a task's or project's fields has the buttons only when the row shows every new value: one the server can't put in words, such as an empty date, has none. A set of several says only how many.
- **A question that an outside agent asked** in a channel opens the app at the question, in its thread.
- **A channel's plans and its finished work** are one row each: "3 plans to approve" opens the channel, a finished task its thread, and "2 finished tasks" the channel. Neither can be approved on the widget.
- **A message to another person** opens its task, where it can be sent, or the app when it belongs to none.
- **Everything else** opens the app: other questions, paused and capped runs, workflows to run, browser tasks, drafted replies, stuck tasks, and changes to a connected service, to notes, events or anything not listed above. What this version of the app doesn't know reads "Needs you". Nothing on the widget sends a message to another person.

After a tap the row says "Sending" and a second tap does nothing. When the server confirms, the row leaves. When it refuses, when the phone is offline, or when no answer comes, the row returns with "Did not go through" for at least a minute. A tap is sent at most once: one that could not be sent within two minutes is dropped, and one whose answer was lost is not sent again, so the next read shows what became of it. A tap on changes that differ from the ones on the row does nothing. The widget has no Undo.

The widget reads the server about every 15 minutes, after a tap, on its refresh button, and when the app is opened or left if the rows are over a minute old. It reads only with a network and only while one is placed. A failed read keeps the rows and says "Could not refresh".

It uses the app's own sign-in. The app gives it to the widget only for an https server and only while a Needs you widget is placed; it is kept sealed on the phone, and erased on sign-out, on a workspace switch, when the last such widget is removed, and when the server refuses it. Without it the widget says "Open the app to load this". The widget's requests keep the session's last-used time and address current while the app is closed, so while one is placed the phone reports that it runs no workflows ([workflows](../workflows.md)). The open app still takes due runs.

### The button widgets

"Add to today's note" and "Ask Aquamarine" are one button each: the icon and its label, or the icon alone under 200dp wide. "Note and AI" has both, and under them "Plan my day", "What is due this week?" and "Ask something else", which opens the AI's box empty. A shorter widget has fewer questions, and under 200dp wide it is two icons.

### Sizes

Every widget can be resized, and is redrawn for its new size. Lists show as many whole rows as fit, then "N more" for the rest of the day; they do not scroll. With room for only one row, the row is shown without the count. Fewer rows fit with a large font. A row is 48dp high.

### What a widget can open

The widgets' + and write buttons open the capture box. The app itself accepts two actions from its widgets.

- **Ask** opens the AI's box: Today's write box in ask mode on a narrow window, and on a wide one that shows Today. On any other screen of a wide window, or before Today has loaded, it is the box beside the page. It can carry a prepared question of up to 500 characters, such as "Plan my day". The question is put in the box after any draft there, and is never sent without Send. A question that is still in one of these boxes is not added again: the app goes back to that box. With the AI off, Today's write box opens without the question, because Send would write it to the note.
- **Open** opens a day in the calendar, a task, or an event on a day. The app checks the route and ignores any other. A task that is gone shows "This task was deleted."; an event that is gone leaves its day open. An encrypted event, and an item not yet sent to the server, open their day. A tapped [notification](notifications.md) uses this action too, and can also open Today or a workflow; one for another of the person's workspaces switches to it, and one for a workspace they are not in opens nothing.

Each waits for sign-in and the shell, and only the last of its kind to arrive before then is kept.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| App closed | The box opens without the app. A saved entry is sent to the server, or waits until the app is next open if it has files. | No effect. |
| App open on another screen | The box opens over the other app. | No effect. |
| Signed out | The box says "Signed out" with "Sign in". What was shared is kept on the phone for a day, and the box says "Sign in to add it", with Clear and then Undo. It also says "10 files at most" or "1 file not added". Once a workspace is open, the box opens with the share below that workspace's draft, and names the workspace even if the person has only one. The share goes to whoever signs in next. | No effect. |
| App never opened, or no workspace open | As signed out, with "Open the app once", "Open the app to add it" and "Open". | No effect. |
| Encrypted events | The widget shows such an event's time with the word "Event" in place of its title. Events from a connected calendar, which are not encrypted, keep their titles. | No effect. |
| Dark theme on the phone | The widgets follow the phone's dark mode, in the app's dark colours. | Follows the next redraw. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Cannot happen: what was shared is put in the box as it opens. | Back closes the box and keeps the draft. |
| Click outside | Cannot happen, as above. | Closes the box and keeps the draft. |
| Navigate away | Cannot happen, as above. | Home or another app closes the box and keeps the draft. The camera and the pickers leave the box open. |
| Switch workspace | The box writes to the workspace that was last open in the app. | A saved entry goes to its own workspace: the phone sends it there, or it waits until that workspace is open. Every stored day is cleared, days still being read are dropped, and the widget shows the new workspace's day once the app reads it. |
| Window hidden or closed | Cannot happen, as above. | The draft is kept, and its files go on being copied. If Android ends the app before a copy is done, that file is shown as not added next time. |
| Server unreachable | No effect. | An entry waits on the phone. The phone sends one without files once it is online again, or the open app takes it and queues it as any capture. The widget keeps the last days it was sent. |
| Signed out | The box says "Signed out". | Drafts and saved entries stay on the phone for the same person's next sign-in. Every stored day and each Week widget's chosen day are cleared, days still being read are dropped, and the widgets show "Open the app to load your day". |
| Key unavailable | No effect. | No effect on the text. The widget shows encrypted events as "Event" anyway. |
| Changed elsewhere | No effect. | No effect on the box. The widget changes at the app's next read. |
| Deleted elsewhere | No effect. | No effect on the box. A deleted task or event leaves the widget at the app's next read. |
| Input changes | Cannot happen. | Cannot happen. |

## Interactions with other systems

**Permissions.** Any member who can capture can share into the app. The widget shows the member's own `/today`, and on other days the tasks that are theirs or nobody's. The app asks for no Android permission for its timed redraws. Any app on the phone can send the Ask and Open actions and share into the box, so none of these sends anything or changes a record, and a share never starts a recording. The box refuses a shared file that is in the app's own storage. The Needs you widget's tick, Accept and Dismiss can only be started by the widget itself. It uses Android's network state permission, which needs no prompt. Anyone holding the unlocked phone can use its buttons.

**Encryption.** The widget keeps its days in the app's private storage on the phone. Task titles go there, as they are plain on the server. An encrypted event goes there as its times and "Event", never its title, place, colour or id ([privacy model](../../privacy-model.md)). Only the Needs you widget has a copy of the session token, sealed with a key that Android's keystore holds. It decrypts no records: its rows are what the server can read.

**Offline and sync.** A share works offline. The widget shows the days the app last read. The Needs you widget keeps its last rows, and its buttons fail at once instead of queueing.

**Other devices and members.** Changes from other devices reach the widget when this app next reads them.

**History and undo.** Putting text or files in the box is not a change. An entry that the app has taken is undone as any capture is.

**Containers.** No interaction.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** Once the server has written an entry or the app has taken it, the AI reads its text as for any capture. It gets neither the files nor their names, and does not run for an entry that is only files.

**Notifications and webhooks.** A tapped system notification opens its item through the Open action. The app shows pushes itself ([notifications](notifications.md)); the widgets don't change with them.

**Preferences.** The widgets' times and dates follow the member's time format, date format and time zone, and the Week widget the first day of the week. The Needs you widget's times follow the phone's own time format and zone.

## Edge cases

- On Android 12 and later, when the phone has lost the key that the box's text is encrypted under, the text can't be read again. The app says how many entries are lost ("A note written in the phone's box couldn't be read and is lost"), and they no longer stop the user from leaving the workspace. The box starts empty, and what is written from then on is kept under a new key.
- Android 7 to 11 gives the same answer for a lost key as for a keystore that can't be reached for a moment. There the box keeps its entries, draft and files, and the app tries to read them again after each sync. Until then the draft counts as one entry, and the question before leaving the workspace or deleting the account says "2 entries from the phone's box couldn't be added to your notes, so they're deleted too." Once something is encrypted under a new key, what the old one encrypted is lost as above.
- A second share while the box is open is added to it. If a save still waits for a file, the share is added once that save ends or fails. If Android ends the app before, the next box has both, unsaved.
- A file without a name is called "photo", "video", "sound" or "file". A name without a known ending gets the one of the file's type, and a name over 200 characters is cut before its ending.
- When the workspace's draft and what was shared while signed out are together over 10 files, the box keeps the first 10 and says "10 files at most". Text over 20,000 characters is cut there.
- A second share while signed out is added to the first, and the day starts again.
- After Home from the camera or a picker, the next tap on a widget's write button closes it and shows the box with its draft. If the app has opened another workspace meanwhile, the box is that workspace's.
- On a phone with no app for a choice under Attach, the box says "No app for this" until the person does something else.
- While a save runs or waits for the last words, Attach and the microphone are off.
- Opening Attach while the box listens ends the recording and keeps the words.
- With no time zone set for the workspace, the server splits the days in UTC, and so does the widget.
- On a day with more than five items the Today widget shows the first five and "N more".
- The app keeps at most nine events and nine other lines a day. When today has more, the Next event widget lists no later days, and "N more" counts the rest.
- On a phone's narrowest grid a day of the week is under 48dp wide, though it is 72dp high.

## Open questions and verification

- The share target, the widgets, their timed redraws and the Ask and Open actions were compiled but not run on a device. Not confirmed: how each launcher draws the widgets at their smallest sizes and in its widget picker, and how late the redraws come on each phone.
- Kept tests: `clients/app/test/android_widget.test.ts` for the days, what an encrypted event leaves out, when the calendar is read again, and clearing; `clients/app/test/widget_entries.test.tsx` for the Ask and Open actions, with a notification's paths.
- The Needs you widget was compiled but not run on a device. Not confirmed: that the page reaches the activity to hand over the sign-in, that Android starts its reads and taps, and how soon. `NeedsRowsTest.kt` covers a change's title, which updates get buttons and that no change to another service does, and `.github/workflows/android.yml` runs it when a change touches `clients/app/src-tauri`. No kept test covers how taps are sent (`NeedsStore.kt`). `clients/app/test/android_needs.test.ts` covers when the app gives and erases the sign-in. An Android WebView too old for message listeners leaves the widget at "Open the app to load this".
- `script/android-test` checks what the box does with shares (`CaptureTest.kt`, `SharedInTest.kt`, `CaptureKindTest.kt`), and `clients/app/test/android_capture.test.ts` what the app does with a saved entry. The row of files has not been seen on a device.

Verified against Aquamarine commit `ce99c6a73`, with the changes to the widget's days and actions made on it.
