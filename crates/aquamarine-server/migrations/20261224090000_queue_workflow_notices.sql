-- Queues a recount of a workflow's notifications whenever a write
-- changes what they should say (`routes/workflow_notices.rs`).
CREATE INDEX index_notifications_on_workflow_path ON notifications (path)
  WHERE kind IN ('workflow_review', 'workflow_auto');

CREATE FUNCTION queue_workflow_notices() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed uuid;
BEGIN
  IF TG_TABLE_NAME = 'workflows' THEN
    changed := NEW.id;
  ELSIF TG_TABLE_NAME = 'ai_runs' THEN
    changed := OLD.workflow_id;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT workflow_id INTO changed FROM ai_runs WHERE id = OLD.ai_run_id;
  ELSE
    SELECT workflow_id INTO changed FROM ai_runs WHERE id = NEW.ai_run_id;
  END IF;
  IF changed IS NULL OR NOT EXISTS (
    SELECT 1 FROM workflows w JOIN notifications n
      ON n.path = '/' || w.account_id || '/settings/ai?workflow=' || w.id
    WHERE w.id = changed AND n.kind IN ('workflow_review', 'workflow_auto')
  ) THEN
    RETURN NULL;
  END IF;
  -- A job already waiting will do. Its lock keeps the worker from taking it
  -- before this transaction commits, and nothing here waits for a lock.
  PERFORM 1 FROM queue_jobs
    WHERE kind = 'WorkflowNoticesJob' AND args ->> 'workflow' = changed::text
      AND claimed_at IS NULL AND failed_at IS NULL AND run_at <= now() AT TIME ZONE 'UTC'
    LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at)
    VALUES ('WorkflowNoticesJob', jsonb_build_object('workflow', changed),
      now() AT TIME ZONE 'UTC', 3, now() AT TIME ZONE 'UTC');
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A wrong notification is better than a refused change.
  RAISE WARNING 'queue_workflow_notices: %', SQLERRM;
  RETURN NULL;
END
$$;

CREATE TRIGGER queue_workflow_notices_action
  AFTER UPDATE OF status, undo ON ai_actions
  FOR EACH ROW WHEN (NEW.ai_run_id IS NOT NULL AND (OLD.status IS DISTINCT FROM NEW.status
    OR NEW.status = 'applied' AND OLD.undo IS NOT NULL AND NEW.undo IS NULL))
  EXECUTE FUNCTION queue_workflow_notices();

CREATE TRIGGER queue_workflow_notices_hold
  AFTER INSERT OR DELETE ON review_holds
  FOR EACH ROW EXECUTE FUNCTION queue_workflow_notices();

CREATE TRIGGER queue_workflow_notices_run
  AFTER DELETE ON ai_runs
  FOR EACH ROW WHEN (OLD.workflow_id IS NOT NULL)
  EXECUTE FUNCTION queue_workflow_notices();

CREATE TRIGGER queue_workflow_notices_workflow
  AFTER UPDATE OF name, enabled, suggest_only, saves, auto_since ON workflows
  FOR EACH ROW WHEN ((OLD.name, OLD.enabled, OLD.suggest_only, OLD.saves, OLD.auto_since)
    IS DISTINCT FROM (NEW.name, NEW.enabled, NEW.suggest_only, NEW.saves, NEW.auto_since))
  EXECUTE FUNCTION queue_workflow_notices();

-- Every workflow with such a notification is recounted once. During a
-- deploy the server before this one still takes jobs and fails a kind it
-- doesn't know, so this waits until that server has stopped. It also covers
-- the jobs the triggers queued meanwhile.
INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at)
VALUES ('WorkflowNoticesJob', '{}', now() AT TIME ZONE 'UTC' + interval '10 minutes', 3,
  now() AT TIME ZONE 'UTC');
