# Ask

## Summary

Ask answers a question from the user's notes. On the Search screen the user types a question and presses the Ask button; the server picks the notes whose text matches the question, sends their text to Anthropic with the workspace's own key, and the answer appears with the notes it came from. Ask is off by default and set up in [ask key](../settings/ask-key.md). It is separate from the AI bar ([ai bar](../ai/ai-bar.md)).

## The simple case

The owner has turned Ask on and saved a key. The user types "what did we decide about pricing?" in Search and presses the Ask button. The button shows "Asking". After a few seconds a formatted answer appears, with a "Sources" list of the notes it used.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Box
    Box --> Asking: Ask button
    Asking --> Answer: server answers
    Asking --> NotSetUp: server refuses with 403
    Asking --> Failed: error, nothing matched, or unreachable
    Answer --> Box: new text or filter
    NotSetUp --> NotSetUp: stays until the screen is rebuilt
```

### Starting

The Ask button shows only when the workspace has answers turned on and a key saved. The screen reads this from `/settings/ask` and reads it again when the device is back online. Pressing the button with text asks. The button is disabled when the box is empty, while a question is in flight and while the device is offline, where its tooltip reads "Asking needs the server". Enter never asks: it opens the first result, or does nothing when there are none ([search](search.md)).

### Ending at once

An empty box does nothing.

### Becoming extended

While the server works the button shows "Asking". Typing again is allowed and does not cancel the question; the answer shows when it arrives, even for text that has changed since.

### While extended

The server chooses at most 8 active notes whose title and text together contain every non-trivial word of the question (English full-text search with word stemming), best match first. Archived notes, folders and sections are not used. Each note is cut to 6000 characters. If no note matches, nothing is sent to the model. A sealed note's text is not readable on the server, so in an encrypted workspace it adds nothing ([privacy model](../../privacy-model.md)). The model is told to use only the notes given and to name them in square brackets.

### Finishing

The answer shows as formatted text above the search results, which stay visible under it. It is Markdown, shown without remote images. Under "Sources" the notes used are listed; clicking one opens it as in [search](search.md). Any change to the text or filters clears the answer.

When nothing in the notes matched, the server answers 422 "Nothing in your notes matched." and the screen shows that message in place of an answer. The server's note list is not shown.

When the workspace has not turned Ask on or has no key, the server answers 403 and the screen says "Answers in search need a key. Add one under Settings, Search answers." with a link to the "Search answers" subpage of the "Models and tools" tab; the Ask button is hidden from then on, until the screen is rebuilt. This happens only when the setting changed after the screen read it, because the button is otherwise not shown. A person can ask at most 20 questions a minute; past that the server answers 429 and the screen shows "Too many questions. Try again in a minute." Other failures show the server's message in place of the answer: "The model key was rejected. Check it in Settings > Models and tools.", "The model declined to answer that.", "Could not reach the model. Try again in a moment." or "The model returned an error (<status>)." The server retries a failed call to the model twice before giving up. The question and answer are not kept; leaving the screen loses them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Ask on, key saved | Asks. | No effect. |
| Ask off or no key | No Ask button. | No effect. |
| Token with `read:notes` | May ask. Without it, refused. | No effect. |
| Encrypted workspace | Sealed notes add nothing. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No handler. | No handler. |
| Click outside | No effect. | No effect. |
| Navigate away | Screen closes; answer lost. | The request may finish on the server; the answer is not shown. |
| Switch workspace | Rebuilt. | Same. |
| Window hidden or closed | No effect. | The answer is lost on close. |
| Server unreachable | Cannot ask. | An error shows. |
| Signed out | Returns to sign-in. | Same. |
| Key unavailable | Sealed notes add nothing to the context. | Same. |
| Changed elsewhere | Notes are read when asked. | Same. |
| Deleted elsewhere | No effect. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Owner sets the key; any member may ask once on.

**Encryption.** Sealed notes do not reach the model.

**Offline and sync.** Needs the server.

**Other devices and members.** No shared history.

**History and undo.** Nothing is kept, no undo.

**Containers.** Current workspace only.

**Archived and locked state.** Archived notes are not used. Locked notes add nothing.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** The AI bar has its own model and key.

**Notifications and webhooks.** No interaction.

**Preferences.** Ask on or off, the model and the key ([ask key](../settings/ask-key.md)).

## Edge cases

- Ask sends note text to Anthropic whenever it is on.
- A long question can match nothing because one of its words is in no note, even when other words match. Wording that differs from the note's ("cost" for "pricing") does not match. The user then sees the 422 message, not an answer.
- Several questions in a row each spend the key; the limit is 20 a minute per person.

## Open questions and verification

- Not confirmed: what a sealed note contributes to the notes the server picks.
- Kept tests: `clients/app/test/search.test.tsx` "does nothing on Enter when nothing matches, and hides Ask without a key"; "keeps the results under an answer from the Ask button". Server, `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/ask-refusals` (including the 403 "ask not set up" and the 422 when nothing matches). The settings rows are owned by [ask key](../settings/ask-key.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
