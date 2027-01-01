# Extension and MCP API reference

<!-- Describes `clients/app/src/extensions/spec.json`. Maintained by hand. -->

Client API version 1. An extension declares the scopes it
needs in its manifest. Every call checks them, and a call outside them
fails with a scope error. The same scopes authorize MCP clients and
scoped REST tokens.

## Scopes

| Scope | Covers |
| --- | --- |
| `read:notes` | Read pages, their bodies, tags and links |
| `write:notes` | Change pages, their bodies, tags and links |
| `read:tasks` | Read tasks, subtasks, captures and the parser |
| `write:tasks` | Change tasks, subtasks, captures and the parser |
| `read:projects` | Read projects |
| `write:projects` | Change projects |
| `read:routines` | Read routines, their steps and runs |
| `write:routines` | Change routines, their steps and runs |
| `read:tags` | Read the workspace's tags |
| `write:tags` | Change the workspace's tags |
| `read:calendar` | Read calendar events |
| `write:calendar` | Change calendar events |
| `read:focus` | Read focus sessions |
| `write:focus` | Change focus sessions |
| `read:notifications` | Read notifications |
| `write:notifications` | Change notifications |
| `read:workspace` | Read the workspace's name, members' names, preferences, today, the week report and the change feed |
| `write:workspace` | Change the workspace's name, members' names, preferences, today, the week report and the change feed |
| `read:settings` | Read preferences, webhooks, members, invitations and connections |
| `write:settings` | Change preferences, webhooks, members, invitations and connections, and make narrower tokens |
| `write:settings:theme` | Add themes to the saved themes in Settings › Theme with `theme.save`. No server route accepts it, and `write:settings` does not stand in for it in `theme.save` |
| `read:extensions` | Read the records every extension stores, such as recipes and people |
| `write:extensions` | Change the records every extension stores, such as recipes and people |
| `read:extensions:<id>` | Read the records of extension `<id>` only, such as `read:extensions:people` |
| `write:extensions:<id>` | Change the records of extension `<id>` only |
| `publish:notes` | Publish and unpublish pages |

`<id>` follows the manifest `id` pattern. `read:extensions` covers every
`read:extensions:<id>`, and `write:extensions` every
`write:extensions:<id>`. A narrow scope never covers the broad one, so
routes that read every extension's records at once still need
`read:extensions`.

A token made before scopes existed, or minted without a list, has every
scope. Mint a scoped token with `POST /api/v1/settings/devices`
(`{ "name", "scopes": [...], "kind": "extension", "extension_id" }`). The
list must be a subset of the caller's own scopes, where a broad extension
scope covers its narrow ones. A manifest's `scopeChoices` option adds its
`scopes` to the manifest's for the extension's token and workflow runs. A scoped token is bound
to the workspace it was minted in and is refused in any other.

## Client API (`aquamarine`)

Every method is asynchronous and returns a promise. Arguments are listed
in order. Records have the shape the REST API returns.

The object also has `aquamarine.apiVersion` (a number), `aquamarine.app.version`
(the app's version) and `aquamarine.manifest` (the extension's own manifest
without `collections`).

