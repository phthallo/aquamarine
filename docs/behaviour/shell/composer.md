# Composer

## Summary

The composer is the write box at the foot of Today's tray. It is the same box wherever the tray shows: on the Today timeline, docked under any page by Ctrl+N (Cmd+N on macOS, Alt+N in the web app), in the desktop launcher's Write tab, on a phone, and where Android's share sheet and home-screen widget put text ([Android share and widget](android-share-and-widget.md)). As the user types, a strip directly above the box, under the entries, shows a row of chips for how the words will be read: "Task", "Event", "Journal" and, for a user with the AI on, "Ask AI". One chip is picked. Chips that don't fit on one line go on to the next, so all of them always show. An extension the user turned on can add a chip of its own, such as "Import recipe", when the words start with its keyword. A line above the chips names what a task or event reading will make, with its fields. Enter does what the picked chip says. What happens to a journal entry is described in [quick capture](quick-capture.md).

The composer is also where the AI is asked. On a narrow window or a phone, Ctrl/Cmd+J docks it under any page, focuses it and switches it to ask mode, where the "Ask AI" chip is picked whatever the words read as (another chip can still be picked by hand), the field reads "Ask AI" (or "Ask about <record>"), and the composer's "Ask AI" button shows pressed. The answer shows as one card above the box, in the same column, with the buttons "Open in AI", which moves the conversation to the [AI chat widget](panes-and-widgets.md), "New conversation" and "Close" in its head ([asking the AI](../ai/ai-bar.md)). A question the AI asks shows in that card, and what is sent from the box answers it. When the box answers another question, such as one under an entry, that question's words show over the box. The owner picked this card over the separate AI layouts on 2026-12-19 (option B of the U9 mockups), then restored the cards beside what they are about for wide windows the same day. On a wide window Ctrl/Cmd+J asks beside the record under the pointer instead. With no record there and Today open, it puts the cursor in Today's write box in ask mode, or in the AI chat widget's box when that widget is on the screen. The same key leaves ask mode while the box is empty and has focus. A question sent from the composer's "Ask AI" button opens a card beside the composer; the composer then goes back to writing to the note.

## The simple case

On the Today timeline the user types "venue walkthrough fri 3pm #hackathon". The chips read "Task Fri 19 15:00", "Event Fri 19 15:00–16:00", "Journal" and "Ask AI", with the task chip picked, and the line above them reads "Adds a task: venue walkthrough" over "Fri 19 15:00" and "Spring hackathon", set apart by space. The user presses Enter. The box empties and keeps focus. A line shows in the tray directly above the box: "venue walkthrough", "Fri 19, 15:00", "Undo", "Open" and a close button (×), with "Spring hackathon" on a second line. Nothing is written to the journal.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Reading: the first character
    Reading --> Reading: typing, Tab, Shift+Tab, a chip, the arrow keys on the chips
    Reading --> Empty: the box emptied
    Reading --> Landed: Enter on Task or Event (commit)
    Reading --> Empty: Enter on Journal or Ask AI (commit)
    Landed --> Empty: Undo, ×, Escape
    Landed --> Reading: typing again (the line stays)
