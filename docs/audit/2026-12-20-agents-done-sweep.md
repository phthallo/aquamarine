# Proactive agents: Done sweep (WP 7.10)

This sweep checks the Done list of the proactive agents plan (G9–G38, API and MCP) against `main` at `1dbf57e64` on 2026-12-20. Each row names its evidence: a contract case, a vitest file, a database query after a seeded night, or a screenshot from `clients/app/script/drive.mjs`. Contract cases ran alone against a server built from this branch, in database `aquamarine_contract_710`. The drive runs used their own drive-server (port 3991, database `aquamarine_drive_710`) seeded with `seed --agents-night --long`.

G39 (Study, Dev and Studio packs) is still being built on `wp/7.9`. It gets added to the sweep when it lands. Study landed on main in `1dbf57e64` and has not been swept yet.

## Done list

| # | Item | Result | Evidence | Fix commit |
| --- | --- | --- | --- | --- |
| 1a | One brief and at most 3 notifications after a night with all agents on | Notifications pass for the agents the seed adds; brief not checked | After `seed --agents-night`, 5 notifications were listed, and 3 of them interrupted (`interruptions` rows). The other 2 were held by the budget (`data: {"quiet": true}`). The brief was not shot, because the seed leaves the member present (see "Left for the next pass" 3). The seed adds 4 agents and the Reviewer, not every pack, and `drive.mjs` has no `--heavy`, so `--long` was used instead. | — |
| 1b | No text moves while a note is focused or scrolled | Pass on the server; the client half not checked | `marks/an-open-note-holds-an-agents-write`, `marks/a-note-changed-while-held-gets-a-proposal`, `marks/a-later-step-waits-for-an-open-note` (edit etiquette holds the write while the note is open, and a changed note gets a proposal). Nothing here checks in a browser that a write lands below the viewport while the member scrolls. | — |
| 1c | Every change reachable from a mark, the changes button or Activity, with Undo | Pass in tests, not on the seeded night | `note_marks.test.tsx` covers Undo from the list and Undo all. `marks/an-open-note-holds-an-agents-write` checks the mark, then Activity. `ai/actions` covers Undo. | — |
| 1d | Nothing inline in a note at rest | Not shown on screen | `change_marks.test.ts` places marks only on blocks. The night seed changes tasks only, so no note shot shows marks. See follow-up 1. | — |
| 2 | Marks clear once seen; History shows them after | Pass | `marks/an-open-note-holds-an-agents-write` now also checks that Activity still lists the seen change. | 08997afa1 |
| 3 | AI off: rule passes run and nothing reaches a provider | Pass | New case `agents-done/ai-off-rule-passes-run-and-call-no-model`. A provider stays selected, and its stub answers every model request with 500. G16 exact links, G20 homes, the G22 rule part, G25 close-out and G30 diffs each do their work. The stub sees only the watched page's GET. Negative control: one instructions run with AI on fails the case at "a request reached the provider". | 08997afa1 |
| 4 | Sealed workspace: no plaintext on the server; waiting agents in the brief | Partial | `sealed/` (16 cases), `people-pages/sealed-skipped` and `notes-agents/a-homeless-note-gets-a-folder-and-links` (counts sealed notes it skipped). The brief shows changes waiting for a device (`waiting_for_device`). It does not show agents that skipped or waited on sealed notes: Page watchers and the Reading digest end "done" with the reply "Waiting: notes are end-to-end encrypted…", and the notes rule passes say "N encrypted notes skipped" only in the run's reply. See owner note 1. | — |
| 5 | Screens match the designs at 390, 768, 1280, 1/2 and 1/3 tiles, light, dark, a preset and e-ink; screen readers read marks and the changes button | Partial | Needs you at 1280 and 390, and Agents at 1280, match `g-needs-you` and `g-agents` in structure (shots kept in the sweep's scratch folder, not committed): agent groups with dot and name, "+1 more", "Reviewer held back 1 Show", tier control, week numbers and cost. Tiles, dark, preset and e-ink were not shot in this pass. The changes button's name is tested ("2 unseen changes", `note_marks.test.tsx`). Each margin mark is a button named "<writer>: <change>" (`note_marks.tsx` `label`), but no test checks that name, and blocks carry no `aria-describedby` to their mark as the plan asks. See follow-up 2. | — |
| 6 | Cost per agent visible; a capped agent stops and says so in Needs you | Pass after fix | The Agents screen shows tokens per agent ("No tokens" with the stand-in model), and money once prices are set. A run stopped by the monthly token limit or the daily run limit only sent one notification. Needs you now lists it as "<name> stopped at your AI limit" with the limit's message, Limits and Runs, and counts it until a run goes ahead: `agents-done/a-capped-agent-says-so-in-needs-you` (fails with the fix removed), `needs_you.test.tsx` (fails with the fix removed). | 2d49153ba |

| 7 | API and MCP: `GET /agents`, tiers, ask in place, `agents_list`, `ask_agent` | Pass | `agents/` (25 cases, including `agents/tiers`, `agents/ask-in-place` and `agents/asked-from-outside`, which calls `agents_list` and `ask_agent`), rerun after the rebase onto `1dbf57e64` with `agents-done/`, `live/` and `marks/`. | — |

## Follow-ups folded in

| Item | Result | Evidence | Fix commit |
| --- | --- | --- | --- |
| `ASKABLE` names the Reviewer and Self-tuning by slug | Fixed | Packs now say `"askable": false` in the pack file and its index line. The server builds `ASKABLE` from the built-in index (`agents::unaskable_slugs`). `agents/` (25 cases) passes. Negative control: without the Reviewer's flag, `agents/ask-in-place` fails at `/askable is true`. | b88d72ae9 |
| `live/run-text-for-its-member-with-ai-on` fails when run alone | Fixed (real) | It failed on every freshly started server, with `missed: {}`. The first stream waited for the listener, which then sent `missed` to a stream that had not yet said `ready`. The listener now sends `missed` before it marks itself up, and a stream resubscribes before `ready`. The case alone on a fresh server failed before and passes after (twice). The `live/` group passes. | 437f024a3 |
| Needs you counts sets, not rows | Kept as sets, doc fixed | The count is of decisions. A change set is one decision (Accept all, Dismiss all), so two people from one People pages run read "Needs you 1", the same as the doc's "Add 2 tasks" example. Counting rows would turn one 10-link set into "10". `needs-you.md` contradicted itself ("not of cards") and now says this. | 08747cd0a |

## For the owner

1. **Sealed: agents waiting on a device are not in the brief.** A run that skipped or waited on sealed notes records that only in its reply text. Showing "Waiting for a device: Page watchers, Reading digest" in the welcome-back card needs a run to record that it waited (a run status or a context flag), rather than the brief matching reply text. That is a design choice, so it was not built.
2. **Capped card per workflow.** A member-wide limit stops every AI workflow, so with many agents on, Needs you gets one card for each. Grouping them into one card ("AI limit reached: Merge finder and 4 more") would need a mockup.
3. **Count badges in the icon column.** Today ("4") and the bell ("6", filled red on phones) carry count badges, against the "no count badges" rule. This predates phase 7.
4. **A capped card can stay after the limit resets.** The card goes when the workflow's next run goes ahead. A weekly workflow stopped by the daily run limit keeps its card and count until next week. Bounding it to today (run limit) or this month (token limit) needs the workspace's clock in `needs.rs`. The card in `2d49153ba` was tested in vitest and the contract case but never rendered in a browser, and it has no mockup. It is its own commit, so it can be held.
5. **Change lines without values.** A merged set lists "Change task “Venue walkthrough”: due on" twice, once for each agent, with no date, so the two lines read the same.

## Left for the next pass

1. **Note marks on screen.** Extend `seed --agents-night` with a notes agent writing to a note (for example the Link gardener on "Spring hackathon"). Then shoot `g-note-marks`, `g-tile` (1/3 tile with the sheet) and `g-phone`, at rest and with a block hovered.
2. **Screen reader names.** Add a test for a margin mark's name, and add `aria-describedby` from a block to its mark. The block is ProseMirror DOM, so set it through a decoration.
3. **Screens matrix.** Shoot dark (`AQUAMARINE_DRIVE_SCHEME=dark`), a style preset, e-ink (`eink` step), and 1/2 and 1/3 tiles of Needs you, Agents and Today with the welcome-back card (the member away: `member_presence.last_seen_at` hours back).
4. **All packs on.** Make the seed install every `index.json` pack through `POST /settings/agents` with its slug, to check the brief and the budget with all agents.
5. **G39:** Study is on main and not swept yet; Dev and Studio come once 7.9 lands.
6. **Capped card on screen:** seed, set `workflow_token_cap`, and shoot the card at 1280 and 390.
