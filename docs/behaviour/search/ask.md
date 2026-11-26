# Ask

## Summary

Ask answers a question from the user's notes. On the Search screen the user types a question and presses the Ask button, or Enter when the text has no results; the server picks the most relevant pages, sends their text to Anthropic with the workspace's own key, and the answer appears with the pages it came from. Ask is off by default and set up in [ask key](../settings/ask-key.md). It is separate from the AI bar ([ai bar](../ai/ai-bar.md)).

## The simple case

The owner has turned Ask on and saved a key. The user types "what did we decide about pricing?" in Search and presses the Ask button. The button shows "Asking". After a few seconds a formatted answer appears, with a "From" list of the pages it used.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Box
    Box --> Asking: Ask button, or Enter with no results
    Asking --> Answer: server answers
    Asking --> NotSetUp: server refuses with 403
    Asking --> Failed: error or unreachable
    Answer --> Box: new text
    NotSetUp --> Box: new text
```

### Starting

Pressing the Ask button with text asks. Pressing Enter asks only when the text has no results; otherwise Enter opens the first result ([search](search.md)). If Enter is pressed while results are loading, it acts when they arrive. Ask needs the server: offline the button is labelled "Asking needs the server" and nothing is sent. Not confirmed how Enter behaves offline.

### Ending at once

An empty box does nothing.

### Becoming extended

While the server works the screen shows "Asking". Typing again is allowed. Not confirmed whether it cancels the question.

### While extended

The server chooses at most 8 pages, ranked by full-text match to the question, and falls back to the most recently changed pages when none match. Each page is cut to 6000 characters. In an encrypted workspace sealed pages arrive blank, because the request carries no key ring. Legacy plaintext titles still go ([privacy model](../../privacy-model.md)).

### Finishing

The answer shows as formatted text above the search results, which stay visible under it. It is markdown, cleaned of unsafe HTML before display. Under "From" the pages used are listed; clicking one opens it as in [search](search.md).

When the account has not turned Ask on or has no key, the server answers 403 and the screen says "Ask is not set up for this workspace. Add a model key under Settings, Ask." A person can ask at most 20 questions a minute; past that the server answers 429 and the screen shows "Too many questions. Try again in a minute." Other errors show the server's message in place of the answer. The question and answer are not kept; leaving the screen loses them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ask on, key saved | Asks. | No effect. |
| Ask off or no key | "Ask is not set up..." message. | No effect. |
| Token with `read:notes` | May ask. Without it, refused. | No effect. |
| Encrypted workspace | Sealed pages arrive blank. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Not confirmed. | Not confirmed. |
| Click outside | No effect. | No effect. |
| Navigate away | Screen closes; answer lost. | The request may finish on the server; the answer is not shown. |
| Switch workspace | Rebuilt. | Same. |
| Window hidden or closed | No effect. | The answer is lost on close. |
| Server unreachable | Cannot ask. | An error shows. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Sealed pages are blank in the context. | Same. |
| Changed elsewhere | Pages are read when asked. | Same. |
| Deleted elsewhere | No effect. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Owner sets the key; any member may ask once on.

**Encryption.** Sealed pages do not reach the model.

**Offline and sync.** Needs the server.

**Other devices and members.** No shared history.

**History and undo.** Nothing is kept, no undo.

**Containers.** Current workspace only.

**Archived and locked state.** Locked pages count as blank.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The AI bar has its own model and key.

**Notifications and webhooks.** No interaction.

**Preferences.** Ask on or off and the key ([ask key](../settings/ask-key.md)).

## Edge cases

- Ask sends page text to Anthropic whenever it is on.
- A question matching no page still gets an answer built from the most recent pages.

## Open questions and verification

- Not confirmed: offline Enter, typing during Asking, Escape.
- Kept tests: `test/integration/api_test.rb` "ask answers from the pages once a model key is set"; `test/integration/api_settings_data_test.rb` "ask settings save the key without ever returning it" (owned by ask key). `NoteQuery` tests in `test/models/note_query_test.rb` "does nothing without a key" (name from the test purge). No kept client test covers the Ask screen.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
