# Writing an extension

This guide builds a small extension, a reading list, one piece at a time:
a widget, a form, a command, a tab, and records that MCP clients can add
to. The full method and scope lists are in the [API reference](api.md); the
components you can draw are in [Components](components.md); the manifest
rules and how to get into the community index are in
[Sharing extensions](../../community/CONTRIBUTING.md).

## What you need

- The desktop app. Extensions run only there. The web client does not run
  them.
- A checkout of the repository, to add your extension to `community/` and
  test it.
- A text editor. There is no build step: the app runs your one JavaScript
  file as it is. Write plain JavaScript, or bundle into one file yourself.

An extension is a folder with `manifest.json` and one script. The script
runs in an embedded JavaScript engine on its own thread. Its only binding
to the app is `aquamarine`. There is no `fetch`, no DOM and no browser
storage.

## 1. Make the folder and manifest

Create `community/reading-list/manifest.json`:

```json
{
  "id": "reading-list",
  "name": "Reading list",
  "version": "0.1.0",
  "minAppVersion": "0.1.0",
  "description": "Books to read, as a widget.",
  "author": "You",
  "scopes": [],
  "main": "main.js"
}
```

The folder name must match `id`. Leave `scopes` empty until the code calls
something that needs one; the person sees every scope when they enable the
extension. `minAppVersion` must not be newer than the app, or the app
refuses the extension.

## 2. Add a widget

Create `community/reading-list/main.js` next to the manifest:

```js
const ui = aquamarine.ui;

aquamarine.widgets.register({
  kind: "summary",
  name: "Reading list",
  render() {
    return ui.empty({ text: "Nothing to read yet." });
  }
});
```

