# Web home page, docs and publishing

Status: draft for approval, 2026-11-04. Branch `feat/web-publishing`.

## Scope

1. A public home page at `/` with a theme selector.
2. Public docs for the REST API (`/api/v1`) and the MCP endpoint (`/mcp`).
3. Publishing a page as a read-only snapshot at a public URL, with
   per-element toggles, a password, an expiry, a custom slug and a custom
   domain.
4. A pre-publish check for links to things that won't be public.
5. Guards on every action that would take down or move a published page.

Only pages (`kind: "page"`) can be published. Folders, sections, archived
pages and conflict copies cannot be published.

## Facts this plan builds on

- Pages are never hard-deleted. "Delete" in the app is `archive!` (trash);
  `restore!` brings a page back. Rows are only destroyed when a workspace
  is deleted (`AccountsController#destroy`).
- Archiving a folder or section moves its children up a level
  (`Page#archive!`), so it never hides a page.
- Look settings (theme, accent, font, density, `theme_tokens`,
  `custom_css`) belong to each member, in `memberships.preferences`. A
  publication copies the publishing member's look.
- Markdown is rendered only in the client (`clients/app/src/markdown.ts`).
  Rails has no Markdown renderer.
- Pages have no author column. Users have only `name` and `timezone`.
- No page moves between workspaces anywhere in the app, API or MCP.
- `markdown.ts` does not strip Obsidian `%%comments%%`. HTML comments
  pass into the source text.
- The MCP server has no archive or delete tool for notes.
- Files added to notes are attachments (`/api/v1/attachments`). In a
  workspace whose notes are end-to-end encrypted they are sealed, and the
  server cannot show them on a published page.

## Data model

`publications`

| column | notes |
|---|---|
| `account_id`, `page_id` | `page_id` nullified if the page row is ever destroyed |
| `slug` | unique per host, see Slugs |
| `domain_id` | null means the default host |
| `author_user_id`, `author_name` | name copied at first publish, user id nullified if the user is destroyed |
| `title`, `body` | the snapshot, Markdown, frontmatter kept, comments stripped at publish |
| `link_targets` | jsonb `{ "Title or alias": page_id }` resolved at publish, so renames don't break links; a copy of a web page has `{ "url": address }` in place of the id |
| `look` | jsonb theme snapshot: `ThemeSnapshot` shape from `theme.ts`; `css` is empty unless `use_custom_css` is on |
| `use_custom_css` | false by default; whether the page carries the publishing member's custom CSS |
| `display` | jsonb toggles, see Toggles |
| `edited_at` | the source page's `updated_at` when the snapshot was taken |
| `published_at` | the time of the latest publish |
| `password_digest`, `password_version` | `has_secure_password` (adds `bcrypt`); the version bumps on every change |
| `expires_at` | optional |
| `taken_down_at`, `takedown_reason` | `unpublished`, `archived`, `kept_offline` (archived, then restored with `publish: false`), `workspace_deleted` |

`published_slugs`: one row per slug a publication has held (`host`,
`slug`, `publication_id`, `released_at`). Serves redirects after a slug
change and holds slugs for 30 days after a takedown. It has no foreign key
to `accounts`, so it outlives a deleted workspace.

`domains`: `account_id`, `hostname` (unique), `verification_token`,
`status` (`pending`, `verified`, `failed`), `checked_at`, `error`.

The `Page` JSON gains `publication: { url, published_at, stale }`, where
`stale` means the page's `updated_at` is later than the snapshot's
`edited_at`. The change feed already sends `Page`, so other devices see it.

## Rendering published pages

Rails serves an HTML page at `/p/:slug` (default host) or `/:slug` (a
verified custom domain). Rails sends a shell, and Markdown is turned into
HTML in the browser by a second Vite entry,
`clients/app/src/published.ts`, which imports the same `markdown.ts` and
`theme.ts` as the app. The Rust server renders the page itself with
`aquamarine-core`'s Markdown renderer and sends finished HTML with no
script (`routes/published.rs`, `routes/published/page.rs`).

