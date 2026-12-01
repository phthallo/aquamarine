# Models and servers

## Summary

Settings, AI is where the user turns the assistant on and says which model answers, which web search it may use, and which remote tool servers it may call. Everything here belongs to the user, not the workspace: another member cannot see or change it. API keys are write-only: once saved they never come back to the screen. The AI bar and proposed actions use this setup ([AI bar](ai-bar.md), [proposed actions](proposed-actions.md)). Ask has its own key ([ask key](../settings/ask-key.md)).

## The simple case

The user opens Settings, AI, switches "Use AI" on, clicks "Add a model", chooses "Anthropic", types a name, model and API key, and clicks "Add model". They click "Test" and the row shows "Ready". Ctrl+J now opens the AI bar.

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

- **"Use AI"** switches the assistant on for this user. Nothing is sent to any provider while it is off.
- **"Add a model"**: choose "Anthropic" or "OpenAI-compatible", then "Name", "Model", "Base URL" (OpenAI-compatible only) and "API key".
- **Web search**: "Add web search" with a provider (Brave Search, Tavily, Exa, "Serper (Google)", "SearXNG"), "Base URL" for SearXNG and "API key" ("API key (optional)" where optional).
- **MCP servers**: "Add an MCP server" with "Name", "Server URL" and "Sign-in" ("OAuth sign-in", "Header or token", "None"); for a header, "Header name" and "Header value".

### Ending at once

"Cancel" closes a form with nothing saved. Saving without the needed fields is refused by the server with its message.

### Becoming extended

Saving sends the form to the server and waits; these settings are not queued ([records and sync](../foundations/records-and-sync.md)). Every saved model, decision model, web search and MCP server row has "Edit", "Test" and "Remove", in that order. "Test" calls the provider, and stays disabled with "Turn on Use AI first." until AI is on. For a decision model it asks one question and shows "The decision model answered". For an MCP server it reloads the tools and shows how many came back.

### While extended

- Editing a saved model, decision model, web search or MCP server keeps its key or header value when that field is left blank. The web search form shows only when nothing is saved or after "Edit".
- Selecting a model makes it the one used, and deselects the others. Removing the selected one selects another.
- A base URL pasted with the API's request path is saved as the base the client appends to.
- A private address is refused for a model URL unless the deployment allows private hosts. A host that resolves to a private address after being checked is never connected to.
- A new OAuth server sends the user to the browser to sign in; the sign-in finishes only in the browser that started it, then returns. A row can show "Needs sign-in" with "Sign in again".
- Each server lists its tools. By default every write tool asks. The user can allow one tool to run without asking, keeping the others asking.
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

**Preferences.** "Use AI".

## Edge cases

- A redirect from an Anthropic endpoint is not followed.
- A rejected search key shows an error the user can act on.

## Open questions and verification

- Not confirmed: Escape in forms, live refresh, whether the setup follows the user across workspaces.
- Kept tests: `clients/app/test/ai.test.tsx` "turns AI on in settings and sends a new OAuth server to the browser to sign in"; "edits a saved model in place and keeps its key when the key field is left blank". Server: `ai_providers_test.rb` all kept tests (key storage, search key, base URL, other member, selection, test, Anthropic call, private address checks, "the AI setting is the user's own, not the workspace's"); `ai_servers_test.rb` "a header server's secret...", "another member of the workspace cannot see or use a user's servers", "OAuth sign-in registers, keeps the tokens encrypted, and only finishes in the browser that started it", "a user who has not turned AI on cannot reach their servers"; `test/models/web_search_provider_test.rb` "each kind sends its API's request and reads its API's response", "a pasted Brave-compatible request URL is saved as its base URL", "a rejected key becomes an error the user can act on".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
