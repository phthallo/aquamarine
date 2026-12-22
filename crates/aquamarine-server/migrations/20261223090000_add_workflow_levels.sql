-- The level of a workflow: off (not enabled), suggest (suggest_only), auto
-- (saves) or ask. users.agent_tier and users.agent_auto_since are no longer
-- read or written.
ALTER TABLE workflows
  ADD COLUMN suggest_only boolean NOT NULL DEFAULT false,
  ADD COLUMN auto_since timestamp(6) without time zone;

UPDATE workflows w SET suggest_only = true
FROM users u
WHERE u.id = w.agent_id AND u.agent_tier = 'suggest' AND NOT w.saves;

UPDATE workflows w SET auto_since = u.agent_auto_since
FROM users u
WHERE u.id = w.agent_id AND w.saves;

-- Accepting a waiting offer of the old tool would fail.
UPDATE ai_actions SET status = 'replaced', updated_at = now() AT TIME ZONE 'utc'
WHERE tool = 'agents_set_tier' AND status = 'proposed';

ALTER TABLE workflows
  ADD CONSTRAINT workflows_one_level CHECK (NOT (suggest_only AND saves));
