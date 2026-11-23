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
- **Invitation.** An owner adds an address under Settings, Members. If the address has no profile yet, an email is sent. If the person already has a profile, they are added at once and nothing is sent.
- **Daily report.** An hourly check, at five minutes past the hour. It sends when the hour equals the workspace's end of workday, in the workspace's time zone, and the preference "Email tomorrow's plan at the end of the workday" is on (default off).
- **Weekly report.** An hourly check, at ten past. It sends on Sundays at 18:00 in the workspace's time zone when "Email the weekly report on Sunday" is on (default on).

Only workspaces whose owner has finished onboarding are checked. The report jobs run on the production server.

### Ending at once

A report check that finds the preference off, or the wrong hour, sends nothing. An invitation to an existing user sends nothing. A sign-in request for an address the server rejects sends nothing.

### Becoming extended

The email is queued. Nothing on screen waits for it. On the sign-in screen the next step is the code field.

### While extended

The recipient has the email. A code is valid for 15 minutes and works once. The sign-in screen can ask for another code; the earlier code is not confirmed to stop working.

### Finishing

**Sign-in email.**
- Subject: "Your Aquamarine sign-in code: <CODE>". Body: "Your sign-in code is <CODE>.", the link "Open Aquamarine", and "The code works once and expires in 15 minutes. If you did not ask for it, ignore this email."
- The code has 8 letters and digits, shown in capitals; entering it in lower case works.
- The link signs the browser in on a plain visit. A mail scanner that opens the link first can use the code up. Not confirmed.
- A used or expired code gives "That code has expired. Request a new one." So does any code for an address after 10 wrong guesses within 15 minutes, until the time passes. A new code ends any earlier unused one for that address.

**Invitation.** Subject "You were added to <workspace> on Aquamarine". Body "You were added to the workspace <name>." and a link "Sign in to Aquamarine" that opens the sign-in screen with the address filled in. After first sign-in the person finds the workspace ([workspaces](../start/workspaces.md)).

**Daily report.** Subject "<Weekday>: N done, M min focused". The body has the date as a heading, "N tasks done, M minutes in focus sessions.", the list of tasks done with their project, "Still open:" with overdue and due-today tasks, and an "Open today" link to the app's Today screen. It goes to every member of the workspace. It also posts the next day's plan to Slack if Slack is connected ([integrations](integrations.md)).

**Weekly report.** Subject "Your week: N flow sessions, M tasks done". The body has "Week of <date>", flow sessions, focused minutes and tasks done, "Peak day: <weekday>.", a by-project list ("<name>: N tasks, M min") and an "Open the report" link. The link opens the app's Today screen, since the report route opens Today ([navigation](../foundations/navigation.md)). It goes to every member.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Mail server set | Emailed codes offered. | Not applicable. |
| Mail server not set (production) | No code sign-in; no emails. | Not applicable. |
| Development or test server | Codes work without a mail server. | Not applicable. |
| GitHub set up too | The code sign-in is offered only when GitHub is not. | Not applicable. |
| Daily report on | Sent at the end of the workday. | Turning it off before the hour stops it. |
| Weekly report off | Nothing sent. | Same. |
| Member vs owner | Every member gets the reports; the setting is the workspace's. | Not applicable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the sign-in code step; no email is recalled. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | A queued email is still sent. | The code stays valid for 15 minutes. |
| Switch workspace | Reports go by workspace, not by the open one. | Same. |
| Window hidden or closed | The email is still sent. | Same. |
| Server unreachable | The code request fails; no email. | A queued email is sent when the mail server is back. Retry policy not confirmed. |
| Signed out | Reports still go to members. | Same. |
| Key unavailable | Cannot happen. Reports hold titles of plain tasks only. Not confirmed for encrypted tasks. | Same. |
| Changed elsewhere | The preference is read at send time. | Same. |
| Deleted elsewhere | A removed member gets no later report. | A queued report may still arrive. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Any member receives the reports. Only the preference sets who is mailed; one member cannot opt out alone.

**Encryption.** Report emails travel as ordinary mail and are not end-to-end encrypted.

**Offline and sync.** Email needs the server and a mail server. The app being offline changes nothing.

**Other devices and members.** All members get the same reports.

**History and undo.** A sent email cannot be recalled.

**Containers.** The by-project list in the weekly report groups tasks by project.

**Archived and locked state.** Not applicable.

**Workspace folder.** Not involved.

**Publishing.** Not involved.

**Extensions.** Not involved.

**AI and MCP.** None.

**Notifications and webhooks.** Routine reminders are in-app notifications, not email. No webhook fires for emails.

**Preferences.** Three settings: "Email tomorrow's plan at the end of the workday", "Email the weekly report on Sunday", and the workday's end and time zone.

## Edge cases

- **Label and content differ.** The daily setting says "tomorrow's plan"; the email lists what was done today and what is still open.
- **A workday end of 23:00 or 00:00** sends at that hour in the workspace time zone.
- **Daylight saving changes** can skip or repeat the hour. Not confirmed.
- **Two workspaces** send two emails.
- **Address typed in other letters** is accepted as the same person. Not confirmed.
- **An invitation to a person who signs in with GitHub** works if the GitHub address matches. Not confirmed.

## Open questions and verification

- **Looks like a bug (low): daily report label.** `clients/app/src/preference_fields.js` says "tomorrow's plan"; `app/views/report_mailer/daily` sends today's summary.
- **Product question:** should each member be able to opt out of the reports?
- **Not confirmed:** whether a plain visit to the sign-in link can be used up by a mail scanner (`app/controllers/sessions/magic_links_controller.rb`).
- **Not confirmed:** what the user sees if the mail server refuses a message. Nothing is shown.
- Kept tests: no mailer tests are kept (`test/mailers` is empty). `test/models/auth_models_test.rb` "magic links are single use and expire" is related and owned by [sign-in](../start/sign-in.md), as are the sign-in flow tests in `test/integration/sign_in_flow_test.rb` ("a new address gets a magic link, names itself and lands in the web app", "the emailed link signs in too", "an invitation is accepted on first sign in"). No kept test covers the report emails or their schedule.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
