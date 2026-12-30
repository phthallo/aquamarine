-- The message, mail, issue, pull request or extension's record a task was made
-- from (`aquamarine_core::api::tasks::TaskSource`). Plain, as the task's title.
ALTER TABLE tasks ADD COLUMN source jsonb;

-- The reply that answers the same message, when one run made both. Its owner
-- sees it in Needs you while it waits.
ALTER TABLE tasks ADD COLUMN reply_action_id uuid REFERENCES ai_actions (id) ON DELETE SET NULL;
CREATE INDEX index_tasks_on_reply_action_id ON tasks (reply_action_id) WHERE reply_action_id IS NOT NULL;

-- What the task that this change makes was made from, for its card and then
-- for the task. The server fills it, never the model.
ALTER TABLE ai_actions ADD COLUMN source jsonb;

-- What the answers a run read say about each item: who sent it, where and
-- when, for the tasks of the same conversation. `named` is a keyed hash of
-- what a change can name the item by.
CREATE TABLE ai_run_origins (
    ai_run_id uuid NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
    named bytea NOT NULL,
    service character varying NOT NULL,
    source jsonb NOT NULL,
    read_at timestamp(6) without time zone NOT NULL,
    PRIMARY KEY (ai_run_id, named, service)
);

-- It is text of the answers in the transcript, so it goes when that does.
CREATE FUNCTION forget_run_origins() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ai_run_origins WHERE ai_run_id = NEW.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER forget_run_origins
  AFTER UPDATE OF transcript ON ai_runs
  FOR EACH ROW WHEN (NEW.transcript = '[]'::jsonb)
  EXECUTE FUNCTION forget_run_origins();
