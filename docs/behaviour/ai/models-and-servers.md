# Models and servers

## Summary

The "AI" group of Settings has four tabs. "Behaviour" is where the user turns the assistant on ("Use AI"), writes instructions and sets the suggestions shown while writing. "Workflows" lists the user's workflows ([workflows](../workflows.md)). "History" lists past conversations ([AI history](ai-history.md)). "Models and tools" shows only rows that each open a subpage: "Models" (which model answers), "Decision model" (which model sorts paragraphs for suggestions, [note suggestions](note-suggestions.md)), "Web search" (which web search it may use), "MCP servers" (which remote tool servers it may call) and "Search answers" ([search answers](../settings/search-answers.md)), where the user picks which of their models answers questions typed on the Search page. The AI settings belong to the user, not the workspace: another member cannot see or change them. API keys are write-only: once saved they never come back to the screen. The AI bar and proposed actions use this setup ([AI bar](ai-bar.md), [proposed actions](proposed-actions.md)). The Search page's Ask answers on the same models, so no separate key exists for it ([ask](../search/ask.md), [search answers](../settings/search-answers.md)).

## The simple case

The user opens Settings, Behaviour, and switches "Use AI" on (hint, except on a touch screen: Ctrl+J opens the AI). On "Models and tools" they open the "Models" subpage, click "Add model", choose "Anthropic", type a name, model and API key, and click "Add model". They open the row's "<name> actions" menu and choose "Test". Ctrl+J now opens the AI.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> On: Use AI
    On --> Form: Add a model, Edit, Add web search, Add server
    Form --> On: Save (commit)
    Form --> On: Cancel (discard)
    On --> On: Test, Remove, Turn on or off