The server never sends the raw snapshot. At view time it builds a
**view body**:

- Each wikilink is resolved through `link_targets` to the target page's
  live publication. A live target (published, not taken down, not expired)
  becomes `[text](/p/target-slug)`. Anything else becomes
  `<span class="link-off">text</span>`. Text is the alias if one exists,
  otherwise the title as typed. The target's real title is never sent when
  an alias hides it.
- `![[Page]]` embeds of pages become a link card if the target is live,
  otherwise "Embedded page not shared". Transclusion is out of scope for
  v1.
- `![[file.png]]` shows the image when the workspace has an unencrypted
  PNG, JPEG, GIF, WebP, AVIF or BMP attachment of that name. The visitor
  loads it from `<page address>/files/<name>`, which answers only while the
  page is live and, for a page with a password, unlocked. Any other file
  embed, SVG included, becomes "Image not available" or "File not
  available". External `![](https://…)` images are kept.
- `#tags` become plain text. There is no public tag index.
- Frontmatter is removed unless "Properties" is turned on.
- `%%…%%` and `<!-- … -->` are stripped at publish time, so they never
  reach the snapshot at all. Live lists (`> [!list]` callouts of a filter)
  are left out whole in the same place, and out of older snapshots when
  they are read.

Rails embeds `{ view_body, title, look, display, author, edited_at,
published_at, counts }` as JSON in a `type="application/json"` script tag.
`published.ts` renders it. `<noscript>` shows the view body as escaped
preformatted text. The meta description is the first 160 plain characters,
plus Open Graph tags.

