-- Questions that agents ask in a channel are in Needs you (src/routes/needs.rs).
-- Has the open apps of the member who has the card ask for what waits again: when
-- the question itself changed, and when what its waiting depends on did, which is
-- its task, its channel, the channel's project and whether notes are encrypted.
CREATE FUNCTION live_notify_question() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  at record := COALESCE(NEW, OLD);
  of uuid;
BEGIN
  IF TG_TABLE_NAME = 'channel_questions' THEN
    PERFORM pg_notify('aquamarine_live', json_build_object(
      'kind', 'needs', 'account', at.account_id, 'user', at.for_id)::text);
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'record_merges' THEN
    of := at.from_id;
  ELSE
    of := at.id;
  END IF;
  PERFORM pg_notify('aquamarine_live', json_build_object(
      'kind', 'needs', 'account', q.account_id, 'user', q.for_id)::text)
    FROM channel_questions q
    JOIN channel_messages m ON m.id = q.message_id
    JOIN channels c ON c.id = m.channel_id
    WHERE q.account_id = at.account_id AND q.answer_id IS NULL AND q.ended_at IS NULL
      AND CASE TG_TABLE_NAME WHEN 'tasks' THEN m.task_id = of WHEN 'channels' THEN c.id = of
        WHEN 'extension_installs' THEN true ELSE c.project_id = of END;
  RETURN NULL;
END
$$;
CREATE INDEX index_channel_questions_on_waiting ON channel_questions (account_id)
  WHERE answer_id IS NULL AND ended_at IS NULL;

CREATE TRIGGER live_notify_question_made
  AFTER INSERT OR DELETE ON channel_questions
  FOR EACH ROW EXECUTE FUNCTION live_notify_question();
CREATE TRIGGER live_notify_question_changed
  AFTER UPDATE ON channel_questions
  FOR EACH ROW WHEN (OLD.version <> NEW.version OR OLD.blocked <> NEW.blocked)
  EXECUTE FUNCTION live_notify_question();
CREATE TRIGGER live_notify_question_task
  AFTER DELETE ON tasks
  FOR EACH ROW EXECUTE FUNCTION live_notify_question();
CREATE TRIGGER live_notify_question_channel
  AFTER UPDATE OF enabled ON channels
  FOR EACH ROW WHEN (OLD.enabled <> NEW.enabled)
  EXECUTE FUNCTION live_notify_question();
CREATE TRIGGER live_notify_question_project
  AFTER UPDATE OF archived_at ON projects
  FOR EACH ROW WHEN ((OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL))
  EXECUTE FUNCTION live_notify_question();
CREATE TRIGGER live_notify_question_merge
  AFTER INSERT OR UPDATE OF undone_at ON record_merges
  FOR EACH ROW WHEN (NEW.record_type = 'Project')
  EXECUTE FUNCTION live_notify_question();
CREATE TRIGGER live_notify_question_sealed
  AFTER UPDATE OF encrypted_collections ON extension_installs
  FOR EACH ROW WHEN (OLD.encrypted_collections -> 'pages' IS DISTINCT FROM NEW.encrypted_collections -> 'pages')
  EXECUTE FUNCTION live_notify_question();
