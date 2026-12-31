# The wait before an AI answer

Measured on 31 December 2026 at 1d66270: a release build with debug = 1, Postgres 16 and a stand-in provider on one 4-core cloud machine. The client reads `GET /live` as `clients/app/src/live.ts` does. The question is "Give me three ideas for a weekend walk." from Today, as a reply in a conversation where there is one. The code is on `claude/measure-answers` (`script/measure-answers`), not to be merged.

- Small: 3 notes, 5 tasks, 2 events. Medium: 500 notes, 1,000 tasks, 300 events, 10 extensions, 50 messages. Large: ten times medium; past the 15 community extensions, the rest are copies under other ids.
- Each cell is the median / 95th percentile in ms of 30 runs. "Start" is the first run after a server start, with Postgres left running.

| Step | Small, warm | Medium, warm | Large, warm | Small, start | Medium, start | Large, start |
|---|---|---|---|---|---|---|
| Press → request received | 0.8 / 1.3 | 0.8 / 1.0 | 0.8 / 1.0 | 0.4 / 0.9 | 0.5 / 0.5 | 0.4 / 0.5 |
| Sign-in, checks (to handler) | 1.4 / 2.2 | 1.4 / 2.2 | 1.4 / 2.8 | 1.0 / 2.5 | 1.1 / 2.6 | 1.0 / 2.6 |
| Handler → job queued | 1.0 / 1.4 | 1.3 / 2.2 | 1.3 / 2.6 | 10.2 / 10.7 | 10.8 / 11.3 | 10.8 / 11.1 |
| Commit | 0.5 / 0.7 | 0.4 / 0.6 | 0.5 / 0.7 | 0.4 / 0.5 | 0.4 / 0.6 | 0.3 / 0.5 |
| Queued → picked up | 51.5 / 52.3 | 51.5 / 52.2 | 51.5 / 52.4 | 52.0 / 53.0 | 52.2 / 53.4 | 52.0 / 53.0 |
| Picked up → ready starts | 1.1 / 1.6 | 1.0 / 1.5 | 1.0 / 1.4 | 1.9 / 2.8 | 2.1 / 2.8 | 1.8 / 2.5 |
| Ready: settings | 0.6 / 0.7 | 0.5 / 1.0 | 0.5 / 0.6 | 0.9 / 1.1 | 1.0 / 1.2 | 0.9 / 1.1 |
| Ready: provider | 0.1 / 0.1 | 0.1 / 0.1 | 0.1 / 0.1 | 0.2 / 0.3 | 0.2 / 0.3 | 0.2 / 0.3 |
| Ready: previous run | 0.2 / 0.4 | 0.4 / 0.6 | 1.0 / 1.3 | 0.7 / 0.8 | 0.9 / 1.2 | 1.7 / 1.9 |
| Prepare: workspace tools | 1.2 / 1.4 | 1.1 / 1.3 | 1.1 / 1.3 | 1.6 / 1.7 | 1.6 / 1.8 | 1.6 / 1.7 |
| Prepare: extension tools | 0.6 / 0.7 | 2.0 / 2.2 | 16.0 / 17.4 | 0.8 / 0.8 | 2.9 / 3.1 | 25.3 / 26.5 |
| Prepare: servers, search | 0.5 / 0.7 | 0.6 / 0.8 | 0.7 / 0.9 | 0.9 / 1.0 | 1.2 / 1.3 | 1.3 / 1.5 |
| Prepare: workflows, sealed reads | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Prepare: quotes | 0.0 / 0.0 | 0.4 / 0.5 | 0.5 / 0.6 | 0.0 / 0.0 | 0.7 / 0.8 | 0.8 / 0.9 |
| Prepare: outside text | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Prepare: rest | 0.4 / 0.6 | 0.4 / 0.6 | 0.6 / 0.7 | 0.7 / 0.8 | 0.7 / 0.8 | 0.9 / 1.1 |
| Ready: connections | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Ready: opening | 2.0 / 2.8 | 2.7 / 3.3 | 7.4 / 8.1 | 5.1 / 5.4 | 5.9 / 6.6 | 11.8 / 12.6 |
| Ready: system | 0.7 / 0.9 | 1.5 / 1.8 | 8.2 / 9.3 | 1.3 / 1.5 | 2.2 / 2.3 | 9.7 / 10.3 |
| Turn: before the request | 1.1 / 1.4 | 1.9 / 2.2 | 10.5 / 14.2 | 1.9 / 2.2 | 3.0 / 3.4 | 14.5 / 15.2 |
| Request: body | 0.6 / 0.8 | 1.1 / 1.5 | 6.9 / 11.3 | 0.9 / 1.0 | 1.8 / 2.1 | 11.2 / 11.7 |
| Request: agent, to text | 0.2 / 0.3 | 0.4 / 0.5 | 1.7 / 1.8 | 0.3 / 0.4 | 0.5 / 0.5 | 1.8 / 1.9 |
| Send → provider has it | 0.6 / 0.6 | 0.6 / 0.7 | 1.1 / 1.2 | 0.5 / 0.6 | 0.6 / 0.7 | 1.0 / 1.1 |
| Provider's own wait | 801.1 / 801.5 | 801.5 / 801.7 | 802.4 / 803.0 | 801.1 / 801.5 | 800.5 / 801.4 | 802.4 / 802.9 |
| First bytes → first text | 0.5 / 0.7 | 0.5 / 0.7 | 0.5 / 0.9 | 0.5 / 0.9 | 0.5 / 0.6 | 0.5 / 0.9 |
| First save | 1.0 / 1.4 | 1.0 / 1.9 | 1.0 / 1.6 | 1.3 / 1.9 | 1.3 / 2.0 | 1.3 / 1.9 |
| Save → live read | 0.3 / 0.6 | 0.3 / 0.7 | 0.3 / 0.5 | 1.3 / 1.6 | 1.1 / 1.3 | 1.1 / 1.5 |
| Live → client has word | 0.3 / 0.4 | 0.3 / 0.4 | 0.3 / 0.4 | 0.3 / 0.4 | 0.3 / 0.4 | 0.3 / 0.5 |
| **All: press to first word** | 868.4 / 871.8 | 873.9 / 877.4 | 918.4 / 928.7 | 886.4 / 888.5 | 895.1 / 897.2 | 955.3 / 960.0 |
| **Ours: all less the provider** | 67.6 / 70.3 | 73.0 / 75.9 | 115.5 / 126.7 | 85.5 / 88.0 | 94.0 / 96.1 | 153.4 / 157.5 |

