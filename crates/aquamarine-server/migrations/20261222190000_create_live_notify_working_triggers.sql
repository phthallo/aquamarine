-- Notices for GET /live (routes/live.rs) that what GET /working answers a
-- member may have changed: a run started, ended or was deleted, a run's
-- change was added or decided, or a session's next run was set or cleared.
-- A write of a run's reply alone sends none. Each names only the member and
-- the workspace, so Postgres sends one for all of a transaction's writes.
CREATE FUNCTION live_notify_working() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  written record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    written := OLD;
  ELSE
    written := NEW;
  END IF;
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'working',
    'account', written.account_id,
    'user', written.user_id
  )::text);
  RETURN NULL;
END
$$;

CREATE TRIGGER live_notify_working_run_added
  AFTER INSERT OR DELETE ON ai_runs
  FOR EACH ROW EXECUTE FUNCTION live_notify_working();

CREATE TRIGGER live_notify_working_run_status
  AFTER UPDATE OF status ON ai_runs
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION live_notify_working();

CREATE TRIGGER live_notify_working_action_added
  AFTER INSERT ON ai_actions
  FOR EACH ROW WHEN (NEW.ai_run_id IS NOT NULL)
  EXECUTE FUNCTION live_notify_working();

CREATE TRIGGER live_notify_working_action_status
  AFTER UPDATE OF status ON ai_actions
  FOR EACH ROW WHEN (NEW.ai_run_id IS NOT NULL AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION live_notify_working();

CREATE TRIGGER live_notify_working_session
  AFTER UPDATE OF session_next_at, enabled ON workflows
  FOR EACH ROW WHEN ((NEW.session_next_at IS NOT NULL OR OLD.session_next_at IS NOT NULL)
    AND (OLD.session_next_at, OLD.enabled) IS DISTINCT FROM (NEW.session_next_at, NEW.enabled))
  EXECUTE FUNCTION live_notify_working();