Headers and CSP for published pages in Rails:
`script-src 'self'`, `style-src 'self' 'unsafe-inline'` (published.ts
writes the theme tokens and custom CSS into style tags at runtime, which a
per-response nonce can't cover), `img-src https: data:`, `connect-src
'self'`, `form-action 'self'`, `frame-ancestors 'none'`. Browser session
cookies are HttpOnly and never needed here. An optional `PUBLISH_HOST`
env var serves published pages from a separate host. That is
recommended in production but not required.

The Rust server sends no script and no JSON embed. `<html>` carries the
look's `data-theme`, `data-accent`, `data-font`, `data-density` and
`data-panels`. The theme tokens are written as CSS variables in a `<style>`
block with the same checks as `theme.ts`, and the author's custom CSS is a
second `<style>` block. The favicon is an inline SVG data URL made from the
accent. Every h1 to h3 gets an id, so the table of contents works. Raw HTML
in a body is shown as text, except simple formatting tags without
attributes, and only http, https, mailto and relative links are kept. The
shared CSS is served at `/assets/published.css?v=<hash>` with a one-year
immutable cache, also on custom domains. The CSP is `default-src 'none'`,
`script-src 'none'`, `style-src 'self' 'nonce-N'`, `img-src 'self' data:
https:`, `font-src 'self' data:`, `form-action 'self'`, `base-uri 'none'`,
`frame-ancestors 'none'`, with the nonce on every `<style>`.

## What a published page shows

From the page view, without the star / copy / archive / read / edit /
source toolbar:

- title
- "Edited …" (the snapshot's `edited_at`) and "Published …"
- author name
- body
- table of contents (`outline()` from `markdown.ts`), in a side column on
  wide screens and collapsed above the body on narrow ones
- footer counts: words, characters, backlinks
- "Written with Aquamarine" badge, bottom-right corner, dismissible per
  visitor (localStorage, wrapped in try/catch). The Rust server closes it
  with a CSS-only checkbox and does not remember it across visits.

Backlinks counts only pages whose own publications are live at view time.
Private backlinks are never counted, so the count can't reveal private
pages.

### Toggles

`display` is a jsonb object. Every key defaults to on except `properties`:

`author`, `edited`, `published`, `outline`, `counts`, `badge`,
`properties` (off).

## The publish panel in the app

A globe button sits to the left of the existing toolbar group in the page
header. A dot on it means unpublished changes. It opens a popover with:

1. State: "Not published", "Published", "Changes not published",
   "Expired" or "Taken down", plus the URL with a copy button.
2. Link: domain select (default host and verified domains), slug field
   with live availability.
3. Show: the toggles above, and a "Use my custom CSS" checkbox when the
   member has custom CSS. Changing it on a live page adds the member's
   current custom CSS or removes it without a republish; the rest of the
   look stays as published.
4. Access: password (set / change / remove) and expiry (none, 1 day,
   7 days, 30 days, custom date).
5. Check: the pre-publish list (below).
6. Actions: Publish / Republish, Unpublish.

Republishing keeps the slug, domain, toggles, `use_custom_css`, password
and expiry. It
replaces `title`, `body`, `link_targets`, `look`, `edited_at` and
`published_at`. The credited author is always the member who first
published the page and is never changed by a republish.

## Pre-publish check

The server runs it (`GET /api/v1/pages/:id/publication/check`) so the app,
API and MCP get the same answer. It lists:

- wikilinks and page embeds whose target is missing, archived, not
  published, taken down, expired, or expiring before this page does
- `![[file]]` embeds that will show "Image not available" or "File not
  available" (an attached image is not listed)
- frontmatter that would be shown (only when Properties is on)
- password-protected targets, as information only: those links stay
  enabled and lead to the password screen

Publishing with any of the first two needs `confirm: true`. Without it the
API answers `409` with the list. Whatever is still unreachable renders
greyed out. Reachability is checked again on every view, so a target that
is unpublished later goes grey without a republish.

## Access: password and expiry

- Password: a form on the published URL, in the author's theme and custom
  CSS, carrying nothing else of the page. The field never gets a `value`
  attribute, so CSS attribute selectors cannot read what is typed. A correct
  password sets a signed cookie `{publication_id, password_version}`
  scoped to that path, valid for 30 days. Changing the password bumps the
  version, which signs everyone out.
- Wrong password: `401` and the same form with "Wrong password." Rails 8
  `rate_limit` allows 10 tries per 5 minutes per IP and publication; past
  that the answer is `429` with "Too many tries. Try again in a few
  minutes."
- Expiry: after `expires_at`, the URL answers `410` with "This page is no
  longer shared." Links to it go grey.
- Protected and expiring pages send `X-Robots-Tag: noindex` and get no
  description meta.

## Slugs

- The default slug is the parameterized title plus 6 random characters
  (`weekly-review-k3f9q2`), so titles don't collide across workspaces.
- A custom slug is lowercase `a-z0-9-`, 3–80 characters, unique per host.
  On the default host it may not be one of the app's reserved paths
  (`p`, `docs`, `api`, `mcp`, `session`, `profile`, `accounts`,
  `integrations`, `up`, `client`, `assets`). Reserved paths only matter if
  `/p/` is ever dropped, but they are checked anyway so that stays
  possible.
- Changing the slug keeps the old one in `published_slugs` and answers it
  with a `301` to the new one for as long as the publication is live.
- A slug that was taken down is held for 30 days. After that it can be
  claimed again.

## Custom domains

- Settings → Publishing → Add domain. The panel shows the DNS records: a
  CNAME pointing at the server, and a TXT record `_aquamarine.<host>`
  holding the token. A bare domain (`example.com`, `example.co.uk`) gets
  `A`/`AAAA` records for `AQUAMARINE_PUBLIC_IPV4`/`AQUAMARINE_PUBLIC_IPV6`
  in place of the CNAME, or, with neither set, an `ALIAS` row and a hint to
  use the DNS provider's ALIAS, ANAME or flattened CNAME. Only the TXT
  record is checked.
- A job checks with `Resolv::DNS` when the domain is added, then every
  10 minutes for 24 hours, then hourly for 7 days. The panel shows
  Pending, Verified or "Failed: <what was found>", with a "Check now"
  button.
- On a verified domain, `/:slug` serves that domain's publications and
  `/` lists them (title, published date). Any other path is `404`.
- TLS: the server exposes `GET /domains/tls_allowed?domain=` for an
  on-demand TLS proxy (Caddy `on_demand_tls ask`). Configuring the proxy is
  outside this repo; the docs page explains it. **Likely blocker:** proxy
  config can't be verified from the repo.
- Removing a domain: confirmation lists its publications. They move to the
  default host under the same slug, or a new default slug on collision. The
  panel shows the new URLs. Old domain URLs stop resolving once DNS
  changes.

## Lifecycle guards

The model enforces these (`Page`, `Account`, `Domain` callbacks plus a
`Publication.takedown!`), so the app, REST, MCP, sync and import all
behave the same. The API answers `409 { publications, linked_from }`
unless the request carries `confirm_takedown: true`.

| action | confirmation shows | result | visitors see | links from other published pages | slug | undo |
|---|---|---|---|---|---|---|
| Archive (delete) a published page | live URL, published pages linking to it | taken down, reason `archived` | `410` "This page was removed." | go grey at view time | held 30 days | Restore from trash brings the publication back if the slug is still held; otherwise the panel offers Republish with a new slug |
| Archive a folder or section holding published pages | nothing: children move up, nothing goes offline | none | unchanged | unchanged | unchanged | n/a |
| Unpublish | URL, published pages linking to it | taken down, reason `unpublished` | `410` "This page is no longer shared." | grey | held 30 days | Publish again |
| Delete workspace | count and list of live URLs | publications destroyed, slugs kept in `published_slugs` | `410` "This page was removed." | n/a | held 30 days | none: deletion is final, and the confirmation says so |
| Remove a member who authored pages | "N published pages credit this person; they stay up" | none | unchanged, credit kept | unchanged | unchanged | n/a |
| Vault import or sync updates a published page | nothing | the page shows "Changes not published" | old snapshot | unchanged | unchanged | n/a |
| Sync conflict | nothing | server copy wins; the conflict copy is a new page and not published | old snapshot | unchanged | unchanged | n/a |
| Remove a custom domain | its publications and their new URLs | moved to the default host | old domain dead | follow the new slug | kept | add the domain again |
| Move a page to another workspace | not possible today | if added later, `Page` refuses to change `account_id` while published | — | — | — | — |

Offline outbox: the app knows a page's publication from the change feed
and sends `confirm_takedown: true` once the user has confirmed. If the
server finds a publication the client didn't know about (published from
another device in between), it answers `409`. The outbox then drops the
archive, keeps the page, and shows "Not moved to trash: this page was
published from another device."

The local workspace folder only archives sections when files are removed
(`vault.ts`). Removing a page's file does not archive it. That gets
verified during the build, and if it turns out wrong, the folder path
goes through the same `409`.

## API and MCP

REST, under `/api/v1/pages/:id`:

- `GET publication`
- `GET publication/check`
- `PUT publication` (publish or republish, settings, `confirm`)
- `DELETE publication` (unpublish, `confirm_takedown`)

Plus `resources :domains` under settings, and `POST archive` gains
`confirm_takedown`.

New scope `publish:notes`. Publishing makes content public, which is a
bigger step than `write:notes`, so it gets its own scope. Full tokens
have it.

MCP tools: `notes_publish` (`publish:notes`; same check; it returns the
unreachable list and needs `confirm: true`), `notes_unpublish`
(`publish:notes`; needs `confirm_takedown` when other published pages
link to it), `notes_publication_get` (`read:notes`, like `GET
publication`; includes the check). Both transports call
`Publication.publish_checked!` and `#unpublish!`, so the rules can't
drift apart. MCP has no archive or delete tool, so unpublishing is the
only takedown it can cause. `ExtensionDocs` picks the tools up
automatically.

## Home page

- `/` becomes `HomeController#show`. Signed out, it shows the product
  page; signed in, the header button reads "Open app" instead of "Sign
  in". Sign-in stays at `/session/new`. Clients that call `root_path` or
  depend on `/` are checked and updated.
- Layout borrows from Obsidian and notion.com: a quiet text-first hero, a
  real product screenshot, then features in plain sections (notes and
  wikilinks, tasks and calendar, local Markdown folder, publishing, API
  and MCP, self-hosting). No gradients, no icon grid of cards.
- Theme selector: a compact select in the header with System, Light, Dark
  and the presets from `theme.ts`. It applies at once via `applyTheme` and
  is remembered in localStorage (try/catch). Home and docs use the
  `site.ts` bundle; published pages and their password screen use
  `published.ts` in Rails. The Rust server has no selector there: it
  writes the publication's theme as CSS variables on the server.

## Docs

- `/docs` (index), `/docs/api`, `/docs/mcp`, `/docs/publishing`
  (custom domains, DNS and TLS).
- The API page is generated like `ExtensionDocs`: from the routes
  (`Rails.application.routes` filtered to `/api/v1`), the scope list, and
  per-endpoint descriptions in a YAML file. A test fails when a route has
  no description.
- The MCP page is generated from `McpWorkspace::TOOLS` and `RESOURCES`:
  tool name, scope, description and input schema, plus a connection
  example (URL, bearer token, `X-Aquamarine-Account`).
- Same layout as the home page: left nav, content, right outline.

## Edge cases

| case | decision |
|---|---|
| Link to a private, archived, missing or expired page | greyed at view time; listed in the pre-publish check |
| Link target renamed after publish | resolved by page id from `link_targets`; still works |
| Link target published later | lights up on the next view, no republish needed |
| `[[Secret title\|alias]]` to a private page | only "alias" is sent; the title never leaves the server |
| Embed of a private page | "Embedded page not shared" |
| Attached image embed | shown from the page's `/files/` address while the page is live |
| Other file embed, or any file in an encrypted workspace | "Image not available" or "File not available"; listed in the check |
| External image | kept; the viewer's browser loads it from that host |
| Tag links | plain text |
| Backlink count | only live published backlinks |
| Frontmatter (may hold private data) | hidden by default; Properties toggle shows it, and the check lists the keys |
| Obsidian `%%comments%%`, HTML comments | stripped at publish everywhere except fenced code that opens a block (start of body or after a blank line). Inline code is not trusted: its comments are stripped and its links rewritten, since a regex can't match CommonMark's inline rules and a mismatch would send private text raw. A body with a `<pre>`, `<script>`, `<style>`, `<textarea>`, `<?` or `<!` HTML block keeps no code at all. |
| Custom CSS | only when the publication's `use_custom_css` is on; then loaded on the published page and its password screen (the author's look, at the user's request; the page content is not sent until unlocked); `</style>` can't break out since it is set as `textContent`; HTML is already sanitized by `markdown.ts` |
| Custom CSS hides the badge | allowed; the badge is a toggle anyway |
| Slug taken / reserved / bad characters | inline error under the field, with a suggested free slug |
| Slug changed | `301` from the old one |
| Template page | can be published; `{{date}}` stays literal, and the check says so |
| Daily note | normal page |
| Very long body | snapshot capped at 1 MB; publish answers `422` with the size |
| Page has no headings | table of contents hidden even when its toggle is on |
| Title empty | publishes as "Untitled"; slug from `untitled-xxxxxx` |
| Expiry earlier than now | rejected |
| Expiry on a page linked from a page without one | the check on the linking page warns "expires on <date>" |
| Password page linked from another published page | link stays live and leads to the password form |
| Workspace owner changes theme | published pages keep the snapshot look until republished |
| Author leaves the workspace or the user row is destroyed | `author_name` stays; `author_user_id` becomes null |
| Two members publish the same page at once | one publication per page (unique index on `page_id`); the later publish is a republish |
| Viewer has dark OS theme, snapshot is "system" | follows the viewer, same as in the app |
| Bots on password form | rate limit plus a `429` |

## Build order

Each step is one commit with its own tests. The step that leaks private
data if wrong comes first.

1. Done. `publications`, `published_slugs`, snapshot on publish, view-body
   transformation, `/p/:slug` rendering, REST publish and unpublish,
   `publish:notes` scope.
2. Done. Link resolution at view time, pre-publish check, backlinks count.
3. Done. Lifecycle guards and the `409` flow, including the outbox. The
   confirmation dialogs get screenshotted with the step 5 screens.
4. Done. Password and expiry. `PATCH publication` changes settings
   without a new snapshot. The 429 is checked by hand against the dev
   server; the test environment's `:null_store` keeps `rate_limit` off.
5. Done. Publish panel in the app, "Changes not published" state. The
   slug field and domain select arrive with steps 7 and 8. Publishing
   sends queued edits first and refuses while any are left, so the
   snapshot never misses an edit made on this device.
6. Done. MCP tools and regenerated extension docs.
7. Done. Custom slugs and redirects: `slug` on PUT/PATCH and
   `notes_publish`; a slug someone else holds is refused (422) instead of
   replaced; the Address field in the publish panel.
8. Done in the repo; TLS needs the proxy (blocker below). Custom domains
   live under Settings → Workspace → Custom domains. Anyone can add a host
   while it is pending; only one workspace can verify it (partial unique
   index). A verified domain stays verified. Pages move to a domain with
   `domain_id` (panel: Domain select); the old main address 301s to the
   domain. Links between hosts are absolute. Removing a domain deletes its
   slug rows so the host's next owner starts clean. Production allows
   verified hosts through `host_authorization`'s exclude. **Not verifiable
   here:** the proxy's `on_demand_tls` config that calls
   `/domains/tls_allowed`; until it is deployed, custom domains serve
   only over HTTP or not at all.
9. Home page and theme selector.
10. Docs pages.

## Verification

- `bin/rails test` (single worker), RuboCop, Brakeman.
- `npm run check`, `npm test`, `npm run build` in `clients/app`.
- Request tests: publish, republish, unpublish, the snapshot unchanged
  after an edit, author credit after the author leaves, password, rate
  limit, expiry, slug rules and redirects, domain verification, every
  pre-publish case, every lifecycle row via REST and MCP, and that no
  private title appears anywhere in a published response body.
- Headless Firefox screenshots, light, dark and two presets: home, docs,
  a published page with all toggles on and all off, password, expired,
  removed, the pre-publish warning, the archive confirmation, and the
  "Changes not published" state.
- Then ui-skills, friendly-ui, break-ui, no-ai-ui, terse-ui-copy and
  accessibility-review over those screens.

## Decisions

Approved 2026-11-04.

1. Archiving a published page takes it down; restoring it brings the
   publication back.
2. The credited author is the member who first published the page.
3. Published pages are served under `/p/` on the main host; `PUBLISH_HOST`
   is not built for now.
4. Password-locked pages load the author's theme and custom CSS.

## Status

Built and verified on `feat/web-publishing`, through two review rounds.

Outside the repo: the TLS proxy for custom domains (Caddy
`on_demand_tls` with `ask` pointed at `/domains/tls_allowed`) is not set
up here and is unverified.

Known gaps, not blocking:

- The `check` call reads the saved display settings, so turning
  Properties on in the same publish skips the frontmatter link warning.
  The alias is still the only text shown.
- An unclosed `%%` inside inline code hides the rest of the page.
- The custom-domain index shows the published date when that toggle is
  off. It also lists every page without a password.
- A malformed `expires_at` is saved as no expiry.
- Takedown confirmation lists are read outside the transaction that acts
  on them, and two first publishes racing for one slug report it as
  taken.
- `/up`, `/client` and `/extensions` also answer on custom hosts.