```

### Starting

- **"Use AI"** switches the assistant on for this user. Nothing is sent to any provider while it is off. It sits on the Behaviour tab with "Instructions" and "About me" (at most 2,000 characters; see [AI bar](ai-bar.md) for what each request carries, also of a long Memory note). Under "About me", "Open the Memory note" opens the note titled "Memory", in any case, and moves it into the top-level folder "System" when it is at the top level; with no such note it reads "Make the Memory note" and makes an empty one titled "Memory" in that folder, then opens it. The folder is made when missing.
- **"Add model"** (Models and tools, "Models" subpage): choose "Anthropic" or "OpenAI-compatible", then "Name", "Model", "Base URL, optional" and "API key". An empty list reads "No models yet. Add one to use AI."
- **Web search** (its own subpage): the line "Lets models whose provider has no search built in look things up on the web. Any API in the same format works with its base URL.", then "Add web search" with a service (Brave Search, Tavily, Exa, "Serper (Google)", "SearXNG"), a "Base URL" (required for SearXNG) and an "API key". A saved one shows "In use" on its row.
- **MCP servers** (its own subpage): "Add MCP server", hinted "A connector URL from a service such as Slack, Notion, Linear or GitHub. Each of its tools asks before every call until you allow it with "Tools" on the server's row.", with "Name", "Server URL" and "Sign-in" ("OAuth sign-in", "Header or token", "None"); for a header, "Header name" and "Header value". An empty list reads "No MCP servers". A service connected under Settings, Integrations is an MCP server too, but shows only there ([connections](../settings/connections.md)).

### Ending at once

"Cancel" closes a form with nothing saved. Saving without the needed fields is refused by the server with its message.

### Becoming extended

Saving sends the form to the server and waits; these settings are not queued ([records and sync](../foundations/records-and-sync.md)). Every saved model, decision model, web search and MCP server row has an actions menu ("<name> actions") with "Edit", "Test" and "Remove" (an MCP server also has "Sign in" or "Sign in again" and "Turn off" or "Turn on"). "Test" calls the provider, and stays disabled with "Turn on Use AI first." until AI is on. For a decision model it asks one question and shows "The decision model answered". For an MCP server it reloads the tools and shows how many came back.

### While extended

- Editing a saved model, decision model, web search or MCP server keeps its key or header value when that field is left blank. The web search form shows only when nothing is saved or after "Edit".
- "Use" on a model row makes it the one used and shows "In use" there instead, and the others get "Use". Removing a model asks "Remove <name>?" first; removing the one in use selects another.
- A base URL pasted with the API's request path is saved as the base the client appends to.
- A private address is refused for a model URL unless the deployment allows private hosts. A host that resolves to a private address after being checked is never connected to.
- "Local model" (a checkbox in the model's form, hinted "This device calls it, so features the server runs can't use it.") marks a model the app calls itself, such as one on `localhost`. It is ticked by default when the URL is a local or private address. A local model accepts any `http` or `https` URL without a user name or password. The AI bar runs it on the device ([AI bar](ai-bar.md)); features the server runs, such as workflows and suggestions, can't use it. Its row has no "Test"; a test request is refused with "The server doesn't call a local model. Ask it something in the AI bar to test it."
- A new OAuth server sends the user to the browser to sign in; the sign-in finishes only in the browser that started it, then returns (to the "MCP servers" subpage when the web app started it). A row can show "Needs sign-in" with "Sign in again".
- Each server lists its tools under its "Tools" button, each with a checkbox: "asks first" or "runs without asking" (and "marked read-only by the server" where it says so). By default every tool asks. The user can allow one tool to run without asking, keeping the others asking. On a server that reaches Slack or Todoist, however it was added, Gmail or GitHub, only the listed reads can be allowed here: every other tool may message people or change something, so it always asks, except one the member allowed by [an offer](../agents/standing.md#offering-to-always-allow-a-tool) ([messages to other people](proposed-actions.md#messages-to-other-people)). For a service connected in Integrations, a listed read that isn't allowed is refused instead of asking ([proposed actions](proposed-actions.md)). Once a run has read outside text, an allowed tool asks again. A listed read runs if all of that text came from listed reads of connected services, and is refused otherwise ([outside text](proposed-actions.md#outside-text-and-sending-out)).
- A new server URL clears the server's allowed tools and its OAuth sign-in. "Turn off" and "Turn on" disable and enable a server. "Remove" deletes it and its saved sign-in, after confirmation ("Its saved sign-in is deleted.").
- Removing web search asks first: "Remove web search?" / "The AI can no longer search the web."

### Finishing

The row shows its state: "Ready", "Needs sign-in" or "Error". A saved key shows only its last four characters. Web search keys never reach the client and are dropped when the search kind changes.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Anthropic | Messages API with its own key and optional base URL. | No effect. |
| OpenAI-compatible | Any chat-completions endpoint with its own base URL. | No effect. |
| OAuth, header, none | How a server signs in. | OAuth finishes in the browser. |
| AI off | Models, servers and tests are unreachable on the server. | No effect. |
| Narrow window, web | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not confirmed. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | A form's text is lost. | Same. |
| Switch workspace | Settings belong to the user and carry over. | Open form lost. |
| Window hidden or closed | No effect. | A browser sign-in can finish later. |
| Server unreachable | Saves and tests fail. | Same. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | No effect. | No effect. |
| Changed elsewhere | The list is not refreshed live. Not confirmed. | Same. |
| Deleted elsewhere | No effect. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** User-level. Not shown to other members.

**Encryption.** Keys stored encrypted. They are not workspace-encrypted data.

**Offline and sync.** Needs the server.

**Other devices and members.** Per user across devices.

**History and undo.** No undo for removal.

**Containers.** The setup follows the user across workspaces. Not confirmed.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** This is the setup for them.

**Notifications and webhooks.** No interaction.

**Preferences.** "Use AI", "Instructions" and "About me" are saved on the server for the user. The server also keeps since when each line of the instructions is there, for [old instructions](contradicting-notes.md#old-instructions).

## Edge cases

- A redirect from an Anthropic endpoint is not followed.
- A model that takes no pictures still answers the words of a message, and the answer names it ([pictures](ai-bar.md#pictures)). Both formats are supported: `image` blocks for Anthropic, `image_url` parts for OpenAI-compatible endpoints. A local model gets the pictures from the device, and the server gets none.
- A rejected search key shows an error the user can act on.

## Open questions and verification

- Not confirmed: Escape in forms, live refresh, whether the setup follows the user across workspaces.
- Kept tests: `clients/app/test/ai.test.tsx` "turns AI on in settings and sends a new OAuth server to the browser to sign in"; "shows the saved AI instructions and About me, and saves an edit of each"; "edits a saved model in place and keeps its key when the key field is left blank"; "lets the user allow one server tool to run without asking, keeping the others asking". Contract cases in `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/settings`, `ai/providers`, `ai/provider-and-search-tests`, `ai/provider-refusals-and-selection`, `ai/web-search`, `ai/web-search-keys`, `ai/servers`, `ai/server-refresh`, `ai/server-refusals`, `ai/server-oauth-sign-in`, `ai/server-oauth-refresh`, `ai/services`, `ai/service-sign-in`, `ai/service-registration-refused` and `ai/needs-ai-on`; `live/local-model-runs-on-the-device` in `crates/aquamarine-contract/tests/cases/live.rs`.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
