# Changelog

## Summary

The server serves a public changelog at `/changelog` and the same entries as an RSS feed at `/changelog.rss`. Anyone can open them without an account. The page uses the public site's header, footer, width and type, with the header's Download button filled as on the docs pages and no header link marked as current. Each published release has an entry, newest first: "Version x" as its heading, a line with the release date, followed by "(pre-release)" when GitHub marks it so, and a "Files" link to the release on GitHub. The release's text follows. The site footer's Project column links to the page as "Changelog". `/download` links to the newest release's entry with "What's new". In the app, Settings › About has a "What's new" row with an "Open" button that opens the server's changelog at the entry for the app's own version.

## The simple case

A member reads that a new version is out and opens Settings › About. They choose "Open" beside "What's new". The server's changelog opens in a browser tab or, in the desktop and Android apps, in the system browser, scrolled to the entry for the version they're running. Newer versions are above it.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Changelog: /changelog, footer Changelog, /download What's new, or About Open
    Changelog --> GitHub: Files (a release on GitHub)
    Changelog --> Feed: RSS feed
    Feed --> [*]
    GitHub --> [*]
```

### Starting

Opening `/changelog`, or `/changelog#v<version>` to jump to one entry. Nothing is asked of the visitor. An entry has two parts, both optional:

1. **Notes.** When `docs/changelog/<version>.md` exists in the repository (the tag without its `v`, such as `0.1.9.md`), its Markdown comes first. Notes are written by hand, in plain sentences for members, and can be added after a release ships: they show once a server built from a commit that has them is deployed.
2. **Commit list.** The release's text on GitHub, which the release workflow writes with git-cliff from the conventional commits since the previous tag (`cliff.toml`): Features, Fixes, Performance, Refactoring, Documentation, Build and Reverts, each commit with its scope and short hash. `chore`, `style` and `test` commits are left out.

Headings in either part are shown one level below the version heading. Raw HTML in either part is dropped, and links with unsafe schemes such as `javascript:` are not linked.

> Technical note: release builds compile the notes in, so each file in `docs/changelog/` also needs a line in `NOTES` in `crates/aquamarine-server/src/routes/changelog.rs`. A unit test fails when the two differ.

### Ending at once

Leaving the page. Nothing is stored.

### Becoming extended

Not applicable. The page has no controls of its own beyond links.

### While extended

Not applicable.

### Finishing

**Files** opens the release's page on GitHub, which lists its downloads. **RSS feed** opens `/changelog.rss`. A feed reader given the page's address finds the feed through the page's `alternate` link.

`/changelog.rss` is RSS 2.0. Each release is one item titled "Aquamarine x", linking to its entry on this server, with the release's GitHub address as its id, the publish time, and the entry's HTML as its description. With no release, the feed is an empty channel. Readers may cache it for 10 minutes.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Visitor signed in | The header shows "Open app". | Not applicable. |
| Visitor signed out | The header shows "Sign in". | Not applicable. |
| Theme picked | The site's remembered theme applies, as on the other public pages. | Applies at once. |
| Phone width | One column; the header links move into the menu button. | Not applicable. |
| A release is a pre-release | Its date is followed by "(pre-release)". | Not applicable. |
| No release published | "No releases yet." with a link to watch releases on GitHub. | Not applicable. |
| GitHub never answered since the server started | "GitHub didn't answer." with a link to the releases on GitHub. | Not applicable. |
| App version not released | About's "Open" goes to an anchor that doesn't exist, so the page opens at the top. | Not applicable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Not applicable. |
| Click outside | No effect. | Not applicable. |
| Navigate away | Nothing kept. | Not applicable. |
| Switch workspace | Not applicable. | Not applicable. |
| Window hidden or closed | Nothing kept. | Not applicable. |
| Server unreachable | The browser's error page. | Not applicable. |
| Signed out | The header shows "Sign in" at the next load. | Not applicable. |
| Key unavailable | Cannot happen. The page holds no private data. | Not applicable. |
| Changed elsewhere | A new release shows within 10 minutes of the server's last check. | Not applicable. |
| Deleted elsewhere | A release deleted on GitHub leaves within 10 minutes. | Not applicable. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Public. No sign-in.

**Encryption.** None. The page holds no user data.

**Offline and sync.** None. About's row needs the server reachable to open the page.

**Other devices and members.** Every visitor sees the same page.

**History and undo.** None.

**Containers.** None.

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** Published pages live under `/p/<slug>`, and a custom domain's requests are routed to its publications before the site's own routes, so no publication can take `/changelog`.

**Extensions.** None.

**AI and MCP.** None. No model is involved in writing or showing the changelog.

**Notifications and webhooks.** None. The RSS feed is the way to follow releases.

**Preferences.** None.

## Edge cases

- **One fetch for both pages.** The changelog and `/download` share one request to GitHub's release list (the 30 newest releases), kept for 10 minutes. When GitHub fails, the last list stays up. Drafts are never shown.
- **A release with no text and no notes** shows its heading and date line only.
- **Unsafe tags** (anything but letters, digits and `.-_+` after a leading `v`) are skipped, as on `/download`.
- **Feed links** use the server's configured address (`AQUAMARINE_HOST`, `AQUAMARINE_SCHEME`, `AQUAMARINE_PORT`), so a server set up with the wrong address writes wrong item links.

## Design choices

Options compared in writing for each choice:

- **Page layout.** (A) One page, newest first, an anchored heading per version, as GitHub's releases list is laid out. (B) An index of versions with one page each. (C) One page with each version collapsed under a disclosure. A was picked: a member updating across several versions reads them in one scroll, `#v<version>` links work from `/download` and About, the browser's find searches every version, and the page needs no script. B costs a click per version, and C hides the text that is the page's only content.
- **About.** (A) A "What's new" row with an "Open" button, laid out like the other rows on the screen. (B) The newest entry rendered inside About. (C) A notice after an update. A was picked: About loads at startup, so rendering Markdown there would add to the startup bundle, and the server already renders the page. C would need a stored "last seen version", and it belongs to the notices work (U11).
- **Notes beside commits.** Hand-written notes are joined on the server, not written into the GitHub release, so notes can be added or fixed after a release without editing it on GitHub.

## Open questions and verification

- Kept tests: unit tests in `crates/aquamarine-server/src/routes/changelog.rs` (entry order, unsafe Markdown, empty page and feed, every notes file listed) and `download_and_changelog_pages_follow_the_releases` in `routes/download.rs`, which serves both pages from a stand-in GitHub. Contract cases `site/changelog` and `site/changelog-rss` in `crates/aquamarine-contract/tests/cases/site.rs`. `clients/app/test/about_whats_new.test.tsx` checks the address About opens.
- **Not confirmed:** how feed readers show the relative links that notes files may contain.

Drafted against Aquamarine commit `3ad2a890c842269cffaae303208914bd4ac90891` with the changelog changes on branch `wp/6.3-changelog`.
