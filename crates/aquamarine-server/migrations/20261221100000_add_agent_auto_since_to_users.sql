-- When the member last moved one of their agents to Auto (`routes/agents.rs`):
-- the Agents screen shows "Auto since", and the agent's first run after it
-- sends a notice with "Back to Ask". Null while the agent is on any other
-- tier.
ALTER TABLE users ADD COLUMN agent_auto_since timestamp(6) without time zone;
