-- A member's Goal keeper switch on a goal (`routes/goal_keeper.rs`).
-- `seen` is a digest of the goal and its tasks as the last good check saw
-- them. `kept` has the member's answers, and the suggestions decided on
-- whose workflow was deleted since.
CREATE TABLE goal_keepers (
  goal_id uuid NOT NULL REFERENCES extension_records (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  active boolean NOT NULL,
  checked_at timestamp(6) without time zone,
  failed boolean NOT NULL DEFAULT false,
  seen text,
  asked_at timestamp(6) without time zone,
  kept jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (goal_id, user_id)
);
CREATE INDEX index_goal_keepers_on_user_id ON goal_keepers (user_id);
CREATE INDEX index_goal_keepers_on_account_id ON goal_keepers (account_id);

-- The goal a change is suggested for: `id`, the `reason` shown with it, the
-- `scope` that its tasks are counted by, the task it is a first step `of`,
-- and `off` while the member has the goal's switch off.
ALTER TABLE ai_actions ADD COLUMN goal jsonb;
CREATE INDEX index_ai_actions_on_goal ON ai_actions ((goal ->> 'id')) WHERE goal IS NOT NULL;
CREATE INDEX index_ai_runs_on_question_goal ON ai_runs ((question ->> 'goal')) WHERE question ? 'goal';

-- A suggestion or a question for a goal shows in Needs you and on the goal,
-- so each decision tells the member's other devices to ask again
-- (`needs` in routes/live.rs).
CREATE FUNCTION live_notify_goal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'needs', 'account', NEW.account_id, 'user', NEW.user_id)::text);
  RETURN NULL;
END
$$;
CREATE TRIGGER live_notify_goal_action
  AFTER UPDATE OF status ON ai_actions
  FOR EACH ROW WHEN (NEW.goal IS NOT NULL AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION live_notify_goal();
CREATE TRIGGER live_notify_goal_question
  AFTER UPDATE OF question ON ai_runs
  FOR EACH ROW WHEN (NEW.question ? 'goal' AND OLD.question IS DISTINCT FROM NEW.question)
  EXECUTE FUNCTION live_notify_goal();
