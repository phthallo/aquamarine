-- What a running run is doing, in words that name only the tool and the
-- service (routes/ai/step.rs). NULL before its first tool call and while it
-- writes its reply; a run that ends during a step keeps it. GET /working
-- answers it, so a change of it sends that notice; the run's own notice comes
-- from live_notify_runs.
ALTER TABLE ai_runs ADD COLUMN step text;

CREATE TRIGGER live_notify_working_run_step
  AFTER UPDATE OF step ON ai_runs
  FOR EACH ROW WHEN (OLD.step IS DISTINCT FROM NEW.step)
  EXECUTE FUNCTION live_notify_working();
