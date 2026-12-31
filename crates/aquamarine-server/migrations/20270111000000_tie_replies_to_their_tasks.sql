-- The AI's words of a drafted reply, once the member saved others.
ALTER TABLE ai_actions ADD COLUMN drafted text;
-- When a reply that waited was closed with its task. It stays set once the
-- task is open again: the member may have answered the message meanwhile.
ALTER TABLE ai_actions ADD COLUMN closed_at timestamp(6) without time zone;

-- However a task is closed, its waiting reply is closed too, and waits again
-- once the task is open. The lists of tools are the one that
-- `catalog::send_tools_sql` writes.
CREATE FUNCTION close_reply_with_task() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was_open boolean := TG_OP <> 'INSERT' AND OLD.status NOT IN ('done', 'wont_do');
  is_open boolean := TG_OP <> 'DELETE' AND NEW.status NOT IN ('done', 'wont_do');
  at timestamp := clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
  IF was_open AND NOT is_open THEN
    UPDATE ai_actions a SET status = 'replaced', closed_at = at, updated_at = at
      WHERE a.id = OLD.reply_action_id AND a.status = 'proposed'
      AND split_part(a.tool, '__', 2) IN ('slack_send_message', 'gmail_create_draft')
      AND COALESCE(OLD.assignee_id, a.user_id) = a.user_id
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.reply_action_id = a.id AND t.id <> OLD.id
        AND t.status NOT IN ('done', 'wont_do'));
  ELSIF is_open AND NOT was_open THEN
    UPDATE ai_actions a SET status = 'proposed', updated_at = at
      WHERE a.id = NEW.reply_action_id AND a.status = 'replaced' AND a.closed_at IS NOT NULL
      AND a.remote_mcp_server_id IS NOT NULL AND a.arguments <> '{}'::jsonb;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER close_reply_with_task
  AFTER UPDATE OF status ON tasks
  FOR EACH ROW WHEN (NEW.reply_action_id IS NOT NULL AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION close_reply_with_task();
CREATE TRIGGER close_reply_with_deleted_task
  AFTER DELETE ON tasks
  FOR EACH ROW WHEN (OLD.reply_action_id IS NOT NULL)
  EXECUTE FUNCTION close_reply_with_task();
CREATE TRIGGER open_reply_with_restored_task
  AFTER INSERT ON tasks
  FOR EACH ROW WHEN (NEW.reply_action_id IS NOT NULL)
  EXECUTE FUNCTION close_reply_with_task();

-- Has the member's devices ask for what waits again: a reply was saved,
-- closed or opened, or belongs to another task. One that was sent is told of
-- by its task.
CREATE FUNCTION live_notify_reply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'needs', 'account', NEW.account_id, 'user', NEW.user_id)::text);
  RETURN NULL;
END
$$;

CREATE TRIGGER live_notify_reply
  AFTER UPDATE OF status, arguments ON ai_actions
  FOR EACH ROW WHEN (split_part(NEW.tool, '__', 2) IN ('slack_send_message', 'gmail_create_draft')
    AND NEW.status <> 'applied'
    AND (OLD.status, OLD.arguments) IS DISTINCT FROM (NEW.status, NEW.arguments))
  EXECUTE FUNCTION live_notify_reply();

CREATE FUNCTION live_notify_task_reply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'needs', 'account', a.account_id, 'user', a.user_id)::text)
    FROM ai_actions a WHERE a.id = NEW.reply_action_id;
  RETURN NULL;
END
$$;

CREATE TRIGGER live_notify_task_reply
  AFTER UPDATE OF reply_action_id, assignee_id ON tasks
  FOR EACH ROW WHEN (NEW.reply_action_id IS NOT NULL AND (OLD.reply_action_id, OLD.assignee_id)
    IS DISTINCT FROM (NEW.reply_action_id, NEW.assignee_id))
  EXECUTE FUNCTION live_notify_task_reply();
