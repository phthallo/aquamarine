# Sign in

## Summary

Sign in proves who the user is to the server chosen in [choose a server](choose-a-server.md). The desktop app uses the methods the server advertises: Google (in the user's browser), GitHub (in the user's browser, with GitHub's device code as a fallback) or an emailed code. A server offers Google or GitHub when it has that provider's credentials and the emailed code when mail is set up, and it can offer any of them together. With more than one, the app shows a choice. With Google or GitHub alone it goes straight to the browser. Success gives this device a token, and the app moves on to [profile and onboarding](profile-and-onboarding.md) or [workspaces](workspaces.md).

The web app does not show this screen. A visitor who is not signed in meets the server's own sign-in page, "Sign in or create an account". It shows only the ways the server offers, in this order: "Continue with Google"; the "Email" field with "A new address gets a new account." and "Email me a code"; "Sign in with GitHub"; and "Use a passkey", which is always there. An "or" line separates the email form from the buttons, so a server without emailed codes (production) shows none. When Google is offered, its button is the first and no button is filled; otherwise the first way offered is the filled button. The Google button follows Google's sign-in branding guidelines: Google's light theme in light mode and on e-ink, its dark theme in dark mode, and the standard colour G. The GitHub button carries GitHub's mark, black or white only. A second browser that asks for a code within the minute is told to open the link in the email or ask again later, with the wait counted down in words; the page where the code is typed has "Send a new code" ([email](../external/email.md)). The "Your name" step lists the zones the server accepts, labelled like the app's own picker ("Australia/Sydney · GMT+11"), and after signing in is sent to the web app with a token already stored. When the web app loses its session (sign out, or the server answers 401), it sends the browser to that page with the current screen as `return_to`, and comes back to it. A second loss within 30 seconds shows the client's own sign-in screen instead, so a token the server keeps refusing does not loop. Writes still queued at a 401 or a sign-out are kept on this device and sent once the same person signs in to the same workspace again; the client's sign-in screen says how many are waiting ("1 change wasn't sent." or "N changes weren't sent.", then "Sign in as the same person to send it." or "them."). Writes kept before the app knew who was signed in count only while a sign-in can still take them: when this device has a record of the person who last used the workspace, or of the session that kept them; once that session has signed out with no person on record, no sign-in can send them and the line is left out. They are deleted, with their count, once a person they do not belong to opens that workspace. The record of who last used each workspace stays on the device after sign-out. In the web app, a sign-in that brings a new session clears the browser's stored copy of the workspace but keeps the waiting writes and that record (writes kept before anyone was known, when stored outside IndexedDB, only for the person who last used the workspace); it keeps the count of waiting writes only when they are the signing-in person's, and drops the record of the earlier session, so writes on record only as that session's are sent by no one, as after a sign-out. The desktop client has no passkey sign-in: the server accepts a passkey only from its own web address, and the desktop app's webview runs from the app's own origin. A passkey must be registered and used with user verification (PIN, fingerprint or similar); the server refuses a passkey response without it.

## The simple case

The server offers emailed codes. The screen shows the "Email" field. The user types their email address and presses "Send code". The screen shows "Code sent to <address>" and a "Code" field. The user types the 8 characters from the email and presses "Sign in". The app signs in, finds one workspace, chooses it and opens it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Probe: sign-in methods not known
    [*] --> Start: server offers more than one way
    [*] --> Browser: server offers only Google or only GitHub
    [*] --> Email: server offers only emailed code
    [*] --> Probe: server offers none (error)
    Probe --> Start: more than one way
    Probe --> Browser: only Google or only GitHub
    Probe --> Email: only emailed code
    Start --> Browser: "Continue with Google" or "Sign in with GitHub"
    Start --> Email: "Sign in with email"
    Browser --> Browser: waiting (poll every 3 s)
    Browser --> Start: "Back"
    Browser --> Device: "Use a code instead" (GitHub only)
    Device --> Device: waiting (poll interval + 1 s, +5 s on slow down)
    Browser --> SignedIn: browser approved (commit)
    Device --> SignedIn: code entered on GitHub (commit)
    Browser --> Failed: failed or expired (error)
    Device --> Failed: failed or expired (error)
    Failed --> Browser: "Try again" or "Use a code instead"
    Email --> Code: "Send code"
    Code --> Email: "Back"
    Code --> SignedIn: code accepted (commit)
    Code --> Code: wrong, used or expired code (error)
    SignedIn --> [*]
```

### Starting

The screen opens when the server is chosen and the device has no token. Under "Aquamarine" it shows the server's address. The sign-in methods saved by [choose a server](choose-a-server.md) decide the first step. Only when they are not saved on this device does the screen read them again first, showing "Connecting"; if that fails it shows the error with "Try again" and "Change server".

- **Google or GitHub alone:** that provider's sign-in in the browser starts at once (below).
- **Emailed code alone:** the "Email" field, focused, with "Send code" and "Change server".
- **None offered:** "This server has no sign-in method set up. Ask its administrator to set up Google, GitHub or email sign-in." with "Try again" (which reads the methods again) and "Change server".
- **More than one:** "Continue with Google", "Sign in with GitHub" and "Sign in with email", each only when offered and in that order, then "Either one creates your account." (or "Any of these" for three), with "Change server". With Google offered, Google's button leads and no button is filled.

A device that saved the methods before the server reported Google reads them again, so a server that has since added Google shows its button.

### Ending at once

An empty email address (only spaces) shows "Enter your email address." under the button when "Send code" or Enter is pressed. An address the server does not accept is sent and refused with "That email address does not look right." under the button. "Change server" forgets the server and returns to [choose a server](choose-a-server.md), discarding anything typed. Nothing is saved until a sign-in succeeds.

### Becoming extended

- **Emailed code.** After the address is sent, the server creates a code (8 uppercase letters and digits, valid 15 minutes, usable once) and emails it. Asking for a new code leaves earlier unused codes working until they expire. An address gets at most one code a minute and five an hour, whoever asks; past either the server answers 429 with "A code was sent to this address less than a minute ago. Wait a minute, then request another." or "Too many codes were sent to this address in the last hour. Use the last one sent, or try again later.", the same for an address with no account. The server answers the request with a pending token, which the app keeps and sends with the code; a code works only with the token of the request that asked for it, or with the proof in the link of its own email. A guess without a matching token counts against nothing, so someone else who knows the address cannot use up the user's codes. Each wrong guess counts only against the code whose token it carries, and guesses with the request's token and with the email's proof are counted apart: after 10 wrong guesses with one of them the code stops working with that one only. So someone who asks for a code for the user's address and guesses wrong 10 times cannot stop the link in the user's email from signing in. Someone who keeps asking for codes to the user's address can still fill the five-an-hour limit; each of those codes is mailed to the user, and the link in that email works. The screen shows "Code sent to <address>", the "Code" field, "Sign in", "Back" and "Send a new code" (which asks for another code). Enter in the field is the same as "Sign in". An empty "Code" field shows "Enter the code from the email." The server accepts the code in any case.
- **Google or GitHub in the browser.** The screen shows "Opening your browser" while the app asks the server to start a sign-in. It then opens the server's Google or GitHub page in the user's browser, shows "Finish in your browser", with "Open again", "Use a code instead" (GitHub only; Google has no device code) and "Change server" (or "Back" when the server offers more than one way), and polls every 3 seconds. The pending sign-in lasts 10 minutes. The Android app opens the page in a browser tab over the app. That tab closes by itself once the sign-in is approved, cancelled or refused, or when its page has expired; the server sends it to `aquamarine://signed-in`, which carries no result. The app doesn't poll while the tab is open and asks the server as soon as it closes. If the sign-in isn't finished by then, "Finish in your browser" goes, the buttons stay and the app goes on polling. On a phone whose default browser has no Custom Tabs, the page opens in the browser as on desktop.
- **GitHub device code.** "Use a code instead" shows "Contacting GitHub", then "Enter this code on GitHub", the code, "Waiting for GitHub", "Open GitHub" and "Change server". The app opens GitHub's address in the browser itself and polls through the server every interval GitHub gives (5 seconds when it gives none) plus one second; if GitHub answers "slow down", it adds 5 seconds.

### While extended

- From the browser route the user can switch to the device code with "Use a code instead". There is no control to switch back; "Back" to a method choice appears only when the server offers another way too.
- Closing the browser tab on Google's or GitHub's page does not end the sign-in: the app keeps polling until it expires after 10 minutes, then shows "That sign-in has expired. Try again."
- A poll that gets no answer, or 408, 429 or a server error, is sent again until the sign-in expires.
- The app keeps the provider, code and expiry of a browser sign-in in its storage, and goes on with it when it starts again before the expiry. They are removed when the sign-in ends, on "Back", "Use a code instead" and "Change server", and at the first start after the expiry.
- A refused Google or GitHub sign-in stops polling and shows the error on the screen with "Try again" (restarts the same route) and, on the browser route, "Use a code instead".
- A wrong code shows "That code is not right. Check it and try again." under the button and leaves the field filled so it can be corrected. When the address has an unused, unexpired code but not for this request's token (another device asked for it), the screen shows "Open the link in the email to sign in on this device, or ask for a new code." An address with no unused, unexpired code at all (none was asked for, it was used, or it expired) shows "That code has expired. Request a new one." Once the code has taken 10 wrong guesses with this request's token, or 10 with the email's proof when the link was opened, the screen shows "Too many wrong codes. Request a new code." Each of these leaves the code form open. "Back" returns to the "Email" field with the address kept.
- The app keeps the token of the last code request the server answered for as long as the code form is open; a new code replaces it, and a different address after "Back" goes without it. When the server refuses a request with 429 (the two texts above, or the request limit below), the error shows under the button and the code form stays open, or opens when the first request was the one refused, so a code sent earlier still works: a refused "Send a new code" keeps the earlier token. After a refusal the field's label reads "Code or link from the email" while the form holds a token, and "Link from the email" when it holds none; with no token, a typed code shows "Paste the link from the email, not the code." and sends nothing. Errors on this screen are announced to screen readers as alerts. The field takes the link from the email as well as the code: an address of the form `<server>/session/magic_link/<code>?email=…&proof=…` signs in with the code in its path, the address in its `email` and its `proof` sent as the token, so it works on a device whose request was refused or that never asked.
- The server allows 10 sign-in requests (code requests, code checks, GitHub and Google starts) per 3 minutes, and 30 polls (GitHub's device flow and the browser sign-ins together) per minute, counted separately. Over the limit the error reads "Request failed (429)".

### Finishing

On success the server answers with a device token, the user (if they have a profile) and their workspaces. The app saves the token on this device (on desktop in the system keychain, where a token from an earlier version is moved out of the app's own storage; if the keychain fails, the token stays in memory and the next launch asks to sign in again, even if the keychain still holds the token of an earlier sign-in), then:

1. A new identity with no profile goes to the profile screen.
2. A user with one workspace gets it chosen at once.
3. A user with several, or none, sees the workspace screen.

A session also ends when the keychain turns out to have no token, at launch or after it is unlocked. The offline copy stays on this device but is hidden until the next sign-in. If the same person signs in, they see their records at once and return to the workspace they had open. If someone else signs in, the copy is removed and their own records show once the server has answered. Unsent changes, handwriting included, are kept for the person who made them and are sent after that person signs in again. One kind is lost: changes made in a session that ends before the app learns who is signed in, such as when the server didn't answer after the first sign-in on this device. The app can't tell whose they are, so it deletes them and the next person to sign in doesn't get them. When someone signs in in the main window, the launcher window ends the session it had and opens the new one. A keychain that is only locked doesn't end the session, and the app keeps showing the copy.

Sign-in does not go through the outbox ([records and sync](../foundations/records-and-sync.md)): it waits for the server. A failure leaves the user on the screen with an error; nothing is saved. Errors on the email and code steps show under the button; errors on the GitHub steps show in place of the waiting text.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Server offers only GitHub | The browser route starts at once. | No effect. |
| Server offers GitHub and emailed code | "Sign in with GitHub" and "Sign in with email". | No effect. |
| Server offers only emailed code | "Email" and "Code" steps. | No effect. |
| Server offers neither | An error says the server has no sign-in method set up, with "Try again" and "Change server". | No effect. |
| GitHub device code | Chosen with "Use a code instead" from the browser route. | No way back to the browser route except "Change server" and choosing the server again. |
| Existing identity | Goes to workspaces; a single workspace is chosen at once. | No effect. |
| New identity | Goes to profile first. | No effect. |
| Web app | Server's own pages, including passkey. A lost session sends the browser to `/session/new?return_to=<screen>`. | Cannot happen in the client, except after a second loss within 30 seconds. |
| Desktop app | The client's own screen. No passkey sign-in. | No effect. |
| Narrow window | Same. | No effect. |
| Sign-ups closed | The server's operators turned off "Open sign-ups" on Server stats, or `AQUAMARINE_SIGNUPS=closed` with no choice made there. The web page's heading is "Sign in", without "A new address gets a new account.", and "New here? Request access" is at its foot. The client keeps its method choice even with GitHub alone, and says "New here? Request access" in place of "New here? Either one creates your account." "Request access" asks for "Email" and "Note (optional)", up to 500 characters. On the hosted server (`AQUAMARINE_HOSTED=true`) the line above them is "Request access to the hosted version of Aquamarine. (Hey, did you know this is open source and you can host the server yourself?)", linking to `/docs/self-hosting`; elsewhere it is "Sign-ups on this server are closed." Every valid address gets "Request sent. Once it's approved, sign in with <ways> as <address>.", whether or not it has an account or a request; nothing is mailed. Signing in still works for every address. See [profile and onboarding](profile-and-onboarding.md) for an address that may not make an account. | Takes effect at the next sign-in screen; the client learns it when it reads the server's methods. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect on polling. |
| Click outside | No effect. | No effect. |
| Navigate away | Cannot happen: the only way off the screen is "Change server". | Cannot happen. |
| Switch workspace | Cannot happen: no session. | Cannot happen. |
| Window hidden or closed | Nothing to keep. On a GitHub server the next start begins a new browser sign-in and opens the browser again. | The pending sign-in is dropped on this device; the code or approval may still be valid on the server but is not used. |
| Server unreachable | "Could not reach <address>" (on the screen when reading the methods, under the button when sending a code). | A poll that fails stops polling and shows the error with "Try again". |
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
- **Disconnecting GitHub or Google** is refused when it would remove the person's last way in. That means no passkey, no emailed codes on the server, and no other linked provider whose credentials the server still has. The flash reads "GitHub is your only way to sign in here. Add a passkey before disconnecting it." (or "Google is …").
- **A code typed in lowercase or with spaces at the ends** is accepted: the server trims and uppercases it.
- **An invited address** joins the inviting workspace on first sign-in ([profile and onboarding](profile-and-onboarding.md)).
- **The first-run steps** "Sign in", "Workspace" and "Set up" show above the server and sign-in screens, and above the workspace list, until a workspace has finished onboarding on this device (or, for the workspace list, until the person has a workspace). The device remembers that through sign-out, so signing in again shows no steps.

## Google sign-in

`POST /session/google` (from a server page) and `GET /session/google/start?code=` (what an app opens for a pending sign-in) send the browser to Google with OpenID Connect. The request uses `scope=openid email profile`, `prompt=select_account`, a PKCE challenge, and a `state` and `nonce` kept in the browser's cookie session. Google returns the browser to `<origin>/session/google` on the configured origin, never to the host the request came to. So `POST /session/google` on another host first sends the browser to the origin's `/session/new`.

The server exchanges the code and accepts the ID token only when all of these check out: an RS256 signature by one of Google's current keys, the issuer, audience, `azp`, expiry, issue time (60 seconds of clock difference allowed), `nonce` and a verified email. Any other token fails with "Google sign-in failed. Try again." A callback without this browser's `state` fails with "Google sign-in did not complete. Try again." An unreachable Google fails with "Could not reach Google. Try again, or sign in another way."

The callback then decides, in order:

1. A pending app sign-in finds the identity as in steps 3 to 5 and shows the same "Sign in <device>?" confirmation page as GitHub.
2. A browser already signed in (unrestricted) links Google to that identity, unless the Google account already signs in to another one: "That Google account already signs in to a different Aquamarine account." On success: "Google connected."
3. An identity already linked to this Google account signs in.
4. An identity with the same address is linked and signed in only when Google is authoritative for the address, which means a gmail.com address or a Google Workspace account (`hd` set). For any other address the callback refuses with "Sign in with an email code first, then connect Google in Settings." On a server that sends no emailed codes the refusal reads instead: "Google can't confirm that this address is yours. Sign in another way, such as with a passkey or GitHub, then connect Google in Settings. If you have no other way in, ask whoever runs this server." An address already linked to a different Google account is refused with "That address is already linked to another Google account. Disconnect it in Settings first."
5. Otherwise a new identity is made with the Google address, and the "Your name" step starts with the name Google gave. If Google is not authoritative for the address, the person gets the email-code refusal instead when the address is in `AQUAMARINE_OPERATOR_EMAILS` or has a waiting invitation, because either grants access to whoever holds the address.

Google never changes the identity's own address. The linked account's address is stored separately, for Settings to show. An app starts with `POST /session/google/web` and polls `POST /session/google/web/token`, exactly as for GitHub. Google has no device-code fallback.

## Open questions and verification

- Kept tests: `clients/app/test/gate.test.tsx` covers the server with no sign-in method and the code field's keyboard (no numeric hint, since codes have letters), and "an emailed sign-in code": the token sent with the code, a refused new code keeping the earlier token, a new code's token replacing it, too many wrong guesses, and a refused first request followed by the pasted link.
- Settings › Sign-in and devices › "Sign-in methods" lists Google and GitHub (each only when the server offers it or it is linked) with the linked address or login, or "Not connected" with "Connect", and "Email code" with the address when the server sends emailed codes. It reads `GET /settings/sign_in_methods`. In the web app "Connect" posts to `/session/<provider>` and "Disconnect" (after a confirmation) sends `DELETE /session/<provider>`, both with the page's CSRF token and set to come back to this screen. When the provider is the last way in, "Disconnect" is off and the row says "Add a passkey before you disconnect Google." (or "Add a passkey or connect GitHub before …" when the server offers the other provider). The desktop and Android apps have no browser session, so the button reads "Open in browser" and opens this screen in the web app.
- Kept tests: `clients/app/test/app.test.tsx` "asks a server set before Google sign-in again, offers Google first and signs in through it in the browser", "signs in through Android's own browser tab and asks the server as soon as it closes" and "goes on with a browser sign-in after a failed request and after a restart, until it is refused"; `only_a_sign_in_the_android_app_started_ends_at_its_address_with_nothing_added` in `crates/aquamarine-server/src/routes/sign_in.rs`; `clients/app/test/settings.test.tsx` "lists the ways to sign in, disconnects Google in the web app and keeps the last way in"; `sign_in_page_shows_only_the_ways_offered_with_google_first_and_none_filled_beside_it` in `crates/aquamarine-server/src/routes/sign_in.rs`.
- Not tested in CI: the Google code exchange, the key fetch, and the callback's sign-in, link and new-identity steps after a real Google answer. ID token checks, the linking decision and the last-way-in rule have unit tests in `crates/aquamarine-server/src/google_sign_in.rs` and `routes/sessions.rs`; "signin/google-without-credentials" covers the Google routes without credentials and disconnecting, and "settings/sign-in-methods" covers the list of linked methods. The contract suite cannot reach the last-way-in refusal, because emailed codes are always on outside production.
- Not confirmed: whether the desktop webview (WebKitGTK on Linux) can run WebAuthn. Desktop passkey sign-in was left out in Phase 6 ([audit fixes](../../rewrite/audit-fixes-2026-12-04.md)); the desktop app signs in with GitHub or an emailed code. Adding a passkey in Settings opens the browser.
- Kept tests: `clients/app/test/app.test.tsx` "walks from the server address through an email code to the workspace"; "signs a new user in through GitHub in the browser and asks for their name and the workspace's"; "falls back to GitHub's device code on request"; "sends the web app to the server's sign-in page on sign-out, set to come back to the same screen". `clients/app/test/store.test.js` "signs in with an email code and picks the only workspace"; "reports the GitHub device flow's pending and slow_down states"; "asks for a profile when GitHub sign-in made a new identity". Contract cases in `crates/aquamarine-contract/tests/cases/signin.rs`: "signin/pages-and-redirects", "signin/magic-link-profile-and-workspaces", "signin/magic-link-other-browser", "signin/github-without-credentials", "signin/google-without-credentials", "signin/passkey", "signin/return-to-the-web-app", "signin/csrf-is-checked".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
