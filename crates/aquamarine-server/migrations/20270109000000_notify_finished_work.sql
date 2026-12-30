-- Finished work that waits for the member is in Needs you (src/routes/needs.rs).
-- Has the open apps of that member ask for what waits again when the work starts or
-- stops waiting, and, as for questions (20261231120000), when its channel, the
-- channel's project or whether notes are encrypted changed.
CREATE FUNCTION live_notify_finished() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  at record := COALESCE(NEW, OLD);
BEGIN
  IF TG_TABLE_NAME = 'task_briefs' THEN
    PERFORM pg_notify('aquamarine_live', json_build_object(
      'kind', 'needs', 'account', at.account_id, 'user', at.for_id)::text);
    RETURN NULL;
  END IF;
  PERFORM pg_notify('aquamarine_live', json_build_object(
      'kind', 'needs', 'account', b.account_id, 'user', b.for_id)::text)
    FROM task_briefs b JOIN channels c ON c.id = b.channel_id
    WHERE b.account_id = at.account_id AND b.state = 'yours'
      AND CASE TG_TABLE_NAME WHEN 'channels' THEN c.id = at.id
        WHEN 'extension_installs' THEN true
        ELSE c.project_id = (to_jsonb(at) ->> 'from_id')::uuid END;
  RETURN NULL;
END
$$;
CREATE INDEX index_task_briefs_on_yours ON task_briefs (account_id) WHERE state = 'yours';

CREATE TRIGGER live_notify_finished_changed
  AFTER UPDATE ON task_briefs
  FOR EACH ROW WHEN (OLD.version <> NEW.version AND 'yours' IN (OLD.state, NEW.state))
  EXECUTE FUNCTION live_notify_finished();
CREATE TRIGGER live_notify_finished_deleted
  AFTER DELETE ON task_briefs
  FOR EACH ROW WHEN (OLD.state = 'yours')
  EXECUTE FUNCTION live_notify_finished();
CREATE TRIGGER live_notify_finished_channel
  AFTER UPDATE OF enabled ON channels
  FOR EACH ROW WHEN (OLD.enabled <> NEW.enabled)
  EXECUTE FUNCTION live_notify_finished();
CREATE TRIGGER live_notify_finished_merge
  AFTER INSERT OR UPDATE OF undone_at ON record_merges
  FOR EACH ROW WHEN (NEW.record_type = 'Project')
  EXECUTE FUNCTION live_notify_finished();
CREATE TRIGGER live_notify_finished_sealed
  AFTER UPDATE OF encrypted_collections ON extension_installs
  FOR EACH ROW WHEN (OLD.encrypted_collections -> 'pages' IS DISTINCT FROM NEW.encrypted_collections -> 'pages')
  EXECUTE FUNCTION live_notify_finished();
