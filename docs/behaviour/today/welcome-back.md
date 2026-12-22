# Welcome back

## Summary

When the member comes back after time away, Today's Timeline tab shows one card above the timeline: what others changed while they were away, one line per writer, then the notifications that were held back and the changes that wait for one of their devices, then "Needs you N" with Open. The card can be collapsed or dismissed. It shows nothing until the member has been away once, and nothing when there is nothing to list.

"Away" has one definition, `presence::away_since()` ([presence](../shell/presence.md)): the last use of a device before the member's latest break that lasted their idle time or reached outside work hours.

## The simple case

The member stops at 22:40 and opens the app at 07:40. Overnight, the Link gardener agent updated 11 notes, the Lecture recap workflow updated the note "COMP2310", quiet hours held 3 notifications and a workflow left 2 changes to encrypted notes for a device to save. The card reads:

- "Since yesterday 22:40" in grey, with a collapse button beside it and Dismiss on the right. The card has no border or background, and names no length of time away: `away_since` stays set after the member is back, and the moment they came back isn't stored.
- A violet dot, "Link gardener updated 11 notes", and Activity.
- A teal dot, "Lecture recap updated note COMP2310", and Open.
- A grey dot, "Quiet hours held 3 notifications".
- A grey dot, "Waiting for a device: 2 changes to encrypted notes".
- Under a hairline, **Needs you 4** and Open, which switches to the Needs you tab.

## Where the lines come from

| Line | Source |
| --- | --- |
| Since | `away_since` from `GET /presence/away`, in the workspace's zone. On an earlier day, the day goes before the time: "Since yesterday 22:40". |
| Daily brief line | `brief` from `GET /presence/away`, the first line under "Since": with AI on, the first line of the reply of the member's Daily brief agent's newest finished run since `away_since`, at most 200 characters. The agent runs when the member comes back ([standing agents](../agents/standing.md)). Without that agent, a run since then, or AI, there is no line. The line alone is enough to show the card. |
| One line per writer | `GET /activity?away=1&limit=200`: others' receipts since `away_since`, grouped by writer (kind and name), newest writer first. The words come from Activity's receipt line, for all of that writer's receipts at once. |
| Held notifications | `held` from `GET /presence/away`, by reason, in this order: quiet hours, digest, focus, meetings, past the interruption limit. Held and since released both count. |
| Waiting for a device | `waiting_for_device` from `GET /presence/away`: changes the member's workflows saved to end-to-end encrypted notes that no device has saved yet. |
| Slipped tasks | A grey dot, "4 tasks slipped", and Replan, which opens [Replan](../tasks/autoplan.md#replan). The count is the member's open tasks that Replan would plan again, counted on the device. The line alone is enough to show the card. Replan is disabled offline. |
| Needs you | The same count as the Needs you tab. |

Each writer line has one action:

- **Undo**, when the writer made one receipt and Activity could undo it.
- **Open**, when the line names a single record that is still there.
- **Activity** otherwise, which opens Activity with "While you were away" on (`#/activity/away`).

At most 5 writer lines show. With more writers, or more than 200 receipts, a grey "More changes" line links to Activity.

## When the answer comes late

The timeline never waits for the card. When the app starts on Today, it asks for the card's two answers together with the first sync. If both answers are there when the timeline is first drawn, the card is drawn with it.

A card that comes later doesn't push the timeline down. Its "Since yesterday 22:40" shows as a line with a chevron at the right of the Timeline and Needs you tabs. A press opens the whole card in its place above the timeline, also on a phone, and the line goes. [Work in progress](working-now.md) that comes late shares the line: "Since yesterday 22:40, AI working". One press opens both.

Where the words don't fit, their end is cut, and a tooltip has them all. With under 136 px beside the tabs, only the chevron shows, with the words as its label and tooltip.

A screen reader announces the words once when the line comes. A press moves the focus to the card it opened, the welcome-back card first. When the line goes by itself while it has the focus, the focus moves to the Timeline tab.

The device keeps the last answer for 5 minutes, so that Today draws the card at once when the member opens it again.

The Needs you line shows only if something needed the member when the card was drawn. Later ones show on the Needs you tab.

## Collapse

The collapse button keeps the card collapsed on this device for this time away. The next time away (a new `away_since`) opens it again. Collapsed, the card shows only the "Since" line with its totals: "Since 07:26 · 6 changes · 3 held". Changes count the writers' changes and those waiting for a device; held counts the held notifications.

In a window narrower than 600 px the card starts collapsed for each time away, so the Now card stays on the first screen. Opening it there is kept the same way.

## Dismiss

Dismiss removes the card on this device for this time away. The next time away shows it again. Activity's "While you were away" still lists the changes.

## Edge cases

- **Never away:** `away_since` is null, so the card isn't shown.
- **Nothing to list:** no receipts, holds or waiting changes, so the card isn't shown. Needs you alone doesn't show it, because the Needs you tab already carries the count.
- **The card stays** for as long as `away_since` stays the same, so it can show all day until it is dismissed.
- **A read fails** (offline, a server error): the card isn't shown, or stays as it was when an answer from the last 5 minutes drew it. Activity still has everything.
- **The app preview on the public site** draws Today with a fixed clock and no server, so it shows no card.
- **Past the interruption limit:** the interruption budget doesn't hold a notification; it marks it `quiet`, so devices don't pop it up. Those are counted under "Past the interruption limit".
- **AI off:** the card is the plain list above, with no Daily brief line. No other line needs AI.

## Not built

- On phones the plan calls for a system notification instead of the card. The phone shows the same card.
