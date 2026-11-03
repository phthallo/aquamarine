# AI use in Aquamarine

Aquamarine makes no calls to a language model or any other AI service. There is
no AI dependency in the Gemfile, no model key in the configuration and no
network call to an AI provider anywhere in the code.

Features that other products hand to a model are done with plain rules:

- Capture parsing (`CaptureParser`): durations, priority, tags, project
  keywords and dates come from a fixed grammar. "Write the notes 45m !! #work
  tomorrow" is parsed by regular expressions, not inferred.
- Routine time prediction (`RoutineStep#predicted_seconds`): the median of the
  last seven actual durations, falling back to the estimate until two runs
  exist.
- Planning (`Planner`): tasks fill the free gaps in the work window in
  priority and due date order.

If a deployment wants AI help later, the only sensible places are optional
and off by default: suggesting a tag for a captured task, or summarising a
page. Either would be a per-workspace setting, would run only when switched
on, and would never be on the path that creates, saves or syncs anything.
