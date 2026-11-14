# Extension and MCP API reference

Client API version 1. An extension declares the scopes it
needs in its manifest; every call checks them, and a call outside them
fails with a scope error. The same scopes authorize MCP clients and
scoped REST tokens.

Extensions run in the desktop app only. The web client does not run them.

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
| `read:settings` | Read preferences, devices, passkeys, webhooks, members, invitations and connections |
| `write:settings` | Change preferences, devices, passkeys, webhooks, members, invitations and connections |
| `read:extensions` | Read the records every extension stores, such as recipes and people |
| `write:extensions` | Change the records every extension stores, such as recipes and people |
| `publish:notes` | Publish and unpublish pages |

A token made before scopes existed, or minted without a list, holds every
scope. Mint a scoped token with `POST /api/v1/settings/devices`
(`{ "name", "scopes": [...], "kind": "extension", "extension_id" }`); the
list must be a subset of the caller's own scopes. A scoped token is bound
to the workspace it was minted in and is refused in any other.

When the person enables an extension, the app mints such a token with
exactly the manifest's scopes and keeps it in the system keychain. The
manifest may list only the scopes in the table above.

## Client API (`aquamarine`)

The extension's code sees one global, `aquamarine`. There is no `fetch`,
no DOM and no browser storage. Every method is asynchronous and returns a
promise. Arguments are listed in order. Records have the shape the REST API
answers.

| Property | Holds |
| --- | --- |
| `aquamarine.apiVersion` | `1` |
| `aquamarine.app.version` | The app's version |
| `aquamarine.manifest` | A frozen copy of the extension's manifest |

A call the manifest's scopes do not cover rejects with an `Error` whose
`scope` property names the missing scope. Any other refusal rejects with an
`Error` carrying the message.

### What the app answers today

The scope checks, argument checks and limits below apply to every method.
The desktop app answers only some of them so far. A call to any other
method rejects with "<method> is not available in this version of the app
yet".

| Answered | Not answered yet |
| --- | --- |
| `notes.list`, `notes.get`, `notes.search` | `notes.mentioning`, `notes.create`, `notes.update` |
| `tasks.list`, `tasks.get` | `tasks.create`, `tasks.update`, `tasks.complete`, `tasks.reopen` |
| `workspace.info`, `workspace.view`, `workspace.open` | `workspace.layout` |
| `settings.get`, `settings.set` | All of `calendar`, `routines`, `tags`, `records` and `files` |

Notes the person has locked are left out of `notes.*`. Because
`records.*` is not answered, an extension that stores records, such as
Recipes and People, cannot work in the app yet.

### `aquamarine.notes`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `notes.list()` | `read:notes` | Note[] without bodies | Every note of the workspace. |
| `notes.get(id)` | `read:notes` | Note with body | One page. Fails with `not found` for a missing or locked page. |
| `notes.search(query)` | `read:notes` | Note[] without bodies | Pages whose title or body contains the query, ignoring case. |
| `notes.mentioning(recordId)` | `read:notes` | Note[] without bodies | Notes that refer to one of the extension's records through a prefix it claims. |
| `notes.create({ title, body })` | `write:notes` | Note | Makes a page on the server. |
| `notes.update(id, { title, body, tag_names })` | `write:notes` | Note | Changes a page on the server. |

A note the app answers is `{ id, title, tags, updated_at }`, with `body`
added by `notes.get`.

### `aquamarine.tasks`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `tasks.list()` | `read:tasks` | Task[] | The tasks the app has synced. |
| `tasks.get(id)` | `read:tasks` | Task | One task. |
| `tasks.create({ title, notes, due_on, scheduled_at, priority, project_id, tags })` | `write:tasks` | Task | Makes a task on the server. |
| `tasks.update(id, attrs)` | `write:tasks` | Task | Changes a task on the server. |
| `tasks.complete(id)` | `write:tasks` | Task | Marks a task done. |
| `tasks.reopen(id)` | `write:tasks` | Task | Reopens a done task. |

