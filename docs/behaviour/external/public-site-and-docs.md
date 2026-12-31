# Public site and docs

## Summary

The server serves a public home page at `/` and documentation under `/docs`. Anyone can open them without an account. The home page introduces Aquamarine under the heading "One memory for you and your agents", on a dusk-coloured band with a grain texture and a few star dots. The header offers "Sign in" (or "Open app" when the visitor is already signed in). Signed out, the page has a filled "Try the demo" button, an outlined "Open in browser" button and a "Host your own" link; signed in, a filled "Open in browser" button and an outlined "Host your own" button. Then come a sample app window with an agent beside it, what agents do, sections of tabs and tiles that show copies of the app on sample data, how to connect an agent and host a server, and five questions. The docs describe using the app, self-hosting, the REST API, the MCP server, publishing, and how to write extensions.

The docs list at `/docs` has eleven pages, in this order: Using Aquamarine, REST API, MCP server, Publishing, Install, Self-hosting, Extension quickstart, Writing extensions, Extension components, Extension API and Sharing extensions, followed by a link to the [extension gallery](../extensions/gallery.md) at `/extensions`. The last five are `docs/extensions/quickstart.md`, `guide.md`, `components.md`, `api.md` and `community/CONTRIBUTING.md`, rendered by the server. The REST API page lists every route with a description. A table wider than the page scrolls sideways instead of cutting off its cells. Below 720 px the docs list and the page's headings are two closed pickers above the page, "Docs" with the current page and "On this page", so a page opens on its title; Enter or Space on a picker opens it. An unknown docs address gives a 404: in a browser, the docs layout with its nav and "No docs page at this address", with a link to the overview; for a `.md` address or a request that asks for JSON, `{"error":"not found"}`.

## The simple case

A visitor opens the server's address. The page says "One memory for you and your agents", with "Try the demo", "Open in browser" and "Host your own". They choose "Host your own", read "Self-hosting", and use the "On this page" list to jump to "Configure". They never sign in.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Home
    Home --> Docs: Host your own, Docs link or header link
    Home --> SignIn: Open in browser or header Sign in (accounts list when signed in)
    Home --> DemoApp: Try the demo (signed out)
    Home --> Demo: use the app window or a tab list
    Demo --> Home: leave it
    Docs --> DocsPage: choose a page
    DocsPage --> Docs: Overview
    DocsPage --> DocsPage: On this page link (jumps to a heading)
