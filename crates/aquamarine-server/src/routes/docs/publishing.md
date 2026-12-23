# Publishing

Share a page as a read-only copy at a public URL. Visitors need no account.

## Publishing a page

Open a page and use the globe button in its header. Publishing takes a snapshot of the page as it is now. Later edits stay private until you republish. The button shows a dot while there are unpublished changes.

Only pages can be published. Folders, sections, archived pages, conflict copies and saved copies of web pages cannot.

A canvas publishes the same way. The public page draws its cards, arrows, shapes and ink, fitted to the screen. On a phone it opens at full size from the top-left, so card text stays readable, and Fit shows the whole canvas. Drag or scroll to pan, and pinch or Ctrl+scroll to zoom. A note card shows the note's name and links to it only while that note is published; a note's body is never shown. An image card shows its image, as an embed on a published note would; any other file card shows only its file name. Without its script the canvas still shows, fitted and fixed.

The published copy has the page's title, body and table of contents, in the workspace's theme and custom CSS at the time of publishing. You choose whether it also shows:

- the author, the member who first published the page
- when the page was last edited and when it was published
- the table of contents
- word, character and backlink counts
- a "Written with Aquamarine" badge
- the page's properties (frontmatter), which are hidden by default

Republishing replaces the snapshot and keeps the URL, the toggles, the password and the expiry.

## What stays private

- A link to another page works only if that page is published too. Otherwise it shows as plain text, and an alias hides the target's title.
- Links are checked each time the page is viewed. A link starts working when its target is published and turns grey when the target is taken down, without a republish.
- A link to a saved web page goes to the original page.
- Embedded pages show a link if published, otherwise "Embedded page not shared". Local image embeds show "Image not available". Images from `https` URLs are kept.
- Tags are plain text. Obsidian `%%comments%%` and HTML comments are removed when publishing.
- Backlink counts include only published pages.

Before publishing, a check lists links and embeds that will not work for visitors. Publishing with any of them needs a confirmation.

## Password and expiry

A password puts a form in front of the page. A correct password unlocks it in that browser for 30 days. Changing the password signs every visitor out. After 10 tries in 5 minutes from one address, the form refuses more for a few minutes.

An expiry date takes the page offline at that time. Visitors then see "This page is no longer shared." Pages with a password or an expiry are not indexed by search engines.

## Taking a page down

Unpublishing, moving a published page to the trash or deleting the workspace takes the public copy down. Each asks for confirmation first and lists the published pages that link to it. Visitors then get a `410` page. Restoring a page from the trash brings its publication back.

## Slugs

Published pages live at `{origin}/p/<slug>`. The default slug is the title plus six random characters, such as `weekly-review-k3f9q2`.

- A custom slug uses `a-z`, `0-9` and `-`, 3 to 80 characters, unique per domain.
- The default domain reserves `p`, `docs`, `api`, `mcp`, `session`, `profile`, `accounts`, `integrations`, `up`, `client` and `assets`.
- Changing a slug redirects the old one to the new one with a `301` while the page stays published.
- A slug that was taken down is held for 30 days before anyone can claim it again.

## Custom domains

Add a domain under Settings → Workspace → Custom domains. Settings shows two DNS records to create at your DNS provider:

| Type | Name | Value |
| --- | --- | --- |
| `CNAME` | `notes.example.com` | `{host}` |
| `TXT` | `_aquamarine.notes.example.com` | The token Settings shows |

A domain without a subdomain, such as `example.com`, cannot hold a `CNAME`. When the server sets `AQUAMARINE_PUBLIC_IPV4` or `AQUAMARINE_PUBLIC_IPV6`, Settings shows `A` and `AAAA` records with those addresses in its place. Without them, Settings shows an `ALIAS` row: use your DNS provider's `ALIAS`, `ANAME` or flattened `CNAME` pointing at the server's host. Only the `TXT` record is checked, so any of these verifies. The domain is checked when it is added, then every 10 minutes for a day, then hourly for a week. Settings shows "Waiting for DNS", "Verified" or "Failed" with what was found, and "Check now" checks again at once. Only one workspace can verify a domain.

Once verified, pick the domain in a page's Publish panel. The page moves to `https://<domain>/<slug>` and its old address redirects there with a `301`. The domain's root lists its published pages that have no password.

Removing a domain asks first and names the pages on it. They move back to `/p/<slug>` under the same slugs, or a suffixed slug when one is taken. Links shared with the domain address stop working.

## TLS for custom domains

Self-hosted servers need a reverse proxy that gets certificates for custom domains on demand. The server answers `GET /domains/tls_allowed?domain=<host>` with `200` for verified domains and an error for anything else, which is the check Caddy's on-demand TLS expects:

```
{
  on_demand_tls {
    ask http://127.0.0.1:8080/domains/tls_allowed
  }
}

https:// {
  tls {
    on_demand
  }
  reverse_proxy 127.0.0.1:8080
}
```

## API

Publishing needs the `publish:notes` scope. See [publication endpoints](/docs/api#publishing) in the REST API and the `notes_publish`, `notes_unpublish` and `notes_publication_get` [MCP tools](/docs/mcp#tools).