```

### Starting

The chips show once the box holds text that is not blank. The words are read on this device; nothing is sent to be read, so an encrypted workspace's words stay on the device until Enter. The one exception is an extension's reading: only when the text starts with one of its keywords, the extension is sent the text after the keyword (at most 4,000 characters) so that it can write the preview line. No other text goes to an extension. Until the device's parser has loaded, only "Journal" and "Ask AI" show.

The picked chip, when the user has not picked one:

- **Task** for a single line the parser is sure is a task: it names a day, time, length, priority, tag, project, repeat or place ("call mum tomorow 5pm", "gotta ring the landlord fri"). Text whose every line is a task box ("- [ ] milk", "[ ] eggs") is a task too, read without the boxes; a box indented under another is its subtask ([subtasks](../tasks/subtasks.md)). A single line whose parts, between commas, semicolons or "and", each name something and a day of their own is several tasks: "essay due next friday, stats quiz 12 jan, library books back by monday". A line with a part that has no day or names only a day ("milk and eggs friday", "gym monday and wednesday"), a question, a line that tells what was done, and a line typed as a bullet or a task box stay whole. So does a part that belongs to the one before it ("gym every monday, except 4 jan"). Beside "3 tasks", "1 task" makes one task of the line instead.
- **Event** for a single line the parser is sure is an event ("lunch with sam friday 12:30", "standup 9-9:15am weekdays"), when it is surer of the event than of the task. A line of several parts that each read as an event on a day of their own is several events: "lunch with sam friday, dinner with ana saturday" and "physics exam 12 jan, chem exam 14 jan" show "2 events", with "2 tasks" and "1 task" as the other choices. If one part is a task ("essay friday, physics exam 12 jan"), or starts with something to do ("study for physics exam friday, revise for chem exam monday"), the line is several tasks. An event has no assignee, so a member's "@name" stays in its title: "lunch with @sam friday" makes "lunch with sam".
- **Workflow**, with the AI on, for a single line the parser is sure asks for repeated work: a time or a change, then what to do ("every Friday 4pm summarise my week", "evry weekday at 9am send me a digest of overdue tasks", "every 6 hours tidy my inbox notes", "when a task is completed, add it to the done log"), when it is surer of the workflow than of a task or an event. The words after the time must ask for the AI's work on the workspace's own records: a summary, recap, digest, brief, report, triage or draft of anything, or sorting, tidying, filing, reviewing, checking, finding or listing that names notes, tasks, the inbox, the calendar, events, projects or tags ("each morning sort my inbox notes", "evry monday tidy my tasks"), or sending something to the user ("send me…"). "every morning", "afternoon" (or "arvo"), "evening" and "night" run daily at 08:00, 14:00, 18:00 and 21:00. Right after the days of a repeat they set the same times and leave the text: "every friday afternoon, list my overdue tasks", "each weekday morning", and "friday afternoons" before a comma or at the end of the line. A time right beside the repeat wins ("every friday afternoon at 4pm", "8pm every evening", "every friday at 8 in the evening"), and without am or pm it is read in that part of the day: "at 8" in the evening is 20:00, "at 7" or "6:30" in the morning is 07:00 or 06:30, and at night "at 12" is midnight and "at 1" to "at 4" are 01:00 to 04:00. Anywhere else the word belongs to the text: "every friday, plan my saturday afternoon" names no time, and "every friday evening, list my tasks at 8pm" runs at 18:00. A repeated chore ("clean the bathroom every saturday", "tidy my desk every friday", "remind me to call mum sundays", "every 2 hours drink water") stays a task or a routine, and the Workflow chip is still offered, last, for the user to pick. The chip sits after Ask AI.
- **Run <name>**, with the AI on, for a single line that names one of the user's workflows after a word such as "run", "start", "kick off" or "do". The names are matched on this device. The chip is picked only when the line asks for nothing else and has the whole name, spelt right: "run my weekly review", "can you run my weekly review?". It is offered without being picked for:
  - a name with a typo ("strat teh weekly reveiw pls"), a part of a name, or the name alone;
  - a line that says more ("run my weekly review and add milk");
  - "do", "start" or "begin" with a name of one word ("do laundry"), unless the line says "workflow";
  - a question without "can you" ("run my weekly review?");
  - a bullet ("- run my weekly review").

  A line that tells what was done ("reran my weekly review") offers nothing. When the words match two or three workflows, all are offered and none is picked; more than three offer nothing. Two whose chips read the same also show when each starts ("Run Inbox triage, Mon"). A name over 36 characters is cut short on the chip, and the pointer shows it whole. A paused workflow, and one proposed by the AI that the user has not accepted, are never offered, and a line that names one does not offer another spelt like it. The list of workflows is read when the box takes focus. If it arrives after the words, the chip is added, and the pick stays as it was until the next keystroke. The chip sits after Event.
- **Ask AI**, with the AI on, for a single line ending in "?", or one the parser reads as a search, a move of many tasks or a routine ("show overdue tasks", "move all #errands tasks to saturday").
- **An extension's reading** when the first word of the text is the keyword of a reading the extension declares in its manifest and has registered, in any case, followed by a space or nothing ("recipe https://…", "Recipe"), and the extension's preview answered within 50 ms. The chip is named by the manifest ("Import recipe") and sits after Event and before Journal. With the keyword but no answer from the preview in time, or an answer of nothing ("recipe for pasta" while Recipes wants an address), the chip shows and is not picked, and the text stays journal. When it is picked it takes the place of the chip that would have been, Task and Ask AI included. A word that only contains the keyword ("recipes", "blog" for "log") does not offer it.
- **Journal** for anything else: a plain line such as "buy milk" or "slept badly, coffee helped", and text of several lines that are not all task boxes. On the page of a day already gone, a line that names no day is journal too, because it most likely records what happened and a task there would be overdue at once: "gym at 5pm" on Yesterday picks Journal, with Task and Event still offered. "gym tomorrow at 5pm" picks Task there, and so does a task box. On every page, a line that starts with what was done is journal too, with Task and Event still offered: "finished my weekly review, felt good". What was arranged and is still ahead is not: "booked dentist friday 3pm" picks Event.

A line asking about something while the AI is off is journal.

### Ending at once

Emptying the box removes the chips and forgets a chip the user picked. Enter with blank text does nothing. Leaving the box sends nothing.

### Becoming extended

Picking changes nothing until Enter. Tab in the box picks the next chip and Shift+Tab the one before; past the last or the first chip the key moves focus as usual, so Tab and Shift+Tab always leave the box in the end. The chips are one radio group and one Tab stop: on it, the arrow keys, Home and End pick, and Enter does what the picked chip says. A click on a chip picks it. A picked chip holds while the user types on, unless the new words no longer offer it.

### While extended

The chips and the line above them follow every keystroke. The strip that holds them is never drawn over an entry, and the box stays where it is as the strip comes and goes. Beside the timeline, the strip takes the free space under the entries, so no entry moves. When the entries (or the AI's answer) fill that column, their scroll box gets shorter: the end stays in view if it was in view, and a place that the user scrolled up to stays put. Under the timeline, the note grows upwards over the timeline by the height of the strip, up to the page's header; past that, its entries scroll in a shorter box. When a long text leaves no room, the entries give way first, down to one line, and then the text scrolls inside its box, so the box and Send stay in view, also above an on-screen keyboard. On a small phone, the keyboard can leave no room for a whole line of the entries, as on a 390 by 667 px phone, or for the note's heading either, as on a 375 by 553 px one. What doesn't fit is hidden, and takes no tap or focus, until there is room again. On the smaller of the two the strip then covers the page's header. The strip grows with its lines and keeps its height until another chip is picked or the box is empty, so entries don't jump at each keystroke. In a short tile, such as a phone with the keyboard open, the note shows its last entry; it hides while the strip shows a line above the chips, and the strip shows only while the note has the focus. The line shows for Task and Event: "Adds a task: <title>" or "Adds an event: <title>", then the fields read, set apart by space, two in a line, with the repeat of an event in words too ("Weekly on Fri"). For Workflow it reads "New workflow: <instructions>" over the start, as the Workflows list names it ("Fri at 16:00", "Every 6 hours", "When a task is completed"). For an extension's reading it shows the preview the extension gave in time: a first line and up to 6 short parts (Recipes answers "Imports a recipe" and the address's host). The preview is asked again as the text changes; an answer that takes longer than 50 ms is left out, so the chip shows with no line. Several tasks read as "Adds 3 tasks" over a line for each, with its title and fields: "essay, Fri 25", "stats quiz, Tue 12 Jan 2027". A subtask's line is indented under its task's, and counts as a task. An "@name" naming one member of a shared workspace assigns the task to them ("For Ben Okafor"), and in a line of several tasks, the task it is written in; two members of that first name, someone who is not a member, or "@ the office" leave it as a place.

### Finishing

- **Task.** Each task is made on this device at once with the fields shown and queued for the server ([records and sync](../foundations/records-and-sync.md)). A task that names no day, written on another day's tray, is due that day, at the time in the line if it has one. One that repeats on named weekdays is due on the first of them from the real today, on every page. The saved line shows the title, the day and time if it has one, "Undo" and "Open", which opens the task editor and closes the line. Several tasks, subtasks counted, show as "3 tasks" with "Undo all" and no "Open".
- **Event.** The event is made with the day and times shown, or as an all-day event when no time was read; with no time length it lasts an hour. One that names no day, written on another day's tray, is on that day. One that repeats on named weekdays is on the first of them from the real today, on every page. The saved line shows the title, the day and times, "Undo" and "Open", which opens the calendar. Several events show as "2 events" with "Undo all" and no "Open". If this device can't save one of them, the others are kept, a notice names it ("Couldn't add chem exam."), and its words go back in the box. If the server refuses one later, that event is removed and a notice shows the server's message, but its words don't go back in the box.
- <a id="near-an-open-task"></a>**A record that an open task may cover.** The task or event is made first, as above, on this device and in the queue. Then this device looks for an open task near it, by title: one that shares two telling words with it, or has all its telling words. "print stuff" is near "Print the flyers"; "dinner with sam friday 7pm" is not near "Call Sam about the rent". If there is one and the AI can be used, the server asks the user's model once whether one of them, at most five, covers the new record. When it does, the open task gets what it lacks (a day, a time, a length, a priority, a project, tags, and with an event's time the reminder that the user has set for events), the new record goes, and the saved line changes to "Already a task: <title>" with "Undo". Undo makes the record again and takes from the open task only what it was given and still has. A reload while the line shows, or a move to another workspace, takes this Undo away. If the line is gone by then, or another screen shows, the same words come as a status note with "Undo".
  - Nothing is asked when something would be lost: the open task has another day or time; the event has a place, a call link, linked records, a repeat, more than one day, or "with" in its title; an event with a time is in a workspace with more than one member, as each of them is reminded of it; the task has files, notes, a place, a repeat, subtasks, or is for another member. Snoozed tasks and tasks in archived projects are not compared. A line that made several tasks, and one written in the desktop launcher, are not asked about.
  - Nothing is asked either with "Use AI" off, no provider, no connection, encrypted notes, or, for an event, an encrypted calendar.
  - The record stays when it was opened since it was made, or while any task or event editor is open, as an editor holds words that are not saved yet.
  - The server checks all of this again when it takes the record away. One that was edited, finished or deleted meanwhile stays as it is, and so does one that a note, a task or an event links to or that has handwriting on it. So it does after any other ending: no answer, an unsure one, an error, a tab closed before the answer, or another workspace. Nothing is said then, and nothing is tried again.
  - When the answer to that last request is lost, the app asks the server for the record. If it is still there, nothing changes. If it is gone, the line changes as above, with the same Undo. While the server can't be reached, the line closes, Undo says so and changes nothing, and the app asks again after the next sync. A change that the user saved in the record meanwhile brings it back at once, with that change.
- **An extension's reading.** The extension runs the reading with the text after the keyword, as a command the user started, so it may open a screen: Recipes opens its new-recipe form with the page imported, or with the address in the form and a message when the page cannot be read. An empty address opens the form with "Paste the address of a recipe page.". If the extension fails, its message shows as an error note. If the text no longer starts with the keyword, or the extension was updated and has no such reading, nothing runs and an error or nothing shows. Nothing is written to the journal, and no saved line shows.
- **Workflow.** The [Workflows](../workflows.md) screen opens, as from "Automate…" (from the launcher, in the main window), with a new workflow's form filled: the start that was read (a schedule with no time read runs at 09:00), the rest of the words as the instructions, and the same words, cut to 80 characters, as the name. "Changes" keeps its default, so the workflow asks first. Nothing is saved until the user saves the form, and nothing is written to the journal. Reloading the screen shows the list, not the form again.
- **Run <name>.** The workflow starts, and nothing is written to the journal, unless the line says more than the workflow to start: then the whole line also goes to the note, and the AI does not read it. Today's tray shows how the start went: "Started: <name>" with "Open workflow", or "Not started: <name>" with the reason and "Run" to try again. On another day's tray a notice says the same.
- **Journal.** The words go to the day's note exactly as before ([quick capture](quick-capture.md)).
- **Ask AI.** The words are asked in the AI's current conversation, with what was selected on screen before the box took focus, and the answer card opens above the box. The box stays in ask mode while the card shows, so the next line is a reply; Escape or the card's × closes the conversation and leaves ask mode ([asking the AI](../ai/ai-bar.md)). It is the same on a wide window.

The saved line is part of the tray, above the box and above the strip while that shows, and covers nothing. It does not take focus, so the user can type the next line at once. A long title is cut with an ellipsis. The project, tags, repeat, length, place and assignee show on a second line, as many as fit; where the tray is 440 px wide or less, the day and time start that line. In a short tile the line takes the place of the entries, and hides while the box holds words. Where the strip leaves it no room, it hides until there is room again. A click elsewhere does not close it. Its close button (×) and Escape (in the box or the line) close it, and the cursor stays in the box. A new entry, task or event takes its place, and so does the answer card above the box. Ctrl/Cmd+J and the app's other shortcuts work while it shows. "Undo" removes what was made and closes the line, with the status note "Undone: Added task <title>" and "Redo". The change is also on the undo list, so Ctrl/Cmd+Z undoes it, outside a text field or in the box while it is empty after the send. The line closes when what it shows is undone, or when its tasks are deleted. No status note shows when the record is made: the line is its receipt, and a screen reader reads it after "Saved:".

## Speaking

In the web app, a microphone button ("Speak") is before Send in Today's box and the docked tray. It shows only when the browser can turn speech into text on the device, or is Chrome or Safari, whose services the app can name. Of the browsers made from Chromium, only Chrome and Edge are asked whether they can do it on the device, because the question can crash the others. The desktop and Android apps, the demo and the AI's own boxes have none.

A press starts listening, and the button becomes "Pause". A line at the top of the box says what is happening ("Starting", "Listening", "Paused", "Nothing heard"). The words go in at the caret, and the ones that may still change are in a lighter ink, except on e-ink. Nothing is sent until Enter or Send. Send while listening stops the microphone and waits up to a second for the last words. After spoken words, Send opens no keyboard on a touch screen, and leaves the focus alone if the user has moved to another field.

- **On the device.** The browser is told to keep the audio there. If it needs the language first, the line reads "English is not downloaded", with "Not now" and "Download". A download goes on when the box closes, and a press of "Speak" shows it again. If it fails, the line reads "Download failed", with the same buttons. The next press after the download starts listening.
- **Chrome's or Safari's service.** The first press starts nothing. The line reads "Google gets the audio and may send it online" (or "Apple"), with "Not now" and "Use voice". The answer is kept in this browser's storage for each person, workspace and service. The user takes it back with "Use Google for voice" (or "Apple") in [Settings, General](../settings/preferences.md), and the next press asks again. Offline, the line reads "Voice needs a connection".
- **Typing while listening.** Text typed before or after the spoken words stays, and listening goes on. An edit inside them pauses it, and so does an input method that composes characters.
- **Leaving.** A click or focus outside the box, a click in an extension's view, a switch to another window, a hidden tab and a switch to another text (another day, or the AI's question) stop the microphone. The words stay in the box, and "Paused" and "Nothing heard" are removed. The browser's own question about the microphone also takes the focus. So a click in an extension's view or a switch to another window while the line reads "Starting" stops the microphone only if the focus is still away half a second after listening begins.
- **Undo.** Once spoken words are in the box, Ctrl/Cmd+Z does not undo them or the text typed before them.
- **Failures.** "Microphone access is off" has "Try again". "English is not downloaded" also shows when the browser refuses a language that it said it had. "No voice service" means that the browser's service refused. If the service has never returned words, the button stays hidden until the browser is updated. "Voice stopped" is the line for any other error.

What leaves the device is in the [privacy model](../../privacy-model.md).

## Photos and files

"+" at the start of the box offers Take photo, Record video, Choose photo, Record sound and Add file. Record video opens the phone's camera, and is there only where the browser can do that (`capture`, on phones). Record sound is there only where the browser can record in a format that it names (`clients/app/src/record_sound.ts`). Files can also be pasted or dropped into the box; a dropped folder is left out. When text is copied together with a picture of it, as from a word processor, the text is pasted. A file dropped anywhere that takes none does nothing. The files wait in one row above the text and nothing is uploaded before Enter. The row is on every day's box, and is hidden while the box takes an answer to an extension's question. Unsent words and files stay with their day and workspace until the app closes or the user signs out, also in the launcher.

- A photo is a thumbnail. A video is its first picture with its length. A sound has a play button, its name and its length, and playing one pauses the others. Anything else, or a photo or video this browser can't show, is a name and a size.
- Record sound takes the place of "+" with "Stop" and the time. The words can be written and sent meanwhile. Stop puts the recording in the row, as "Recording 20261230121530" with the ending of its format. It also stops, and is kept in the same row, when the person leaves the screen, hides the page, turns the box to another day or closes it, when the microphone is unplugged, and just under 25 MB. Reloading or closing the page, or signing out, while it records asks first, as for a file in the row, and then loses it. A refused microphone reads "Microphone access is off", and a missing one "No microphone found".
- Each file has a remove button, with Undo in a status note. The row scrolls sideways by touch, by dragging, or with the wheel over it, and a new file scrolls into view. It is one Tab stop: the arrow keys, Home and End move between its buttons. Removing a file with the keyboard moves focus to the next one, else the one before, else the text.
- A file over 25 MB reads "Too large to send". Files past the tenth read "Over 10 files", and those that would take the entry past 100 MB read "Over 100 MB". Enter sends the others and leaves these in the box. With only such files and no text, Send is off.
- While the row holds a file, the chips are Task and Journal, with "2 tasks" and "1 task" in place of Task for a line with several, and "Ask AI" is hidden. In an encrypted workspace only Journal is offered, because a file's name in a task would reach the server in plain text.
- In a pane under 420 px high, or a short tile, the row takes the place of the entries.

Enter needs a file or text. On Journal, one entry is written: each file's link on its own line (`![[name]]` for an image, a video or a sound, else `[[name]]`), then the words. On Task, the links go in the notes of each task made, not in the journal. If the day's note can't be written or the task can't be made, the words and files go back in the box they were sent from, also when the workspace was switched meanwhile.

The entry shows its photos as 72 px thumbnails that open the file, and every other file as its name and size. Files upload one at a time. The one going up has a progress bar; the ones after it read "Waiting". Without a server a file reads "Uploads when online" and is tried again after a sync. Each of these has a remove button, which stops the upload and takes the link out of the note; its Undo puts the link back and starts the upload again. A refused file reads "Not uploaded:" with the reason, and Discard, with Try again when that can help. "Undo" on the entry, and discarding an entry that couldn't be written, also stop its uploads; the status note "Entry removed" or "Entry discarded" then has an Undo that puts the entry back and starts them again.

"Make it a task" on an entry with files makes the task from the words and puts the links in its notes. In an encrypted workspace an entry with files has no such button.

After Send, a file is kept on this device until the server has it, and so is a file added in a note. If the app closes, the upload starts again at the next start, or at the next sync if there is no connection then. Files of another workspace wait until the user opens that workspace again. In an encrypted workspace only the encrypted file is kept. One kept before the workspace was encrypted is encrypted at the next sync, or when the user next opens that workspace. A file the server refuses as too large is deleted from the device.

When the device has no room for a file, or the browser keeps no data, the file stays in memory and the entry adds "Keep the app open". Files in the box are also in memory only. While there are any of either, the browser asks before the page closes, and the desktop app before it quits. Switching workspace asks while a sent file is in memory only, also when the launcher follows the main window's switch: "N files haven't uploaded yet", with "If you leave this workspace now, you lose them." Signing out asks about every file that isn't uploaded, in the box, in any workspace or in another window, as it deletes the kept ones and signs the other windows out.

A file whose name isn't on the server reads "Not uploaded yet" on the user's other devices, and also here once the file is lost or deleted. While this device can't open some of the workspace's encrypted files, it reads "Not available", as the file may be one of those.

After a deploy, a part of the app that is missing reloads the page by itself, but not while a box holds words or files: a note then offers Reload.

## Web addresses

A pasted `http` or `https` address becomes a link in the same row when it is the whole paste and the caret's line has no words. It shows the page's site, and under it the path, or "Saved 12 Dec" when the page was saved before. An address that is typed, or pasted inside a sentence, stays text, and so does one pasted while the box asks the AI. A link has the same remove button as a file, is sent with Enter with or without words, and goes back in the box when the send fails. As with a file, the chips are Task and Journal, and only Journal where notes are encrypted.

On Journal each link is a line of the entry, before the words, and the page goes to [Saved](../extensions/saved.md). The entry says where it was filed, such as "Filed to Saved", with Undo. On Task the links go in the task's notes and nothing is saved.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Today, the docked tray, a phone | The saved line above the box. | No effect. |
| Narrow window, docked | The tray is a raised sheet above the bottom bar, and the box in it has the page's colour while it has the focus ([quick capture](quick-capture.md)). | Widening the window docks it as on the desktop; the text stays. |
| Another day's tray | Journal writes to that day's note; a task or event that names no day is on that day. On a day already gone, a line that names no day picks Journal. | No effect. |
| Desktop launcher, Write tab | A task or event shows the launcher's own "Saved" and "Open" line in place of the saved line, then the launcher hides; "Open" opens the task, or the calendar for an event. After "Run <name>" the launcher stays open and its tray shows how the start went. | No effect. |
| AI off | No "Ask AI", "Workflow" or "Run <name>" chip; a question is journal. | Turning the AI on adds the chip at the next keystroke. |
| Text starts with an extension's keyword | A chip for the reading, picked only when its preview answered within 50 ms. | Editing the text asks for the preview again; text that no longer starts with the keyword removes the chip. |
| Extension turned off or not running | No chip; the text is read as before. | No effect. |
| Answering the AI's question in the tray | No chips: the words answer the question. | No effect. |
| Encrypted workspace | Read on the device as everywhere. Tasks are not end-to-end encrypted, so a task's title reaches the server in plain text ([privacy model](../../privacy-model.md)); an event's text is sealed as other events are. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the docked tray ([quick capture](quick-capture.md)). In Today's own box, closes the AI's open card ([asking the AI](../ai/ai-bar.md)). Ask mode ends first. With the line of a saved task or event showing, closes that line first. | Same. |
| Android's Back, or the app's own Back and Forward | With the tray docked, the same as Escape, wherever the cursor is; the page stays. From Today's own page they go to another page, and the saved line closes. | Same. |
| Click outside | No effect. | No effect; the line stays. |
| Navigate away | The docked tray stays, with its text. The docked tray and Today's own box show the same text, files, picked chip and picked length, so text typed in one is in the other. It is kept in memory while neither is on screen, and is there when either opens again. | The line stays with the docked tray. On Today, the page's own box takes over the line, or the AI's open answer, from the docked tray. Leaving Today closes them. |
| Answer an extension's question | The box empties for the answer. Text typed before comes back afterwards, with its picked chip and length. An answer that was not sent joins that text as a new line. | Same. |
| Switch workspace | The box shows the text typed in the other workspace, if any; each person and workspace has its own. | The line closes. Undo from before the switch is cleared. |
| Window closed or reloaded | The text and files are lost. | A made record is already queued and is sent later. |
| Server unreachable | Reading works offline. A question that could not be sent goes back into the text, in front of anything typed since. | Tasks and events are made on this device and sent once back online. |
| Signed out | The text is lost, in every workspace. | Queued writes are kept ([sign out](../start/sign-out.md)). |
| Key unavailable | No effect on reading. | An event in an encrypted calendar with no key here cannot be saved; the write is refused with the server's message. |
| Changed elsewhere | No effect. | The line shows the task as it is now on this device. |
| Deleted elsewhere | No effect. | Undo of a task deleted elsewhere fails with the server's message. |
| Input changes | A keystroke reads the text again. | Same. |

## Interactions with other systems

**Permissions.** Needs write access to tasks or events. A refused write reverts and shows the server's message ([records and sync](../foundations/records-and-sync.md)).

**Encryption.** Reading happens on the device. See Modifiers for what a task and an event send.

**Offline and sync.** Tasks and events are queued writes. A workflow's start is not: offline, the tray says that it did not start.

**Other devices and members.** They see the record after sync. An assigned member sees the task as theirs.

**History and undo.** The line's Undo, and the undo list for Ctrl/Cmd+Z ([actions and input](../foundations/actions-and-input.md)).

**Containers.** A project keyword or "#tag" that names a project puts the task in it.

**Archived and locked state.** Another day's archived note shows "This note is archived." in place of the box.

**Workspace folder.** None for tasks and events.

**Publishing.** None.

**Extensions.** None yet.

**AI and MCP.** Only the Ask AI reading reaches the AI at Enter; a Workflow reading reaches it only once the saved workflow runs. No model reads a line to make a task or an event ([no AI](../../no-ai.md)). Once the record is made, a model may be asked whether [an open task covers it](#near-an-open-task).

**Notifications and webhooks.** Each task made sends "task.created"; each event, "calendar_event.created".

**Preferences.** The date format picks the date order the parser reads; the workspace's zone picks the day and time.

## Edge cases

- "buy milk" scores below the bar and is journal; Tab once picks Task.
- "dentist at 9" is an event today at 09:00 until 10:00.
- A line of only "@ben" is a task named "@ben".

## Open questions and verification

- Not confirmed: whether the box empties after an extension's reading runs; the code returns the result of the run as Task and Event do.
- The tray's rows for extension questions, people proposals and found tasks moved to [Needs you](../today/needs-you.md); the composer is unchanged by that.
- Kept tests for extension readings: `clients/app/test/extensions.test.tsx` "hands Today's text to a reading only after its keyword, waits 50 ms for the preview, and runs it as a command"; "refuses a manifest reading the app cannot offer".
- Kept tests for files: `clients/app/test/today_tray_kept.test.tsx` "today's tray photos and files", `clients/app/test/composer.test.tsx` "the files in the write box", `clients/app/test/capture_kinds.test.ts`, `clients/app/test/upload_fetch.test.ts`.
- Kept tests: `clients/app/test/today.test.tsx` "today tray readings" (the reading table, Ask AI, the Workflow reading, starting a workflow by name, the saved line and its Undo, Tab and Shift+Tab, @name while encrypted). The phrasings that name a workflow are in `crates/aquamarine-core/src/dates/run_line_cases.json`, which the core and `clients/app/test/intent_readings.test.ts` both read. `clients/app/test/today_tray_kept.test.tsx` "makes several events of one line while offline, and Undo all takes each one out"; "keeps the events it made when one of the line can't be saved, and puts only that one's words back". `clients/app/test/tray_draft.test.tsx` (text not sent, an open answer and the saved line across Today and the docked tray). `clients/app/test/undo.test.ts` "merges done notices of one kind within 2 seconds into one whose Undo all undoes each, and starts over after".
