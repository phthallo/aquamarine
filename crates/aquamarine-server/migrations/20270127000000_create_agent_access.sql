-- What a member allowed one of their agents beside its token's own access, and what
-- it asks for (src/routes/agent_access.rs): one row for each token, workspace, area
-- and project. Nothing here is a scope. Only the tools that agent_access.rs lists
-- look at it, so everything else refuses the token as before.
--
-- `level` with `since` is what is always allowed, and `hour_level` what is until
-- `until`. `wants`, `reason` and `asked_at` are what waits for the member, and
-- `refused_at` a no, which lasts until the member lets the agent ask again. `said` is
-- the project's name and `page_id` its note, both as the card showed them.
-- `before` is what the member's last answer replaced, for Undo, and `answer_key` names
-- that answer. `told`: whether the agent has heard of it.
--
-- A row with `items` asks to delete the events that it names. It holds nothing.
CREATE TABLE agent_access (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    area text NOT NULL CHECK (area IN ('tasks', 'notes', 'calendar')),
    project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
    page_id uuid,
    said text NOT NULL DEFAULT '',
    level text CHECK (level IN ('read', 'suggest', 'change')),
    since timestamp(6) without time zone,
    hour_level text CHECK (hour_level IN ('read', 'suggest', 'change')),
    until timestamp(6) without time zone,
    wants text CHECK (wants IN ('read', 'suggest', 'change', 'delete')),
    reason text NOT NULL DEFAULT '',
    asked_at timestamp(6) without time zone,
    items jsonb,
    refused_at timestamp(6) without time zone,
    answer text CHECK (answer IN ('no', 'hour', 'always', 'delete', 'keep')),
    answered_at timestamp(6) without time zone,
    answer_key uuid,
    before jsonb,
    actions uuid[] NOT NULL DEFAULT '{}',
    told boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 1,
    -- Who left and comes back starts without any of it.
    CONSTRAINT fk_agent_access_membership FOREIGN KEY (user_id, account_id)
      REFERENCES memberships(user_id, account_id) ON DELETE CASCADE,
    CONSTRAINT agent_access_project CHECK ((area = 'calendar') = (project_id IS NULL)),
    CONSTRAINT agent_access_hour CHECK ((hour_level IS NULL) = (until IS NULL)),
    CONSTRAINT agent_access_items CHECK (items IS NULL
      OR (area = 'calendar' AND level IS NULL AND hour_level IS NULL AND refused_at IS NULL)),
    CONSTRAINT agent_access_delete CHECK (wants IS DISTINCT FROM 'delete' OR items IS NOT NULL)
);
CREATE UNIQUE INDEX index_agent_access_on_what ON agent_access
  (session_id, account_id, area, COALESCE(project_id, '00000000-0000-0000-0000-000000000000'))
  WHERE items IS NULL;
CREATE INDEX index_agent_access_on_session_id ON agent_access (session_id);
CREATE INDEX index_agent_access_on_member ON agent_access (account_id, user_id);
CREATE INDEX index_agent_access_on_project_id ON agent_access (project_id);

-- Has the member's open apps ask for what waits again, those that show the project's
-- channel, where every member sees the card, and an agent that waits (channel_wait).
CREATE FUNCTION live_notify_agent_access() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  at record := COALESCE(NEW, OLD);
BEGIN
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'needs', 'account', at.account_id, 'user', at.user_id)::text);
  PERFORM pg_notify('aquamarine_live', json_build_object(
    'kind', 'channel', 'account', at.account_id, 'project', at.project_id)::text);
  RETURN NULL;
END
$$;
CREATE TRIGGER live_notify_agent_access_made
  AFTER INSERT OR DELETE ON agent_access
  FOR EACH ROW EXECUTE FUNCTION live_notify_agent_access();
CREATE TRIGGER live_notify_agent_access_changed
  AFTER UPDATE ON agent_access
  FOR EACH ROW WHEN (OLD.version <> NEW.version)
  EXECUTE FUNCTION live_notify_agent_access();

-- Its card can be put off (src/routes/needs.rs). `access:` names the token, or the row
-- that asks to delete.
ALTER TABLE need_snoozes DROP CONSTRAINT need_snoozes_key;
ALTER TABLE need_snoozes ADD CONSTRAINT need_snoozes_key CHECK (key ~ '^((changes|question|plans|check|start|browser|stuck|follow_up|access):[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ask:[0-9a-f]{8})$');
