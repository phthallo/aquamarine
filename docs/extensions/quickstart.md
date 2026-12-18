# Extension quickstart

In about ten minutes and 50 lines, this page builds a reading list: books stored as records, a tab to add and edit them, a palette command, and MCP tools so an agent can add books too. The finished code is in [community/examples/reading-list](../../community/examples/reading-list/manifest.json). [Writing extensions](guide.md) covers each part at length.

## Before you start

You need the desktop app with a workspace folder chosen (Settings → Workspace → Folder). The app loads extensions under development from `<workspace folder>/.aquamarine/extensions/<id>/`. Make the folder `.aquamarine/extensions/reading-list/` there. Each step below adds to one of its two files.

## 1. Write the manifest

Save this as `manifest.json`:

```json manifest.json
{
  "id": "reading-list",
  "name": "Reading list",
  "version": "0.1.0",
  "minAppVersion": "0.1.0",
  "description": "Books to read, as a tab with a form, a command that opens the next unread book, and MCP tools to add and list books.",
  "capture": "A book the user wants to read: add it with reading_list_add.",
  "author": "You",
  "scopes": [],
  "main": "main.js",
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
  },
  "tools": [
    { "name": "add", "collection": "books", "action": "create", "description": "Add a book to the reading list. Put only the title in title and the author's full name in author." },
    { "name": "list", "collection": "books", "action": "list", "description": "List the reading list, newest first. read is true for books already read." }
  ]
}
```

`collections` declares the `books` collection. The server checks every record against its JSON Schema, and the person can encrypt the collection end to end without any change to your code. `tools` turns two actions on that collection into the MCP tools `reading_list_add` and `reading_list_list`. The server answers them itself, so no extension code runs there. `scopes` stays empty because an extension reads and writes its own records without one. `capture` tells the assistant that a book mentioned in capture (Today's tray) goes on the list ([take entries from capture](guide.md#take-entries-from-capture)).

## 2. Add the tab

Start `main.js` with one call to `ui.crud`:

```js main.js
aquamarine.ui.crud({
  id: "books",
  name: "Reading list",
  icon: "book",
  collection: "books",
  singular: "book",
  subtitle: (book) => book.data.author,
  filters: [
    { id: "read", label: "Status", options: [{ value: "no", label: "Unread" }, { value: "yes", label: "Read" }],
      match: (book, value) => !!book.data.read === (value === "yes") }
  ]
});
```

This registers a "Reading list" tab in the sidebar with a searchable list, a Status filter, a form built from the schema, a page for each book, and Delete with Undo. [ui.crud](components.md#uicrud) lists its other options.

## 3. Add a command

Add this below it in `main.js`:

```js main.js
aquamarine.commands.register({
  id: "next",
  name: "Open the next book",
  async run() {
    const books = await aquamarine.records.list("books");
    const next = books.find((book) => !book.data.read);
    await aquamarine.workspace.open(`ext/reading-list/books/${next ? next.id : "new"}`);
  }
});
```

The palette (Alt+K, or ⌘K on macOS) lists it as "Reading list: Open the next book". It opens a book you haven't read yet. With every book read, it opens the form for a new one.

## 4. Load it

1. Open Settings → Developer and press Rescan under "Extension sources".
2. Open Settings → Extensions. Reading list is under "Installed", from the workspace folder. Turn its switch on and confirm.
3. Open Reading list in the sidebar, press `n` and add a book.

After each change to either file, press Rescan again. When you change `collections` or `tools`, also raise `version` (to `0.2.0`, say), because the app registers them with the server only for a new version.

## 5. Try the MCP tools

Connect an MCP client to your server ([MCP server](/docs/mcp) has the steps for each client) and ask it to add *Piranesi* by Susanna Clarke to your reading list. It calls `reading_list_add`, and the book shows in the tab. Ask what is on your reading list and it calls `reading_list_list`. Turning the extension off removes both tools and keeps the books.

## Next

- [Writing extensions](guide.md): widgets, views you draw yourself, links from notes, workflows.
- [Extension components](components.md): forms, tables, pickers and charts.
- [Extension API](api.md): every method and scope.
- [Sharing extensions](../../community/CONTRIBUTING.md): getting into the community index and the [extension gallery](/extensions).
