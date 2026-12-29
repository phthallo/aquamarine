# AI use in Aquamarine

No core path calls a language model. Creating, saving, syncing, planning and
rendering never touch an AI service, and the app works fully with no model
key configured.

Features that other products hand to a model are done with plain rules:

- Capture parsing (`CaptureParser`): durations, priority, tags, project
  keywords and dates come from a fixed grammar. "Write the notes 45m !! #work
  tomorrow" is parsed by regular expressions, not inferred.
- Routine time prediction (`RoutineStep#predicted_seconds`): the median of the
  last seven actual durations, falling back to the estimate until two runs
  exist.
- Planning (`Planner`): tasks fill the free gaps in the work window in
  priority and due date order.

## The one optional feature: Ask

The Ask button on the Search page answers questions from the member's
pages, events and tasks. It is off unless the member has switched on Use AI and set up a model
under Settings > Models and tools > Models. The key is the member's own and
is never read anywhere else, and the only call to the model happens when
someone submits a question on that page. What is sent with the question
is chosen on the server, by the words, days and task states in it, not by the model. Nothing is
cached, logged or sent in the background.

## Search by meaning, for operators only

An operator can list workspaces whose notes the server turns into vectors,
for search by meaning (`crates/aquamarine-server/src/meaning.rs`). That uses a
small model, but not a language model that writes text, no member's key and no
AI provider: the model runs in a container of the operator's own, without
access to the internet. It works in the background, after a note was saved, and
saving never waits for it. It also gets the query when the assistant or an MCP
client searches notes in such a workspace; the Search screen never uses it. It is
off by default.
