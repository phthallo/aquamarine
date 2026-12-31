# Publishing

## Summary

Publishing makes a read-only copy of a note available to anyone with the address, signed in or not. The copy is a snapshot: edits to the note stay private until the user publishes again. The note shows a globe button in the page editor's toolbar; a dot on the button means the note has changed since it was last published, or its form takes no answers. The button opens a panel with the state, the address, what to show on the page, and access settings (domain, address, password, expiry).

A published note has one of six states, shown at the top of the panel: "Not published", "Published", "Changes not published", "Form closed", "Expired" and "Taken down". The same actions are in the palette when a note is open: "Publish page" (or "Publish settings" when it is live), "Copy public link" and "Unpublish page" (only when live). Only notes can be published. Folders and sections cannot, and the globe is not shown on archived notes.

Custom domains, which give a published note a different host, belong to [custom domains](custom-domains.md). The page editor owns everything else about the open note ([page editor](page-editor.md)).

## The simple case

The user opens "Trip plan" and clicks the globe. The panel says "Not published". A short list "Check before publishing:" may name links that will not work. The user clicks "Publish". The panel now says "Published" with the address, for example `aquamarine.example/p/trip-plan-x7k2q9`, a copy button and an open button, and a status note says "Published". The user copies the link and sends it. A visitor opens it and sees the note's title and text in the author's theme. The user edits the note; the globe gets a dot and the panel says "Changes not published", and the visitor still sees the old text. The user opens the panel and clicks "Republish", and the visitor now sees the new text.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> NotPublished
    NotPublished --> Published: Publish
    Published --> Stale: note edited
    Stale --> Published: Republish
    Published --> NotPublished: Unpublish
    Stale --> NotPublished: Unpublish
    Published --> FormClosed: the form's collection can take no answers
    FormClosed --> Published: it can again, or another collection is chosen
    Published --> Expired: expiry time passes
    Expired --> Published: Republish
    Published --> TakenDown: note archived
    TakenDown --> Published: note restored, address still free
    TakenDown --> TakenDown: note restored, address taken (stays offline)
