-- The agent that leads the work in a channel, its orchestrator
-- (src/routes/channels/orchestrator.rs). A channel without a row, or with one
-- that isn't `picked`, has the default of the member who turned the channel on.
-- A picked row without a user is the choice None. An outside agent is `user_id`,
-- the member it is signed in for, and `client`, its app. `seat_*` is the session
-- that acts as the orchestrator. `user_id` has no foreign key: the name of an
-- agent that is gone is still shown. The row is written only under the lock of
-- its channel's row, or of the workspace's.
CREATE TABLE channel_orchestrators (
  channel_id uuid PRIMARY KEY REFERENCES channels (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  picked boolean NOT NULL,
  user_id uuid,
  client text,
  name text,
  seat_user uuid,
  seat_client text,
  seat_session text,
  seat_at timestamp(6) without time zone,
  version bigint NOT NULL DEFAULT 0,
  changed_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX index_channel_orchestrators_on_account_id ON channel_orchestrators (account_id);

-- The member's own, {user_id, client, name}, for the channels they turn on.
-- Not in their preferences: an older server drops a key there that it doesn't know.
ALTER TABLE memberships ADD COLUMN default_orchestrator jsonb;

-- A task that an orchestrator gave to an agent, beside the message that says so
-- in the task's thread. `from_id` is the member's message with the goal, `for_id`
-- that member, `by_*` who gave it, `sign_in_id` its token's session, and `to_*`
-- the agent, in any session when `to_session` is null. `state` is 'given' until
-- that agent claims the task, by `claim_id`. The checker, `by_member` (the member
-- decides, also after a passed check) and the states 'checking' and 'yours' are
-- for the check of finished work. Ids have no foreign key, for the reason that
-- `task_claims.holder_id` has none.
CREATE TABLE task_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES channel_messages (id) ON DELETE CASCADE,
  from_id uuid NOT NULL,
  goal text NOT NULL,
  settled text NOT NULL,
  check_how text NOT NULL,
  stop text NOT NULL,
  by_member boolean NOT NULL DEFAULT false,
  for_id uuid NOT NULL,
  by_user uuid NOT NULL,
  by_client text NOT NULL,
  by_session text NOT NULL,
  sign_in_id uuid NOT NULL,
  to_client text NOT NULL,
  to_session text,
  checker_user uuid,
  checker_client text,
  checker_session text,
  claim_id uuid,
  state text NOT NULL DEFAULT 'given'
    CHECK (state IN ('given', 'working', 'checking', 'yours', 'ended')),
  end_reason text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamp(6) without time zone NOT NULL,
  changed_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX index_task_briefs_on_task_id ON task_briefs (task_id) WHERE state <> 'ended';
CREATE UNIQUE INDEX index_task_briefs_on_message_id ON task_briefs (message_id);
CREATE INDEX index_task_briefs_on_channel_id ON task_briefs (channel_id, by_user, changed_at);
CREATE INDEX index_task_briefs_on_account_id ON task_briefs (account_id);

-- The checks of a brief's finished work, at most two. `task` is the task when the
-- work was finished, as `channel_questions.task` keeps it.
CREATE TABLE task_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brief_id uuid NOT NULL REFERENCES task_briefs (id) ON DELETE CASCADE,
  round smallint NOT NULL CHECK (round IN (1, 2)),
  task jsonb,
  asked_at timestamp(6) without time zone NOT NULL,
  told boolean NOT NULL DEFAULT false,
  passed boolean,
  wrong text,
  recommend text,
  ended_at timestamp(6) without time zone,
  end_reason text
);
CREATE UNIQUE INDEX index_task_checks_on_brief_id ON task_checks (brief_id, round);

-- An agent's question about a task that it was given goes to the orchestrator
-- first: `for_client` is that app's name until the question goes on to the
-- member, at `passed_on_at`. `first_user` and `first_session` stay, and
-- `recommended` is what the orchestrator advised.
ALTER TABLE channel_questions
  ADD COLUMN first_user uuid,
  ADD COLUMN first_session text,
  ADD COLUMN recommended text,
  ADD COLUMN passed_on_at timestamp(6) without time zone;
CREATE INDEX index_channel_questions_on_first ON channel_questions (asked_at)
  WHERE for_client <> '' AND answer_id IS NULL AND ended_at IS NULL;

-- The member's open apps also hear that a question went on to them.
DROP TRIGGER live_notify_question_changed ON channel_questions;
CREATE TRIGGER live_notify_question_changed
  AFTER UPDATE ON channel_questions
  FOR EACH ROW WHEN (OLD.version <> NEW.version OR OLD.blocked <> NEW.blocked
    OR OLD.for_client <> NEW.for_client)
  EXECUTE FUNCTION live_notify_question();

-- Ends the brief of a task that was closed, deleted or put in another project, and
-- of one that was moved or assigned unless the brief still waits to be taken: its
-- agent may take the task from any column. After `end_task_claim`, by its name.
CREATE FUNCTION end_task_given() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reason text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    reason := 'deleted';
  ELSIF NEW.status IN ('done', 'wont_do') THEN
    reason := 'closed';
  ELSIF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    reason := 'project';
  ELSIF NEW.board_column IS DISTINCT FROM OLD.board_column THEN
    reason := 'moved';
  ELSE
    reason := 'assigned';
  END IF;
  WITH ended AS (
    UPDATE task_briefs SET state = 'ended', end_reason = reason, version = version + 1,
        changed_at = now() AT TIME ZONE 'UTC'
      WHERE task_id = OLD.id AND state <> 'ended'
        AND (state <> 'given' OR reason IN ('deleted', 'closed', 'project'))
      RETURNING id)
  UPDATE task_checks SET ended_at = now() AT TIME ZONE 'UTC', end_reason = reason
    WHERE brief_id IN (SELECT id FROM ended) AND ended_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER end_task_given_on_update
  AFTER UPDATE ON tasks
  FOR EACH ROW WHEN (
    (NEW.status IN ('done', 'wont_do') AND NEW.status IS DISTINCT FROM OLD.status)
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.board_column IS DISTINCT FROM OLD.board_column
    OR (NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id))
  EXECUTE FUNCTION end_task_given();
CREATE TRIGGER end_task_given_on_delete
  AFTER DELETE ON tasks FOR EACH ROW EXECUTE FUNCTION end_task_given();

-- As `end_project_claims`, also in that it never waits.
CREATE FUNCTION end_project_given() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH ended AS (
    UPDATE task_briefs SET state = 'ended', end_reason = 'archived', version = version + 1,
        changed_at = now() AT TIME ZONE 'UTC'
      WHERE id IN (SELECT b.id FROM task_briefs b JOIN channels c ON c.id = b.channel_id
        WHERE c.project_id = NEW.id AND b.state <> 'ended' FOR UPDATE OF b SKIP LOCKED)
      RETURNING id)
  UPDATE task_checks SET ended_at = now() AT TIME ZONE 'UTC', end_reason = 'archived'
    WHERE brief_id IN (SELECT id FROM ended) AND ended_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER end_project_given
  AFTER UPDATE OF archived_at ON projects
  FOR EACH ROW WHEN ((OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL))
  EXECUTE FUNCTION end_project_given();
