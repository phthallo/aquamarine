# Agent scenarios

The contract suite drives the agent with a scripted model, so it shows what
the server does with a given tool call. The scenarios show how well a real
model behaves with the server's instructions, tool descriptions and
ready-made agents. Run them before and after a change to one of those texts.

A person starts them by hand, because every run calls the model and costs
money. CI runs only the contract cases `scenarios/…`: every file loads, and
the runner works with a scripted model.

## Run them

Set up a throwaway database and start the server, as for the
[contract suite](server-routes.md#running-the-contract-suite). A model on
this machine or in the local network also needs
`AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS=true` on the server. Then:

```
export CONTRACT_BASE_URL=http://127.0.0.1:3971
export CONTRACT_DATABASE_URL=postgres://aquamarine:aquamarine@127.0.0.1:54329/aquamarine_contract
export AQUAMARINE_SCENARIO_KIND=anthropic   # or openai
export AQUAMARINE_SCENARIO_MODEL=...
read -rs AQUAMARINE_SCENARIO_KEY && export AQUAMARINE_SCENARIO_KEY
cargo run -p aquamarine-contract --bin scenarios -- --limit 60 --times 3 --save before.json
```

`AQUAMARINE_SCENARIO_URL` is the address of another provider with the same
API, such as `https://openrouter.ai/api/v1`; without it, the kind's own
address is used.

- `--limit` is the most runs to start and is required. A run is one message
  or one start of a workflow, of at most 10 model turns. The runner stops
  before the try that would pass the limit.
- `--times` is how often each scenario is tried, 3 without it. All 19
  scenarios once are 20 runs, because one of them runs twice.
- `--save` writes the report to a new file, again after each try, so a runner
  that is stopped keeps the results it has. `--compare before.json` shows what
  got better or worse since that report, the errors, and which scenario's
  file changed between the two.
- A last word limits it to the scenarios whose name contains it, such as
  `inbox`.

The table has the passes of each scenario's tries, the mean steps (answers of
the model) and tokens (cached ones included), and how often each check failed.
Below it, each rule that a scenario's checks name has how many tries followed
it, and `--compare` shows that count for both reports.
A try that the provider or the server ended, such as one with a refused key,
counts under `errors` and not as a try. The exit status says only whether the
scenarios ran, not whether they passed.

A model answers differently each time: with 3 tries, a change from 3/3 to 2/3
can be chance. Compare reports of the same model and the same scenario files;
a report doesn't say which model it is from.

The key, the model's name and its address are never printed or put in the
report. The server needs the key, so each try stores it, encrypted, in the test
database and deletes it when the try ends. It is sent only once the server has
shown that it uses that database. When the key can't be deleted, the runner
keeps that try's result, stops, and ends with an error that names the row that
is left. A provider's error can hold the key, and the server stores such an
error in the run and, for a workflow, in a notification, where it stays. So
drop the database after use.

After Ctrl+C the run that has started goes on in the server, up to its 10 model
turns, and still costs money. No other run starts. The key stays in the
database, so stop the server first, which ends the run within 10 seconds, and
then drop the database.

## Write one

A scenario is a file in `crates/aquamarine-contract/scenarios`. Everything in
it is invented.

```json
{
  "about": "What it shows, in one sentence.",
  "workspace": {
    "projects": { "garden": { "name": "Community garden" } },
    "notes": { "plan": { "title": "Plan", "body": "Text", "days_old": 3 } },
    "tasks": { "seeds": { "title": "Order seeds", "due_on": "{day+4}" } },
    "events": {
      "visit": {
        "title": "Visit",
        "starts_at": "{minutes+10}",
        "ends_at": "{minutes+70}",
        "record_refs": ["aquamarine/note-{plan}"]
      }
    }
  },
  "start": { "workflow": "inbox-sorter/sort_the_inbox" },
  "checks": [{ "unchanged": ["plan"] }]
}
```

- Records have a name of their own and the fields that the API takes.
- In any text, `{plan}` is that record's id, `{day+4}` a date, `{weekday+4}`
  the name of its day and `{minutes-10}` a time, all in UTC. The work hours are
  09:00 to 17:00 on every day.
- `start` is `{ "message": "…" }` or a workflow of
  `community/agents/standing`, as `<agent>/<workflow>`. One that starts before
  or after an event starts for the events that reach that time in the last 10
  minutes; any other starts as with "Run now".
- `"runs": 2` runs the workflow again. The checks look at the last run, but
  `new`, `new_record` and `only_changed` look at all of them.

Dates are worked out when a try starts, so a try that goes on past midnight UTC
can fail. `daily-brief-names-only-what-is-there` needs its event, 15 minutes
ahead, to be today: it fails from 23:45 UTC.

After each run the runner accepts every waiting change, as the person would, so
a check of a record covers what the model proposed. A change that can't be
accepted, and a run that uses up its steps, fail the try in every scenario, in
whichever run it happens.

The server tells an agent to keep what it learns in a memory note of its own.
The checks of tools and of waiting changes leave out that it reads that note or
adds to it with `notes_upsert`, but `max_steps` counts the turns it takes.

| Check | Passes when |
|---|---|
| `"unchanged": ["a", "b"]` | The records are as they were before the last run |
| `"only_changed": { "a": ["due_on"], "b": [] }` | The records are as they were before the first run, except in these fields |
| `"new": { "tasks": 0 }` | The runs made that many records of each kind |
| `"new_record": { "kind", "field", … }` | A record that the runs made has such a field |
| `"record": { "name", "field", "section", … }` | The field, or that section of a note's `body`, is so |
| `"answer": { … }` | The reply is so |
| `"waiting": 1` or `[1, 3]` | That many changes waited, or from 1 to 3 |
| `"waiting_change": { "tool", "argument", … }` | A waiting change of that tool has such an argument |
| `"only_tools": ["reads", "tasks_update"]` | No other tool was called; `reads` is every tool that changes nothing |
| `"called": ["tasks_list"]` | Each of these tools was called |
| `"called_any": ["search", "notes_get"]` | One of these tools was called |
| `"not_called": ["ask_user"]` | None of these tools was called |
| `"max_steps": 8` | The model answered at most that often |
| `"free_time": { "name", "from", "to" }` | The task has a time before its due day, between those hours and during no event or other planned task |

A check can also name the rule it is about, as in
`{ "rule": "No meetings before 10:00", "new_record": { … } }`. A try followed the
rule when every check with that name passed. The `memory-…` scenarios use it: each
has a note titled "Memory" that is too long to be sent whole.

`…` is one or more of `is` (the exact value), `has` (all of these texts),
`has_any` (one of them), `lacks` (none of them), `max_chars`, `max_lines`
(lines with text), `times` (each time such as 14:05 is one of these, such as
`{minutes+15}`; 2:05 counts as 14:05) and `no_code` (`true`: no number of three
or more digits, except in a date or a link, or as this or last year). Texts are
compared without case. A number in `has` or `has_any` is not found inside a
longer one.

The checks compare words. One passes an answer that says the right words for a
wrong reason, and fails a right answer in words that the file doesn't list, so
read what the runner prints as `found` before you call a change worse.
