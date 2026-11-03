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

Settings > Ask lets a workspace add its own Anthropic API key and switch on
an Ask page that answers questions from the workspace's pages. It is off by
default, the key is stored encrypted per workspace and is never read
anywhere else, and the only call to the model (`NoteQuery`) happens when
someone submits a question on that page. The pages sent with the question
are chosen by a Postgres full-text search, not by the model. Nothing is
cached, logged or sent in the background.
