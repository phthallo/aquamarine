-- Notices for GET /live (routes/live.rs), sent when the transaction
-- commits. They carry ids and record types only, never a record's text.

-- One notice per workspace a statement wrote changes for: the newest
-- change id and the record types changed.
CREATE FUNCTION live_notify_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'changes',
    'account', account_id,
    'cursor', max(id),
    'types', array_agg(DISTINCT record_type)
  )::text)
  FROM added
  GROUP BY account_id;
  RETURN NULL;
END
$$;

CREATE TRIGGER live_notify_changes
  AFTER INSERT ON changes
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION live_notify_changes();

-- An AI run was started or written: its id and member. The server reads
-- the text only for a member with a stream open.
CREATE FUNCTION live_notify_runs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'run',
    'id', NEW.id,
    'user', NEW.user_id
  )::text);
  RETURN NULL;
END
$$;

CREATE TRIGGER live_notify_runs
  AFTER INSERT OR UPDATE ON ai_runs
  FOR EACH ROW EXECUTE FUNCTION live_notify_runs();
