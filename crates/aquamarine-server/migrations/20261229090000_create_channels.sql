-- Channels (src/routes/channels.rs): one for each project and, with no
-- project, one for the workspace. A project without a row has its channel off.
-- `last_number` is raised under the row's lock by each message, so messages
-- commit in the order of their numbers.
CREATE TABLE channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects (id) ON DELETE CASCADE,
  enabled boolean NOT NULL,
  turned_on_by uuid REFERENCES users (id) ON DELETE SET NULL,
  turned_on_at timestamp(6) without time zone,
  last_number bigint NOT NULL DEFAULT 0,
  created_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX index_channels_on_project_id ON channels (project_id) WHERE project_id IS NOT NULL;
CREATE UNIQUE INDEX index_channels_on_general ON channels (account_id) WHERE project_id IS NULL;
CREATE INDEX index_channels_on_account_id ON channels (account_id);

-- `author_id` is the member, the agent Aquamarine runs, or for an outside
-- agent the member it is signed in for; `client` is that outside agent's app
-- and `session` what it calls itself, both empty for the others. `author_name`
-- is the user's name then, so it stays when the user is gone. `thread_id` is
-- the thread's first message or a task. `thread_id` and `task_id` have no
-- foreign key: a message stays when its task goes.
CREATE TABLE channel_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  number bigint NOT NULL,
  author_kind text NOT NULL CHECK (author_kind IN ('member', 'agent', 'client')),
  author_id uuid REFERENCES users (id) ON DELETE SET NULL,
  author_name text NOT NULL,
  client text NOT NULL DEFAULT '',
  session text NOT NULL DEFAULT '',
  body text NOT NULL,
  thread_id uuid,
  task_id uuid,
  request_id text,
  created_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX index_channel_messages_on_number ON channel_messages (channel_id, number);
CREATE INDEX index_channel_messages_on_thread_id ON channel_messages (channel_id, thread_id, number) WHERE thread_id IS NOT NULL;
-- Of every row, also those with no request_id, so that deleting an account finds
-- its messages.
CREATE UNIQUE INDEX index_channel_messages_on_request_id
  ON channel_messages (account_id, author_id, client, session, request_id);
CREATE INDEX index_channel_messages_on_author ON channel_messages (author_id, client, created_at);

-- Who a message names. An app without a `session` is named in all of them.
CREATE TABLE channel_mentions (
  message_id uuid NOT NULL REFERENCES channel_messages (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client text NOT NULL DEFAULT '',
  session text,
  name text NOT NULL
);
CREATE INDEX index_channel_mentions_on_message_id ON channel_mentions (message_id);
CREATE INDEX index_channel_mentions_on_user_id ON channel_mentions (user_id);

-- A reader's place: the last message it read, and the last one that a wait
-- answered it.
CREATE TABLE channel_places (
  channel_id uuid NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  reader_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client text NOT NULL DEFAULT '',
  session text NOT NULL DEFAULT '',
  read_to bigint NOT NULL DEFAULT 0,
  heard_to bigint NOT NULL DEFAULT 0,
  used_at timestamp(6) without time zone NOT NULL,
  PRIMARY KEY (channel_id, reader_id, client, session)
);
CREATE INDEX index_channel_places_on_reader_id ON channel_places (reader_id, client);

-- The tasks that agents took (src/routes/channels/claims.rs). A claim is held
-- while `ended_at` is null and `expires_at` is ahead. `told` says that its
-- agent knows it ended. `seen_change` is the last row of `changes` about the
-- task that the agent was told of. `holder_id` has no foreign key: deleting a
-- user would wait for each of their claims, in no fixed order.
CREATE TABLE task_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  project_id uuid,
  task_id uuid NOT NULL,
  holder_id uuid NOT NULL,
  holder_name text NOT NULL,
  client text NOT NULL DEFAULT '',
  session text NOT NULL DEFAULT '',
  created_at timestamp(6) without time zone NOT NULL,
  expires_at timestamp(6) without time zone NOT NULL,
  ended_at timestamp(6) without time zone,
  end_reason text,
  told boolean NOT NULL DEFAULT false,
  seen_change bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX index_task_claims_on_task_id ON task_claims (task_id) WHERE ended_at IS NULL;
CREATE INDEX index_task_claims_on_holder_id ON task_claims (holder_id, client, session);
CREATE INDEX index_task_claims_on_account_id ON task_claims (account_id);
CREATE INDEX index_task_claims_on_project_id ON task_claims (project_id) WHERE ended_at IS NULL;

-- Ends the claim on a task that was moved, closed, given to someone else, put
-- in another project or deleted, whatever wrote it. An agent that finishes a
-- task or gives it back ends its claim first, so nothing is left to end here.
CREATE FUNCTION end_task_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reason text;
  given uuid;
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
    given := NEW.assignee_id;
  END IF;
  UPDATE task_claims SET ended_at = now() AT TIME ZONE 'UTC', end_reason = reason
    WHERE task_id = OLD.id AND ended_at IS NULL
      AND (given IS NULL OR given <> holder_id OR client <> '');
  RETURN NULL;
END
$$;

CREATE TRIGGER end_task_claim_on_update
  AFTER UPDATE ON tasks
  FOR EACH ROW WHEN (
    (NEW.status IN ('done', 'wont_do') AND NEW.status IS DISTINCT FROM OLD.status)
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.board_column IS DISTINCT FROM OLD.board_column
    OR (NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id))
  EXECUTE FUNCTION end_task_claim();
CREATE TRIGGER end_task_claim_on_delete
  AFTER DELETE ON tasks FOR EACH ROW EXECUTE FUNCTION end_task_claim();

-- Never waits for a claim, since whoever has one locked may wait for another
-- one that this has. A claim passed over counts as ended while the project is
-- archived, and restoring the project ends it here if nothing did before.
CREATE FUNCTION end_project_claims() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE task_claims SET ended_at = now() AT TIME ZONE 'UTC', end_reason = 'archived'
    WHERE id IN (SELECT id FROM task_claims WHERE project_id = NEW.id AND ended_at IS NULL
      FOR UPDATE SKIP LOCKED);
  -- The agent of a claim passed over looks again.
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'channel', 'account', NEW.account_id, 'project', NEW.id
  )::text);
  RETURN NULL;
END
$$;
CREATE TRIGGER end_project_claims
  AFTER UPDATE OF archived_at ON projects
  FOR EACH ROW WHEN ((OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL))
  EXECUTE FUNCTION end_project_claims();

-- The notice for GET /live and for an agent that waits (src/routes/live.rs).
CREATE FUNCTION live_notify_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'channel', 'account', NEW.account_id, 'project', NEW.project_id
  )::text);
  RETURN NULL;
END
$$;
CREATE TRIGGER live_notify_claim
  AFTER UPDATE OF ended_at ON task_claims
  FOR EACH ROW WHEN (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL)
  EXECUTE FUNCTION live_notify_claim();
