# Profile and onboarding

## Summary

Two short set-up flows follow sign-in. **Profile** asks a new identity for its name and the name of its first workspace; it appears only after a sign-in by an identity with no user yet (an emailed code to a new address, or a first GitHub sign-in). The web app never shows the client's profile screen: the server's own "Your name" page does that job before the web app starts. **Onboarding** walks a workspace that has not finished it through these steps: "Welcome" (what the workspace is for and the usual hours), "AI model (optional)", four questions about the person, one per screen, "Appearance" and "Projects". Both are gates in the [gate order](../foundations/navigation.md#starting): profile comes before choosing a workspace, onboarding after the [workspace folder](choose-a-workspace-folder.md) on the desktop. A row of three stages at the top, "Sign in", "Workspace" and "Set up", shows how far along the user is; the profile and folder screens are on "Workspace" and onboarding is on "Set up", and the current stage is marked for screen readers as the current step. Beside every step of profile, folder and onboarding a picture of the person builds from the answers: their name and workspace, their projects as bars (on a month ruler when a project has an end month), a week with their usual hours and weekly things, the people they deal with as initials, and the last three notes the model added.

A workspace the user switched to from another in the same session gets the same steps, with the hours of the workspace they came from on "Welcome" and "Back to <workspace>" in place of "Sign out".

A member who joins a workspace that has already finished onboarding gets only the steps that are theirs: "AI model (optional)", then the four questions. Without a model, the last question's "Next" or "Skip" finishes and opens Today. With one, the last question says "Next sends your answers to <host> to draft first tasks.", and "Next" or "Skip" opens "First tasks": "Drafting tasks from your answers…", then the drafts, each with "Add", under "Tasks you add go in the workspace's task list, where its other members see them too." There is no project field and no sample content switch, and no draft names a project. "Open Today" makes the added drafts as tasks with no project. When nothing comes back, the step says "No tasks were drafted from your answers.", and when the model fails, its message shows above, as on the questions. "Skip setup and go to Today" skips all their steps. Nothing they do changes the workspace's hours, look, projects or saved step.

Profile creation makes the user's first workspace, named by the "Workspace name" field ("<name>'s workspace" when the server gets a blank one), and adds the user to every workspace they were invited to. There is no invitation screen at this point. A user who already has a profile accepts or declines invitations later in the "Workspaces" dialog ([workspaces](workspaces.md)).

## The simple case

A new user signs in with GitHub. The screen "Name your workspace" asks for "Your name" and "Workspace name" (filled with "Personal"; "Personal", "Work" and "School" buttons fill it). They type "Ada" and press "Create workspace". The workspace exists and, being the only one, is chosen at once. On the desktop they choose its [workspace folder](choose-a-workspace-folder.md). Onboarding opens on "Welcome, Ada". They tick "Work", keep "Weekdays" as the usual hours and press "Next". On "AI model (optional)" they keep "Skip for now" and press "Next". To "What are you working on right now?" they type "Thesis" and "Moving flat" on two lines and press "Next"; they skip the other three questions. On "Appearance" they pick a colour preset, which applies at once, and press "Next". On "Projects" they see the projects "Thesis" and "Moving flat", leave "Add sample tasks and notes" on and press "Open Today". The app shows Today.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Profile: new identity
    Profile --> Profile: blank name (nothing sent)
    Profile --> Created: names sent (commit)
    Created --> Welcome: workspace not onboarded
    Welcome --> Model: Next (hours saved in the background)
    Model --> Welcome: hours save refused (error shown)
    Welcome --> Done: Skip setup and go to Today (commit)
    Model --> Questions: Next (model tested when connecting)
    Questions --> Questions: Next or Skip (answer saved in the background)
    Questions --> Look: Next or Skip on the fourth question
    Questions --> Model: Back on the first question
    Model --> Done: Skip setup and go to Today (commit)
    Questions --> Done: Skip setup and go to Today (commit)
    Look --> Look: each look choice (saved on server at once)
    Look --> Projects: Next (step recorded)
    Look --> Questions: Back (step recorded)
    Look --> Done: Skip setup and go to Today (commit)
    Projects --> Look: Back (step recorded)
    Projects --> Done: Open Today (commit)
    Done --> [*]
```

### Starting

**Profile.** The screen "Name your workspace" has "Your name" (focused, at most 80 characters), "Workspace name" (at most 100 characters) with the suggested names "Personal", "Work" and "School", the button "Create workspace" and "Sign out". The timezone is taken from this device ("UTC" when the device gives none).

**Onboarding.** It opens on the first step at once. In the background it reads the workspace's onboarding state; if another device got further, it moves to that step and fills in the answers saved there. If the read fails, the line "Couldn't load where you left off." (or the server's message) shows with "Try again"; the first step stays usable. A change made before the read finishes wins over the saved answers. Steps:

- "Welcome" (or "Welcome, <first name>"): the question "What will you use Aquamarine for?" with the checkboxes "Work", "Study", "Personal life" and "Writing and notes"; "Usual hours" with the radio buttons "Weekdays" (09:00–17:00), "Early weekdays" (07:00–15:00), "Evenings" (18:00–22:00, every day) and "Every day" (09:00–17:00), each showing its times in the workspace's clock; the link "Change days, time zone or week start", which opens the fields "Start", "End", "Days", "Timezone", "Clock" and "Week starts"; "Next".
- "AI model (optional)": the line "Needed for the AI bar, note suggestions and workflows. You can add one later in Settings, AI.", then two cards, "Skip for now" ("Four short questions. Answers stay as typed.", chosen at first) and "Connect a model" ("Asks a follow-up per answer and notes facts you can remove."), which opens "Model" and "API key" with "Only you can use this key." A user who already has "Use AI" on with a model sees that model's name instead of the fields. "Next" with a new model turns "Use AI" on, adds the model and tests it; a refused key keeps the user on the step with the provider's message. Picking "Skip for now" later, or skipping setup, removes the model this step added and turns "Use AI" off again when this step turned it on.
- The questions, one per screen, in this order: "What are you working on right now?", "What does a usual day hold?", "What do you keep losing track of?" and "Who do you deal with most?". Each has a text field (at most 2,000 characters), "Next", "Skip" and "Back", and four marks above it for the question reached. With a model, the first question also shows "Answers are sent to <host> to write follow-ups.", where the host is the model's. The last question has a link, "Bring a calendar, Todoist or notes", that opens in place the ways to bring things in that Settings already has: for an owner or admin, [calendar feeds](../calendar/feeds.md) and, when the server has Todoist credentials, a Todoist row with "Connect" ([connections](../settings/connections.md)); for everyone, the [Markdown import](../notes/import-and-export.md). What is brought in does not change the questions or the projects.
- "Appearance": "Mode" (Light, Dark), the preset buttons under "Colours" and "Styles", and "Font" (Sans, Serif, Mono), with "Next" and "Back".
- "Projects": a list of project fields (at most 80 characters each, at most 5 projects), each with a remove button labelled "Remove <name>", the button "Add project" while there are fewer than 5, with a model the "Drafted first tasks" it suggested, each with "Add" (pressed: "Added"), the switch "Add sample tasks and notes" (on by default), for an owner or admin who answered at least one question the switch "Personal tab" (off at first), and "Open Today" with "Back". Turning "Personal tab" on installs the Personal extension from the server's index when it is not installed, then asks "Enable Personal?" with its question about what it may reach, as Settings does; cancelling leaves the switch off. Turning it off disables the extension.

Every step has "Sign out", or "Back to <workspace>" after a switch from another workspace. Every step but "Projects" also has "Skip setup and go to Today". Every step after the first has "Back".

Focus starts on each step's heading, the first step's too, so a screen reader reads it; the same happens on each question and follow-up. "Change days, time zone or week start" and "Bring a calendar, Todoist or notes" go away when pressed, and focus moves to the first field they opened. On "AI model (optional)" each card's radio button is named by its title and described by the line under it. The crash-report switch is described by its hint.

### Ending at once

On profile a blank name (only spaces) shows "Enter your name." and sends nothing. On onboarding, "Skip setup and go to Today" finishes at once with no projects and no starter content.

### Becoming extended

"Create workspace" (or Enter in either field) on the profile screen sends the names. On onboarding, the "Projects" step is filled until the user edits that list: with a model, from the projects in its facts; without one, from each line of the answer to "What are you working on right now?", where an answer of a single line is split at commas, semicolons and " and " ("Finishing my thesis draft and moving flats" gives "Finishing my thesis draft" and "Moving flats"), each with a capital first letter and no full stop at the end; with neither, from the uses ticked (Work gives "Work", Study "Study", Personal life "Home" and "Health", Writing and notes "Writing"). Without a model, the picture draws one bar per project in that answer and one person per comma-separated name in the answer to "Who do you deal with most?". With a model, "Next" on a question with an answer sends the answers so far to the model; its first reply to a question puts a follow-up in the question's place, under the answer, and each reply replaces the facts known for that question. One follow-up per question; its answer is sent too, then the next question opens. Facts that are notes show at the foot of the picture, each with "Remove <fact>". When any model request fails, "<model> could not be reached. Setup continues with your answers." shows and the rest of setup goes on without the model. With a model, opening "Projects" asks it once for first tasks. Answers, follow-ups, facts and the question reached are saved in the background as they change, and again with the finish. Picking hours fills the start, end and days. "Next" on "Welcome" moves to the next step at once and saves the hours and answers in the background; if the save is refused, the app returns to "Welcome" with the server's message (or "Couldn't save your hours. Try again."). Each choice on "Appearance" is sent at once, so the theme applies while the user looks. "Next" and "Back" move at once and record the step in the background; a failure to record it is not shown. These calls wait for the server and are not queued ([records and sync](../foundations/records-and-sync.md)).

### While extended

"Create workspace" is disabled while the call waits. On "Projects" "Open Today" and "Back" are disabled while finishing. A refused call shows the server's message.

### Finishing

- **Profile accepted.** The user, their workspace and their invitations' workspaces exist. With one workspace it is chosen at once; with several the workspace screen shows.
- **Profile already exists (conflict).** The server refuses a second profile with "profile already set up"; the app shows it.
- **"Open Today" or "Skip setup and go to Today".** The app goes to Today, then the server marks the workspace onboarded and the app refreshes it. If an earlier background save of the hours failed, finishing waits for it and stops on its error. Non-blank project names are created (the app sends each name once; the server keeps at most 5). If the switch is on, the starter content is added: the note "Start here" always, and, depending on the uses ticked (everything when none is ticked): "Weekly review" (a template) and the task "Plan tomorrow" for Work; "Drafts" for Writing and notes; "Plan a study session" for Study; the routine "Morning" for Personal life; "Try a focus session" only when no use is ticked. The API also takes a sample set's name as `starter` ("hackathon" or "coursework"), which adds "Start here" and that set in place of the content above; the screens do not offer it yet ([demo](demo.md#interactions-with-other-systems)). Finishing again does not add anything again. If the finish call fails, the user stays on "Projects".

### Sample tasks and notes

"Sample tasks and notes" on the Data tab of Settings has "Add", for every member. It adds the note "Start here" always, and, depending on the uses ticked in setup (everything when none is ticked): "Weekly review" (a template) and the task "Plan tomorrow" for Work; "Drafts" for Writing and notes; "Plan a study session" for Study; the routine "Morning" for Personal life; "Try a focus session" only when no use is ticked. While a note titled "Start here" is there, nothing is added and "The samples are here already, with the note “Start here”" shows. With encrypted notes the button is disabled, "Off because your notes are encrypted."

### Server: steps, member answers, first tasks and skipping

- **Steps.** The server records `workday`, `model`, `about`, `look` and `first` as the step reached.
- **Member answers.** Besides the workspace's answers, each member has their own answers to four questions: what they are working on (`working_on`), what a usual day holds (`days`), what they keep losing track of (`dropping`) and who they deal with most (`people`). `GET /onboarding` answers them as `member` to the asking member only; another member sees their own. `PATCH /onboarding` saves `member` with any of `at` (the question reached, 0 to 3), `answers`, `follow_ups` and `facts`. A question left out of `answers` or `follow_ups` keeps its saved value, null clears it, and `facts` replaces the saved list. An answer is at most 2,000 characters, a follow-up question at most 200 and its answer at most 2,000, and there are at most 40 facts of at most 200 characters each. Anything past these limits is refused with 422 and nothing is saved. Once the member has finished, a `member` sent again is ignored.
- **First tasks.** Finishing takes `tasks`, at most 5, each with a title of at most 200 characters, 1 to 480 minutes, and a project named in the same request's `projects` or none. They are created after the projects. A task outside these limits refuses the whole finish with 422, and nothing is created.
- **Where the answers go.** When the member finishes, whether or not starter content was asked for, their answers are written under the headings "Working on", "Most days", "Losing track of" and "People": the facts for that question one per line, or, with no facts, the answer as typed followed by the follow-up's answer. A question with nothing to write gets no heading. In a workspace with one member the text is added to the end of the newest note titled "Memory" in any case (so an older "memory" note is kept and added to), which is created with the title "Memory" in the top-level folder "System" when there is none. That folder is made when missing. A memory note still at the top level is moved into it; one in another folder stays there. With more than one member, or when the workspace's notes are end-to-end encrypted (the server can neither find nor write the note), it is added to the end of that member's "About me" ([models and servers](../ai/models-and-servers.md)), and the part past 2,000 characters is cut off. A member who answered nothing gets no note and no change. The member's saved answers are then removed; only the fact that they finished is kept.
- **Skipping.** Finishing with `skip: true` marks the workspace onboarded and creates nothing (no projects, tasks or starter content, whatever else was sent), writes no note and no "About me", and removes the member's saved answers.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Invited address | Invitations are accepted when the profile is created; no prompt. With more than one workspace the workspace screen shows instead of opening the new one. | No effect. |
| Sign-ups closed | The profile step shows only for an address that is an operator's, has a request an operator approved, or has a workspace invitation waiting; addresses match ignoring case and surrounding spaces. Anyone else sees "No account yet" with Sign out: with no request yet, the request line (see [sign in](sign-in.md)), "Send a request as <address>.", "Note (optional)" and "Request access", which records the request as confirmed; with a request waiting, "Your request is waiting for approval." `POST /profile` answers 403 "Sign-ups on this server are closed." for such an address. A request typed on the sign-in page lets its address in only once an operator approves it and that address signs in. | An approval takes effect the next time the screen loads. |
| Resumed on another device | Opens at the step the other device recorded, with its answers. | Each step change is recorded; a device already showing onboarding does not follow another device's steps until onboarding is opened again. |
| Switch on (the default) | Starter content is added. | No effect. |
| Uses ticked | The suggested projects and the sample content follow them. | Changing uses changes the suggested projects until the project list is edited. |
| Desktop app | Onboarding comes after the workspace folder. | No effect. |
| Web app | No client profile screen (the server's "Your name" page comes before the web app); the same onboarding screen. | No effect. |
| Narrow window | The picture shows under the step's action, with Back, Skip setup and Sign out (or Back to the previous workspace) under the picture. | No effect. |
| Switched to from another workspace in this session | Every step, as on a first run. "Welcome" starts with that workspace's hours (unless this one has saved its own). "Back to <workspace>" replaces "Sign out" while the user still belongs to it. | No effect. |
| Reduced motion | What an answer adds shows in the picture without moving. | No effect. |
| Joined a workspace that finished onboarding | Opens on "AI model (optional)"; no "Back" there. The first question shows "Saved to About me in Settings. Only you see it." Neither the step reached nor the workspace's answers are sent. | The last question finishes. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the gate is the only screen. | Cannot happen. |
| Switch workspace | Only after a switch from another workspace, as "Back to <workspace>". Onboarding stays unfinished and opens again with this workspace. | The same. |
| Window hidden or closed | The profile names are lost. Onboarding resumes at the last recorded step with the saved answers; hours not yet saved are lost, look choices are already saved. | The same. A call that arrived is kept. |
| Server unreachable | The error shows ("Could not reach <address>"); nothing saved. | The same; the step stays or returns to "Welcome". |
| Signed out | "Sign out" on the profile, workspace, folder and onboarding screens signs out at once, asking only when writes are waiting ([sign out](sign-out.md)). A 401 answer to any call signs this device out and shows sign-in. | Same. |
| Key unavailable | Cannot happen: keys come after. | Cannot happen. |
| Changed elsewhere | If onboarding finishes on another device, this device continues to the main window after its next sync reads the workspace. | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

The user is left on the same step, or past the gate.

## Interactions with other systems

**Permissions.** Onboarding belongs to the workspace, not the member: any member who opens a workspace that was never onboarded sees it, and the server accepts its steps from any member. The answers to the four questions belong to the member who gave them. A member added to a workspace that finished onboarding owes their own steps: their membership is stored with `setup` `{"done": false}`, and `/me` answers `account.setup_pending: true` until they finish or skip. The same flag is on that workspace's entry in the workspace lists (`/me` `accounts`, sign-in answers) and on the answer to "Join", so the app opens the steps without first showing the main window. Members added before onboarding finished, and members from before this flag existed (`setup` `{}`), owe nothing.

**Encryption.** None; workspaces start unencrypted.

**Offline and sync.** Waits for the server.

**Other devices and members.** The step reached, the answers and the finished state sync, so a second device resumes or skips onboarding.

**History and undo.** None. Settings can change every choice later.

**Containers.** The first workspace is created with the profile.

**Archived and locked state.** None.

**Workspace folder.** On the desktop, the folder gate comes first.

**Publishing.** None.

**Extensions.** The "Personal tab" switch on "Projects" installs and enables the Personal extension.

**AI and MCP.** `POST /onboarding/follow_up` sends the member's answers so far to their model and answers one follow-up question for the question just answered (none when that question already has one) and the facts its answers give. `POST /onboarding/draft_tasks` sends the answers, follow-ups, facts, project names and any titles the client includes, and answers at most 5 first tasks; a task whose project is not one of those sent gets no project. Both need "Use AI" on and a model chosen, give the model no tools, save nothing, and refuse tokens made in Settings. Facts and tasks that do not fit the limits above are left out of the answer. A model that fails answers 502 with a message that starts with the model's name. The memory note written at finish is read by the assistant like any other memory note.

**Notifications and webhooks.** None.

**Preferences.** Work start and end, work days, timezone, clock and week start are workspace preferences. Theme, theme tokens, theme style and font are the member's own. A preset on "Look" sends the theme, colours and style only; the accent stays as it was, since the look step does not take it.

## Edge cases

- Profile timezone that the server does not know becomes "UTC".
- Blank project names are skipped.
- Until the workspace's first read finishes, the app does not know the workspace needs onboarding and shows a loading screen; onboarding or the main window replaces it when the read arrives. A device that already has a copy of the workspace shows from that copy at once.
- A joining member's drafted first tasks never name a project, since the workspace's projects are someone else's; finishing again makes no second copy.
- The "Start here" page tells the user "Press ? anywhere for the keyboard shortcuts." The key opens the shortcut list in the desktop and web builds ([actions and input](../foundations/actions-and-input.md)).

## Open questions and verification

- The server's look step reads only `theme`, `font`, `theme_style` and `theme_tokens` (`crates/aquamarine-server/src/routes/onboarding.rs`; contract case in `crates/aquamarine-contract/tests/cases/workspace.rs`), so the client leaves `accent` out of a preset it saves there. Test: `clients/app/test/app.test.tsx` "walks a new workspace through onboarding before the shell".
- Product question: should a person who already has a profile be told when they are added to a workspace? They are listed in the "Workspaces" dialog with "Join" and "Decline", but nothing tells them until they open it (the workspace button shows a dot).
- Not confirmed: what happens when the workspace is deleted elsewhere during onboarding.
- Kept tests: `clients/app/test/app.test.tsx` "resumes onboarding at the step another device reached, with its answers"; "shows an onboarding load failure with Try again instead of loading forever"; "walks a new workspace through onboarding before the shell"; "pre-fills onboarding from what the workspace is for and lands on Today with it"; "skips onboarding without creating anything"; "returns to the first step when its background save is refused"; "gives a member who joins a set-up workspace only the model and question steps, leaving the workspace's onboarding alone"; "offers a joining member with a model their drafted first tasks after the last question, without projects"; "lets a member who joins skip their steps and land on Today"; "opens a joined workspace's own steps from the Join answer, without the shell, before /me answers"; "offers the Personal tab on the last step to …" (owner who answered, owner who skipped, member). `clients/app/test/store.test.js` "asks for a profile when GitHub sign-in made a new identity" (listed in [sign in](sign-in.md)); "picks up a theme and onboarding finished on another device". Contract cases (`crates/aquamarine-contract/tests/cases/workspace.rs`): "workspace/onboarding-show", "workspace/onboarding-update", "workspace/onboarding-first-step", "workspace/onboarding-starter-follows-uses", "workspace/onboarding-starter-sets", "workspace/onboarding-sample-once", "workspace/onboarding-validates", "workspace/onboarding-finish-writes-member-answers", "workspace/onboarding-joining-member-steps", "workspace/onboarding-model-routes"; and "signin/magic-link-profile-and-workspaces" (`signin.rs`) for the profile.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
