-- What the line "Claude Code is waiting, 2 subagents: ..." of a channel shows.
-- `waits_until`: how long an agent counts as waiting unless it asks again.
ALTER TABLE channel_places ADD COLUMN waits_until timestamp(6) without time zone;
-- `client` is the agent's app when it last reported its subagents, at `reported_at`.
ALTER TABLE channel_waiters
  ADD COLUMN client text,
  ADD COLUMN reported_at timestamp(6) without time zone;
-- The subagents that run in the session of a waiter, as `aq hook` last reported
-- them, at most 20 (src/routes/channels/waiters.rs). `agent_id` is the agent
-- program's own id, and `kind` a name from its user's setup.
CREATE TABLE channel_subagents (
  waiter_id uuid NOT NULL REFERENCES channel_waiters (id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  kind text NOT NULL,
  seen_at timestamp(6) without time zone NOT NULL,
  PRIMARY KEY (waiter_id, agent_id)
);