If the provider takes 800 ms to its first word, our share of the wait is 8% in the small and medium workspaces and 13% in the large one (68, 73 and 116 ms), and 10%, 11% and 16% in the first run after a start.

With a note open, the connections step takes 4.7 / 5.7 ms in medium and 21.2 / 23.8 in large, and ours is 78 and 141 ms.

## The request

In bytes, small, medium and large: 62,190, 130,506 and 851,557. Of these the tools are 51,651 (64 tools), 100,872 (102) and 651,216 (558), the system prompt 10,232, 10,558 and 11,989, and the messages 224, 18,993 and 188,269.

There are three cache marks (`request_body`, `crates/aquamarine-core/src/agent.rs:88`): on the last tool, the system prompt and the last message, so all of the request can be written to the cache. What can be read back:

- The next message of the same chat: 99.5%, 99.8% and over 99.9% of its bytes, as the request before it is its exact start.
- The first message of another chat in the workspace: tools and system prompt, the same bytes in both chats. They are 99.7% of a small request, and 85% and 77% of the medium and large ones above.

## Fixes

1. **Wake the worker when the job is committed: saves 50 to 53 ms of the median in each workspace.** This is the only step over 50 ms at the median, and none is over 200 ms at the 95th percentile. The cause is a fixed wait, not a query: `enqueue` sleeps 50 ms before it wakes a worker (`crates/aquamarine-server/src/queue.rs:163`), so that the caller's transaction can commit first, which here takes 0.5 ms.
   - Smallest fix: a `wake_now()` beside `enqueue_now` (`queue.rs:169`) that calls `wake().notify_one()`, called after `tx.commit()` in `crates/aquamarine-server/src/routes/ai/runs.rs:1543`. The 50 ms wake stays for every other caller.
   - Tried on the branch, 30 warm runs each: picked up in 0.6, 0.5 and 0.5 ms, not 51.5. Ours falls to 17, 20 and 65 ms.

No other step is over the limits, so no other fix is proposed. The next largest, in the large workspace only, are the extension tools (16 ms), the work before the request (11 ms), the system prompt (8 ms), the opening (7 ms) and the request body (7 ms).

## What the numbers can't show

- How long a real provider takes, and how that grows with the request: the stand-in waits 800 ms whatever it is sent. A real one may refuse 558 tools.
- The network. Each request makes a new HTTP agent (`routes/ai/providers.rs:750`), so a real provider adds a new connection with TLS, which is not counted here.
- The app's own work before the request and drawing the word after it: the client is a script, not a browser. Without the live stream the app asks every 300 ms instead.
- A busy server. A worker runs three jobs at once (`queue.rs:32`), so a fourth waits for one to end. One warm run in the small workspace waited 133 ms to be picked up; the cause was not looked into.
- Workflows, sealed reads and outside text, which a plain chat doesn't use: their lines are near 0 because there was nothing to read. No memory note, connected service or web search was set up either.
- The 95th percentile of 30 runs rests on the slowest two.
