# Demo

## Summary

`/demo` opens the real web app with no account and no server behind it. A signed-out visitor reaches it from the home page's "Try the demo" ([public site](../external/public-site-and-docs.md)). The person sees a workspace named "Demo" that already holds two sample sets: a 24-hour hackathon ("Driftwood Hack") and a term of coursework (two courses, "BIO 214 Marine Ecology" and "CS 220 Data Structures"). Every screen, editor and setting works on that data. Nothing leaves the browser: the app's requests go to a stand-in for the API (`clients/app/src/demo/backend.ts`) that keeps the workspace in an IndexedDB database of its own, `aquamarine_demo`. The demo uses no `localStorage`: what the app keeps there by name (open folders, views) goes to the same database, its unsent writes stay there rather than in the app's outbox database, and its device key is held in memory. A real session in the same browser, including a nearly full `localStorage`, is never read or changed. Keys an older demo left in `localStorage` (starting `aquamarine_demo:`) are deleted on load.

A bar across the top holds "Demo", three scripted questions, "Start over" and the filled button "Keep using it". The questions are "Plan my hackathon week", "Turn this lecture note into tasks" and "What's waiting for me?". The model is not called: each question replays a fixture, a recorded reply and a list of proposed changes, through the same proposal rows the [AI bar](../ai/ai-bar.md) uses.

The same two sample sets are the onboarding starter content when `starter` names one, and what `node script/drive.mjs seed --set <name>` makes.

## The simple case

A visitor opens `/demo`. Today shows the hackathon's and the courses' tasks and events for this week, dated from today. They press "Plan my hackathon week". The note "Driftwood Hack" opens, and a panel opens at the right with the question as its heading. The reply's first two lines show, with "More" under them. Then seven proposed changes appear, one line each: the change and task name ("Schedule “Collect photo consent forms”"), then the new time, muted ("Mon 11:00"), then a tick and a cross. "Apply 7", the panel's one filled button, is at the bottom. They press it. Each row now shows "Undo", and Today moves the tasks to their new times. After their fifth change to a task, note, project or event, once they are doing nothing else, the dialog "Keep using Aquamarine" opens with "What you made here stays in this browser.", "Sign up" and "Self-host".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Seeded: first visit (both sets, dated from today)
    [*] --> Kept: later visit (the stored workspace)
    Seeded --> Using
    Kept --> Using
    Using --> Answering: a question in the bar
    Answering --> Proposed: last reply paragraph shown
    Proposed --> Using: Close, or every change decided
    Using --> Offer: a quiet moment after the fifth write, or Keep using it
    Offer --> Using: Escape or outside click
    Using --> Seeded: Start over
