# Contributing an extension

The community index is `index.json` in this folder. Every Aquamarine
server serves its copy at `/extensions/index.json`, and the app can point
at any other copy from Settings → Developer → Extension sources → Index → Change.

New to extensions? Start with the [quickstart](../docs/extensions/quickstart.md),
which builds a small one in about 50 lines, then [Writing extensions](../docs/extensions/guide.md),
which covers each part step by step. The community extensions are listed with
an Install link in the gallery at `/extensions` on every server.

## What an extension is

A folder with two files:

- `manifest.json`, described below.
- The entry script named by `main` (default `main.js`). It runs in a
  sandbox with one binding, `aquamarine`, and nothing else: no `fetch`, no
  DOM, no storage. Everything it does goes through the API in
  [API reference](../docs/extensions/api.md).

```json
{
  "id": "word-count",
  "name": "Word count",
  "version": "1.0.0",
  "minAppVersion": "0.1.0",
  "description": "What it does, in one sentence.",
  "author": "You",
  "scopes": ["read:notes"],
  "main": "main.js"
}
```

- `id`: lowercase letters, digits and dashes. It is the folder name and
  must be unique in the index.
- `version` and `minAppVersion`: `major.minor.patch`. The app refuses an
  extension whose `minAppVersion` is newer than itself.
- `scopes`: only what the extension needs. The person sees this list when
  enabling it, and the token the extension gets has exactly these scopes.
  Methods outside them fail with a scope error.
- `parts` and `partOf` (optional): an extension made of two, each with its
  own token, such as Study, whose part Flashcards reads notes. The whole
  names the part with the scopes it may ask for
  (`"parts": { "flashcards": ["read:notes"] }`), and the part names the whole
  (`"partOf": "study"`), also in its index entry. They are on and off
  together, and each may read the other's records as
  `<extension>/<collection>`. In a view, a `data-go` that starts with `ext/`
  opens the other's view.
- `capture` (optional): one line of at most 300 characters saying which
  entries written in capture belong in the extension and which tool stores
  them. Leave it out when none do. See
  [take entries from capture](../docs/extensions/guide.md#take-entries-from-capture).

A tab's create actions go in its header at the top right in every state,
each as the plus icon and "New <thing>", and never in its empty state.
See [create actions](../docs/extensions/components.md#create-actions); a
test checks every extension in the index.

## Storing data and adding MCP tools

An extension that keeps its own data declares `collections`: each has a
JSON Schema that every record must match. `tools` then turns actions on a
collection into MCP tools, so a client such as Claude can read and write
that data. No extension code runs on the server. The server stores the
records (encrypted at rest), validates them against the schema and answers
the tools itself. See the [recipes manifest](recipes/manifest.json) for a
full example.

```json
{
  "collections": {
    "recipes": { "description": "One recipe.", "schema": { "type": "object", "required": ["name"], "properties": { "name": { "type": "string" } } } }
  },
  "tools": [
    { "name": "import", "collection": "recipes", "action": "create", "description": "Save a recipe read from a web page." }
  ]
}
```

- At most 5 collections and 20 tools. Collection and tool names are
  lowercase letters, digits and underscores. A schema is at most 32 KB, its
  root is `"type": "object"`, and `$ref` may only point inside it (`#/...`).
- `action` is one of `list`, `get`, `create`, `update` or `delete`. The MCP
  tool is named `<id>_<name>` with dashes in the id turned into underscores,
  such as `recipes_import`, and must not clash with another tool.
- The tool's `description` is what the MCP client reads to decide how to
  fill the record, so spell out the format you want there.
- In the app, the extension reads and writes its records with
  `aquamarine.records.*` and its own token; it needs no scope for that.
  It shows them in a tab with `aquamarine.views.register`.
- Uninstalling an extension removes its tools but keeps its records.
  Installing it again brings them back.

## Links, images and the calendar

- `references` lets notes link to an extension's records. Each entry has a
  one-character `prefix` (one of `@ % & ^ ~ $ !`), a declared `collection`,
  `title` and optional `subtitle` fields to show in the picker, and the
  `view` that opens a record. An extension claims a prefix once. If
  several extensions claim the same one, the editor asks which to use. See
  the [people manifest](people/manifest.json).
- `aquamarine.files.put` stores an encrypted image (up to 1 MB) and
  returns a handle to keep in a record. It needs no scope. Files are not
  deleted with their record.
- `aquamarine.calendar.*` needs `read:calendar` and `write:calendar`, and
  an extension can only change its own events.

Before opening a pull request, check that the extension:

- requests only the scopes it uses, and says why in the pull request;
- deletes its image files and calendar events when it deletes the record
  they belong to;
- saves a replaced image in this order: put the new file, update the
  record, then delete the old file;
- raises `version` when `collections`, `tools` or `references` change.

## Adding it to the index

1. Put the folder next to this file, named after its `id`.
2. Add an entry to `index.json` with `id`, `name`, `description`, `author`,
   `version` (the manifest's) and `url` (the folder, relative to the index,
   with a trailing slash), and `sha256`, the SHA-256 of the entry script in
   lowercase hex (`sha256sum main.js`). When you release a change, raise
   `version` in both files and update `sha256`. Installed copies show Update
   when the index's version is newer. Install refuses code that doesn't
   match `sha256`, and a person's other devices install the extension by
   themselves only when it has one. `screenshot` is optional: a PNG path
   relative to the index, inside your folder (`my-extension/screenshot.png`),
   shown beside the entry in the gallery at `/extensions`. The gallery lists
   every entry, with or without one.
3. Run the client tests from `clients/app` with `pnpm test`; they install
   every entry of the index and check its manifest.
4. Open a pull request. Say what the extension does and why it needs each
   scope.

## Trying it locally

Unpack the folder into `<workspace folder>/.aquamarine/extensions/<id>/` and press
Rescan folder in Settings → Extensions. Folder extensions load before the
index and cannot be uninstalled from the app. To remove one, delete the folder.
