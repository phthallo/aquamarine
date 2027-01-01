# Profile and onboarding

## Summary

Two short set-up flows follow sign-in. **Profile** asks a new identity for its name and the name of its first workspace; it appears only after a sign-in by an identity with no user yet (an emailed code to a new address, or a first GitHub sign-in). The web app never shows the client's profile screen: the server's own "Your name" page does that job before the web app starts. **Onboarding** walks a workspace that has not finished it through three screens: "What will you use Aquamarine for?" (with the usual hours), "What are you working on right now?" (each line becomes a project) and "Light or dark?". What only the AI uses is asked later, right after the person connects their first model ([questions after connecting a model](#questions-after-connecting-a-model)). Both are gates in the [gate order](../foundations/navigation.md#starting): profile comes before choosing a workspace, onboarding after the [workspace folder](choose-a-workspace-folder.md) on the desktop. A row of three stages at the top, "Sign in", "Workspace" and "Set up", shows how far along the user is; the profile and folder screens are on "Workspace" and onboarding is on "Set up", and the current stage is marked for screen readers as the current step. Beside every step of profile, folder and onboarding a picture of the person builds from the answers: their name and workspace, their first five projects as bars, filled in as they type, and a week with their usual hours.

A workspace the user switched to from another in the same session gets the same steps, with the hours of the workspace they came from on the first screen and "Back to <workspace>" in place of "Sign out".

A member who joins a workspace that has already finished onboarding gets only the step that is theirs, "Light or dark?", with "Open Today" and "Skip setup and go to Today". Nothing they do changes the workspace's hours, projects or saved step.

Profile creation makes the user's first workspace, named by the "Workspace name" field ("<name>'s workspace" when the server gets a blank one), and adds the user to every workspace they were invited to. There is no invitation screen at this point. A user who already has a profile accepts or declines invitations later in the "Workspaces" dialog ([workspaces](workspaces.md)).

## The simple case

A new user signs in with GitHub. The screen "Name your workspace" asks for "Your name" and "Workspace name" (filled with "Personal"; "Personal", "Work" and "School" buttons fill it). They type "Ada" and press "Create workspace". The workspace exists and, being the only one, is chosen at once. On the desktop they choose its [workspace folder](choose-a-workspace-folder.md). Onboarding opens on "What will you use Aquamarine for?". They tick "Work", keep "Weekdays" as the usual hours and press "Next". To "What are you working on right now?" they type "Thesis" and "Moving flat" on two lines, which show in the picture, and press "Next". On "Light or dark?" they pick "Dark", which applies at once, and press "Open Today". The app shows Today, and the projects "Thesis" and "Moving flat" exist.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Profile: new identity
    Profile --> Profile: blank name (nothing sent)
    Profile --> Created: names sent (commit)
    Created --> Uses: workspace not onboarded
    Uses --> Projects: Next (hours saved in the background)
    Projects --> Uses: Back, or hours save refused (error shown)
    Uses --> Done: Skip setup and go to Today (commit)
    Projects --> Look: Next or Skip (step recorded)
    Projects --> Done: Skip setup and go to Today (commit)
    Look --> Look: Light or Dark (saved on server at once)
    Look --> Projects: Back (step recorded)
    Look --> Done: Open Today, or Skip setup and go to Today (commit)
    Done --> [*]
```

### Starting

**Profile.** The screen "Name your workspace" has "Your name" (focused, at most 80 characters), "Workspace name" (at most 100 characters) with the suggested names "Personal", "Work" and "School", the button "Create workspace" and "Sign out". The timezone is taken from this device ("UTC" when the device gives none).

**Onboarding.** It opens on the first step at once. In the background it reads the workspace's onboarding state; if another device got further, it moves to that step and fills in the answers saved there. If the read fails, the line "Couldn't load where you left off." (or the server's message) shows with "Try again"; the first step stays usable. A change made before the read finishes wins over the saved answers. Steps:

- "What will you use Aquamarine for?", with the checkboxes "Work", "Study", "Personal life" and "Writing and notes"; "Usual hours" with the radio buttons "Weekdays" (09:00 – 17:00), "Early weekdays" (07:00 – 15:00), "Evenings" (18:00 – 22:00, every day) and "Every day" (09:00 – 17:00), each showing its times in the workspace's clock; the link "Change days, time zone or week start", which opens the fields "Start", "End", "Days", "Timezone", "Clock" and "Week starts"; "Next".
- "What are you working on right now?": a text field where each line is a project, with "Next", "Skip" (which empties it) and "Back". The link "Bring a calendar, Todoist or notes" opens a dialog with the ways to bring things in that Settings already has: for an owner or admin, [calendar feeds](../calendar/feeds.md) and, when the server has Todoist credentials, a Todoist row with "Connect" ([connections](../settings/connections.md)); for everyone, the [Markdown import](../notes/import-and-export.md). Its name lists only the ways this person has.
- "Light or dark?": "Light" and "Dark", each with a small picture of Today in its own colours, with "Open Today" and "Back". The one in use is pressed. A colour preset picked earlier keeps its family.

Every step has "Sign out", or "Back to <workspace>" after a switch from another workspace. Every step has "Skip setup and go to Today". Every step after the first has "Back".

Focus starts on each step's heading, the first step's too, so a screen reader reads it; on the second it starts in the text field, which the heading names. Ctrl+Enter there is "Next". "Change days, time zone or week start" goes away when pressed, and focus moves to the first field it opened.

The colours, the font, the Personal extension, the crash report switch and the sample tasks and notes are in Settings (Appearance, Extensions, About > Diagnostics, Data). Setup asks about none of them: no sample content is added, and crash reports stay unanswered, which is off, until the [notification](../shell/notifications.md) or Settings answers them.

### Resuming a setup begun in an older app

Older apps had eight screens. Their saved step opens the screen that is nearest: `workday` the first, `model` and `about` (the four questions) the second, `look` and `first` ("Projects") the third. The second screen holds the project names they edited, else those a model made of their first answer, else that answer split as the older app split it. Their answers to the other questions, and first tasks a model drafted that they had added, are kept and go with "Open Today". A model they connected stays.

### Questions after connecting a model

When a person adds their first AI model in Settings, the questions setup left open, in place of the app: "What does a usual day hold?", "What do you keep losing track of?" and "Who do you deal with most?", one per screen, each with "Next" ("Done" on the last), "Skip" and, after the first, "Back". Marks above the heading show the question reached. The picture shows the workspace's first five projects, the week, and the people typed in the last answer. The end goes back to the Settings tab they were on.

- They are asked once for each person, whatever workspace they finish them in, and only those not answered already in an older app's setup. Someone who finished setup in an older app, or had a model before they came to the workspace, is not asked. A second model asks nothing.
- They open on the device that added the model, and again after a reload there. Other devices keep what they show. "Undo" on the "Added <model>" notice closes them.
- With "Use AI" on, the first one says "Answers are sent to <host> to write follow-ups.", where the host is the model's. "Next" on an answer sends the answers so far to the model; its reply may put one follow-up in the question's place, under the answer. Facts that are notes show at the foot of the picture and people beside the week, each with "Remove <name>". When a request fails, "<model> could not be reached. Your answers are kept." shows and the other questions go on without the model. With "Use AI" off nothing is sent.
- Answers, follow-ups, facts and the question reached are saved as they are given. The last "Done" or "Skip" writes them where the assistant reads them ([where the answers go](#server-steps-member-answers-and-skipping)); when that fails, the message shows and the question stays. When the questions can't be loaded, the app shows instead and asks once the server answers.

### Ending at once

On profile a blank name (only spaces) shows "Enter your name." and sends nothing. On onboarding, "Skip setup and go to Today" finishes at once with no projects and no starter content.

### Becoming extended

"Create workspace" (or Enter in either field) on the profile screen sends the names. On onboarding, the picture shows each project as its line is typed. Empty lines make nothing, and a name that is there twice, in any case, makes one project. More than 50 projects shows "Up to 50 projects can be added here.", and a line over 80 characters "A project name can have up to 80 characters."; the step stays and the text is kept. The text is saved in the background once typing pauses and with each move, and again with the finish. Picking hours fills the start, end and days. "Next" on the first screen moves to the next step at once and saves the hours and answers in the background; if the save is refused, the app returns to the first screen with the server's message (or "Couldn't save your hours. Try again."). "Light" and "Dark" are sent at once, so the theme applies while the user looks. "Next" and "Back" move at once and record the step in the background; a failure to record it is not shown. These calls wait for the server and are not queued ([records and sync](../foundations/records-and-sync.md)).

### While extended

"Create workspace" is disabled while the call waits. On "Light or dark?" "Open Today" and "Back" are disabled while finishing. A refused call shows the server's message.

### Finishing

- **Profile accepted.** The user, their workspace and their invitations' workspaces exist. With one workspace it is chosen at once; with several the workspace screen shows.
- **Profile already exists (conflict).** The server refuses a second profile with "profile already set up"; the app shows it.
- **"Open Today" or "Skip setup and go to Today".** The app goes to Today, then the server marks the workspace onboarded and the app refreshes it. If an earlier background save of the hours failed, finishing waits for it and stops on its error. Each project name that the workspace has no project of already, in any case, is created (at most 50). Finishing again does not add anything again. If the finish call fails, the user stays on the step.

### Sample tasks and notes

"Sample tasks and notes" on the Data tab of Settings has "Add", for every member. It adds the note "Start here" always, and, depending on the uses ticked in setup (everything when none is ticked): "Weekly review" (a template) and the task "Plan tomorrow" for Work; "Drafts" for Writing and notes; "Plan a study session" for Study; the routine "Morning" for Personal life; "Try a focus session" only when no use is ticked. While a note titled "Start here" is there, nothing is added and "The samples are here already, with the note “Start here”" shows. With encrypted notes the button is disabled, "Off because your notes are encrypted." The API's `starter` on the finish adds the same content, or with a sample set's name ("hackathon" or "coursework") that set; the screens do not send it ([demo](demo.md#interactions-with-other-systems)).

### Server: steps, member answers and skipping

- **Steps.** The server records `workday`, `model`, `about`, `look` and `first` as the step reached; the app now records `workday`, `about` and `look`.
- **Member answers.** Besides the workspace's answers, each member has their own answers to four questions: what they are working on (`working_on`), what a usual day holds (`days`), what they keep losing track of (`dropping`) and who they deal with most (`people`). `GET /onboarding` answers them as `member` to the asking member only; another member sees their own. `PATCH /onboarding` saves `member` with any of `at` (the question reached, 0 to 3), `answers`, `follow_ups` and `facts`. A question left out of `answers` or `follow_ups` keeps its saved value, null clears it, and `facts` replaces the saved list. An answer is at most 2,000 characters, a follow-up question at most 200 and its answer at most 2,000, and there are at most 40 facts of at most 200 characters each. Anything past these limits is refused with 422 and nothing is saved. `projects` is at most 50 names. Once the member has finished, a `member` sent again is ignored, unless questions are left for later.
- **Questions for later.** Finishing with `ask_later: true` keeps in `member.owed` which of the last three questions were not asked. `/me` answers `account.questions_pending: true` while there are some, the member has a model, none of their models is older than their membership, and they have not been through the questions in any workspace. `step: "questions"` writes the answers and ends them.
- **First tasks.** Finishing takes `tasks`, at most 5, each with a title of at most 200 characters, 1 to 480 minutes, and a project named in the same request's `projects` or none. They are created after the projects. A task outside these limits refuses the whole finish with 422, and nothing is created. The app sends only those an older app drafted.
- **Where the answers go.** When the member finishes setup, and again when they finish the later questions, their answers are written under the headings "Working on", "Most days", "Losing track of" and "People": the facts for that question one per line, or, with no facts, the answer as typed followed by the follow-up's answer. A question with nothing to write gets no heading. In a workspace with one member the text is added to the end of the newest note titled "Memory" in any case (so an older "memory" note is kept and added to), which is created with the title "Memory" in the top-level folder "System" when there is none. That folder is made when missing. A memory note still at the top level is moved into it; one in another folder stays there. With more than one member, or when the workspace's notes are end-to-end encrypted (the server can neither find nor write the note), it is added to the end of that member's "About me" ([models and servers](../ai/models-and-servers.md)), and the part past 2,000 characters is cut off. A member who answered nothing gets no note and no change. The member's saved answers are then removed; only the fact that they finished, and any questions left for later, are kept.
- **Skipping.** Finishing with `skip: true` marks the workspace onboarded and creates nothing (no projects, tasks or starter content, whatever else was sent), writes no note and no "About me", and removes the member's saved answers.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Invited address | Invitations are accepted when the profile is created; no prompt. With more than one workspace the workspace screen shows instead of opening the new one. | No effect. |
| Sign-ups closed | The profile step shows only for an address that is an operator's, has a request an operator approved, or has a workspace invitation waiting; addresses match ignoring case and surrounding spaces. Anyone else sees "No account yet" with Sign out: with no request yet, the request line (see [sign in](sign-in.md)), "Send a request as <address>.", "Note (optional)" and "Request access", which records the request as confirmed; with a request waiting, "Your request is waiting for approval." `POST /profile` answers 403 "Sign-ups on this server are closed." for such an address. A request typed on the sign-in page lets its address in only once an operator approves it and that address signs in. | An approval takes effect the next time the screen loads. |
| Resumed on another device | Opens at the step the other device recorded, with its answers. | Each step change is recorded; a device already showing onboarding does not follow another device's steps until onboarding is opened again. |
| Uses ticked | The sample content that Settings adds follows them. | No effect. |
| Desktop app | Onboarding comes after the workspace folder. | No effect. |
| Web app | No client profile screen (the server's "Your name" page comes before the web app); the same onboarding screen. | No effect. |
| Narrow window | The step's action stays at the bottom of the screen, above the on-screen keyboard. The picture shows under it, with Back, Skip setup and Sign out (or Back to the previous workspace) under the picture. | No effect. |
| Switched to from another workspace in this session | Every step, as on a first run. The first screen starts with that workspace's hours (unless this one has saved its own). "Back to <workspace>" replaces "Sign out" while the user still belongs to it. | No effect. |
| Reduced motion | What an answer adds shows in the picture without moving. | No effect. |
| Joined a workspace that finished onboarding | Only "Light or dark?", without "Back". Neither the step reached nor the workspace's answers are sent. | "Open Today" finishes. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the gate is the only screen. | Cannot happen. |
| Switch workspace | Only after a switch from another workspace, as "Back to <workspace>". Onboarding stays unfinished and opens again with this workspace. | The same. |
| Window hidden or closed | The profile names are lost. Onboarding resumes at the last recorded step with the saved answers; hours not yet saved are lost, look choices are already saved. | The same. A call that arrived is kept. |
| Server unreachable | The error shows ("Could not reach <address>"); nothing saved. | The same; the step stays or returns to the first. |
| Signed out | "Sign out" on the profile, workspace, folder and onboarding screens signs out at once, asking only when writes are waiting ([sign out](sign-out.md)). A 401 answer to any call signs this device out and shows sign-in. | Same. |
| Key unavailable | Cannot happen: keys come after. | Cannot happen. |
| Changed elsewhere | If onboarding finishes on another device, this device continues to the main window after its next sync reads the workspace. | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

The user is left on the same step, or past the gate.

## Interactions with other systems

**Permissions.** Onboarding belongs to the workspace, not the member: any member who opens a workspace that was never onboarded sees it, and the server accepts its steps from any member. The answers to the questions belong to the member who gave them. A member added to a workspace that finished onboarding owes their own step: their membership is stored with `setup` `{"done": false}`, and `/me` answers `account.setup_pending: true` until they finish or skip. The same flag is on that workspace's entry in the workspace lists (`/me` `accounts`, sign-in answers) and on the answer to "Join", so the app opens the steps without first showing the main window. Members added before onboarding finished, and members from before this flag existed (`setup` `{}`), owe nothing.

**Encryption.** None; workspaces start unencrypted.

**Offline and sync.** Waits for the server.

**Other devices and members.** The step reached, the answers and the finished state sync, so a second device resumes or skips onboarding.

**History and undo.** None. Settings can change every choice later.

**Containers.** The first workspace is created with the profile.

**Archived and locked state.** None.

**Workspace folder.** On the desktop, the folder gate comes first.

**Publishing.** None.

**Extensions.** No interaction. The Personal extension is installed in Settings.

**AI and MCP.** `POST /onboarding/follow_up` sends the member's answers so far to their model and answers one follow-up question for the question just answered (none when that question already has one) and the facts its answers give. `POST /onboarding/draft_tasks`, which only older apps call, sends the answers, follow-ups, facts, project names and any titles the client includes, and answers at most 5 first tasks; a task whose project is not one of those sent gets no project. Both need "Use AI" on and a model chosen, give the model no tools, save nothing, and refuse tokens made in Settings. Facts and tasks that do not fit the limits above are left out of the answer. A model that fails answers 502 with a message that starts with the model's name. The memory note written is read by the assistant like any other memory note.

**Notifications and webhooks.** None.

**Preferences.** Work start and end, work days, timezone, clock and week start are workspace preferences. Theme, theme tokens, theme style and font are the member's own. "Light" and "Dark" send the theme, colours and style only; the accent stays as it was, since the look step does not take it.

## Edge cases

- Profile timezone that the server does not know becomes "UTC".
- Blank project names are skipped.
- Until the workspace's first read finishes, the app does not know the workspace needs onboarding and shows a loading screen; onboarding or the main window replaces it when the read arrives. A device that already has a copy of the workspace shows from that copy at once.
- The "Start here" page tells the user "Press ? anywhere for the keyboard shortcuts." The key opens the shortcut list in the desktop and web builds ([actions and input](../foundations/actions-and-input.md)).

## Open questions and verification

- The server's look step reads only `theme`, `font`, `theme_style` and `theme_tokens` (`crates/aquamarine-server/src/routes/onboarding.rs`; contract case in `crates/aquamarine-contract/tests/cases/workspace.rs`), so the client leaves `accent` out of a preset it saves there. Test: `clients/app/test/app.test.tsx` "walks a new workspace through onboarding before the shell".
- Product question: should a person who already has a profile be told when they are added to a workspace? They are listed in the "Workspaces" dialog with "Join" and "Decline", but nothing tells them until they open it (the workspace button shows a dot).
- Not confirmed: what happens when the workspace is deleted elsewhere during onboarding.
- Kept tests: `clients/app/test/app.test.tsx` "opens a screen that exists for a setup left at … in an older app, and finishes with its answers"; "shows an onboarding load failure with Try again instead of loading forever"; "walks a new workspace through onboarding before the shell"; "saves the uses and hours of the first screen and lands on Today"; "skips onboarding without creating anything"; "returns to the first step when its background save is refused"; "gives a member who joins a set-up workspace only light or dark, leaving the workspace's onboarding alone"; "lets a member who joins skip their steps and land on Today"; "opens a joined workspace's own steps from the Join answer, without the shell, before /me answers"; "asks the three questions after a model is connected, one follow-up per answer, and sends them once"; "leaves another device of the person on what it shows". `clients/app/test/store.test.js` "asks for a profile when GitHub sign-in made a new identity" (listed in [sign in](sign-in.md)); "picks up a theme and onboarding finished on another device". Contract cases (`crates/aquamarine-contract/tests/cases/workspace.rs`): "workspace/onboarding-show", "workspace/onboarding-update", "workspace/onboarding-first-step", "workspace/onboarding-starter-follows-uses", "workspace/onboarding-starter-sets", "workspace/onboarding-sample-once", "workspace/onboarding-questions-later", "workspace/onboarding-validates", "workspace/onboarding-finish-writes-member-answers", "workspace/onboarding-joining-member-steps", "workspace/onboarding-model-routes"; and "signin/magic-link-profile-and-workspaces" (`signin.rs`) for the profile.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
