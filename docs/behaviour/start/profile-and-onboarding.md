# Profile and onboarding

## Summary

Two short set-up flows follow sign-in. **Profile** asks a new identity what to call them; it appears only after a sign-in by an identity with no user yet (an emailed code to a new address, or a first GitHub sign-in). The web app never shows the client's profile screen: the server's own "Your name" page does that job before the web app starts. **Onboarding** walks a workspace that has not finished it through three steps: "Your workday", "Look" and "First projects". Both are gates in the [gate order](../foundations/navigation.md#starting): profile comes before choosing a workspace, onboarding after the [workspace folder](choose-a-workspace-folder.md) on the desktop.

Profile creation makes the user's personal workspace, named "<name>'s workspace", and adds the user to every workspace they were invited to. There is no screen to accept an invitation.

## The simple case

A new user signs in with GitHub. The screen asks "What should we call you?" with a "Name" field. They type "Ada" and press "Continue". A workspace "Ada's workspace" exists and, being the only one, is chosen at once. On the desktop they choose its [workspace folder](choose-a-workspace-folder.md). Onboarding starts on "Your workday": they keep the defaults and press "Next". On "Look" they pick a colour preset, which applies at once, and press "Next". On "First projects" they leave the three project fields empty, untick "Add a sample page, routine and two tasks", and press "Open workspace". The app shows the main window.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Profile: new identity
    Profile --> Profile: blank name (nothing sent)
    Profile --> Created: name sent (commit)
    Created --> Workday: workspace not onboarded
    Workday --> Look: Next (workday saved on server)
    Workday --> Done: Skip for now (commit)
    Look --> Look: each look choice (saved on server at once)
    Look --> First: Next (step recorded)
    Look --> Workday: Back (step recorded)
    Look --> Done: Skip for now (commit)
    First --> Look: Back (step recorded)
    First --> Done: Open workspace (commit)
    Done --> [*]
```

### Starting

**Profile.** The screen "What should we call you?" has one field, "Name", focused, with "Continue" and "Sign out". The timezone is taken from this device ("UTC" when the device gives none).

**Onboarding.** It shows "Loading" on "Your workday" while it reads the workspace's onboarding state, then moves to the step the workspace last reached, which another device may have set. A row of three marks at the top shows the step. Steps are:

- "Your workday": "Start", "End", "Days", "Timezone", "Clock", "Week starts", with "Next" and "Skip for now".
- "Look": "Mode" (Light, Dark), preset buttons under "Colours" and "Styles", and "Font" (Sans, Serif, Mono), with "Next", "Back" and "Skip for now".
- "First projects": three project fields (placeholders "Work", "Home", "Side project", at most 80 characters each) and the checkbox "Add a sample page, routine and two tasks", ticked by default, with "Open workspace" and "Back".

### Ending at once

A blank name (only spaces) does nothing. On onboarding, "Skip for now" finishes at once with no projects and no starter content.

### Becoming extended

"Continue" (or Enter) on the profile screen sends the name. On onboarding, "Next" on "Your workday" sends the workday values and records "Look" as the step reached, and moves on only when the server accepts. Each choice on "Look" is sent at once, so the theme applies while the user looks. "Next" and "Back" on "Look" and "Back" on "First projects" move at once and record the new step in the background; a failure to record it is not shown. These calls wait for the server and are not queued ([records and sync](../foundations/records-and-sync.md)).

### While extended

"Continue" on the profile screen, "Next" and "Skip for now" on "Your workday", "Skip for now" on "Look", and "Open workspace" and "Back" on "First projects" are disabled while a call waits. On a refusal the server's message shows in a note and the step stays.

### Finishing

- **Profile accepted.** The user, their personal workspace and their invitations' workspaces exist. With one workspace it is chosen at once; with several the workspace screen shows.
- **Profile already exists (conflict).** The server refuses a second profile with "profile already set up"; the app shows it in a note.
- **Name longer than 80 characters.** The server refuses it and the reason shows in a note.
- **"Open workspace" or "Skip for now".** The workspace is marked onboarded and the app refreshes it, then shows the main window. Non-blank project names are created (the server keeps at most 5). If the checkbox is ticked, the starter content is added: the note "Start here", the template "Weekly review", the tasks "Plan tomorrow" and "Try a focus session", and the routine "Morning" with four steps. Finishing again does not add anything again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Invited address | Invitations are accepted when the profile is created; no prompt. With more than one workspace the workspace screen shows instead of opening the personal one. | No effect. |
| Personal workspace | Always made. | No effect. |
| Resumed on another device | Opens at the step the other device recorded. | Each step change is recorded; a device already showing onboarding does not follow another device's steps until onboarding is opened again. |
| Starter checkbox ticked (the default) | Starter content is added. | No effect. |
| Desktop app | Onboarding comes after the workspace folder. | No effect. |
| Web app | No client profile screen (the server's "Your name" page comes before the web app); the same onboarding screen. | No effect. |
| Narrow window | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the gate is the only screen. | Cannot happen. |
| Switch workspace | Not offered here. | Not offered. |
| Window hidden or closed | The profile name is lost. Onboarding resumes at the last recorded step; workday values not sent with "Next" are lost, look choices are already saved. | The same. A call that arrived is kept. |
| Server unreachable | "Could not reach <address>" in a note; nothing saved. If the onboarding state cannot be read, "Your workday" stays on "Loading" with no buttons. | The same note; the step stays. |
| Signed out | "Sign out" on the profile screen (and on the workspace and workspace folder screens) signs out at once with no confirmation. Onboarding has no "Sign out" on any step. A 401 answer to any call signs this device out and shows sign-in. | Same. |
| Key unavailable | Cannot happen: keys come after. | Cannot happen. |
| Changed elsewhere | If onboarding finishes on another device, this device continues to the main window after its next sync reads the workspace. | Same. |
| Deleted elsewhere | Not confirmed. | Not confirmed. |
| Input changes | No effect. | No effect. |

The user is left on the same step, or past the gate.

## Interactions with other systems

**Permissions.** Onboarding belongs to the workspace, not the member: any member who opens a workspace that was never onboarded sees it, and the server accepts its steps from any member.

**Encryption.** None; workspaces start unencrypted.

**Offline and sync.** Waits for the server.

**Other devices and members.** The step reached and the finished state sync, so a second device resumes or skips onboarding.

**History and undo.** None. Settings can change every choice later.

**Containers.** The personal workspace is created with the profile.

**Archived and locked state.** None.

**Workspace folder.** On the desktop, the folder gate comes first.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** Work start and end, work days, timezone, clock, week start, theme, theme tokens, theme style and font are preferences. A preset on "Look" also sends an accent, which the server drops without an error.

## Edge cases

- Profile timezone that the server does not know becomes "UTC".
- Blank project names are skipped.
- The "Name" field has no length limit; a name over 80 characters is refused by the server only after "Continue".
- Until the workspace's first read finishes, the app does not know the workspace needs onboarding and shows the main window; onboarding replaces it when the read arrives.

## Open questions and verification

- **Looks like a bug:** the gates' "Sign out" buttons skip the confirmation ("Sign out of this device?") that Settings shows (`clients/app/src/screens/gate.tsx` Profile and Workspaces; `clients/app/src/screens/onboarding.tsx` WorkspaceFolder). Queued writes, if any, are lost ([bug triage](../bug-triage.md)); at these screens the outbox is normally empty, since choosing a workspace empties it.
- **Looks like a bug:** `accent` is sent by the look step (`presetPrefs` in `clients/app/src/theme.ts`) but is not in the server's permitted list (`app/controllers/api/v1/onboardings_controller.rb`), so it is dropped.
- **Looks like a bug:** the "Name" field has no length limit (`clients/app/src/screens/gate.tsx`) while the server allows 80 characters (`app/models/user.rb`) and the web "Your name" page sets `maxlength` 80.
- **Looks like a bug:** if the onboarding state cannot be read, "Your workday" stays on "Loading" with no way forward or out.
- The checkbox says "a sample page" but two pages are added ("Start here" and the template "Weekly review").
- No "Sign out" on any onboarding step, and no "Back" on "Your workday".
- Not confirmed: what happens when the workspace is deleted elsewhere during onboarding.
- Product question: should a person who already has a profile be told when they are added to a workspace?
- Kept tests: `clients/app/test/app.test.tsx` "resumes onboarding at the step another device reached"; "walks a new workspace through onboarding before the shell". `clients/app/test/store.test.js` "asks for a profile when GitHub sign-in made a new identity" (listed in [sign in](sign-in.md)). Server: `test/integration/api_onboarding_test.rb` "onboarding walks through workday, look and first projects"; "the step reached is kept so another device resumes there"; "skipping onboarding marks the workspace onboarded with nothing added"; `test/integration/api_test.rb` "an invited member joins without gaining the inviter's other workspaces".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
