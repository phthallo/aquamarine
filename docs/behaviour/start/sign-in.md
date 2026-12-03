# Sign in

## Summary

Sign in proves who the user is to the server chosen in [choose a server](choose-a-server.md). The desktop app uses the method the server advertises: GitHub (in the user's browser, with GitHub's device code as a fallback) or an emailed code. A server offers GitHub when it is configured for it; it offers the emailed code only when mail is set up and GitHub is not, so a server never offers both. On a GitHub server the app goes straight to the browser with no choice screen. Success gives this device a token, and the app moves on to [profile and onboarding](profile-and-onboarding.md) or [workspaces](workspaces.md).

The web app does not show this screen. A visitor who is not signed in meets the server's own sign-in page ("Sign in with GitHub", "Use a passkey", and "Email me a code" when the server offers emailed codes), and after signing in is sent to the web app with a token already stored. When the web app loses its session (sign out, or the server answers 401), it sends the browser to that page with the current screen as `return_to`, and comes back to it. A second loss within 30 seconds shows the client's own sign-in screen instead, so a token the server keeps refusing does not loop. Writes still queued at a 401 are kept in the tab and sent once the same person signs in to the same workspace again; the desktop sign-in screen says how many are waiting. The desktop client has no passkey sign-in: the server accepts a passkey only from its own web address, and the desktop app's webview runs from the app's own origin. A passkey must be registered and used with user verification (PIN, fingerprint or similar); the server refuses a passkey response without it.

## The simple case

The server offers emailed codes. The screen shows the "Email" field. The user types their email address and presses "Send code". The screen shows "Code sent to <address>" and a "Code" field. The user types the 8 characters from the email and presses "Sign in". The app signs in, finds one workspace, chooses it and opens it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Probe: sign-in methods not known
    [*] --> GitHub: server offers GitHub
    [*] --> Email: server offers emailed code, or neither
    Probe --> GitHub: server offers GitHub
    Probe --> Email: server offers emailed code, or neither
    GitHub --> GitHub: waiting (poll every 3 s)
    GitHub --> Device: "Use a code instead"
    Device --> Device: waiting (poll interval + 1 s, +5 s on slow down)
    GitHub --> SignedIn: browser approved (commit)
    Device --> SignedIn: code entered on GitHub (commit)
    GitHub --> Failed: failed or expired (error)
    Device --> Failed: failed or expired (error)
    Failed --> GitHub: "Try again" or "Use a code instead"
    Email --> Code: "Send code"
    Code --> Email: "Back"
    Code --> SignedIn: code accepted (commit)
    Code --> Code: wrong, used or expired code (error)
    SignedIn --> [*]
