# Presence

## Summary

Presence is a member's state in a workspace: active, idle, away, asleep, in focus or in a meeting. The API values are `active`, `idle`, `away`, `asleep`, `in_focus` and `in_meeting`. The server works it out when something asks for it, from the member's last use of a device, their running focus session, the workspace's calendar, and their work hours and quiet hours. The server stores when the member last used a device, their last use before their latest time away (see "Time away" below), and the screen of their latest report (see [context now](../ai/context-now.md)).

Presence has almost no screen of its own. The one setting is "Away after" in Settings, "Notifications". The app reports use in the background, and `GET /api/v1/presence` answers a member's own state. No route lists other members yet. The `context_now` tool calls the same function, and so do workflows that start when the owner comes back, goes away, falls asleep, or starts or ends a focus session (see "Presence starts" in [workflows](../workflows.md)).

Presence works the same with AI off, and in an encrypted workspace, because no note content is involved.

## The simple case

A member opens the app in the morning and clicks around. About a minute later the server has their last-use time and `GET /api/v1/presence` answers `active`. They stop for 20 minutes during work hours: the answer is `idle`. They start a focus session: `in_focus`. At 22:00 their quiet hours begin and the answer is `asleep`. On a Saturday with no use, the answer is `away`.

The member sees none of this on screen. The only visible part is the "Away after" row.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Away: no device use yet
    Away --> Active: device used (commit)
    Active --> Idle: 5 min without use, inside work hours
    Active --> Asleep: quiet hours begin
    Idle --> Active: device used
    Idle --> Away: idle time passes, or work hours end
    Active --> InFocus: focus session runs
    Active --> InMeeting: timed event is on
    InFocus --> Active: session finishes or passes its planned end
    InMeeting --> Active: event ends
