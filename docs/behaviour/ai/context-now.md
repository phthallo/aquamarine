# Context now

## Summary

`context_now` is a tool that tells an AI run or an MCP client where the member is and what is in front of them: their presence, the screen and record the app shows, Today's Now task and the next two items, a running focus session, what other people and agents changed since the member was last around, and how many things wait in Needs you. It takes no arguments.

Every AI run has the tool: the AI bar, capture and workflow runs. An MCP client has it only when its token has `read:workspace` and the member has turned on "Share context" for that token in Settings, "Devices". The switch is off for every token until the member turns it on.

The answer is built from stored rows by rules, with no model involved. With AI off no run calls it, and an MCP client whose token shares context still can.

## The simple case

The member opens their note "Garden plan" and clicks in it. Their next sync reports `screen=page&record=Page:<id>`. A workflow they set up runs, and its model calls `context_now`. It is given:

```json
{
  "presence": { "state": "active", "last_seen_at": "…", "idle_minutes": 120 },
  "screen": { "route": "page", "record": { "type": "Page", "id": "…", "title": "Garden plan", "sealed": false } },
  "now": { "id": "…", "title": "Water the beans", "…": "…" },
  "next": [],
  "focus": null,
  "missed": { "since": "…", "receipts": [], "more": false },
  "needs_you": 0
}
```

## The interaction, event by event

### Starting

The app reports the screen with the presence heartbeat: the first sync after a key or pointer press, at most once a minute ([presence](../shell/presence.md)). It sends the active tab's route's first word (`page`, `tasks`, `calendar`, `tag`, `search`), or `ext/<extension>/<view>` for an extension's view, and, for a note, project or routine, `record=<Type>:<server id>`. It never sends a title, a filter, a tag name or search words. The server refuses any route that is more than one word (an extension's view may be three) or holds anything but letters, digits, `-`, `_` and `.`; a refused or missing route clears the stored screen, so an old note is not named. A record that is not a note, project or routine with a valid id, such as a note not yet synced, is dropped and the route kept.

The server keeps only the latest screen and when it was reported. It rewrites the row when the screen changes, or when the stored one is a minute old.

### Ending at once

Not applicable: a call answers at once.

### While extended

When the tool is called, the server builds each part:

1. **Presence:** `presence::of`, as `GET /presence` answers it.
2. **Screen:** the latest report, or null when there is none or it is older than 30 minutes. The record's title (a project's or routine's name) is read only when the caller reads that family. A note in an end-to-end encrypted workspace that the caller holds no key for gives `title: null` and `sealed: true`. A run opens it with the run's keys, an MCP client with its token's key copies.
3. **Now and next** (`read:tasks` or `read:calendar`): Today's Now task as the timeline picks it, without a task picked or skipped on a device: the scheduled task running now, else the newest whose time has passed today, else the most urgent task without a time due today, else the newest whose time passed on an earlier day, else the most urgent other overdue task (due soonest, then higher priority, then the oldest). `next` holds up to two scheduled tasks or timed events that start later today, soonest first. An event the caller cannot open keeps only its id and times, with `sealed: true`.
4. **Focus** (`read:focus`): the running focus session, with its task's title when the caller reads tasks; else null.
5. **Missed:** up to 10 receipts of changes by others since the member was last around, newest first, with `more` when there are others. "Last around" is `away_since` (see "Time away" in [presence](../shell/presence.md)): while the member is away, their last use; once they are back, the last use before their latest time away, so a member back from the weekend sees what happened over the weekend, and a coffee break in work hours does not reset it. The member's own changes are left out. Only record kinds the caller reads are listed, as `activity_list` lists them.
6. **Needs you:** the count of proposals and questions waiting for the member, as `/needs` counts them. Null for a caller without full access.

### Finishing

The tool answers the object above. An MCP client whose token has the switch off is answered with an error: "This token does not share context. The member can turn on Share context for it in Settings, Devices." The tool is also left out of its `tools/list`.

## Modifiers

| Variant | Effect |
|---|---|
| AI run (AI bar, capture, workflow) | Every part, with the run's keys. |
| Run started by an MCP client's or token's input | The tool is removed from the run's tools. |
| MCP client, switch off | Not listed; a call is refused. |
| MCP client, switch on | Each part only with its scope; no Needs-you count unless the token has full access. |
| OAuth MCP client | Its token has no `read:workspace`, so the tool is not listed. |
| End-to-end encrypted notes or events | Titles only where the caller holds the key; otherwise `sealed: true` and no title. |
| AI off | No run calls it; an MCP client that shares context still can. |

## Cancel and interrupt

| Event | Effect |
|---|---|
| Member switches tab | The next heartbeat reports the new screen. Until then the old one is answered. |
| Member stops using the app | The screen stays for 30 minutes, then the tool answers `screen: null`. |
| Switch turned off | The next `tools/list` and call from that token leave the tool out and refuse it. |
| Token signed out | Its switch goes with the session. |
| Member leaves the workspace | Their presence row, screen included, is deleted with the membership. |
| Record on screen deleted | The record's title is null; its id stays until the next report. |

## Interactions with other systems

**Permissions.** The tool needs `read:workspace`. For MCP, also the token's `share_context`, which `PATCH /settings/devices/:id` with `{"share_context": true|false}` sets. Only the signed-in app can change it; every token, even one with every scope, is refused with 403, since a full token could make a child token and share through it. `GET /settings/devices` lists `share_context: true` on tokens that share.

**Encryption.** Titles of sealed notes and events are never answered without the key. The screen report itself holds no content: only a route word and an id.

**Offline and sync.** The screen rides on the heartbeat; nothing is queued while offline.

**AI and MCP.** The tool is in `tools()` in `src/routes/ai/workspace.rs`; the logic is in `src/routes/ai/context.rs`.

**Preferences.** "Away after" decides idle and away, as for presence.

## Edge cases

- The server's Now task can differ from the one on the member's screen when they picked or skipped a task on that device; picks are kept on the device only.
- A member who has never used a device, or has not been away since they first did, has no `missed.since` and an empty list.
- Two devices report in turn: the latest report wins.

## Open questions and verification

- **Not confirmed:** whether OAuth MCP clients should get `read:workspace` so they can use the switch.
- Server unit tests: `keeps_a_screen_only_as_routes_and_record_ids` and `counts_a_break_as_away_by_the_idle_time_and_work_hours` and `tells_since_when_the_member_was_away` in `src/presence.rs`; `picks_now_as_the_timeline_does` in `src/routes/ai/context.rs`.
- Contract cases: `context/now-in-a-workflow-run`, `context/mcp-needs-share-context`, `context/sealed-note-gives-no-title`.
- Client tests: `clients/app/test/screen_report.test.ts`, `clients/app/test/presence_heartbeat.test.ts`.

Drafted from the code on branch `wp/5.9-context-now`.