```

### Starting

Opening `/`, `/docs` or `/download`. Nothing is asked of the visitor. Every public page has the same header, footer, page width and type sizes. The header has "Agents" and "Self-host", which go to those parts of the home page, "Docs", "GitHub", "Sign in" or "Open app", and a filled "Download" button. On `/download` that button is outlined and marked as the current page. On phones the links, Download and the theme picker sit in the menu button. The home page has no download button of its own beyond the header's; the Android APK is offered on `/download` only. The footer's Docs column links Using Aquamarine, Overview, REST API, MCP server and Extensions.

`/download` shows the block for the visitor's system first. When the latest release has the Android APK, an Android visitor sees "Aquamarine for Android" with a filled "Download APK" button, an outlined "Open in browser" button and a "How to install" link, and the "All builds" table has an "Android, 64-bit ARM" row. A release without the APK shows that row as "Not built yet", and Android visitors get "No phone app yet." with "Open in browser", as iPhone and iPad visitors always do. The table of server files also has the `aq` command line for Linux and macOS, each only when the latest release has it.

### Ending at once

Leaving the page. Nothing is stored on the server. The visitor's theme choice and the badge state are kept in the browser only.

### Becoming extended

The home page shows copies of the app on sample data. Nothing is sent to the server or saved, and there is no limit on changes and no prompt to sign in. Top to bottom:

- **Hero.** The heading and lead line, then the buttons. Signed out: "Try the demo" (filled; it opens `/demo`), an outlined "Open in browser" (the sign-in screen) and a "Host your own" link. Signed in: "Open in browser" (filled; the accounts list) and an outlined "Host your own". While an operator has the launch list on, a "Notify me" email form is the filled button and the others are links under it ("Try the demo" only when signed out). Under them a line reads "No desktop release yet", or "Desktop app for Linux" linking `/download` followed by "Version x" when there is a release; signed out the line starts with "The demo needs no account.". The sample app window follows.
- **Buttons over the window.** "Sort my inbox at 07:00", "What did Priya ask for?", "Turn the call into tasks" and "Update the launch deck". Each shows an agent's session in the panel beside the window (under it at 1100px wide or less) and what the agent left in the window: a [Needs you](../today/needs-you.md) page, the note it read, or an edit waiting in a note. The visitor accepts or dismisses as in the app, with the ticks, the list and the steps between cards. Changes of Claude Code are a card each, as for any client. Once nothing waits, the accepted tasks show in Lists, or the note shows its new text, and the panel says what happened. A press on a button starts its scene again. The page opens on Today with the first session beside it.
- **App window.** A sample window with Today, Calendar, Lists and People tabs, a sidebar tree of sample notes (one starred) and a toolbar. A note in the tree opens the Notes screen. At 1100px wide or less the tree is hidden and a Notes tab takes its place. People lists four people; choosing one opens their page, and a back button returns to the list. Arrow keys, Home and End move between the tabs. Today is drawn by the web app's own Today screen code. The calendar shows three days, as the app does in a pane this wide.
- **"Agents that start on their own".** The number of ready-made agents, counted from `community/agents/index.json`, then four tabs of a sample day: the Inbox sorter's changes in Needs you, the Daily brief's line in Activity, a note that Meeting prep suggests before a call, and what it suggests after. Picking a tab starts its scene again. Under them: what starts agents, what they remember and where they run.
- **"You set what agents can do".** Read, Suggest and Change, beside a copy of "Apps and tokens" with three connected agents. Their levels can be changed. "Add exception" is left out, and "Share context" and "Sign out" are drawn only.
- **"A knowledge base for developers / artists / students / everyone".** The heading's last word changes with four tabs ("Developers", "Artists", "Students", "Everyone") in the app's segmented control. Each tab shows three panes of the app, a large one and two beside it (stacked on phones), with a one-line caption:
  - Developers: a meeting note with code and tasks, the Links widget's graph of that note one step out, and Claude Code reading and editing notes over MCP.
  - Artists: a canvas used as a mood board, a references note with "Linked from", and a note where the AI proposes a task from a line.
  - Students: the Calendar week with lectures and coursework due dates, lecture notes with wikilinks, and Today fitting coursework into free time.
  - Everyone: the Today screen, a recipe scaled by servings, and a person's page.

  The panes load when the section comes near the screen, so a tab shows its panes as soon as it is picked. Every 4 seconds the next tab is selected, only while the section is on screen and the browser tab is visible. Hovering or focusing inside the section pauses it. Once the visitor picks a tab it stops for good. With reduced motion it never starts. The tabs take arrow keys, Home and End.
- **"Shape how your knowledge looks".** Three tiles: Linked notes (a note with `[[` typed and the list of matching titles open; the line says that each note's Links graph shows what connects to it), Search and ask (with an AI model, Ctrl+J answers from the notes) and Plain Markdown (the desktop app keeps a folder of .md files that Obsidian can open; the app imports from Obsidian, Notion, Logseq, Google Keep and Things).
- **"Same note, every screen".** One note on a computer and on a phone.
- **"Yours to keep".** Three tiles: Encrypted (once turned on, note titles and bodies are encrypted on the device; key setup needs the desktop app), Works offline (changes wait on the device and sync when the server is back) and Your server (Docker and Postgres, GPL-3.0-or-later, with a link to the self-hosting docs).
- **"Set it up".** "Connect an agent" and "Host your own", the same tabs as on the MCP server and Self-hosting docs pages, with this server's own address. Claude Code's tab is open first.
- **"Questions".** Five questions that open and close; the first is open.
- **"One memory for you and your agents".** A dusk band with the hero's buttons, except that "Host your own" is always a link, then the shared footer.

Below the hero the page uses the app's colours, buttons and chips, and follows the light or dark theme. Only the hero and the closing band keep the dusk colours in every theme.

A **theme picker** changes the page's look. The choice is remembered in the browser. Opening `/?theme=<id>` previews a theme without remembering it.

### While extended

The sample content is drawn by the web app's own screens, so it follows the page's theme. The page's content security policy is strict; the pages load scripts from the server only.

### Finishing

**Try the demo** opens `/demo`, the web app on sample data kept in the browser, with no account ([demo](../start/demo.md)). **Sign in** and a signed-out **Open in browser** go to the sign-in screen ([sign-in](../start/sign-in.md)). **Open app** and a signed-in **Open in browser** go to `/accounts`, the workspace list. **Host your own** opens `/docs/self-hosting`. **Docs** opens `/docs`, with a left list of pages, "Overview", and an "On this page" outline on each page. The page titles and headings are links that can be shared.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Visitor signed in | "Open app" replaces "Sign in". | Not applicable. |
| Visitor signed out | "Sign in". | Not applicable. |
| Theme picked | Remembered in the browser (`aquamarine.site-theme`). | Applies at once. |
| `?theme=<id>` | Previews that theme; not remembered. | Choosing in the picker then remembers it. Not confirmed. |
| Scripts blocked | Every text shows: all panels of the tabs, all setup steps, the first agent session, and Lists in the app window, which takes no presses. The buttons over the window, the drawn copies of the app and the theme picker are left out. | Not applicable. |
| Reduced motion | The audience heading stays on its first tab. | Picking a tab still works. |
| Narrow window | The columns stack, and Needs you in the samples shows the open card alone. The page doesn't scroll sideways at 320px. | Not applicable. |
| Desktop app | The desktop app does not show these pages. | Not applicable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect on the sample content. |
| Click outside | No effect. | No effect. |
| Navigate away | Nothing kept. | Selected tabs are lost. |
| Switch workspace | Not applicable. | Not applicable. |
| Window hidden or closed | Nothing kept. | Selected tabs are lost; the heading stops cycling while the tab is hidden. |
| Server unreachable | The browser's error page. | Demos keep working in the open page. |
| Signed out | The header shows "Sign in" at the next load. | Same. |
| Key unavailable | Cannot happen. These pages hold no private data. | Cannot happen. |
| Changed elsewhere | Not applicable. | Not applicable. |
| Deleted elsewhere | Not applicable. | Not applicable. |
| Input changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Permissions.** Public. No sign-in.

**Encryption.** None. The pages hold no user data.

**Offline and sync.** None.

**Other devices and members.** None.

**History and undo.** None.

**Containers.** None.

**Archived and locked state.** None.

**Workspace folder.** None.

**Publishing.** Published pages are served from the same server at `/p/<slug>` (and at `/<slug>` on a verified custom domain); reserved names such as `docs` keep a slug from taking a docs address ([published pages for visitors](published-pages-for-visitors.md)).

**Extensions.** The docs describe the extension API ([manage extensions](../extensions/manage-extensions.md)).

**AI and MCP.** The MCP page shows how to connect a client ([MCP server](mcp-server.md)). The REST page lists the scopes ([API tokens](api-tokens.md)).

**Notifications and webhooks.** None.

**Preferences.** None; the site has its own theme choice, separate from the workspace's.

## Edge cases

- **Docs pages differ from the app.** The REST and MCP pages tell the reader to make a token "in the app under Settings → Sign-in and devices → Apps and tokens" and to "give it only the scopes the client needs", but the device token form offers no scope choice ([API tokens](api-tokens.md)).
- **The samples are fixed text.** The home page's app copies use sample data and can differ from the app until someone updates them. `clients/app/script/home-sync-check.mjs` compares the window and the agents' scenes with the running app.
- **Unknown docs page** shows a 404 in the docs layout, with a link to the overview.
- **Missing client build** on the server makes app and published pages answer 503; the home page is separate.
- **Theme preview** with a wrong id: not confirmed.

## Open questions and verification

- Kept tests, contract cases in `crates/aquamarine-contract/tests/cases/site.rs`: "site/home" (which also checks that `/demo` is linked signed out only), "site/docs". `the_docs_reference_matches_the_served_tools` in `crates/aquamarine-server/src/routes/ai/endpoint.rs` keeps the MCP part of the docs reference in step with the tools.
- A unit test in `crates/aquamarine-server/src/routes/home.rs` checks the hero's "No desktop release yet" and "Version x" lines and which button is filled signed out, signed in and with the launch list on. No kept test covers the theme picker, the tabs or the narrow layout.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
