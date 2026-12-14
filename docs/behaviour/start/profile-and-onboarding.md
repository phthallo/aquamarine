# Profile and onboarding

## Summary

Two short set-up flows follow sign-in. **Profile** asks a new identity for its name and the name of its first workspace; it appears only after a sign-in by an identity with no user yet (an emailed code to a new address, or a first GitHub sign-in). The web app never shows the client's profile screen: the server's own "Your name" page does that job before the web app starts. **Onboarding** walks a workspace that has not finished it through three steps: "Welcome" (what the workspace is for and the usual hours), "Look" and "Projects". Both are gates in the [gate order](../foundations/navigation.md#starting): profile comes before choosing a workspace, onboarding after the [workspace folder](choose-a-workspace-folder.md) on the desktop. A row of three stages at the top, "Sign in", "Workspace" and "Set up", shows how far along the user is; the profile and folder screens are on "Workspace" and onboarding is on "Set up". Beside every step a preview of the app shows the workspace as the answers so far would make it.

Profile creation makes the user's first workspace, named by the "Workspace name" field ("<name>'s workspace" when the server gets a blank one), and adds the user to every workspace they were invited to. There is no invitation screen at this point. A user who already has a profile accepts or declines invitations later in the "Workspaces" dialog ([workspaces](workspaces.md)).

## The simple case

A new user signs in with GitHub. The screen "Name your workspace" asks for "Your name" and "Workspace name" (filled with "Personal"; "Personal", "Work" and "School" buttons fill it). They type "Ada" and press "Create workspace". The workspace exists and, being the only one, is chosen at once. On the desktop they choose its [workspace folder](choose-a-workspace-folder.md). Onboarding opens on "Welcome, Ada". They tick "Work", keep "Weekdays" as the usual hours and press "Next". On "Look" they pick a colour preset, which applies at once, and press "Next". On "Projects" they see the suggested project "Work", leave "Add sample tasks and notes" on and press "Open Today". The app shows Today.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Profile: new identity
    Profile --> Profile: blank name (nothing sent)
    Profile --> Created: names sent (commit)
    Created --> Welcome: workspace not onboarded
    Welcome --> Look: Next (hours saved in the background)
    Look --> Welcome: save refused (error shown)
    Welcome --> Done: Skip setup and go to Today (commit)
    Look --> Look: each look choice (saved on server at once)
    Look --> Projects: Next (step recorded)
    Look --> Welcome: Back (step recorded)
    Look --> Done: Skip setup and go to Today (commit)
    Projects --> Look: Back (step recorded)
    Projects --> Done: Open Today (commit)
    Done --> [*]
```

### Starting

**Profile.** The screen "Name your workspace" has "Your name" (focused, at most 80 characters), "Workspace name" (at most 100 characters) with the suggested names "Personal", "Work" and "School", the button "Create workspace" and "Sign out". The timezone is taken from this device ("UTC" when the device gives none).

**Onboarding.** It opens on the first step at once. In the background it reads the workspace's onboarding state; if another device got further, it moves to that step and fills in the answers saved there. If the read fails, the line "Couldn't load where you left off." (or the server's message) shows with "Try again"; the first step stays usable. A change made before the read finishes wins over the saved answers. Steps:

- "Welcome" (or "Welcome, <first name>"): the question "What will you use Aquamarine for?" with the checkboxes "Work", "Study", "Personal life" and "Writing and notes"; "Usual hours" with the radio buttons "Weekdays" (09:00–17:00), "Early weekdays" (07:00–15:00), "Evenings" (18:00–22:00, every day) and "Every day" (09:00–17:00), each showing its times in the workspace's clock; the link "Change days, time zone or week start", which opens the fields "Start", "End", "Days", "Timezone", "Clock" and "Week starts"; "Next".
- "Look": "Mode" (Light, Dark), the preset buttons under "Colours" and "Styles", and "Font" (Sans, Serif, Mono), with "Next" and "Back".
- "Projects": a list of project fields (at most 80 characters each, at most 5 projects), each with a remove button labelled "Remove <name>", the button "Add project" while there are fewer than 5, the switch "Add sample tasks and notes" (on by default), and "Open Today" with "Back".

Every step has "Sign out". The first two also have "Skip setup and go to Today". Every step after the first has "Back".

### Ending at once

On profile a blank name (only spaces) shows "Enter your name." and sends nothing. On onboarding, "Skip setup and go to Today" finishes at once with no projects and no starter content.

### Becoming extended

"Create workspace" (or Enter in either field) on the profile screen sends the names. On onboarding, ticking uses fills the "Projects" step with suggestions (Work gives "Work", Study "Study", Personal life "Home" and "Health", Writing and notes "Writing") until the user edits that list. Picking hours fills the start, end and days. "Next" on "Welcome" moves to "Look" at once and saves the hours and answers in the background; if the save is refused, the app returns to "Welcome" with the server's message (or "Couldn't save your hours. Try again."). Each choice on "Look" is sent at once, so the theme applies while the user looks. "Next" and "Back" move at once and record the step in the background; a failure to record it is not shown. These calls wait for the server and are not queued ([records and sync](../foundations/records-and-sync.md)).

### While extended

"Create workspace" is disabled while the call waits. On "Projects" "Open Today" and "Back" are disabled while finishing. A refused call shows the server's message.

### Finishing

- **Profile accepted.** The user, their workspace and their invitations' workspaces exist. With one workspace it is chosen at once; with several the workspace screen shows.
- **Profile already exists (conflict).** The server refuses a second profile with "profile already set up"; the app shows it.
- **"Open Today" or "Skip setup and go to Today".** The app goes to Today, then the server marks the workspace onboarded and the app refreshes it. If an earlier background save of the hours failed, finishing waits for it and stops on its error. Non-blank project names are created (the app sends each name once; the server keeps at most 5). If the switch is on, the starter content is added: the note "Start here" always, and, depending on the uses ticked (everything when none is ticked): "Weekly review" (a template) and the task "Plan tomorrow" for Work; "Drafts" for Writing and notes; "Plan a study session" for Study; the routine "Morning" for Personal life; "Try a focus session" only when no use is ticked. Finishing again does not add anything again. If the finish call fails, the user stays on "Projects".

### Server: steps, member answers, first tasks and skipping

The client screens for the steps below are not built yet; this is what the server accepts.

- **Steps.** The server records `workday`, `model`, `about`, `look` and `first` as the step reached.
- **Member answers.** Besides the workspace's answers, each member has their own answers to four questions: what they are working on (`working_on`), what a usual day holds (`days`), what they keep losing track of (`dropping`) and who they deal with most (`people`). `GET /onboarding` answers them as `member` to the asking member only; another member sees their own. `PATCH /onboarding` saves `member` with any of `at` (the question reached, 0 to 3), `answers`, `follow_ups` and `facts`. A question left out of `answers` or `follow_ups` keeps its saved value, null clears it, and `facts` replaces the saved list. An answer is at most 2,000 characters, a follow-up question at most 200 and its answer at most 2,000, and there are at most 40 facts of at most 200 characters each. Anything past these limits is refused with 422 and nothing is saved. Once the member has finished, a `member` sent again is ignored.
- **First tasks.** Finishing takes `tasks`, at most 5, each with a title of at most 200 characters, 1 to 480 minutes, and a project named in the same request's `projects` or none. They are created after the projects. A task outside these limits refuses the whole finish with 422, and nothing is created.
- **Where the answers go.** When the member finishes, whether or not starter content was asked for, their answers are written under the headings "Working on", "Most days", "Losing track of" and "People": the facts for that question one per line, or, with no facts, the answer as typed followed by the follow-up's answer. A question with nothing to write gets no heading. In a workspace with one member the text is added to the end of the newest note titled "memory", which is created when there is none. With more than one member, or when the workspace's notes are end-to-end encrypted (the server can neither find nor write the note), it is added to the end of that member's "About me" ([models and servers](../ai/models-and-servers.md)), and the part past 2,000 characters is cut off. A member who answered nothing gets no note and no change. The member's saved answers are then removed; only the fact that they finished is kept.
- **Skipping.** Finishing with `skip: true` marks the workspace onboarded and creates nothing (no projects, tasks or starter content, whatever else was sent), writes no note and no "About me", and removes the member's saved answers.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Invited address | Invitations are accepted when the profile is created; no prompt. With more than one workspace the workspace screen shows instead of opening the new one. | No effect. |
| Resumed on another device | Opens at the step the other device recorded, with its answers. | Each step change is recorded; a device already showing onboarding does not follow another device's steps until onboarding is opened again. |
| Switch on (the default) | Starter content is added. | No effect. |
| Uses ticked | The suggested projects and the sample content follow them. | Changing uses changes the suggested projects until the project list is edited. |
| Desktop app | Onboarding comes after the workspace folder. | No effect. |
| Web app | No client profile screen (the server's "Your name" page comes before the web app); the same onboarding screen. | No effect. |
| Narrow window | The preview is kept on "Projects" only. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the gate is the only screen. | Cannot happen. |
| Switch workspace | Not offered here. | Not offered. |
| Window hidden or closed | The profile names are lost. Onboarding resumes at the last recorded step with the saved answers; hours not yet saved are lost, look choices are already saved. | The same. A call that arrived is kept. |
| Server unreachable | The error shows ("Could not reach <address>"); nothing saved. | The same; the step stays or returns to "Welcome". |
| Signed out | "Sign out" on the profile, workspace, folder and onboarding screens signs out at once, asking only when writes are waiting ([sign out](sign-out.md)). A 401 answer to any call signs this device out and shows sign-in. | Same. |
| Key unavailable | Cannot happen: keys come after. | Cannot happen. |
| Changed elsewhere | If onboarding finishes on another device, this device continues to the main window after its next sync reads the workspace. | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

The user is left on the same step, or past the gate.

## Interactions with other systems

**Permissions.** Onboarding belongs to the workspace, not the member: any member who opens a workspace that was never onboarded sees it, and the server accepts its steps from any member. The answers to the four questions belong to the member who gave them.

**Encryption.** None; workspaces start unencrypted.

**Offline and sync.** Waits for the server.

**Other devices and members.** The step reached, the answers and the finished state sync, so a second device resumes or skips onboarding.

**History and undo.** None. Settings can change every choice later.

**Containers.** The first workspace is created with the profile.

**Archived and locked state.** None.

**Workspace folder.** On the desktop, the folder gate comes first.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** `POST /onboarding/follow_up` sends the member's answers so far to their model and answers one follow-up question for the question just answered (none when that question already has one) and the facts its answers give. `POST /onboarding/draft_tasks` sends the answers, follow-ups, facts, project names and any titles the client includes, and answers at most 5 first tasks; a task whose project is not one of those sent gets no project. Both need "Use AI" on and a model chosen, give the model no tools, save nothing, and refuse tokens made in Settings. Facts and tasks that do not fit the limits above are left out of the answer. A model that fails answers 502 with a message that starts with the model's name. The memory note written at finish is read by the assistant like any other memory note.

**Notifications and webhooks.** None.

**Preferences.** Work start and end, work days, timezone, clock and week start are workspace preferences. Theme, theme tokens, theme style and font are the member's own. A preset on "Look" sends the theme, colours and style only; the accent stays as it was, since the look step does not take it.

## Edge cases

- Profile timezone that the server does not know becomes "UTC".
- Blank project names are skipped.
- Until the workspace's first read finishes, the app does not know the workspace needs onboarding and shows the main window; onboarding replaces it when the read arrives.
- The "Start here" page tells the user "Press ? anywhere for the keyboard shortcuts." The key opens the shortcut list in the desktop and web builds ([actions and input](../foundations/actions-and-input.md)).

## Open questions and verification

- The server's look step reads only `theme`, `font`, `theme_style` and `theme_tokens` (`crates/aquamarine-server/src/routes/onboarding.rs`; contract case in `crates/aquamarine-contract/tests/cases/workspace.rs`), so the client leaves `accent` out of a preset it saves there. Test: `clients/app/test/app.test.tsx` "walks a new workspace through onboarding before the shell".
- Product question: should a person who already has a profile be told when they are added to a workspace? They are listed in the "Workspaces" dialog with "Join" and "Decline", but nothing tells them until they open it (the workspace button shows a dot).
- Not confirmed: what happens when the workspace is deleted elsewhere during onboarding.
- Kept tests: `clients/app/test/app.test.tsx` "resumes onboarding at the step another device reached, with its answers"; "shows an onboarding load failure with Try again instead of loading forever"; "walks a new workspace through onboarding before the shell"; "pre-fills onboarding from what the workspace is for and lands on Today with it"; "skips onboarding without creating anything"; "returns to the first step when its background save is refused". `clients/app/test/store.test.js` "asks for a profile when GitHub sign-in made a new identity" (listed in [sign in](sign-in.md)); "picks up a theme and onboarding finished on another device". Contract cases (`crates/aquamarine-contract/tests/cases/workspace.rs`): "workspace/onboarding-show", "workspace/onboarding-update", "workspace/onboarding-first-step", "workspace/onboarding-starter-follows-uses", "workspace/onboarding-validates", "workspace/onboarding-finish-writes-member-answers", "workspace/onboarding-model-routes"; and "signin/magic-link-profile-and-workspaces" (`signin.rs`) for the profile.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
