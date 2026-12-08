# Custom domains

## Summary

A custom domain lets published notes be served on the workspace owner's own host, for example `notes.example.com`, instead of the app's address. The user adds the host in Settings, adds two DNS records at their DNS provider, and waits until the app finds the verification record. A verified domain then appears as a choice in each note's Publish panel ([publishing](publishing.md)).

Domains are managed in a group "Custom domains" on the "Members and folder" tab of Settings. Each domain is a row with its host, a status ("Waiting for DNS", "Verified" or "Failed"), a "Check now" button until it is verified, and a "Remove" button. Below the rows is a form "Add a domain" with a field (placeholder "notes.example.com") and an "Add domain" button. There is no shortcut and no palette entry.

Domains are shared by the whole workspace. Domain requests need the server; nothing is queued ([records and sync](../foundations/records-and-sync.md)).

## The simple case

The user types `notes.example.com` in "Add a domain" and presses "Add domain". A row appears with the status "Waiting for DNS", the hint "No TXT record found at _aquamarine.notes.example.com." and a table "Add these DNS records" with a `CNAME` row (name `notes.example.com`, value the app's host) and a `TXT` row (name `_aquamarine.notes.example.com`, value `aquamarine-verify=` followed by 32 characters). The user adds both at their DNS provider and later presses "Check now". The status changes to "Verified", a status note says "notes.example.com is verified", and the table goes away. The hint now reads "0 published pages". The user opens a note's Publish panel, picks the domain under "Domain", and the note is served at `https://notes.example.com/<address>`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Pending: Add domain accepted
    Pending --> Verified: TXT record found
    Pending --> Pending: checked, record not found yet
    Pending --> Failed: wrong value, another workspace has it, or a week has passed
    Failed --> Verified: Check now finds the record
    Verified --> [*]: Remove
    Pending --> [*]: Remove
    Failed --> [*]: Remove
```

### Starting

The user types a host and presses "Add domain" or Enter. The field is required, so an empty field does not submit. The text is trimmed. The list of domains shows 8 entries a page, with a pager under it when there are more ([preferences](../settings/preferences.md#paging-in-lists)).

### Ending at once

An empty field does nothing. A host that is not a domain name, is already added to this workspace, or is the app's own address (or under it) is refused: the field keeps its text and an error note shows the server's message ("Host is not a domain name", "Host is already added", "Host is this app's own address"). A valid host must have at least one dot and a final part of letters, be 4 to 253 characters, and is stored in lowercase without a trailing dot.

### Becoming extended

When the server accepts the host, the row is added at once with the status "Waiting for DNS", the field clears, and the server starts looking for the verification record. Nothing is served on the host until it is verified.

### While extended

The server looks for a TXT record named `_aquamarine.<host>` whose value is the row's token. It checks when the domain is added, every 10 minutes for the first 24 hours, then hourly, until a week has passed since the domain was added. While any row is "Waiting for DNS" or "Failed", the tab reads the list again every minute, so a domain the server verified shows "Verified" without "Check now". "Check now" checks at once; the button reads "Checking" and is disabled while the answer is awaited.

The hint under a waiting row shows what was found and when: "No TXT record found at _aquamarine.<host>." or "_aquamarine.<host> has "<value>", not the token." followed by "Checked <time ago>.". If another workspace has already verified the same host, the row fails with "Another workspace already uses this domain." and no more checks follow.

### Finishing

**Verified.** The status reads "Verified", the hint reads "N published page(s)", and the DNS table disappears. The domain appears under "Domain" in each Publish panel. A note moved to it is served at `https://<host>/<address>` and is no longer served at its old `/p/` address, which redirects to the new one. A request to the domain's `/` shows a list of the published notes on it that have no password, newest first, or an empty list marked not to be indexed. Notes published on the main address are not served on the domain.

**Failed.** The status reads "Failed" and the hint shows why. A domain fails when the record exists with a different value, another workspace holds the host, or no record was found within a week of adding it. "Check now" stays available and can still verify it later. Automatic checks stop at a week.

**Remove.** A confirmation asks "Remove <host>?". If published notes on it are live, the body reads "<addresses> moves to the main address. Links shared with the old address stop working." (up to three addresses and a count of the rest; "move" for more than one). If none, "No published pages use it." The buttons are "Remove domain" and Cancel; Escape or clicking outside means Cancel. After confirming, the server moves every note on the domain to the main address, keeping the address text unless another note has it there, and deletes the domain. The row disappears and this device reloads its pages. A live note that is moved keeps its other settings.

> Technical note: the web server asks the app whether a host may get a certificate; it answers yes only for verified domains. A host is served only after it is verified.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Enter in the field or "Add domain" | Same. | No effect. |
| Ctrl, Cmd, Shift or Alt with the click | No effect. | No effect. |
| "Double-click opens in a new tab" | No effect. | No effect. |
| Narrow window, web app, desktop app | Same. | No effect. |
| Host with capitals or a trailing dot | Stored in lowercase without the dot. | No effect. |
| Subdomain host | Uses the `CNAME` row shown. | No effect. |
| Bare domain (no subdomain) | A `CNAME` cannot be used. When the server sets `AQUAMARINE_PUBLIC_IPV4` or `AQUAMARINE_PUBLIC_IPV6`, the table shows an `A` or `AAAA` row (or both) with that address in place of the `CNAME`. With neither set it shows an `ALIAS` row with the app's host and the hint "A bare domain can't use a CNAME. Use your DNS provider's ALIAS, ANAME or flattened CNAME." A host of two labels (`example.com`), or three whose middle one is `ac`, `co`, `com`, `edu`, `gov`, `net` or `org` under a two-letter ending (`example.co.uk`), counts as bare; other bare domains under a two-part ending get the `CNAME` row. Only the `TXT` record is checked, so an `A` record verifies like a `CNAME`. | No effect. |
| Encrypted workspace | No effect on domains. Publishing a sealed note on a domain works as in [publishing](publishing.md). | No effect. |
| Member (not owner) | Same as owner. Not confirmed whether any role limit exists. | No effect. |
| Published notes on the domain | The row shows how many. | Removing moves them. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | In the Remove confirmation, cancels. In the field, no effect. | Cannot cancel a request already sent. |
| Click outside | In the Remove confirmation, cancels. | Same. |
| Navigate away | The typed host is lost. | The add or remove still completes. The row list is not shown again until Settings reopens. |
| Switch workspace | The rows and field are gone. | The request completes in the old workspace. |
| Window hidden or closed | The typed host is lost. | Checks run on the server whatever the app does. An add or remove that reached the server completes. |
| Server unreachable | The list does not load, with an error note. Add, check and remove show an error note and change nothing. | Same. |
| Signed out | The app returns to sign-in. | The result is dropped. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | While a row is not verified, the list is read again every minute, so another member's add, remove or a verification shows within a minute. Otherwise changes appear when Settings is opened again. A minute's read that started before an add, check or remove made in this tab is dropped. | A "Check now" answer replaces that row. A remove for a domain already removed elsewhere is refused with an error note. |
| Deleted elsewhere | The row stays until the list is read again. | Check or remove is refused, with an error note, because the domain is gone. |
| Input changes | Cannot happen. | Cannot happen. |

After any of these the list matches the server, except where it was not read again.

## Interactions with other systems

**Permissions.** Any member can add, check and remove domains. An API token needs a scope for settings. Not confirmed for each scope.

**Encryption.** Domains hold only a host, a token and a status; nothing is sealed. A note on a domain is as public as on the main address.

**Offline and sync.** Not queued. Offline, the group stays empty with an error note.

**Other devices and members.** Other members see the domain when they next open Settings. A verified domain is offered in every member's Publish panel once their app reads the list.

**History and undo.** No undo. A removed domain can be added again and must be verified again with a new token.

**Containers.** No interaction.

**Archived and locked state.** A note taken down by archive keeps its place on the domain and is served there again when restored, unless the domain was removed.

**Workspace folder.** No interaction.

**Publishing.** The domain changes the host and the address style of each note moved to it: `https://<host>/<address>` without `/p/`. Changing a note's domain or removing the domain redirects the old address while the note is live. A note on a domain and a note on the main address can have the same address text. Links between published notes on different hosts use the full address. See [publishing](publishing.md).

**Extensions.** No interaction.

**AI and MCP.** The domain endpoints are part of the API. Not confirmed for MCP.

**Notifications and webhooks.** None.

**Preferences.** None.

## Edge cases

- **A domain that was never verified** stays in the list as "Failed" after a week, with "Check now" still working. It never serves pages.
- **Two workspaces adding the same host.** Both can add it; only the first to verify holds it. The other fails with "Another workspace already uses this domain." If the holder removes it, the other must press "Check now" (its automatic checks may have stopped).
- **Removing a verified domain** frees its addresses; whoever verifies the host next decides what they show.
- **A removed domain's old links** stop working; the notes keep their address text on the main address.
- **Wrong TXT value.** The hint prints what was found, so a record with extra quotes or a different token can be seen.
- **DNS delay.** A new record may not be seen for minutes or hours; "Check now" can fail until it propagates.
- **The server's address records** are the same for every domain; the table shows them each time until verified.

## Open questions and verification

- **Not confirmed.** What visitors of a removed domain's old links see (the host no longer serves pages); what a visitor sees at an unverified host; any role limit.
- Kept tests: `crates/aquamarine-server/src/routes/publishing_domains.rs` `a_bare_domain_never_gets_a_cname`. `crates/aquamarine-contract/tests/cases/pages.rs`: `pages/publishing-domains` (also the `ALIAS` row for a bare domain), `pages/publishing-domain-check`, `pages/publishing-domain-refused` and `pages/publishing-domain-moves`. `clients/app/test/domains.test.tsx` "shows a domain the server verified in the background without Check now". No kept test covers the "Check now" button or the confirmation text.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
