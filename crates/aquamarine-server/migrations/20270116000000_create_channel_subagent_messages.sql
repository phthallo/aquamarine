-- The messages that a member wrote to a subagent through the agent that runs it,
-- and that agent's answers to them, which have `answers`
-- (src/routes/channels/subagents.rs). `waiter_id` and `agent_id` say which
-- subagent, and `name` is its kind then. `user_id`, `client` and `session` are the
-- agent's. None has a foreign key: a message stays when they go.
CREATE TABLE channel_subagent_messages (
  message_id uuid PRIMARY KEY REFERENCES channel_messages (id) ON DELETE CASCADE,
  waiter_id uuid NOT NULL,
  agent_id text NOT NULL,
  name text NOT NULL,
  user_id uuid NOT NULL,
  client text NOT NULL,
  session text NOT NULL,
  answers uuid,
  -- When the agent got the message, and whether the subagent had ended by then.
  handed_at timestamp(6) without time zone,
  ended boolean NOT NULL DEFAULT false
);
CREATE INDEX index_channel_subagent_messages_on_subagent
  ON channel_subagent_messages (waiter_id, agent_id);
