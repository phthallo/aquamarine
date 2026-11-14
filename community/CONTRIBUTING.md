# Contributing an extension

The community index is `index.json` in this folder. The app reads it from
`<server>/extensions/index.json`, and it can read any other copy: open
Settings → Integrations → Extensions and use Change index. The server does
not serve this folder or its index yet, so until it does, point Change index
at a copy you host.

New to extensions? Start with [Writing extensions](../docs/extensions/guide.md),
which builds one step by step.

## What an extension is

A folder with two files:

- `manifest.json`, described below.
- The entry script named by `main` (default `main.js`). It runs in an
  embedded JavaScript engine with one binding, `aquamarine`, and nothing
  else: no `fetch`, no DOM, no storage. Everything it does goes through the
  API in [API reference](../docs/extensions/api.md). Its screens are trees of
  the app's components, built with `aquamarine.ui`; see
  [Components](../docs/extensions/components.md).

Extensions run in the desktop app only. There is no build step: the app
runs the script as written. Keep it in one file of at most 512 KiB.

```json
{
  "id": "word-count",
  "name": "Word count",
  "version": "2.0.0",
  "minAppVersion": "0.1.0",
  "description": "What it does, in one sentence.",
  "author": "You",
  "scopes": ["read:notes"],
  "main": "main.js"
}
```

| Key | Rule |
| --- | --- |
| `id` | Required. 2 to 64 lowercase letters, digits and dashes, not starting with a dash. It is the folder name and must be unique in the index. `aquamarine` is reserved. |
| `name` | Required. At most 60 characters. |
| `version` | Required. `major.minor.patch`. |
| `minAppVersion` | Required. `major.minor.patch`. The app refuses an extension whose `minAppVersion` is newer than itself. |
| `description` | Optional. At most 300 characters. |
| `author` | Optional. At most 100 characters. |
| `scopes` | Optional list. Each must be one of the scopes in the [API reference](../docs/extensions/api.md#scopes). |
| `main` | Optional. A `.js` file in the folder, at most 100 characters. Defaults to `main.js`. |
| `collections`, `tools` | Optional. See below. |
| `references`, `links` | Optional lists, kept as written. At most 10 `links`. |

Ask only for the scopes the extension uses. The person sees the list when
enabling it, and the token the extension gets has exactly these scopes.
Methods outside them fail with a scope error. If a later version asks for
more, the app holds it until the person presses Allow access.

## Storing data and adding MCP tools

An extension that keeps its own data declares `collections`: each has a
JSON Schema that every record must match. `tools` then turns actions on a
collection into MCP tools, so a client such as Claude can read and write
that data. No extension code runs on the server; the server stores the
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
  lowercase letters, digits and underscores, starting with a letter, up to
  31 characters. A schema is at most 32 KB, its root is
  `"type": "object"`, and `$ref` may only point inside it (`#/...`).
- `action` is one of `list`, `get`, `create`, `update` or `delete`. The MCP
  tool is named `<id>_<name>` with dashes in the id turned into underscores,
  such as `recipes_import`, and must not clash with another tool.
- The tool's `description` is what the MCP client reads to decide how to
  fill the record, so spell out the format you want there.
- The extension reads and writes its records with `aquamarine.records.*`
  and needs no scope for that. The app does not answer `records.*` yet, so
  an extension that depends on them, such as Recipes and People, does not
  work in the app yet. The tests run it.
- The app registers collections and tools with the server when the person
  enables the extension. It does not remove them when the extension is
  disabled or uninstalled.

## Links, files and the calendar

- `references` lets notes link to an extension's records. Each entry has a
  one-character `prefix` (one of `@ % & ^ ~ $ !`), a declared `collection`,
  `title` and optional `subtitle` fields, and the `view` that opens a
  record. See the [people manifest](people/manifest.json). The app does not
  read `references` or `links` yet, and the kit has no node for a record
  picker or for what links to a record.
- `aquamarine.files.put` stores an encrypted image (up to 1 MB) and
  returns a handle to keep in a record. It needs no scope. Files are not
  deleted with their record. The kit has no node that shows an image.
- `aquamarine.calendar.*` needs `read:calendar` and `write:calendar`, and
  an extension can only change its own events.

Before opening a pull request, check that the extension:

- requests only the scopes it uses, and says why in the pull request;
- deletes its image files and calendar events when it deletes the record
  they belong to;
- raises `version` when the code, `collections`, `tools` or `references`
  change.

## Adding it to the index

1. Put the folder next to this file, named after its `id`.
2. Add an entry to `index.json` with `id`, `name`, `description`, `author`,
   `version` (the manifest's) and `url` (the folder, relative to the index,
   with a trailing slash). When you release a change, raise `version` in
   both files; installed copies show "Update to X" when the index's is newer.
3. Add a case to `crates/aquamarine-ext/tests/community.rs`. The tests load
   the extension's manifest and code in the real runtime against an
   in-memory stand-in for the app, draw its widgets and views, and press its
   buttons. Run them with `cargo test -p aquamarine-ext`.
4. Open a pull request. Say what the extension does and why it needs each
   scope.

When the app installs an entry, it reads `<url>manifest.json` and
`<url><main>`, checks that the manifest's `id` is the entry's, and saves
both in its data folder under `extensions/<id>/`.

## Trying it locally

Serve this folder over http or https. In the app, open Settings →
Integrations → Extensions, enter the address of `index.json` under Change
index, and press Install on your extension, then Enable. Leave the address
empty to go back to the server's own index.

Loading an extension from a workspace folder is not supported.
