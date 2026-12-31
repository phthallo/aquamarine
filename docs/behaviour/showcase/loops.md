# Loops

## Summary

A loop is a short recorded video of the real app doing one thing, for the public site, release pages and the extension gallery. Each loop is a step file in `clients/app/script/demos/` (`*.loop`). `node script/drive.mjs loop <file>` seeds a workspace, plays the steps in headless Chromium against the drive server, keeps the parts between `start` and `end`, and writes `<name>.mp4`, `<name>.webm` and `<name>.png` (the poster). The server, the client, sync, sealing and MCP in a loop are the real ones. Only the model is a stand-in: drive.mjs answers model requests with the turns the loop gives it.

| Loop | File | Shows | Status |
| --- | --- | --- | --- |
| M3 | `m3-plan-week.loop` | The AI bar asked "Plan my hackathon week", its 7 changes accepted; the run is written back out as a demo fixture | Recorded |
| M4 | `m4-line-to-task.loop` | A `[ ] …` line typed in Today's box, its preview, then the task on tomorrow's timeline | Recorded |
| M5 | `m5-claude-code-mcp.loop` | A terminal at the right calls the workspace's MCP server as "Claude Code"; the tasks appear in the app at the left | Recorded |
| M6 | `m6-sealed-run.loop` | A sealed workspace: the lecture note open in the app, its ciphertext on the server beside it, and a workflow run on this device that adds tasks from it | Recorded |
| M7 | `m7-ink-resize.loop` | Handwriting on the floor-plan canvas staying put while the window narrows from 1280 to 390 px and back | Waits on H1 (shared handwriting); not recorded |

## The simple case

From `clients/app`, with `script/drive-server` running:

```
node script/drive.mjs loop script/demos/m4-line-to-task.loop --out /tmp/loops
```

The command seeds as the file's `@seed` line says (here `--set hackathon`), records at the file's `@size`, and prints `wrote /tmp/loops/m4-line-to-task.mp4, .webm and .png (6.8 s)`. The raw recording stays in `<name>.raw/`. A step that fails stops the loop with the step's error and a screenshot, as any drive run does, and writes no video.

## The step file

- One step per line, the same steps the command line takes. A step's last argument is the rest of the line; an earlier argument with spaces is in double quotes. `#` starts a comment.
- `@seed <options>` (seed's options, quoted where they hold spaces), `@size WxH` (1280x800 at first), `@dpr N`, `@touch`, and `@live`, which keeps the app's live stream (`/api/v1/live`) open. Without `@live` drive.mjs cuts the stream and the app fetches changes on its usual schedule. With it, steps that load a page wait for the app to draw and then 1.5 s, since the network is never idle.
- `start` and `end` mark what is kept; there may be several pairs, joined in order. The time before the first `start` (loading, sealing, opening the note) is cut. A loop with no `start` is refused.
- `poster` saves the frame shown at that moment as the PNG.
- `answers <file>` queues the stand-in model's next answers, read relative to the step file: a JSON list of turns (`{"text": …}` or `{"calls": [{"name", "arguments"}]}`), or a demo fixture, which plays as its proposals (through the demo's own `resolve`) and then its reply. Each model request takes the next turn; with none left it answers one fixed sentence. A prompt containing DRIVE-SET or DRIVE-LONG gets drive.mjs's fixed change sets and leaves the queue alone.

## Recording steps

- `slowtype <text>`: one key at a time, 50 to 140 ms apart, longer after a space or a sentence. The pauses come from a fixed seed, so a loop types the same way each time.
- `resizeto <w>x<h> <ms>`: the window changes size over `<ms>`, eased, about 30 times a second. In a `frame` the app's frame changes size on a fixed page, so the video keeps its size; otherwise the viewport does.
- `pen <x,y x,y …>`: one pen stroke through those viewport points, every 4 px, with varying pressure. It goes through Chromium's DevTools protocol as a real pen, so the canvas inks it as it would a stylus.
- `see <text>`: waits up to 60 s for the text to show, for changes that arrive by sync.
- `frame split <title>` puts the app in the left 62% of the page and a dark panel headed `<title>` in the rest; the split loops record at 1600x900, so the app gets a desktop layout of about 990 px. `frame window -` puts the app alone on a grey backdrop, to narrow it with `resizeto`. Later steps act in the app's frame. `nav <route>` moves within the app without loading it again; `open <title>` does the same for the note with that title.
- In the panel: `term <text>` types a line after `> ` as a person would; `say <text>` shows a reply line at once; `mcp <tool> <json>` calls the tool on `/mcp` with the token of the client `seed --mcp <client>` made, shows the call and its answer (a record as its title and the start of its id, anything else as its first line), and fails the loop on an error answer. `{{day}}` and `{{day+1}}` in the JSON are today's and tomorrow's dates. `cipher <title>` shows, every second, what the server returns for that note: its id, key version and ciphertext once it is sealed, its title and body before.
- `seal` seals the workspace's notes and gives this browser the key. A browser cannot make the account key or seal a collection (the server allows that only from the desktop app), so drive.mjs plays a second device named "Desktop app" with its own session (`script/demos/desktop_keys.mjs`). That device makes the account key, seals every note, and approves the browser after the browser starts pairing in Settings > Encryption, using the same key formats and signatures as the desktop app. Each drive run starts the browser with an empty profile, so its key is lost when the run ends and sealing happens in the same run as the recording, before `start`.
- A dot follows the pointer in every recorded run, smaller for a pen, since a recording shows no pointer.
- A loop runs in UTC: the browser, drive.mjs and the seeded person all use it, so no time zone notice shows and the times on screen do not depend on the machine.

