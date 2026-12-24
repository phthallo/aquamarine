# Ask

## Summary

Ask answers a question from the user's notes. On the Search screen the user types a question and presses the Ask button; the server picks the notes whose text matches the question, sends their text to one of the asking member's own models, and the answer appears with the notes it came from. Ask needs "Use AI" on and a saved model, and the member can pick which model answers in [search answers](../settings/search-answers.md). It is separate from the AI bar ([ai bar](../ai/ai-bar.md)), though both use the member's models.

## The simple case

The user has "Use AI" on and a saved model. The user types "what did we decide about pricing?" in Search and presses the Ask button. The button shows "Asking". After a few seconds a formatted answer appears, with a "Sources" list of the notes it used. A day the model writes as "2026-11-21" shows in the workspace's date format, "21 Nov" (with the year when it is not this year's), except in code, links, file names and times; the stored answer keeps the text as the model wrote it. AI bar replies and answers kept beside a note's words show days the same way.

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

The Ask button shows only when the member's "Use AI" is on and the member has a model. The screen reads this from `/settings/ask` and reads it again when the device is back online. When "Use AI" is on and the member has no model, typing in the search box shows the line "Set up a model to get answers." with the link "Settings, Models" (`#/settings/models-and-tools/models`). When "Use AI" is off, neither the button nor the line shows. Pressing the button with text asks. The button is disabled when the box is empty, while a question is in flight and while the device is offline, where its tooltip reads "Asking needs the server". Enter never asks: it opens the first result, or does nothing when there are none ([search](search.md)).

### Ending at once

An empty box does nothing.

### Becoming extended

While the server works the button shows "Asking". Typing again is allowed and does not cancel the question; the answer shows when it arrives, even for text that has changed since.

### While extended

The server chooses at most 8 active notes that share a word with the question, best match first, in the order that the assistant's `search` uses ([search](search.md)). Common words such as "the" and "what" don't count. Only the first 2,000 characters of a question are searched for; the model gets all of it. Archived notes, folders and sections are not used. A canvas is matched and sent by the text of its cards, group labels and connection labels, never its JSON. A note longer than 6000 characters is cut to that: the passages that match the question best are kept, then the note's start, with "…" where text was left out. If no note matches, nothing is sent to the model. A sealed note's text is not readable on the server, so in an encrypted workspace it adds nothing ([privacy model](../../privacy-model.md)). The model is told to use only the notes given and to name them in square brackets. The answering model is the one set as `ask_model` when it is one of the member's own models; otherwise it is the one chosen under "Models" (the selected one, or the oldest). The request streams from the provider, so a long answer fails only when the provider stops sending, not after a fixed time.

### Finishing

The answer shows as formatted text above the search results, which stay visible under it. It is Markdown, shown without remote images. Under "Sources" the notes used are listed; clicking one opens it as in [search](search.md). Any change to the text or filters clears the answer.

When nothing in the notes matched, the server answers 422 "Nothing in your notes matched." and the screen shows that message in place of an answer. The server's note list is not shown.

When the member's "Use AI" is off, the server answers 403 "Turn on Use AI in Settings > Behaviour first."; when the member has no model, it answers 403 "Set up a model to get answers." On a 403 the screen reads `/settings/ask` again, so the Ask button goes away and the line "Set up a model to get answers." shows if it applies. This happens only when the setting changed after the screen read it, because the button is otherwise not shown. A blank question is refused with 422 "Ask something first." A person can ask at most 20 questions a minute; past that the server answers 429 and the screen shows "Too many questions. Try again in a minute." Other failures show the provider's message in place of the answer, worded as in the AI bar, for example "<name> rejected the key. Check it in Settings > Models and tools." The question and answer are not kept; leaving the screen loses them.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| "Use AI" on, a model saved | Asks. | No effect. |
| "Use AI" on, no model | No Ask button; the line "Set up a model to get answers." shows while typing. | No effect. |
| "Use AI" off | No Ask button and no line. | No effect. |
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

**Permissions.** Any member may ask once "Use AI" is on and they have a model. Each member's questions run on their own models; no workspace key exists. A workspace key saved before this change moved to the workspace's owner as their own Anthropic model, named "Anthropic", with the workspace's old model, and became their model that answers (migration `20261214100000`, contract case `ai/ask-key-moves-to-owner`). An owner who already had an Anthropic model kept theirs, and the workspace key was dropped.

**Encryption.** Sealed notes do not reach the model.

**Offline and sync.** Needs the server.

**Other devices and members.** No shared history.

**History and undo.** Nothing is kept, no undo.

**Containers.** Current workspace only.

**Archived and locked state.** Archived notes are not used. Locked notes add nothing.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** No interaction.

**AI and MCP.** Ask uses the member's models from "Models" ([models and servers](../ai/models-and-servers.md)), the same ones as the AI bar, with the same provider error messages.

**Notifications and webhooks.** No interaction.

**Preferences.** The member's "Use AI" switch and `ask_model`, which model answers ([search answers](../settings/search-answers.md)).

## Edge cases

- Ask sends note text to the member's chosen model provider whenever it is on.
- A long question can match nothing because one of its words is in no note, even when other words match. Wording that differs from the note's ("cost" for "pricing") does not match. The user then sees the 422 message, not an answer.
- Several questions in a row each spend the member's own key; the limit is 20 a minute per person.

## Open questions and verification

- Not confirmed: what a sealed note contributes to the notes the server picks.
- Kept tests: `clients/app/test/search.test.tsx` "does nothing on Enter when nothing matches"; "offers Ask only on a model of the member's own, and says where to add one while Use AI is on"; "keeps the results under an answer from the Ask button". Server, `crates/aquamarine-contract/tests/cases/ai.rs`: `ai/ask-key-moves-to-owner`; `ai/ask-own-model` (including the two 403 refusals and the 422 when nothing matches). The settings page is owned by [search answers](../settings/search-answers.md).

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