```

### Starting

The screen opens when the server is chosen and the device has no token. Under "Aquamarine" it shows the server's address. The sign-in methods saved by [choose a server](choose-a-server.md) decide the first step. Only when they are not saved on this device does the screen read them again first, showing "Connecting"; if that fails it shows the error with "Try again" and "Change server".

- **GitHub offered:** the GitHub sign-in in the browser starts at once (below).
- **Emailed code offered, or neither:** the "Email" field, focused, with "Send code" and "Change server".
- **Both offered** (a server never sends this): "Sign in with GitHub" and "Sign in with email", with "Change server".

### Ending at once

An empty email address (only spaces) does nothing when "Send code" or Enter is pressed. An address the server does not accept is sent and refused with "That email address does not look right." in a note. "Change server" forgets the server and returns to [choose a server](choose-a-server.md), discarding anything typed. Nothing is saved until a sign-in succeeds.

### Becoming extended

- **Emailed code.** After the address is sent, the server creates a code (8 uppercase letters and digits, valid 15 minutes, usable once) and emails it. Asking for a new code ends any earlier unused code for that address. After 10 wrong guesses for one address within 15 minutes, every code for it is refused until that time passes. The screen shows "Code sent to <address>", the "Code" field, "Sign in" and "Back". Enter in the field is the same as "Sign in". The server accepts the code in any case.
- **GitHub in the browser.** The screen shows "Opening your browser" while the app asks the server to start a sign-in. It then opens the server's GitHub page in the user's browser, shows "Finish signing in with GitHub in your browser." and "Waiting for the browser", with "Open the browser again", "Use a code instead" and "Change server", and polls every 3 seconds. The pending sign-in lasts 10 minutes.
- **GitHub device code.** "Use a code instead" shows "Contacting GitHub", then "Enter this code on GitHub", the code, "Waiting for GitHub", "Open GitHub" and "Change server". The app opens GitHub's address in the browser itself and polls through the server every interval GitHub gives (5 seconds when it gives none) plus one second; if GitHub answers "slow down", it adds 5 seconds.

### While extended

- From the browser route the user can switch to the device code with "Use a code instead". There is no control to switch back; "Back" to a method choice appears only when the server offers emailed codes too, which this server never does.
- Closing the browser tab on GitHub's page does not tell the app; it keeps polling until the pending sign-in expires after 10 minutes, then shows "That sign-in has expired. Try again."
- A failed GitHub sign-in stops polling and shows the error on the screen with "Try again" (restarts the same route) and, on the browser route, "Use a code instead".
- A wrong, used or expired emailed code, or any code for an address that has had 10 wrong guesses in 15 minutes, shows "That code has expired. Request a new one." in a note and leaves the field filled so it can be corrected. "Back" returns to the "Email" field with the address kept.
- The server allows 10 sign-in requests (code requests, code checks, GitHub starts) per 3 minutes, and 30 GitHub polls per minute, counted separately. Over the limit the note or error reads "Request failed (429)".

### Finishing

On success the server answers with a device token, the user (if they have a profile) and their workspaces. The app saves the token on this device, then:

1. A new identity with no profile goes to the profile screen.
2. A user with one workspace gets it chosen at once.
3. A user with several, or none, sees the workspace screen.

Sign-in does not go through the outbox ([records and sync](../foundations/records-and-sync.md)): it waits for the server. A failure leaves the user on the screen with an error; nothing is saved. Errors on the email and code steps show as a note; errors on the GitHub steps show on the screen.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Server offers GitHub | The browser route starts at once; emailed codes are not offered. | No effect. |
| Server offers only emailed code | "Email" and "Code" steps. | No effect. |
| Server offers neither | The "Email" step shows; "Send code" fails with "Emailed codes are not set up on this server." | No effect. |
| GitHub device code | Chosen with "Use a code instead" from the browser route. | No way back to the browser route except "Change server" and choosing the server again. |
| Existing identity | Goes to workspaces; a single workspace is chosen at once. | No effect. |
| New identity | Goes to profile first. | No effect. |
| Web app | Server's own pages, including passkey. | Cannot happen in the client. |
| Narrow window | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect on polling. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the only way off the screen is "Change server". | Cannot happen. |
| Switch workspace | Cannot happen: no session. | Cannot happen. |
| Window hidden or closed | Nothing to keep. On a GitHub server the next start begins a new browser sign-in and opens the browser again. | The pending sign-in is dropped on this device; the code or approval may still be valid on the server but is not used. |
| Server unreachable | "Could not reach <address>" (on the screen when reading the methods, in a note when sending a code). | A poll that fails stops polling and shows the error with "Try again". |
| Signed out | Cannot happen: no session. | Cannot happen. |
| Key unavailable | Cannot happen: no keys yet. | Cannot happen. |
| Changed elsewhere | Cannot happen. | Cannot happen. |
| Deleted elsewhere | Cannot happen. | Cannot happen. |
| Input changes | No effect. | No effect. |

The user is left on sign-in with no token, or signed in.

## Interactions with other systems

**Permissions.** None before sign-in. The token has full access to the user's workspaces.

**Encryption.** Signing in does not unlock encrypted notes; keys are handled after the workspace opens ([locked records](../encryption/locked-records.md)).

**Offline and sync.** Waits for the server; offline it fails.

**Other devices and members.** Each sign-in makes a separate device token, listed in Settings.

**History and undo.** None.

**Containers.** None until a workspace is chosen.

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** None.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- **GitHub account with a known email** attaches to that identity; an email already linked to another GitHub account is refused with "<email> is already linked to another GitHub account. Disconnect it in Settings > Profile first."
- **A GitHub account without a verified primary email** is refused with "Your GitHub account needs a verified primary email address."
- **The "Code" field has a numeric keyboard hint** although the code has letters.
- **A code typed in lowercase or with spaces at the ends** is accepted: the server trims and uppercases it.
- **An invited address** joins the inviting workspace on first sign-in ([profile and onboarding](profile-and-onboarding.md)).

## Open questions and verification

- **Looks like a bug:** the code field uses `inputMode="numeric"` while codes are 8 uppercase letters and digits (`clients/app/src/screens/gate.tsx`, code step; `app/models/magic_link.rb`). On phones the numeric keyboard hides letters.
- **Looks like a bug:** a server with neither method configured still gets the "Email" step, which can only fail ("Emailed codes are not set up on this server.").
- **Looks like a bug:** "That code has expired. Request a new one." is shown for a code that was never valid too (`app/controllers/api/v1/sessions_controller.rb`, create).
- Product question: should email sign-in be offered alongside GitHub when both are available? The client's choice screen ("Sign in with GitHub", "Sign in with email") exists but the server never offers both.
- Kept tests: `clients/app/test/app.test.tsx` "walks from the server address through an email code to the workspace"; "signs a new user in through GitHub in the browser and asks for a name"; "falls back to GitHub's device code on request". `clients/app/test/store.test.js` "signs in with an email code and picks the only workspace"; "reports the GitHub device flow's pending and slow_down states"; "asks for a profile when GitHub sign-in made a new identity". Server: `test/integration/sign_in_flow_test.rb` (all); `test/integration/github_sign_in_test.rb` (all); `test/integration/api_onboarding_test.rb` "a native client signs in with GitHub in the browser and polls for the device token", "a failed browser sign-in reaches the polling client as an error", "an unknown or expired code cannot start a browser sign-in"; `test/integration/api_test.rb` "native clients sign in with an emailed code and get a device token", "an existing user signing in from a phone gets their workspaces", "a browser session works for the api too".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