### `aquamarine.calendar`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `calendar.list({ record_id })` | `read:calendar` | Event[] | The extension's own calendar events, newest first, or only those linked to `record_id`. |
| `calendar.create({ title, starts_at, ends_at, all_day, location, recurrence, record_id, tags })` | `write:calendar` | Event | Puts an event on the workspace's calendar. `recurrence: "yearly"` shows it on the same date every year, as for a birthday; `record_id` links it to one of the extension's records. |
| `calendar.update(id, attrs)` | `write:calendar` | Event | Changes one of the extension's events. Takes the same fields as create. |
| `calendar.delete(id)` | `write:calendar` |  | Deletes one of the extension's events. |

### `aquamarine.routines`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `routines.list()` | `read:routines` | Routine[] with steps | Every routine the app has synced. |
| `routines.get(id)` | `read:routines` | Routine | One routine with its steps. |
| `routines.start(id)` | `write:routines` | RoutineRun | Starts a run of the routine. |

### `aquamarine.tags`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `tags.list()` | `read:tags` | { name, count }[] | Tags in use on synced pages and tasks, most used first. |

### `aquamarine.workspace`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `workspace.info()` | `read:workspace` | { name, user, timezone } | The workspace's name, the signed-in person's name and the workspace timezone. |
| `workspace.layout()` | `read:workspace` | Layout | The saved pane layout (the `layout` preference). |
| `workspace.view()` | `read:workspace` | { route, pageId } | What the active tab shows. |
| `workspace.open(route)` | none |  | Opens a route in the active tab, such as `today` or `page/<id>`. A route is segments of letters, digits, `-` and `_` separated by `/`. Works only while a command or an action runs, so the person started it. |

### `aquamarine.settings`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `settings.get()` | none | object | The extension's own saved settings on this device. `{}` when none. |
| `settings.set(values)` | none | object | Replaces the extension's saved settings on this device. `values` must be an object of at most 64 KB as JSON. |

### `aquamarine.records`

Every method takes the collection name first, and the collection must be
one the manifest declares.

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `records.list(collection, { query, filter, limit, offset })` | none | Record[] | The extension's own records in a collection, newest first. `query` matches any text; `filter` keeps records whose data contains it; `offset` skips that many matches, for the next page. |
| `records.get(collection, id)` | none | Record | One of the extension's records. Fails with the message `not found` when it was deleted. |
| `records.create(collection, data)` | none | Record | Stores a record; the server checks `data` against the collection's schema. |
| `records.update(collection, id, data)` | none | Record | Merges `data` into the record; a field set to null is removed. |
| `records.delete(collection, id)` | none |  | Deletes one of the extension's records. |

### `aquamarine.files`

| Method | Scope | Returns | Description |
| --- | --- | --- | --- |
| `files.put(image)` | none | handle | Stores an image, given as a base64 `data:` URL of a PNG, JPEG, WebP or GIF of at most 1 MB. The app encrypts it under a key of its own and returns a handle holding that key: keep the handle in a record, and the image is as private as the record. |
| `files.get(handle)` | none | data: URL | One of the extension's images. |
| `files.delete(handle)` | none |  | Deletes an image. Images are not deleted with the record that holds their handle, so delete them first. |

There is no kit node that shows an image yet, so an extension cannot draw
one it stored.

### Registrations

Register at the top level of the code. An id is 1 to 40 lowercase letters,
digits and dashes, not starting with a dash. Registering an id twice
replaces the first. An extension may register at most 10 widgets, 5 views
and 20 commands.

| Call | Arguments | Description |
| --- | --- | --- |
| `aquamarine.widgets.register` | `{ kind, name, render, action }` | Adds a widget to the widget tray. `render({ view, note, size })` returns a kit tree, or a promise of one. `view` is `{ route, pageId }` for the active tab when the extension holds `read:workspace`, else an empty route. `note` is the open page, with its body, when the extension holds `read:notes`. `size` is `compact`, `medium` or `full`. `action(name, data, { size })`, if given, receives every event the widget's tree sends. Without `action`, an event runs the command whose `id` equals the event's action name. |
| `aquamarine.views.register` | `{ id, name, icon, render, action }` | Adds a tab. `render({ path, size })` returns a kit tree; `path` is what follows the view in its route. `action(name, data, { path })` receives the tree's events. `icon` is one of `chef-hat`, `users`, `book`, `heart`, `star`, `box`, and `box` when absent or unknown. |
| `aquamarine.commands.register` | `{ id, name, run }` | Adds a command. `run()` may return an action result. |
| `aquamarine.events.on` | `name, handler` | Listens for an app notice. Returns a function that stops listening. |