## Fixtures

`fixture <path> <note> <label>` writes the newest AI run as a demo fixture in format v1 (`clients/app/src/demo/fixtures.ts`): the prompt, the reply split into paragraphs, and the proposals with records named by title and dates as day offsets from today. `<note>` is the note the demo opens first, or `-`. `tasks_create`, `tasks_update` and `events_create` are kept; any other tool, and an update of a task that no longer exists, are left out and listed. In a loop, `<path>` is relative to `--out`, so a loop never writes into the repository. The layout matches the committed fixtures, one action per line.

To re-record a demo fixture from a real model, set `AQUAMARINE_DRIVE_MODEL_KIND` (`openai` or `anthropic`), `AQUAMARINE_DRIVE_MODEL_URL`, `AQUAMARINE_DRIVE_MODEL` and `AQUAMARINE_DRIVE_MODEL_KEY` before seeding, and drop the loop's `answers` step. The key goes only to the drive server's database. Copy the written file over `clients/app/src/demo/fixtures/` by hand after reading it.

## Sealed runs (M6)

`seed --sealed` is `--ai` with the provider at `https://api.openai.com/v1`, the endpoint a browser may call itself. Every browser request to `api.openai.com` or `api.anthropic.com` is answered by the stand-in inside drive.mjs, so nothing leaves the machine. It also makes the workflow "Lecture follow-up", which runs on the device and starts only from "Run now". The browser's session is named "Laptop". With notes sealed, "Run now" on it reads the note in the browser, sends it to the model from the browser, and sends the server only the tool calls; the panel keeps showing the note as ciphertext throughout. "Run now" is in the menu of the workflow's row. When the notice "Lecture follow-up finished" shows, the loop closes it, opens the workflow and scrolls to its runs, where the run reads "On this device" and "2 changes", and ends on Lists with the two new tasks. The stand-in's reply says that the note's other two items are already tasks in the coursework set, so the run adds no duplicates. A server run cannot take part: the server's provider endpoint is the real OpenAI with a fake key.

## Claude Code over MCP (M5)

The terminal at the right is drawn by drive.mjs; nothing runs Claude Code, which would need a sign-in and would not answer the same way twice. Each tool call in it is real: it goes to the server's `/mcp` with a token named "Claude Code", so the app shows the change as that client's. The app is on Lists, where both tasks show under "Today" at any hour: Today itself folds a task without a time into a row of free time ([Today](../today/today-dashboard.md#free-time)). The loop runs with `@live`, so the app at the left gets each change from the live stream; the loop still waits for it with `see`, which also covers the app falling back to its 5-second sync. The panel shows each answer as the record's title and the start of its id, as a terminal client summarises a tool result.

## CI

`.github/workflows/loops.yml` records M3, M4, M5 and M6 one after another in one job, uploads them as the `loops` artifact, and on a published release attaches the MP4, WebM and PNG files to it. It runs on `release: published` or a dispatch, never on a push. Releases start it automatically: a release that `release.yml` publishes with the workflow's own token starts no `release` event, so `release.yml`'s last step dispatches `loops.yml` at the release's tag, and a run dispatched at a tag attaches its files to that tag's release. A run dispatched by hand from a branch only uploads the artifact. It runs the server binary directly (no podman) and points drive.mjs at the job's Postgres with `AQUAMARINE_DRIVE_PSQL=local`.

## Edge cases

- The stand-in's turns are used in order whoever asks: a loop that makes an extra model request (a suggestion, a title) shifts its answers. Loops ask the model once per `answers`.
- The server sends a reply back to the model once when it calls a waiting change done ([checked replies](../ai/ai-bar.md)). The M3 fixture's reply says "I added both", so M3 queues a second reply, `m3-plan-week.answers.json`, which is the one shown.
- A capture run on Today's box with AI on would ask the model; M4 seeds without AI so its line is read by the rule-based parser alone.
- A recording whose `start` comes after a slow step still holds that wait in its raw file; only the kept parts are encoded.
- Dates in replies are fixed text: the M3 fixture's "in 9 days" matches only when the set was seeded that day, as in the demo.

## Design choice

Three ways to show the second party in M5 and M6 were mocked:

- **A, the app in a frame beside a panel on one page (chosen).** One recording, one clock, both sides in the same frame of video, as product videos of terminal tools (Warp, Raycast) show a terminal beside the app. The app in a frame lays out as a window of that width, so it is a real half-width window, tiles and all.
- **B, two browser windows recorded separately and joined.** Two recordings drift apart, and joining them needs a second encoding pass.
- **C, an overlay drawn over the app.** Covers the app's own content and makes the app lay out at full width under it.

The pointer dot was chosen over no pointer because a click with nothing moving reads as the app changing by itself.

## Open questions and verification

- Recorded on this machine at the commit of this change: M3 (the written fixture has the seven changes of the committed `plan-hackathon-week.json`, with the second reply and no `note`), M4, M5 and M6. In M5 both tasks showed in the app within 800 ms of their MCP call, well inside the 5-second sync, so the live stream carried them. M7's steps (`frame window`, `pen`, `resizeto`) were run on the floor plan and the ink stayed on the canvas at 390 px; the loop itself is not recorded until H1.
- Not run yet: the CI workflow and release.yml's dispatch of it, the libx264 path of the MP4 encode (this machine has only libopenh264), and a fixture recorded from a real model.
- No kept test: `drive.mjs` is a development script, and the loops themselves are its check.
