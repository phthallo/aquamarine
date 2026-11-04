# Contributing an extension

The community index is `index.json` in this folder. Every Aquamarine
server serves its copy at `/extensions/index.json`, and the app can point
at any other copy from Settings → Extensions → Change index.

## What an extension is

A folder with two files:

- `manifest.json`, described below.
- The entry script named by `main` (default `main.js`). It runs in a
  sandbox with one binding, `aquamarine`, and nothing else: no `fetch`, no
  DOM, no storage. Everything it does goes through the API in
  [docs/extensions/api.md](../docs/extensions/api.md).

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

- `id`: lowercase letters, digits and dashes; it is the folder name and
  must be unique in the index.
- `version` and `minAppVersion`: `major.minor.patch`. The app refuses an
  extension whose `minAppVersion` is newer than itself.
- `scopes`: only what the extension needs. The person sees this list when
  enabling it, and the token the extension gets has exactly these scopes.
  Methods outside them fail with a scope error.

## Adding it to the index

1. Put the folder next to this file, named after its `id`.
2. Add an entry to `index.json` with `id`, `name`, `description`, `author`
   and `url` (the folder, relative to the index, with a trailing slash).
3. Run the client tests from `clients/app` with `pnpm test`; they install
   every entry of the index and check its manifest.
4. Open a pull request. Say what the extension does and why it needs each
   scope.

## Trying it locally

Unpack the folder into `<vault>/.aquamarine/extensions/<id>/` and press
Rescan folder in Settings → Extensions. Folder extensions load before the
index and cannot be uninstalled from the app; remove the folder instead.
