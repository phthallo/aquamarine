-- What a subagent does, as the agent that started it described it, when its user
-- lets `aq hook` hear that (src/routes/channels/waiters.rs). Empty when not.
ALTER TABLE channel_subagents ADD COLUMN description text NOT NULL DEFAULT '';
