# Calendar feeds

## Summary

A calendar feed is a calendar the workspace subscribes to by its ICS or webcal link: public holidays, a school timetable, a shared rota. The server fetches the link, and the feed's events show on the calendar, on Today and to the AI in the feed's colour. They are read-only: the calendar they come from is the only place they change. Feeds are added and managed under Settings → Integrations, in "Calendar feeds", in the calendar's "Calendars" dialog, and during onboarding under "What are you working on right now?" ([profile and onboarding](../start/profile-and-onboarding.md)). Only the workspace owner and admins can add, change or remove one.

## The simple case

The user copies a timetable's "Subscribe" link, opens Settings → Integrations, pastes it into "Add a calendar by link" and presses "Add". The button reads "Adding" while the server fetches the link. The feed appears in the list under the calendar's own name ("School"), with its host and "Updated just now" under it. Its classes show on the calendar in the next colour of the tag palette, each block marked with a small link icon.

## The interaction, event by event

### Starting

- **Add**: takes a link starting with `https://`, `http://`, `webcal://` or `webcals://`. A webcal link is fetched over https. The button is disabled while the field is empty.
- **Colour dots** on a feed's row: pick its colour from the tag palette.
- **Switch** on a feed's row: shows or hides its events.
- **More actions** on a feed's row: "Refresh" (only while shown), "Rename" and "Remove".
- **Click on a feed's event** on the calendar or Today: opens the event sheet read-only.

### Ending at once

- **Add with a link already added**: refused with "That calendar is already added." Two links that differ only in `webcal://` and `https://` count as the same.
- **Rename, then Escape**: the name is kept.

### Becoming extended

- **Add** waits for the server, which fetches the link once before it answers (up to 15 seconds).
- In an end-to-end encrypted workspace, or one whose encryption this device can't check yet, the first "Add" on this device first asks "Add a calendar feed?" with "Feed events aren't end-to-end encrypted: the server fetches them." Cancel adds nothing; "Add" goes on and the question is not asked again on this device for that workspace.

### While extended

"Add" is disabled until the answer arrives. The feed rows stay usable.

### Finishing

- **Add accepted**: the feed is listed with its name (the calendar's `X-WR-CALNAME`, else the link's host), its host, and the next colour in the tag palette ("blue", "teal", "green", "amber", "rose", "violet", "gray" in turn). Its events from 14 days back to 180 days ahead are on the calendar at once.
- **Add refused**: the error shows under the field, the link stays in it, and the error stays until the field changes. The messages are "Paste a calendar link that starts with https:// or webcal://.", "That link isn't a calendar file. Use the calendar's ICS or webcal link, and for a private calendar its secret address." (an HTML sign-in page, an empty answer, anything without `BEGIN:VCALENDAR`), "The calendar refused the link. Check that it is the full private or public address." (401, 403), "The calendar is no longer at that link." (404, 410), "The calendar answered with an error (<status>).", "The calendar file is larger than 5 MB.", "The calendar link redirects too many times." and "The calendar could not be reached." The link never appears in a message.
- **Colour or rename**: applies to every event of the feed. A name is trimmed and cut to 100 characters; an empty name is ignored.
- **Hide**: the feed's events leave the calendar, Today, the week card and the AI's view. The row's hint reads "<host>. Hidden".
- **Show again**: the server fetches the feed again before it answers.
- **Refresh**: fetches the feed now. A failure is refused with its message.
- **Remove**: the row goes at once with "Removed <name>" and "Undo". When the Undo window ends, the feed and all its events are deleted.

### The event sheet

A feed's event opens the event sheet with every field disabled, no "Add" row for more fields, no tags, links, "Delete" or repeat options, and "Close" in place of "Save". Above the fields it reads "From <feed name>. Read-only: it changes only in that calendar." Its block cannot be dragged or resized.

## Keeping feeds up to date

The server checks each shown feed every 15 minutes, sending the `ETag` and `Last-Modified` it was last given. After three failures in a row it checks once an hour, and the feed's row shows the last error in place of "Updated …". The next success clears it. Once a day it fetches the whole calendar even when the feed says nothing changed, so the 14-day and 180-day window moves along.