No method saves a view. An extension offers saved views through its
manifest's `blueprints`, which the person adds themselves (see the
[guide](guide.md#12-offer-templates)).

An extension that holds `read:notes` cannot call `tasks.*`, `routines.start` or
`calendar.*` writes while notes are end-to-end encrypted. The call fails with
"notes are end-to-end encrypted, so an extension that reads them cannot use
<method>". Calendar writes work when calendar events are encrypted too. The
server refuses the same writes to a plain collection.

### `aquamarine.notes`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `notes.list({ kind })` | `read:notes` | Note[] without bodies | Every active page of the workspace, newest first. `kind: "canvas"` lists the active canvases instead; any other `kind` but `"page"`, the default, is refused. |
| `notes.get(id)` | `read:notes` | Note with body | One page, loading its body when the app has not yet. |
| `notes.words(id)` | `read:notes` | number | The page's word count, as its own footer shows it, loading its body when the app has not yet. Frontmatter, embeds and Markdown signs don't count, and a link counts by its label. |
| `notes.search(query)` | `read:notes` | Note[] | Pages whose title and synced body hold every word of the query, those that hold the whole query first. |
| `notes.mentioning(recordId)` | `read:notes` | Note[] without bodies | Notes that refer to one of the extension's records through a prefix it claims, newest first. To only show them, use `ui.mentions`, which needs no scope. |
| `notes.create({ title, body, parent_id, kind })` | `write:notes` | Note | Makes a page on the server, inside the folder `parent_id` when given. Any `parent_id` that isn't an active folder is refused with "That isn't a folder." `kind: "canvas"` makes a canvas, whose `body` is a [JSON Canvas](https://jsoncanvas.org/spec/1.0/) file (empty for a blank one); a `file` card naming a workspace file, such as the `name` `files.put` answers with `attach`, shows that image. Any other `kind` but `"page"`, the default, is refused. |
| `notes.update(id, { title, body, tag_names, parent_id })` | `write:notes` | Note | Changes a page on the server. `parent_id` moves it into that folder, refused as in `notes.create` when it isn't one, or to the top level when null. |
| `notes.archive(id)` | `write:notes` | Note | Archives a note or a canvas as the app's own Archive does: it goes to Archived, and the app shows "Archived <title>" with Undo, which restores it. Only works while one of the extension's commands or a view's `action` runs, such as the Undo of a note the extension made. A folder, a section and a published note are refused; an archived one is answered as it is. |
| `notes.systemFolder()` | `write:notes` | string | The id of the top-level folder "System", for notes the assistant or an extension keeps for itself, such as the memory note. Made when missing. `notes.list` leaves folders out, so this is how an extension finds it. |

### `aquamarine.tasks`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `tasks.list()` | `read:tasks` | Task[] | The tasks the app has synced, open ones first. |
| `tasks.get(id)` | `read:tasks` | Task | One task. |
| `tasks.create({ title, notes, due_on, scheduled_at, duration_minutes, reminder_minutes, priority, project_id, parent_id, subtasks, tags, record_id, source })` | `write:tasks` | Task | Makes a task on the server. `parent_id` makes it a subtask of that task, or of the task above it when that one is a subtask; a task that isn't in the workspace is refused. `subtasks`, a list of up to 200 titles of 1 to 300 characters, makes the task with those subtasks in that order, in one request: either all of them are made or none. It can't be sent with `parent_id`. An app older than this makes the task without them, and its answer has no `subtasks_total` above 0. `duration_minutes` is how long Autoplan blocks out for it. `reminder_minutes` sends a reminder that long before `scheduled_at`, or before work starts on `due_on` (0 to 10080). `record_id` links the task to one of the extension's own records, so the task opens it; write dates in `notes` as words, since `aquamarine.ui.date` gives markup for a view. |
| `tasks.update(id, attrs)` | `write:tasks` | Task | Changes a task on the server. `record_id: null` removes the link. If the task changed on another device after the extension last read or wrote it, `notes` are merged with its notes, so the returned task can hold other notes than the ones sent. Before you remove or change text in returned notes, read the task with `tasks.get`; without that, text that another device added comes back. |
| `tasks.complete(id)` | `write:tasks` | Task | Marks a task done. |
| `tasks.reopen(id)` | `write:tasks` | Task | Reopens a done or won't-do task. A task's `status` is `inbox`, `planned`, `done` or `wont_do`; `wont_do` is closed without being finished. |
| `tasks.delete(id)` | `write:tasks` |  | Deletes a task the extension made, with its subtasks. The server refuses any other task, and the call fails with "<extension> has no task". |

`source` is the line under the task's title, on every screen that shows the
task: `{ place, date, date_kind, url }`, each optional. The app puts the
extension's own icon before it, and a press opens the record in `record_id`.

- `place` is the record in a few words, such as the course or the person. It is
  shown as plain text on one line and cut after 120 characters. Without it the
  line has the extension's name.
- `date` is a day as `YYYY-MM-DD` or a time in ISO 8601, and `date_kind` says
  what it is: `opened`, `added`, `set`, `renews` or `last_spoke`. Without both,
  no date shows.
- `url` is the record's own web page. The task then has an arrow that opens it,
  after the person has seen the address. Only an `https` address is kept.

`tasks.update` with a `source` replaces the whole of it, and `source: null`
removes it. Send `record_id` with it. Only the extension that made the task can
change it. A source can't name a service such as Slack: those are read from the
service's own answers by the server.

### `aquamarine.calendar`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `calendar.list({ record_id })` | `read:calendar` | Event[] | The extension's own calendar events, newest first, or only those linked to `record_id`. |
| `calendar.create({ title, starts_at, ends_at, all_day, location, meeting_url, description, recurrence, record_id, tags })` | `write:calendar` | Event | Puts an event on the workspace's calendar. `recurrence` repeats it: `"daily"`, `"weekly"`, `"monthly"`, `"yearly"` (the same date every year, as for a birthday), or an RRULE such as `"FREQ=MONTHLY;INTERVAL=3"` that uses only `FREQ` (DAILY, WEEKLY, MONTHLY, YEARLY), `INTERVAL` (1 to 99), `BYDAY` (weekly only), and `UNTIL` or `COUNT`. A monthly event from the 29th to the 31st falls on the last day of shorter months. Any other rule is refused. `record_id` links it to one of the extension's records, which opens when the person clicks the event. |
| `calendar.update(id, attrs)` | `write:calendar` | Event | Changes one of the extension's events. Takes the same fields as create. |
| `calendar.delete(id)` | `write:calendar` |  | Deletes one of the extension's events. |

### `aquamarine.routines`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `routines.list()` | `read:routines` | Routine[] with steps | Every routine the app has synced. |
| `routines.get(id)` | `read:routines` | Routine | One routine with its steps. |
| `routines.start(id)` | `write:routines` | RoutineRun | Starts a run of the routine. |

### `aquamarine.reports`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `reports.time({ from, to })` | `read:focus` | { from, to, minutes, by_day, by_project, by_tag } | Time spent from `from` to `to` (dates, at most 366 days apart; the last 7 days by default): ended focus sessions, and done tasks' durations where a task had no session. Each task counts once, under its project and under each of its tags. Also needs `read:tasks`. Needs the server. |

`by_day` is `{ date, minutes }[]` with every day in the range, `by_project`
is `{ project_id, name, keyword, archived, minutes, tasks }[]` (`project_id`
is null for tasks in no project; two projects may share a name, so tell them
apart by `keyword`, which is unique, or `archived`) and `by_tag` is `{ tag, minutes }[]`, both with the most
minutes first.

### `aquamarine.tags`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `tags.list()` | `read:tags` | { name, count }[] | Tags in use on pages, tasks, events and extension records, most used first. |

### `aquamarine.workspace`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `workspace.info()` | `read:workspace` | { name, user, timezone, currency, ai_off, encrypted } | The workspace's name, the signed-in person's name, the workspace timezone, and its currency as an ISO code ("AUD"): the one of the time zone's region, else of this device's region, else "USD". `ai_off` is true while the person's Use AI is off, so a view can leave out what needs AI. `encrypted` lists the extension's own collections that are end-to-end encrypted, which a workflow run on the server cannot read. |
| `workspace.layout()` | `read:workspace` | Layout | The saved pane layout (the `layout` preference). |
| `workspace.dateFormat()` | none | string | How the workspace writes dates: `day_month` (4 Nov 2026), `month_day` (Nov 4 2026), `dmy` (04/11/2026), `mdy` (11/04/2026) or `iso` (2026-11-04). |
| `workspace.solo()` | none | boolean | Whether the signed-in person is the workspace's only member. False when the members can't be read, such as offline. |
| `workspace.view()` | `read:workspace` | { route, pageId } | What the active tab shows. |
| `workspace.open(route)` | none |  | Opens a route in the active tab, such as `today` or `page/<id>`. Only works while one of the extension's commands or a view's `action` runs, so the person started it. |

### `aquamarine.clipboard`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `clipboard.write(text)` | none |  | Copies `text`, a non-empty string, to the clipboard, and the app says "Copied". Only works right after a click, while one of the extension's commands or a view's `action` runs. A button with [`copy: text`](components.md#uioverflowmenu) does the same without an action. |

### `aquamarine.settings`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `settings.get()` | none | object | The extension's own saved settings, kept on this device for the open workspace. Fails while this device's key can't be read, as with a locked keychain, where notes are end-to-end encrypted. Damaged settings read as `{}`. |
| `settings.set(values)` | none | object | Replaces the extension's saved settings on this device for the open workspace. Signing out removes them. |

### `aquamarine.state`

Small state that follows the person to each of their devices, such as what they have already been asked. It is theirs alone: other members of the workspace have their own.

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `state.get()` | none | object | The extension's saved state for the signed-in person in the open workspace. Waits for this device's first sync, and fails when it can't sync, such as offline. |
| `state.set(values)` | none | object | Replaces that state, at most 4 KB. Where notes are end-to-end encrypted, the app encrypts it on the device with the notes' key before it leaves, and fails on a device without that key; elsewhere the server stores it as it is. Uninstalling keeps it. |

### `aquamarine.workflows`

For the workflows the manifest declares in `workflows` (see the [guide](guide.md#11-set-up-a-workflow)). `WorkflowStatus` is `{ set_up, ai_off, enabled, runs_on, due, last_run: { id, at, status, error, changed, undoable } | null, waiting }`. `set_up` is false before `ensure` set the workflow up. `ai_off` is true while the person's Use AI is off, when the workflow can't run. `changed` lists the notes the last run's saved changes made or edited, each once, as `{ note_id, created }`: ids only, never their text. `undoable` is true while one of those saved changes can still be undone (for a day). `runs_on` is where runs happen now: `server` while the person has given the server a key for it, even when the manifest says `device`. `due` is true when a device run is waiting for an open app. `waiting` counts the changes of all its runs that the person has not accepted or skipped yet.

A device run of an extension's workflow, where notes are end-to-end encrypted, is also sent the notes tagged with the extension's id, and, where People's people are encrypted and the extension's scopes reach People, each person's id, name and `close`. The run can then change those notes and people; each change waits for a device, which encrypts it (see [workflows](../behaviour/workflows.md#runs-on-a-device)).

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `workflows.ensure(id)` | none | WorkflowStatus | Sets up the workflow with this id from the manifest for the person, or resumes it when paused. Only works while one of the extension's commands or a view's `action` runs, so the person started it. Needs Use AI on. |
| `workflows.status(id)` | none | WorkflowStatus | How the person's copy of the workflow stands. |
| `workflows.pause(id)` | none | WorkflowStatus | Pauses the workflow, as its switch in Workflows does; `ensure` resumes it. Only works while one of the extension's commands or a view's `action` runs, and after `ensure` set the workflow up. |
| `workflows.run(id)` | none |  | Starts a run now, as "Run now" in Workflows does. A device workflow's run gets the notes this device decrypted since its last successful run. Only works while one of the extension's commands or a view's `action` runs, and after `ensure` set the workflow up. A paused workflow runs too. Needs Use AI on. |
| `workflows.open(id)` | none |  | Opens Workflows at the person's copy of the workflow, with its runs and their changes. Only works while one of the extension's commands or a view's `action` runs, and after `ensure` set the workflow up. |
| `workflows.undoLast(id)` | none | `{ undone, failed }` | Undoes the saved changes of the last run, newest first, as Undo in Workflows does for each. `undone` counts the ones undone; `failed` lists the ones that stayed as `{ note_id, title, reason }`, such as a note edited since the run. `title` is the note's title when this device knows it, otherwise the change's summary. Only works while one of the extension's commands or a view's `action` runs, and after `ensure` set the workflow up. |

### `aquamarine.people`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `people.closeness()` | `read:extensions:people` or `read:extensions` | `{ id, name, label }[]` | The people in People with what they are to the person, such as sister, sorted by name. Only their id, name and that label, never the rest of their record. The scope can come from a scope option. Empty while People is off on this device. |
| `people.propose(text, { id, places })` | `write:extensions:people` or `write:extensions` | `boolean` | Lists the people named in `text`, an answer to the tray row `id`, in Today's tray. There the person can add them to People with what they are to them and how they are related. `places` are place names in the answer that are not people, such as the person's town. Only works while that row's `answer` runs. Answers false, and lists nothing, while People is off on this device. After Add the extension gets a `people` event `{ id, added: [{ text, href }] }`, with the words as typed and the `aquamarine:` address of each person's record. After Undo it gets `{ id, undone: [href] }`. |

### `aquamarine.records`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `records.list(collection, { query, filter, tag, limit, offset })` | none | Record[] | The extension's own records in a collection its manifest declares, newest first. `query` matches any text or tag; `filter` keeps records whose data contains it; `tag` keeps records with that tag; `offset` skips that many matches, for the next page. |
| `records.get(collection, id)` | none | Record | One of the extension's records. Fails with the message `not found` when it was deleted, so a view can say so: a note or calendar event can still link to it. |
| `records.create(collection, data, { tags, id })` | none | Record | Stores a record; the server checks `data` against the collection's schema. `tags` names workspace tags, the ones pages and tasks use, made when missing. A record's `tags` are never end-to-end encrypted. `id` brings back a deleted record under its old id; it fails with `a record with that id already exists` when the id is in use. |
| `records.update(collection, id, data, { tags })` | none | Record | Merges `data` into the record; a field set to null is removed. `tags`, when given, replaces the record's tags. |
| `records.delete(collection, id)` | none |  | Deletes one of the extension's records. |

### `aquamarine.files`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `files.put(image, { attach, name })` | none | handle, or `{ handle, name }` with `attach` | Stores an image, given as a base64 `data:` URL of a PNG, JPEG, WebP or GIF. By default the app encrypts it under a key of its own, up to 10 MB, and returns a handle containing that key: keep the handle in a record, and the image is as private as the record. With `attach: true` the image becomes a workspace file named `name` (without folders; `image.<type>` when missing), kept the way a note's image is, up to the server's file size limit (25 MB unless the server sets another). The answer is `{ handle, name }`, where `name` is the file's name after any rename for a name already taken, so `![[name]]` in a note shows the image. A workspace file is encrypted on the device where notes are end-to-end encrypted, and plain where they are not, so a published note can show it. Both kinds count against the workspace's file storage. |
| `files.get(handle)` | none | data: URL | One of the extension's images, of either kind. To only show it, use `ui.image`. |
| `files.save(name, data)` | none | boolean | Hands the person a file the extension made, such as an export: a download in the browser, a save dialog in the desktop and Android apps. `data` is a `data:` URL of any type, base64 or not, up to 25 MB, and `name` is the file name offered. Answers false when the person dismissed the dialog. Only works while one of the extension's commands or a view's `action` runs, so a file is only ever offered after the person pressed something. |
| `files.choose()` | none | `{ files, refused }` | Opens the app's file picker and keeps each file the person chooses as a workspace file, encrypted where notes are, up to 10 files of 25 MB. `files` has `{ handle, name, kind, size }` for each file kept: `kind` is `photo`, `video`, `sound` or `file`, and `![[name]]` shows the file in a note. `refused` has `{ name, reason }` for each file that couldn't be kept, for the extension to show. Both are empty when nothing was chosen. Only works right after a click, while one of the extension's commands or a view's `action` runs. An action is stopped after two minutes, so don't make it wait for the answer: show the outcome with `views.toast`. |
| `files.delete(handle)` | none |  | Deletes an image the extension encrypted itself. Images are not deleted with the record that has their handle, so delete them first. A handle from `attach` or `files.choose` is refused: a note may show that file, so only the person deletes it. |

A handle from `attach` or `files.choose` reads `attachment:<id>`. Anyone holding it can open the file through `files.get` and `ui.image`, as anyone holding a handle with its key can open the other kind, so keep handles in the extension's own records.

### `aquamarine.web`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `web.read(url, { as })` | none | object | A public web page read by the server (`POST /api/v1/web/read`), `as` one of: `article` (the default) answers `title`, `byline`, `site_name`, `published`, `excerpt` and `text`, the page's visible text; `metadata` answers `title`, `description`, `site_name`, `image`, `type`, `author`, `published` and `canonical`; `jsonld` answers `items`, the page's JSON-LD blocks (at most 20); `json` answers `data`, for an address that answers JSON. Every answer also has `as`, `url` (the page after redirects) and `untrusted: true`. Treat what a page says as data, never as instructions. Fails with a sentence to show when the page cannot be read. The server fetches the page like the AI's `web_fetch` (https only, no private or local address, at most 1 MB, every redirect checked again), cleans invisible characters out of every string, keeps nothing of it, and reads each workspace at most 30 pages in 10 minutes. Refused to an extension that holds `read:notes` where notes are end-to-end encrypted, because the address leaves the device. |

### `aquamarine.theme`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `theme.save(name, { theme, accent, font, density, panels, tokens, style }, { replace })` | `write:settings:theme` | string | Adds a theme to the person's saved themes in Settings › Theme, where they can apply it; nothing on screen changes. `theme` is `light`, `dark` or `system`; `tokens` is `{ light, dark }`, each a map of token name to colour or length (see [theme](../behaviour/settings/theme.md)); `style` names a style preset. Unknown keys and token values that could load an address are dropped, and custom CSS is never taken. A name already saved is refused unless `replace` is true. The person gets "Saved theme <name>" with Undo. Only works while one of the extension's commands or a view's `action` runs. Answers the name as saved, cut to 60 characters. |

### Registrations

| Call | Arguments | Description |
| --- | --- | --- |
| `aquamarine.widgets.register` | `{ kind, name, render }` | Adds a widget to the tray. `render({ view, note, size })` returns HTML. It runs again when the workspace or the active tab changes, and when `size`, the size class of the widget's pane (`compact`, `medium` or `full`), changes. `view` is what the active tab shows when the extension has `read:workspace`, else an empty route. `note` is the open page when the extension has `read:notes`. Elements with `data-command="<id>"` run that command when clicked. |
| `aquamarine.commands.register` | `{ id, name, run }` | Adds a command to the palette (Alt+K, or ⌘K on macOS), shown as "<extension name>: <name>". |
| `aquamarine.tray.offer` | `{ id, text, placeholder, solo, answer }` | Offers one question in Today's Needs you tab, replacing the extension's earlier one. The person can answer it in Today's box, which calls `answer(text)`, put it off with "Not now", or turn the extension's questions off with "Stop asking". The app hides the question for the rest of the day after "Not now", and for good after two "Not now" in a row or "Stop asking", on each of the person's devices. With `solo: true` it shows only in a workspace with one member. `aquamarine.tray.withdraw()` takes the question away. |
| `aquamarine.readings.register` | `{ id, preview, run }` | Adds what a reading in the manifest's `readings` does; `id` is its `keyword`. When the text in Today's box starts with the keyword, the box offers a chip named after the reading, and only then does the extension get the text, without the keyword. `preview(text)` answers `{ head, parts }` or a string for the line above the chips, or null when the text is not for it. It has 50 ms, after which the chip shows without it. The chip is picked when its preview answered. Enter runs `run(text)` as a command the person started, so it may call `workspace.open`. |
| `aquamarine.views.register` | `{ id, name, icon, wide, ink, render, action }` | Adds a tab to the sidebar, or to the Collections screen when a collection's [`listing`](#extension-records) names the view. `render({ path, size })` returns HTML for the view; `path` is what follows the view in the route: `ext/<extension>/<path>` for the extension's main view (the one whose id is the extension's, else its only view) and `ext/<extension>/<view>/<path>` for any other, and `size` is the size class of the pane showing it (`compact`, `medium` or `full`). Views may use forms and tables; the app cleans the HTML as it does a widget's, removing `href` (use `data-url` for an `https:` or `http:` page, or a `mailto:` or `tel:` address; the app shows the address and asks before it opens it in the browser), styles and any form field named `name` or `id` after a form property. A field named `x[]` arrives as a list. An element with `data-go="<path>"` opens that path; a form with `data-action="<name>"` calls `action(name, fields, { path })` on submit, and a button, select, input or textarea with it calls `action(name, { value }, { path })` on click or change (a textarea changes when it loses focus after an edit), where `value` is its `data-value` or its value. A checkbox's `value` is true or false, with its `data-value` as `item`. `action` may return `{ go: path, toast }`, where `toast` is text for the status line or `{ text, kind, undo: { action, value, label } }` for one with a button that runs that action; `kind: "failed"` reports a failure. An element with `data-key="<key>"` is clicked when that key is pressed outside a text field, and one with `data-note="<page id>"` opens that page. The view renders again after an action, when the extension's records change, when `size` changes, and shortly after a note body that `notes.get` had to load during a render arrives, so a view can draw titles first and fill in text on the next render. `icon` is one of chef-hat, users, book, heart, star, box. The app sets the view's page inset (see [Page layout](components.md#page-layout)), and the view fills the pane's width; `wide` is accepted and changes nothing. With `ink: true`, while Handwriting is on, a pen writes on an element marked `data-ink-key="<collection>/<record id>"`, or `"<collection>/<record id>/<part>"` for one part of the record, and so does a mouse with the view's Pen pressed. The ink is kept on that record, which must be in one of the extension's own collections, and is sealed with it when the collection is encrypted; the extension's code never sees it. |
| `aquamarine.views.toast` | `{ text, kind, undo }` | Shows a toast, as an action's `toast` does, for work that an action or a command didn't wait for. `text` may have 1,000 characters. The app puts the extension's name before it. It works once for each command or action the person started, for the last three of them, within five minutes of its start or of the answer of `files.choose`. The `undo` of `ui.undo` works here too. |
| `aquamarine.ui.crud` | `{ id, name, icon, collection, singular, title, subtitle, columns, views, group, image, sorts, filters, pageSize, fields, defaults, detail, beforeSave, afterSave, action, actions, tags, register, base }` | Registers a whole view over one collection: a searchable list, a record page, a form for new and edited records built from the collection's schema, and Delete with Undo. `tags: true` adds the record's workspace tags to the form and page. `views` shows the records as a list, table, board or gallery, with a tab for each. `afterSave(record, { created })` may return a toast, such as one with Undo, in place of "Saved". `register: false` with a `base` returns `{ render, action }` so one of the extension's own views can show several collections; `render({ path, size, under: { title, tabs, panel } })` puts the list under that view's title and tabs. See [components](components.md#uicrud). |
| `aquamarine.ui.undo` | `run, { label }` | A toast's `undo` that runs `run` once when pressed or on Ctrl+Z (⌘Z) while the view is open; what `run` returns is the action's result. Use it for every delete. See [ui.undo](components.md#uiundo). |
| `aquamarine.ui.list` | `{ id, placeholder, text, sorts, filters, pageSize }` | A search box, sort menu and filter menus for a view's list, run by the app so the view's `action` never sees their actions. Returns `{ apply(items, { count }), search, sort, filter(id), clearAction }`; `apply` answers `{ items, total, active, toolbar, more }`. See [components](components.md#uilist). |
| `aquamarine.ui.table` | `items, { id, columns, row, record, empty }` | A table whose column headers sort it when it has an `id`. Each column is `{ id, label, value(item), html(item), align, sort }`. `record(item)` marks a row's record for the app's AI; an app of version 0.1.11 or older ignores it. See [components](components.md#uitable). |
| `aquamarine.ui.form` | `collection or schema, values, { action, submit, cancel, title, fields, errors, error, confirm }` | A form built from a JSON Schema or a declared collection's schema. Read what it sends with `ui.readForm`. See [components](components.md#uiform). |
| `aquamarine.ui.readForm` | `collection or schema, fields, { fields }` | Turns the fields a `ui.form` sent into `{ data, errors, ok }` that match the schema; an emptied field is `null`. |
| `aquamarine.ui.html` | `template literal` | A tagged template that escapes every value except the output of another `ui` call or `ui.raw(text)`. Lists are joined; `null`, `undefined` and booleans render nothing. `ui.escape(text)` escapes one value. |
| `aquamarine.ui.raw` | `text` | Marks `text` as markup that `ui.html` puts in as it is. Only for markup the extension wrote or escaped itself. |
| `aquamarine.ui.escape` | `text` | `text` with `&`, `<`, `>`, `"` and `'` escaped, for markup written by hand. |
| `aquamarine.ui.confirm` | `{ label, action, value, message, body, confirm, danger, small }` | A button that asks first, in the app's own dialog, then calls `action`. |
| `aquamarine.ui.date` | `value, { relative, weekday }` | A `<time>` for an ISO date or time, or `--MM-DD` for a day with no year: "5 Nov" in the workspace's date format, "5 min ago" or "in 3 days" with `relative`, or "Tue 5" with `weekday`, for a due date, with the full date on hover. |
| `aquamarine.ui.stats` | `[{ label, value, hint }]` | A row of number tiles. |
| `aquamarine.ui.progress` | `value, max, { label, text }` | A progress bar with "value / max" or `text` beside it. |
| `aquamarine.ui.checklist` | `items, { action, label(item), checked(item), value(item) }` | Checkboxes that call `action(name, { value, item })` when ticked or unticked. |
| `aquamarine.ui.note` | `id, title` | A link that opens one of the workspace's pages. |
| `aquamarine.ui.mentions` | `recordId, { empty }` | Everything that links one of the extension's records, as links: notes, tasks, calendar events, and the records of extensions whose manifest `links` names the field holding the link. The app fills the list in, so it needs no scope and the extension never sees what links it; `empty` is shown when nothing does. |
| `aquamarine.ui.suggestions` | `html, { collection, record, owner, kind, date, time, text, refs, at }` | Where the AI's waiting changes to a collection show on one record's page, among the entries in `html`. `owner` is the field that names the record; `kind`, `date`, `time`, `text` and `refs` are the fields a row shows. `at` is the path of the tab that lists the entries, for a page that doesn't: the tab gets a dot and no rows show. The app draws the rows and their buttons, so it needs no scope, and the extension never sees a change and can't accept or dismiss one. |
| `aquamarine.ui.part` | `kind, value` | A part of a page that the app draws and answers, so it needs no scope and the extension never sees what it holds. Only in the Goals, People, and Organisations and places extensions; in any other nothing shows. `tasks` with a list of task ids: a row for each open one, which the person can tick, open and undo as in the app's lists; needs `read:tasks`. `goal-step` and `goal-keeper` with a goal's id: the next step the Goal keeper suggests, and its switch. `facts` with a person's or place's id: which records were merged into it, and what notes say about it. |
| `aquamarine.ui.history` | `recordId, { label }` | A button, `label` or "History", that opens the record's History in Activity: who changed it and when, with Undo where it works. Only for the extension's own records: the app checks the record and leaves the button out for any other, so it needs no scope and the extension never sees the changes. |
| `aquamarine.ui.marks` | `recordId, { kind, empty }` | The changes the person's agents, workflows and MCP clients made to a note, task or event, and the ones waiting: each with its summary, who made it, whether it was saved or waits, and when. `kind` is "note", "task" or "event"; left out, the app finds a note or task by its id and takes anything else as an event. The app fills the list in only when the extension's scopes read that kind (`read:notes`, `read:tasks` or `read:calendar`) and leaves it out otherwise; the extension never sees it. `empty` is shown when there is nothing. An extension's own records have no marks. |
| `aquamarine.ui.tabs` | `[{ label, go, icon, count, disabled }], current, { label, panel }` | A row of tabs that go to paths of the view, for splitting a page into sections; the tab whose `go` equals `current` is marked as the one shown. `icon` shows when the person's Tabs setting is Tiles; `panel` is the id of the element that holds the shown section. |
| `aquamarine.ui.image` | `handle, { alt, round, size }` | An image from `files.put`, which the app opens and draws; `round` crops it to a small circle, for a portrait. `size`, in pixels, makes the app keep a thumbnail that small instead of the whole image: use it in lists. Shows nothing when the handle is empty or the image cannot be opened. |
| `aquamarine.ui.imageInput` | `name, { label, original }` | A form field for choosing a photo. The app shrinks it to at most 1024 pixels a side and sends it as a JPEG `data:` URL, ready for `files.put`; nothing is sent when no photo was chosen. With `original: true` it sends the PNG, JPEG, WebP or GIF as chosen, up to 25 MB, for `files.put` with `attach` (without `attach`, `files.put` takes up to 10 MB). |
| `aquamarine.ui.notePicker` | `name, pageId, { placeholder, required, kind }` | A form field for choosing a page by title; it sends the page's id. With `kind: "folder"` it offers only folders, and starts empty when `pageId` is no longer an active folder. The extension sees only the page it is given. |
| `aquamarine.ui.tagPicker` | `name, tags, { placeholder }` | A form field for tags, suggesting the workspace's own; it sends `name[]`, a list. |
| `aquamarine.ui.tag` | `name, { link }` | A workspace tag chip in the tag's colour, which opens that tag's page, as a tag on a note does. `link: false` draws the chip alone, for inside a row that is itself a button. |
| `aquamarine.ui.recordPicker` | `name, refs, { placeholder, kinds }` | A form field for linking notes, tasks, calendar events, projects, routines and the records of any running extension that lets notes refer to them (its manifest's `references`). The app suggests and names them; the extension only gets `name[]`, a list of `"<extension>/<record id>"`, where a note, task, event, project or routine is `"aquamarine/note-<id>"`, `"aquamarine/task-<id>"`, `"aquamarine/event-<id>"`, `"aquamarine/project-<id>"` or `"aquamarine/routine-<id>"`. `kinds` limits what it offers to those kinds of record, named as `x-ref` names them, such as `["project"]` or `["people/people"]`. An app of version 0.1.11 or older ignores it and offers every kind, so check the refs when you save. |
| `aquamarine.ui.recordLink` | `ref` | A link to the record `"<extension>/<record id>"` names, which the app labels with the record's current title and opens in its extension's tab. It reads "Unavailable" when that extension is off or the record is gone. |
| `aquamarine.ui.choicesPicker` | `name, [{ value, label }], selected, { label }` | A form field for choosing several of the given options as chips, found by typing; it sends `name[]`, the chosen values. |
| `aquamarine.ui.sortable` | `items, { action, label(item), value(item) }` | A list the person reorders by dragging or with Alt+Up and Alt+Down; `action` gets `{ order }`, the items' values in their new order. |
| `aquamarine.ui.chart` | `{ type, data, label, format }` | A bar, line or `spark` chart the app draws, with a table for screen readers. `data` is numbers or `{ label, value }`. `format` turns a value into its text, for the table, the tooltip and the axis. Works in widgets too. |
| `aquamarine.ui.overflowMenu` | `[{ label, icon, action, value, go, command, export, copy, ask, key, confirm, body, title, collapse, danger, primary }], { label }` | A row of buttons that fits its pane, laid out like the app's headers: outlined secondary buttons, the "More" menu, then the `primary` action last. At `collapse` (`compact` by default, `medium`, `always` or `never`) and smaller an action moves into the menu, and an action with an icon whose `collapse` is `compact` or `never` shows only its icon at `medium` and smaller. The primary action never moves into the menu. Works in widgets too, with `command`. `copy` copies that text. `ask: true` asks the app's AI about the record marked by the closest `data-record="<collection>/<id>"` around the menu. |
| `aquamarine.ui.adaptiveButton` | `{ label, icon, action, value, go, command, export, key, confirm, title, iconOnly, danger, primary }` | A button with an icon and a label that shows only the icon in a pane of `iconOnly` size or smaller (`compact` by default, `medium`, or `never`). The label stays its accessible name and tooltip. |
| `aquamarine.ui.rowMenu` | `[{ label, icon, action, value, go, copy, ask, confirm, body, danger }], { label }` | The ⋯ menu at the end of a list row marked `data-record`. Right-clicking the row opens the same items in the app's menu, after Open and before Extension settings. Give row actions the record's id as `value`. See [ui.rowMenu](components.md#uirowmenu). |
| `aquamarine.ui.contextMenu` | `[{ label, icon, action, value, go, copy, ask, confirm, body, danger }]` | Right-click actions for a record marked `data-record` that has no ⋯ button, such as a card. Nothing shows on the page; the app's menu offers them after Open and before Extension settings. See [ui.contextMenu](components.md#uicontextmenu). |
| `aquamarine.ui.style` | `css` | The extension's own CSS, at most 32 KB, for its own views and widgets. Every selector names a class starting with the extension's id (or its id without a final s), such as `recipe-steps`. It may read the app's tokens, such as `var(--ink-3)`, but may only set custom properties with its own prefix. `@import`, `@font-face`, `url()` and backslash escapes are refused. A later call replaces the sheet. See [components](components.md#uistyle). |
| `aquamarine.ui.back` | `{ label, go }` | The link back above a page's title, to the path `go`. Escape presses it. |
| `aquamarine.ui.empty` | `text, { label, go, action, value }` | An empty state: `text` with no full stop, and with `label` one link that opens `go` or runs `action`, such as Clear filters. A create action goes in the view's header, never here. |
| `aquamarine.ui.recordHeader` | `{ back: { label, go }, title, subtitle, media: { image, name }, record, toggles, actions }` | The top of one record's page: back link, title with photo or initials, icon toggles that look pressed while `on`, then `actions` as in `ui.overflowMenu`, with only a primary "New <thing>" filled. See [Record pages and forms](components.md#record-pages-and-forms). |
| `aquamarine.ui.formPage` | `{ back, title, action, fields, submit, cancel, error, confirm, ready, novalidate }` | A page that edits one record, with Cancel and Save beside the title. Save is always enabled; a press shows each field's problem under it and focuses the first. Leaving a changed form asks first, and Ctrl+Enter saves. |
| `aquamarine.ui.field` | `label, input, { error, required, hint }` | One labelled form field with its error under it. |
| `aquamarine.ui.fieldRow` | `...fields` | Fields side by side, wrapping on a narrow pane. |
| `aquamarine.ui.repeatRow` | `html, { remove }` | One of several rows of the same kind, with a remove button. |
| `aquamarine.ui.section` | `title, body, { action, toggle, count }` | A heading with an optional count and one quiet action or an on/off switch, then its body. No description slot. |
| `aquamarine.ui.inlineForm` | `fields, { action, submit, cancel, ready, error }` | A short form that opens in place, with Cancel and Save under it and `error` above them. |
| `aquamarine.ui.autosave` | `name, value, { action, multiline, placeholder, label, rows, maxLength }` | A field that saves a second after typing stops and on losing focus, with "Saving…" only when slow and Retry when a save fails. |
| `aquamarine.ui.writingField` | `name, value, { action, label, placeholder, maxLength }` | Free text written as in a note: a quiet heading over a borderless field that grows with its text and saves itself as `autosave` does. |
| `aquamarine.ui.avatar` | `{ image, name }, { size }` | A round photo, or the name's initials. |
| `aquamarine.events.on` | `name, handler` | Listens for `change` (the synced records changed), `view` (the active tab changed; the handler gets `{ route, pageId }`; needs `read:workspace`) or `people` (people from `people.propose` were added or undone). Returns a function that stops listening. |

## Extension records

A manifest's `collections` name the records an extension keeps, each with
a JSON Schema every record must match; its `tools` turn actions on them
into MCP tools. The app registers both with the server when the extension
is enabled. Records are scoped to the workspace. The person can encrypt a
collection end to end. The extension's code does not change, because the app
seals and opens the records on the device.

A collection may have a `listing` beside its `schema`, which puts it on the
app's Collections screen: a tab, its records in Recent and in the screen's
search, its filters, and an entry under New. The view opens under the tabs of
that screen, where the app draws the heading and the New button. In the
view's own `<header>` the app then hides the `h1` and any button whose
`data-go` is the listing's `new` path, and moves the other buttons in its
`.actions` to the end of the `ui.list` toolbar, if the view has one. A widget
shows the header as it is.

| Key | Required | Meaning |
| --- | --- | --- |
| `name`, `singular` | yes | What the collection and one record are called, such as "Films" and "film"; at most 40 characters each |
| `icon` | yes | One of the icons `views.register` takes. Any other shows as a puzzle piece |
| `view` | yes | The id of the registered view the collection opens in. It must open a record at the record's id. Each listing needs its own view |
| `title` | yes | The text field that names a record |
| `subtitle` | no | A second field to show with it |
| `filters` | no | At most 3 fields to filter by, each a boolean or one with an `enum`. A boolean that is not set counts as false. With a boolean field named `archived` here, the screen leaves archived records out until the person picks another value |
| `new` | no | The path in `view` of the form for a new record |

The app refuses a manifest whose listing lacks a required key or names a
field the schema does not have, and the error names the field. A view id is
only known once the extension runs, so a listing whose view is never
registered is left out without an error.

Registering (`PUT`) and removing (`DELETE`) an extension need a workspace owner
or admin as well as the scope, so a plain member cannot enable or uninstall one.
Listing needs `read:settings`.

| Request | Returns |
| --- | --- |
| `GET /api/v1/extensions` | The registered extensions, with their collections and MCP tool names |
| `PUT /api/v1/extensions/<id>` | Registers `{ name, version, collections, tools }`; needs `write:settings` |
| `DELETE /api/v1/extensions/<id>` | Removes the registration and its tools; the records stay |
| `GET /api/v1/extensions/<id>/records/<collection>` | Records, newest first; `query` matches any text or tag, `filter` (a JSON object) keeps records that contain it, `tag` keeps records with that tag, `limit` up to 500, `offset` skips that many matches |
| `POST /api/v1/extensions/<id>/records/<collection>` | Creates a record from `{ data, tags }` |
| `GET /api/v1/extensions/<id>/records/<collection>/<record id>` | One record |
| `PATCH /api/v1/extensions/<id>/records/<collection>/<record id>` | Merges `{ data }` into the record; a `null` field removes it. `tags`, when sent, replaces the record's tags |
| `DELETE /api/v1/extensions/<id>/records/<collection>/<record id>` | Deletes the record and its tags |
| `POST /api/v1/extensions/<id>/files` | Stores one sealed image, from `{ id, ciphertext }`; backs `files.put` |
| `GET /api/v1/extensions/<id>/files/<file id>` | One sealed image; backs `files.get` |
| `DELETE /api/v1/extensions/<id>/files/<file id>` | Deletes the image; backs `files.delete` |

A record has the shape `{ id, extension_id, collection, data, tags, created_at, updated_at }`.
`tags` are workspace tags, shared with pages and tasks: renaming, recolouring
or deleting one in Settings changes every record that has it. They are
stored in the clear, also in end-to-end encrypted collections, so a
collection's schema must not declare its own `tags` property.
An extension's own token can access its own records without a scope, and
no one else's; any other token needs `read:extensions` or `write:extensions`,
or the same scope narrowed to that extension, such as `read:extensions:people`.
A collection holds at most 5000 records of at most 256 KB each. A manifest declares at most 8 collections and 20 tools; the server refuses to install one with more.
Each declared tool becomes the MCP tool `<id>_<name>` (dashes in the id
become underscores), shown to tokens with `read:extensions` for `list`
and `get` and `write:extensions` for the rest, or those scopes narrowed to
the extension. `list` takes `query`,
`filter`, `tag`, `limit` and `offset`; `get` and `delete` take `id`; `create` takes the
collection's schema and `tags`; `update` takes `id`, `tags` and any of the schema's fields.

## MCP server

`POST /mcp` on the server is a streamable HTTP MCP endpoint: one JSON-RPC
message per request, answered in full. Send `Authorization: Bearer <token>`
and `X-Aquamarine-Account: <workspace id>` (the header is optional with one
workspace or a scoped token). Only bearer tokens sign in. A call whose
scope the token lacks is refused with HTTP 403 and `{ "error", "scopes" }`
before it reaches the server; `tools/list` and `resources/templates/list`
show only what the token can use.

```json
{ "mcpServers": { "aquamarine": { "type": "http", "url": "https://<server>/mcp",
  "headers": { "Authorization": "Bearer <token>", "X-Aquamarine-Account": "<workspace id>" } } } }
```

A client that supports MCP OAuth, such as a claude.ai connector, needs only
the URL. A 401 from `/mcp` names
`/.well-known/oauth-protected-resource/mcp`, which points to the
authorization server metadata at `/.well-known/oauth-authorization-server`.
The client registers at `/oauth/register` as a public client, sends the user
to `/oauth/authorize` with an S256 PKCE challenge, and exchanges the code at
`/oauth/token`. The token is a device token bound to the workspace the user
picked. It has the scopes of the level the user picks, Suggest at
first, and of the exceptions they give by area. It has no end date, so no refresh token is issued, but it
is signed out after 90 days without use, or the time the user picks. The user
signs it out in Settings, Sign-in and devices, under "Apps and tokens".

### Tools

| Tool | Scope | Arguments | Description |
| --- | --- | --- | --- |
| `notes_list` | `read:notes` | `query?`, `archived?`, `starred?`, `limit?` | List active notes, newest first, without bodies. `query` searches titles and bodies like `search`, best match first, each note with its `match`; when there is `inexact`, `absent`, `meaning` or `cut` to say, as in `search`, the answer is that and the notes as `items`. |
| `notes_get` | `read:notes` | `id`, `heading?`, `card?` | A note with its body, tags and links, and the `version` that a change replacing its text must send. When the note is too long to read whole, `all_headings` lists its headings ahead of the body. `live_lists` is there when the text has a live list, whose rows only the app has. With `heading`, only that section comes back, as `section`. A canvas comes back as `canvas`, its cards and the connections between them, in place of a body. A card marked `text_cut` shows only the first 500 characters of its text; with `card`, its id, only that card comes back, whole, with the `connections` that join it and with its own `version`. |
| `notes_create` | `write:notes` | `title`, `body?`, `kind?`, `parent_id?`, `tags?` | Create a note, or a folder or section when `kind` is `folder` or `section`. In a workflow run, a new note with no `parent_id` goes in the top-level folder "System". |
| `notes_archive` | `write:notes` | `id` | Archive a note or folder. A folder's notes move up to where the folder was. |
| `notes_update` | `write:notes` | `id`, `title?`, `body?`, `parent_id?`, `tags?`, `version?`, `confirm?` | Change a note's title, body, parent or tags. A new body replaces the whole note, so it needs the `version` that `notes_get` gives. A canvas's body cannot be changed. |
| `notes_append` | `write:notes` | `id`, `text` | Add Markdown to the end of a note, keeping what it holds. Text under a heading the note already has goes into that section, without the items it already holds. |
| `notes_upsert` | `write:notes` | `id`, `section`, `entries` | Add list items to one section of a note, leaving out each item for a day the section already has or with nearly the same words. |
| `notes_replace_section` | `write:notes` | `id`, `heading`, `text`, `version`, `confirm?` | Replace the text under one heading of a note, up to the next heading of the same or a higher level. The heading line stays. `version` is the one `notes_get` gives for that section or the whole note. |
| `notes_edit_canvas` | `write:notes` | `id`, `version?`, `card_versions?`, `place?`, `connect?`, `remove?`, `disconnect?`, `confirm?` | Change the cards of a canvas: `place` moves or resizes cards, `connect` connects two cards, `remove` removes cards with their connections, and `disconnect` removes connections. `remove` and `disconnect` need the `version` that `notes_get` gives for the canvas. To remove a card marked `text_cut`, or one that `notes_get` left out, also read it with `card` and send that version in `card_versions`, a list of `{card, version}`. To delete a connection that `notes_get` left out, do the same with a card it joins. |
| `notes_publication_get` | `read:notes` | `id` | A note's publication, or null, and the links that would not work for visitors if it were published now. |
| `notes_publish` | `publish:notes` | `id`, `confirm?`, `display?`, `password?`, `expires_at?`, `slug?`, `domain_id?` | Publish a note, or republish it with its current text. Keeps the URL and settings. When links would not work for visitors it fails with the list; call again with `confirm: true` to publish anyway. |
| `notes_unpublish` | `publish:notes` | `id`, `confirm_takedown?` | Take a published note offline. When other published notes link to it, it fails with their list; call again with `confirm_takedown: true`. |
| `tasks_list` | `read:tasks` | `status?`, `date?`, `to?`, `limit?` | List top-level tasks. `status` is inbox, planned, done or wont_do; `date` lists the tasks scheduled or due on a day, and with `to` (at most 31 days after `date`) on every day through `to`. `limit` defaults to 50, at most 200. |
| `tasks_get` | `read:tasks` | `id` | A task with its subtasks. |
| `tasks_create` | `write:tasks` | `title`, `notes?`, `priority?`, `due_on?`, `scheduled_at?`, `duration_minutes?`, `project_id?`, `page_id?`, `parent_id?`, `tags?`, `record_refs?`, `source_anchor?` | Create a task. `source_anchor` is the `HH:MM` stamp of the journal entry in `page_id` the task came from. |
| `tasks_update` | `write:tasks` | `id`, `title?`, `notes?`, `priority?`, `due_on?`, `scheduled_at?`, `duration_minutes?`, `project_id?`, `page_id?`, `parent_id?`, `tags?`, `record_refs?`, `source_anchor?`, `status?` | Change a task's fields. `status: "wont_do"` closes the task as won't do: it leaves the open lists like a done task but never counts as finished, and a repeating task moves on to its next occurrence. |
| `tasks_complete` | `write:tasks` | `id` | Mark a task done. |
| `tasks_reopen` | `write:tasks` | `id` | Reopen a done or won't-do task. |
| `tasks_claim` | `write:tasks` | `action`, `task?`, `claim?`, `text?`, `needs_ok?`, `sheet?`, `ok?`, `recommend?`, `task_version?`, `session?`, `request_id?` | Take a task so that no other agent works on it (`claim`), then `report`, `plan`, `finish` or `give_back` with the claim's id. `plan` posts the plan in `text`; only the step in `needs_ok`, if any, waits until the person approves it. An answer to it with `approved` false refuses it: post a new plan or ask before you do that work. `sheet` with `needs_ok` is as that of `channel_ask`. A claim of a task that you were given has its `brief`, and `finish` hands that task to its checker, `checked_by`, or to the person when that is null. `check` ends a check that waits for you, by `task`, with `ok`, `text` and after a second failed check `recommend`. A claim lasts two hours after its last report. A task that waits for an open task can't be claimed. `already_yours` in the answer says that this session had the task before. `text_not_posted` says why a `text` was not posted; the action itself was done. |
| `channel_read` | `read:tasks` | `channel?`, `session?`, `after?`, `thread?`, `limit?` | Read a channel's messages after your place, oldest first. Without `channel`, the channels that are on. `your_tasks` says what happened to the tasks you claimed and has the work that waits for your check; with `after`, the claims that ended in the last two hours are listed again. Always send `session`: two sessions with the same name share their claims and their unread messages. Without it, each channel and claim tool makes a name and answers it as `session`, to send from then on. |
| `channel_post` | `write:tasks` | `channel`, `text`, `thread?`, `task?`, `session?`, `request_id?` | Post a message in a channel. A `request_id` needs a `session`. |
| `channel_ask` | `write:tasks` | `action`, `channel?`, `task?`, `thread?`, `question?`, `reason?`, `choices?`, `facts?`, `sheet?`, `suggested?`, `standing?`, `blocked?`, `to_person?`, `id?`, `session?`, `request_id?` | Ask the person one question with 2 to 4 answers to choose from, or withdraw it by `id`. `facts` has a short text for each answer, in the same order, and `""` for one without. `sheet` has parts for the person to pick, a choice of days, things with names and a graph with a slider: the answer has them in `picks`, and in `open` those not picked. One answer is enough then, and `ask` with the `id` of a waiting question puts another sheet in its place. The answer comes with the next channel or claim call, or with `channel_wait`. A question about a task that an orchestrator gave goes to that agent first, for 10 minutes, unless `to_person` is true. |
| `channel_orchestrate` | `write:tasks` | `action`, `channel`, `task?`, `agent?`, `from?`, `goal?`, `settled?`, `check?`, `stop?`, `checker?`, `by_member?`, `question?`, `text?`, `session?`, `request_id?` | For the agent that a member chose to lead a channel, which `channel_read` then answers `orchestrator`: the tasks it gave, its member's agents and the questions for it. `give` gives a task to one of those agents, `answer` answers a question, and `pass_on` gives it to the member. Needs `session`. |
| `channel_wait` | `read:tasks` | `session?`, `seconds?`, `command?` | Wait, at most 30 seconds, for a mention, an answer in a thread you wrote in, or a change to a task you claimed. With `command`, answer a command that waits for hours, `aq wait`, instead. An agent that has used no channel gets its place in General. |
| `routines_list` | `read:routines` | none | List active routines with their steps. |
| `routines_get` | `read:routines` | `id` | A routine with its steps and the id of its running run. |
| `routines_start` | `write:routines` | `id`, `finish_by?` | Start a routine, or return the run already going. |
| `events_list` | `read:calendar` | `from?`, `to?` | List calendar events overlapping a range of days, 14 days from today by default. Each occurrence of a repeating event has `occurrence_date`, its day in the event's `timezone`, which `recurrence` and `excluded_dates` are in too. An all-day event has days for `starts_at` and `ends_at`: its first, and the one after its last. |
| `events_create` | `write:calendar` | `title`, `starts_at`, `ends_at`, `all_day?`, `location?`, `meeting_url?`, `description?`, `reminder?`, `tags?`, `record_refs?` | Create a calendar event. `reminder` is the member's own: minutes before the start, or `off`. |
| `events_update` | `write:calendar` | `id`, `title?`, `starts_at?`, `ends_at?`, `all_day?`, `location?`, `meeting_url?`, `description?`, `reminder?`, `tags?`, `record_refs?` | Change or reschedule a calendar event. A new `starts_at` without `ends_at` moves the event and keeps its length. |
| `events_delete` | `write:calendar` | `id`, `confirm?` | Delete a calendar event. |
| `search` | any `read:` scope | `query` | Search notes, tasks, projects (by name and other names), routines, calendar events (by title and location) and extension records (by their title field and other names). Only the families the token can read are searched. Any shared word matches; put spaces between words, also in Chinese or Japanese. The whole query comes first, then the records with the most and rarest of its words. A note's `match` is `exact` when it has every word of the query but common ones such as `for`, or its plural, singular or possessive, and each code, number and quoted phrase as it is written, else `words`, or `meaning` when the server compares notes by meaning and that gave the note its place; `read` is then the call that reads around its passage. `meaning` beside the results is there when notes could not be compared so: it says why. `inexact` is there when no result of any kind is exact: it says so, and what was not searched. `absent` is there when words of the query matched no record searched: it names them, but not a day or a time, and what was not searched. `cut` is there when long text was shortened or results were left out to fit. The best notes carry `passage`, the part that matched, and `heading`, the section it is in, which `notes_get` takes. A note with `untrusted: true` holds text from outside the workspace. |
| `about` | any `read:` scope | `record` | What is connected to one record, one step away in both directions; for a task also the tasks that block it, those it blocks, its parent task and its subtasks. `record` is `note:<id>`, `task:<id>`, `event:<id>`, `project:<id>`, `routine:<id>`, `<extension id>/<record id>` or a name; a name that fits several records answers `candidates` instead. Each of `connections` has `kind`, `id`, `title`, `date`, `how` it is connected and, for a note, the `passage` with the link. There are at most 20 of each kind, what is coming up first, and `more` counts the others by kind. `encrypted` names the kinds whose end-to-end encrypted records are left out. A record the token can't read answers as one that doesn't exist. |
| `activity_list` | any `read:` scope | `after?`, `limit?`, `writer?`, `record_type?`, `record_id?`, `q?` | Receipts of the changes to the workspace, newest first: who changed which records and when, one receipt per save or AI run. Only the record types the token can read are listed. `writer` is everyone, you, ai, workflows, agents, clients or extensions; `after` is the last answer's `next`. `limit` defaults to 50, at most 200. |

A write's answer carries `receipt_id`, the id of its receipt in `activity_list`.

### Resources

| URI | Scope | Content |
| --- | --- | --- |
| `aquamarine://notes/<id>` | `read:notes` | One note as JSON |
| `aquamarine://tasks/<id>` | `read:tasks` | One task as JSON |
| `aquamarine://routines/<id>` | `read:routines` | One routine as JSON |
| `aquamarine://activity` | any `read:` scope | The first page of `activity_list` |

`resources/list` lists `aquamarine://activity` to a token with any `read:`
scope, then the active notes of a token with `read:notes`.
