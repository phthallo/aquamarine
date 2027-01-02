# Writing an extension

This guide builds a small extension, a reading list, one piece at a time:
a widget, a command, a tab with a form, and records that MCP clients can
add to. Steps 7 and 8 cover links between records, images and the calendar. The full method and scope lists are in the
[API reference](api.md); the manifest rules and how to get into the
community index are in [Sharing extensions](../../community/CONTRIBUTING.md).

## What you need

- The desktop app with a workspace folder chosen (Settings → Workspace →
  Folder). Extensions under development load from
  `<workspace folder>/.aquamarine/extensions/<id>/`, and only the desktop
  app reads that folder.
- A text editor. There is no build step: the app runs `main.js` as it is,
  so write plain JavaScript or bundle into one file yourself.

## 1. Make the folder and manifest

Create `<workspace folder>/.aquamarine/extensions/reading-list/manifest.json`:

```json
{
  "id": "reading-list",
  "name": "Reading list",
  "version": "0.1.0",
  "minAppVersion": "0.1.0",
  "description": "Books to read, as a tab and a widget.",
  "author": "You",
  "scopes": [],
  "main": "main.js"
}
```

The folder name must match `id`. Leave `scopes` empty until the code calls
something that needs one. Every scope is shown to the person when they
enable the extension. To let them pick between more and less access, see
[Let the person choose what it reaches](#let-the-person-choose-what-it-reaches).

An `id` can't be `aquamarine` or start with `own-`, which the app keeps for
itself.

The app names the extension's token after `name`. A `name` that starts with
"Workflow:", also written with look-alike letters, cannot get a token. This
is a courtesy so that task labels do not confuse people: the server marks a
workflow's tasks by how they were made, never by the name. An extension's
token cannot have `run:workflows`, `propose:workflows` or a `suggest:` or
`except:` scope.

If the server stops taking the token, for example because the person was
removed from the workspace or signed the token out, the extension stops and
its row in Settings says "Its access ended." with a "Reconnect" button. The
app never makes a new token without that press. Reconnect makes one with
the scopes the person approved before, never more. When a newer version
asks for more scopes, the row offers "Allow access" instead.

`description` also reaches the AI assistant. When the extension declares
collections or workflows, the app sends it to the server with them, and the
assistant's system prompt and an MCP client's server instructions list the
extension by name and description. An extension without tools, such as
one that works on notes with a tag, is known to the assistant only through
that line, so say there what it works on. Keep it to one line of plain text
of at most 300 characters: the server refuses line breaks and other control
characters. An extension registered before this was sent is listed by name
until its next version registers again.

### Take entries from capture

`capture` is optional. It tells the assistant which entries the person writes
in capture (Today's tray, Ctrl+N) belong in the extension, and which tool
stores them. Name a tool as the assistant sees it: `<extension id>_<tool name>`,
with the id's dashes turned into underscores. Only capture runs
get it, and only for an extension the person has turned on. The same rules as
`description` apply: one line of plain text, at most 300 characters, sent with
the collections or workflows. Settings › Extensions and the extension gallery
show it under "From capture", so the person can see what it asks for. Leave it
out when no captured entry belongs in the extension, as for a word counter.

Name the kind of entry and the tool ([section 9](#9-let-mcp-clients-use-the-records)),
with the fields to fill. A good note:

```json
"capture": "A book the user wants to read: add it with reading_list_add."
```

A bad one describes the extension again and tells the assistant how to
reply. The assistant takes only the entries and the tool from a note, and
every word of it is sent on each capture run:

```json
"capture": "Reading list is great for books! Always confirm what you added and suggest a next book."
```

## 2. Add a widget

Create `main.js` next to the manifest:

```js
function escape(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

aquamarine.widgets.register({
  kind: "summary",
  name: "Reading list",
  render() {
    return "<p>Nothing to read yet.</p>";
  }
});
```

`render` returns an HTML string. It may be `async`. The app cleans the HTML
before showing it: no images, styles, scripts, forms or anything else that
loads from the network. Escape every value you put in it anyway, so a
title with a `<` in it shows as text.

## 3. Load it

1. Open Settings → Developer and press Rescan under "Extension sources".
2. Open Settings → Extensions. Reading list appears under "Installed" with
   "From the workspace folder". Turn its switch on and confirm.
3. Open the widget tray (the "Widgets" button in the tab strip) and add
   "Reading list" to a pane.

After every change to `main.js` or the manifest, press Rescan again. If the code throws while loading, or a registration is invalid, the
error shows under the extension's name in Settings → Extensions. A folder
whose manifest is invalid is listed as "<folder> folder" with "Not loaded:"
and the reason. A
folder whose `id` is already installed is not loaded. Its error says the
extension is already installed and to remove that copy to load this one.

## 4. Add a command

Commands show in the palette (Alt+K, or ⌘K on macOS) as "Reading list: <name>", and a
widget can run one from a button:

```js
aquamarine.commands.register({
  id: "open",
  name: "Open reading list",
  async run() {
    await aquamarine.workspace.open("ext/reading-list/books");
  }
});
```

In the widget, `<button data-command="open">Open</button>` runs it.
`workspace.open` only works while a command or a view action runs. An
extension cannot move the person around on its own.

## 5. Store records

Declare a collection in the manifest. The server checks every record
against its JSON Schema. The person can encrypt a collection end to end,
and the app then seals and opens its records on the device, so the code
below does not change:

```json
"collections": {
  "books": {
    "description": "A book on the reading list.",
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["title"],
      "properties": {
        "title": { "type": "string", "minLength": 1, "maxLength": 300 },
        "author": { "type": "string", "maxLength": 200 },
        "read": { "type": "boolean" }
      }
    }
  }
}
```

Bump `version` (to `0.2.0`) whenever `collections` or `tools` change. The
app registers them with the server only when it sees a new version.
Without the bump the server keeps the old schema. A manifest declares at
most 8 collections and 20 tools; the server refuses to install one with
more.

The extension reads and writes its own records without any scope:

```js
const books = await aquamarine.records.list("books");
const book = await aquamarine.records.create("books", { title: "Piranesi", author: "Susanna Clarke" });
await aquamarine.records.update("books", book.id, { read: true });
```

A record is `{ id, collection, data, created_at, updated_at, ... }`. Your
fields are under `data`. `update` merges, and a field set to `null` is
removed. A collection holds up to 5000 records of up to 256 KB each.

**Listing.** A `listing` beside the `schema` puts the collection on the app's
Collections screen. It says what to call the collection, which fields to show
and filter by, and which view opens it (here the one from the next section):

```json
"listing": {
  "name": "Books",
  "singular": "book",
  "icon": "book",
  "view": "books",
  "title": "title",
  "subtitle": "author",
  "filters": ["read"],
  "new": "new"
}
```

Leave it out for a collection that only supports another one. The
[API reference](api.md#extension-records) describes each key.

## 6. Add a tab

A view is a tab with its own routes. It is opened from the sidebar, or from
its tab on the Collections screen when a `listing` names it. The route
`ext/reading-list/books/<path>` calls `render({ path })`, and the view
renders again after each action and whenever the extension's records
change.

```js
aquamarine.views.register({
  id: "books",
  name: "Reading list",
  icon: "book",
  async render({ path }) {
    if (path === "new") {
      return `<header><h1>New book</h1></header>` +
        `<form class="ext-form" data-action="add">` +
          `<label class="ext-field"><span>Title</span><input name="title" required></label>` +
          `<label class="ext-field"><span>Author</span><input name="author"></label>` +
          `<div class="form-actions"><button class="btn-primary">Add</button>` +
          `<button type="button" class="btn" data-go="">Cancel</button></div>` +
        `</form>`;
    }
    const books = await aquamarine.records.list("books");
    const rows = books.map((b) =>
      `<li>${escape(b.data.title)}${b.data.author ? ` <span class="muted">${escape(b.data.author)}</span>` : ""} ` +
      `<button class="btn small" data-action="toggle" data-value="${escape(b.id)}">${b.data.read ? "Mark unread" : "Mark read"}</button></li>`
    ).join("");
    const create = aquamarine.ui.overflowMenu([{ label: "New book", icon: "plus", go: "new", key: "n", primary: true }]);
    return `<header><h1>Reading list</h1><div class="actions">${create}</div></header>` +
      (rows ? `<ul class="ext-rows">${rows}</ul>` : aquamarine.ui.empty("No books yet"));
  },
  async action(name, data, { path }) {
    if (name === "add") {
      await aquamarine.records.create("books", { title: data.title, ...(data.author ? { author: data.author } : {}) });
      return { go: "" };
    }
    if (name === "toggle") {
      const book = await aquamarine.records.get("books", data.value);
      await aquamarine.records.update("books", book.id, { read: !book.data.read });
    }
  }
});
```

How the HTML talks back to the extension:

| Markup | What happens |
| --- | --- |
| `data-go="<path>"` | Opens that path in the view. `""` is the view's root. |
| `<form data-action="x">` | On submit, `action("x", fields, { path })`. A field named `x[]` arrives as a list. |
| `<button data-action="x" data-value="v">` | On click, `action("x", { value: "v" }, { path })`. |
| `<input>`/`<select>`/`<textarea>` with `data-action` | On change, `action("x", { value }, { path })`; `value` is the field's value, or `true`/`false` for a checkbox. A checkbox's `data-value` arrives as `item`. A textarea changes when it loses focus after an edit. |
| `data-url="https://..."` | Asks the person, showing the whole address, then opens it in the system browser. Accepts `https:`, `http:`, `mailto:` and `tel:` links. `href` is removed. |
| `data-command="<id>"` | Runs one of the extension's commands. |
| `data-note="<page id>"` | Opens that page of the workspace. |
| `data-key="n"` | Clicked when the person presses that key outside a text field. `Escape` and `Space` work too. |
| `data-record="<collection>/<record id>"` | Marks the element as one of your records. With the pointer over it or focus in it, Ctrl+J asks the app's AI about that record. On a page with `ui.recordHeader` it asks about the header's `record` everywhere else. Only the record's id is sent. |
| `data-ask` | On a button inside a `data-record` element: asks the app's AI about that record. The app removes the button while the AI is off. |

`action` may return `{ go: path }` to move to another path, and `toast`
for a line in the status bar: `{ toast: "Saved" }`, or
`{ toast: { text: "Deleted Piranesi", undo: aquamarine.ui.undo(putBack) } }`
for one with an Undo button that runs `putBack` once (see
[ui.undo](components.md#uiundo)). Deletes happen at once with Undo; they
don't ask first. `{ toast: { text, kind: "failed" } }` reports a failure:
the line stays up longer and reads as an error. Paths are segments of
letters, digits, `-` and `_` separated by `/`, such as `<record id>/edit`.

The same tab, with search, a form built from the schema, editing and
Delete with Undo, takes one call:

```js
aquamarine.ui.crud({ id: "books", name: "Reading list", icon: "book", collection: "books", singular: "book" });
```

[Components](components.md) covers it and the other builders: forms,
tables, confirmations, dates, charts, page and tag pickers and sortable
lists.

Do not name a form field `name`, `id` or anything else that is a property
of a form element: the app removes it. The recipes extension uses
`recipe_name` for this reason.

`icon` is one of `book`, `box`, `chef-hat`, `credit-card`,
`graduation-cap`, `heart`, `hourglass`, `map-pin`, `palette`, `quote`,
`star`, `target` or `users`. Any other name shows as `box`.
The app's `ext-*` classes and its buttons (`btn`, `btn-primary`,
`btn-danger`, `small`) follow the person's theme; [components](components.md#classes)
lists them all. For a layout they don't cover, [`ui.style`](components.md#uistyle)
takes CSS for classes that start with your extension's id. Use one `btn-primary` per
view, usually in the header. A view's create actions always sit in its
header at the top right, in every state, including when the list is
empty or filtered to nothing: each is the plus icon and "New <thing>",
the main one filled and any second one plain. An empty state is only its
line, with no button. See [Create actions](components.md#create-actions). A
`btn-danger` with `data-confirm` shows as red text, because the dialog
that follows holds the filled button. An `ext-needs-choice` field in a
form stays hidden until the form's `choicesPicker` has something picked,
for a choice that only means something then (such as how to split a cost
with the people picked).

## 7. Link records

A collection can be linked from notes, tasks and calendar events. Add
`references` to the manifest:

```json
"references": [
  { "prefix": "@", "icon": "user", "collection": "people", "title": "name", "subtitle": "nickname", "view": "people" }
]
```

- `prefix` is one character from `@ % & ^ ~ $ !`. Leave it out, along with
  `keyword`, for records that links name but that nothing typed in a note
  picks, such as a subscription a task links to.
- `keyword` is a word that opens the same picker when typed with a colon,
  such as `people:`. It is 2 to 20 lowercase letters and is optional: it
  defaults to the collection name made singular, so `recipes` gives
  `recipe:` and `people` stays `people:`. Typing it is not case sensitive.
  Words that start links, such as `https`, are refused; a collection whose
  name gives such a word gets no keyword unless you name another. The app keeps
  `note:`, `task:` and `event:` for its own notes, tasks and events; an
  extension that also uses one of them is offered alongside them.
- `icon` is optional and names an icon the pill shows in place of the
  prefix, such as `user`, `chef-hat` or `map-pin`. It takes the names in
  [Icons](components.md#icons).
- `collection` is one of the extension's collections.
- `title` and `subtitle` name the record fields shown in the picker.
  `subtitle` is optional.
- `view` is the `id` of the view that opens a record.

When the person types the prefix and then a letter, or the prefix and Tab,
or the keyword, a picker lists the extension's records. A prefix inside
code, in an address or straight after a letter opens nothing. Choosing a
record inserts a link such as
`[@Anna](aquamarine:people/<record id>)`. The editor shows it as a pill
with the record's current name. A rename shows in every note. If
several extensions claim the same prefix, the editor first asks which one
to use, except for `@`: its list holds the records of every extension
that claims it, with notes and tasks. `+` belongs to the app (projects)
and can't be claimed. Each extension can claim a prefix once.

Opening a reference opens the extension's view at the record id, so the
view's `render({ path })` gets the id as its path. Your list rows should
link to `<record id>` for the same reason.

Every linkable thing has a ref, `<extension>/<record id>`. The app's own
notes, tasks, calendar events, projects and routines are linkable too, as
`aquamarine/note-<id>`, `aquamarine/task-<id>`, `aquamarine/event-<id>`,
`aquamarine/project-<id>` and `aquamarine/routine-<id>`. `ui.recordPicker`
suggests notes, tasks, events, projects and routines after extension
records. A project opens as its task list, and a routine on its own page.
Tasks and calendar events have a "Linked" field that links any of these.

Mark each property that holds a ref or a record's id with `x-ref` in the
collection's schema, so the app knows what it links to:

```json
"course_id": { "type": "string", "x-ref": "study/courses" },
"task_id": { "type": "string", "x-ref": "task" }
```

[`ui.form`](components.md#uiform) lists the values it takes. Bump `version`
after adding it.

A property that holds a web address connects the record to the notes, tasks,
events and records with the same one. Give it `"format": "uri"`, or a name
that is `url` or ends in `_url`. A property called `attachment` or `file`, or
an `x-input: image` field, does the same for a workspace file, by its id
(`attachment:<id>` too) or its name.

To show records of your extension that hold refs on the linked record's
page, add `links` to the manifest:

```json
"links": [
  { "collection": "interactions", "fields": ["refs"], "title": "summary", "record": "person_ids" }
]
```

- `collection` is one of the extension's collections.
- `fields` names 1 to 10 fields that hold refs. A field can be a ref
  string, a list of them, or objects containing them (up to 3 levels deep).
- `title` is the field shown as the link's label.
- `record` is optional. It names the field with the id to open instead of
  the record's own id. A list uses its first id. Opening goes through the
  extension's `references` view.
- At most 10 entries. Only the newest 500 records of each collection are
  checked.

The Recipes extension uses
`{ "collection": "recipes", "fields": ["credits"], "title": "name" }`.

To show the other direction, list everything that links to a record:

```js
`<section class="section"><h2>Linked from</h2>${aquamarine.ui.mentions(record.id, { empty: `Nothing links ${name} yet.` })}</section>`
```

`ui.mentions` lists notes, tasks, calendar events and records of
extensions that declare `links`. It needs no scope, and the extension never
sees the notes. Bump `version` and rescan after changing `references` or
`links`. To split a record's page into sections, such as About, Gifts and
Linked from, use [`ui.tabs`](components.md#uitabs).

To show who changed a record and when, add a History button:

```js
aquamarine.ui.history(record.id)
```

It opens the record's History in Activity, with Undo where it works. The
app only shows the button for the extension's own records, and the
extension never sees the changes.

For a note, task or event the extension shows, `ui.marks(id, { kind })`
lists what the person's agents changed in it and what they propose. It
shows only for an extension that can read that kind of record; see
[`ui.marks`](components.md#uimarks).

**Readings.** A reading lets the person start Today's box with a keyword to
hand the rest of the text to the extension. Declare the keyword and the
chip's name in the manifest:

```json
"readings": [
  { "keyword": "recipe", "name": "Import recipe" }
]
```

Then register what it does:

```js
aquamarine.readings.register({
  id: "recipe",
  preview(text) {
    return /^https?:\/\//.test(text) ? { head: "Imports a recipe", parts: [new URL(text).host] } : null;
  },
  async run(text) {
    // Import the page, then open the form.
    await aquamarine.workspace.open("ext/recipes/recipes/new");
  }
});
```

- A keyword is 2 to 20 lowercase letters, digits and dashes, and at most 5
  readings fit in a manifest.
- The extension gets the text only when it starts with the keyword, and
  without the keyword.
- `preview` has 50 ms. When it answers, its line shows under the chips and
  the reading is picked; when it answers null or late, the chip still
  shows, unpicked.
- Enter runs `run` as a command the person started, so it may open a route.

## 8. Images and the calendar

**Images.** `aquamarine.files.put(dataUrl)` stores an image (PNG, JPEG,
WebP or GIF, up to 1 MB) encrypted and returns a handle. Keep the handle
in a record field. Show it with `ui.image(handle, { alt, round })`. Add a
`ui.imageInput(name, { label })` to a form to let the person choose a
photo. It submits a JPEG data URL.

A file is not deleted with the record that has its handle. Save in this
order, so a failure never leaves a record pointing at a missing file:

```js
const photo = await aquamarine.files.put(data.photo);       // 1. store the new file
await aquamarine.records.update("recipes", id, { photo });   // 2. point the record at it
if (before.photo) await aquamarine.files.delete(before.photo).catch(() => {}); // 3. delete the old one
```

When you delete a record, delete its file first. None of these need a
scope. See [ui.imageInput](components.md#uiimageinput) and the save action
in the [recipes extension](../../community/recipes/main.js).

**Calendar.** With `read:calendar` and `write:calendar` in `scopes`, the
extension can put events on the calendar:

```js
await aquamarine.calendar.create({
  title: "Anna's birthday",
  starts_at: start.toISOString(),
  ends_at: end.toISOString(),
  all_day: true,
  recurrence: "yearly",
  record_id: id
});
const events = await aquamarine.calendar.list({ record_id: id });
await aquamarine.calendar.update(events[0].id, { title: "Anna's 30th birthday" });
await aquamarine.calendar.delete(events[0].id);
```

- `recurrence: "yearly"` shows the event on the same date every year.
- `record_id` links the event to one of the extension's records.
  Clicking the event opens the extension's view at that record.
- `list` returns only the extension's own events, or only those with the
  given `record_id`. `update` and `delete` also work only on the
  extension's own events.
- Delete a record's events when you delete the record.

`birthdayEvent` and `syncBirthday` in the
[people extension](../../community/people/main.js) keep one yearly event in
step with a person's birthday: they create it, move it or delete it each
time the person is saved.

## 9. Let MCP clients use the records

Each entry in the manifest's `tools` becomes an MCP tool named
`<id>_<name>`, with dashes in the id turned into underscores:

```json
"tools": [
  { "name": "add", "collection": "books", "action": "create", "description": "Add a book to the reading list. Put only the title in title and the author's full name in author." },
  { "name": "list", "collection": "books", "action": "list", "description": "List the reading list, newest first." }
]
```

This adds `reading_list_add` and `reading_list_list`. The server answers
them itself. No extension code runs there. The `description` is all the
MCP client sees, so say what format each field should have. Bump `version`
and rescan.

A tool works on one collection and one action. A client can do only what
`tools` lists. Leave out `delete` unless a client should be able to
delete. The tools go away when the extension is disabled or uninstalled,
and the records stay. Enabling it again brings the tools back. The `scopes` array covers the extension's own code, not its
tools.

## 10. Settings and events

`aquamarine.settings.get()` and `settings.set(values)` keep up to 64 KB of
JSON for the extension on this device, separately for each workspace.
Signing out removes them. Use records for anything that should sync.

`aquamarine.events.on("change", fn)` runs `fn` when synced data changes.
`events.on("view", fn)` runs when the active tab changes and needs
`read:workspace`. Both return a function that stops listening. Views and
widgets already re-render on these. Most extensions need neither.

## 11. Set up a workflow

An extension can declare up to 5 workflows in the manifest's `workflows`.
Each one is a workflow the person could make in Workflows, with
instructions for their AI model:

```json
"workflows": [
  {
    "id": "weekly",
    "name": "Weekly reading summary",
    "purpose": "write a summary of what you read this week",
    "instructions": "Read the notes changed this week and write a summary of the books mentioned in them.",
    "trigger": "schedule",
    "days": "SU",
    "run_at": "18:00",
    "runs_on": "device"
  }
]
```

- `id`: lowercase letters, digits and underscores, unique in the manifest.
- `name`, `purpose` and `instructions` are required. `purpose` finishes
  the sentence "<Extension> uses it to …", which the person sees before
  pausing it.
- `trigger`: `manual`, `schedule` (with `days`, such as `daily`,
  `weekdays` or `MO,WE`, and `run_at`, `HH:MM`), `interval` (with
  `every_hours`, 1 to 168), `change` (with `on_record`, `Task`,
  `CalendarEvent` or `Page`, and `on_action`, `created`, `updated` or
  `deleted`, `completed` for a task, or `tagged:ready` for a record that
  gets the tag ready; the tag is made if the workspace has none of that
  name, also by an update of the extension after the person renamed it, and
  the workflow then waits for the new, empty tag) or `relative` (with `anchor`,
  `event_start`, `event_end`, `task_due` or `task_overdue`, and `offset_minutes`, the
  minutes after it, negative for before, at most 10080 either way). The
  server keeps it as the workflow's one start, which `GET /workflows`
  lists in `starts`. `call` is refused: only the person lets outside
  clients start a workflow.
- `saves`: `true` saves changes at once; the default asks first.
- `runs_on`: `device` runs it from the person's open app, which sends the
  notes changed since the last run, so it works in an end-to-end
  encrypted workspace without giving the server a key. The notes reach the
  run only when the extension's scopes include `read:notes`; notes that
  changed while they did not are not sent later. Only `manual`,
  `schedule` and `interval` can run on a device. The default is `server`.
  `auto` runs it on the server while every collection its tools reach is
  plain, and on the person's devices while any of them is end-to-end
  encrypted, where it is sent that collection's records inside
  `<device_context>`. The server moves it when encryption is turned on,
  when the extension is installed or updated, and before a due run. It is
  checked as `device` is, so it is refused with a `relative` or `change`
  trigger. `GET /workflows` answers where it runs now in `runs_on`, with
  `runs_on_auto: true`. Only a manifest can say `auto`.

A manifest's workflow is one set of instructions: a tool, `steps`, web
pages and remote servers are not taken from a manifest.

Declaring a workflow sets nothing up. Call
`aquamarine.workflows.ensure("weekly")` from a command or a view's action,
so the person starts it. It needs Use AI on. `workflows.status("weekly")`
says whether it is set up and how its last run went, and
`workflows.run("weekly")`, also from a command or a view's action, starts a
run now.

A run can use only the tools the extension's `scopes` allow, its own
manifest tools, and other extensions' tools with `read:extensions` or
`write:extensions`. `read:extensions:<id>` and `write:extensions:<id>`
allow the tools of extension `<id>` only. It gets no remote servers, web
search or web pages.

### Let the person choose what it reaches

When the extension works with less access but does more with it, let the
person decide with `scopeChoices`: one question, asked when they enable
it and changeable later in Settings, Extensions.

```json
"scopeChoices": {
  "question": "What can Personal reach in your other extensions?",
  "default": "people",
  "options": [
    { "id": "none", "label": "No other extensions", "scopes": [],
      "allows": "Personal reads and writes only your notes.",
      "limits": "It can't see or change People, so what people are to you is not kept up to date." },
    { "id": "people", "label": "People only",
      "scopes": ["read:extensions:people", "write:extensions:people"],
      "allows": "Personal can read and update what people are to you in People.",
      "limits": "It can't see any other extension's records." }
  ]
}
```

A manifest has at most one question, with 2 to 5 options. `id` is
lowercase letters, digits, dashes and underscores, `default` names one of
the options, and `label` (up to 60 characters), `allows` and `limits` (one
plain sentence each, up to 200 characters) are shown under each radio.
The token and the workflow runs get `scopes` plus the picked option's
`scopes`. Write the workflow's instructions so they still work with the
smallest option, for example "Skip this when those tools are not offered".

The person sees the workflow in Workflows, with "From" and the extension's
name under it. They can change its level and the time, and turn it off, but
not delete it. Turning the extension off pauses its workflows, and `ensure`
resumes them. A new version rewrites each workflow's name, instructions
and start, keeps the person's choices, and deletes the ones it no longer
declares. Deleting the extension's registration deletes them.

## 12. Offer templates

`blueprints` in the manifest hands the person a starting set: note
templates, folders, projects, tasks, routines, the extension's own
workflows and saved views. Nothing is added until they ask for it.

```json
"blueprints": [
  {
    "id": "reading_log",
    "name": "Reading log",
    "description": "A note per book, a weekly summary and a reading routine.",
    "notes": [
      { "title": "Book", "body": "# {{title}}\n\nStarted {{date}}\n\n## Notes\n", "folder": "Reading", "template": true }
    ],
    "projects": ["Reading"],
    "tasks": [{ "title": "Pick the next book", "project": "Reading", "checklist": ["Check the library", "Ask a friend"] }],
    "routines": [{ "name": "Evening reading", "days": ["monday", "wednesday", "friday"], "steps": [{ "name": "Read", "minutes": 30 }] }],
    "workflows": ["weekly"]
  }
]
```

- At most 10 blueprints. `id`: lowercase letters, digits and underscores,
  unique in the manifest. `name` (up to 60 characters) is required;
  `description` (up to 200) is optional.
- `notes`, `projects`, `tasks`, `routines` and `views` hold at most 50 items each,
  and a blueprint must hold something.
- A note needs `title`. `body` is up to 64 KB; `{{date}}` and `{{title}}`
  stay in it and are filled in when the person makes a note from it.
  `folder` is a path such as `"Reading/Books"`. `template: true` marks it
  as a template, and `icon` (up to 16 bytes) sets its icon. `kind:
  "canvas"` makes it a canvas, its `body` a [JSON Canvas](https://jsoncanvas.org/spec/1.0/)
  file; `"page"` is the default and any other kind is refused.
- A task's `project` names one of the blueprint's `projects`. `checklist`
  holds up to 20 steps, added as subtasks.
- A routine's `days` are lowercase weekday names, and it has 1 to 20
  `steps`, each with `name` and `minutes` from 1 to 600.
- `workflows` names ids from the manifest's `workflows`.
- `views` holds at most 50 [saved views](../behaviour/tasks/saved-views.md),
  in the shape the app keeps them:

  ```json
  "views": [
    { "name": "Next renewals", "source": { "kind": "records", "collection": "subscriptions" },
      "kind": "table", "columns": ["next_renewal", "amount"], "sort": { "field": "next_renewal" } },
    { "name": "Reading tasks", "source": { "kind": "tasks" }, "kind": "board",
      "group": "column", "filter": { "status": "open", "tag": "reading" } }
  ]
  ```

  `name` (up to 80 characters) and `source` are required. `source.kind`
  is `tasks`, `notes`, `events` or `records`; `records` takes
  `collection`, one of the manifest's own `collections`. `kind` is the
  layout: `table` (the default), `board`, `gallery`, `timeline`,
  `calendar` or `chart`. The settings name fields of the source: `group`
  (a field with choices, tags or text), `date` and `end` (date fields),
  `image` (an `x-input: image` field), `measure` (a number field),
  `subtitle`, `columns` (a list) and `sort` (`{ field, desc }`, where
  `field` may also be `title`). A tasks view's fields are `title`,
  `status`, `priority`, `column`, `project`, `tags`, `day`, `due_on`,
  `scheduled_at` and `duration`; a notes view's `title`, `folder`, `tags`
  and `edited`; an events view's `title`, `starts_at`, `ends_at`,
  `all_day`, `location` and `tags`. A collection's fields are its schema's
  properties as views read them, plus `tags`. Only a tasks view takes a
  `filter`, with the keys of the task filter (`status`, `tag`,
  `project_id`, `when`, `from`, `to`, `by`, `priority`, `text`,
  `made_by`) as text. `when` is `overdue`, `today`, `tomorrow`,
  `this_week`, `next_week`, `this_month` or `next_month` and takes the
  place of `from` and `to`; `by: "due"` compares the due date in place of
  the task's day.
  Only an events view takes a `tag`.
- A view that breaks these rules is not added: the dialog leaves it out
  with a line saying why, and offers the rest of the blueprint.

While the extension is enabled, a blueprint is offered in the extension's
Details dialog in Settings, Extensions, with an "Add" button, and, when it
holds a template the person does not have yet, in "New note from template"
under the extension's name. Adding it shows every item as one change set
the person accepts in whole or in part, and undoes in one step. A note,
project or task with the same name already in the workspace is left out,
and so is a saved view with the same name and source.
What it adds belongs to the person, with no link back to the extension:
they edit it as their own, and it stays when the extension is turned off
or removed. Undo pauses the workflows rather than deleting them.

## What the sandbox allows

The code runs in a Web Worker inside a sandboxed frame. Its only binding to
the app is `aquamarine`.

| Rule | Limit |
| --- | --- |
| Network, storage, other workers | None: `fetch`, `XMLHttpRequest`, `WebSocket`, `indexedDB`, `caches`, `importScripts` and the like are removed |
| DOM | None; return HTML strings |
| `main.js` size | 512 KB |
| Start-up | Must finish loading within 10 s |
| API call | 5 s |
| Widget render | 5 s, output cut at 200 KB |
| View render | 20 s, output cut at 200 KB |
| Command or view action | 2 min |
| Registrations | 10 widgets, 5 views, 20 commands per extension |
| Ids (`kind`, view and command `id`) | Lowercase letters, digits and dashes, up to 40 characters |

A method outside the extension's scopes rejects with an error whose
`scope` property names the missing scope. An update from the index lists
the scopes and AI tools it adds before it installs, and choosing Update
grants them. A version that adds a scope in any other way, such as a
rescanned folder, stops the extension until the person presses "Allow
access" in Settings → Extensions.

An extension with `read:notes` cannot use `tasks.*`, `routines.start` or
calendar writes while notes are end-to-end encrypted. A collection it
declares also stays unsaved until the person encrypts it under Settings →
Encryption; the error shows under the extension's name.

## Debugging

- Errors from loading, registering, or an event handler show in Settings →
  Extensions under the extension's name.
- An error thrown from `render` or `action` shows in place of the widget
  or view.
- There is no console. To inspect a value, render it:
  `<pre class="ext-pre">${escape(JSON.stringify(value, null, 2))}</pre>`.
- "did not answer in time" means a render, call or action ran past its
  limit above.

## Examples

- [word-count](../../community/word-count/main.js): a widget and a command,
  about 40 lines.
- [recipes](../../community/recipes/main.js): a view with list, detail,
  edit and delete paths, forms, toggles and MCP tools.
- [people](../../community/people/main.js): a second records-backed view.
- [personal](../../community/personal/main.js): an index over notes tagged
  `personal`, with a manifest workflow it sets up with `workflows.ensure`,
  runs with `workflows.run` and reports with `workflows.status`.

When it works, follow [Sharing extensions](../../community/CONTRIBUTING.md)
to add it to the index.
