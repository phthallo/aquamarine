# Capture from the browser

## Summary

The browser extension (`clients/extension`, Manifest V3, Chrome and Firefox) sends text and pages from the browser to the workspace. There are four ways in: the popup's text box ("Add"), which makes tasks, the popup's "Save page", the right-click item "Send to Aquamarine", and the shortcut Alt+Shift+A. The last three keep a page or a link in [Saved](../extensions/saved.md), and put a selection or a picture in today's note. The popup also lists today's tasks and lets the user tick them off.

The extension is a separate small client. It is not the desktop app and does not use the app's local store, outbox or sync ([records and sync](../foundations/records-and-sync.md)): every action is one request to the server, made at once. A capture or saved page made while the server is unreachable waits in the extension's storage and is sent with the next background refresh; other failures are not kept. Connecting the extension to a server is covered in [extension sign-in and options](extension-sign-in-and-options.md).

The toolbar badge shows the number of unscheduled tasks on an orange background, or nothing when there are none. It is refreshed in the background on the workspace's "Sync integrations every" interval, 15 minutes unless the preference says otherwise (see Interactions with other systems).

## The simple case

The user is reading an article behind a sign-in, clicks the toolbar button and presses "Save page". The status reads "Saving", then "Saved". In Aquamarine the Saved tab lists the article as unread, a press on it opens its text, and today's note has a line that links it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> PopupOpen: click the toolbar button
    PopupOpen --> Idle: popup closes
    PopupOpen --> Sending: Add (text), Save page, or tick a task
    Sending --> PopupOpen: server accepts (text cleared, status shown)
    Sending --> PopupOpen: request fails (error status, text kept)
    Idle --> BackgroundSend: menu item or Alt+Shift+A
    BackgroundSend --> Idle: green +1 badge, back to the count after 1.5 s
    BackgroundSend --> Idle: grey +1 badge (waits for the server)
    BackgroundSend --> Idle: red ! badge (cause in the tooltip)
