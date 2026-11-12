# Verification

A document is `verified` when a person has run its P1 and P2 rows against the running product at the commit in [goal.md](../goal.md) and every row has a result. This folder holds one checklist file per cluster of documents, named after the area: `foundations.md`, `notes.md`, `tasks.md`, and so on. None are written yet; they follow the drafts (goal.md, order of work, step 5).

## Rows

Each checklist file has one table per document, one row per observable claim:

| ID | P | Needs | Claim | Setup | Steps | Expected | Result |
|---|---|---|---|---|---|---|---|

- **ID**: area, document and number, for example `notes/rename-7`.
- **P**: priority.
  - **P1**: an established fact from goal.md, or a suspected bug.
  - **P2**: an ordinary claim.
  - **P3**: a number, colour or timing.
- **Needs**: what the row cannot run without: `desktop`, `web`, `two devices`, `encrypted`, `no key`, `offline`, `member`, `workspace folder`, `published`.
- **Claim**: a link to the section of the document that makes it.
- **Setup**, **Steps**, **Expected**: enough for someone who has not read the document.
- **Result**: `pass`, `fail` or `blocked`, with the date and the platform (for example `pass 2026-11-12 desktop Linux`).

Every Modifiers and Cancel and interrupt cell that is not "No effect." or "Cannot happen." gets a row. Every suspected bug gets a P1 row.

## Running a pass

1. **Check out the commit.** In the source repository, `git rev-parse HEAD` must print the commit in goal.md. If it does not, stop: results from another commit do not count.
2. **Bring the product up.** `cp .env.example .env`, `bin/setup --skip-server`, `bin/dev`. Sign in as `sam@aquamarine.test` (the demo workspace) at `http://localhost:3000`. For desktop rows, `cd clients/app && pnpm tauri dev`. Run one build at a time.
3. **Prepare the setups the rows need.**
   - *Two devices*: the desktop app and the web app, or two browser profiles, signed in as the same person to the same workspace.
   - *Member*: a second person invited to the workspace.
   - *Encrypted*: a second workspace with encryption turned on under Settings, Account key. *No key*: a device signed in to it but not approved.
   - *Offline*: stop `bin/dev`, or use the browser's offline mode for the web app.
   - *Signed out by the server*: remove the device's session from another device under Settings.
   - *Workspace folder*: the desktop app with a folder chosen; inspect it with a file manager or a terminal.
   - *Published*: a published note, opened in a private browser window as a visitor.
4. **Run P1 rows, then P2, then P3.** Record each result in the row as you go.
5. **File every fail.** Add it to [bug-triage.md](../bug-triage.md), or to the existing entry with the same cause. A fail may mean the document is wrong rather than the product; say which in the triage entry, and if the document is wrong, fix the document and mark the row `pass` with a note.
6. **Update the coverage table.** When all P1 and P2 rows of a document have a result other than `blocked`, mark it `verified` in the [README](../README.md#coverage).

## Engines

The desktop app runs in a different web engine on each system: WebKitGTK on Linux, WebView2 on Windows, WKWebView on macOS. Rows that depend on focus, key or pointer events (marked `desktop` in Needs) are run on each system the release supports, and the Result names the system.

## What a pass does not cover

Record at the top of each checklist file which platforms, roles and setups were not available during the pass. A row not run is `blocked`, never left empty.
