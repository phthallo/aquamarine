# Using Aquamarine

Aquamarine is a self-hosted app for notes, tasks and a calendar, with routines, focus sessions, optional AI help and extensions. This page outlines each area of the app and how to reach it. For setup, see [install](/docs/install) and [self-hosting](/docs/self-hosting).

## Today

Today is the first screen in the sidebar. Open it with `Alt+1` in the web app or `Ctrl+1` (`Cmd+1` on macOS) in the desktop app. It lists the day as one timeline: finished tasks, the task to do now, events, scheduled tasks and the free time between them. Arrows in the header move to other days.

Beside the timeline, or below it on a phone, "Today's note" has a write box with the placeholder "Add to today's note". Each message you send is added word for word to today's daily note under a "Journal" heading, with the time. With the AI on, it also saves tasks, events and people from the message, each with Undo. With the AI off, a line written as `- [ ] call mum` becomes a task.

`Ctrl+N` (`Alt+N` in the web app) opens the same write box under any page. The daily note is titled with the ISO date and kept in a "Daily notes" folder. "Daily note" in the sidebar opens it.

## Notes

A note is a page with a Markdown body. Notes live in a page tree in the sidebar and on the Notes screen (`Alt+4` in the web app, `Ctrl+4` in the desktop app). A folder holds notes and other folders. Use "New note", "New folder" and "New section" to add pages.

Typed triggers add references while you write:

- `[[` opens a list of note titles. Choosing one writes a link such as `[[Weekly review]]`. The linked note lists your note under "Links here" in its Links section.
- `@` lists people from the People extension, notes and open tasks in one list. Choosing a person inserts a pill that shows their current name and opens their record. A note is inserted as a link, and a task as a task reference.
- `+` lists projects and inserts a reference to the one you choose.
- `%` lists recipes from the Recipes extension and inserts a pill like a person's.

`@`, `+` and `%` open their list once you type a letter after them, or when you press Tab straight after the character. They do nothing inside code, in a web or email address, or straight after a letter, so `ann@example.com` and `+61` stay as you typed them.

Write tags as `#name` in a note or a task. The "Tags" tab in Settings renames, colours and deletes them.

The globe button in a note's toolbar publishes a read-only copy at a public address. See [publishing](/docs/publishing) for details.

## Tasks and projects

Tasks are on the Lists screen. The "View" menu in its header switches between nine views of the same tasks, such as "List", "Kanban" and "Planner". The chips above the views include "All", "Unscheduled" and one chip per project.

A project is a named, coloured group of tasks, and a task belongs to at most one project. Press "+" in the chip row to add one, and drop a task on a chip to move it there. Folders group notes, and projects group tasks.

When you type a task title, the server reads dates, times, lengths, priority, tags and a project keyword out of the words. "Call mum tomorrow 5pm #family" becomes the title "Call mum", due tomorrow, scheduled at 17:00, tagged "family".

## Calendar

The Calendar screen opens with `Alt+2` in the web app or `Ctrl+2` in the desktop app. It shows events and scheduled tasks as blocks in day columns, and the "View" switch chooses "Day", "3 days" or "Week". Click or drag in a column to make an event, or use "New event". An event can repeat.

A calendar feed is a calendar you subscribe to by an ICS or webcal link, such as public holidays or a school timetable. Add one in Settings, "Integrations", under "Calendar feeds", with "Add a calendar by link". Feed events are read-only.

## Routines and focus

A routine is a named list of steps that you repeat on chosen days, such as a morning routine. Make one on the Routines screen with "New routine", and press "Start" on its row to go through the steps with a clock. Today lists the routines due that day.

A focus session is a timed stretch of work, usually on one task. Start one with "Start focus" on Today or on the Focus screen. You can extend, pause or finish it, and finished sessions are listed under "Recent".

## Search and commands

The command palette finds screens, records and commands as you type. Open it with `Alt+K` (`Cmd+K` on macOS) or the "Search and commands" button in the sidebar header, then press Enter to run the highlighted row. Its last row, "Search everything for ...", opens the Search screen, which finds notes, tasks, projects and routines.

`Ctrl+J` (`Cmd+J` on macOS) opens the AI when it is on. When the AI is off, it opens the palette instead.

Press `?` outside a text field to open "Keyboard shortcuts". `Ctrl+Z` outside a text field undoes the last change that offered an Undo button.

## AI

The AI is optional. Each person turns it on for themselves with "Use AI" in Settings, "Behaviour", and connects their own model on the "Models and tools" tab. With it off, the rest of the app works as before.

When it is on, `Ctrl+J` opens the AI bar. Type a question or describe a change in the field "Ask, or describe a change". Text you have selected on screen goes with the question.

The assistant proposes changes and does not make them. Proposals show in the AI panel and on the screen they would change, such as dashed blocks on the calendar. You accept each one with its button, such as "Add task" or "Apply edit", or press "Dismiss". After you accept, "Undo" takes the change back.

## Workflows

A workflow is a job you set up for yourself on the "Workflows and agents" screen. It starts at a time on chosen days, every few hours, or when a task, event, note or extension record changes. It either follows written instructions with the AI or runs one tool with no AI.

Runs happen on the server while you are away. A new workflow is set to "Ask": every change a run wants to make waits until you press "Accept" or "Dismiss".

## Extensions

An extension adds views, widgets, palette commands and records to a workspace. Install and turn on extensions in Settings, on the "Extensions" tab. Press "Install" on an entry under "Available", then turn on its switch and confirm. Only the workspace owner or an admin can do this.

The server's extension index offers four: Word count, Recipes, People and Personal. To write your own, see [extensions](/docs/extensions) and the [extension API](/docs/extension-api).

## Encryption

Encryption is optional and set up in Settings, "Encryption". On the desktop app, "Account key" makes the account key and shows a recovery code once. Write the code down, because it is the only way back into your encrypted data if you lose every device.

After that you can choose "Encrypt end to end" for notes and calendar events. The server then stores only ciphertext, and a device that has not been approved shows those records as locked.

## Workspace folder

On the desktop app, each workspace has a workspace folder on disk. The app writes your notes into it as Markdown files and your task lists beside them. It reads back changes you make with other tools, and you can open the folder in Obsidian.

You choose the folder when you first sign in on the desktop, with "New folder" or "Use existing folder". Settings shows its status in the "Folder" row. The web app has no workspace folder.