```

- **Opening.** The page is `demo.html`, built separately from the app's own page, so the app's start-up files are unchanged. The server answers `/demo` with that file for anyone, signed in or not, with no session, cookie or boot script, and a policy that allows requests to this server only. A browser with no stored demo workspace gets both sets, dated from that day; a stored one is kept as it was left, its dates included.
- **"Start here".** On a device with only touch, its line "Press ? anywhere for the keyboard shortcuts." is left out when the workspace is seeded.
- **Which questions show.** A question shows only while what it is about is in the workspace: its note, and at least one open task it changes. Deleting "BIO 214 lecture 5, kelp forests" hides "Turn this lecture note into tasks"; "Start over" brings it back. The panel opens only from a question.
- **A question.** The panel opens beside the app (over the lower part of the window below 768 px). "Plan my hackathon week" first opens the note "Driftwood Hack", "Turn this lecture note into tasks" the note "BIO 214 lecture 5, kelp forests", and "What's waiting for me?" Today. The reply's paragraphs appear 450 ms apart in a live region, then the proposals. Only the first paragraph shows, cut to two lines, until "More"; "Less" folds it again. A proposal names a task by its title; one whose task was deleted or renamed is left out. A change's time follows the time format setting, with no leading zero in 12-hour time ("1:00 pm"). A name too long for the line ends in "…" and shows in full on hover. Asking again replaces the panel and makes fresh proposals; undecided earlier ones stay waiting.
- **Deciding.** The tick (labelled "Change task", "Add task" or "Add event") applies one change, the cross ("Dismiss") drops it, "Undo" puts the records back as they were. As on the server, it is refused when a record was edited after the change or no longer exists. While more than one change is waiting, one button accepts them all and counts them ("Apply 7"). Each decision is a write to the stand-in, which the app sees through its usual change feed.
- **The offer.** It opens by itself once per browser tab, after the fifth write to a task, note, project, event or capture, and never over what the person is doing: it waits until no field has the focus, no dialog, sheet or menu is open and nothing was typed for 5 seconds. The focus goes to the dialog itself, so Enter or Space typed on does nothing. Settings, themes and AI decisions do not count. Writes of one kind less than a second apart count once, so undoing a plan of seven tasks is one write. "Keep using it" opens it at any time. "Sign up" goes to `/session/new`, "Self-host" to `/docs/self-hosting`. Nothing made in the demo is carried into a new account.
- **Start over.** Replaces the stored workspace with both sets dated from today and reloads on Today. The new workspace has a new id, so the app drops its copy of the old one and any writes still queued for it. The offer can open by itself again.
- **What the stand-in answers.** Everything the app's screens read on the way: Today, Needs you (a booking request from Priya, before what the agents wait for), the sidebar, notes with their seen marks and viewers, related records, notifications, activity, web watches and calendar feeds (empty), and focus sessions, which start, extend and finish (finishing with "Done" completes the task). Opening a note, marking it seen and the note editor's suggestion decisions are answered as writes that change nothing the person made.
- **Autoplan and Replan.** `clients/app/src/demo/plan.ts` follows the server's rules: the work hours and days in Settings, five minutes free after each task and event, highest priority then nearest due day first, each task after the ones it waits for, and none after its due day. Autoplan puts an overdue task on today, Replan on any of its days. Times are planned in the browser's time zone. A task with no length gets the default length and never an estimate from similar tasks, so the switch "Use the time tasks really take" does not show. A preview does not count towards the offer; adding the blocks counts as one write. The fields of Settings, Workday start with the server's defaults: Monday to Friday, 09:00 to 17:00.
- **Channels.** General and the channel of Driftwood Hack are on, with invented messages by Mara, Claude Code, Codex and Gemini CLI, who have three tasks in Doing (`clients/app/src/demo/channels.ts`). Nobody answers what the visitor writes.
- **What the demo refuses.** A request for anything the stand-in does not hold answers "This isn't part of the demo." (404 for a read, 403 for a write), and the app shows it where it would show a server's refusal. That covers AI providers and keys, integrations, sharing, publishing, members, new workflows, running a workflow and extension installs. Nothing offers "Add extensions".
- **Pictures.** A picture up to 5 MB put in a note is kept in the demo's own database and shows after a reload (`clients/app/src/demo/files.ts`). For a larger one, or another kind of file, a notice says "The demo keeps only pictures up to 5 MB." and nothing stays in the note.
- **Lent books.** Collections also has a [collection made without an extension](../extensions/collections.md#collections-made-without-an-extension), with four books lent to people in People, one of them late. Its records can be added, changed and deleted; its name and fields can't.
- **People, Recipes and Study.** The demo has these three extensions, built into the page (`clients/app/src/demo/extensions.ts`) and run in the page itself, since its policy allows no code from text. They load when Collections, one of their screens, the Extensions settings or a note that links one of their records first opens. Their first request makes the sample records (`extension_records.ts`): six people with recent contacts, one gift idea and one debt, three recipes, and two courses with their assessments. The assessments are linked to tasks and to the two midterms on the calendar, which the workspace has from the start (`study_seed.ts`), so opening Study changes nothing. An assessment whose task was finished before then is under "Done", and one whose task was given up has no due date. The note "BIO 214 lecture 5, kelp forests" links the course Marine Ecology. What an extension writes by itself does not count towards the offer. Settings > Extensions can turn each of them off and on, and lists no others to install.
- **Workflows.** The demo has one workflow, "Study sessions", set to Auto, with one finished run that gave two study sessions a time. The run's changes can be undone, which sets the workflow to Ask. The workflow can be edited, turned off and removed. "Run now" is disabled, with the title "The demo doesn't run workflows". There is no "New workflow", "Import", "Duplicate" or "History", and no "Automate…" on tasks and notes. "Ready-made" lists the workflows without "Add".
- **Activity.** It lists what was changed since the workspace was seeded, with the same rules as [Activity](../shell/activity.md) on the server: one line for each change by the person or an extension, and one for the accepted changes of one answer. Before the first change it says "No changes yet" with no search box or chips. It keeps the last 200.

## Modifiers

Below 1024 px the three questions move into the bar's "…" menu with "Start over"; "Keep using it" stays. The app inside follows its own [narrow window](../shell/narrow-window.md) and tile rules; the bar adds one 44 px row above it.

## Cancel and interrupt

The panel's "Close" (×), or Escape inside the panel, stops a reply that is still appearing and makes no proposals; proposals already made stay waiting. Closing the tab keeps the workspace as it was.

## Interactions with other systems

- **Sample sets.** `clients/app/src/demo/starter/hackathon.json` and `coursework.json` are the one source. The server reads them at compile time (`routes/onboarding.rs`, `STARTER_SETS`); the demo imports them. Each set has projects, folders, notes (a canvas allowed), daily notes, tasks and events. Days are offsets from today (`0` today, `-1` yesterday) or a weekday in a week (`{"weekday": "tue", "week": 1}`, weeks starting Monday, `0` this week). Tasks may have a due day, a scheduled day and time, a project, a note and a done flag. Names, places and organisations are invented.
- **Onboarding.** The first step's `starter` takes `true` (content chosen by the uses ticked, as before), `false`, `"hackathon"` or `"coursework"`. A set name makes "Start here" and that set. Any other value is refused with "Starter must be true, false, hackathon or coursework" and nothing is made. The onboarding screens send no `starter` ([profile and onboarding](profile-and-onboarding.md)).
- **Fixtures.** `clients/app/src/demo/fixtures/*.json`, version 1: `id`, `label` (the bar's button), `prompt` (the panel's heading), an optional `note` to open first, `reply` (paragraphs) and `actions`. An action is `tasks_create`, `tasks_update` (with `target`, a task title) or `events_create`, with arguments in the sample sets' day format. They become proposals with the server's argument names and summaries.
- **Search, Today, Calendar.** Answered by the stand-in from the stored workspace. Search matches note titles and text (not canvases), task titles and notes, project names, event titles and locations, and messages in channels. People, recipes, courses and lent books are found as [search](../search/search.md) finds them on a server, by title and other names. Today lists the day's scheduled tasks, open tasks due that day with no time, overdue ones and the day's events; it has no routines.

## Edge cases

- IndexedDB blocked or full: the workspace keeps working in that tab and is lost on reload.
- "Start over" deletes everything in the demo's database, then seeds it again.
- Two demo tabs: each keeps its own copy and the last one to write wins on the next load.
- A stored workspace from an older demo version is replaced by a fresh one.
- The replies are fixed text written for the day the sets were seeded ("Driftwood Hack is in 9 days"). On a later visit to a kept workspace they no longer match the dates until "Start over".

## Design choice

Three layouts were mocked for the demo's own controls:

- **A, a bar above the app (chosen).** Live demos of other apps (Grafana Play, Plausible's live dashboard) mark themselves the same way: a strip above an unchanged product. It leaves the app's own layout, tiles and phone navigation as they are, and only user content scrolls.
- **B, a floating panel in a corner.** On phones it covers the bottom navigation and the note composer.
- **C, entries in the app's sidebar.** Needs changes inside the app for a page only the demo uses, and the sidebar is hidden on phones.

The scripted answer sits beside the app rather than in the AI bar because the AI bar needs a model, and a recorded answer in the real AI bar would claim a model the demo does not have.

## Open questions and verification

- Kept tests: `clients/app/test/demo.test.ts`; contract cases "site/demo" (`site.rs`) and "workspace/onboarding-starter-sets" (`workspace.rs`).
- In a browser: `node script/drive.mjs demo screenshot /tmp/x.png` needs no seed or drive-server.