```

### Starting

The user clicks the globe in the toolbar, or chooses "Publish page" or "Publish settings" in the palette, which opens the same panel. A plain click acts at once. The panel is a popover under the button; Escape or clicking outside closes it.

On opening, the panel reads the note's publication from the server and runs a link check. Until they answer, the state shows from what this device already knows.

### Ending at once

Closing the panel without choosing anything changes nothing. Changes typed into the address or password field and not committed are lost on close. A note that is not published keeps no settings: everything chosen before the first publish is held only in the open panel.

### Becoming extended

Before the first publish, every choice (what to show, domain, address, password, expiry) is kept in the panel and goes out with the publish. After the note is published, each change is sent at once, by itself: the toggles and the dropdowns save as chosen, the address saves on Enter or when the field loses focus, and the password saves with the "Set" button or Enter.

Pressing "Publish" or "Republish" disables the buttons while the request runs. First this device sends any waiting edits of the note and waits for them to be accepted, so the snapshot has the latest text ([records and sync](../foundations/records-and-sync.md)). If the note still has edits that could not be sent, nothing is published and an error note says "Not published: this note has edits that haven't synced yet."

### While extended

- The "Check before publishing:" list names each `[[link]]` or `![[embed]]`, and each Markdown link to a note's file (`[words](Note.md)`, listed by the note's name), that visitors would see as grey text, with a reason: "no such page" ("file, not published" for a link to an attached file such as `[[report.pdf]]`), "file not included", "in trash", "not published", "unpublished", "expired", "expires before this page", "needs a password". Attached images are not listed. A link to a [saved web page](../external/web-read.md#save-page) is listed with the site it goes to, such as "links to example.com", because readers get the page's own address. When properties are shown, one line "Properties: <names>" with the reason "visible to readers" lists the note's frontmatter keys. A [live list](#live-lists) is listed by its heading, "Live list" for one without a heading, with the reason "live list, left out". Only "needs a password", a saved page's site, the properties line and live lists are informational; all the others block. When any item blocks, the grey text note "Readers see links and embeds that won't work as grey text." shows and the button reads "Publish anyway". Publishing is then sent as confirmed.
- "Show on page" has seven toggle buttons: "Author", "Edited date", "Publish date", "Contents", "Word count", "Properties" and "Aquamarine badge". All are on except "Properties" by default. The badge shows "Written with Aquamarine" in the corner.
- "Use my custom CSS" is a checkbox under the toggles. It appears only when the user has custom CSS in Settings, and it is off for a note that was never published.
- "Domain" appears only when the workspace has a verified domain. "Main address" is the app's own host. The address field shows "/p/" before the text on the main address and "/" on a domain.
- "Address" (placeholder "from the title") takes lowercase letters, digits and single dashes; other characters turn into dashes as typed. At least 3 characters are needed ("Use at least 3 letters or numbers"); at most 80. Dashes at both ends are removed. Escape inside the field throws away the typed text and does not close the panel.
- "Password" (placeholder "None", or "Set. Type to change"). Four characters at least. "Remove" appears when a password is set and the field is empty.
- "Expires" offers "Never", "1 day", "7 days" and "30 days", counted from now; once an expiry is set, its date and time are shown as the selected entry.

### Finishing

**Publish.** The server takes a snapshot: the note's title, its text with comments removed (Obsidian `%% %%` and HTML comments outside code), the links resolved to notes, the publishing user's own theme and settings (their custom CSS only when "Use my custom CSS" is on), and the time. A new publication gets the address `<title in lowercase with dashes, at most 60 characters>-<6 random letters and digits>`, or "untitled-...". The panel changes to "Published" and shows the address; the status note says "Published". The note's globe button shows the new state at once.

<a id="live-lists"></a>**Live lists.** A live list is a callout of the type `list` whose first line is a source, such as "Tasks", and whose other lines are its filters. The app has no way to make one yet, but the text can be typed. The snapshot leaves the whole callout out, its heading and names included, also in a quote, a list, a column or a canvas text card. What only looks like one goes too: with its lines in another order, with a line the app can't read, with its lines out of the quote, or with a heading and nothing else. A callout of that type with other text, such as a shopping list, is published, and so is a fenced code block. A public page from before live lists were left out no longer shows them, without a republish. Changing a live list does not mark the page as changed, except in an encrypted note, whose text the server can't compare.

**Republish** replaces the snapshot and keeps the address, password, expiry, domain and settings. Republishing a note that had expired removes the expiry. Republishing a note that was unpublished or taken down brings it back at its old address if no one took it meanwhile; otherwise it gets a new address.

**Change a setting** keeps the snapshot as it is. Changing the address on a live note says "Address changed. The old one redirects here." Changing the domain says "Moved. The old address redirects here." Changing or removing the password signs out everyone who had entered it, and the status note says "Password set" when set. Turning "Use my custom CSS" on for a live note puts the user's custom CSS, as it is now, on the public page; turning it off removes it. The rest of the theme stays as published.

**Unpublish** takes the public copy down. If other live published notes link to this one, a confirmation asks "Unpublish “<title>”?" with "Links to it from <names> turn grey. Publishing again puts it back at the same address." and the buttons "Unpublish" and Cancel. Without linkers, it unpublishes at once. The state returns to "Not published". The address is held for 30 days so no one else can take it; publishing again within that time puts the note back at the same address.

**What a visitor sees.** The title, the snapshot text in the author's theme (theme, accent, font, density and theme tokens as set when published, plus custom CSS when "Use my custom CSS" is on), and the details that are switched on: author name, edited date, publish date, a contents outline, word and character counts with the number of published notes linking here, the properties, and the badge. Links to other notes work when that note is published and live right now, and turn into grey text otherwise; this is decided each time the page is opened, not when it was published. Markdown links to a note's file, `[words](Folder/Note.md)`, follow the same rule and show their words; the file's address never reaches the visitor. A daily note's title, in the heading, the browser tab and the sharing title, and a link that shows a daily note's title, `[[2026-11-21]]` or `[2026-11-21](2026-11-21.md)`, read as the day in the owner's date format with its year ("21 Nov 2026", "Nov 21 2026", "21/11/2026", "11/21/2026" or "2026-11-21"); a link with its own words keeps them. Embeds of notes that are not published show "Embedded page not shared"; an `![[name]]` embed shows as the image when the workspace is not encrypted and has a png, jpeg, gif, webp, avif or bmp attachment of that name. Visitors load it from `<page address>/files/<name>` (for example `/p/slug/files/photo.png`, or `/slug/files/photo.png` on a custom domain). That address answers only while the page is published and, for a password page, unlocked for that visitor. It answers 404 otherwise, and for any file the snapshot does not embed. The snapshot keeps which attachment each name found when the page was published: a file deleted afterwards stops showing, and another file later given the same name is not shown until the page is published again. Answers are cached for 5 minutes. Other file embeds, SVG, and all files in encrypted workspaces show "File not available" or "Image not available". A reference to a record shows only its label as grey text. Visitors never get the stored text; private note titles never reach them.

A visitor opening an address with a different case, or an old address after a change, is redirected (permanently) to the current one. The pages of a protected or expiring publication are marked not to be indexed by search engines; others carry a description and sharing title taken from the text.

**Password.** A visitor sees the title "Password required" and a password form in the author's theme and no text from the note. A wrong password shows "Wrong password.". More than 10 tries in 5 minutes from one address for one page show "Too many tries. Try again in a few minutes." A right password opens the page and remembers it on that browser for 30 days, until the author changes or removes the password.

**Gone pages.** An address nobody has held shows "There’s no page at this address.". A page taken down by archive, or whose publication was deleted, shows "This page was removed.". An unpublished or expired page shows "This page is no longer shared.".

> Technical note: the public page is HTML written by the server with the same Markdown renderer as `aquamarine-core`, and carries no script, so a browser with scripting off sees the whole page. The app's read mode follows the same rules for footnotes, comments, wikilinks, highlights and callouts; see Edge cases for where it still differs.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Globe button or palette | Opens the same panel. | No effect. |
| Ctrl, Cmd, Shift or Alt with the click | No effect. | No effect. |
| "Double-click opens in a new tab" | No effect. | No effect. |
| Narrow window, web app, desktop app | Same. The copy link works on the web; the desktop app uses the system clipboard. Not confirmed on every engine. | No effect. |
| Not yet published | Settings wait in the panel. | Nothing is saved until "Publish". |
| Already published | Each setting saves at once. | Last write wins. |
| Encrypted workspace, key on this device | The device sends the decrypted title, body and link targets with the request. The note stays sealed on the server. The text becomes public on purpose. | The same on republish. |
| Encrypted workspace, note locked on this device | Refused: "This page is end-to-end encrypted and this device has no key for it." | Cannot happen. |
| Member (not owner) | Same as owner. The first publisher stays credited as author, even after leaving. | No effect. |
| Note in a folder or section | Allowed; folders are not published, and trashing a folder does not take down the notes in it. | No effect. |
| Folder or section | No globe; the server refuses with "Only pages can be published.". | Cannot happen. |
| Canvas | Same globe and panel. The public page draws the cards, arrows, shapes and ink, fitted to the screen. On a screen under 720 px wide it opens at full size from the top-left instead, and Fit shows the whole canvas. Drag or scroll pans and pinch or Ctrl+scroll zooms. A note card links to its note only while that note is published, and shows its name, never its body. | The same on republish. |
| Conflict copy | Refused: "A conflict copy cannot be published." | Cannot happen. |
| Copy of a web page: a note with `untrusted: true` and the page's address in `source` | Refused: "This note is a copy of a web page, so it can't be published." In a published note, a link to it, an embed of it or a canvas card of it goes to the original page. | A republish is refused: "Republish" is disabled and the sentence shows in the panel. "Unpublish" and the settings still work. |
| "Publish as" Booking page | Type "Booking page" with Length and Ahead selects; the public page lists free times under the text. See [booking pages](../external/booking-pages.md). Not offered for a canvas. | Saved at once on a live page. |
| "Publish as" Gallery | Type "Gallery", no other settings. The public page shows the text without its image embeds, then those images as a grid of thumbnails (four by three, cropped), each linking to the full image, with the embed's text after `|` as caption and alt text (`![[cat.png\|Our cat\|300]]` reads "Our cat"; a size alone gives none, and the alt text reads "Image 2"). Only images a visitor could see anyway are moved: unsealed raster attachments, as they were when the note was published; others stay in the text as "Image not available". Not offered for a canvas. Layout choice: an even grid, a single column of full-width images and a masonry layout were considered; the even grid won because it needs no script, keeps captions aligned, and shows two columns on a phone. | Saved at once on a live page. |
| "Publish as" Form | Type "Form" with an "Adds to" select of the collections a form can add to; visitors' answers become records of it. The list updates when this device updates an extension. See [public forms](../external/public-forms.md). Not offered for a canvas. | Saved at once on a live page. While the collection can take no answers, the state is "Form closed", also when the note has changed. When none of the form's fields are left, a line under "Adds to" lists the fields it gets if it is published again. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes the panel. In the address field, discards the typed address only. | Cannot cancel the request. The panel closes; the request goes on. |
| Click outside | Closes the panel. An address left half typed saves on focus loss before it closes. | Same. |
| Navigate away | The panel closes. | The request goes on; the result is applied to the note's state. |
| Switch workspace | The panel closes. | The request completes in the old workspace. Not confirmed whether the status note shows. |
| Window hidden or closed | Settings not yet published are lost. | If the request reached the server, the publication exists. If not, nothing happened. Publishing is never queued. |
| Server unreachable | The panel shows the state this device knows. Publishing shows an error note and does nothing. | Same; the request fails with an error note. |
| Signed out | The app returns to sign-in. | The result is dropped. |
| Key unavailable | Publishing a sealed note this device cannot open is refused with the message above. | Cannot happen. |
| Changed elsewhere | The panel shows the state when it opened. A publish from another device shows after the next sync. | A link that became private since the list was read: the server answers "Some links changed. Check the list and publish again." and the list is read again. |
| Deleted elsewhere | The server refuses and an error note shows. | Same. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the note is in the state it was in before, or in the new state if the server accepted the request.

## Interactions with other systems

**Permissions.** Any member can publish, change and unpublish. An API token needs its own publishing scope. The unlock cookie belongs to the visitor, not to a member.

**Encryption.** The server cannot read a sealed note's title or body, so the device sends the decrypted title, body and, for each `[[link]]`, the note it goes to. These are used for the check and the snapshot and never saved to the note. Only the person's own signed-in app may send them; a token with a narrower scope is refused ("this page is end-to-end encrypted; publish it from the app"). Whether a sealed note has changed since publishing is judged by its saved time, since the text cannot be compared. See [privacy model](../../privacy-model.md) and [locked records](../encryption/locked-records.md).

**Offline and sync.** Publishing is not queued; it waits for the server and fails offline. Before it, queued edits of that note are sent first. See [records and sync](../foundations/records-and-sync.md).

**Other devices and members.** The state and address arrive on other devices by sync. Settings changed on two devices are last write wins.

**History and undo.** Unpublishing can be undone from its status note, which publishes the note again. There is no Undo when the note has changed since it was published, when its form is closed, or when it is a copy of a web page. Publishing has no undo, and snapshots have no version history: republishing replaces the old one.

**Containers.** Moving a published note does not change its address. Trashing a folder does not take its notes offline. A published note that is archived goes offline; see below.

**Archived and locked state.** Archiving a published note asks "Archive “<title>” and unpublish it?" with "<address> stops working." and, if linked, "Links to it from <names> turn grey." and "Restoring it from Archived puts it back online."; the button is "Archive and unpublish". Restoring brings it back online at the same address if no one has taken it meanwhile; if the address went to another note, the restored note stays offline and must be published again ([delete and restore a page](delete-and-restore-a-page.md)). So does a note that an Undo of Convert left offline ([convert](../records/convert.md)). A page taken down by archive shows "This page was removed." to visitors. Locked: see Encryption.

**Workspace folder.** Publishing does not appear in files. A note edited in the folder shows "Changes not published".

**Extensions.** Extensions do not publish. A published note's references show only as labels.

**AI and MCP.** The API and MCP publish and unpublish with the same confirmations as the app: links that would turn grey need `confirm`, and taking down notes that others link to needs `confirm_takedown`.

**Notifications and webhooks.** Saving a publication announces a change to its note on the change feed. Whether the `page.updated` webhook fires for it is not confirmed.

**Preferences.** The snapshot copies the publishing user's own theme at publish time, and their custom CSS when "Use my custom CSS" is on, and the main-address host comes from the server's settings. Changing the theme later does not change a published note until it is published again.

## Edge cases

- **Edited back to the same text.** "Changes not published" compares the note's current title and text with the snapshot's (comments removed), so editing and undoing leaves no dot.
- **Comments.** Comments in the note are removed from the snapshot, except those inside code fences that open a block. A comment inside inline code is also removed. An HTML block that spans blank lines turns off code detection for the whole note.
- **Reserved addresses.** `p`, `docs`, `api`, `mcp`, `session`, `profile`, `accounts`, `integrations`, `up`, `client` and `assets` are refused.
- **Address already taken.** A chosen address held by another note is refused ("Slug is already taken"); a generated address is replaced by another.
- **Held addresses.** For 30 days after a note is unpublished or its address changes, no other note can take that address on that host.
- **Size.** A snapshot over 1 MB is refused.
- **Expired notes** show "This page is no longer shared." and stay listed in the panel as "Expired" until republished.
- **Rename.** Renaming a published note does not change the public title; the dot shows. The address never follows the title ([rename a page](rename-a-page.md#edge-cases)).
- **Deleting a workspace** with published notes asks for confirmation first.
- **Leaving the workspace.** The first publisher's name stays on the notes they published.
- **Properties.** Aliased links in shown properties show only their alias, and their targets are checked like body links.
- **Markdown on the public page.** Footnotes render, `%%` and `<!-- -->` comments are removed, wikilinks, highlights and callouts of any type are read only outside code, fenced code in a known language is coloured as in the app ([page editor](page-editor.md)), and remote images load. Raw HTML is shown as escaped text except a short list of inline formatting tags, and only http, https, mailto and relative links stay links. In the app, read mode matches the first group and differs on the second ([page editor](page-editor.md#edge-cases)).

## Open questions and verification

- **Not confirmed.** Whether the copy button works on every desktop engine (it uses the browser clipboard, `clients/app/src/screens/publish.tsx`); what the panel's state reads for a restored note whose address went to another note; whether a password shorter than 4 characters is stopped in the field or only refused by the server (`crates/aquamarine-server/src/routes/pages/publications.rs`); whether the panel state is right on first open before the publication is read; whether a setting change fires a webhook.
- **Product call.** Whether the public title and text should follow edits automatically (live), and whether to show who can still see an old address.
- Kept tests, `crates/aquamarine-contract/tests/cases/pages.rs`: `pages/publication-publish-show-update`, `pages/publication-check-reasons`, `pages/publication-unpublish`, `pages/publication-unpublish-linked`, `pages/publication-refused`, `pages/publication-slug-and-settings`, `pages/publication-sealed`, `pages/archive-takes-publication-down`. `crates/aquamarine-core/src/markdown/live_list.rs`: "publishing_leaves_out_every_live_list", "a_long_note_of_openings_is_read_in_one_pass". `crates/aquamarine-contract/tests/cases/published.rs`: `published/live-lists`, `published/page`, `published/password`, `published/password-tries-are-limited`, `published/body-is-escaped`, `published/markdown-links`, `published/addresses`. Markdown links and daily-note dates in the snapshot: `crates/aquamarine-core/tests/note_links.rs`. Client tests: `clients/app/test/publish.test.tsx` "shows a failed load with Try again instead of a blank panel, and loads on retry" and "says when a published form is closed, also after a setting changes"; `clients/app/test/store.test.js` is covered by [records and sync](../foundations/records-and-sync.md) ("publishes a page with the edits still queued on this device"), and the palette ones by [command palette](../shell/command-palette.md). The domain tests are owned by [custom domains](custom-domains.md), the sealed-note test by [encrypt a collection](../encryption/encrypt-a-collection.md) and the MCP test by [MCP server](../external/mcp-server.md). No kept test covers the panel's other states and settings, the copy button, or the password form's rate limit.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