`render` returns a tree built with `aquamarine.ui`, or a promise of one. A
tree is plain data: `ui.empty({ text })` is
`{ "empty": { "text": "..." } }`. The app checks it and draws it in the
person's theme. If the tree breaks a rule, the widget shows an error that
names the path of the problem. [Components](components.md#ui-builders)
explains the builders, and the kit reference lists every node and prop.

## 3. Try it

You have two ways to run the code. Neither needs a build.

**In the real runtime, with a test.** Add a case to
`crates/aquamarine-ext/tests/community.rs`. The file starts your extension
in the same engine the app uses, with an in-memory stand-in for the app.
It renders widgets and views, presses buttons, submits forms and checks the
trees and the records that result. Run it with
`cargo test -p aquamarine-ext`.

**In the app, through an index.** Add an entry to `community/index.json`
([Sharing extensions](../../community/CONTRIBUTING.md#adding-it-to-the-index)
lists the fields), serve the `community` folder over http or https, and in the app
open Settings → Integrations → Extensions. Press Change index, enter the
address of your `index.json`, and press Install on the extension. Press
Enable and confirm. Then open the widget tray and add "Reading list" to a
pane.

Installing again replaces the copy only when the index lists a newer
`version`. Raise `version` in the manifest and in the index each time you
change the code, and press "Update to X".

If the code throws while it loads, or the manifest breaks a rule, the
extension shows a "Failed" badge and the reason in Settings → Integrations
→ Extensions.

Workspace-folder extensions, loaded from `.aquamarine/extensions/`, are not
supported. An extension is installed from an index only.

## 4. Respond to the person

A tree can hold forms and buttons. When the person uses one, the app calls
the widget's `action(name, data, { size })`. Add a form that saves a title
in the extension's settings, which stay on this device:

```js
const ui = aquamarine.ui;

aquamarine.widgets.register({
  kind: "summary",
  name: "Reading list",
  async render() {
    const { books = [] } = await aquamarine.settings.get();
    return ui.stack([
      books.length
        ? ui.list({ label: "Books", items: books.map((title) => ({ title, value: title })) })
        : ui.empty({ text: "Nothing to read yet." }),
      ui.form([ui.textField({ name: "title", label: "Title", required: true })],
        { label: "Add a book", action: "add", submit: "Add" })
    ]);
  },
  async action(name, data) {
    if (name !== "add") return;
    const { books = [] } = await aquamarine.settings.get();
    await aquamarine.settings.set({ books: [...books, data.title] });
    return { toast: `Added ${data.title}` };
  }
});
```

- `name` is the action id from the tree. `data` is the object of the form's
  fields for a form submit. For a button, a list row or an input outside a
  form, it is `{ value }`, and `value` is always a string.
- The widget draws again after each action. The app does not show `toast`
  or follow `go` from a widget yet.
- An action may also return `{ go: "path" }` in a view, to show another
  path.
- Settings hold at most 64 KB of JSON. Use records for more data, or for
  data that MCP clients should reach.

## 5. Add a command

A command is a named action. Register it with an id:

```js
aquamarine.commands.register({
  id: "clear",
  name: "Clear the reading list",
  async run() {
    await aquamarine.settings.set({ books: [] });
    return { toast: "Cleared" };
  }
});
```

A widget can run a command from a button. Give the button an `action` equal
to the command's id, and give the widget no `action` function, or handle
that name in the function yourself:

```js
ui.button({ label: "Clear", action: "clear" })
```

If the widget has an `action` function, it receives every event, and the
command with that id does not run unless you call your own code. The app
does not list commands in the palette yet.

`workspace.open(route)` moves the person to a route, such as `today`. It
works only while a command or an action runs, so an extension cannot move
the person on its own.

## 6. Store records

Declare a collection in the manifest. The server checks every record
against its JSON Schema and stores it encrypted:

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

Raise `version` whenever `collections` or `tools` change. The app registers
them with the server when the person enables the extension, or presses
Allow access. Updating an extension does not register them again, so after
an update that changes them, press Disable and then Enable.

The extension reads and writes its own records without any scope:

```js
const books = await aquamarine.records.list("books");
const book = await aquamarine.records.create("books", { title: "Piranesi", author: "Susanna Clarke" });
await aquamarine.records.update("books", book.id, { read: true });
```

A record is `{ id, collection, data, created_at, updated_at, ... }`; your
fields are under `data`. `update` merges, and a field set to `null` is
removed. A collection holds up to 5000 records of up to 256 KB each. A call
with a collection the manifest does not declare is refused.

The app does not answer `records.*` yet, so these calls reject there with
"not available in this version of the app yet". The same code runs in the
test host in `crates/aquamarine-ext/tests/community.rs`.

## 7. Add a tab

A view is a tab with its own paths. `render({ path, size })` returns the
tree for a path, and `action(name, data, { path })` handles events. Paths
are segments of letters, digits, `-` and `_` separated by `/`; the empty
path is the view's root.

```js
aquamarine.views.register({
  id: "books",
  name: "Reading list",
  icon: "book",
  async render({ path }) {
    if (path === "new") {
      return ui.stack([
        ui.backButton({ label: "Reading list", action: "back" }),
        ui.form([
          ui.textField({ name: "title", label: "Title", required: true }),
          ui.textField({ name: "author", label: "Author" })
        ], { label: "Add a book", action: "add", submit: "Add", cancel: "back" })
      ]);
    }
    const books = await aquamarine.records.list("books");
    return ui.stack([
      ui.row([ui.button({ label: "Add a book", variant: "primary", action: "new" })]),
      ui.list({
        label: "Books",
        empty: "No books yet.",
        action: "toggle",
        items: books.map((b) => ({
          title: b.data.title,
          subtitle: b.data.author || "",
          trailing: b.data.read ? "Read" : "",
          value: b.id
        }))
      })
    ]);
  },
  async action(name, data) {
    if (name === "new") return { go: "new" };
    if (name === "back") return { go: "" };
    if (name === "add") {
      await aquamarine.records.create("books", { title: data.title, ...(data.author ? { author: data.author } : {}) });
      return { go: "", toast: "Added" };
    }
    if (name === "toggle") {
      const book = await aquamarine.records.get("books", data.value);
      await aquamarine.records.update("books", book.id, { read: !book.data.read });
    }
  }
});
```

`icon` is one of `chef-hat`, `users`, `book`, `heart`, `star` or `box`. The
app opens no views yet: it registers them but has no tab for them. Only
widgets show in panes today. Test a view with a case in
`community.rs`, as the recipes and people tests do.

Use [`ui.tabs`](components.md#uitabs) to split a record's page into
sections, and keep the chosen tab in the path, such as `<record id>/gifts`.
The people extension does this.

## 8. Link records

A collection can be linked from notes, tasks and calendar events. Add
`references` to the manifest:

```json
"references": [
  { "prefix": "@", "icon": "user", "collection": "people", "title": "name", "subtitle": "nickname", "view": "people" }
]
```

- `prefix` is one character from `@ % & ^ ~ $ !`.
- `collection` is one of the extension's collections.
- `title` and `subtitle` name the record fields shown in a picker.
  `subtitle` is optional.
- `view` is the `id` of the view that opens a record.

To show the records of your extension that hold refs on a linked record's
page, add `links`:

```json
"links": [
  { "collection": "interactions", "fields": ["refs"], "title": "summary", "record": "person_ids" }
]
```

At most 10 entries are accepted. The app keeps both lists as written, but
nothing in the app reads them yet: there is no reference picker, and there
is no node that shows what links to a record. Declare them only to prepare
an extension for when there is.

## 9. Calendar and files

With `read:calendar` and `write:calendar` in `scopes`, the extension can put
events on the calendar:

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
- `list`, `update` and `delete` work only on the extension's own events.
- Delete a record's events when you delete the record.

`aquamarine.files.put(dataUrl)` stores an encrypted image of up to 1 MB and
returns a handle to keep in a record. A file is not deleted with the record
that holds its handle, so delete it yourself. The kit has no node that draws
an image or lets the person choose one, so an extension cannot show or
collect images yet.

The app does not answer `calendar.*` or `files.*` yet. `birthdayEvent` and
`syncBirthday` in the [people extension](../../community/people/main.js)
show how to keep one yearly event in step with a person's birthday.

## 10. Let MCP clients use the records

Each entry in the manifest's `tools` becomes an MCP tool named
`<id>_<name>`, with dashes in the id turned into underscores:

```json
"tools": [
  { "name": "add", "collection": "books", "action": "create", "description": "Add a book to the reading list. Put only the title in title and the author's full name in author." },
  { "name": "list", "collection": "books", "action": "list", "description": "List the reading list, newest first." }
]
```

This adds `reading_list_add` and `reading_list_list`. The server answers
them itself; no extension code runs there. The `description` is all the
MCP client sees, so say what format each field should have. A tool works on
one collection and one action, so a client can do only what `tools` lists.
Leave out `delete` unless a client should be able to delete. At most 20
tools are accepted.

The tools are registered when the person enables the extension. The app
does not remove the registration when the extension is disabled or
uninstalled, so the tools stay on the server with the records. The `scopes`
array covers the extension's own code, not its tools.

## 11. Settings and events

`aquamarine.settings.get()` and `settings.set(values)` keep up to 64 KB of
JSON for the extension on this device only. Use records for anything that
should sync.

`aquamarine.events.on("change", fn)` runs `fn` when the app redraws its
extensions after synced data changed. `events.on("view", fn)` is for the
active tab changing and needs `read:workspace`; the app does not send it
yet. Both return a function that stops listening. Widgets draw again on a
change by themselves, so most extensions need neither.

## What the sandbox allows

The code runs in an embedded JavaScript engine (QuickJS) on its own
thread. Its only binding to the app is `aquamarine`.

| Rule | Limit |
| --- | --- |
| Network, storage, DOM, timers that reach out | None |
| `main.js` size | 512 KiB |
| Memory | 32 MiB |
| Start-up | Must finish running the top level of the code in 5 s |
| Widget render | 5 s |
| View render | 20 s |
| Command or action | 2 min |
| Event handler | 5 s |
| A render's tree | At most 200 KB as JSON, 500 nodes and 6 levels |
| Registrations | 10 widgets, 5 views, 20 commands per extension |
| Ids (`kind`, view and command `id`) | Lowercase letters, digits and dashes, up to 40 characters |

A call outside the extension's scopes rejects with an error whose `scope`
property names the missing scope. A call that runs past its deadline is
interrupted.

A new version that asks for more scopes than the person allowed does not
run. It stays installed, and its row in Settings → Integrations →
Extensions shows "This version also asks to: ..." and an Allow access
button. Allow access shows the scopes again, then replaces the extension's
token with one that holds them.

## Debugging

- If the code fails to start, the extension's row shows a Failed badge and
  "Did not start: <reason>".
- An error thrown from `render` or `action` shows in place of the widget,
  as an error notice.
- There is no console. To inspect a value, render it:
  `ui.text(JSON.stringify(value, null, 2), { style: "pre" })`.
- "the extension did not answer in time" means a render, call or action ran
  past its limit above.
- A tree the app refuses names the path of the problem, such as
  `/stack/children/2/button/variant`.

## Examples

- [word-count](../../community/word-count/main.js): a widget and a command,
  about 40 lines. It works in the app today.
- [recipes](../../community/recipes/main.js): a view with list, detail,
  edit and delete paths, forms, a table and MCP tools.
- [people](../../community/people/main.js): a second records-backed view,
  with calendar events and tasks.

Recipes and People need `records.*`, which the app does not answer yet, so
they run in the tests and not in the app. When your extension works, follow
[Sharing extensions](../../community/CONTRIBUTING.md) to add it to the
index.
