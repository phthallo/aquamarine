# Note suggestions

## Summary

While the user writes a note, the app sends the paragraphs that changed to the server, which proposes records the text describes: a task, an event, a note, a person or a link. Each proposal names the words it came from, the fields it would fill, and the fields the text does not state, which stay blank for the user to fill. Nothing is created until the user accepts a proposal, and accepting creates the record through the normal routes. The server keeps no proposals ([proposed actions](proposed-actions.md) are a separate feature of the AI bar).

## The simple case

The user types "Call Sam about the lease". The server answers with a task over the whole sentence, titled "Call Sam about the lease", with the due date blank and the label "task · due ___", and a person "Sam" over the name. How the editor shows and accepts these is not built yet; this document covers what the server answers.

## The interaction, event by event

### Starting

The app sends up to 8 paragraphs, each at most 2,000 characters, with the matches it already shows. AI must be on and a provider chosen ([models and servers](models-and-servers.md)). In a workspace whose notes are encrypted, the server refuses unless the app says the user agreed to send the text to the model.

### Becoming extended

- A small, cheap model first scores each paragraph for each kind of record. Only paragraphs that score at least 0.5 for some kind are sent to the user's model, which proposes the records.
- The user's model is told to leave out anything the text does not say. The server checks its answer as well: a proposal must quote words from the paragraph, a date is kept only when words in the paragraph state that day, and a link only when its address is in the text. A field it drops becomes a blank.
- Proposals with a confidence under 0.35 are dropped, as are proposals over words the app already shows as a match.

### While extended

- A paragraph the server has already read today with the same provider and model is answered from memory, without asking a model. A restart forgets these answers.
- A user can make 30 requests that reach a model per minute. Past that the server answers "Too many suggestion requests. Try again in a minute."

### Ending at once

Ignoring a proposal changes nothing. A proposal never creates a record by itself.

## Refusals

| Situation | Answer |
|---|---|
| AI is off | 403 "Turn on AI in Settings > AI first." |
| No provider | 422 "Add an AI provider in Settings > AI first." |
| More than 8 paragraphs, or one over 2,000 characters | 422 |
| Encrypted notes without the opt-in | 409 "Notes in this workspace are encrypted, so they are not sent to a model." |
| Over 30 model requests a minute | 429 |
| The provider fails | 502 with the provider's error |
