# Published pages for visitors

## Summary

A published page is a read-only copy of a note at a public address. A visitor needs no account. This document covers what a visitor sees and can do: the page, the password form, the pages shown when a page is missing or gone, and how addresses behave. Publishing from the app (the panel, settings, unpublishing) belongs to [publishing](../notes/publishing.md); custom domains belong to [custom domains](../notes/custom-domains.md).

A page is served at `/p/<slug>` on the server's address, or at `/<slug>` on a verified custom domain. The page is a snapshot taken at publish time and stays as it was until the author publishes again.

## The simple case

A visitor follows a link to `/p/weekly-review`. The page opens in the author's workspace theme. It shows the title, a line "By Sam, Edited 3 Nov, Published 4 Nov", the body, a "Contents" list when the page has headings, a footer with word, character and backlink counts, and a small "Written with Aquamarine" badge. Links to other published pages work; links to unpublished pages show as plain text.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Request
    Request --> Page: published and live
    Request --> PasswordForm: published with a password, no valid cookie
    PasswordForm --> Page: right password (cookie for 30 days)
    PasswordForm --> PasswordForm: wrong password
    PasswordForm --> TooMany: more than 10 tries in 5 minutes
    Request --> Missing: unknown address
    Request --> Gone: removed, taken down or expired
    Request --> Redirect: other letter case, moved address or domain
