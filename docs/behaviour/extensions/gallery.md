# Extension gallery

## Summary

The server serves a public page at `/extensions` that lists every entry of its community index (`community/index.json`, also served at `/extensions/index.json`). Anyone can open it without an account. It uses the site's header and footer, like `/docs` and `/download`, and no header link is marked as current.

The page has the heading "Extensions", one line naming what extensions add ("Tabs, widgets, commands and MCP tools for Aquamarine."), and a "Write your own" link to the [extension quickstart](../../extensions/quickstart.md). Below that is one row per index entry, in index order. Each row shows:

- the extension's name as a heading;
- "Version X" and "by Author", set apart by space;
- the index's description;
- "Reaches": the scopes its manifest asks for, worded as in the app's permission prompt ("Read notes, Change notes", "Read the workspace's name, layout and open page"), or "Its own records only" when it asks for none;
- "You pick": the labels of the manifest's scope question options ("No other extensions, People only or All extensions"), when it has one;
- "MCP tools": the tool names its manifest adds (`recipes_import`, …), when it has any;
- an outlined "Install" button and a "Source" link to the extension's folder on GitHub;
- the screenshot, when the index entry has a `screenshot`. It sits to the right of the text above 720 px and under it on narrower screens. An entry without one shows the text alone across the row, with no empty frame.

An entry with `"built_in": true`, which is part of the app, is left out: Highlights and Meetings. An index entry the app would refuse (a bad id, no name, a folder outside the community folder) is left out. A missing or unreadable index shows "This server's index lists no extensions." A `screenshot` is used only when it is a `.png` path inside the community folder, because the site's content policy loads images from the server itself.

`/extensions.md` is the same list as Markdown, with full install, manifest and source addresses at the request's origin. `/llms.txt` ends with an "Extensions" section linking it. The docs index lists "Extension gallery" after the docs pages.

## The simple case

A signed-in member opens `/extensions`, reads that Recipes can change tasks and adds four MCP tools, and presses Install. The app opens on Settings → Extensions with the Recipes row in view and asks "Install Recipes?" with "It asks to: change tasks. It can do only these things." They press Install. Recipes is installed and turned on, and a Recipes tab appears on the Collections screen.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Gallery
    Gallery --> SignIn: Install, signed out
    SignIn --> Start: after sign-in
    Gallery --> Start: Install, signed in
    Start --> Settings: /<workspace>/app/settings/extensions/<id>?install=<id>
    Start --> Accounts: no workspace picked
    Settings --> Prompt: the index is loaded
    Prompt --> Installed: Install
    Prompt --> Settings: Cancel
