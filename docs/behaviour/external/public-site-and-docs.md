# Public site and docs

## Summary

The server serves a public home page at `/` and documentation under `/docs`. Anyone can open them without an account. The home page introduces Aquamarine, offers "Sign in" (or "Open app" when the visitor is already signed in) and "Docs", and has two small live demos. The docs describe self-hosting, the REST API, the MCP server, publishing, and how to write extensions.

The docs list at `/docs` has eight pages: Self-hosting, REST API, MCP server, Publishing, Writing extensions, Extension components, Extension API and Sharing extensions. The last four are the extension guides rendered from the repository's `docs/extensions` folder and the contributing guide. The REST API page lists every route with a description. An unknown docs address gives a 404.

## The simple case

A visitor opens the server's address. The page says "Plan everything, then get it done", with a "Sign in" button and a "Docs" button. They choose "Docs", read "Self-hosting", and use the "On this page" list to jump to "Configure". They never sign in.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Home
    Home --> Docs: Docs button or header link
    Home --> SignIn: Sign in (Open app when signed in)
    Home --> Demo: type or choose an example in quick add
    Demo --> Home: leave it
    Docs --> DocsPage: choose a page
    DocsPage --> Docs: Overview
    DocsPage --> DocsPage: On this page link (jumps to a heading)
```

### Starting

Opening `/` or `/docs`. Nothing is asked of the visitor. The header has "Docs" and "Sign in" or "Open app". The footer links Docs, API, MCP, Publishing and "Host your own".

### Ending at once

Leaving the page. Nothing is stored on the server. The visitor's theme choice and the badge state are kept in the browser only.

### Becoming extended

The home page has two interactive parts:

- **Quick add demo.** A text box with two example buttons ("Call Mum every sunday 7pm" and "Dentist friday 3pm @ High Street"). Typing or choosing an example shows how the text is read: title, date and time, repeat, and tags. The demo is a copy of the app's title parser that runs in the page; it reads every `#word` as a tag. Nothing is sent to the server.
- **Markdown sheet demo.** A sample note with checkboxes that can be ticked. Nothing is saved.

A **theme picker** changes the page's look. The choice is remembered in the browser. Opening `/?theme=<id>` previews a theme without remembering it.

### While extended

Typing in the demo updates the reading at once. Ticking boxes works. The page's content security policy is strict; the pages load scripts from the server only.

### Finishing

**Sign in** goes to the sign-in screen ([sign-in](../start/sign-in.md)). **Open app** goes to the app. **Docs** opens `/docs`, with a left list of pages, "Overview", and an "On this page" outline on each page. The page titles and headings are links that can be shared.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Visitor signed in | "Open app" replaces "Sign in". | Not applicable. |
| Visitor signed out | "Sign in". | Not applicable. |
| Theme picked | Remembered in the browser (`aquamarine.site-theme`). | Applies at once. |
| `?theme=<id>` | Previews that theme; not remembered. | Choosing in the picker then remembers it. Not confirmed. |
| Scripts blocked | Static home page; demos do not work. | Not applicable. |
| Narrow window | Not confirmed; the docs list and outline are expected to stack. | Not applicable. |
| Desktop app | The desktop app does not show these pages. | Not applicable. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect. | No effect on the demos. |
| Click outside | No effect. | No effect. |
| Navigate away | Nothing kept. | Demo text is lost. |
| Switch workspace | Not applicable. | Not applicable. |
| Window hidden or closed | Nothing kept. | Demo text is lost. |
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

**Publishing.** Published pages are served from the same server at `/p/<slug>`; the names `docs`, `api`, `mcp`, `p` and others are reserved so a slug cannot take a docs address ([published pages for visitors](published-pages-for-visitors.md)).

**Extensions.** The docs describe the extension API ([manage extensions](../extensions/manage-extensions.md)).

**AI and MCP.** The MCP page shows how to connect a client ([MCP server](mcp-server.md)). The REST page lists the scopes ([API tokens](api-tokens.md)).

**Notifications and webhooks.** None.

**Preferences.** None; the site has its own theme choice, separate from the workspace's.

## Edge cases

- **Docs pages differ from the app.** The REST and MCP pages say tokens are made "under Settings, Devices" with "only the scopes the client needs"; the screen offers no scope choice ([API tokens](api-tokens.md)).
- **The demo's parser is a copy.** It can drift from the app's title parser; it treats every `#word` as a tag.
- **Unknown docs page** shows a 404.
- **Missing client build** on the server makes app and published pages answer 503; the home page is separate.
- **Theme preview** with a wrong id: not confirmed.

## Open questions and verification

- **Not confirmed:** layout on narrow windows and with scripts blocked.
- **Product question:** should the home page demo be kept in step with the title parser by a test?
- Kept tests, `test/integration/site_test.rb`: "the home page offers sign-in to visitors and the app to people signed in", "the docs pages render for visitors". `test/integration/sign_in_flow_test.rb` "public screens respond" is owned here as its public-screen check. `test/models/api_docs_test.rb` ("every /api/v1 route has a description", "every description belongs to a route") keeps the REST page complete and is owned by [API tokens](api-tokens.md).
- No kept test covers the theme picker, the demos or the narrow layout.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
