# Research agents

## Summary

Five standing agents in `community/agents/research/` look things up for the member. Each one is a workflow added from the "Ready-made" tab, on the level its file names. They write only into notes: a draft under a question, a section in an event's note, a note per watched site, a proposed outline and tasks, and a weekly digest. What a web page says is outside text: it is cleaned, labelled, and never treated as instructions.

| Agent | Starts | Tier | Needs AI |
|---|---|---|---|
| Question queue | Daily at 02:00, and when the member goes away | Ask | Yes |
| Pre-reading | 60 minutes before an event that has a link | Auto | Yes |
| Page watchers | Every hour; each page is read at most every 6 hours, daily by default | Auto | No |
| Kickoff | A note tagged `project` made or changed by a person, or a project made in the app | Ask | Yes |
| Reading digest | Sundays at 18:00 | Auto | No |

## Question queue

A line in a note that starts with `?` or "look up" (after any list or checkbox marker, outside code blocks) is a question. Each night the agent:

1. Lists up to 10 questions from plain notes changed since its last run that ended well, or in the last 7 days for the first one (`notes_questions`). With more than 10, the next run lists again. A question that it found no answer to comes back, for a week after its note last changed, when that note changes or when another note, task, event or record changes that has one of its telling words. A question with a draft callout under it, one drafted or discarded before, or one whose draft waits for review is left out.
2. Looks each one up on the web.
3. Puts the answer under the question as a draft callout (`notes_draft_answer`):

```markdown
? when do tomatoes ripen

> [!draft|q-3f2a9c0d1e4b5a67] Late summer, about 60 days after planting
> Warm nights speed it up.
>
> Sources: <https://example.com/tomatoes>
```

`q-` and 16 hex digits name the question: the start of the SHA-256 of its line. Every character in the answer that could link, tag, embed or format is escaped, and only https sources are kept, at most 5.

The editor shows the callout as a draft card: "Draft", the first line, Keep and Discard. Opening it shows the rest and the sources. Keep turns the callout into plain text under the question. Discard removes it and sends `POST /agent_questions/discard`, so the question is never asked again.

Where notes are end-to-end encrypted the server can't read them: `notes_questions` answers that it waits, and nothing is looked up.

## Pre-reading

The workflow starts 60 minutes before each event whose meeting link is set or whose description holds a web address (the `event_has_link` condition). The AI reads the linked page, leaves out video-call links, and appends a "Pre-reading" section of at most 5 lines and a "Source:" line to the event's note. `event_has_link` is never true of an end-to-end encrypted event, and saving it is refused where events are encrypted, so the agent waits there.

## Page watchers

"Watch page" in the record menu of a clipped note (a note whose frontmatter `source:` is an https address) adds the page to the member's watches, with Undo; on a watched clip the item is "Stop watching". The item is in the note's ⋯ menu, its row menu in the sidebar and the Notes list, and the record menu (an AI answer's reference chip or a canvas note card). A row menu opened on a note listed without its body loads the body, and the item shows once it arrives.

- `GET /web/watches` lists them with `id`, `url`, `site`, `page_id`, `every_hours`, `checked_at`, `changed_at`, `failures` and `failing`.
- `POST /web/watches {url, every_hours?}` answers 201, or 200 with the watch already there. Only https pages: "Only https pages can be watched". `every_hours` is at least 6 ("A page is read at most every 6 hours"). At most 50 a member: "You can watch at most 50 pages".
- `DELETE /web/watches/:id` answers 204, 404 for another member's watch.

The hourly `notes_check_watches` step reads up to 3 due pages through the same reader as `POST /web/read` (https only, no private address, at most 1 MB in 10 seconds). The first read only keeps the text. A later read with different text appends a section to the note named after the site in the top-level "Watching" folder: the time, a link to the page, then "Added:" and "Removed:" lines, at most 20 of each. A read with the same text writes nothing.

A failed read keeps the page as it was and counts towards `failures`; a good read sets it back to 0. From 3 failures in a row, Needs you shows one line, "Can't read <site> to check it for changes", with Stop watching. The step needs no AI and runs with AI off. It waits while notes are encrypted.

## Kickoff

When a person makes a note tagged `project`, or adds the tag to a note, the AI reads it (the `tag {tag: "project", added: true}` condition: a later edit that adds no tag starts nothing) and stops if it already has a "Kickoff" heading. Otherwise it appends a "Kickoff" section with an outline of at most 6 headings and links to up to 5 earlier notes on the subject, and proposes 3 to 5 starter tasks. 

A project that a member makes in the app starts it too (a change start on `Project`, `created`). The AI writes the same section into the project's own note and makes the tasks in the project. A project with no note gets only the tasks. A project made by an import, a sync, the AI, an extension or a client with a token starts nothing.

Making a project and tagging its note starts one run, whichever comes first: the workflow is not started for a project whose note it ran for, or for the note of a project it ran for (`once_a_project` in `routes/workflows.rs`). The form shows this start as "A project" when Kickoff is edited; its menu doesn't offer it for other workflows.

On Ask every change waits for the member. An installed Kickoff whose instructions its owner had not changed got the new start with the update; one with changed instructions stays as it was.

## Reading digest

`notes_reading_digest` takes the notes made in the last 7 days in the top-level "Saved" folder and writes them, as `[[title]]` links, under the name of the project each one names (its name or keyword, as whole words, in the clip's title or text), then the rest under "Other reading". The note is "Week of <Monday>" in the top-level "Reading digests" folder; a second run in the same week adds the clips that are not in it yet and leaves the rest of the note as it is. A week with no clips writes nothing. It needs no AI and waits while notes are encrypted.