```

### Starting

Install is a link to `/app/start?install=<id>`. Signed out, it goes to the sign-in page, which returns to the same address after sign-in. Signed in, `/app/start` picks the workspace this browser opened last, or the only one, and redirects to `/<workspace>/app/settings/extensions/<id>?install=<id>`. `/<workspace>/start?install=<id>` and `/<workspace>?install=<id>` do the same for a named workspace. An `install` value that is not an extension id (lowercase letters, digits and dashes, 2 to 64 characters, not starting with a dash) is dropped, and the redirect goes to the app as it would without it.

### Ending at once

The app opens Settings → Extensions scrolled to that extension's row and removes `install` from the address before it does anything else, so a reload, Back or a bookmark of the page asks nothing. When the extension is already installed on this device, nothing is asked: the row is in view with its switch.

### Becoming extended

Once the member's role and the index are loaded, the app checks, in order:

1. Not an owner or admin: an error note, "Only the workspace owner and admins can change these." Nothing is installed.
2. This device uses another extension index (Settings → Developer → Extension sources): "Not installed: this device installs extensions from <host>". The gallery lists the server's own index, and an entry with the same id elsewhere can be different code.
3. The id is not in the index: "This server has no such extension".

Otherwise it fetches the manifest and asks "Install <name>?", as Install in Settings does. The prompt always shows, even for an extension that asks for no access ("It asks for no access to your data.") and even when the member approved it on another device, because the link can come from any web page. A manifest with a scope question asks that question instead.

### While extended

The prompt is a dialog and waits for an answer.

### Finishing

Install installs the extension and turns it on, as Settings → Extensions → Available → Install does ([manage extensions](manage-extensions.md)). Cancel installs nothing and leaves the row under Available.

## Modifiers

Install is a plain link. Opening it in a new tab or window behaves the same there. No modifier changes what the app does.

## Cancel and interrupt

| Event | Before the prompt | While the prompt is open |
|---|---|---|
| Escape | Cannot happen: nothing is open. | Closes the prompt and installs nothing. |
| Click outside | Cannot happen: nothing is open. | Same as Escape. |
| Navigate away | The address no longer names the extension, so coming back asks nothing. | Not confirmed. |
| Switch workspace | The other workspace opens without the parameter. Nothing is asked there. | Not confirmed. |
| Window hidden or closed | Nothing is installed. Reopening the tab asks nothing. | Nothing is installed. |
| Server unreachable | The index cannot load: the Available list shows its error note and nothing is asked. | Installing fails with an error note and changes nothing. |
| Signed out | The redirect goes to sign-in and comes back to the install address afterwards. | The extensions stop, as on any sign-out. |
| Key unavailable | No effect: the index and manifests are not encrypted. | No effect. |
| Changed elsewhere | Installed on another device and synced first: treated as installed, nothing is asked. | Not confirmed. |
| Deleted elsewhere | An entry removed from the index: "This server has no such extension". | Not confirmed. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** The gallery needs no account. Installing needs the owner or admin role, as in Settings.

**Encryption.** No interaction. The index and manifests are public files.

**Offline and sync.** The gallery is a server page. Installing works as in Settings and needs the server.

**Other devices and members.** Install from the gallery installs on the device that opened the link. Turning it on applies to the member's other devices as usual.

**History and undo.** Uninstall or the switch in Settings reverses it. There is no Undo note.

**Containers.** The install goes to the workspace that `/app/start` picks, which is the one this browser opened last. With several workspaces and none opened in this browser, the redirect goes to the workspace list and the `install` parameter is lost; the member then installs from Settings.

**Archived and locked state.** No interaction.

## Edge cases

- An index entry with a `screenshot` that is not a same-server `.png` path shows no image.
- Install links open the web app. Whether the desktop app picks them up is not confirmed.

## Design choice

Three layouts were compared with the current index, which has five entries and no screenshots. A and B were rendered at 1280 px, and A also at 390 and 768 px. C was compared on paper:

- **A. One entry per row** (Obsidian's community plugins list, the Raycast Store's list view). Name, meta line, description and facts read top to bottom; a screenshot sits beside the text when there is one.
- **B. A grid of cards** (VS Code Marketplace, Chrome Web Store). Without screenshots, the cards are text boxes of uneven height, and long descriptions such as People's wrap into tall cards beside short ones.
- **C. A table** with columns for name, reach and tools. The descriptions do not fit a table cell on a phone, and the facts are lists of uneven length.

A was picked. It shows the entry's content itself (description, reach, tools) with no helper text, works without screenshots, and is one column on a phone and in a 1/3 tile. Each row has one outlined Install button, so the page has no competing filled buttons beside the header's Download.

## Open questions and verification

- No index entry has a `screenshot` yet. The loop recorder is built (`node script/drive.mjs loop` in `clients/app`, with the loops in `clients/app/script/demos/`), and `.github/workflows/loops.yml` attaches each loop's MP4, WebM and PNG poster to the release. None of them is of an extension. The page is checked without screenshots; the `screenshot` field is tested by unit tests only.
- Checked: unit tests in `routes/community.rs`, the contract cases `site/extension-gallery` and `site/start-install`, the app tests under "a gallery link's ?install=" in `extensions.test.tsx`, and screenshots at 390, 768 and 1280 px in light and dark. Muted text (`--ink-2`) on the light page measures 7.7:1.
- Not checked in a browser: the whole path from Install through sign-in to the prompt in the web app. The redirect and the prompt are each tested on their own.
