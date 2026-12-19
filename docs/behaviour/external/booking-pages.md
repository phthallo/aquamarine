# Booking pages

## Summary

A booking page is a published note with a list of free times under its text. A visitor picks a time, gives a name and an email address, and sends a request. The request becomes a proposed event in the author's workspace, which the author accepts or declines like any other proposal ([proposed actions](../ai/proposed-actions.md)). The visitor needs no account and never sees what fills the author's day: only free times are shown, never event or task titles.

The author turns it on in the publish panel under "Publish as" by picking "Booking page" as the type ([publishing](../notes/publishing.md)). The page lives at the note's published address, `/p/<slug>` or `/<slug>` on a custom domain, and takes requests at `<address>/book`. Everything else about published pages (password, expiry, theme, badge) works as for any page ([published pages for visitors](published-pages-for-visitors.md)).

Layout choice: three layouts were rendered at 1280 and 390 px. The first was every day's times as one grid of buttons. The second was one collapsible row per day with the first day open. The third was a row of day buttons with only the chosen day's times under it. The day row won. The full grid was a wall of buttons: 17 times on each of 5 or more days pushed the name and email fields several screens down on a phone. Collapsible rows hide how much is free on later days until each one is opened. The day row keeps the form within about one screen and shows every day with free time at a glance. It needs a small script, so without one the page falls back to the collapsible rows, in the author's zone. Times stay 44 px targets on a phone, and day buttons are 56 px. In the publish panel, the kind is a "Publish as" select in the same panel, rather than tabs or a separate menu entry, because a booking page keeps every other publish setting.

## The simple case

The author publishes a note "Intro call" as a booking page with the default 30-minute length, 14 days ahead. A visitor opens the link. Under the note's text they see "Book 30 minutes" and "Times in Europe/London", their own zone. Below that is a row of days with free time, such as "Mon 21", with the first day's times under it, such as "09:00", "09:30", "11:00". Pressing another day shows its times instead. They pick "11:00", type their name and email, optionally a message, and press "Request time". The page reloads with "Request sent" and "Mon 21 Dec, 11:00 to 11:30. The time is held for you until it's accepted or declined." The author sees a proposal "Create event “Intro call with Sam Lee” at Mon 21 Dec 11:00" in their proposed actions. Accepting it creates the event; its description holds the page link, the visitor's name and address, and their message as a quote.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Times: open the page
    Times --> Times: pick a time (no request yet)
    Times --> Errors: Request time, a field wrong (discard)
    Errors --> Times: fix and send again
    Times --> Sent: Request time, valid (commit)
    Times --> Taken: the time was taken meanwhile (discard)
    Taken --> Times: pick another
    Times --> Closed: too many waiting, or author left (discard)
    Times --> Limited: too many requests (discard)
