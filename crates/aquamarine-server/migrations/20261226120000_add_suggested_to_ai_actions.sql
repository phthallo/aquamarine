-- A change an outside agent on the level Suggest asked for, which waits for
-- the member. It belongs to no run. `page_updated_at` is then its record's
-- `updated_at`, whatever kind of record it is.
ALTER TABLE ai_actions ADD COLUMN suggested boolean DEFAULT false NOT NULL;
CREATE INDEX index_ai_actions_on_waiting_suggestions ON ai_actions (account_id, user_id)
  WHERE suggested AND status = 'proposed';

CREATE FUNCTION live_notify_needs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'needs',
    'account', NEW.account_id,
    'user', NEW.user_id
  )::text);
  RETURN NULL;
END
$$;

CREATE TRIGGER live_notify_needs_suggestion_added
  AFTER UPDATE OF suggested ON ai_actions
  FOR EACH ROW WHEN (NEW.suggested AND NOT OLD.suggested)
  EXECUTE FUNCTION live_notify_needs();

CREATE TRIGGER live_notify_needs_suggestion_status
  AFTER UPDATE OF status ON ai_actions
  FOR EACH ROW WHEN (NEW.suggested AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION live_notify_needs();
