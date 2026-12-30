# About a record

## Summary

`about` answers what is connected to one record: the notes, tasks, events, projects, routines and extension records that link it, and those it links. One query serves the `about` tool of the assistant, workflows and MCP clients, the "Links here" and "Linked from" lists in the app (`GET /about`), the "Related" list, and the connections in a run's first message. It goes one step from the record and uses only stored links, with no model involved.

## The simple case

The member asks the assistant "What is planned with Lee Park?". The model calls `about` with `{"record": "Lee Park"}` and is given:

```json
{
  "record": { "kind": "people/people", "id": "…", "title": "Lee Park", "date": "2026-11-20" },
  "connections": [
    { "kind": "note", "id": "…", "title": "Trip", "date": "2026-11-18", "how": "links to it", "passage": "Ask Lee Park about the ferry." },
    { "kind": "event", "id": "…", "title": "Lunch", "date": "2026-11-27", "how": "links to it" },
    { "kind": "people/gifts", "id": "…", "title": "Loose leaf tea", "date": "2026-11-02", "how": "links to it in person_id" }
  ]
}
```

## The interaction, event by event

### Starting

`record` is a reference as notes store it (`people/<id>`, `aquamarine/note-<id>`), a short form (`note:<id>`, `task:<id>`, `event:<id>`, `project:<id>`, `routine:<id>`), or a name.

A name is compared with titles, with notes' aliases, with projects' other names and with the title field of extension records. An exact match comes before a name that only contains the words, and a project's own name before the same words as another project's other name. When several records fit, or the name is only part of a word in the title ("Ann" in "Planning"), the answer has `candidates`, at most 10, and no connections; `more` counts the others.

### Finishing

Connections come from:

- the links in notes, and the references that notes, tasks and events store;
- a project's note and tasks, a task's note, and the notes of a routine's steps;
- a task's [Blocked by](../tasks/task-editor.md#blocked-by), its parent and its [subtasks](../tasks/subtasks.md), from either task;
- the fields of extension records whose collection says in its schema that they link a record.

Each has its kind, id, title, date and `how` it is connected. A task has its `status`. A task or event that repeats has `repeats`, and its next day as `date`. A note that links the record also has the passage around the link.

Of each kind, what is coming up is first, nearest first. Then come open tasks without a day, and then the rest, newest first: done and overdue tasks, past events and records without a day ahead. There are at most 20 of each kind (200 in the app's lists), and `more` counts the others by kind. When a task has more connected tasks than that, those that are only its subtasks take at most half the places, or as many as the other tasks leave. The tasks that block it take places before the other tasks that are not only its subtasks, such as those it blocks. The order stays the same.

### A run's first message

A run that starts from one record is told that record's connections under `connections` in its context: titles only, 5 of each kind, with the count of the others. It starts from the open note, the only record selected, the task handed to it, or the only record whose change started it. If the connections can't be read within 2 seconds, the run starts without them.

### Facts

The answer of the tool and of `GET /about` also has `facts`: what is known about the record itself. The lists in the app and a run's first message don't have them. Each fact has a `relation`, a `value` of at most 200 characters, and its `source`. `from` is there when the date is known.

```json
{ "relation": "works_at", "value": "Harbour Books", "source": { "kind": "people/people", "id": "…", "title": "Lee Park" } }
```

They come from the record's own fields, and from lines in notes ([facts](facts.md)). One from a note always has `unsure`, the line as `quote` and its day as `said_on`, and the assistant gives it as "a note from 20 December says". The fields are:

| Record | Fields |
|---|---|
| Person | Company, job, birthday, how close you are and since when, up to 10 other dates, life events |
| Organisation or place | Category, address, what it is part of |
| Project | Other names |

At most 20 facts come first, those of the record before those of the notes. Lines that disagree are all given, the newest first. A fact that a member marked ["Not right"](facts.md#the-list) is left out. Then come at most 10 that have ended and life events.

A fact that an older line states has `maybe_outdated` when a newer line says that something changed which it may depend on: after "I moved to Hobart on 20 December", "My gym is the one in Newtown" from May has

```json
{ "maybe_outdated": { "since": "2026-12-20", "because": "lives in Hobart" } }
```

The assistant is told not to rely on such a fact, to say when it was written, and to change nothing because of it. Which facts have it is in [facts](facts.md#possibly-out-of-date). The app doesn't show it.

Two facts that a model found, and that it says can't both be true, each have `disagrees_with`, such as `["lives in Sydney"]`, when no dates tell which holds ([facts](facts.md#with-a-model)). The app doesn't show that either.

With `me` as the record, the answer has what the caller wrote about themselves, and no connections. It has no facts in a workspace that has or had a second member. No field is copied: one that is changed answers with its new value, and the old value isn't kept. Contact details, debts and food are never facts.

## Modifiers

| Variant | Effect |
|---|---|
| Caller lacks a kind's scope | Records of that kind are neither listed, counted nor offered as candidates. |
| Record out of scope, deleted or unknown | "Not found", the same answer for each. |
| Extension the caller turned off | Its records are left out, for that member only. |
| Archived note, project or routine | Left out of the connections. |
| End-to-end encrypted notes, events or collections | Left out, and their kinds are named in `encrypted`. The app adds those that this device can open. |
| Record that a public form filled in, or that is end-to-end encrypted | Its fields give no facts, and an encrypted one has none at all. |
| A clip, or a record that a public form filled in | The row has `untrusted: true`, and the run counts as having read outside text. |
| A task or an event whose text a connected service or a calendar feed wrote | The run counts as having read outside text, as with [any other read](proposed-actions.md). The row looks like any other. |

## Interactions with other systems

**Permissions.** The tool and `GET /about` need any `read:` scope. Each kind needs its own.

**Encryption.** The server never gets the names or links of end-to-end encrypted records. Records that are encrypted only at rest are opened for the answer. When a collection is encrypted later, runs that were given its records by `about` lose their transcript and reply. Runs that were only told of them in the first message lose the transcript and keep the reply. A run in progress is cleared when it ends.

**Offline and sync.** Offline, the app's lists show what this device can find.

**AI and MCP.** `search` finds words and `about` finds links. The logic is in `src/routes/about.rs`.

## Edge cases

- A record that links itself is not listed among its own connections.
- A task connected in two ways is one row, with both reasons in `how`: "is a subtask of it; is blocked by it".
- The app's lists leave out a task's blockers, the tasks it blocks, its parent and its subtasks.
- An extension record that has no page of its own, such as a gift, has `of`: the record it belongs to.
- An answer too long for a model loses its earlier facts first, then the last rows of its largest kinds, which `more` counts, and then the other facts.
- A record that is called "Me" is found by its id only.
- What a place is part of is a fact only while that organisation can be read.

## Open questions and verification

- Contract cases: `crates/aquamarine-contract/tests/cases/about.rs`.
- Questions that `search` misses, and the time over 10,000 records: `about_finds_the_connections_that_search_misses` in `src/routes/ai/workspace/search_quality.rs`.
