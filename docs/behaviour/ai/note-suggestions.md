# Note suggestions

## Summary

While the user writes a note, the app sends the paragraphs that changed to the server, which proposes records the text describes: a task, an event, a note, a person or a link. Each proposal names the words it came from, the fields it would fill, and the fields the text does not state, which stay blank for the user to fill. Nothing is created until the user accepts a proposal, and accepting creates the record through the normal routes. The server keeps no proposals ([proposed actions](proposed-actions.md) are a separate feature of the AI bar).

## The simple case

The user types "Call Sam about the lease". The server answers with a task over the whole sentence, titled "Call Sam about the lease", with the due date blank and the label "task · due ___", and a person "Sam" over the name. How the editor shows and accepts these is not built yet; this document covers what the server answers.

## The interaction, event by event

### Starting

The app sends up to 8 paragraphs, each at most 2,000 characters, with the matches it already shows. It can also send up to 20 candidates: records it already has that the text may be about, each with an id, a kind, a title and optional `start`, `end` and `due`. AI must be on and a provider chosen ([models and servers](models-and-servers.md)). In a workspace whose notes are encrypted, the server refuses unless the app says the user agreed to send the text to the model.

### Becoming extended

- A small, cheap model first scores each paragraph for each kind of record. Only paragraphs that score at least 0.5 for some kind are sent to the user's model, which proposes the records.
- When the user saved a Jev key in Settings > AI, TypeSafe's Jev scores the paragraphs instead, in one request with the user's key. If Jev fails or takes over 10 seconds, the cheap model scores them for that request. In a workspace whose notes are encrypted, Jev is never sent any text, even when the user agreed to send it to their own model.
- The user's model is told to leave out anything the text does not say. The server checks its answer as well: a proposal must quote words from the paragraph, a date is kept only when words in the paragraph state that day, and a link only when its address is in the text. A field it drops becomes a blank.
- Every proposal has a short `title` in `fields`, at most 60 characters, named by the model rather than copied from the sentence; a person's title is their name. A longer title is dropped and "title" is listed in `blanks`.
- Proposals with a confidence under 0.35 are dropped, as are proposals over words the app already shows as a match.

### Matching records the app has

- For each proposal with candidates of its kind (or, for a link, a note), the server decides whether it is one of them or a new record. Without Jev the user's model answers this in the same request that proposes the records. With Jev, and notes that are not encrypted, Jev decides in one more request for all of them.
- A proposal that is a candidate with a probability of at least 0.5 has `same_as: {id, p}`. An id the app did not send is dropped.
- Proposals in one answer about the same thing share a `group` ("g1", "g2"): the same `same_as` id, or the same kind, no two different days, and more than half the words of the shorter title in common. A proposal about nothing else has no `group`.

### While extended

- A paragraph the server has already read today with the same provider, model, Jev setting and candidates is answered from memory, without asking a model. A restart forgets these answers.
- A user can make 30 requests that reach a model per minute. Past that the server answers "Too many suggestion requests. Try again in a minute."

### Ending at once

Ignoring a proposal changes nothing. A proposal never creates a record by itself.

## Refusals

| Situation | Answer |
|---|---|
| AI is off | 403 "Turn on AI in Settings > AI first." |
| No provider | 422 "Add an AI provider in Settings > AI first." |
| More than 8 paragraphs, or one over 2,000 characters | 422 |
| More than 20 candidates, or one without an id, a known kind or a title | 422 "Candidates are too many (maximum is 20)", or what is wrong with the candidate |
| Encrypted notes without the opt-in | 409 "Notes in this workspace are encrypted, so they are not sent to a model." |
| Over 30 model requests a minute | 429 |
| The provider fails | 502 with the provider's error |