The desktop app shows widgets in panes today. It does not yet open views or
list commands in the palette. A view's `render` and `action` are called
only by code that hosts the extension, such as the tests in
`crates/aquamarine-ext/tests/community.rs`. A command runs today when a
widget's button sends an action named like it.

The app asks a widget to draw for the `medium` size, because panes do not
report their size yet.

### Trees and events

A render returns a kit tree: a plain object with one key, the node kind.
The app checks it with the kit's validator and shows an error notice in
place of a tree it refuses. A render may not exceed 200 KB as JSON. The
vocabulary, limits and events are in `docs/extensions/kit-reference.md`.

`aquamarine.ui` has one builder for each node kind. The builder for
`text-field` is `ui.textField`; `back-button` is `ui.backButton`.

| Kind | Call | Same as |
| --- | --- | --- |
| `stack`, `row`, `columns`, `card`, `section`, `form` | `ui.stack(children, props)` or `ui.stack(props)` | `{ "stack": { ...props, "children": children } }` |
| `heading`, `text` | `ui.text("Hello", props)` or `ui.text(props)` | `{ "text": { ...props, "text": "Hello" } }` |
| Every other kind | `ui.button(props)` | `{ "button": { ...props } }` |

A builder does not check anything. The app validates the whole tree after
the render returns. [Components](components.md#ui-builders) shows how to
use the builders.

### Events and action results

When the person uses a node that has an action, the app calls the widget's
`action(name, data, ctx)` or the view's `action(name, data, { path })`.
`name` is the node's action id. `data` is the object of the form's fields
for a form submit, and `{ value }` for anything else, where `value` is
always a string. The table of values per node is in the kit reference.

An action or command may return `{ go, toast }`. `go` is a path of the
view to show. `toast` is text for the status line, or `{ text }`. The app
reads neither from a widget's action yet, so nothing shows them.

An action or command that returns nothing is fine. The tree is drawn
again after every action.

### Notices

`aquamarine.events.on(name, handler)` takes one of:

| Name | When | Handler argument |
| --- | --- | --- |
| `change` | The app redraws its extensions because synced data changed | none |
| `view` | The active tab changed. Needs `read:workspace` | `{ route, pageId }` |

The app sends `change`. It does not send `view` yet.

### Limits

| Limit | Value |
| --- | --- |
| Code | 512 KiB |
| Memory | 32 MiB |
| Top-level run at start | 5 s |
| Widget render | 5 s |
| View render | 20 s |
| Command, or an action | 120 s |
| Event handler | 5 s |
| Tree JSON from one render | 200 KiB |
| Arguments of one call | 2 MiB |
| Settings | 64 KiB |

A call that runs past its deadline is interrupted, and the extension's
request fails with "the extension did not answer in time".

## Extension records

A manifest's `collections` name the records an extension keeps, each with
a JSON Schema every record must match; its `tools` turn actions on them
into MCP tools. The app registers both with the server when the extension
is enabled. Records are stored encrypted, scoped to the workspace.

| Request | Answers |
| --- | --- |
| `GET /api/v1/extensions` | The registered extensions, with their collections and MCP tool names |
| `PUT /api/v1/extensions/<id>` | Registers `{ name, version, collections, tools }`; needs `write:settings` |
| `DELETE /api/v1/extensions/<id>` | Removes the registration and its tools; the records stay |
| `GET /api/v1/extensions/<id>/records/<collection>` | Records, newest first; `query` matches any text, `filter` (a JSON object) keeps records that contain it, `limit` up to 500, `offset` skips that many matches |
| `POST /api/v1/extensions/<id>/records/<collection>` | Creates a record from `{ data }` |
| `GET /api/v1/extensions/<id>/records/<collection>/<record id>` | One record |
| `PATCH /api/v1/extensions/<id>/records/<collection>/<record id>` | Merges `{ data }` into the record; a `null` field removes it |
| `DELETE /api/v1/extensions/<id>/records/<collection>/<record id>` | Deletes the record |

A record answers `{ id, extension_id, collection, data, created_at, updated_at }`.
An extension's own token reaches its own records without a scope and no
one else's; any other token needs `read:extensions` or `write:extensions`.
A collection holds at most 5000 records of at most 256 KB each.

A registration holds at most 5 collections and 20 tools. A schema is at
most 32 KB.

Each declared tool becomes the MCP tool `<id>_<name>` (dashes in the id
become underscores), shown to tokens with `read:extensions` for `list`
and `get` and `write:extensions` for the rest. `list` takes `query`,
`filter`, `limit` and `offset`; `get` and `delete` take `id`; `create` takes the
collection's schema; `update` takes `id` and any of the schema's fields.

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

### Tools

| Tool | Scope | Arguments | Description |
| --- | --- | --- | --- |
| `notes_list` | `read:notes` | `query?`, `limit?` | List active notes, newest first, without bodies. `query` searches titles and bodies. |
| `notes_get` | `read:notes` | `id` | A note with its body, tags and links. |
| `notes_create` | `write:notes` | `title`, `body?`, `parent_id?`, `tags?` | Create a note. |
| `notes_update` | `write:notes` | `id`, `title?`, `body?`, `parent_id?`, `tags?` | Change a note's title, body, parent or tags. |
| `notes_publication_get` | `read:notes` | `id` | A note's publication, or null, and the links that would not work for visitors if it were published now. |
| `notes_publish` | `publish:notes` | `id`, `confirm?`, `display?`, `password?`, `expires_at?`, `slug?`, `domain_id?` | Publish a note, or republish it with its current text. Keeps the URL and settings. When links would not work for visitors it fails with the list; call again with `confirm: true` to publish anyway. |
| `notes_unpublish` | `publish:notes` | `id`, `confirm_takedown?` | Take a published note offline. When other published notes link to it, it fails with their list; call again with `confirm_takedown: true`. |
| `tasks_list` | `read:tasks` | `status?`, `date?` | List top-level tasks. `status` is inbox, planned or done; `date` lists the tasks scheduled on a day. |
| `tasks_get` | `read:tasks` | `id` | A task with its subtasks. |
| `tasks_create` | `write:tasks` | `title`, `notes?`, `priority?`, `due_on?`, `scheduled_at?`, `duration_minutes?`, `project_id?`, `page_id?`, `parent_id?`, `tags?`, `record_refs?` | Create a task. |
| `tasks_update` | `write:tasks` | `id`, `title?`, `notes?`, `priority?`, `due_on?`, `scheduled_at?`, `duration_minutes?`, `project_id?`, `page_id?`, `parent_id?`, `tags?`, `record_refs?` | Change a task's fields. |
| `tasks_complete` | `write:tasks` | `id` | Mark a task done. |
| `tasks_reopen` | `write:tasks` | `id` | Reopen a done task. |
| `routines_list` | `read:routines` | none | List active routines with their steps. |
| `routines_get` | `read:routines` | `id` | A routine with its steps and the id of its running run. |
| `routines_start` | `write:routines` | `id`, `finish_by?` | Start a routine, or answer the run already going. |
| `events_list` | `read:calendar` | `from?`, `to?` | List calendar events overlapping a range of days, 14 days from today by default. |
| `events_create` | `write:calendar` | `title`, `starts_at`, `ends_at`, `all_day?`, `location?`, `meeting_url?`, `tags?`, `record_refs?` | Create a calendar event. |
| `events_update` | `write:calendar` | `id`, `title?`, `starts_at?`, `ends_at?`, `all_day?`, `location?`, `meeting_url?`, `tags?`, `record_refs?` | Change or reschedule a calendar event. |
| `events_delete` | `write:calendar` | `id` | Delete a calendar event. |
| `search` | any `read:` scope | `query` | Search notes, tasks, projects and routines; only the families the token can read are searched. |

### Resources

| URI | Scope | Content |
| --- | --- | --- |
| `aquamarine://notes/<id>` | `read:notes` | One note as JSON |
| `aquamarine://tasks/<id>` | `read:tasks` | One task as JSON |
| `aquamarine://routines/<id>` | `read:routines` | One routine as JSON |

`resources/list` lists the active notes of a token holding `read:notes`.