```

### Starting

Opening the page computes the free times at that moment. A time is free when it falls on one of the author's work days, inside their work hours, at least 2 hours from now, and clear of the workspace's timed events, scheduled tasks and requests still waiting for an answer. Times start on the half hour (on the quarter hour for 15-minute bookings) in the workspace's time zone. The page writes each time in the visitor's own zone, in the browser's language format, and groups the times by the visitor's days, so a time late in the author's evening can fall on the visitor's next day. "Times in …" names the visitor's zone. Without the page's script, times are written in the workspace's zone and in the author's time and date formats, under "Times in" and the workspace's zone name, with one collapsible row per day. The first day is open, or the day of the time picked before a refusal. Either way, the visitor sends the time's UTC instant. The proposed event and its summary use the workspace's zone, and so does the "Request sent" line when the page has no script.

### Ending at once

The visitor can leave at any time. Picking a time stores nothing; only "Request time" sends anything.

### Becoming extended

Not applicable: the page is one plain form with no steps.

### While extended

Not applicable.

### Finishing

**Request time.** The server checks, in this order: the form's anti-forgery token; that the page is still a live booking page (404 otherwise); a hidden field that people never fill (when filled, the answer looks like success and nothing is saved); the rate limits; the fields; then, holding a lock for the workspace, that the time is still offered and fewer than 20 requests are waiting.

- A field wrong (422): the form shows again with the visitor's entries and the picked time kept, and an error under each wrong field: "Pick a time.", "Enter your name.", "Enter an email address, like name@example.com.", "Use at most N characters." (name 80, email 254, message 1000).
- Time taken meanwhile (409): "That time was just taken. Pick another."
- 20 requests waiting, or the author is no longer a member (503): "This page isn't taking requests right now. Try again later."
- Rate limits (429): 10 submissions per 3 minutes from one address across all published forms, 5 per address per page and 60 per page in 10 minutes.
- Valid: a proposal is saved and the page redirects to `?requested=<time>`, which shows "Request sent".

**Accepting** the proposal creates the event, even with AI turned off. **Declining** frees the time on the page.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Length 15, 30, 45, 60 or 90 minutes | Set in the publish panel. Other values are refused: "Booking length must be one of 15, 30, 45, 60, 90". | Saved at once on a live page. |
| Days ahead 7, 14 or 30 | Set in the publish panel. Other values are refused: "Days ahead must be one of 7, 14, 30". | Saved at once on a live page. |
| Password | The visitor enters it first, as on any page. | No effect. |
| No free times | "No times are free right now. Check back later." and no form. | Cannot happen. |
| Canvas | Refused: "A canvas can only be published as a canvas". | Cannot happen. |
| MCP `notes_publish` | Cannot set a kind; republishing keeps the kind set in the app. | No effect. |
| 12-hour time or month-first dates | Times read "11:00 AM", days "Mon Dec 21". | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | Cannot happen: no extended state. |
| Click outside | No effect. | Cannot happen. |
| Navigate away | Nothing is sent. | Cannot happen. |
| Switch workspace | Cannot happen: visitors have no workspace. | Cannot happen. |
| Window hidden or closed | Nothing is sent. | Cannot happen. |
| Server unreachable | The browser shows its own error; nothing is saved. | Cannot happen. |
| Signed out | Cannot happen: visitors are not signed in. | Cannot happen. |
| Key unavailable | Cannot happen: the server reads only event times, which are not sealed. | Cannot happen. |
| Changed elsewhere | The times are computed when the page loads; a time filled since then is refused with "That time was just taken." | Cannot happen. |
| Deleted elsewhere | An unpublished, archived or expired page answers as any gone page; a request to it is 404. | Cannot happen. |
| Input changes | Keyboard, touch and mouse all pick days and times; the day buttons are buttons, and the times are radio buttons that follow the browser. | Cannot happen. |

## Interactions with other systems

**Permissions.** Any member who can publish can make a booking page. The proposal goes to the member who first published the page.

**Encryption.** The free times come from event and task times, which the server holds in plain even in an encrypted workspace; no title is read. The visitor's name, email and message are stored in plain in the proposal, since the server cannot seal them. Accepting into an encrypted calendar seals the event on the device.

**Offline and sync.** A proposal reaches the author's devices like any other.

**Other devices and members.** Two visitors cannot get the same time: the second gets "That time was just taken."

**History and undo.** A declined proposal leaves no event.

**Containers.** No interaction.

**Archived and locked state.** Archiving the note takes the page down.

**Workspace folder.** No interaction.

**Publishing.** Every other setting of the page applies. Unpublishing stops new requests; waiting proposals stay.

**Extensions.** No interaction.

**AI and MCP.** The proposal sits on its own run, marked as reading outside text (`untrusted_read`), and that run is not listed with the AI conversations. Visitor text in the event description is outside text. Needs you names the proposal "Booking request from <name>" and offers no "Why?" or way into a conversation. Under the event line it shows the visitor's message, taken from the quoted lines that end the description, as plain text marked as outside text (`data-untrusted`): two lines, with "More" for the rest when it is longer; `/ai/actions` answers that title as `booking`.

**Notifications and webhooks.** No email is sent to the visitor or the author.

**Preferences.** Work days, work hours, time zone, time format and date format come from the workspace.

## Edge cases

- A request made just before a time drops under the 2-hour notice is refused as taken.
- A waiting request blocks its time for everyone until it is answered.
- Work hours that change after the page loads apply at the next load; a request for a time no longer offered is refused as taken.

## Open questions and verification

- Whether the accepted event itself should carry an outside-text mark (the run carries one) is open.
- Contract cases `published/booking`, `published/booking-refusals`, `published/visitor-posts-are-limited` and `published/booking-waiting-is-capped`; `cargo test -p aquamarine-server --lib booking`.

Verified against Aquamarine commit `6c3276edb` with branch `wp/4.3-public` on top.
