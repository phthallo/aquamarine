# Email

## Summary

Aquamarine sends four kinds of email: a sign-in code, a workspace invitation, a daily report and a weekly report. Email only works when the server's owner has set up a mail server (`AQUAMARINE_SMTP_ADDRESS`); without one, the emailed-code sign-in is not offered. Sending happens in the background, so an email arrives a little after the action.

Signing in with an emailed code is covered in [sign-in](../start/sign-in.md); inviting is covered in [members](../settings/members.md); the report's content in [week report](../today/week-report.md). This document covers the emails themselves: when each is sent, to whom, and what it says.

## The simple case

A new person enters their email address on the sign-in screen. A message arrives with the subject "Your Aquamarine sign-in code: K7M2QX9P". The body reads "Your sign-in code is K7M2QX9P." with an "Open Aquamarine" link. They type the code (in any letter case) or press the link, and are signed in.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Trigger
    Trigger --> Queued: sign-in code asked, member invited, hourly report check
    Queued --> Sent: mail server accepts
    Queued --> Lost: mail server refuses (not shown to the user)
    Sent --> Used: code entered or link opened
    Sent --> Expired: 15 minutes pass
```

### Starting

- **Sign-in code.** The visitor enters an address on the sign-in screen and asks for a code. The server answers 202 and queues the email. If mail is not set up the server says "Emailed codes are not set up on this server."; an address that is not valid gives "That email address does not look right."
- **Invitation.** An owner or admin adds an address under Settings, Members and folder, Members. Every address that is not a member yet gets a pending invitation and an email, including people who already have a profile; they join when they accept the invitation in the app ([members](../settings/members.md)).
- **Daily report.** A check every 15 minutes. It runs once the workspace's end of workday has passed in the workspace's time zone, at the first check at or after that time, and queues one email for each member whose own "Today's summary, at the end of the workday" setting is on (Settings, Workday, "Email"; default off).
- **Weekly report.** An hourly check, at ten past the hour. On Sundays at 18:00 in the workspace's time zone it queues one email for each member whose own "Weekly report, on Sunday" setting is on (default on). The email therefore goes out at about 18:10.

Both settings belong to each member, not to the workspace: a member's choice never changes what another member gets. Only workspaces whose owner has finished onboarding are checked.

### Ending at once

A report check that finds the member's setting off, or the wrong time, sends nothing. A sign-in request for an address the server rejects sends nothing.

### Becoming extended

The email is queued. Nothing on screen waits for it. On the sign-in screen the next step is the code field.

### While extended

The recipient has the email. A code is valid for 15 minutes and works once. The sign-in screen can ask for another code; the earlier code keeps working until it expires. An address gets at most one code a minute and five an hour, whoever asks; past either, the request is refused with "A code was sent to this address less than a minute ago. Wait a minute, then request another." or "Too many codes were sent to this address in the last hour. Use the last one sent, or try again later." These answers are the same for an address with no account. A browser that is refused this way, and doesn't hold the token for the address's live code (it asked in another browser), instead gets "We sent a code to this address less than a minute ago. Open the link in that email to sign in here, or ask for a new code in 40 seconds.", with how long ago and how long until a new code counted from the live code and the limits. The times are relative because the sign-in pages don't know the visitor's timezone.

### Finishing

**Sign-in email.**
- Subject: "Your Aquamarine sign-in code: <CODE>". Body: "Your sign-in code is <CODE>.", the link "Open Aquamarine", and "The code works once and expires in 15 minutes. If you did not ask for it, ignore this email."
- The code has 8 letters and digits, shown in capitals; entering it in lower case works.
- The link signs the browser in on a plain visit. A mail scanner that opens the link first can use the code up. Not confirmed.
- A code works only with the pending token that `POST /session/code` answered to whoever asked for it, or with the proof in the link of its own email; the server keeps only the token's digest and derives the proof from the at-rest key. A guess without a matching token while the address has a live code gives "Open the link in the email to sign in on this device, or ask for a new code." (deleting an account answers "expired" instead, since the app that asked always sends its token). A used or expired code with no live code left gives "That code has expired. Request a new one." Neither counts anything. A wrong code gives "That code is not right. Check it and try again." and counts only against the code its token names, whichever network it came from; a code with 10 wrong guesses gives "Too many wrong codes. Request a new code." A right code and a new code count nothing.

**Invitation.** Subject "You're invited to <workspace> on Aquamarine". Body "You were invited to the workspace <name>." and a link "Sign in to Aquamarine" that opens the sign-in screen with the address filled in, followed by "with this email address. If you already use Aquamarine, choose Join under Workspaces." ([workspaces](../start/workspaces.md)).

**Daily report.** Subject "<Weekday>: N done, M min focused". The body has the date as a heading, "N tasks done, M minutes in focus sessions.", the list of tasks done with their project, "Still open:" with overdue and due-today tasks, and an "Open today" link to the web app's Today screen. It goes to each member who turned it on. The same check posts the next day's plan to Slack if Slack is connected ([integrations](integrations.md)).

**Weekly report.** Subject "Your week: N focus sessions, M tasks done". The body has "Week of <date>", then "N focus sessions of 25 min or more, M minutes in focus sessions, K tasks done.", "Peak day: <weekday>.", a by-project list ("<name>: N tasks, M min") and an "Open the report" link to the app's `report` route, which opens Today ([navigation](../foundations/navigation.md)). It goes to each member who has it on.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Mail server set | Emailed codes offered. | Not applicable. |
| Mail server not set (production) | No code sign-in; no emails. | Not applicable. |
| Development or test server | Codes work without a mail server. | Not applicable. |
| GitHub set up too | Both are offered: GitHub first, then the emailed code. | Not applicable. |
| Daily report on | Sent at the first check at or after the end of the workday. | Turning it off before that check stops it. |
| Weekly report off | Nothing sent to that member. | Same. |
| Two members, different settings | Each gets what they chose. | Not applicable. |
| Role | Owner, admin and member can each set their own two checkboxes. | Not applicable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sign-in code step; no email is recalled. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | A queued email is still sent. | The code stays valid for 15 minutes. |
| Switch workspace | Reports go by workspace, not by the open one. | Same. |
| Window hidden or closed | The email is still sent. | Same. |
| Server unreachable | The code request fails; no email. | A queued email is sent when the mail server is back. Retry policy not confirmed. |
| Signed out | Reports still go to members who have them on. | Same. |
| Key unavailable | Cannot happen. Reports hold titles of plain tasks only. Not confirmed for encrypted tasks. | Same. |
| Changed elsewhere | The preference is read at send time. | Same. |
| Deleted elsewhere | A removed member gets no later report. | A queued report may still arrive. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Any member can turn their own report emails on or off; no role is needed and nobody can change another member's choice.

**Encryption.** Report emails travel as ordinary mail and are not end-to-end encrypted.

**Offline and sync.** Email needs the server and a mail server. The app being offline changes nothing.

**Other devices and members.** The content is the workspace's, the same for every recipient. Who receives it is each member's own choice, kept in the member's preferences ([preferences](../settings/preferences.md)).

**History and undo.** A sent email cannot be recalled.

**Containers.** The by-project list in the weekly report groups tasks by project.

**Archived and locked state.** Not applicable.

**Workspace folder.** Not involved.

**Publishing.** Not involved.

**Extensions.** Not involved.

**AI and MCP.** None.

**Notifications and webhooks.** No webhook fires for emails.

**Preferences.** Two per-member switches in the group "Email" on the Workday tab: "Today's summary at the end of the workday" and "Weekly report on Sunday". The workday's end, the time zone and the week start are workspace settings that only owners and admins change.

## Edge cases

- **A workday end of 23:50 or later** is caught by the check after it, so the daily report can arrive on the next calendar day for the day that ended.
- **A server that was down at the check time** misses that day's daily email; the check only fires within 15 minutes after the end of the workday.
- **Daylight saving changes** can skip or repeat the hour. Not confirmed.
- **Two workspaces** send two emails.
- **Address typed in other letters** is accepted as the same person. Not confirmed.
- **An invitation to a person who signs in with GitHub** works if the GitHub address matches. Not confirmed.

## Open questions and verification

- **Not confirmed:** whether a plain visit to the sign-in link can be used up by a mail scanner (`crates/aquamarine-server/src/routes/sessions.rs`).
- **Not confirmed:** what the user sees if the mail server refuses a message. Nothing is shown.
- **Not confirmed:** whether the "Open today" link, which points at `<server>/<workspace id>/app#/today`, signs the member in without a browser session.
- Kept tests: `crates/aquamarine-contract/tests/cases/settings.rs` "settings/preferences-per-member" (a member opting out of the weekly email, and the owner's choice staying on), "settings/invitations-mail-the-address" and the cases "auth/session-code-mails-the-code" in `auth.rs`; the sign-in ones are also owned by [sign-in](../start/sign-in.md). No kept test covers the report schedule or the report email bodies.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