```

The diagram is a summary. The order of the rules below decides the state.

### Starting

The app listens for a pointer press or a key press. The next regular sync after a press adds `active=1` to its first page of `GET /api/v1/changes?since=…`, at most once a minute, with `screen` and `record` for the active tab (see [context now](../ai/context-now.md)). The server then writes the member's last-use time. It skips the write when the stored time is less than a minute old. The app sends no extra request and has no timer of its own. The sync runs every 5 seconds while the window is focused and the live stream is down, and every 30 seconds otherwise. The stored time therefore lags real use by up to about 90 seconds.

Only the app's own signed-in sessions count: the web, desktop and Android apps. Tokens made in Settings, "Devices", OAuth and MCP clients, runners and extensions that send `active=1` are ignored.

### Ending at once

Cannot happen. Presence has no interaction to end.

### Becoming extended

Not applicable. Presence is worked out when asked and is never switched on or off.

### While extended

When something asks, the server picks the first rule that applies:

1. **In focus.** The member has a running focus session: not finished and before its planned end. Auto-extend moves the end. A session started before presence existed has no member and counts for every member.
2. **In a meeting.** A timed calendar event of the workspace is on now, and the member used a device within their idle time. All-day events do not count. Events have no attendees, so an event counts for every member who is around.
3. **Active.** The member used a device in the last 5 minutes.
4. **Asleep.** The time now, in the workspace's time zone, falls between the member's quiet hours "From" and "Until" times. The default is 22:00 to 07:00. The times are read whether or not quiet hours are switched on. An end before the start means the next day's. Equal times mean no night.
5. **Idle.** The time is inside work hours (the workspace's work days, "Work starts" to "Work ends", in the workspace's time zone) and the member used a device within their idle time.
6. **Away.** Everything else, including a member who has never used a device.

The idle time is the member's "Away after" setting: a number from 10 to 720 minutes, default 120 (2 hours). Its hint reads "Without using any of your devices, in work hours." Each member sets their own, stored with their membership preferences as `idle_minutes`. A value outside the range is refused with "must be in 10..720".

### Finishing

`GET /api/v1/presence` (token scope `read:workspace`) answers `{state, last_seen_at, idle_minutes, away_since}` for the signed-in member. `last_seen_at` is null before the first use. Nothing is cached: each call works out the state again.

### Time away

A break in use counts as time away when presence turned away or asleep during it: the break lasted the idle time, or part of it fell outside work hours, where 5 minutes are enough. A 20-minute coffee break in work hours is not time away. A 10-minute break at 18:00 is. When use starts again after time away, the server keeps the last use before the break as `away_seen_at`.

`away_since` is since when the member was away. While they are away, it is their last use. While they are back, it is the last use before their latest time away. It is null before the first use, and for a member who has not been away since they first used a device.

This is the one definition of "while you were away". The Activity filter "While you were away", `context_now`'s `missed.since`, and the `since` that a presence start gives its run all use it.

When a member leaves the workspace, their last-use row is deleted with the membership.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Web, desktop, Android app | Reports use with the next sync after a press. | No effect. |
| Token from Settings, "Devices", OAuth or MCP client, runner, extension | Use is not reported; `active=1` is ignored. | No effect. |
| Encrypted workspace | Same. | No effect. |
| Quiet hours switched off | The "From" and "Until" times still decide "asleep". | No effect. |
| Narrow window | Same. | No effect. |

## Cancel and interrupt

Presence has no interaction, so every row is "No effect" apart from the rows that touch sync or membership.

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect: presence has no interaction. | No effect. |
| Click outside | No effect: presence has no interaction. | No effect. |
| Navigate away | No effect: presence has no interaction. | No effect. |
| Switch workspace | No effect. Each workspace keeps its own last-use time per member. | Same. |
| Window hidden or closed | No effect. Reporting waits for the next sync after a press. | Same. The last-use time stops moving, and the state falls to idle or away as time passes. |
| Server unreachable | Use is not reported until a sync reaches the server. | Same. |
| Signed out | No effect. A signed-out device reports nothing. | Same. |
| Key unavailable | No effect: presence reads no encrypted record. | Same. |
| Changed elsewhere | No effect. Use on any of the member's devices counts. | Same. |
| Deleted elsewhere | A removed member's last-use time is deleted with the membership. | Same. |
| Input changes | No effect: presence has no interaction. | Same. |

## Interactions with other systems

**Permissions.** `GET /api/v1/presence` needs `read:workspace`. A member sees only their own presence; no route lists other members.

**Encryption.** No interaction. Presence reads times and ids, never note or event text.

**Offline and sync.** Use is reported only on a regular sync's first page ([records and sync](../foundations/records-and-sync.md)). Use is not written to the outbox.

**Other devices and members.** Use on any device of the member counts. Another member's use does not change this member's state.

**History and undo.** None.

**Containers.** The last-use time is kept per member per workspace. Work hours, quiet hours and the time zone are the workspace's own.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** An extension that sends `active=1` is ignored.

**AI and MCP.** No AI is involved. An MCP client that sends `active=1` is ignored. The `context_now` tool reads `presence::of` ([context now](../ai/context-now.md)).

**Notifications and webhooks.** None yet.

**Preferences.** "Away after" (`idle_minutes`) is a member's own. Work days, "Work starts", "Work ends" and the time zone belong to the workspace. The quiet hours "From" and "Until" times are the member's own.

## Edge cases

- Only the coarse last-use time and the screen's route word and record id are sent and kept. Nothing about which key or button was pressed, or where, leaves the device.
- Reports are at most one a minute and the server skips a write when the row is under a minute old, so `last_seen_at` can be up to about 90 seconds behind.
- A running focus session wins over everything, including a member who has not used a device for hours.
- A meeting does not make a member "in a meeting" when they are away.
- Quiet hours decide "asleep" even when the member has not switched quiet hours on.

## Open questions and verification

- **Not confirmed:** whether "asleep" should have its own times instead of the quiet hours times.
- **Not confirmed:** whether events should get attendees, so that "in a meeting" is per member.
- Kept tests, server unit tests in `crates/aquamarine-server/src/presence.rs`: `reads_use_against_the_idle_time_and_the_workday`, `focus_and_meetings_come_before_use`, `a_meeting_does_not_count_for_a_member_who_is_away`, `counts_the_workday_in_the_workspace_zone`, `starts_only_on_the_change_named` (the changes a presence start waits for).
- Kept contract cases: `presence/app-use-makes-a-member-active`, `presence/a-token-does-not-count-as-use`, `presence/focus-comes-first`, `presence/idle-minutes-is-a-members-own`.
- Kept client test: `clients/app/test/presence_heartbeat.test.ts`.

Drafted from the code on branch `wp/5.9a-presence` (`src/presence.rs`, `src/routes/presence.rs`, `store/sync.ts`).