A feed's events replace the previous fetch's: an event removed from the feed goes, a changed one changes, and one that did not change keeps its id, so an open sheet stays on the same event.

### What is read from a feed

- `VEVENT`s with `DTSTART`, and `DTEND` or `DURATION`. An all-day event without an end lasts one day; a timed one without an end has no length.
- Times in UTC, with a `TZID` (IANA, Windows names such as "AUS Eastern Standard Time", or Rails names), or floating. Floating times and a `TZID` that names no known zone (Outlook's "Customized Time Zone") are read in the calendar's `X-WR-TIMEZONE`, else the workspace's timezone. All-day events are days in the workspace's timezone, and stay on their days when that timezone changes.
- Repeats: `RRULE` with any `FREQ`, `INTERVAL`, `COUNT`, `UNTIL` and `BY…` parts, `RDATE` and `EXDATE`. An occurrence changed in the feed (`RECURRENCE-ID`) replaces the one it changes; a cancelled one (`STATUS:CANCELLED`) is left out.
- `SUMMARY` (cut to 300 characters, "Untitled" when empty), `LOCATION`, `DESCRIPTION`, and Google's `X-GOOGLE-CONFERENCE` as the meeting link.
- Alarms and attendees are ignored. A file over 5 MB is refused; past 5,000 occurrences in the window the later ones are left out.

## Cancel and interrupt

| Interrupt | During "Add" |
|---|---|
| Escape | Cannot happen: the field has no Cancel; the request runs to its answer. |
| Click outside | The request runs to its answer. |
| Navigate away | The request runs to its answer; the list shows the feed next time. |
| Switch workspace | The server finishes the add in the workspace it was sent to. |
| Window hidden or closed | The server finishes the add if the request reached it. |
| Server unreachable | Refused with the connection message; nothing is queued, since the server must fetch the link. |
| Signed out | Refused; the sign-in screen shows. |
| Key unavailable | Cannot happen: feeds are not encrypted. |
| Changed elsewhere | The list shows the other change after the next load. |
| Deleted elsewhere | A later change to that feed is refused with "not found". |
| Input changes | Cannot happen: no pointer gesture. |

A removal still in its Undo window is sent when the settings section closes.

## Interactions with other systems

**Permissions.** Listing feeds needs `read:calendar`; adding, changing, refreshing and removing need `write:calendar` and the owner or admin role. Members see the section disabled with "Only the workspace owner and admins can change these." Every member sees the feeds' events. Any write to a feed's event, through the app, the REST API, MCP or an AI proposal, is refused with 403 "Read-only: from a calendar feed".

**Encryption.** The link is stored encrypted on the server and only its host is ever sent back. Feed events are stored plain even when the calendar is end-to-end encrypted, since the server fetches them; the first add on an encrypted workspace says so.

**Offline and sync.** Adding needs the server. A feed's fetch writes no change to the change feed, so it starts no workflow or webhook and is not pushed to Google Calendar. The calendar reads its days again on every visit and sync; Today shows new feed events after its next refresh.

**Other devices and members.** They see a new or changed feed's events the next time their calendar loads its days.

**History and undo.** Remove has Undo for its window. Colour, rename and show or hide have none.

**Containers.** Feeds belong to the workspace.

**Archived and locked state.** No interaction.

**Workspace folder.** Feed events are not written to the workspace folder.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** `events_list` returns feed events with `read_only: true` and `feed` (`id`, `name`, `colour`). `events_update` and `events_delete` on one answer "Read-only: from a calendar feed". Autoplan counts them as busy time, as it does Google events.

**Notifications and webhooks.** No interaction.

**Preferences.** The workspace timezone is the zone of floating times and of the window's days.

## Edge cases

- A link with a secret token in it (Google's private address) is stored and fetched as given; the list shows only its host.
- A redirect is followed up to 5 times, each to a public address. Private and loopback addresses are refused unless the server allows them (`AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS`).
- A hidden feed keeps no events and is not checked; showing it fetches it once.
- A feed whose fetch fails keeps the events of its last good fetch.
- A daily repeat that began years ago gives only the occurrences in the window.

## Open questions and verification

- Not yet verified against the running app.
