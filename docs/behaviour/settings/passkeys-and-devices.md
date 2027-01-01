# Passkeys and devices

## Summary

The "Sign-in and devices" tab of Settings, under the row "Signed in as <name>" with its "Sign out" button, has three groups about how the user signs in: "Passkeys", "Apps and tokens" and, when there are any, "Browsers". Passkeys can be added, renamed and removed here. "Apps and tokens" lists the device tokens of the user's sign-in identity and makes new ones. "Browsers" lists browser sessions. Both lists sign sessions out. Settings and its tabs are described in [preferences](preferences.md); sign-in is in [sign in](../start/sign-in.md) and signing out the current device in [sign out](../start/sign-out.md).

All three groups belong to the person, not to the workspace: they show the same list in every workspace the person is in. They have no role check, so a member can use them like an admin. Nothing here is queued. Each action goes to the server and waits for its answer.

"Apps and tokens" also shows the account-key controls for encrypted data ("Revoke and re-key" on a token that holds keys). Those are owned by [account key](../encryption/account-key.md) and [approve a device](../encryption/approve-a-device.md); this document only names them. The "MCP clients" row at the end of the tab opens a subpage that shows the MCP server's address and lists the changes MCP clients made, with "Undo", and belongs to [MCP server](../external/mcp-server.md).

## The simple case

The user opens Settings, then "Sign-in and devices". Under "Apps and tokens" they type "Phone" in the last row, pick "Full access" and press "Add". A row "New token" shows a long token once. A row "Phone" appears at the top of the list with a "Sign out" button. The user pastes the token into the phone app and signs in.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Dirty: edit a passkey name
    Dirty --> Waiting: Enter or focus leaves
    Listed --> Typing: type a token's name
    Typing --> Waiting: Create
    Typing --> Listed: Cancel
    Waiting --> Listed: server accepts
    Waiting --> Listed: server refuses (error note)
    Listed --> Confirming: Remove or Sign out
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
    Listed --> Registering: Add (web app)
    Registering --> Waiting: browser makes the passkey
    Registering --> Listed: dialog cancelled
    Listed --> Opened: Open in browser (desktop app)