```

### Starting

A capture starts in one of these ways:

- **Popup, "Add".** The user clicks the toolbar button, types in the text box "Add to inbox" and presses the "Add" button. Enter in the box adds a new line; it does not send.
- **Popup, "Save page".** One click on the button. It uses the active tab.
- **Right-click, "Send to Aquamarine".** The item appears on selected text, on a link, on a picture and on a page. It is created when the extension is installed.
- **Alt+Shift+A**, described in the browser as "Send this page to Aquamarine". It captures the active tab. The user can change the key in the browser's own shortcut settings.

Nothing is sent until the user acts. If the extension is not connected, the popup shows a "Connect to Aquamarine" view with a "Set up" button instead (see Edge cases).

### Ending at once

- **"Add" with empty or blank text** does nothing: no request, no message.
- **"Save page" on a tab without an address** (for example a blank new tab) does nothing.
- **Closing the popup** before pressing anything sends nothing. The text in the box is not kept: it is gone when the popup closes.

### Becoming extended

There is no extended state for the menu item and the shortcut. For the popup, the extended state is the request in flight: the status line under the box reads "Adding" or "Saving", and the request has been sent. The buttons are not disabled while it runs, so a second press sends a second request.

### While extended

- The user can keep typing in the box. Text typed after "Add" was pressed is cleared when the first request is accepted.
- Closing the popup does not cancel the request, but the status and the clearing of the box are lost with the popup. "Save page" runs in the background script, so it goes on too.

### Finishing

**Add** sends the text to the server's capture endpoint with the source "extension". The server reads it the same way the app's quick capture does ([title parsing](../tasks/title-parsing.md)): a single line becomes one task; with several lines, the lines that start with a bullet become tasks, and if there are no bullets, each line becomes a task. Text over 20,000 characters is refused. On success the status reads "Added", or "Added 3" when more than one task was made, and the box is cleared. On failure the box keeps its text and the status shows the error.

**Save page** keeps the active tab in Saved. The extension reads the tab as the member sees it, so a page behind their sign-in works, and sends the server its address, title and HTML (`POST /web/clip`, [web page reading](../external/web-read.md#save-page)). It leaves out scripts, styles, pictures, hidden parts, form fields and text that can be edited first, and then sends at most the first 1 MB. Saved gets one item with the page's text as a note, and today's note a line that links the item. A page that was saved before gets no second item: its item becomes unread, goes to the top and leaves the archive, and keeps the text it has. In a workspace without Saved, the text is a note in the folder "Saved" and the line links the address. The status reads "Saving", then "Saved".

The browser lets the extension read a tab only with its permission `scripting`, which it asks for on the first save. When that is refused, and on tabs that no extension may read, such as a PDF, the extension sends the title and the address and the server reads the page as a visitor. The server never opens an address that may be private by itself ([the list](../extensions/saved.md#reading-the-page)). When the server gets no text, the item is kept and says why. A tab that is no web page is refused: "Only a web page can be saved."

A sign-in from before pages went to Saved lacks `write:extensions:saved`. Nothing is saved then, the status reads "This sign-in can't save pages." and the "Sign in again" link shows. On a server from before Saved pages, the address is clipped as a note, and on one that can't clip either, it becomes a task with the page's title.

**Right-click and Alt+Shift+A** save the page, or the link, in the same way. A selection or a picture becomes an entry in today's note, or in the note of the meeting that is on (`POST /journal`): a line that links the page, then the selected text or the picture. The text shows as written and adds no tags, links or formatting. The picture stays on its site, and the note and Today load it from there. A picture without a web address is refused: "This picture has no address to keep."

- On success the badge shows a green "+1" and, 1.5 seconds later, the extension refreshes the unscheduled count. When the server could not be reached, or the extension is signed out after a rejected token, the capture waits in the extension and the "+1" is grey.
- On failure the badge shows a red "!", and the toolbar button's tooltip names the cause, such as "Aquamarine: Signed out" or "Aquamarine: Not connected". The tooltip goes back to "Aquamarine" with the next successful refresh.

After "Add" or ticking a task in the popup, the badge shows the new unscheduled count as soon as the server answers.

A task made with "Add" is an unscheduled task with no date, like any other captured task ([unscheduled tasks](../tasks/inbox.md)). It shows up in the app within 30 seconds, or when the app's window becomes visible ([records and sync](../foundations/records-and-sync.md#the-change-feed)).

**Today list.** The popup lists today's tasks: overdue ones first with the label "overdue", then scheduled ones with their time, then ones due today. A task that is in more than one of these is shown once. Each row has a checkbox, labelled "Done: <title>" for screen readers. Ticking it completes the task; unticking reopens it. If the request fails, the checkbox goes back and the status shows the error. When nothing is scheduled the list reads "Nothing scheduled". The "Open Aquamarine" link at the bottom opens a new tab. Before the first refresh it points to the server's address; after a refresh it points to `<server>/<workspace id>/app/today`, the web app's Today.

The popup shows the last list it stored at once, then replaces it with fresh data when the server answers.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Text in the box | Parsed by the server: dates, tags and projects are read from the title, and several lines may make several tasks. | No effect. |
| Selection on the page | An entry in today's note: a line that links the page, then the selection. | No effect. |
| Right-click on a picture | An entry in today's note: a line that links the page, then the picture. A picture that is a link counts as the link. | No effect. |
| Right-click on a link, no selection | The page that the link opens is saved. The server reads it as a visitor. | No effect. |
| Right-click on the page, no selection | The page is saved, as with "Save page". | No effect. |
| Shortcut | The active tab only; the selection is not read. | No effect. |
| Workspace chosen in the options | The capture goes to that workspace. | No effect. |
| Firefox | Same. Needs Firefox 121 or later. | No effect. |
| Private window | Not confirmed whether the extension runs there; it depends on the browser's setting for the extension. | Not confirmed. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | In the popup it closes the popup (the browser does this); nothing is sent. | The request already sent still completes on the server. |
| Click outside | The popup closes, and the text in the box is lost. | The request already sent still completes on the server; the status is lost. |
| Navigate away | A page navigation does not affect the popup, which closes on its own when focus leaves it. The menu item and shortcut read the tab when they are used. | A page navigation while a menu or shortcut request runs does not change what was sent. |
| Switch workspace | Changing the workspace in the options affects the next capture only. | A request in flight goes to the workspace it started with. |
| Window hidden or closed | The popup closes. | The request in flight is not cancelled by closing the popup. Closing the whole browser may drop it. Not confirmed. |
| Server unreachable or failing (5xx, 429) | The capture waits in the extension. | "Add" and "Save page": status "The server is not answering. Saved here; it sends when the server is back.", and the box is cleared; then the popup's refresh fails and the status names how many captures wait. Menu and shortcut: grey "+1" badge. Ticking a task off is not kept: the checkbox goes back. |
| Signed out | Never connected, or signed out from the options: the popup shows "Connect to Aquamarine". After a rejected token: see below. | A request already sent may fail with a 401, which signs the extension out as below. |
| Key unavailable | Cannot happen. The extension holds no encryption key and never reads or writes encrypted content. | See Encryption. |
| Changed elsewhere | Cannot happen. A capture of text creates new tasks and edits nothing. Ticking a task completes the version the server has. | Same. |
| Deleted elsewhere | The Today list may still show a task deleted elsewhere until the next refresh. | Ticking a deleted task shows the server's error and the checkbox goes back. |
| Input changes | Not applicable: the popup takes keyboard and pointer. | Not applicable. |

If the server rejects the token (a 401), the extension clears the stored token, as the app does ([records and sync](../foundations/records-and-sync.md)), and keeps the server address and workspace. The popup still shows the last Today list; its status reads "Signed out", followed by how many captures wait, and a "Sign in again" link that opens the options ([extension sign-in and options](extension-sign-in-and-options.md)). Captures and saved pages made while signed out wait in the extension like offline ones ("Signed out. Saved here; it sends after you sign in.") and go out after the next sign-in to the same server and workspace.

Other status messages: "Not connected" (no server or token stored), "Can't reach the server", and for any other server refusal, the server's own message.

## Interactions with other systems

**Permissions.** The extension acts as the signed-in person with the token it holds. A device token made in the app is full access; a scoped token needs `write:tasks` to capture and complete tasks, `write:notes` and `write:extensions:saved` to save pages, selections and pictures, and `read:workspace` and `read:tasks` for the popup ([API tokens](../external/api-tokens.md)). A token without them gets a refusal, shown as the server's message. Any workspace member can capture.

**Encryption.** The extension cannot read or write encrypted content. Tasks are not part of an encrypted collection, so "Add" is unaffected. For the rest, the extension asks the server first whether notes or Saved's items are encrypted (`POST /web/clip/check`). Where they are, it sends the server nothing. It hands the page's address, the selection or the picture's address to an open tab of the web app for the same workspace that holds the key, which takes it as if it was sent from its [capture box](../shell/quick-capture.md) and encrypts it (`clients/app/src/from_browser.ts`). The AI does not read it. The page's text is not handed over: the server reads the page only as [Saved](../extensions/saved.md#permission-to-read-where-notes-are-encrypted) allows, so a page behind a sign-in is kept as a link. Without such a tab the status, or the tooltip of the red badge, reads "Notes are encrypted. Open Aquamarine in a tab, then try again." While the server is unreachable, its last answer for that workspace counts.

**Offline and sync.** Captures and saved pages made while the server is unreachable or failing wait in `chrome.storage` and go out oldest first on the next background refresh (the alarm, a capture, or opening the popup once the server answers). Each waits for the server and workspace it was made for: after the user changes either in the options, it stays until they are chosen again, and is never sent elsewhere. A waiting page waits with its text, or without it when the browser's storage for the extension is full or the workspace was encrypted meanwhile. One that the server fails on (5xx) waits, and the others go out. A waiting capture the server then refuses (a 4xx other than 401 and 429) is dropped, but a page, selection or picture stays when the sign-in may not save it or when it needs an open tab; a 401 signs the extension out and the capture keeps waiting. Each capture carries an id made in the extension, so one the server got before its answer was lost is not made twice when it is sent again. Ticking tasks off is not kept. The badge count comes from the server and is only as fresh as the last background refresh.

**Other devices and members.** A capture appears in the app on every device within 30 seconds. All members of the workspace see it; it has no owner other than the workspace.

**History and undo.** No undo in the extension. To remove a capture, use the app. A task completed from the popup can be reopened by unticking it.

**Containers.** Captured tasks are unscheduled and are not in a project.

**Archived and locked state.** Not applicable to a new task. Ticking a task in an archived project is not confirmed.

**Workspace folder.** Not involved. Tasks are not written to the workspace folder.

**Publishing.** Not involved.

**Extensions.** The browser extension is not an extension in the app's sense ([extension records](../extensions/extension-records.md)); the two share only the word.

**AI and MCP.** Not involved. The server does not run the AI on browser captures. A saved page's note is marked as outside text ([web page reading](../external/web-read.md#save-page)).

**Notifications and webhooks.** A captured task fires the `task.created` webhook like any other task. No notification is made.

**Preferences.** "Sync integrations every" sets how often the badge refreshes and waiting captures are sent (default 15 minutes, at least 1; the setting itself allows 5 to 120). The popup uses the workspace's theme, accent, font and density. See [extension sign-in and options](extension-sign-in-and-options.md).

## Edge cases

- **Failed background capture.** The badge stays red, with the cause in its tooltip, until the next successful refresh.
- **Not connected.** The popup shows "Connect to Aquamarine", "Add your server address, then sign in." and a "Set up" button that opens the options. The menu item and shortcut then fail with the red "!" badge and the tooltip "Aquamarine: Not connected".
- **Very long selections.** An entry is cut at about 19,000 characters with no notice.
- **Double press.** Pressing "Add" twice quickly sends the text twice and makes two tasks.
- **Text with several lines.** One "Add" can make up to several tasks, and the status says how many.
- **Offline browser.** Captures wait in the extension; the popup's today list and the badge show errors until the server answers.

## Open questions and verification

- **Not confirmed:** private windows, a popup closed during a request, Firefox popup sizing, and ticking a task of an archived project.
- **"Add" never reaches the journal.** It posts to the server's capture endpoint with source "extension", which makes tasks. The app's own capture writes the raw words to the daily note ([capture chat](../shell/quick-capture.md)). The two clients differ on purpose or by omission; Not confirmed which.
- Kept tests: `clients/app/test/extension_outbox.test.js` covers the waiting captures in `api.js`; `clients/app/test/extension_popup.test.js` covers the badge after a popup "Add", "Save page" with a long page, a page no extension may read, a token without the scopes, an encrypted workspace and an older server, a selection and a picture, and a rejected token: sign-out, waiting captures, the "Sign in again" link and sending after sign-in. The server side of a capture is covered by the task and title-parsing documents' tests.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