```

### Starting

A visitor arrives by a link or by typing the address. Nothing is stored for them yet.

- Slugs are not case-sensitive; the same address in other letters is redirected (301) to the right one.
- If the page's address or domain has moved, the old address redirects (301) to the new.
- On a custom domain, `/` lists the live pages that have no password, or says "Nothing is published here yet.". Any other path that is not a page is "missing".

### Ending at once

The visitor may leave at any time. Nothing is saved on the server about them. Hiding the badge (the "×", "Hide badge") is remembered on their device only.

### Becoming extended

For a page without a password, the page is shown at once. For one with a password the visitor sees a form (status 401): the title "Password required", the text "This page is password protected", a "Password" field and an "Open page" button. The form is drawn with the author's look and shows nothing of the page.

### While extended

- Typing the password changes nothing on the server until "Open page" is pressed.
- The page's script draws the body in the browser. Without scripts, a plain version of the text is shown.

### Finishing

**Password.** A right password redirects (303) to the page and sets a cookie for 30 days. A wrong one shows the form again with "Wrong password.". After 10 wrong tries in 5 minutes from one address for one page, the server shows "Too many tries. Try again in a few minutes." (429). When the author changes the password, every visitor's cookie stops working and the form returns.

**What the page shows.**
- The title; then, if the author left them on, who first published it, when it was last edited, and when it was published.
- The properties (frontmatter), off unless the author turned them on. When shown, links in them are checked like links in the body, and aliased titles do not leak.
- The body, in the author's theme tokens as they were at publish time, and the author's custom CSS when they chose "Use my custom CSS".
- "Contents", listing headings of levels 1 to 3, when the author left it on and there are headings.
- The footer counts and the badge, if on.

**Links.** A link to another note that is published, live and not password-protected is a link to its page; one to anything else is plain text, shown in a muted style. This is decided each time the page is viewed, so it follows what is live now. Embedded pages show a link when live and otherwise "Embedded page not shared". Local image and file embeds show "Image not available" or "File not available". Images from web addresses stay. References to extension records show their label.

**What is not there.** Comments (`%% %%` and HTML comments) are removed when publishing. Fenced code is kept exactly as typed. Tags are plain text. The titles of private pages never reach the visitor.

**Pages for a missing or gone page.** Each has a "Go to Aquamarine" link and tells search engines not to index it.

| Situation | What the visitor sees |
|---|---|
| Never published, or not live now | 404 "There's no page at this address." |
| Page archived, or workspace deleted | 410 "This page was removed." |
| Taken down by the author, or expired | 410 "This page is no longer shared." |
| Republished after expiry | The page, again. |

A password page is not indexed; neither is a page with an expiry. Search and share previews (title, description of the first 160 characters, image tags) are omitted for such pages.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Page has a password | Form first. | A password change signs the visitor out. |
| Page has an expiry | Gone page after the date. | A visitor on the page when it expires sees it until reload. |
| Author, edited, published, contents, counts, badge, properties toggles | Shown or hidden as the author chose; properties default off. | Author changes show after republishing. |
| Default address or custom domain | `/p/<slug>` or `/<slug>`. | Moved addresses redirect. |
| Browser without scripts | Plain text of the body. | No effect. |
| Narrow window | Not confirmed; the contents list is expected to move above the body. | Not applicable. |
| Signed in to Aquamarine | The same page; no editing tools. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | In the password field, clears nothing. The browser may stop loading. |
| Click outside | No effect. | No effect. |
| Navigate away | Nothing kept. | A typed password is lost; no attempt is counted until sent. |
| Switch workspace | Not applicable to visitors. | Not applicable. |
| Window hidden or closed | Nothing kept. | Same. |
| Server unreachable | The browser's own error page. | Same. |
| Signed out | Not applicable. | Not applicable. |
| Key unavailable | Cannot happen. A visitor has no key and the page is a plain snapshot. | Cannot happen. |
| Changed elsewhere | The snapshot does not change until republished; links follow what is live now. | A visitor sees the old text until they reload after a republish. |
| Deleted elsewhere | The visitor gets the "removed" or "no longer shared" page on reload. | Same. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Visitors have none to give; the page's visibility is the author's choice. Publishing needs `publish:notes` for an API token ([API tokens](api-tokens.md)).

**Encryption.** An encrypted note is not published as readable text. Not confirmed how publishing is offered on an encrypted workspace; see [publishing](../notes/publishing.md).

**Offline and sync.** Visitors have no client; pages are served by the server only. A web build that is missing makes the server answer 503.

**Other devices and members.** Any change to publication state reaches the app on other devices within 30 seconds; visitors see it on reload.

**History and undo.** Not for visitors. The author can republish or unpublish.

**Containers.** The address does not depend on where the note sits in the tree.

**Archived and locked state.** An archived note's publication is taken down ("This page was removed."); restoring it brings it back.

**Workspace folder.** Not involved.

**Publishing.** The owning document is [publishing](../notes/publishing.md). Reserved addresses (`p`, `docs`, `api`, `mcp`, `session`, `profile`, `accounts`, `integrations`, `up`, `client`, `assets`) cannot be used as slugs. A slug is 3 to 80 lowercase characters and is held for 30 days after a takedown; it returns on republish. The body is at most 1 MB.

**Extensions.** References to extension records show their label only.

**AI and MCP.** A client with `publish:notes` can publish and unpublish ([MCP server](mcp-server.md)). The AI does not read pages from outside.

**Notifications and webhooks.** None for visits.

**Preferences.** The author's theme, accent and font are copied into the page when published, and their custom CSS when they chose "Use my custom CSS". The visitor's own theme choice does not apply, except the badge being hidden.

## Edge cases

- **Private link text.** A link with an alias shows the alias; the target's real title is never sent.
- **Two pages published in each other.** They link to each other normally.
- **Page linking to a taken-down page** shows plain text; no hint it exists.
- **HTML that spans blank lines** turns off code detection for that block.
- **Credit after the author leaves.** The first publisher stays credited.
- **Password page title.** Always "Password required".
- **Custom domain index** never lists password pages.

## Open questions and verification

- **Not confirmed:** layout on a narrow window, and behaviour with scripts blocked beyond the plain text.
- **Not confirmed:** whether the rate limit counts a right password.
- **Product question:** should password pages show the title? Today they show none.
- Kept tests: the publishing tests are owned by [publishing](../notes/publishing.md), not here. In `test/integration/publishing_test.rb` those that cover what a visitor sees are "a published page is a snapshot until it is published again", "private page titles never reach the visitor and links follow what is live now", "a password keeps the page behind a form until it is entered, and changing it asks again", "an expired page is gone until it is published again", "comments are left out of the snapshot and fenced code is kept as typed", "an HTML block that spans blank lines turns off code detection", "counts, author and toggles", "shown properties hide aliased link titles and their links are checked", "the first publisher stays credited after leaving the workspace", "unpublished, removed, unknown and differently cased addresses", "a page on a verified domain is served there and its old address redirects".
- No kept test covers the password rate limit or the badge's memory in the browser (`clients/app/src/published.ts`).

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