```

### Starting

Opening the tab reads passkeys and devices. Each group shows "Loading" until its answer arrives. If a read fails, the group shows "Failed to load" with the error and "Try again". The lists of passkeys and of apps and tokens show 8 entries a page, with a pager under them when there are more ([preferences](preferences.md#paging-in-lists)).

**Passkeys.** One row per passkey: a name field (at most 80 characters, labelled "Rename passkey <name>") with the hint "Added <time ago>", and "Remove". With none: "No passkeys". The last row is "Add a passkey" with the button "Add" in a web browser that supports passkeys, or "Open in browser" in the desktop app and in a browser without passkey support.

<a id="agent-instructions"></a>**Agent instructions.** The first row under "Apps and tokens" names the note whose text goes to the member's outside agents ([MCP server](../external/mcp-server.md)). Its button shows the note's title, or "Choose note", and opens a list of "None" and the active notes by title, up to 100 at a time, with the field "Search notes" that narrows it. Enter chooses, Escape closes, and both put the keyboard back on the button. Under the row stands the text exactly as agents would get it, whole and as plain text: Markdown is not rendered, frontmatter, link addresses and comments show, and the text has no scroll of its own. Below it is the button "Approve". The row's hint is one of "Not approved", "Changed", "Approved", "Empty", "Archived" and "Encrypted notes are not sent". When the note is longer than 4,000 characters it adds ", cut to 4,000 characters", and the text shown is the part that is sent. An empty or archived note has no text and no "Approve". Where notes are end-to-end encrypted, the row has no button.

Agents get nothing until the member presses "Approve", and then only that text. Any later change to the note's text stops it at once and shows "Changed", also the member's own edit, an accepted suggestion, a renamed tag, and archiving the note. The text stays stopped when the change is undone, an earlier version is restored or the note comes back from Archived. Only "Approve" sends it again. A change past the cut stops it too. A new name or place for the note does not. Choosing a note, also the same one again, starts at "Not approved".

**Apps and tokens.** One row for each device token: an outside agent's row shows its name, when it was last used and its level, and opens to change them; the app's own sessions are plain rows with "added <time>", "used <time> from <address>" and "This device" for the session in use. Extension tokens are folded under "Extension tokens (<number>)", with what each is limited to. Rows other than the current one have "Sign out". With none: "No device tokens". The last row adds a token: a name field (at most 60 characters), "Add", and under it "Access" and "Add exception" once the field has text. [API tokens](../external/api-tokens.md) describes the levels, the rows and adding.

**Browsers.** Shown only when there is at least one. Each row is the browser name (cut to 60 characters, or "Browser"), with the address first in the hint, then the same details as above, and "Sign out" on those other than this one.

### Ending at once

Leaving a passkey name unchanged or blank sends nothing and the field keeps what was typed. "Add" is off while the name is empty. Cancelling a confirmation changes nothing.

### Becoming extended

Editing a name makes the field dirty; nothing is sent until it commits.

### While extended

The rest of the screen works. The lists do not refresh by themselves.

### Finishing

**Rename a passkey.** Sends on Enter or when focus leaves. The server's name replaces the row.

**Approve agent instructions.** Only the text on this screen can be approved. When the note's text changes while the member has it open here, the old text stays, "Approved" becomes "Changed", and a status note says "The text changed. Check it again." The same happens when the note is emptied or archived. The next press of "Approve" then approves nothing: it shows the note as it now is, with the same status note, and the member presses again to approve that text. A press in the first half second after a text appears does nothing, so a double click can't approve a text that has just come up. If the note reads as before again, "Approve" works at the first press. When the note is deleted, the text goes at once. A choice made in another window is not announced: the next press of "Approve" shows it in the same way and approves nothing. Otherwise the hint becomes "Approved" and the button is off, with the keyboard still on it. A screen reader hears the new hint.

**Remove a passkey.** Asks `Remove <name>?` with the body "You can still sign in with an email code.", buttons "Remove" and "Cancel". The row disappears when the server accepts.

**Add a passkey.** In a web browser that supports passkeys, "Add" asks the server for a registration challenge and opens the browser's passkey dialog. When the browser makes the passkey, it is sent to the server and a row named "Passkey" appears; the user can rename it. Cancelling or timing out the dialog changes nothing and shows no note. The server accepts a passkey only from its own web address, so in the desktop app "Open in browser" opens the web app's Sign-in and devices tab (`<server>/<workspace id>/app/settings/sign-in-and-devices`) in the system browser, where "Add" works if that browser is signed in. The desktop app has no passkey sign-in; passkeys made here sign in on the web ([sign in](../start/sign-in.md)).

**Add a device token.** The token gets the level picked, Suggest at first, and works only in the open workspace. "Full access" gives every scope in every workspace, which a phone or another device signing in with the token needs. The server answers with the token once. The row "New token" with the hint "Shown once" shows it and the new row is added at the top of the list. The token is not shown again after the tab closes. On success the name field clears and the access returns to Suggest; on a refusal both are kept.

**Sign out a device or browser.** Asks `Sign out <name>?` with "Sign out" and "Cancel". For a device that was approved for the account key, the dialog adds a body saying it may still hold the key and that its access to encrypted data is removed under Settings, Encryption. When the server accepts, the row disappears and that session stops working. The keyboard focus goes to the next row, or to the one before it; removing an exception moves it to the next exception, the one before or "Add exception". The current session has no button here; the server refuses it too.

A refusal shows an error note with the server's message for 6 seconds and leaves the list as it was.

**Delete my account.** The tab's last row is a plain text button, "Delete my account". It opens the dialog "Delete your account?" with "Your profile, sign-ins, passkeys and AI settings are deleted, with every workspace you own alone and everything in it. You leave your other workspaces; what you added there stays." and the buttons "Email me a code" and "Cancel". "Email me a code" reads the user's address from the member list and asks the server for a sign-in code to it, keeping the token the server answers, as [sign in](../start/sign-in.md) does. The dialog then shows "Code sent to <address>", a code field, "Delete account" (off while the field is empty), "Cancel" and "Send a new code"; a refused new code keeps the earlier token and labels the field "Code or link from the email". When the first request is refused (too many codes, 429), the dialog shows the server's message and the same form with the field labelled "Link from the email": the link in an email sent earlier carries its own proof, which the server takes in place of the token. A typed code there says "Paste the link from the email, not the code." and sends nothing. "Delete account" first sends the changes still waiting to go (with any left it says "N changes haven't synced yet. Try again once they have.", and with files of the open workspace not uploaded yet "N files haven't uploaded yet. Try again once they have, or discard them."). Changes and files that wait for another workspace stop it too: "N changes in <workspace> haven't synced yet. Open that workspace to sync them.", or "N files in <workspace> haven't uploaded yet. Open that workspace to upload or discard them." Changes for a workspace the user is no longer in don't stop it. Damaged files don't stop it once the dialog says "N files that haven't uploaded yet are damaged, so they're deleted too." Files and text that wait in write boxes, [kept on this device](../shell/composer.md#unsent), don't stop it either: the dialog adds "1 file or text that you haven't sent is deleted too." (or "N files and texts that you haven't sent are deleted too."). The same goes for changes that this device can't open, for changes or files that it can't check for ("Any files that haven't uploaded yet are deleted too, as this device couldn't check for them."), for a window that didn't answer ("Anything another window with <workspace> open hasn't synced or uploaded yet is deleted too, as it didn't answer.", whichever workspace that is, as all of them are deleted), and for entries in Android's capture box that can't be added to the notes; for another workspace's entries it says "the notes of <workspace>" in place of "your notes". It is also refused, with the same words as for leaving a workspace ([members](members.md), under Leave), for any of these that the dialog didn't name, changes that wait in another window, captures that aren't in a note yet, a device that doesn't answer when the app checks for changes or files, a file of the open workspace whose encryption key this device doesn't have or couldn't ask the server about, a file of any workspace that only another window holds, another window that doesn't answer, and what waits in Android's capture box for the open workspace. What waits there for another one stops it with "1 entry from the phone's box isn't in the notes of <workspace> yet. Open that workspace to add it." (or "N entries from the phone's box aren't …"), or "The phone's box has files for <workspace> you haven't saved. Open that workspace, then save or clear them in the box." Then the app sends `DELETE /profile` with the code and the token, and once the account is gone it deletes the user's unsent changes and files from the device. What the device can't delete then, as when it can't read them, each later start tries to delete again until it is gone ([sign out](../start/sign-out.md#finishing)). Refusals show in the dialog, which stays open: a wrong or expired code ("That code is not right. Check it and try again.", "That code has expired. Request a new one.", "Too many wrong codes. Request a new code."), and "You own <workspace>, which has other members. Remove them or delete that workspace first." When workspaces the user owns alone have live published pages, the server answers 409; the dialog adds "N published pages go offline permanently: <addresses>." and the next "Delete account" sends the same code again with `confirm_takedown`, since a refused delete leaves the code unused. When the server answers 409 that other members' devices haven't opened a key the user gave them ([members](members.md), under Remove), the dialog adds the warning that [members](members.md) gives under Remove, announced as an alert; the row then reads "Cancel", "Send a new code" and "Delete anyway" (plain red text, last), focus moves to "Cancel", and Enter no longer deletes. "Delete anyway" sends the same code and token again with `confirm_unopened_keys`. On success the dialog closes and the device signs out as [sign out](../start/sign-out.md) describes, to the sign-in screen. A server without emailed codes answers the code request with "Emailed codes are not set up on this server.", so an account there cannot be deleted from the app.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Current session | No "Sign out" button; marked "this one". | No effect. |
| Token made by a limited token | The server refuses these groups to a token with limited scopes: reading answers "this token cannot use settings/devices" and signing out answers "this needs a signed-in device, not a scoped token". | No effect. |
| Desktop app | "Revoke and re-key" shows on a token that holds keys, when this device holds the account key. "Add a passkey" opens the web app instead. | No effect. |
| Web app | "Revoke and re-key" is not shown. "Add" registers in place. | No effect. |
| Narrow window | Same. | No effect. |
| Encrypted workspace | Same, plus key controls on the desktop. | No effect. |
| Member, admin or owner | Same for all. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not revert a name field or close the token form. |
| Click outside | A confirmation dialog treats it as Cancel. | Commits a passkey name. |
| Navigate away | The tab closes. A displayed new token is lost. | The typed name is lost unless focus left first. A request already sent completes. |
| Switch workspace | The lists are read again; they are the same. A displayed token is lost. | Typed text is lost. |
| Window hidden or closed | Nothing to keep. A displayed token is lost. | Hiding commits a passkey name; closing loses it. |
| Server unreachable | Reading fails with "Failed to load" and "Try again". | The action fails with an error note; nothing is queued. |
| Signed out | The app returns to sign-in. | Same. |
| Key unavailable | The key controls show nothing. | Cannot happen for passkeys and plain tokens. |
| Changed elsewhere | Shown when the tab is opened again. A change to the agent instructions note is announced at once, and shown at the next press of "Approve". | An action on a row already removed elsewhere is refused as not found. |
| Deleted elsewhere | The row stays until the tab is reopened. | The action is refused as not found. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Sign-in and devices tab, with the lists as the server last answered. A token shown once is not recoverable; the user makes another.

## Interactions with other systems

**Permissions.** Each member chooses and approves their own agent instructions, only in the signed-in app: no token, extension or run can read, choose or approve them. Any member can create tokens and sign devices out; there is no role check. A token needs full access to use these groups, and cannot make a token with more scopes than its own.

**Encryption.** Turning on encryption of notes clears every member's agent instructions and their approval. Passkeys and device tokens are not encrypted. Tokens that carry keys and "Revoke and re-key" belong to the encryption documents.

**Offline and sync.** Not queued, "Approve" and the choice of a note included. The agent instructions are read again when this device gets a change to the note; a text already on screen stays until the member presses "Approve", chooses a note or opens the tab again. Offline, the groups show "Failed to load" or stay empty.

**Other devices and members.** A device signed out here stops working at its next request and returns to sign-in. Other members do not see these lists.

**History and undo.** None. A signed-out device must sign in again. A removed passkey cannot be restored.

**Containers.** Passkeys and sessions belong to the person. A token made here is bound to the workspace open when it was made, unless it has full access.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** The server creates sessions of kind "extension" for extensions. They are listed under "Apps and tokens" and can be signed out there.

**AI and MCP.** A device token pasted into an MCP client is how it signs in ([MCP server](../external/mcp-server.md)). A token that carries keys, made on the "MCP clients" subpage of this tab, appears in "Apps and tokens".

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- **Signing out the desktop app itself** is done with "Sign out" at the top of the tab or from the sidebar, not from the list ([sign out](../start/sign-out.md)).
- **Names.** A passkey name is limited to 80 characters, here and by the server.
- **An expired token** stays in the list until signed out.
- **Browser name** is cut to 60 characters.

## Open questions and verification

- **Not confirmed:** a full registration with a real authenticator; the client test stubs the browser's dialog. Whether the system browser opened from the desktop app is signed in to the server.
- **Product question:** can a plain member really make tokens?
- Kept tests: client `clients/app/test/settings_sections.test.tsx` "shows a new device token once and offers no sign out for the current device" and "adds a token on Suggest, or with the level and the exceptions picked", and `clients/app/test/settings.test.tsx` "adds a passkey with the server's challenge and sends the credential base64url-encoded" and "lists an extension token with the device tokens, so it can be signed out". Server contract cases `settings/devices`, `settings/devices-refusals`, `settings/scoped-tokens-cannot-manage-devices`, `settings/passkeys`, `settings/passkeys-registration`, `settings/passkeys-refusals`, `settings/passkeys-other-identity` (`crates/aquamarine-contract/tests/cases/settings.rs`).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
